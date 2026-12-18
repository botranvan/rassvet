//! Roles inside Rassvet for VMware clouds (vCenter, VCF): who may change what through Rassvet,
//! on top of what vCenter or the SDDC Manager already allows the signed-in user.
//!
//! Set per cloud in `[cloud.access]`; without it everyone keeps the `admin` role, as before.
//!
//! * `admin`: everything Rassvet offers for the cloud.
//! * `operator`: reads, plus VM power, guest power, console, CD/DVD connect, snapshots,
//!   answering VM questions and acknowledging alarms.
//! * `viewer`: reads only (including the few POST calls that only read).
//! * `none`: cannot sign in to the cloud.
//!
//! OpenStack clouds keep Keystone's roles and policies; this does not apply to them.

use axum::http::Method;
use serde::{Deserialize, Serialize};

use super::rules::{self, Kind, Rule};

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Default, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    None,
    Viewer,
    Operator,
    #[default]
    Admin,
}

impl Role {
    pub fn label(self) -> &'static str {
        match self {
            Role::None => "none",
            Role::Viewer => "viewer",
            Role::Operator => "operator",
            Role::Admin => "admin",
        }
    }
}

/// `[cloud.access]`: user names, `*@domain` or `*` per role. A user listed under several roles
/// gets the highest; a user listed nowhere gets `default_role`.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Access {
    #[serde(default)]
    pub default_role: Role,
    #[serde(default)]
    pub admins: Vec<String>,
    #[serde(default)]
    pub operators: Vec<String>,
    #[serde(default)]
    pub viewers: Vec<String>,
}

/// `DOMAIN\user` → `user@domain`, lower case, so either spelling matches.
fn normalize(user: &str) -> String {
    let user = user.trim();
    match user.split_once('\\') {
        Some((domain, name)) if !domain.is_empty() && !name.is_empty() => {
            format!("{name}@{domain}").to_lowercase()
        }
        _ => user.to_lowercase(),
    }
}

fn matches(pattern: &str, user: &str) -> bool {
    let pattern = pattern.trim();
    if pattern == "*" {
        return true;
    }
    let pattern = normalize(pattern);
    match pattern.strip_prefix("*@") {
        Some(domain) => user
            .rsplit_once('@')
            .is_some_and(|(name, d)| !name.is_empty() && d == domain),
        None => pattern == user,
    }
}

impl Access {
    pub fn role_for(&self, user: &str) -> Role {
        let user = normalize(user);
        [
            (Role::Admin, &self.admins),
            (Role::Operator, &self.operators),
            (Role::Viewer, &self.viewers),
        ]
        .into_iter()
        .find(|(_, list)| list.iter().any(|p| matches(p, &user)))
        .map_or(self.default_role, |(role, _)| role)
    }

    /// Patterns that can never match anyone (empty, or a malformed `*`), for config checks.
    pub fn invalid_patterns(&self) -> Vec<&str> {
        self.admins
            .iter()
            .chain(&self.operators)
            .chain(&self.viewers)
            .map(String::as_str)
            .filter(|p| {
                let p = p.trim();
                p.is_empty() || (p != "*" && p.contains('*') && !p.starts_with("*@")) || p == "*@"
            })
            .collect()
    }
}

/// vCenter REST gateway calls an operator may make besides reads (paths after `{vc}/`).
const OPERATOR_VSPHERE: &[Rule] = &[
    Rule::post("vcenter/vm/{id}/power").with_actions(&["start", "stop", "suspend", "reset"]),
    Rule::post("vcenter/vm/{id}/guest/power").with_actions(&["shutdown", "reboot", "standby"]),
    Rule::post("vcenter/vm/{id}/console/tickets"),
    Rule::post("vcenter/vm/{id}/hardware/cdrom/{id}").with_actions(&["connect", "disconnect"]),
];

/// vim25 routes an operator may call besides reads (paths after `/platform/vim/`, `*` is
/// one segment).
const OPERATOR_VIM: &[(Method, &str)] = &[
    (Method::POST, "*/vms/*/snapshots"),
    (Method::DELETE, "*/vms/*/snapshots"),
    (Method::POST, "*/snapshots/*/revert"),
    (Method::DELETE, "*/snapshots/*"),
    (Method::POST, "*/vms/*/question"),
    (Method::POST, "*/alarms/acknowledge"),
];

fn segments_match(pattern: &str, path: &str) -> bool {
    let (mut p, mut s) = (pattern.split('/'), path.split('/'));
    loop {
        match (p.next(), s.next()) {
            (None, None) => return true,
            (Some("*"), Some(seg)) if !seg.is_empty() => {}
            (Some(lit), Some(seg)) if lit == seg => {}
            _ => return false,
        }
    }
}

/// `%XX` decoded the way axum decodes path parameters; `None` for anything that isn't UTF-8.
fn decode(path: &str) -> Option<String> {
    let b = path.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' {
            if i + 2 >= b.len() {
                return None;
            }
            let hex = std::str::from_utf8(&b[i + 1..i + 3]).ok()?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// Whether `role` may make this call (an API path without the `/api` prefix). `Err` holds
/// what to tell the user.
pub fn allows(
    role: Role,
    method: &Method,
    path: &str,
    query: Option<&str>,
    extensions: &[std::sync::Arc<dyn rassvet_ext_api::Extension>],
) -> Result<(), String> {
    let guarded = path.starts_with("/platform/") || path.starts_with("/ext/");
    if !guarded || role == Role::Admin {
        return Ok(());
    }
    if role == Role::None {
        return Err("you have no access to this cloud in Rassvet".into());
    }
    if matches!(*method, Method::GET | Method::HEAD | Method::OPTIONS) {
        return Ok(());
    }
    let denied = || {
        Err(format!(
            "your Rassvet role on this cloud is {}: this change needs {}",
            role.label(),
            if role == Role::Viewer {
                "the operator or admin role"
            } else {
                "the admin role"
            }
        ))
    };
    let Some(path) = decode(path) else {
        return denied();
    };
    let read = |rules: &[Rule], p: &str| {
        matches!(rules::check(rules, method, p, query, p), Ok(Kind::Read))
    };
    if let Some(p) = path.strip_prefix("/platform/vcf/") {
        if read(super::vcf::RULES, p) {
            return Ok(());
        }
    } else if let Some(rest) = path.strip_prefix("/platform/vsphere/") {
        if let Some((_, p)) = rest.split_once('/') {
            if read(super::vcenter::RULES, p) {
                return Ok(());
            }
            if role == Role::Operator && rules::check(OPERATOR_VSPHERE, method, p, query, p).is_ok()
            {
                return Ok(());
            }
        }
    } else if let Some(rest) = path.strip_prefix("/platform/nsx/") {
        if let Some((_, p)) = rest.split_once('/')
            && read(super::nsx::RULES, p)
        {
            return Ok(());
        }
    } else if let Some(rest) = path.strip_prefix("/ext/") {
        // Extension routes the operator role may call (`Extension::operator_routes`).
        if role == Role::Operator
            && let Some((id, p)) = rest.split_once('/')
            && let Some(e) = extensions.iter().find(|e| e.manifest().id == id)
            && e.operator_routes()
                .iter()
                .any(|(m, pat)| *m == method.as_str() && segments_match(pat, p))
        {
            return Ok(());
        }
    } else if let Some(p) = path.strip_prefix("/platform/vim/")
        && role == Role::Operator
        && OPERATOR_VIM
            .iter()
            .any(|(m, pat)| m == method && segments_match(pat, p))
    {
        return Ok(());
    }
    denied()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn access() -> Access {
        Access {
            default_role: Role::Viewer,
            admins: vec!["Administrator@vsphere.local".into()],
            operators: vec!["*@ops.example.com".into(), "CORP\\alice".into()],
            viewers: vec!["administrator@vsphere.local".into()],
        }
    }

    #[test]
    fn highest_listed_role_wins_else_default() {
        let a = access();
        assert_eq!(a.role_for("administrator@VSPHERE.local"), Role::Admin);
        assert_eq!(a.role_for("VSPHERE.LOCAL\\administrator"), Role::Admin);
        assert_eq!(a.role_for("bob@ops.example.com"), Role::Operator);
        assert_eq!(a.role_for("alice@corp"), Role::Operator);
        assert_eq!(a.role_for("bob@example.com"), Role::Viewer);
        assert_eq!(a.role_for("@ops.example.com"), Role::Viewer);
        assert_eq!(Access::default().role_for("anyone"), Role::Admin);
        let none = Access {
            default_role: Role::None,
            ..Access::default()
        };
        assert_eq!(none.role_for("x@y"), Role::None);
    }

    #[test]
    fn invalid_patterns_are_reported() {
        let a = Access {
            viewers: vec![
                "".into(),
                "a*b".into(),
                "*@".into(),
                "*".into(),
                "*@x.com".into(),
            ],
            ..Access::default()
        };
        assert_eq!(a.invalid_patterns(), vec!["", "a*b", "*@"]);
    }

    struct OpsLike;
    impl rassvet_ext_api::Extension for OpsLike {
        fn manifest(&self) -> rassvet_ext_api::Manifest {
            rassvet_ext_api::Manifest {
                id: "ops",
                name: "ops",
                version: "0",
                description: "",
                service_types: &[],
            }
        }
        fn nav(&self) -> Vec<rassvet_ext_api::NavItem> {
            vec![]
        }
        fn operator_routes(&self) -> &'static [(&'static str, &'static str)] {
            &[("POST", "alerts/*/notes"), ("DELETE", "alerts/*/notes/*")]
        }
    }

    #[test]
    fn extension_operator_routes() {
        let exts: Vec<std::sync::Arc<dyn rassvet_ext_api::Extension>> =
            vec![std::sync::Arc::new(OpsLike)];
        let ok = |r, m: Method, p: &str| allows(r, &m, p, None, &exts).is_ok();
        assert!(ok(
            Role::Operator,
            Method::POST,
            "/ext/ops/alerts/a-1/notes"
        ));
        assert!(ok(
            Role::Operator,
            Method::DELETE,
            "/ext/ops/alerts/a-1/notes/n-2"
        ));
        assert!(ok(Role::Viewer, Method::GET, "/ext/ops/alerts"));
        assert!(!ok(Role::Viewer, Method::POST, "/ext/ops/alerts/a-1/notes"));
        assert!(!ok(
            Role::Operator,
            Method::POST,
            "/ext/ops/alerts/a-1/other"
        ));
        assert!(!ok(
            Role::Operator,
            Method::DELETE,
            "/ext/ops/alerts/a-1/notes"
        ));
        assert!(!ok(
            Role::Operator,
            Method::POST,
            "/ext/vks/alerts/a-1/notes"
        ));
        assert!(ok(Role::Admin, Method::POST, "/ext/ops/anything"));
    }

    #[test]
    fn viewers_read_and_operators_run_vms() {
        let ok = |r, m: Method, p: &str, q| allows(r, &m, p, q, &[]).is_ok();
        // Everyone but `none` reads; nothing outside /platform and /ext is guarded.
        assert!(ok(Role::Viewer, Method::GET, "/platform/vim/vc1/vms", None));
        assert!(!ok(Role::None, Method::GET, "/platform/summary", None));
        assert!(ok(Role::None, Method::POST, "/auth/logout", None));
        assert!(ok(Role::Viewer, Method::PUT, "/session/prefs/theme", None));
        // Viewer: no changes, POSTs that only read are fine.
        assert!(!ok(
            Role::Viewer,
            Method::POST,
            "/platform/vsphere/vc1/vcenter/vm/vm-1/power",
            Some("action=start")
        ));
        assert!(!ok(
            Role::Viewer,
            Method::POST,
            "/platform/vim/vc1/vms/vm-1/snapshots",
            None
        ));
        assert!(!ok(
            Role::Viewer,
            Method::POST,
            "/platform/vcf/domains",
            None
        ));
        assert!(!ok(Role::Viewer, Method::POST, "/ext/monitors/x", None));
        // Operator: VM power, snapshots, questions, alarms; not deleting VMs or hosts.
        assert!(ok(
            Role::Operator,
            Method::POST,
            "/platform/vsphere/vc1/vcenter/vm/vm-1/power",
            Some("action=start")
        ));
        assert!(ok(
            Role::Operator,
            Method::POST,
            "/platform/vsphere/vc1/vcenter/vm/vm-1/guest/power",
            Some("action=reboot")
        ));
        assert!(!ok(
            Role::Operator,
            Method::DELETE,
            "/platform/vsphere/vc1/vcenter/vm/vm-1",
            None
        ));
        assert!(ok(
            Role::Operator,
            Method::POST,
            "/platform/vim/vc1/vms/vm-1/snapshots",
            None
        ));
        assert!(ok(
            Role::Operator,
            Method::DELETE,
            "/platform/vim/vc1/snapshots/snapshot-3",
            None
        ));
        assert!(ok(
            Role::Operator,
            Method::POST,
            "/platform/vim/vc1/snapshots/snapshot-3/revert",
            None
        ));
        assert!(ok(
            Role::Operator,
            Method::POST,
            "/platform/vim/vc1/alarms/acknowledge",
            None
        ));
        assert!(!ok(
            Role::Operator,
            Method::POST,
            "/platform/vim/vc1/hosts/host-1/power",
            None
        ));
        assert!(!ok(
            Role::Operator,
            Method::POST,
            "/platform/vim/vc1/vms/vm-1/snapshots/x",
            None
        ));
        assert!(!ok(
            Role::Operator,
            Method::POST,
            "/platform/vcf/domains",
            None
        ));
        assert!(!ok(Role::Operator, Method::POST, "/ext/monitors/x", None));
        // Encoded paths are decoded before matching, never matched as raw text.
        assert!(!ok(
            Role::Operator,
            Method::POST,
            "/platform/vim/vc1/vms/vm-1%2Fx/snapshots",
            None
        ));
        assert!(!ok(
            Role::Operator,
            Method::POST,
            "/platform/vim/vc1/vms/%ZZ/snapshots",
            None
        ));
        assert!(ok(
            Role::Admin,
            Method::DELETE,
            "/platform/vim/vc1/datacenters/dc-1",
            None
        ));
    }
}
