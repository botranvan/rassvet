//! Roles of VMware clouds (vCenter, ESXi, VCF), read from the platform at sign-in, as
//! OpenStack's come from Keystone: an admin of the platform gets Rassvet's admin screens, any
//! other account the user screens. vCenter, the SDDC Manager and NSX still check every call
//! against the account's own permissions; Rassvet's split only decides what is shown, and
//! keeps calls made with a service account (NSX `nsx_auth = "service"`) to admins.
//!
//! * vCenter: admin when the session holds `Authorization.ModifyPermissions` on the inventory
//!   root (`AuthorizationManager.HasPrivilegeOnEntities` with its own session key), so roles
//!   given through SSO groups count. The Administrator role has it; roles that only manage
//!   some objects don't.
//! * ESXi: the host's account (its `AuthorizationManager` has no such check): admin.
//! * VCF: admin when the SDDC Manager lists the user (by the name vCenter confirmed) with the
//!   ADMIN or OPERATOR role, or the account is an admin of one of its vCenter Servers. The
//!   SDDC Manager has no call for the caller's own role, and roles given only to a group are
//!   not resolved there; the vCenter check covers those.

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// What the platform makes of the signed-in account.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct PlatformRole {
    /// Admin screens (and service-account calls).
    pub admin: bool,
    /// The role as the platform names it, for the UI, e.g. `SDDC Manager OPERATOR`.
    #[serde(default)]
    pub label: Option<String>,
}

/// The vCenter privileges that make an admin in Rassvet (on the inventory root).
pub const VCENTER_ADMIN: &[&str] = &["Authorization.ModifyPermissions"];

/// SDDC Manager roles that get the admin screens (the SDDC Manager limits OPERATOR itself).
const SDDC_ADMIN_ROLES: &[&str] = &["ADMIN", "OPERATOR"];

/// The role of a vCenter session; not admin when vCenter can't tell (logged).
pub async fn of_vcenter(
    c: &rassvet_vsphere_client::Vsphere,
    s: &rassvet_vsphere_client::Session,
) -> PlatformRole {
    match c.has_root_privileges(s, VCENTER_ADMIN).await {
        Ok(admin) => PlatformRole {
            admin,
            label: Some(
                if admin {
                    "vCenter administrator"
                } else {
                    "vCenter user"
                }
                .into(),
            ),
        },
        Err(e) => {
            tracing::warn!(error = %e, user = %s.user, "reading the vCenter privileges failed; signed in without the admin screens");
            PlatformRole {
                admin: false,
                label: Some("vCenter user (privileges unknown)".into()),
            }
        }
    }
}

/// The SDDC Manager role of `user` (as vCenter spells it) from `GET /v1/users` and
/// `GET /v1/roles`: the role name of the USER entry with that name, if any.
pub fn sddc_role(users: &Value, roles: &Value, user: &str) -> Option<String> {
    let user = normalize(user);
    let entry = users["elements"].as_array()?.iter().find(|u| {
        u["type"]
            .as_str()
            .is_some_and(|t| t.eq_ignore_ascii_case("USER"))
            && entry_name(u).is_some_and(|n| n == user)
    })?;
    let id = entry["role"]["id"].as_str()?;
    roles["elements"]
        .as_array()?
        .iter()
        .find(|r| r["id"].as_str() == Some(id))
        .and_then(|r| r["name"].as_str())
        .map(str::to_ascii_uppercase)
}

/// A user entry's name as `user@domain`: `name` when it carries the domain, else with `domain`.
fn entry_name(u: &Value) -> Option<String> {
    let name = u["name"].as_str().filter(|n| !n.trim().is_empty())?;
    if name.contains('@') || name.contains('\\') {
        return Some(normalize(name));
    }
    match u["domain"].as_str().filter(|d| !d.trim().is_empty()) {
        Some(d) => Some(normalize(&format!("{name}@{d}"))),
        None => Some(normalize(name)),
    }
}

pub fn sddc_admin(role: &str) -> bool {
    SDDC_ADMIN_ROLES.contains(&role)
}

/// `DOMAIN\user` → `user@domain`, lower case, so either spelling matches.
pub fn normalize(user: &str) -> String {
    let user = user.trim();
    match user.split_once('\\') {
        Some((domain, name)) if !domain.is_empty() && !name.is_empty() => {
            format!("{name}@{domain}").to_lowercase()
        }
        _ => user.to_lowercase(),
    }
}

/// Calls only admins make through Rassvet: NSX (its pages are admin screens, and in service
/// mode the calls use Rassvet's service account, not the user's own permissions).
pub fn allows(admin: bool, path: &str) -> Result<(), String> {
    if !admin && path.starts_with("/platform/nsx/") {
        return Err(
            "NSX is managed from the admin screens: your account is not an admin of this cloud"
                .into(),
        );
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn sddc_roles_by_confirmed_name() {
        let roles = json!({"elements": [
            {"id": "r-admin", "name": "ADMIN"},
            {"id": "r-op", "name": "OPERATOR"},
            {"id": "r-view", "name": "VIEWER"},
        ]});
        let users = json!({"elements": [
            {"name": "administrator", "domain": "vsphere.local", "type": "USER", "role": {"id": "r-admin"}},
            {"name": "op@rainpole.io", "domain": "rainpole.io", "type": "USER", "role": {"id": "r-op"}},
            {"name": "viewers", "domain": "rainpole.io", "type": "GROUP", "role": {"id": "r-admin"}},
            {"name": "svc", "type": "SERVICE", "role": {"id": "r-admin"}},
        ]});
        let role = |u: &str| sddc_role(&users, &roles, u);
        assert_eq!(
            role("VSPHERE.LOCAL\\Administrator").as_deref(),
            Some("ADMIN")
        );
        assert_eq!(
            role("administrator@vsphere.local").as_deref(),
            Some("ADMIN")
        );
        assert_eq!(role("RAINPOLE.IO\\op").as_deref(), Some("OPERATOR"));
        // Groups and service accounts are not the signed-in user.
        assert_eq!(role("viewers@rainpole.io"), None);
        assert_eq!(role("svc"), None);
        assert_eq!(role("someone@vsphere.local"), None);
        assert!(sddc_admin("ADMIN") && sddc_admin("OPERATOR") && !sddc_admin("VIEWER"));
    }

    #[test]
    fn nsx_is_for_admins() {
        assert!(allows(false, "/platform/nsx/n1/policy/api/v1/infra/segments").is_err());
        assert!(allows(true, "/platform/nsx/n1/policy/api/v1/infra/segments").is_ok());
        assert!(allows(false, "/platform/vsphere/vc1/vcenter/vm").is_ok());
        assert!(allows(false, "/platform/vcf/domains").is_ok());
    }
}
