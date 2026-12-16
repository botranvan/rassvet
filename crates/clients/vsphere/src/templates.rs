//! vCenter VM templates (inventory VMs with `config.template`, not content library items):
//! listing (through a `ViewManager` container view), converting a VM to a template and back,
//! deploying a VM from one (`CloneVM_Task`) and deleting one. Also disk consolidation and
//! renaming datastores and clusters.

use reqwest::StatusCode;
use serde::{Deserialize, Serialize};

use crate::{
    Error, Result, Session, Vsphere,
    soap::escape,
    vim::{bad, check, moref_ok},
    vm_register::vm_name_ok,
    xml::Element,
};

/// Most VMs looked at when listing templates.
pub const MAX_VMS: usize = 20_000;

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct VmTemplate {
    pub vm: String,
    pub name: String,
    pub guest: String,
    pub cpu: u32,
    pub memory_mb: u64,
    pub notes: String,
    /// The VM folder it is in.
    pub folder: Option<String>,
}

/// What deploying a template takes.
#[derive(Debug, Clone, Deserialize)]
pub struct DeploySpec {
    pub name: String,
    pub folder: String,
    pub pool: String,
    /// Optional: the template's datastore when empty.
    #[serde(default)]
    pub datastore: Option<String>,
    #[serde(default)]
    pub host: Option<String>,
    #[serde(default)]
    pub power_on: bool,
}

impl DeploySpec {
    pub fn check(&self) -> Result<()> {
        if self.name.is_empty() || !vm_name_ok(&self.name) {
            return Err(bad(
                "the name must be 1 to 80 characters, without control characters or surrounding spaces",
            ));
        }
        check("folder", &self.folder)?;
        check("resource pool", &self.pool)?;
        if let Some(d) = &self.datastore {
            check("datastore", d)?;
        }
        if let Some(h) = &self.host {
            check("host", h)?;
        }
        Ok(())
    }

    /// The `CloneVM_Task` arguments (WSDL order: folder, name, spec; spec: location,
    /// template, powerOn; location: datastore, pool, host).
    fn xml(&self) -> String {
        let ds = self
            .datastore
            .as_ref()
            .map(|d| {
                format!(
                    r#"<urn:datastore type="Datastore">{}</urn:datastore>"#,
                    escape(d)
                )
            })
            .unwrap_or_default();
        let host = self
            .host
            .as_ref()
            .map(|h| format!(r#"<urn:host type="HostSystem">{}</urn:host>"#, escape(h)))
            .unwrap_or_default();
        format!(
            r#"<urn:folder type="Folder">{}</urn:folder><urn:name>{}</urn:name><urn:spec><urn:location>{ds}<urn:pool type="ResourcePool">{}</urn:pool>{host}</urn:location><urn:template>false</urn:template><urn:powerOn>{}</urn:powerOn></urn:spec>"#,
            escape(&self.folder),
            escape(&self.name),
            escape(&self.pool),
            self.power_on
        )
    }
}

/// Entities that can be renamed here, with the longest name vSphere takes for each.
pub const RENAMABLE: &[(&str, usize)] = &[("Datastore", 42), ("ClusterComputeResource", 80)];

fn num(o: Option<&Element>) -> u64 {
    o.and_then(|e| e.text().parse().ok()).unwrap_or(0)
}

impl Vsphere {
    /// Every VM of the vCenter (a container view on the root folder, destroyed after).
    async fn all_vms(&self, s: &Session) -> Result<Vec<String>> {
        let v = self.vim(s)?;
        let vm_mgr = v
            .view_manager
            .clone()
            .unwrap_or_else(|| "ViewManager".into());
        let root = v.root_folder.clone().unwrap_or_else(|| "group-d1".into());
        let created = self
            .vim_call(
                s,
                &format!(
                    r#"<urn:CreateContainerView><urn:_this type="ViewManager">{}</urn:_this><urn:container type="Folder">{}</urn:container><urn:type>VirtualMachine</urn:type><urn:recursive>true</urn:recursive></urn:CreateContainerView>"#,
                    escape(&vm_mgr),
                    escape(&root)
                ),
            )
            .await?;
        let view = created
            .find("returnval")
            .map(Element::text)
            .filter(|t| view_ref_ok(t))
            .ok_or_else(|| Error::InvalidResponse("CreateContainerView answered no view".into()))?;
        let got = self.property(s, "ContainerView", &view, "view").await;
        // Views live until destroyed or the session ends: destroy it whatever happened.
        let _ = self
            .vim_call(
                s,
                &format!(
                    r#"<urn:DestroyView><urn:_this type="ContainerView">{}</urn:_this></urn:DestroyView>"#,
                    escape(&view)
                ),
            )
            .await;
        let mut ids: Vec<String> = got?
            .map(|l| {
                l.elements()
                    .map(Element::text)
                    .filter(|t| moref_ok(t))
                    .collect()
            })
            .unwrap_or_default();
        ids.truncate(MAX_VMS);
        Ok(ids)
    }

    /// The vCenter's VM templates.
    pub async fn vm_templates(&self, s: &Session) -> Result<Vec<VmTemplate>> {
        let objs: Vec<(String, String)> = self
            .all_vms(s)
            .await?
            .into_iter()
            .map(|id| ("VirtualMachine".to_owned(), id))
            .collect();
        if objs.is_empty() {
            return Ok(vec![]);
        }
        let got = self
            .properties_many(
                s,
                &objs,
                &[(
                    "VirtualMachine",
                    &[
                        "name",
                        "config.template",
                        "config.guestFullName",
                        "config.hardware.numCPU",
                        "config.hardware.memoryMB",
                        "config.annotation",
                        "parent",
                    ],
                )],
            )
            .await?;
        let mut out: Vec<VmTemplate> = got
            .into_iter()
            .filter(|o| o.get("config.template").map(Element::text).as_deref() == Some("true"))
            .map(|o| VmTemplate {
                name: o.get("name").map(Element::text).unwrap_or_default(),
                guest: o
                    .get("config.guestFullName")
                    .map(Element::text)
                    .unwrap_or_default(),
                cpu: num(o.get("config.hardware.numCPU")) as u32,
                memory_mb: num(o.get("config.hardware.memoryMB")),
                notes: o
                    .get("config.annotation")
                    .map(Element::text)
                    .unwrap_or_default(),
                folder: o.get("parent").map(Element::text).filter(|t| moref_ok(t)),
                vm: o.id,
            })
            .collect();
        out.sort_by_key(|t| t.name.to_lowercase());
        Ok(out)
    }

    /// `config.template` and `runtime.powerState` of a VM (404 when it doesn't exist).
    async fn template_state(&self, s: &Session, vm: &str) -> Result<(bool, String)> {
        check("VM", vm)?;
        let objs = [("VirtualMachine".to_owned(), vm.to_owned())];
        let got = self
            .properties_many(
                s,
                &objs,
                &[("VirtualMachine", &["config.template", "runtime.powerState"])],
            )
            .await?;
        let o = got.first().ok_or_else(|| Error::Api {
            status: StatusCode::NOT_FOUND,
            message: format!("VM {vm} not found"),
        })?;
        Ok((
            o.get("config.template").map(Element::text).as_deref() == Some("true"),
            o.get("runtime.powerState")
                .map(Element::text)
                .unwrap_or_default(),
        ))
    }

    async fn must_be_template(&self, s: &Session, vm: &str, want: bool) -> Result<String> {
        let (template, power) = self.template_state(s, vm).await?;
        if template != want {
            return Err(Error::Api {
                status: StatusCode::CONFLICT,
                message: if want {
                    format!("{vm} is a virtual machine, not a template")
                } else {
                    format!("{vm} is already a template")
                },
            });
        }
        Ok(power)
    }

    /// `MarkAsTemplate`: a powered-off VM becomes a template.
    pub async fn mark_as_template(&self, s: &Session, vm: &str) -> Result<()> {
        if self.must_be_template(s, vm, false).await? != "poweredOff" {
            return Err(Error::Api {
                status: StatusCode::CONFLICT,
                message: "power the virtual machine off first".into(),
            });
        }
        self.vim_call(
            s,
            &format!(
                r#"<urn:MarkAsTemplate><urn:_this type="VirtualMachine">{}</urn:_this></urn:MarkAsTemplate>"#,
                escape(vm)
            ),
        )
        .await
        .map(|_| ())
    }

    /// `MarkAsVirtualMachine`: a template becomes a (powered-off) VM in `pool`.
    pub async fn mark_as_vm(
        &self,
        s: &Session,
        vm: &str,
        pool: &str,
        host: Option<&str>,
    ) -> Result<()> {
        check("resource pool", pool)?;
        if let Some(h) = host {
            check("host", h)?;
        }
        self.must_be_template(s, vm, true).await?;
        let host = host
            .map(|h| format!(r#"<urn:host type="HostSystem">{}</urn:host>"#, escape(h)))
            .unwrap_or_default();
        self.vim_call(
            s,
            &format!(
                r#"<urn:MarkAsVirtualMachine><urn:_this type="VirtualMachine">{}</urn:_this><urn:pool type="ResourcePool">{}</urn:pool>{host}</urn:MarkAsVirtualMachine>"#,
                escape(vm),
                escape(pool)
            ),
        )
        .await
        .map(|_| ())
    }

    /// `CloneVM_Task` from a template; the task (its result is the new VM).
    pub async fn deploy_template(
        &self,
        s: &Session,
        vm: &str,
        spec: &DeploySpec,
    ) -> Result<String> {
        spec.check()?;
        self.must_be_template(s, vm, true).await?;
        self.task_call(s, "CloneVM_Task", "VirtualMachine", vm, &spec.xml())
            .await
    }

    /// `Destroy_Task` on a template (its files are deleted); refused for VMs.
    pub async fn delete_template(&self, s: &Session, vm: &str) -> Result<String> {
        self.must_be_template(s, vm, true).await?;
        self.task_call(s, "Destroy_Task", "VirtualMachine", vm, "")
            .await
    }

    /// `ConsolidateVMDisks_Task`: merges leftover snapshot delta disks.
    pub async fn consolidate_disks(&self, s: &Session, vm: &str) -> Result<String> {
        check("VM", vm)?;
        self.task_call(s, "ConsolidateVMDisks_Task", "VirtualMachine", vm, "")
            .await
    }

    /// `runtime.consolidationNeeded` of a VM.
    pub async fn consolidation_needed(&self, s: &Session, vm: &str) -> Result<bool> {
        check("VM", vm)?;
        Ok(self
            .property(s, "VirtualMachine", vm, "runtime.consolidationNeeded")
            .await?
            .map(|e| e.text() == "true")
            .unwrap_or(false))
    }

    /// `Rename_Task` on a datastore or cluster.
    pub async fn rename_entity(
        &self,
        s: &Session,
        ty: &str,
        id: &str,
        name: &str,
    ) -> Result<String> {
        let max = RENAMABLE
            .iter()
            .find(|(t, _)| *t == ty)
            .map(|(_, m)| *m)
            .ok_or_else(|| bad("only datastores and clusters are renamed here"))?;
        check(ty, id)?;
        if !rename_ok(name, max) {
            return Err(bad(&format!(
                "the name must be 1 to {max} characters, without control characters, / \\ or %"
            )));
        }
        self.task_call(
            s,
            "Rename_Task",
            ty,
            id,
            &format!("<urn:newName>{}</urn:newName>", escape(name)),
        )
        .await
    }
}

/// An inventory name: 1–`max` characters, no control characters, `/`, `\` or `%` (which
/// vCenter escapes in names), no surrounding spaces.
/// View morefs are session-scoped and look like `session[52e4…]52c3…`, so they
/// carry brackets that [`moref_ok`] refuses.
pub(crate) fn view_ref_ok(s: &str) -> bool {
    (1..=120).contains(&s.len())
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | ':' | '[' | ']'))
}

pub fn rename_ok(n: &str, max: usize) -> bool {
    !n.is_empty()
        && n.chars().count() <= max
        && n.trim() == n
        && !n
            .chars()
            .any(|c| c.is_control() || matches!(c, '/' | '\\' | '%'))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deploy_spec() {
        let mut d = DeploySpec {
            name: "web <03>".into(),
            folder: "group-v3".into(),
            pool: "resgroup-8".into(),
            datastore: None,
            host: None,
            power_on: true,
        };
        assert!(d.check().is_ok());
        let x = d.xml();
        assert!(x.contains("<urn:name>web &lt;03&gt;</urn:name>"));
        assert!(x.contains(r#"<urn:location><urn:pool type="ResourcePool">resgroup-8</urn:pool></urn:location><urn:template>false</urn:template><urn:powerOn>true</urn:powerOn>"#));
        d.datastore = Some("datastore-1".into());
        assert!(d.xml().contains(
            r#"<urn:location><urn:datastore type="Datastore">datastore-1</urn:datastore><urn:pool"#
        ));
        d.name = String::new();
        assert!(d.check().is_err());
        d.name = "ok".into();
        d.pool = "../x".into();
        assert!(d.check().is_err());
    }

    #[test]
    fn rename_names() {
        assert!(rename_ok("sfo-w01-ds01", 42));
        assert!(view_ref_ok(
            "session[52e4c5a1-1f2b-ef3c-7d1a-6b1c7e0d9a10]52c3a7d0-aaaa"
        ));
        assert!(!view_ref_ok("view<x>"));
        assert!(!rename_ok(&"a".repeat(43), 42));
        assert!(!rename_ok("a/b", 80));
        assert!(!rename_ok("50%", 80));
        assert!(!rename_ok(" x", 80));
        assert!(!rename_ok("", 80));
    }
}
