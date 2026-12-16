//! Custom attributes (vim25 `CustomFieldsManager`): the definitions (for VMs or for every
//! object type) and their values on VMs.

use serde::Serialize;

use crate::{
    Error, Result, Session, Vsphere,
    soap::escape,
    vim::{bad, check},
    xml::Element,
};

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct CustomField {
    pub key: i32,
    pub name: String,
    /// `VirtualMachine`, another managed object type, or empty for every type.
    pub object_type: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct CustomValue {
    pub key: i32,
    pub value: String,
}

/// Object types a definition may be limited to here.
pub const FIELD_TYPES: &[&str] = &["", "VirtualMachine", "HostSystem"];

/// A definition name: 1–80 characters, no control characters, no surrounding spaces.
pub fn field_name_ok(n: &str) -> bool {
    !n.is_empty() && n.chars().count() <= 80 && n.trim() == n && !n.chars().any(char::is_control)
}

/// A value: at most 1024 characters, no control characters but newlines.
pub fn field_value_ok(v: &str) -> bool {
    v.chars().count() <= 1024 && !v.chars().any(|c| c.is_control() && c != '\n')
}

fn field(e: &Element) -> Option<CustomField> {
    Some(CustomField {
        key: e.child_text("key")?.parse().ok()?,
        name: e.child_text("name").unwrap_or_default(),
        object_type: e.child_text("managedObjectType").unwrap_or_default(),
    })
}

impl Vsphere {
    fn custom_fields_manager(&self, s: &Session) -> Result<String> {
        Ok(self
            .vim(s)?
            .custom_fields_manager
            .clone()
            .unwrap_or_else(|| "CustomFieldsManager".into()))
    }

    /// Every custom attribute definition.
    pub async fn custom_fields(&self, s: &Session) -> Result<Vec<CustomField>> {
        let cfm = self.custom_fields_manager(s)?;
        let mut out: Vec<CustomField> = self
            .property(s, "CustomFieldsManager", &cfm, "field")
            .await?
            .map(|l| l.elements().filter_map(field).collect())
            .unwrap_or_default();
        out.sort_by_key(|f| f.name.to_lowercase());
        Ok(out)
    }

    async fn known_field(&self, s: &Session, key: i32) -> Result<CustomField> {
        self.custom_fields(s)
            .await?
            .into_iter()
            .find(|f| f.key == key)
            .ok_or_else(|| Error::Api {
                status: reqwest::StatusCode::NOT_FOUND,
                message: format!("vCenter has no custom attribute {key}"),
            })
    }

    /// `AddCustomFieldDef`; answers the new definition.
    pub async fn add_custom_field(
        &self,
        s: &Session,
        name: &str,
        object_type: &str,
    ) -> Result<CustomField> {
        if !field_name_ok(name) {
            return Err(bad("the name must be 1 to 80 characters"));
        }
        if !FIELD_TYPES.contains(&object_type) {
            return Err(bad("unknown object type"));
        }
        let cfm = self.custom_fields_manager(s)?;
        let mo = if object_type.is_empty() {
            String::new()
        } else {
            format!("<urn:moType>{object_type}</urn:moType>")
        };
        let root = self
            .vim_call(
                s,
                &format!(
                    r#"<urn:AddCustomFieldDef><urn:_this type="CustomFieldsManager">{}</urn:_this><urn:name>{}</urn:name>{mo}</urn:AddCustomFieldDef>"#,
                    escape(&cfm),
                    escape(name)
                ),
            )
            .await?;
        root.find("returnval")
            .and_then(field)
            .ok_or_else(|| Error::InvalidResponse("AddCustomFieldDef answered no field".into()))
    }

    /// `RenameCustomFieldDef`.
    pub async fn rename_custom_field(&self, s: &Session, key: i32, name: &str) -> Result<()> {
        if !field_name_ok(name) {
            return Err(bad("the name must be 1 to 80 characters"));
        }
        self.known_field(s, key).await?;
        let cfm = self.custom_fields_manager(s)?;
        self.vim_call(
            s,
            &format!(
                r#"<urn:RenameCustomFieldDef><urn:_this type="CustomFieldsManager">{}</urn:_this><urn:key>{key}</urn:key><urn:name>{}</urn:name></urn:RenameCustomFieldDef>"#,
                escape(&cfm),
                escape(name)
            ),
        )
        .await
        .map(|_| ())
    }

    /// `RemoveCustomFieldDef`: the attribute and its values on every object go.
    pub async fn remove_custom_field(&self, s: &Session, key: i32) -> Result<()> {
        self.known_field(s, key).await?;
        let cfm = self.custom_fields_manager(s)?;
        self.vim_call(
            s,
            &format!(
                r#"<urn:RemoveCustomFieldDef><urn:_this type="CustomFieldsManager">{}</urn:_this><urn:key>{key}</urn:key></urn:RemoveCustomFieldDef>"#,
                escape(&cfm)
            ),
        )
        .await
        .map(|_| ())
    }

    /// The custom attribute values set on a VM.
    pub async fn vm_custom_values(&self, s: &Session, vm: &str) -> Result<Vec<CustomValue>> {
        check("VM", vm)?;
        Ok(self
            .property(s, "VirtualMachine", vm, "customValue")
            .await?
            .map(|l| {
                l.elements()
                    .filter_map(|e| {
                        Some(CustomValue {
                            key: e.child_text("key")?.parse().ok()?,
                            value: e.child_text("value").unwrap_or_default(),
                        })
                    })
                    .collect()
            })
            .unwrap_or_default())
    }

    /// `SetField` on a VM (an empty value clears it). The definition must apply to VMs.
    pub async fn set_vm_custom_value(
        &self,
        s: &Session,
        vm: &str,
        key: i32,
        value: &str,
    ) -> Result<()> {
        check("VM", vm)?;
        if !field_value_ok(value) {
            return Err(bad(
                "the value must be at most 1024 characters, without control characters other than new lines",
            ));
        }
        let f = self.known_field(s, key).await?;
        if !f.object_type.is_empty() && f.object_type != "VirtualMachine" {
            return Err(bad(&format!(
                "{} is not an attribute of virtual machines",
                f.name
            )));
        }
        let cfm = self.custom_fields_manager(s)?;
        self.vim_call(
            s,
            &format!(
                r#"<urn:SetField><urn:_this type="CustomFieldsManager">{}</urn:_this><urn:entity type="VirtualMachine">{}</urn:entity><urn:key>{key}</urn:key><urn:value>{}</urn:value></urn:SetField>"#,
                escape(&cfm),
                escape(vm),
                escape(value)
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
    fn names_and_values() {
        assert!(field_name_ok("Backup policy"));
        assert!(!field_name_ok(""));
        assert!(!field_name_ok(" x"));
        assert!(!field_name_ok("a\tb"));
        assert!(field_value_ok("daily\nweekly"));
        assert!(field_value_ok(""));
        assert!(!field_value_ok("a\u{0}"));
        assert!(!field_value_ok(&"x".repeat(1025)));
    }
}
