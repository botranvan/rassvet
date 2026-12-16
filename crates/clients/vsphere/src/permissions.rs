//! Permissions on inventory objects through vCenter's `AuthorizationManager` (vim25): the
//! roles, the permissions that apply to an object (set on it or inherited from a parent), and
//! setting or removing a user's or group's permission on it.

use reqwest::StatusCode;
use serde::{Deserialize, Serialize};

use crate::{
    Error, Result, Session, Vsphere,
    soap::escape,
    vim::{bad, check},
    xml::Element,
};

/// Object types permissions can be read and set on here.
pub const ENTITY_TYPES: &[&str] = &[
    "VirtualMachine",
    "Folder",
    "Datacenter",
    "ClusterComputeResource",
    "HostSystem",
    "ResourcePool",
    "Datastore",
    "DistributedVirtualPortgroup",
    "VmwareDistributedVirtualSwitch",
    "Network",
];

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Role {
    pub id: i32,
    pub name: String,
    pub label: String,
    pub summary: String,
    /// Built in (Administrator, Read-only, No access, …): can't be changed.
    pub system: bool,
    pub privileges: usize,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Permission {
    /// `DOMAIN\name` as vCenter reports it.
    pub principal: String,
    pub group: bool,
    pub role: i32,
    pub propagate: bool,
    /// Where it is set: this object, or a parent it is inherited from.
    pub entity: String,
    pub entity_type: String,
    /// The name of the object it is set on (empty when it can't be read).
    pub entity_name: String,
    pub inherited: bool,
}

#[derive(Debug, Clone, Deserialize)]
pub struct PermissionSpec {
    pub principal: String,
    #[serde(default)]
    pub group: bool,
    pub role: i32,
    #[serde(default = "yes")]
    pub propagate: bool,
}

fn yes() -> bool {
    true
}

/// A user or group name: `DOMAIN\name` or `name@domain`, 3–256 characters, letters, digits
/// and `.`, `_`, `-`, `@`, `\`, space.
pub fn principal_ok(p: &str) -> bool {
    if p.chars().any(char::is_control) {
        return false;
    }
    let p = p.trim();
    (3..=256).contains(&p.len())
        && (p.contains('\\') || p.contains('@'))
        && p.chars()
            .all(|c| c.is_alphanumeric() || matches!(c, '.' | '_' | '-' | '@' | '\\' | ' '))
        && !p.starts_with(['\\', '@'])
        && !p.ends_with(['\\', '@'])
}

fn entity_ok(ty: &str, id: &str) -> Result<()> {
    if !ENTITY_TYPES.contains(&ty) {
        return Err(bad("permissions can't be set on this kind of object"));
    }
    check("object", id)
}

fn role(e: &Element) -> Option<Role> {
    let info = e.child("info");
    Some(Role {
        id: e.child_text("roleId")?.parse().ok()?,
        name: e.child_text("name").unwrap_or_default(),
        label: info.and_then(|i| i.child_text("label")).unwrap_or_default(),
        summary: info
            .and_then(|i| i.child_text("summary"))
            .unwrap_or_default(),
        system: e.child_text("system").as_deref() == Some("true"),
        privileges: e.all("privilege").count(),
    })
}

fn permission(e: &Element, entity: &str) -> Option<Permission> {
    let on = e.child("entity")?;
    let id = on.text();
    Some(Permission {
        principal: e.child_text("principal")?,
        group: e.child_text("group").as_deref() == Some("true"),
        role: e.child_text("roleId")?.parse().ok()?,
        propagate: e.child_text("propagate").as_deref() == Some("true"),
        inherited: id != entity,
        entity_type: on.attr("type").unwrap_or_default().to_owned(),
        entity_name: String::new(),
        entity: id,
    })
}

impl Vsphere {
    fn authorization_manager(&self, s: &Session) -> Result<String> {
        Ok(self
            .vim(s)?
            .authorization_manager
            .clone()
            .unwrap_or_else(|| "AuthorizationManager".into()))
    }

    /// vCenter's roles, built-in first.
    pub async fn roles(&self, s: &Session) -> Result<Vec<Role>> {
        let am = self.authorization_manager(s)?;
        let val = self
            .property(s, "AuthorizationManager", &am, "roleList")
            .await?;
        let mut out: Vec<Role> = val
            .map(|v| v.elements().filter_map(role).collect())
            .unwrap_or_default();
        out.sort_by(|a, b| b.system.cmp(&a.system).then(a.name.cmp(&b.name)));
        Ok(out)
    }

    /// The permissions that apply to an object: set on it and inherited.
    pub async fn permissions(&self, s: &Session, ty: &str, id: &str) -> Result<Vec<Permission>> {
        entity_ok(ty, id)?;
        let am = self.authorization_manager(s)?;
        let root = self
            .vim_call(
                s,
                &format!(
                    r#"<urn:RetrieveEntityPermissions><urn:_this type="AuthorizationManager">{}</urn:_this><urn:entity type="{ty}">{}</urn:entity><urn:inherited>true</urn:inherited></urn:RetrieveEntityPermissions>"#,
                    escape(&am),
                    escape(id)
                ),
            )
            .await?;
        let Some(resp) = root.find("RetrieveEntityPermissionsResponse") else {
            return Ok(vec![]);
        };
        let mut out: Vec<Permission> = resp
            .all("returnval")
            .filter_map(|e| permission(e, id))
            .collect();
        // Name the parents permissions are inherited from.
        let mut objs: Vec<(String, String)> = out
            .iter()
            .filter(|p| {
                crate::vim::moref_ok(&p.entity) && ENTITY_TYPES.contains(&p.entity_type.as_str())
            })
            .map(|p| (p.entity_type.clone(), p.entity.clone()))
            .collect();
        objs.sort();
        objs.dedup();
        if !objs.is_empty() {
            let mut types: Vec<&str> = objs.iter().map(|(t, _)| t.as_str()).collect();
            types.sort();
            types.dedup();
            let paths: Vec<(&str, &[&str])> = types.iter().map(|t| (*t, &["name"][..])).collect();
            if let Ok(got) = self.properties_many(s, &objs, &paths).await {
                for p in &mut out {
                    if let Some(o) = got.iter().find(|o| o.id == p.entity) {
                        p.entity_name = o.get("name").map(Element::text).unwrap_or_default();
                    }
                }
            }
        }
        out.sort_by(|a, b| {
            a.inherited
                .cmp(&b.inherited)
                .then(a.principal.to_lowercase().cmp(&b.principal.to_lowercase()))
        });
        Ok(out)
    }

    /// Gives a user or group a role on an object (replacing a permission it has there).
    pub async fn set_permission(
        &self,
        s: &Session,
        ty: &str,
        id: &str,
        p: &PermissionSpec,
    ) -> Result<()> {
        entity_ok(ty, id)?;
        if !principal_ok(&p.principal) {
            return Err(bad("give the user or group as DOMAIN\\name or name@domain"));
        }
        let roles = self.roles(s).await?;
        if !roles.iter().any(|r| r.id == p.role) {
            return Err(Error::Api {
                status: StatusCode::BAD_REQUEST,
                message: format!("vCenter has no role {}", p.role),
            });
        }
        let am = self.authorization_manager(s)?;
        self.vim_call(
            s,
            &format!(
                r#"<urn:SetEntityPermissions><urn:_this type="AuthorizationManager">{}</urn:_this><urn:entity type="{ty}">{}</urn:entity><urn:permission><urn:principal>{}</urn:principal><urn:group>{}</urn:group><urn:roleId>{}</urn:roleId><urn:propagate>{}</urn:propagate></urn:permission></urn:SetEntityPermissions>"#,
                escape(&am),
                escape(id),
                escape(p.principal.trim()),
                p.group,
                p.role,
                p.propagate
            ),
        )
        .await
        .map(|_| ())
    }

    /// Removes the permission a user or group has on an object (not inherited ones).
    pub async fn remove_permission(
        &self,
        s: &Session,
        ty: &str,
        id: &str,
        principal: &str,
        group: bool,
    ) -> Result<()> {
        entity_ok(ty, id)?;
        if !principal_ok(principal) {
            return Err(bad("invalid user or group"));
        }
        let am = self.authorization_manager(s)?;
        self.vim_call(
            s,
            &format!(
                r#"<urn:RemoveEntityPermission><urn:_this type="AuthorizationManager">{}</urn:_this><urn:entity type="{ty}">{}</urn:entity><urn:user>{}</urn:user><urn:isGroup>{group}</urn:isGroup></urn:RemoveEntityPermission>"#,
                escape(&am),
                escape(id),
                escape(principal.trim())
            ),
        )
        .await
        .map(|_| ())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn checks_principals() {
        for ok in [
            "VSPHERE.LOCAL\\ops",
            "ops@vsphere.local",
            "RAINPOLE\\VM Admins",
        ] {
            assert!(principal_ok(ok), "{ok}");
        }
        for bad in ["ops", "\\ops", "ops@", "a<b@x", "x@y\n", "ab"] {
            assert!(!principal_ok(bad), "{bad:?}");
        }
    }

    #[test]
    fn parses_permissions() {
        let xml = crate::xml::parse(r#"<r><returnval><entity type="Folder">group-d1</entity><principal>VSPHERE.LOCAL\Administrators</principal><group>true</group><roleId>-1</roleId><propagate>true</propagate></returnval></r>"#).unwrap();
        let p = permission(xml.find("returnval").unwrap(), "vm-1").unwrap();
        assert!(p.inherited && p.group && p.propagate);
        assert_eq!((p.role, p.entity_type.as_str()), (-1, "Folder"));
    }
}
