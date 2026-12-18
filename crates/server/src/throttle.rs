//! Brute-force protection for `POST /api/auth/login`.
//!
//! Failed sign-ins (Keystone answered 401) are counted per account — cloud, user domain
//! and user name, or the application credential id — in a fixed window. Once an account
//! has [`MAX_FAILURES`] failures in [`WINDOW`], further attempts are refused with 429 and
//! `Retry-After` until the window ends, without asking Keystone at all; a successful
//! sign-in clears the count. Counting per account (not per client address) works the same
//! behind a reverse proxy. Each Rassvet instance counts on its own.

use std::{
    collections::HashMap,
    sync::Mutex,
    time::{Duration, Instant},
};

pub const MAX_FAILURES: u32 = 10;
pub const WINDOW: Duration = Duration::from_secs(15 * 60);
/// Bound on tracked accounts; expired entries are dropped first.
const MAX_ENTRIES: usize = 50_000;

/// Failures in the current window, when it started, and attempts still waiting on Keystone.
struct Entry {
    failures: u32,
    since: Instant,
    in_flight: u32,
}

#[derive(Default)]
pub struct LoginThrottle {
    failures: Mutex<HashMap<String, Entry>>,
}

/// A sign-in attempt holding one of its account's slots; dropping it frees the slot.
pub struct Attempt<'a> {
    throttle: &'a LoginThrottle,
    key: String,
}

impl Drop for Attempt<'_> {
    fn drop(&mut self) {
        let mut map = self.throttle.failures.lock().unwrap();
        if let Some(e) = map.get_mut(&self.key) {
            e.in_flight = e.in_flight.saturating_sub(1);
            if e.failures == 0 && e.in_flight == 0 {
                map.remove(&self.key);
            }
        }
    }
}

impl LoginThrottle {
    /// Take a slot for one attempt, or the seconds to wait when the account is locked out.
    /// Attempts still waiting on Keystone count against the limit, so parallel requests
    /// can't try more than [`MAX_FAILURES`] passwords in one window.
    pub fn begin(&self, key: &str) -> Result<Attempt<'_>, u64> {
        let mut map = self.failures.lock().unwrap();
        if !map.contains_key(key) && map.len() >= MAX_ENTRIES {
            Self::evict(&mut map);
        }
        let e = map.entry(key.to_owned()).or_insert(Entry {
            failures: 0,
            since: Instant::now(),
            in_flight: 0,
        });
        if e.since.elapsed() >= WINDOW {
            e.failures = 0;
            e.since = Instant::now();
        }
        if e.failures + e.in_flight >= MAX_FAILURES {
            let left = WINDOW.saturating_sub(e.since.elapsed());
            return Err(left.as_secs().max(1));
        }
        e.in_flight += 1;
        Ok(Attempt {
            throttle: self,
            key: key.to_owned(),
        })
    }

    /// Keep memory bounded under a flood of distinct names without forgetting the accounts
    /// that matter: expired entries go first, then those with the fewest failures. Locked
    /// accounts and attempts in progress are kept.
    fn evict(map: &mut HashMap<String, Entry>) {
        map.retain(|_, e| e.since.elapsed() < WINDOW || e.in_flight > 0);
        let mut floor = 1;
        while map.len() >= MAX_ENTRIES && floor < MAX_FAILURES {
            map.retain(|_, e| e.failures > floor || e.in_flight > 0);
            floor += 1;
        }
    }

    pub fn failure(&self, a: &Attempt<'_>) {
        let mut map = self.failures.lock().unwrap();
        let Some(e) = map.get_mut(&a.key) else { return };
        if e.since.elapsed() >= WINDOW {
            e.failures = 0;
            e.since = Instant::now();
        }
        e.failures += 1;
        if e.failures == MAX_FAILURES {
            tracing::warn!(
                account = a.key,
                "too many failed sign-ins; refusing new attempts for a while"
            );
        }
    }

    pub fn success(&self, a: &Attempt<'_>) {
        if let Some(e) = self.failures.lock().unwrap().get_mut(&a.key) {
            e.failures = 0;
        }
    }
}

/// Throttle key for a password login (names compared case-insensitively, like most backends).
pub fn password_key(cloud: &str, domain: &str, user: &str) -> String {
    format!(
        "{cloud}|pw|{}|{}",
        domain.trim().to_lowercase(),
        user.trim().to_lowercase()
    )
}

pub fn app_cred_key(cloud: &str, id: &str) -> String {
    format!("{cloud}|ac|{}", id.trim())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn locks_after_max_failures_and_clears_on_success() {
        let t = LoginThrottle::default();
        let k = password_key("lab", "Default", "Alice");
        assert_eq!(k, password_key("lab", "default", " alice "));
        for _ in 0..MAX_FAILURES - 1 {
            let a = t.begin(&k).unwrap();
            t.failure(&a);
        }
        let a = t.begin(&k).unwrap();
        t.failure(&a);
        drop(a);
        let wait = t.begin(&k).err().unwrap();
        assert!(wait > 0 && wait <= WINDOW.as_secs());
        assert!(t.begin(&password_key("lab", "Default", "bob")).is_ok());
        // A success (with the right password) clears the count; here, reset by hand.
        t.failures.lock().unwrap().get_mut(&k).unwrap().failures = 0;
        let a = t.begin(&k).unwrap();
        t.success(&a);
        drop(a);
        assert!(t.failures.lock().unwrap().get(&k).is_none());
    }

    #[test]
    fn parallel_attempts_count_against_the_limit() {
        let t = LoginThrottle::default();
        let k = app_cred_key("lab", "x");
        let held: Vec<_> = (0..MAX_FAILURES).map(|_| t.begin(&k).unwrap()).collect();
        assert!(t.begin(&k).is_err(), "no more than MAX_FAILURES at once");
        drop(held);
        assert!(t.begin(&k).is_ok());
    }

    #[test]
    fn eviction_keeps_locked_accounts() {
        let mut map = HashMap::new();
        let now = Instant::now();
        for i in 0..MAX_ENTRIES {
            map.insert(
                format!("spray{i}"),
                Entry {
                    failures: 1,
                    since: now,
                    in_flight: 0,
                },
            );
        }
        map.insert(
            "target".into(),
            Entry {
                failures: MAX_FAILURES,
                since: now,
                in_flight: 0,
            },
        );
        LoginThrottle::evict(&mut map);
        assert!(map.len() < MAX_ENTRIES);
        assert_eq!(map["target"].failures, MAX_FAILURES);
    }
}
