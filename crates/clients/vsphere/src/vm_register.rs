//! Registering a VM from its `.vmx` file in a datastore (`Folder.RegisterVM_Task`) and
//! removing a VM from the inventory without deleting its files (`VirtualMachine.UnregisterVM`).

use reqwest::StatusCode;
use serde::Deserialize;

use crate::{
    Error, Result, Session, Vsphere,
    datastore_files::file_path_ok,
    soap::escape,
    vim::{bad, check},
};

/// What `POST vms/register` takes.
#[derive(Debug, Clone, Deserialize)]
pub struct RegisterSpec {
    /// The datastore holding the `.vmx` file.
    pub datastore: String,
    /// The `.vmx` file's path inside the datastore (`web-01/web-01.vmx`).
    pub path: String,
    /// The inventory name; vCenter takes the one in the `.vmx` file when empty.
    #[serde(default)]
    pub name: String,
    /// The VM folder to put it in.
    pub folder: String,
    /// The resource pool it runs in (a cluster's root pool for "the cluster").
    pub pool: String,
    /// Optional host (needed by clusters without DRS).
    #[serde(default)]
    pub host: Option<String>,
}

/// A VM name: 1–80 characters, no control characters (empty: the `.vmx` file's name).
pub fn vm_name_ok(n: &str) -> bool {
    n.chars().count() <= 80 && !n.chars().any(char::is_control) && n.trim() == n
}

impl RegisterSpec {
    pub fn check(&self) -> Result<()> {
        check("datastore", &self.datastore)?;
        check("folder", &self.folder)?;
        check("resource pool", &self.pool)?;
        if let Some(h) = &self.host {
            check("host", h)?;
        }
        if !file_path_ok(&self.path) || !self.path.to_ascii_lowercase().ends_with(".vmx") {
            return Err(bad("choose a .vmx file in the datastore"));
        }
        if !vm_name_ok(&self.name) {
            return Err(bad(
                "the name must be at most 80 characters, without control characters or surrounding spaces",
            ));
        }
        Ok(())
    }
}

impl Vsphere {
    /// Registers the VM whose `.vmx` file is at `spec.path`; answers the task (its result is
    /// the new VM).
    pub async fn register_vm(&self, s: &Session, spec: &RegisterSpec) -> Result<String> {
        spec.check()?;
        let (ds_name, _) = self.datastore_place(s, &spec.datastore).await?;
        let name = if spec.name.is_empty() {
            String::new()
        } else {
            format!("<urn:name>{}</urn:name>", escape(&spec.name))
        };
        let host = spec
            .host
            .as_ref()
            .map(|h| format!(r#"<urn:host type="HostSystem">{}</urn:host>"#, escape(h)))
            .unwrap_or_default();
        self.task_call(
            s,
            "RegisterVM_Task",
            "Folder",
            &spec.folder,
            &format!(
                r#"<urn:path>{}</urn:path>{name}<urn:asTemplate>false</urn:asTemplate><urn:pool type="ResourcePool">{}</urn:pool>{host}"#,
                escape(&format!("[{ds_name}] {}", spec.path)),
                escape(&spec.pool)
            ),
        )
        .await
    }

    /// Removes a powered-off VM from the inventory; its files stay on the datastore.
    pub async fn unregister_vm(&self, s: &Session, vm: &str) -> Result<()> {
        check("VM", vm)?;
        let state = self
            .property(s, "VirtualMachine", vm, "runtime.powerState")
            .await?
            .map(|e| e.text())
            .ok_or_else(|| Error::Api {
                status: StatusCode::NOT_FOUND,
                message: format!("VM {vm} not found"),
            })?;
        if state != "poweredOff" {
            return Err(Error::Api {
                status: StatusCode::CONFLICT,
                message: "power the virtual machine off first".into(),
            });
        }
        self.vim_call(
            s,
            &format!(
                r#"<urn:UnregisterVM><urn:_this type="VirtualMachine">{}</urn:_this></urn:UnregisterVM>"#,
                escape(vm)
            ),
        )
        .await
        .map(|_| ())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spec(path: &str, name: &str) -> RegisterSpec {
        RegisterSpec {
            datastore: "datastore-1".into(),
            path: path.into(),
            name: name.into(),
            folder: "group-v3".into(),
            pool: "resgroup-8".into(),
            host: None,
        }
    }

    #[test]
    fn checks_register_specs() {
        assert!(spec("web-01/web-01.vmx", "").check().is_ok());
        assert!(spec("web-01/web-01.VMX", "web 01").check().is_ok());
        assert!(spec("web-01/web-01.vmdk", "").check().is_err());
        assert!(spec("../x.vmx", "").check().is_err());
        assert!(spec("/abs/x.vmx", "").check().is_err());
        assert!(spec("[ds] x.vmx", "").check().is_err());
        assert!(spec("x.vmx", " pad").check().is_err());
        assert!(spec("x.vmx", "a\nb").check().is_err());
        let mut s = spec("x.vmx", "");
        s.pool = "bad id/../".into();
        assert!(s.check().is_err());
    }
}
