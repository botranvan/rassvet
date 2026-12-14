//! vim25 SOAP calls for what the vCenter Automation REST API lacks: VM snapshots, VM rename
//! and virtual disk extend, plus reading a task's progress. They need the session's
//! [`VimSession`](crate::VimSession), opened at sign-in.
//!
//! Methods (vSphere Web Services API, `urn:vim25`): `RetrievePropertiesEx` (PropertyCollector),
//! `CreateSnapshot_Task`, `RemoveAllSnapshots_Task`, `Rename_Task`, `ReconfigVM_Task`
//! (VirtualMachine), `RevertToSnapshot_Task`, `RemoveSnapshot_Task` (VirtualMachineSnapshot).
//! Each `*_Task` answers a Task id; [`Vsphere::task`] reads its state.
//!
//! Also: triggered alarms (`ManagedEntity.triggeredAlarmState` of the root folder,
//! `AlarmManager.AcknowledgeAlarm`), host maintenance mode (`HostSystem.runtime.inMaintenanceMode`,
//! `EnterMaintenanceMode_Task`, `ExitMaintenanceMode_Task`) and a snapshot summary of many VMs
//! (`RetrievePropertiesEx` / `ContinueRetrievePropertiesEx` over several objects).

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

/// A triggered alarm (`AlarmState`), with the alarm and entity names resolved.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct AlarmState {
    pub key: String,
    pub alarm: String,
    pub alarm_name: String,
    /// The managed object type of the entity (`VirtualMachine`, `HostSystem`, ...).
    pub entity_type: String,
    pub entity: String,
    pub entity_name: String,
    /// `red`, `yellow`, `green` or `gray`.
    pub status: String,
    pub time: String,
    pub acknowledged: bool,
    pub acknowledged_by: Option<String>,
}

/// Snapshot count and age of one VM that has snapshots.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct VmSnapshotSummary {
    pub vm: String,
    pub name: String,
    pub count: usize,
    pub oldest: String,
    pub newest: String,
}

/// Entity types an alarm can be acknowledged on.
pub const ALARM_ENTITY_TYPES: &[&str] = &[
    "VirtualMachine",
    "HostSystem",
    "ClusterComputeResource",
    "ComputeResource",
    "Datacenter",
    "Datastore",
    "StoragePod",
    "Folder",
    "ResourcePool",
    "VirtualApp",
    "Network",
    "DistributedVirtualPortgroup",
    "VmwareDistributedVirtualSwitch",
];

/// One object of a `RetrievePropertiesEx` answer: its properties by path.
struct ObjectContent {
    id: String,
    props: Vec<(String, Element)>,
}

impl ObjectContent {
    fn get(&self, path: &str) -> Option<&Element> {
        self.props.iter().find(|(n, _)| n == path).map(|(_, v)| v)
    }
}

/// Objects per `RetrievePropertiesEx` request.
const BATCH: usize = 500;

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

    /// `RetrievePropertiesEx` of `paths` of many objects (`(type, id)`), following the
    /// answer's `token` with `ContinueRetrievePropertiesEx`. Objects vCenter can't read (gone,
    /// no permission) come back without properties rather than failing the whole call.
    async fn properties_many(
        &self,
        s: &Session,
        objs: &[(String, String)],
        paths: &[(&str, &[&str])],
    ) -> Result<Vec<ObjectContent>> {
        let v = self.vim(s)?;
        let pc = escape(&v.property_collector);
        let mut prop_sets = String::new();
        for (ty, ps) in paths {
            prop_sets.push_str(&format!("<urn:propSet><urn:type>{}</urn:type>", escape(ty)));
            for p in *ps {
                prop_sets.push_str(&format!("<urn:pathSet>{}</urn:pathSet>", escape(p)));
            }
            prop_sets.push_str("</urn:propSet>");
        }
        let mut out = vec![];
        for chunk in objs.chunks(BATCH) {
            let mut sets = String::new();
            for (ty, id) in chunk {
                sets.push_str(&format!(
                    r#"<urn:objectSet><urn:obj type="{}">{}</urn:obj></urn:objectSet>"#,
                    escape(ty),
                    escape(id)
                ));
            }
            let mut body = format!(
                r#"<urn:RetrievePropertiesEx><urn:_this type="PropertyCollector">{pc}</urn:_this><urn:specSet>{prop_sets}{sets}</urn:specSet><urn:options><urn:maxObjects>{BATCH}</urn:maxObjects></urn:options></urn:RetrievePropertiesEx>"#
            );
            // Bounded: a token loop longer than this is a misbehaving server.
            for _ in 0..64 {
                let root = self.vim_call(s, &body).await?;
                let Some(ret) = root.find("returnval") else {
                    break;
                };
                for o in ret.all("objects") {
                    out.push(ObjectContent {
                        id: o.child_text("obj").unwrap_or_default(),
                        props: o
                            .all("propSet")
                            .filter_map(|p| Some((p.child_text("name")?, p.child("val")?.clone())))
                            .collect(),
                    });
                }
                match ret.child_text("token").filter(|t| !t.is_empty()) {
                    Some(token) => {
                        body = format!(
                            r#"<urn:ContinueRetrievePropertiesEx><urn:_this type="PropertyCollector">{pc}</urn:_this><urn:token>{}</urn:token></urn:ContinueRetrievePropertiesEx>"#,
                            escape(&token)
                        )
                    }
                    None => break,
                }
            }
        }
        Ok(out)
    }

    /// The names of objects (`(type, id)`), by id.
    async fn names(
        &self,
        s: &Session,
        objs: &[(String, String)],
        path_of: impl Fn(&str) -> &'static str,
    ) -> Result<std::collections::HashMap<String, String>> {
        let mut types: Vec<&str> = objs.iter().map(|(t, _)| t.as_str()).collect();
        types.sort_unstable();
        types.dedup();
        let paths: Vec<(&str, Vec<&str>)> = types.iter().map(|t| (*t, vec![path_of(t)])).collect();
        let paths: Vec<(&str, &[&str])> = paths.iter().map(|(t, p)| (*t, p.as_slice())).collect();
        Ok(self
            .properties_many(s, objs, &paths)
            .await?
            .into_iter()
            .filter_map(|o| {
                let name = o.props.first()?.1.text();
                Some((o.id, name))
            })
            .collect())
    }

    /// Alarms triggered anywhere in the vCenter inventory, red first.
    pub async fn alarms(&self, s: &Session) -> Result<Vec<AlarmState>> {
        let v = self.vim(s)?;
        let root = v.root_folder.clone().unwrap_or_else(|| "group-d1".into());
        let Some(val) = self
            .property(s, "Folder", &root, "triggeredAlarmState")
            .await?
        else {
            return Ok(vec![]);
        };
        let mut alarms: Vec<AlarmState> = val
            .elements()
            .map(alarm_state)
            .filter(|a| moref_ok(&a.alarm) && moref_ok(&a.entity))
            .collect();
        if alarms.is_empty() {
            return Ok(alarms);
        }
        let mut objs: Vec<(String, String)> = alarms
            .iter()
            .flat_map(|a| {
                [
                    ("Alarm".to_owned(), a.alarm.clone()),
                    (a.entity_type.clone(), a.entity.clone()),
                ]
            })
            .collect();
        objs.sort();
        objs.dedup();
        let names = self
            .names(
                s,
                &objs,
                |t| if t == "Alarm" { "info.name" } else { "name" },
            )
            .await?;
        for a in &mut alarms {
            a.alarm_name = names
                .get(&a.alarm)
                .cloned()
                .unwrap_or_else(|| a.alarm.clone());
            a.entity_name = names
                .get(&a.entity)
                .cloned()
                .unwrap_or_else(|| a.entity.clone());
        }
        let rank = |st: &str| match st {
            "red" => 0,
            "yellow" => 1,
            _ => 2,
        };
        alarms.sort_by(|a, b| {
            rank(&a.status)
                .cmp(&rank(&b.status))
                .then_with(|| b.time.cmp(&a.time))
        });
        Ok(alarms)
    }

    /// `AlarmManager.AcknowledgeAlarm`: marks a triggered alarm as seen.
    pub async fn acknowledge_alarm(
        &self,
        s: &Session,
        alarm: &str,
        entity_type: &str,
        entity: &str,
    ) -> Result<()> {
        check("alarm", alarm)?;
        check("entity", entity)?;
        if !ALARM_ENTITY_TYPES.contains(&entity_type) {
            return Err(bad("invalid entity type"));
        }
        let v = self.vim(s)?;
        let manager = v
            .alarm_manager
            .clone()
            .unwrap_or_else(|| "AlarmManager".into());
        let body = format!(
            r#"<urn:AcknowledgeAlarm><urn:_this type="AlarmManager">{}</urn:_this><urn:alarm type="Alarm">{}</urn:alarm><urn:entity type="{entity_type}">{}</urn:entity></urn:AcknowledgeAlarm>"#,
            escape(&manager),
            escape(alarm),
            escape(entity)
        );
        self.vim_call(s, &body).await.map(|_| ())
    }

    /// Whether each host is in maintenance mode, by host id.
    pub async fn hosts_maintenance(
        &self,
        s: &Session,
        hosts: &[String],
    ) -> Result<std::collections::HashMap<String, bool>> {
        let objs: Vec<(String, String)> = hosts
            .iter()
            .filter(|h| moref_ok(h))
            .map(|h| ("HostSystem".to_owned(), h.clone()))
            .collect();
        if objs.is_empty() {
            return Ok(Default::default());
        }
        Ok(self
            .properties_many(s, &objs, &[("HostSystem", &["runtime.inMaintenanceMode"])])
            .await?
            .into_iter()
            .filter_map(|o| {
                let m = o.get("runtime.inMaintenanceMode")?.text() == "true";
                Some((o.id, m))
            })
            .collect())
    }

    /// Puts a host in maintenance mode (`enter`) or takes it out. Entering waits for the
    /// host's running VMs to move away (DRS) or be powered off, with no timeout.
    pub async fn set_maintenance(
        &self,
        s: &Session,
        host: &str,
        enter: bool,
        evacuate_powered_off: bool,
    ) -> Result<String> {
        check("host", host)?;
        if enter {
            let args = format!(
                "<urn:timeout>0</urn:timeout><urn:evacuatePoweredOffVms>{evacuate_powered_off}</urn:evacuatePoweredOffVms>"
            );
            self.task_call(s, "EnterMaintenanceMode_Task", "HostSystem", host, &args)
                .await
        } else {
            self.task_call(
                s,
                "ExitMaintenanceMode_Task",
                "HostSystem",
                host,
                "<urn:timeout>0</urn:timeout>",
            )
            .await
        }
    }

    /// The VMs among `vms` that have snapshots, oldest snapshot first.
    pub async fn snapshot_summary(
        &self,
        s: &Session,
        vms: &[String],
    ) -> Result<Vec<VmSnapshotSummary>> {
        let objs: Vec<(String, String)> = vms
            .iter()
            .filter(|v| moref_ok(v))
            .map(|v| ("VirtualMachine".to_owned(), v.clone()))
            .collect();
        if objs.is_empty() {
            return Ok(vec![]);
        }
        let mut out: Vec<VmSnapshotSummary> = self
            .properties_many(s, &objs, &[("VirtualMachine", &["name", "snapshot"])])
            .await?
            .into_iter()
            .filter_map(|o| {
                let tree: Vec<Snapshot> = o
                    .get("snapshot")?
                    .all("rootSnapshotList")
                    .map(snapshot)
                    .collect();
                let mut times = vec![];
                fn walk(t: &[Snapshot], times: &mut Vec<String>) {
                    for s in t {
                        times.push(s.create_time.clone());
                        walk(&s.children, times);
                    }
                }
                walk(&tree, &mut times);
                if times.is_empty() {
                    return None;
                }
                times.sort();
                Some(VmSnapshotSummary {
                    name: o
                        .get("name")
                        .map(Element::text)
                        .unwrap_or_else(|| o.id.clone()),
                    vm: o.id,
                    count: times.len(),
                    oldest: times[0].clone(),
                    newest: times[times.len() - 1].clone(),
                })
            })
            .collect();
        out.sort_by(|a, b| a.oldest.cmp(&b.oldest));
        Ok(out)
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

/// One `AlarmState` (names left empty: resolved afterwards).
fn alarm_state(a: &Element) -> AlarmState {
    let entity = a.child("entity");
    AlarmState {
        key: a.child_text("key").unwrap_or_default(),
        alarm: a.child_text("alarm").unwrap_or_default(),
        alarm_name: String::new(),
        entity_type: entity
            .and_then(|e| e.attr("type"))
            .unwrap_or_default()
            .to_owned(),
        entity: entity.map(Element::text).unwrap_or_default(),
        entity_name: String::new(),
        status: a.child_text("overallStatus").unwrap_or_default(),
        time: a.child_text("time").unwrap_or_default(),
        acknowledged: a.child_text("acknowledged").as_deref() == Some("true"),
        acknowledged_by: a.child_text("acknowledgedByUser").filter(|u| !u.is_empty()),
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

    #[test]
    fn reads_alarm_states() {
        let xml = r#"<val xsi:type="ArrayOfAlarmState"><AlarmState xsi:type="AlarmState"><key>alarm-7.host-12</key><entity type="HostSystem">host-12</entity><alarm type="Alarm">alarm-7</alarm><overallStatus>red</overallStatus><time>2026-12-10T08:00:00Z</time><acknowledged>true</acknowledged><acknowledgedByUser>VSPHERE.LOCAL\admin</acknowledgedByUser></AlarmState></val>"#;
        let val = xml::parse(xml).unwrap();
        let a: Vec<AlarmState> = val.elements().map(alarm_state).collect();
        assert_eq!(a.len(), 1);
        assert_eq!(a[0].entity_type, "HostSystem");
        assert_eq!(a[0].entity, "host-12");
        assert_eq!(a[0].alarm, "alarm-7");
        assert_eq!(a[0].status, "red");
        assert!(a[0].acknowledged);
        assert_eq!(
            a[0].acknowledged_by.as_deref(),
            Some("VSPHERE.LOCAL\\admin")
        );
    }
}
