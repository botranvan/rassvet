//! Method + path allowlists of the VMware gateways (`/api/platform/vcf/…`,
//! `/api/platform/vsphere/<vc>/…`), like the OpenStack gateway's `RULES`: a call that no rule
//! matches is not forwarded.

use axum::http::{Method, StatusCode};
use rassvet_ext_api::ApiError;

/// One allowed call. `path` segments are literal, or `{id}` for one id-like segment.
/// `actions`: the values of `?action=` the call may carry (empty: none allowed).
pub struct Rule {
    pub method: Method,
    pub path: &'static str,
    pub actions: &'static [&'static str],
    /// A POST that only reads (vCenter list calls with a body): not audited.
    pub reads: bool,
}

impl Rule {
    pub const fn get(path: &'static str) -> Self {
        Self {
            method: Method::GET,
            path,
            actions: &[],
            reads: false,
        }
    }
    pub const fn post(path: &'static str) -> Self {
        Self {
            method: Method::POST,
            path,
            actions: &[],
            reads: false,
        }
    }
    pub const fn patch(path: &'static str) -> Self {
        Self {
            method: Method::PATCH,
            path,
            actions: &[],
            reads: false,
        }
    }
    pub const fn put(path: &'static str) -> Self {
        Self {
            method: Method::PUT,
            path,
            actions: &[],
            reads: false,
        }
    }
    pub const fn delete(path: &'static str) -> Self {
        Self {
            method: Method::DELETE,
            path,
            actions: &[],
            reads: false,
        }
    }
    pub const fn with_actions(mut self, actions: &'static [&'static str]) -> Self {
        self.actions = actions;
        self
    }
    /// Marks a non-GET call that changes nothing (e.g. `?action=list-attached-tags`).
    pub const fn reads_only(mut self) -> Self {
        self.reads = true;
        self
    }
}

/// An id segment: what VMware ids look like (`vm-42`, UUIDs, `datastore-1`, `group-v3`,
/// library item ids). No dots-only segments, no slashes or escapes.
fn id_like(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 128
        && s.chars().any(|c| c.is_ascii_alphanumeric())
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | ':'))
}

fn path_matches(pattern: &str, path: &str) -> bool {
    let mut p = pattern.split('/');
    let mut s = path.split('/');
    loop {
        match (p.next(), s.next()) {
            (None, None) => return true,
            (Some("{id}"), Some(seg)) if id_like(seg) => {}
            (Some(lit), Some(seg)) if lit == seg => {}
            _ => return false,
        }
    }
}

/// The values of `action` in a query string, decoded the way the VMware server decodes it
/// (`%61ction=delete` is an `action` too).
fn actions(query: Option<&str>) -> Vec<String> {
    url::form_urlencoded::parse(query.unwrap_or_default().as_bytes())
        .filter(|(k, _)| k == "action")
        .map(|(_, v)| v.into_owned())
        .collect()
}

/// The query string to forward: decoded and encoded again, so the server receives exactly
/// the pairs [`check`] looked at, whatever escapes the browser sent.
pub fn canonical_query(query: Option<&str>) -> Option<String> {
    let q = query.filter(|q| !q.is_empty())?;
    let mut out = url::form_urlencoded::Serializer::new(String::new());
    for (k, v) in url::form_urlencoded::parse(q.as_bytes()) {
        out.append_pair(&k, &v);
    }
    Some(out.finish())
}

/// What a matched call is.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    /// Reads only.
    Read,
    /// Changes something (anything but GET): audited.
    Change,
}

/// The rule `method path?query` matches, or a 404 naming what isn't available.
pub fn check(
    rules: &[Rule],
    method: &Method,
    path: &str,
    query: Option<&str>,
    shown: &str,
) -> Result<Kind, ApiError> {
    let acts = actions(query);
    let rule = rules.iter().find(|r| {
        r.method == *method
            && path_matches(r.path, path)
            && match acts.as_slice() {
                [] => r.actions.is_empty() || *method == Method::GET,
                [a] => r.actions.contains(&a.as_str()),
                _ => false,
            }
    });
    let Some(rule) = rule else {
        return Err(ApiError::new(
            StatusCode::NOT_FOUND,
            format!("{method} {shown} is not available through Rassvet"),
        ));
    };
    Ok(if *method == Method::GET || rule.reads {
        Kind::Read
    } else {
        Kind::Change
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const RULES: &[Rule] = &[
        Rule::get("vcenter/vm"),
        Rule::get("vcenter/vm/{id}"),
        Rule::post("vcenter/vm/{id}/power").with_actions(&["start", "stop"]),
        Rule::delete("vcenter/vm/{id}"),
    ];

    fn kind(m: Method, p: &str, q: Option<&str>) -> Option<Kind> {
        check(RULES, &m, p, q, p).ok()
    }

    #[test]
    fn matches_method_path_and_action() {
        assert_eq!(kind(Method::GET, "vcenter/vm", None), Some(Kind::Read));
        assert_eq!(
            kind(
                Method::GET,
                "vcenter/vm",
                Some("names=a&power_states=POWERED_ON")
            ),
            Some(Kind::Read)
        );
        assert_eq!(
            kind(Method::GET, "vcenter/vm/vm-42", None),
            Some(Kind::Read)
        );
        assert_eq!(
            kind(Method::POST, "vcenter/vm/vm-42/power", Some("action=start")),
            Some(Kind::Change)
        );
        assert_eq!(
            kind(Method::DELETE, "vcenter/vm/vm-42", None),
            Some(Kind::Change)
        );
    }

    #[test]
    fn refuses_everything_else() {
        assert_eq!(kind(Method::DELETE, "vcenter/vm", None), None);
        assert_eq!(kind(Method::POST, "vcenter/vm/vm-42/power", None), None);
        assert_eq!(
            kind(Method::POST, "vcenter/vm/vm-42/power", Some("action=reset")),
            None
        );
        assert_eq!(
            kind(
                Method::POST,
                "vcenter/vm/vm-42/power",
                Some("action=start&action=stop")
            ),
            None
        );
        assert_eq!(kind(Method::DELETE, "vcenter/vm/..", None), None);
        assert_eq!(kind(Method::DELETE, "vcenter/vm/%2e%2e", None), None);
        // An escaped key is still an action: not allowed where the rule has none.
        assert_eq!(
            kind(Method::DELETE, "vcenter/vm/vm-1", Some("%61ction=start")),
            None
        );
        assert_eq!(
            kind(
                Method::POST,
                "vcenter/vm/vm-1/power",
                Some("action=start&%61ction=stop")
            ),
            None
        );
        assert_eq!(
            canonical_query(Some("%61ction=start&x=a%20b&y")).as_deref(),
            Some("action=start&x=a+b&y=")
        );
        assert_eq!(kind(Method::GET, "vcenter/vm/a/b", None), None);
        assert_eq!(kind(Method::GET, "vcenter/vm/", None), None);
        assert_eq!(kind(Method::PUT, "vcenter/vm/vm-1", None), None);
    }
}
