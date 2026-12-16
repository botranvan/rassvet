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
//!
//! And: VM folders (`Folder.parent` / `childEntity`, `CreateFolder`, `Rename_Task`,
//! `Destroy_Task` of empty folders, `MoveIntoFolder_Task`), recent tasks
//! (`TaskManager.recentTask`, `Task.info`) and the events of an entity
//! (`EventManager.QueryEvents`).
//!
//! And: real-time performance (`PerformanceManager.QueryPerfCounterByLevel`, `QueryPerf`),
//! cluster HA / DRS settings (`ClusterComputeResource.configurationEx`,
//! `ReconfigureComputeResource_Task`), host reboot / shutdown (`RebootHost_Task`,
//! `ShutdownHost_Task`) and the datastore browser (`HostDatastoreBrowser.SearchDatastore_Task`).

use reqwest::StatusCode;
use serde::{Deserialize, Serialize};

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

/// A VM folder with its parent and what it holds.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct FolderInfo {
    pub folder: String,
    pub name: String,
    /// Parent folder id; None for the datacenter's root VM folder (its parent is the datacenter).
    pub parent: Option<String>,
    pub vms: usize,
    pub folders: usize,
    /// Other children (vApps).
    pub other: usize,
}

/// A recent vCenter task (`TaskInfo`).
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct RecentTask {
    pub task: String,
    /// The method (`PowerOnVM_Task`) or, failing that, the description id.
    pub name: String,
    pub description_id: String,
    pub entity_type: Option<String>,
    pub entity: Option<String>,
    pub entity_name: Option<String>,
    pub state: String,
    pub progress: Option<u8>,
    pub error: Option<String>,
    pub user: Option<String>,
    pub queue_time: Option<String>,
    pub start_time: Option<String>,
    pub complete_time: Option<String>,
}

/// One vCenter event of an entity.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct EventInfo {
    pub key: i64,
    /// The event class (`VmPoweredOnEvent`).
    pub kind: String,
    pub time: String,
    pub user: Option<String>,
    pub message: String,
}

/// Events read per query (the newest).
pub const MAX_EVENTS: usize = 200;

/// Entity types events can be read for.
pub const EVENT_ENTITY_TYPES: &[&str] = &[
    "VirtualMachine",
    "HostSystem",
    "ClusterComputeResource",
    "Datastore",
    "ResourcePool",
    "Folder",
];

/// One performance series of the last hour (real-time, 20-second samples).
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct PerfSeries {
    /// `cpu.usage.average`, `mem.usage.average`, `net.usage.average`, `disk.usage.average`.
    pub metric: String,
    /// `percent` (already divided by 100) or `KBps`.
    pub unit: String,
    pub values: Vec<Option<f64>>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Perf {
    /// Sample times (ISO 8601), one per value of every series.
    pub times: Vec<String>,
    pub series: Vec<PerfSeries>,
}

/// The counters the performance charts show (all statistics level 1).
pub const PERF_METRICS: &[&str] = &[
    "cpu.usage.average",
    "mem.usage.average",
    "net.usage.average",
    "disk.usage.average",
];

/// Entity types performance can be read for.
pub const PERF_ENTITY_TYPES: &[&str] = &["VirtualMachine", "HostSystem"];

/// HA and DRS settings of a cluster.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ClusterSettings {
    pub ha_enabled: bool,
    pub drs_enabled: bool,
    /// `manual`, `partiallyAutomated` or `fullyAutomated`.
    pub drs_behavior: String,
}

pub const DRS_BEHAVIORS: &[&str] = &["manual", "partiallyAutomated", "fullyAutomated"];

/// One entry of a datastore folder.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct DatastoreFile {
    pub name: String,
    /// `folder`, `disk`, `iso`, `config`, `log`, `nvram`, `snapshot`, `floppy`, `template`
    /// or `file`.
    pub kind: String,
    pub size: Option<u64>,
    pub modified: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct DatastoreListing {
    pub datastore_name: String,
    /// The folder listed, relative to the datastore root ("" for the root).
    pub path: String,
    pub files: Vec<DatastoreFile>,
}

/// Entries listed per folder.
pub const MAX_FILES: usize = 2000;

/// A path inside a datastore: relative, `/`-separated, no `..`, no brackets, no control
/// characters, at most 512 bytes.
pub fn datastore_path_ok(p: &str) -> bool {
    p.len() <= 512
        && !p.starts_with('/')
        && !p
            .chars()
            .any(|c| c.is_control() || matches!(c, '[' | ']' | '\\'))
        && p.split('/').all(|seg| seg != ".." && seg != ".")
        && !p.contains("//")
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
pub(crate) struct ObjectContent {
    pub(crate) id: String,
    pub(crate) props: Vec<(String, Element)>,
}

impl ObjectContent {
    pub(crate) fn get(&self, path: &str) -> Option<&Element> {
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

pub(crate) fn bad(m: &str) -> Error {
    Error::Api {
        status: StatusCode::BAD_REQUEST,
        message: m.into(),
    }
}

pub(crate) fn check(kind: &str, id: &str) -> Result<()> {
    if moref_ok(id) {
        Ok(())
    } else {
        Err(bad(&format!("invalid {kind} id")))
    }
}

impl Vsphere {
    pub(crate) fn vim<'a>(&self, s: &'a Session) -> Result<&'a VimSession> {
        s.vim.as_deref().ok_or_else(|| Error::Api {
            status: StatusCode::NOT_IMPLEMENTED,
            message: "no vim25 session with this vCenter Server: sign in again (snapshots, rename and disk extend need it)".into(),
        })
    }

    pub(crate) async fn vim_call(&self, s: &Session, body: &str) -> Result<Element> {
        let v = self.vim(s)?;
        let (_, text) =
            soap::call_v(&self.http, &self.base, Some(&v.cookie), &v.version, body).await?;
        xml::parse(&text).ok_or_else(|| Error::InvalidResponse("unreadable SOAP answer".into()))
    }

    /// `RetrievePropertiesEx` of one property of one object: its `<val>` (None when unset).
    pub(crate) async fn property(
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
    pub(crate) async fn properties_many(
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
    pub(crate) async fn names(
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

    /// VM folders (`ids`, from the REST folder list) with parent and child counts.
    pub async fn folders(&self, s: &Session, ids: &[(String, String)]) -> Result<Vec<FolderInfo>> {
        let objs: Vec<(String, String)> = ids
            .iter()
            .filter(|(id, _)| moref_ok(id))
            .map(|(id, _)| ("Folder".to_owned(), id.clone()))
            .collect();
        if objs.is_empty() {
            return Ok(vec![]);
        }
        let got = self
            .properties_many(s, &objs, &[("Folder", &["parent", "childEntity"])])
            .await?;
        Ok(ids
            .iter()
            .map(|(id, name)| {
                let o = got.iter().find(|o| &o.id == id);
                let parent = o
                    .and_then(|o| o.get("parent"))
                    .filter(|p| p.attr("type") == Some("Folder"))
                    .map(Element::text);
                let kids: Vec<&Element> = o
                    .and_then(|o| o.get("childEntity"))
                    .map(|c| c.elements().collect())
                    .unwrap_or_default();
                let count = |t: &str| kids.iter().filter(|k| k.attr("type") == Some(t)).count();
                let (vms, folders) = (count("VirtualMachine"), count("Folder"));
                FolderInfo {
                    folder: id.clone(),
                    name: name.clone(),
                    parent,
                    vms,
                    folders,
                    other: kids.len() - vms - folders,
                }
            })
            .collect())
    }

    /// `Folder.CreateFolder`: a new folder in `parent`; the new folder's id.
    pub async fn create_folder(&self, s: &Session, parent: &str, name: &str) -> Result<String> {
        check("folder", parent)?;
        let body = format!(
            r#"<urn:CreateFolder><urn:_this type="Folder">{}</urn:_this><urn:name>{}</urn:name></urn:CreateFolder>"#,
            escape(parent),
            escape(name)
        );
        let root = self.vim_call(s, &body).await?;
        root.find("returnval")
            .map(Element::text)
            .filter(|t| moref_ok(t))
            .ok_or_else(|| Error::InvalidResponse("CreateFolder answered no folder".into()))
    }

    pub async fn rename_folder(&self, s: &Session, folder: &str, name: &str) -> Result<String> {
        check("folder", folder)?;
        self.task_call(
            s,
            "Rename_Task",
            "Folder",
            folder,
            &format!("<urn:newName>{}</urn:newName>", escape(name)),
        )
        .await
    }

    /// Deletes an empty folder. `Destroy_Task` on a folder would also delete the VMs in it,
    /// so a folder that holds anything is refused.
    pub async fn delete_folder(&self, s: &Session, folder: &str) -> Result<String> {
        check("folder", folder)?;
        let children = self.property(s, "Folder", folder, "childEntity").await?;
        if children.is_some_and(|c| c.elements().next().is_some()) {
            return Err(Error::Api {
                status: StatusCode::CONFLICT,
                message: "the folder isn't empty: move or delete what it holds first".into(),
            });
        }
        self.task_call(s, "Destroy_Task", "Folder", folder, "")
            .await
    }

    /// `Folder.MoveIntoFolder_Task`: moves VMs into `folder`.
    pub async fn move_into_folder(
        &self,
        s: &Session,
        folder: &str,
        vms: &[String],
    ) -> Result<String> {
        check("folder", folder)?;
        if vms.is_empty() {
            return Err(bad("no VM to move"));
        }
        let mut list = String::new();
        for vm in vms {
            check("VM", vm)?;
            list.push_str(&format!(
                r#"<urn:list type="VirtualMachine">{}</urn:list>"#,
                escape(vm)
            ));
        }
        self.task_call(s, "MoveIntoFolder_Task", "Folder", folder, &list)
            .await
    }

    /// The vCenter's recent tasks (`TaskManager.recentTask`: the last ones of every user,
    /// running or ended in the last minutes), newest first.
    pub async fn recent_tasks(&self, s: &Session) -> Result<Vec<RecentTask>> {
        let v = self.vim(s)?;
        let tm = v
            .task_manager
            .clone()
            .unwrap_or_else(|| "TaskManager".into());
        let Some(val) = self.property(s, "TaskManager", &tm, "recentTask").await? else {
            return Ok(vec![]);
        };
        let objs: Vec<(String, String)> = val
            .elements()
            .map(Element::text)
            .filter(|t| moref_ok(t))
            .map(|t| ("Task".to_owned(), t))
            .collect();
        if objs.is_empty() {
            return Ok(vec![]);
        }
        let mut out: Vec<RecentTask> = self
            .properties_many(s, &objs, &[("Task", &["info"])])
            .await?
            .iter()
            .filter_map(|o| Some(recent_task(&o.id, o.get("info")?)))
            .collect();
        out.sort_by(|a, b| b.queue_time.cmp(&a.queue_time));
        Ok(out)
    }

    /// The newest events of an entity (at most [`MAX_EVENTS`]), newest first.
    pub async fn events(
        &self,
        s: &Session,
        entity_type: &str,
        entity: &str,
    ) -> Result<Vec<EventInfo>> {
        check("entity", entity)?;
        if !EVENT_ENTITY_TYPES.contains(&entity_type) {
            return Err(bad("invalid entity type"));
        }
        let v = self.vim(s)?;
        let em = v
            .event_manager
            .clone()
            .unwrap_or_else(|| "EventManager".into());
        let body = format!(
            r#"<urn:QueryEvents><urn:_this type="EventManager">{}</urn:_this><urn:filter><urn:entity><urn:entity type="{entity_type}">{}</urn:entity><urn:recursion>self</urn:recursion></urn:entity><urn:maxCount>{MAX_EVENTS}</urn:maxCount></urn:filter></urn:QueryEvents>"#,
            escape(&em),
            escape(entity)
        );
        let root = self.vim_call(s, &body).await?;
        let Some(resp) = root.find("QueryEventsResponse") else {
            return Ok(vec![]);
        };
        let mut out: Vec<EventInfo> = resp.all("returnval").map(event).collect();
        out.sort_by(|a, b| b.time.cmp(&a.time).then(b.key.cmp(&a.key)));
        out.truncate(MAX_EVENTS);
        Ok(out)
    }

    /// The last hour of CPU, memory, network and disk use of a VM or host (real-time
    /// statistics, 20-second samples). Counters vCenter doesn't have are left out.
    pub async fn performance(&self, s: &Session, entity_type: &str, entity: &str) -> Result<Perf> {
        check("entity", entity)?;
        if !PERF_ENTITY_TYPES.contains(&entity_type) {
            return Err(bad("invalid entity type"));
        }
        let v = self.vim(s)?;
        let pm = escape(v.perf_manager.as_deref().unwrap_or("PerfMgr"));
        // Counter ids differ between vCenters: look them up by name.
        let root = self
            .vim_call(
                s,
                &format!(r#"<urn:QueryPerfCounterByLevel><urn:_this type="PerformanceManager">{pm}</urn:_this><urn:level>1</urn:level></urn:QueryPerfCounterByLevel>"#),
            )
            .await?;
        let counters = perf_counters(&root);
        if counters.is_empty() {
            return Ok(Perf {
                times: vec![],
                series: vec![],
            });
        }
        let ids: String = counters
            .iter()
            .map(|(id, _, _)| format!("<urn:metricId><urn:counterId>{id}</urn:counterId><urn:instance></urn:instance></urn:metricId>"))
            .collect();
        let body = format!(
            r#"<urn:QueryPerf><urn:_this type="PerformanceManager">{pm}</urn:_this><urn:querySpec><urn:entity type="{entity_type}">{}</urn:entity><urn:maxSample>180</urn:maxSample>{ids}<urn:intervalId>20</urn:intervalId></urn:querySpec></urn:QueryPerf>"#,
            escape(entity)
        );
        let root = self.vim_call(s, &body).await?;
        Ok(perf_result(&root, &counters))
    }

    /// HA and DRS settings of a cluster (`configurationEx`).
    pub async fn cluster_settings(&self, s: &Session, cluster: &str) -> Result<ClusterSettings> {
        check("cluster", cluster)?;
        let c = self
            .property(s, "ClusterComputeResource", cluster, "configurationEx")
            .await?
            .ok_or_else(|| Error::InvalidResponse("cluster without configuration".into()))?;
        let flag = |sec: &str| {
            c.child(sec)
                .and_then(|d| d.child_text("enabled"))
                .as_deref()
                == Some("true")
        };
        Ok(ClusterSettings {
            ha_enabled: flag("dasConfig"),
            drs_enabled: flag("drsConfig"),
            drs_behavior: c
                .child("drsConfig")
                .and_then(|d| d.child_text("defaultVmBehavior"))
                .unwrap_or_else(|| "fullyAutomated".into()),
        })
    }

    /// Turns vSphere HA and DRS on or off and sets the DRS automation level (a partial
    /// `ClusterConfigSpecEx` with `modify=true`: other settings are kept).
    pub async fn set_cluster_settings(
        &self,
        s: &Session,
        cluster: &str,
        c: &ClusterSettings,
    ) -> Result<String> {
        check("cluster", cluster)?;
        if !DRS_BEHAVIORS.contains(&c.drs_behavior.as_str()) {
            return Err(bad("invalid DRS automation level"));
        }
        let args = format!(
            r#"<urn:spec xsi:type="urn:ClusterConfigSpecEx"><urn:dasConfig><urn:enabled>{}</urn:enabled></urn:dasConfig><urn:drsConfig><urn:enabled>{}</urn:enabled><urn:defaultVmBehavior>{}</urn:defaultVmBehavior></urn:drsConfig></urn:spec><urn:modify>true</urn:modify>"#,
            c.ha_enabled, c.drs_enabled, c.drs_behavior
        );
        self.task_call(
            s,
            "ReconfigureComputeResource_Task",
            "ClusterComputeResource",
            cluster,
            &args,
        )
        .await
    }

    /// Reboots (`reboot`) or shuts down a host. Not forced: vCenter refuses a host that
    /// isn't in maintenance mode.
    pub async fn host_power(&self, s: &Session, host: &str, reboot: bool) -> Result<String> {
        check("host", host)?;
        let method = if reboot {
            "RebootHost_Task"
        } else {
            "ShutdownHost_Task"
        };
        self.task_call(
            s,
            method,
            "HostSystem",
            host,
            "<urn:force>false</urn:force>",
        )
        .await
    }

    /// Lists a folder of a datastore (`path` relative to its root), folders first.
    pub async fn browse_datastore(
        &self,
        s: &Session,
        datastore: &str,
        path: &str,
    ) -> Result<DatastoreListing> {
        check("datastore", datastore)?;
        if !datastore_path_ok(path) {
            return Err(bad("invalid path"));
        }
        let path = path.trim_end_matches('/');
        let objs = [("Datastore".to_owned(), datastore.to_owned())];
        let got = self
            .properties_many(s, &objs, &[("Datastore", &["name", "browser"])])
            .await?;
        let o = got.first().ok_or_else(|| Error::Api {
            status: StatusCode::NOT_FOUND,
            message: format!("datastore {datastore} not found"),
        })?;
        let name = o.get("name").map(Element::text).unwrap_or_default();
        let browser = o
            .get("browser")
            .map(Element::text)
            .filter(|b| moref_ok(b))
            .ok_or_else(|| Error::Api {
                status: StatusCode::FORBIDDEN,
                message: "no permission to browse this datastore".into(),
            })?;
        let queries: String = [
            "FolderFileQuery",
            "VmDiskFileQuery",
            "IsoImageFileQuery",
            "VmConfigFileQuery",
            "VmLogFileQuery",
            "VmNvramFileQuery",
            "VmSnapshotFileQuery",
            "FloppyImageFileQuery",
            "TemplateConfigFileQuery",
            "FileQuery",
        ]
        .iter()
        .map(|q| format!(r#"<urn:query xsi:type="urn:{q}"/>"#))
        .collect();
        let args = format!(
            "<urn:datastorePath>{}</urn:datastorePath><urn:searchSpec>{queries}<urn:details><urn:fileType>true</urn:fileType><urn:fileSize>true</urn:fileSize><urn:modification>true</urn:modification><urn:fileOwner>false</urn:fileOwner></urn:details><urn:sortFoldersFirst>true</urn:sortFoldersFirst></urn:searchSpec>",
            escape(&if path.is_empty() {
                format!("[{name}]")
            } else {
                format!("[{name}] {path}")
            })
        );
        let task = self
            .task_call(
                s,
                "SearchDatastore_Task",
                "HostDatastoreBrowser",
                &browser,
                &args,
            )
            .await?;
        let result = self.task_result(s, &task).await?;
        let mut files: Vec<DatastoreFile> = result
            .map(|r| r.all("file").map(datastore_file).collect())
            .unwrap_or_default();
        files.truncate(MAX_FILES);
        Ok(DatastoreListing {
            datastore_name: name,
            path: path.to_owned(),
            files,
        })
    }

    /// The datastore's name and the datacenter it is in (FileManager calls need both).
    pub(crate) async fn datastore_place(
        &self,
        s: &Session,
        datastore: &str,
    ) -> Result<(String, String)> {
        check("datastore", datastore)?;
        let objs = [("Datastore".to_owned(), datastore.to_owned())];
        let got = self
            .properties_many(s, &objs, &[("Datastore", &["name", "parent"])])
            .await?;
        let o = got.first().ok_or_else(|| Error::Api {
            status: StatusCode::NOT_FOUND,
            message: format!("datastore {datastore} not found"),
        })?;
        let name = o.get("name").map(Element::text).unwrap_or_default();
        let mut cur = o.get("parent").cloned();
        // Datastore folders nest; a datacenter is a few levels up at most.
        for _ in 0..16 {
            let Some(p) = cur else { break };
            let (ty, id) = (p.attr("type").unwrap_or_default().to_owned(), p.text());
            if !moref_ok(&id) {
                break;
            }
            if ty == "Datacenter" {
                return Ok((name, id));
            }
            if ty != "Folder" {
                break;
            }
            cur = self.property(s, "Folder", &id, "parent").await?;
        }
        Err(Error::InvalidResponse(format!(
            "no datacenter found for datastore {datastore}"
        )))
    }

    /// A datacenter's inventory path (`folder/name`, without the root folder), as the
    /// datastore HTTP access's `dcPath` wants it.
    pub(crate) async fn datacenter_path(&self, s: &Session, dc: &str) -> Result<String> {
        check("datacenter", dc)?;
        let root = self
            .vim(s)?
            .root_folder
            .clone()
            .unwrap_or_else(|| "group-d1".into());
        let mut names = vec![
            self.property(s, "Datacenter", dc, "name")
                .await?
                .map(|e| e.text())
                .ok_or_else(|| Error::InvalidResponse(format!("datacenter {dc} has no name")))?,
        ];
        let mut cur = self.property(s, "Datacenter", dc, "parent").await?;
        for _ in 0..16 {
            let Some(p) = cur else { break };
            let id = p.text();
            if id == root || !moref_ok(&id) || p.attr("type") != Some("Folder") {
                break;
            }
            names.push(
                self.property(s, "Folder", &id, "name")
                    .await?
                    .map(|e| e.text())
                    .unwrap_or_default(),
            );
            cur = self.property(s, "Folder", &id, "parent").await?;
        }
        names.reverse();
        Ok(names.join("/"))
    }

    fn file_manager(&self, s: &Session) -> Result<String> {
        let v = self.vim(s)?;
        Ok(v.file_manager
            .clone()
            .unwrap_or_else(|| "FileManager".into()))
    }

    /// `FileManager.MakeDirectory`: creates folder `path` (relative to the datastore's root;
    /// missing parents too).
    pub async fn make_datastore_folder(
        &self,
        s: &Session,
        datastore: &str,
        path: &str,
    ) -> Result<()> {
        let path = path.trim_matches('/');
        if path.is_empty() || !datastore_path_ok(path) || path.chars().count() > 255 {
            return Err(bad("invalid folder path"));
        }
        let (name, dc) = self.datastore_place(s, datastore).await?;
        let fm = self.file_manager(s)?;
        self.vim_call(
            s,
            &format!(
                r#"<urn:MakeDirectory><urn:_this type="FileManager">{}</urn:_this><urn:name>{}</urn:name><urn:datacenter type="Datacenter">{}</urn:datacenter><urn:createParentDirectories>true</urn:createParentDirectories></urn:MakeDirectory>"#,
                escape(&fm),
                escape(&format!("[{name}] {path}")),
                escape(&dc)
            ),
        )
        .await?;
        Ok(())
    }

    /// `FileManager.DeleteDatastoreFile_Task`: deletes file or folder `path` (a folder with
    /// everything in it). The datastore's root can't be deleted.
    pub async fn delete_datastore_file(
        &self,
        s: &Session,
        datastore: &str,
        path: &str,
    ) -> Result<String> {
        let path = path.trim_matches('/');
        if path.is_empty() || !datastore_path_ok(path) {
            return Err(bad("invalid path"));
        }
        let (name, dc) = self.datastore_place(s, datastore).await?;
        let fm = self.file_manager(s)?;
        self.task_call(
            s,
            "DeleteDatastoreFile_Task",
            "FileManager",
            &fm,
            &format!(
                r#"<urn:name>{}</urn:name><urn:datacenter type="Datacenter">{}</urn:datacenter>"#,
                escape(&format!("[{name}] {path}")),
                escape(&dc)
            ),
        )
        .await
    }

    /// Waits (at most about 30 s) for a short task and answers its `info.result`.
    pub(crate) async fn task_result(&self, s: &Session, task: &str) -> Result<Option<Element>> {
        let mut wait = 200;
        for _ in 0..40 {
            let info = self
                .property(s, "Task", task, "info")
                .await?
                .ok_or_else(|| Error::InvalidResponse("task without info".into()))?;
            match info.child_text("state").as_deref() {
                Some("success") => return Ok(info.child("result").cloned()),
                Some("error") => {
                    let msg = info
                        .child("error")
                        .and_then(|e| e.child_text("localizedMessage"))
                        .filter(|m| !m.is_empty())
                        .unwrap_or_else(|| "the vCenter task failed".into());
                    return Err(Error::Api {
                        status: StatusCode::BAD_GATEWAY,
                        message: msg,
                    });
                }
                _ => {}
            }
            tokio::time::sleep(std::time::Duration::from_millis(wait)).await;
            wait = (wait * 3 / 2).min(1000);
        }
        Err(Error::Api {
            status: StatusCode::GATEWAY_TIMEOUT,
            message: "vCenter took too long to list the folder".into(),
        })
    }

    /// A `*_Task` method on `ty` `id` with `args` (already escaped XML); the task id.
    pub(crate) async fn task_call(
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

fn recent_task(id: &str, info: &Element) -> RecentTask {
    let description_id = info.child_text("descriptionId").unwrap_or_default();
    let entity = info.child("entity");
    RecentTask {
        task: id.to_owned(),
        name: info
            .child_text("name")
            .filter(|n| !n.is_empty())
            .unwrap_or_else(|| description_id.clone()),
        description_id,
        entity_type: entity.and_then(|e| e.attr("type")).map(str::to_owned),
        entity: entity.map(Element::text),
        entity_name: info.child_text("entityName"),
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
        user: info.child("reason").and_then(|r| r.child_text("userName")),
        queue_time: info.child_text("queueTime"),
        start_time: info.child_text("startTime"),
        complete_time: info.child_text("completeTime"),
    }
}

/// `(counter id, metric name, unit key)` of the [`PERF_METRICS`] in a
/// `QueryPerfCounterByLevel` answer.
pub(crate) fn perf_counters(root: &Element) -> Vec<(String, String, String)> {
    let mut out = vec![];
    if let Some(resp) = root.find("QueryPerfCounterByLevelResponse") {
        for c in resp.all("returnval") {
            let key = |sec: &str| {
                c.child(sec)
                    .and_then(|x| x.child_text("key"))
                    .unwrap_or_default()
            };
            let name = format!(
                "{}.{}.{}",
                key("groupInfo"),
                key("nameInfo"),
                c.child_text("rollupType").unwrap_or_default()
            );
            if let Some(id) = c
                .child_text("key")
                .filter(|k| k.chars().all(|ch| ch.is_ascii_digit()) && !k.is_empty())
                && PERF_METRICS.contains(&name.as_str())
                && !out
                    .iter()
                    .any(|(_, n, _): &(String, String, String)| *n == name)
            {
                out.push((id, name, key("unitInfo")));
            }
        }
    }
    out.sort_by_key(|(_, n, _)| PERF_METRICS.iter().position(|m| m == n));
    out
}

fn perf_result(root: &Element, counters: &[(String, String, String)]) -> Perf {
    let Some(m) = root
        .find("QueryPerfResponse")
        .and_then(|r| r.child("returnval"))
    else {
        return Perf {
            times: vec![],
            series: vec![],
        };
    };
    let times: Vec<String> = m
        .all("sampleInfo")
        .map(|i| i.child_text("timestamp").unwrap_or_default())
        .collect();
    let series = counters
        .iter()
        .filter_map(|(id, name, unit)| {
            let v = m.all("value").find(|v| {
                v.child("id")
                    .and_then(|i| i.child_text("counterId"))
                    .as_deref()
                    == Some(id.as_str())
                    && v.child("id")
                        .and_then(|i| i.child_text("instance"))
                        .unwrap_or_default()
                        .is_empty()
            })?;
            let percent = unit == "percent";
            let values = v
                .all("value")
                .map(|x| {
                    x.text()
                        .trim()
                        .parse::<f64>()
                        .ok()
                        .filter(|n| *n >= 0.0) // -1: no sample
                        .map(|n| if percent { n / 100.0 } else { n })
                })
                .collect();
            Some(PerfSeries {
                metric: name.clone(),
                unit: if percent {
                    "percent".into()
                } else {
                    unit.clone()
                },
                values,
            })
        })
        .collect();
    Perf { times, series }
}

fn datastore_file(f: &Element) -> DatastoreFile {
    let kind = match f.attr("type").unwrap_or("FileInfo") {
        "FolderFileInfo" => "folder",
        "VmDiskFileInfo" => "disk",
        "IsoImageFileInfo" => "iso",
        "VmConfigFileInfo" => "config",
        "VmLogFileInfo" => "log",
        "VmNvramFileInfo" => "nvram",
        "VmSnapshotFileInfo" => "snapshot",
        "FloppyImageFileInfo" => "floppy",
        "TemplateConfigFileInfo" => "template",
        _ => "file",
    };
    DatastoreFile {
        name: f.child_text("path").unwrap_or_default(),
        kind: kind.into(),
        size: f.child_text("fileSize").and_then(|v| v.trim().parse().ok()),
        modified: f.child_text("modification"),
    }
}

fn event(e: &Element) -> EventInfo {
    EventInfo {
        key: e
            .child_text("key")
            .and_then(|k| k.trim().parse().ok())
            .unwrap_or(0),
        kind: e.attr("type").unwrap_or("Event").to_owned(),
        time: e.child_text("createdTime").unwrap_or_default(),
        user: e.child_text("userName").filter(|u| !u.is_empty()),
        message: e.child_text("fullFormattedMessage").unwrap_or_default(),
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

/// One DRS rule of a cluster (`configurationEx.rule`).
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct DrsRule {
    pub key: i64,
    pub name: String,
    /// `affinity` (keep together), `anti-affinity` (keep apart), `vm-host` or `dependency`
    /// (shown, not edited here) or the vSphere type name of another kind.
    pub kind: String,
    pub enabled: bool,
    pub mandatory: bool,
    pub in_compliance: Option<bool>,
    pub vms: Vec<NamedRef>,
    /// VM-host rules: `vm group → must / should (not) run on host group`.
    pub detail: Option<String>,
    /// VM-host rules: the groups and `must`, `should`, `must-not` or `should-not`.
    pub vm_group: Option<String>,
    pub host_group: Option<String>,
    pub relation: Option<String>,
}

/// A managed object with its name.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct NamedRef {
    pub id: String,
    pub name: String,
}

/// A rule to create, or the new state of one: VM-VM (`affinity`, `anti-affinity`, with
/// `vms`) or VM-host (`vm-host`, with `vm_group`, `host_group` and `relation`).
#[derive(Debug, Clone, Deserialize, PartialEq)]
pub struct DrsRuleSpec {
    pub name: String,
    pub kind: String,
    pub enabled: bool,
    #[serde(default)]
    pub vms: Vec<String>,
    #[serde(default)]
    pub vm_group: String,
    #[serde(default)]
    pub host_group: String,
    #[serde(default)]
    pub relation: String,
}

/// How a VM-host rule ties its VM group to its host group.
pub const RELATIONS: &[&str] = &["must", "should", "must-not", "should-not"];

/// A DRS group name: 1–80 characters, no control characters.
pub fn group_name_ok(n: &str) -> bool {
    rule_name_ok(n)
}

/// CPU (MHz) or memory (MB) allocation of a VM (`ResourceAllocationInfo`).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Allocation {
    pub reservation: i64,
    /// `-1`: unlimited.
    pub limit: i64,
    /// `low`, `normal`, `high` or `custom`.
    pub shares_level: String,
    pub shares: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct VmResources {
    pub cpu: Allocation,
    pub memory: Allocation,
}

pub const SHARES_LEVELS: &[&str] = &["low", "normal", "high", "custom"];
pub const MAX_NOTES: usize = 4096;

fn rule_name_ok(n: &str) -> bool {
    let n = n.trim();
    !n.is_empty() && n.chars().count() <= 80 && !n.chars().any(char::is_control)
}

impl DrsRuleSpec {
    pub fn check(&self) -> Result<()> {
        if !rule_name_ok(&self.name) {
            return Err(bad("the rule name must be 1 to 80 characters"));
        }
        if self.kind == "vm-host" {
            if !group_name_ok(&self.vm_group) || !group_name_ok(&self.host_group) {
                return Err(bad("a VM-host rule needs a VM group and a host group"));
            }
            if !RELATIONS.contains(&self.relation.as_str()) {
                return Err(bad("invalid VM-host relation"));
            }
            if !self.vms.is_empty() {
                return Err(bad("a VM-host rule names groups, not VMs"));
            }
            return Ok(());
        }
        if !matches!(self.kind.as_str(), "affinity" | "anti-affinity") {
            return Err(bad(
                "the rule kind must be affinity, anti-affinity or vm-host",
            ));
        }
        if !(2..=100).contains(&self.vms.len()) {
            return Err(bad("a rule needs 2 to 100 virtual machines"));
        }
        let mut seen = std::collections::HashSet::new();
        for v in &self.vms {
            check("VM", v)?;
            if !seen.insert(v) {
                return Err(bad("a virtual machine is listed twice"));
            }
        }
        Ok(())
    }

    fn xml(&self, key: Option<i64>) -> String {
        if self.kind == "vm-host" {
            // ClusterVmHostRuleInfo: the ClusterRuleInfo fields, then vmGroupName and one of
            // affineHostGroupName / antiAffineHostGroupName. `mandatory` makes it a must rule.
            let host_tag = if self.relation.ends_with("-not") {
                "antiAffineHostGroupName"
            } else {
                "affineHostGroupName"
            };
            let key = key.map_or(String::new(), |k| format!("<urn:key>{k}</urn:key>"));
            return format!(
                r#"<urn:info xsi:type="urn:ClusterVmHostRuleInfo">{key}<urn:enabled>{}</urn:enabled><urn:name>{}</urn:name><urn:mandatory>{}</urn:mandatory><urn:vmGroupName>{}</urn:vmGroupName><urn:{host_tag}>{}</urn:{host_tag}></urn:info>"#,
                self.enabled,
                escape(self.name.trim()),
                self.relation.starts_with("must"),
                escape(self.vm_group.trim()),
                escape(self.host_group.trim()),
            );
        }
        let ty = if self.kind == "affinity" {
            "ClusterAffinityRuleSpec"
        } else {
            "ClusterAntiAffinityRuleSpec"
        };
        // ClusterRuleInfo order: key, status, enabled, name, mandatory, userCreated, …; then vm.
        let mut s = format!(r#"<urn:info xsi:type="urn:{ty}">"#);
        if let Some(k) = key {
            s.push_str(&format!("<urn:key>{k}</urn:key>"));
        }
        s.push_str(&format!(
            "<urn:enabled>{}</urn:enabled><urn:name>{}</urn:name>",
            self.enabled,
            escape(self.name.trim())
        ));
        for v in &self.vms {
            s.push_str(&format!(
                r#"<urn:vm type="VirtualMachine">{}</urn:vm>"#,
                escape(v)
            ));
        }
        s.push_str("</urn:info>");
        s
    }
}

impl Allocation {
    pub fn check(&self, what: &str) -> Result<()> {
        if self.reservation < 0 {
            return Err(bad(&format!("the {what} reservation can't be negative")));
        }
        if self.limit != -1 && self.limit < self.reservation.max(1) {
            return Err(bad(&format!(
                "the {what} limit must be unlimited or at least the reservation"
            )));
        }
        if !SHARES_LEVELS.contains(&self.shares_level.as_str()) {
            return Err(bad(&format!("invalid {what} shares level")));
        }
        if self.shares_level == "custom" && !(1..=1_000_000).contains(&self.shares) {
            return Err(bad(&format!("custom {what} shares must be 1 to 1000000")));
        }
        Ok(())
    }

    fn xml(&self, tag: &str) -> String {
        // ResourceAllocationInfo order: reservation, expandableReservation, limit, shares.
        // `shares` is required in SharesInfo; vCenter ignores it unless the level is custom.
        format!(
            "<urn:{tag}><urn:reservation>{}</urn:reservation><urn:limit>{}</urn:limit><urn:shares><urn:shares>{}</urn:shares><urn:level>{}</urn:level></urn:shares></urn:{tag}>",
            self.reservation,
            self.limit,
            self.shares.max(1),
            self.shares_level
        )
    }

    fn read(e: Option<&Element>) -> Self {
        let num = |k: &str, d: i64| {
            e.and_then(|e| e.child_text(k))
                .and_then(|v| v.trim().parse().ok())
                .unwrap_or(d)
        };
        let shares = e.and_then(|e| e.child("shares"));
        Self {
            reservation: num("reservation", 0),
            limit: num("limit", -1),
            shares_level: shares
                .and_then(|s| s.child_text("level"))
                .unwrap_or_else(|| "normal".into()),
            shares: shares
                .and_then(|s| s.child_text("shares"))
                .and_then(|v| v.trim().parse().ok())
                .unwrap_or(0),
        }
    }
}

fn drs_rule(r: &Element) -> DrsRule {
    let ty = r.attr("type").unwrap_or_default();
    let ty = ty.rsplit(':').next().unwrap_or(ty);
    let flag = |k: &str| r.child_text(k).map(|v| v.trim() == "true");
    let kind = match ty {
        "ClusterAffinityRuleSpec" => "affinity",
        "ClusterAntiAffinityRuleSpec" => "anti-affinity",
        "ClusterVmHostRuleInfo" => "vm-host",
        "ClusterDependencyRuleInfo" => "dependency",
        other => other,
    };
    let detail = match kind {
        "vm-host" => {
            let vm = r.child_text("vmGroupName").unwrap_or_default();
            let must = flag("mandatory") == Some(true);
            r.child_text("affineHostGroupName")
                .map(|h| (if must { "must run on" } else { "should run on" }, h))
                .or_else(|| {
                    r.child_text("antiAffineHostGroupName").map(|h| {
                        (
                            if must {
                                "must not run on"
                            } else {
                                "should not run on"
                            },
                            h,
                        )
                    })
                })
                .map(|(verb, h)| format!("{vm} {verb} {h}"))
        }
        "dependency" => Some(format!(
            "{} after {}",
            r.child_text("vmGroup").unwrap_or_default(),
            r.child_text("dependsOnVmGroup").unwrap_or_default()
        )),
        _ => None,
    };
    let (host_group, relation) = if kind == "vm-host" {
        let must = flag("mandatory") == Some(true);
        match (
            r.child_text("affineHostGroupName"),
            r.child_text("antiAffineHostGroupName"),
        ) {
            (Some(h), _) => (Some(h), Some(if must { "must" } else { "should" })),
            (None, Some(h)) => (Some(h), Some(if must { "must-not" } else { "should-not" })),
            _ => (None, None),
        }
    } else {
        (None, None)
    };
    DrsRule {
        key: r
            .child_text("key")
            .and_then(|k| k.trim().parse().ok())
            .unwrap_or(0),
        name: r.child_text("name").unwrap_or_default(),
        kind: kind.into(),
        enabled: flag("enabled").unwrap_or(false),
        mandatory: flag("mandatory").unwrap_or(false),
        in_compliance: flag("inCompliance"),
        vms: r
            .all("vm")
            .map(|v| NamedRef {
                id: v.text(),
                name: String::new(),
            })
            .collect(),
        detail,
        vm_group: (kind == "vm-host")
            .then(|| r.child_text("vmGroupName"))
            .flatten(),
        host_group,
        relation: relation.map(str::to_owned),
    }
}

impl Vsphere {
    /// DRS rules of a cluster, with the names of their VMs.
    pub async fn drs_rules(&self, s: &Session, cluster: &str) -> Result<Vec<DrsRule>> {
        check("cluster", cluster)?;
        let Some(c) = self
            .property(s, "ClusterComputeResource", cluster, "configurationEx")
            .await?
        else {
            return Ok(vec![]);
        };
        let mut rules: Vec<DrsRule> = c.all("rule").map(drs_rule).collect();
        let mut vms: Vec<(String, String)> = rules
            .iter()
            .flat_map(|r| {
                r.vms
                    .iter()
                    .map(|v| ("VirtualMachine".to_owned(), v.id.clone()))
            })
            .collect();
        vms.sort();
        vms.dedup();
        if !vms.is_empty() {
            let names = self.names(s, &vms, |_| "name").await?;
            for r in &mut rules {
                for v in &mut r.vms {
                    v.name = names.get(&v.id).cloned().unwrap_or_else(|| v.id.clone());
                }
            }
        }
        rules.sort_by_key(|r| r.name.to_lowercase());
        Ok(rules)
    }

    async fn rules_spec(&self, s: &Session, cluster: &str, spec: &str) -> Result<String> {
        check("cluster", cluster)?;
        // ClusterConfigSpecEx: rulesSpec comes after dasConfig / drsConfig, which are left out.
        let args = format!(
            r#"<urn:spec xsi:type="urn:ClusterConfigSpecEx"><urn:rulesSpec>{spec}</urn:rulesSpec></urn:spec><urn:modify>true</urn:modify>"#
        );
        self.task_call(
            s,
            "ReconfigureComputeResource_Task",
            "ClusterComputeResource",
            cluster,
            &args,
        )
        .await
    }

    /// Adds a VM-VM affinity or anti-affinity rule (not mandatory, as vSphere creates them).
    pub async fn add_drs_rule(
        &self,
        s: &Session,
        cluster: &str,
        r: &DrsRuleSpec,
    ) -> Result<String> {
        r.check()?;
        let spec = format!("<urn:operation>add</urn:operation>{}", r.xml(None));
        self.rules_spec(s, cluster, &spec).await
    }

    /// Changes the name, state or VMs of VM-VM rule `key`.
    pub async fn edit_drs_rule(
        &self,
        s: &Session,
        cluster: &str,
        key: i64,
        r: &DrsRuleSpec,
    ) -> Result<String> {
        r.check()?;
        let spec = format!("<urn:operation>edit</urn:operation>{}", r.xml(Some(key)));
        self.rules_spec(s, cluster, &spec).await
    }

    /// Removes rule `key` (of any kind).
    pub async fn remove_drs_rule(&self, s: &Session, cluster: &str, key: i64) -> Result<String> {
        let spec = format!(
            r#"<urn:operation>remove</urn:operation><urn:removeKey xsi:type="xsd:int">{key}</urn:removeKey>"#
        );
        self.rules_spec(s, cluster, &spec).await
    }

    /// CPU and memory reservation, limit and shares of a VM.
    pub async fn vm_resources(&self, s: &Session, vm: &str) -> Result<VmResources> {
        check("VM", vm)?;
        let objs = [("VirtualMachine".to_owned(), vm.to_owned())];
        let o = self
            .properties_many(
                s,
                &objs,
                &[(
                    "VirtualMachine",
                    &["config.cpuAllocation", "config.memoryAllocation"],
                )],
            )
            .await?
            .into_iter()
            .next()
            .ok_or_else(|| Error::Api {
                status: StatusCode::NOT_FOUND,
                message: format!("VM {vm} not found"),
            })?;
        let get = |k: &str| o.props.iter().find(|(n, _)| n == k).map(|(_, v)| v);
        Ok(VmResources {
            cpu: Allocation::read(get("config.cpuAllocation")),
            memory: Allocation::read(get("config.memoryAllocation")),
        })
    }

    /// Sets CPU (MHz) and memory (MB) reservation, limit and shares.
    pub async fn set_vm_resources(&self, s: &Session, vm: &str, r: &VmResources) -> Result<String> {
        check("VM", vm)?;
        r.cpu.check("CPU")?;
        r.memory.check("memory")?;
        // VirtualMachineConfigSpec order: … cpuAllocation, memoryAllocation …
        let args = format!(
            "<urn:spec>{}{}</urn:spec>",
            r.cpu.xml("cpuAllocation"),
            r.memory.xml("memoryAllocation")
        );
        self.task_call(s, "ReconfigVM_Task", "VirtualMachine", vm, &args)
            .await
    }

    /// The VM's notes (`config.annotation`).
    pub async fn vm_notes(&self, s: &Session, vm: &str) -> Result<String> {
        check("VM", vm)?;
        Ok(self
            .property(s, "VirtualMachine", vm, "config.annotation")
            .await?
            .map(|e| e.text())
            .unwrap_or_default())
    }

    pub async fn set_vm_notes(&self, s: &Session, vm: &str, notes: &str) -> Result<String> {
        check("VM", vm)?;
        if notes.chars().count() > MAX_NOTES {
            return Err(bad("notes are limited to 4096 characters"));
        }
        if notes
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\n' | '\t' | '\r'))
        {
            return Err(bad("notes can't contain control characters"));
        }
        let args = format!(
            "<urn:spec><urn:annotation>{}</urn:annotation></urn:spec>",
            escape(notes)
        );
        self.task_call(s, "ReconfigVM_Task", "VirtualMachine", vm, &args)
            .await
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

    #[test]
    fn reads_tasks_and_events() {
        let info = xml::parse(r#"<val xsi:type="TaskInfo"><key>task-9</key><task type="Task">task-9</task><name>PowerOnVM_Task</name><descriptionId>VirtualMachine.powerOn</descriptionId><entity type="VirtualMachine">vm-42</entity><entityName>web-01</entityName><state>error</state><error><fault xsi:type="InvalidPowerState"/><localizedMessage>The attempted operation cannot be performed in the current state (Powered on).</localizedMessage></error><reason xsi:type="TaskReasonUser"><userName>VSPHERE.LOCAL\admin</userName></reason><queueTime>2026-12-16T08:00:00Z</queueTime></val>"#).unwrap();
        let t = recent_task("task-9", &info);
        assert_eq!(t.name, "PowerOnVM_Task");
        assert_eq!(t.entity_type.as_deref(), Some("VirtualMachine"));
        assert_eq!(t.user.as_deref(), Some("VSPHERE.LOCAL\\admin"));
        assert!(t.error.unwrap().starts_with("The attempted"));
        let r = xml::parse(r#"<QueryEventsResponse xmlns="urn:vim25"><returnval xsi:type="VmPoweredOnEvent"><key>311</key><chainId>310</chainId><createdTime>2026-12-16T08:01:00Z</createdTime><userName>VSPHERE.LOCAL\admin</userName><fullFormattedMessage>web-01 on host-5 is powered on</fullFormattedMessage></returnval></QueryEventsResponse>"#).unwrap();
        let e: Vec<EventInfo> = r.all("returnval").map(event).collect();
        assert_eq!(e[0].kind, "VmPoweredOnEvent");
        assert_eq!(e[0].key, 311);
        assert_eq!(e[0].message, "web-01 on host-5 is powered on");
    }

    #[test]
    fn reads_performance() {
        let c = xml::parse(r#"<Envelope><QueryPerfCounterByLevelResponse xmlns="urn:vim25"><returnval><key>2</key><nameInfo><key>usage</key></nameInfo><groupInfo><key>cpu</key></groupInfo><unitInfo><key>percent</key></unitInfo><rollupType>average</rollupType></returnval><returnval><key>143</key><nameInfo><key>usage</key></nameInfo><groupInfo><key>net</key></groupInfo><unitInfo><key>kiloBytesPerSecond</key></unitInfo><rollupType>average</rollupType></returnval><returnval><key>6</key><nameInfo><key>usagemhz</key></nameInfo><groupInfo><key>cpu</key></groupInfo><unitInfo><key>megaHertz</key></unitInfo><rollupType>average</rollupType></returnval></QueryPerfCounterByLevelResponse></Envelope>"#).unwrap();
        let counters = perf_counters(&c);
        assert_eq!(counters.len(), 2);
        assert_eq!(counters[0].1, "cpu.usage.average");
        let r = xml::parse(r#"<Envelope><QueryPerfResponse xmlns="urn:vim25"><returnval xsi:type="PerfEntityMetric"><entity type="VirtualMachine">vm-1</entity><sampleInfo><timestamp>2026-12-16T08:00:00Z</timestamp><interval>20</interval></sampleInfo><sampleInfo><timestamp>2026-12-16T08:00:20Z</timestamp><interval>20</interval></sampleInfo><value xsi:type="PerfMetricIntSeries"><id><counterId>2</counterId><instance></instance></id><value>1250</value><value>-1</value></value><value xsi:type="PerfMetricIntSeries"><id><counterId>2</counterId><instance>0</instance></id><value>9999</value><value>9999</value></value><value xsi:type="PerfMetricIntSeries"><id><counterId>143</counterId><instance></instance></id><value>80</value><value>120</value></value></returnval></QueryPerfResponse></Envelope>"#).unwrap();
        let p = perf_result(&r, &counters);
        assert_eq!(p.times.len(), 2);
        assert_eq!(p.series[0].values, vec![Some(12.5), None]);
        assert_eq!(p.series[1].unit, "kiloBytesPerSecond");
        assert_eq!(p.series[1].values, vec![Some(80.0), Some(120.0)]);
    }

    #[test]
    fn reads_datastore_files_and_checks_paths() {
        let r = xml::parse(r#"<result xsi:type="HostDatastoreBrowserSearchResults"><datastore type="Datastore">datastore-31</datastore><folderPath>[ds] iso</folderPath><file xsi:type="FolderFileInfo"><path>old</path><modification>2026-01-01T00:00:00Z</modification></file><file xsi:type="IsoImageFileInfo"><path>ubuntu.iso</path><fileSize>2684354560</fileSize></file></result>"#).unwrap();
        let f: Vec<DatastoreFile> = r.all("file").map(datastore_file).collect();
        assert_eq!(f[0].kind, "folder");
        assert_eq!(f[1].kind, "iso");
        assert_eq!(f[1].size, Some(2684354560));
        assert!(datastore_path_ok("") && datastore_path_ok("iso/linux"));
        assert!(
            !datastore_path_ok("../x")
                && !datastore_path_ok("/etc")
                && !datastore_path_ok("a/../b")
                && !datastore_path_ok("[x] y")
                && !datastore_path_ok("a//b")
        );
    }

    #[test]
    fn reads_drs_rules() {
        let x = xml::parse(r#"<Envelope><val xsi:type="ClusterConfigInfoEx"><rule xsi:type="ClusterAntiAffinityRuleSpec"><key>3</key><status>green</status><enabled>true</enabled><name>web apart</name><mandatory>false</mandatory><userCreated>true</userCreated><inCompliance>true</inCompliance><vm type="VirtualMachine">vm-1</vm><vm type="VirtualMachine">vm-2</vm></rule><rule xsi:type="ClusterVmHostRuleInfo"><key>4</key><enabled>true</enabled><name>gpu</name><mandatory>true</mandatory><vmGroupName>ml</vmGroupName><affineHostGroupName>gpu-hosts</affineHostGroupName></rule></val></Envelope>"#).unwrap();
        let rules: Vec<DrsRule> = x.find("val").unwrap().all("rule").map(drs_rule).collect();
        assert_eq!(rules[0].kind, "anti-affinity");
        assert_eq!(rules[0].key, 3);
        assert_eq!(rules[0].vms.len(), 2);
        assert_eq!(rules[0].in_compliance, Some(true));
        assert_eq!(rules[1].kind, "vm-host");
        assert_eq!(rules[1].detail.as_deref(), Some("ml must run on gpu-hosts"));
        assert_eq!(rules[1].vm_group.as_deref(), Some("ml"));
        assert_eq!(rules[1].relation.as_deref(), Some("must"));
        let vh = DrsRuleSpec {
            name: "gpu".into(),
            kind: "vm-host".into(),
            enabled: true,
            vms: vec![],
            vm_group: "ml".into(),
            host_group: "gpu-hosts".into(),
            relation: "should-not".into(),
        };
        assert!(vh.check().is_ok());
        assert_eq!(
            vh.xml(Some(4)),
            r#"<urn:info xsi:type="urn:ClusterVmHostRuleInfo"><urn:key>4</urn:key><urn:enabled>true</urn:enabled><urn:name>gpu</urn:name><urn:mandatory>false</urn:mandatory><urn:vmGroupName>ml</urn:vmGroupName><urn:antiAffineHostGroupName>gpu-hosts</urn:antiAffineHostGroupName></urn:info>"#
        );
        assert!(
            DrsRuleSpec {
                relation: "maybe".into(),
                ..vh.clone()
            }
            .check()
            .is_err()
        );
        assert!(
            DrsRuleSpec {
                host_group: "".into(),
                ..vh
            }
            .check()
            .is_err()
        );
    }

    #[test]
    fn checks_rules_and_allocations() {
        let mut r = DrsRuleSpec {
            name: "db apart".into(),
            kind: "anti-affinity".into(),
            enabled: true,
            vms: vec!["vm-1".into(), "vm-2".into()],
            vm_group: String::new(),
            host_group: String::new(),
            relation: String::new(),
        };
        assert!(r.check().is_ok());
        assert!(r.xml(Some(7)).starts_with(r#"<urn:info xsi:type="urn:ClusterAntiAffinityRuleSpec"><urn:key>7</urn:key><urn:enabled>true</urn:enabled><urn:name>db apart</urn:name>"#));
        r.vms.pop();
        assert!(r.check().is_err());
        r.vms = vec!["vm-1".into(), "vm-1".into()];
        assert!(r.check().is_err());
        r.vms = vec!["vm-1".into(), "vm/2".into()];
        assert!(r.check().is_err());
        let a = Allocation {
            reservation: 1000,
            limit: 500,
            shares_level: "normal".into(),
            shares: 0,
        };
        assert!(a.check("CPU").is_err());
        let a = Allocation { limit: -1, ..a };
        assert!(a.check("CPU").is_ok());
        assert_eq!(
            a.xml("cpuAllocation"),
            "<urn:cpuAllocation><urn:reservation>1000</urn:reservation><urn:limit>-1</urn:limit><urn:shares><urn:shares>1</urn:shares><urn:level>normal</urn:level></urn:shares></urn:cpuAllocation>"
        );
        assert!(
            Allocation {
                shares_level: "custom".into(),
                shares: 0,
                ..a.clone()
            }
            .check("CPU")
            .is_err()
        );
        assert!(
            Allocation {
                shares_level: "max".into(),
                ..a
            }
            .check("CPU")
            .is_err()
        );
    }
}
