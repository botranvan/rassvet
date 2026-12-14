//! vim25 SOAP calls for what the vCenter Automation REST API lacks: VM snapshots, VM rename
//! and virtual disk extend, plus reading a task's progress. They need the session's
//! [`VimSession`](crate::VimSession), opened at sign-in.
//!
//! Methods (vSphere Web Services API, `urn:vim25`): `RetrievePropertiesEx` (PropertyCollector),
//! `CreateSnapshot_Task`, `RemoveAllSnapshots_Task`, `Rename_Task`, `ReconfigVM_Task`
//! (VirtualMachine), `RevertToSnapshot_Task`, `RemoveSnapshot_Task` (VirtualMachineSnapshot).
//! Each `*_Task` answers a Task id; [`Vsphere::task`] reads its state.

use reqwest::StatusCode;
use serde::Serialize;

use crate::{
    Error, Result, Session, VimSession, Vsphere,
    soap::{self, escape},
    xml::{self, Element},
};

/// One snapshot of a VM, children nested.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Snapshot {
    /// Managed object id (`snapshot-42`): what revert and delete take.
    pub snapshot: String,
    pub name: String,
    pub description: String,
    pub create_time: String,
    /// The VM's power state when it was taken (`poweredOn`, `poweredOff`, `suspended`).
    pub state: String,
    pub quiesced: bool,
    pub children: Vec<Snapshot>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Snapshots {
    /// The snapshot the VM runs from (where a revert goes back to).
    pub current: Option<String>,
    pub tree: Vec<Snapshot>,
}

/// `Task.info` fields the pages show.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct TaskInfo {
    pub task: String,
    /// `queued`, `running`, `success` or `error`.
    pub state: String,
    pub progress: Option<u8>,
    pub error: Option<String>,
    pub description: Option<String>,
}

/// A managed object id as vCenter writes them (`vm-42`, `snapshot-7`, `task-1203`).
pub fn moref_ok(s: &str) -> bool {
    (1..=80).contains(&s.len())
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | ':'))
}

fn bad(m: &str) -> Error {
    Error::Api {
        status: StatusCode::BAD_REQUEST,
        message: m.into(),
    }
}

fn check(kind: &str, id: &str) -> Result<()> {
    if moref_ok(id) {
        Ok(())
    } else {
        Err(bad(&format!("invalid {kind} id")))
    }
}

impl Vsphere {
    fn vim<'a>(&self, s: &'a Session) -> Result<&'a VimSession> {
        s.vim.as_deref().ok_or_else(|| Error::Api {
            status: StatusCode::NOT_IMPLEMENTED,
            message: "no vim25 session with this vCenter Server: sign in again (snapshots, rename and disk extend need it)".into(),
        })
    }

    async fn vim_call(&self, s: &Session, body: &str) -> Result<Element> {
        let v = self.vim(s)?;
        let (_, text) =
            soap::call_v(&self.http, &self.base, Some(&v.cookie), &v.version, body).await?;
        xml::parse(&text).ok_or_else(|| Error::InvalidResponse("unreadable SOAP answer".into()))
    }

    /// `RetrievePropertiesEx` of one property of one object: its `<val>` (None when unset).
    async fn property(
        &self,
        s: &Session,
        ty: &str,
        id: &str,
        path: &str,
    ) -> Result<Option<Element>> {
        let v = self.vim(s)?;
        let body = format!(
            r#"<urn:RetrievePropertiesEx><urn:_this type="PropertyCollector">{pc}</urn:_this><urn:specSet><urn:propSet><urn:type>{ty}</urn:type><urn:pathSet>{path}</urn:pathSet></urn:propSet><urn:objectSet><urn:obj type="{ty}">{id}</urn:obj></urn:objectSet></urn:specSet><urn:options/></urn:RetrievePropertiesEx>"#,
            pc = escape(&v.property_collector),
            ty = escape(ty),
            path = escape(path),
            id = escape(id),
        );
        let root = self.vim_call(s, &body).await?;
        if let Some(missing) = root.find("missingSet") {
            let fault = missing
                .find("fault")
                .map(|f| f.attr("type").unwrap_or("fault").to_owned());
            return Err(match fault.as_deref() {
                Some("NoPermission") => Error::Api {
                    status: StatusCode::FORBIDDEN,
                    message: format!("no permission to read {path} of {id}"),
                },
                _ => Error::Api {
                    status: StatusCode::NOT_FOUND,
                    message: format!("{id}: {path} not available"),
                },
            });
        }
        let Some(objects) = root.find("objects") else {
            return Err(Error::Api {
                status: StatusCode::NOT_FOUND,
                message: format!("{ty} {id} not found"),
            });
        };
        Ok(objects
            .child("propSet")
            .and_then(|p| p.child("val"))
            .cloned())
    }

    /// A `*_Task` method on `ty` `id` with `args` (already escaped XML); the task id.
    async fn task_call(
        &self,
        s: &Session,
        method: &str,
        ty: &str,
        id: &str,
        args: &str,
    ) -> Result<String> {
        let body = format!(
            r#"<urn:{method}><urn:_this type="{ty}">{id}</urn:_this>{args}</urn:{method}>"#,
            id = escape(id)
        );
        let root = self.vim_call(s, &body).await?;
        root.find("returnval")
            .map(Element::text)
            .filter(|t| moref_ok(t))
            .ok_or_else(|| Error::InvalidResponse(format!("{method} answered no task")))
    }

    /// The VM's snapshot tree.
    pub async fn snapshots(&self, s: &Session, vm: &str) -> Result<Snapshots> {
        check("VM", vm)?;
        let Some(val) = self.property(s, "VirtualMachine", vm, "snapshot").await? else {
            return Ok(Snapshots {
                current: None,
                tree: vec![],
            });
        };
        Ok(Snapshots {
            current: val.child_text("currentSnapshot"),
            tree: val.all("rootSnapshotList").map(snapshot).collect(),
        })
    }

    pub async fn create_snapshot(
        &self,
        s: &Session,
        vm: &str,
        name: &str,
        description: &str,
        memory: bool,
        quiesce: bool,
    ) -> Result<String> {
        check("VM", vm)?;
        let args = format!(
            "<urn:name>{}</urn:name><urn:description>{}</urn:description><urn:memory>{memory}</urn:memory><urn:quiesce>{quiesce}</urn:quiesce>",
            escape(name),
            escape(description)
        );
        self.task_call(s, "CreateSnapshot_Task", "VirtualMachine", vm, &args)
            .await
    }

    pub async fn revert_snapshot(&self, s: &Session, snapshot: &str) -> Result<String> {
        check("snapshot", snapshot)?;
        self.task_call(
            s,
            "RevertToSnapshot_Task",
            "VirtualMachineSnapshot",
            snapshot,
            "",
        )
        .await
    }

    /// Deletes a snapshot (its changes are merged into its parent), and its children with
    /// `children`; the disks are consolidated afterwards.
    pub async fn remove_snapshot(
        &self,
        s: &Session,
        snapshot: &str,
        children: bool,
    ) -> Result<String> {
        check("snapshot", snapshot)?;
        let args = format!(
            "<urn:removeChildren>{children}</urn:removeChildren><urn:consolidate>true</urn:consolidate>"
        );
        self.task_call(
            s,
            "RemoveSnapshot_Task",
            "VirtualMachineSnapshot",
            snapshot,
            &args,
        )
        .await
    }

    pub async fn remove_all_snapshots(&self, s: &Session, vm: &str) -> Result<String> {
        check("VM", vm)?;
        self.task_call(
            s,
            "RemoveAllSnapshots_Task",
            "VirtualMachine",
            vm,
            "<urn:consolidate>true</urn:consolidate>",
        )
        .await
    }

    pub async fn rename_vm(&self, s: &Session, vm: &str, name: &str) -> Result<String> {
        check("VM", vm)?;
        self.task_call(
            s,
            "Rename_Task",
            "VirtualMachine",
            vm,
            &format!("<urn:newName>{}</urn:newName>", escape(name)),
        )
        .await
    }

    /// Grows virtual disk `key` (the device key, which is also the REST disk id) to
    /// `capacity` bytes. The disk is sent back as vCenter described it, with only its
    /// capacity changed (what vSphere clients do); shrinking is refused.
    pub async fn extend_disk(
        &self,
        s: &Session,
        vm: &str,
        key: &str,
        capacity: u64,
    ) -> Result<String> {
        check("VM", vm)?;
        if key.is_empty() || !key.chars().all(|c| c.is_ascii_digit()) {
            return Err(bad("invalid disk id"));
        }
        let devices = self
            .property(s, "VirtualMachine", vm, "config.hardware.device")
            .await?
            .ok_or_else(|| Error::InvalidResponse("the VM has no devices".into()))?;
        let disk = devices
            .elements()
            .find(|d| {
                d.attr("type") == Some("VirtualDisk") && d.child_text("key").as_deref() == Some(key)
            })
            .ok_or_else(|| Error::Api {
                status: StatusCode::NOT_FOUND,
                message: format!("disk {key} not found"),
            })?;
        let now_kb: u64 = disk
            .child_text("capacityInKB")
            .and_then(|v| v.trim().parse().ok())
            .unwrap_or(0);
        let kb = capacity.div_ceil(1024);
        if kb <= now_kb {
            return Err(bad(
                "the new size must be larger than the current one (disks can't shrink)",
            ));
        }
        let mut device = disk.clone();
        device.name = "device".into();
        device.attrs = vec![("xsi:type".into(), "VirtualDisk".into())];
        device.set_child_text("capacityInKB", &kb.to_string());
        if !device.set_child_text("capacityInBytes", &(kb * 1024).to_string()) {
            // Older answers have no capacityInBytes: capacityInKB alone is enough.
        }
        let mut dev = String::new();
        device.write(&mut dev);
        // The device was read in the default namespace (urn:vim25): declare it for its children.
        let args = format!(
            r#"<urn:spec><urn:deviceChange><urn:operation>edit</urn:operation><device xmlns="urn:vim25"{rest}</urn:deviceChange></urn:spec>"#,
            rest = &dev["<device".len()..]
        );
        self.task_call(s, "ReconfigVM_Task", "VirtualMachine", vm, &args)
            .await
    }

    /// State and error of a task.
    pub async fn task(&self, s: &Session, task: &str) -> Result<TaskInfo> {
        check("task", task)?;
        let info = self
            .property(s, "Task", task, "info")
            .await?
            .ok_or_else(|| Error::InvalidResponse("task without info".into()))?;
        Ok(TaskInfo {
            task: task.to_owned(),
            state: info.child_text("state").unwrap_or_default(),
            progress: info
                .child_text("progress")
                .and_then(|p| p.trim().parse().ok()),
            error: info.child("error").map(|e| {
                e.child_text("localizedMessage")
                    .filter(|m| !m.is_empty())
                    .unwrap_or_else(|| {
                        e.child("fault")
                            .and_then(|f| f.attr("type"))
                            .unwrap_or("the task failed")
                            .to_owned()
                    })
            }),
            description: info.child_text("descriptionId"),
        })
    }
}

fn snapshot(e: &Element) -> Snapshot {
    Snapshot {
        snapshot: e.child_text("snapshot").unwrap_or_default(),
        name: e.child_text("name").unwrap_or_default(),
        description: e.child_text("description").unwrap_or_default(),
        create_time: e.child_text("createTime").unwrap_or_default(),
        state: e.child_text("state").unwrap_or_default(),
        quiesced: e.child_text("quiesced").as_deref() == Some("true"),
        children: e.all("childSnapshotList").map(snapshot).collect(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_a_snapshot_tree() {
        let xml = r#"<soapenv:Envelope xmlns:soapenv="x"><soapenv:Body><RetrievePropertiesExResponse xmlns="urn:vim25"><returnval><objects><obj type="VirtualMachine">vm-42</obj><propSet><name>snapshot</name><val xsi:type="VirtualMachineSnapshotInfo"><currentSnapshot type="VirtualMachineSnapshot">snapshot-3</currentSnapshot><rootSnapshotList><snapshot type="VirtualMachineSnapshot">snapshot-1</snapshot><vm type="VirtualMachine">vm-42</vm><name>before upgrade</name><description>a &lt; b</description><id>1</id><createTime>2026-12-01T10:00:00Z</createTime><state>poweredOff</state><quiesced>false</quiesced><childSnapshotList><snapshot type="VirtualMachineSnapshot">snapshot-3</snapshot><name>patched</name><description/><createTime>2026-12-02T10:00:00Z</createTime><state>poweredOn</state><quiesced>true</quiesced></childSnapshotList></rootSnapshotList></val></propSet></objects></returnval></RetrievePropertiesExResponse></soapenv:Body></soapenv:Envelope>"#;
        let root = xml::parse(xml).unwrap();
        let val = root
            .find("objects")
            .unwrap()
            .child("propSet")
            .unwrap()
            .child("val")
            .unwrap();
        let tree: Vec<Snapshot> = val.all("rootSnapshotList").map(snapshot).collect();
        assert_eq!(
            val.child_text("currentSnapshot").as_deref(),
            Some("snapshot-3")
        );
        assert_eq!(tree.len(), 1);
        assert_eq!(tree[0].description, "a < b");
        assert_eq!(tree[0].children[0].snapshot, "snapshot-3");
        assert!(tree[0].children[0].quiesced);
        assert!(moref_ok("task-1203") && !moref_ok("vm-1<x") && !moref_ok(""));
    }
}
