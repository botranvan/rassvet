//! VM operations the vCenter Automation REST API lacks, through vim25 SOAP
//! (`rassvet_vsphere_client::vim`): snapshots, rename, disk extend, and task progress.
//! Fixed routes, not a pass-through: each checks its input and audits its change.
//!
//! * `GET    /api/platform/vim/{vc}/vms/{vm}/snapshots`
//! * `POST   /api/platform/vim/{vc}/vms/{vm}/snapshots` `{name, description?, memory?, quiesce?}`
//! * `DELETE /api/platform/vim/{vc}/vms/{vm}/snapshots` (all)
//! * `POST   /api/platform/vim/{vc}/snapshots/{snapshot}/revert`
//! * `DELETE /api/platform/vim/{vc}/snapshots/{snapshot}?children=true`
//! * `POST   /api/platform/vim/{vc}/vms/{vm}/rename` `{name}`
//! * `POST   /api/platform/vim/{vc}/vms/{vm}/disks/{disk}/extend` `{capacity}` (bytes)
//! * `GET    /api/platform/vim/{vc}/tasks/{task}`
//! * `GET    /api/platform/vim/{vc}/alarms` (triggered alarms)
//! * `POST   /api/platform/vim/{vc}/alarms/acknowledge` `{alarm, entity_type, entity}`
//! * `GET    /api/platform/vim/{vc}/hosts/maintenance` (`[{host, maintenance}]`)
//! * `POST   /api/platform/vim/{vc}/hosts/{host}/maintenance` `{enter, evacuate_powered_off?}`
//! * `GET    /api/platform/vim/{vc}/snapshots` (VMs with snapshots, with their age)
//! * `GET    /api/platform/vim/{vc}/folders` (VM folders with parent and contents)
//! * `POST   /api/platform/vim/{vc}/folders` `{parent, name}` (answers `{folder}`)
//! * `POST   /api/platform/vim/{vc}/folders/{folder}/rename` `{name}`
//! * `DELETE /api/platform/vim/{vc}/folders/{folder}` (empty folders only)
//! * `POST   /api/platform/vim/{vc}/folders/{folder}/move` `{vms: [...]}`
//! * `GET    /api/platform/vim/{vc}/recent-tasks`
//! * `GET    /api/platform/vim/{vc}/events/{type}/{entity}` (newest first)
//! * `GET    /api/platform/vim/{vc}/perf/{type}/{entity}` (last hour, 20 s samples)
//! * `GET    /api/platform/vim/{vc}/clusters/{cluster}/settings`
//! * `POST   /api/platform/vim/{vc}/clusters/{cluster}/settings` `{ha_enabled, drs_enabled, drs_behavior}`
//! * `POST   /api/platform/vim/{vc}/hosts/{host}/power` `{action: "reboot" | "shutdown"}`
//! * `GET    /api/platform/vim/{vc}/datastores/{datastore}/files?path=`
//! * `DELETE /api/platform/vim/{vc}/datastores/{datastore}/files?path=` (a file or a folder)
//! * `POST   /api/platform/vim/{vc}/datastores/{datastore}/folders` `{path}`
//! * `GET    /api/platform/vim/{vc}/clusters/{cluster}/rules` (DRS rules)
//! * `POST   /api/platform/vim/{vc}/clusters/{cluster}/rules` `{name, kind, enabled, vms}`
//! * `POST   /api/platform/vim/{vc}/clusters/{cluster}/rules/{key}` (same body: edit)
//! * `DELETE /api/platform/vim/{vc}/clusters/{cluster}/rules/{key}`
//! * `GET    /api/platform/vim/{vc}/vms/{vm}/resources` (CPU / memory reservation, limit, shares)
//! * `POST   /api/platform/vim/{vc}/vms/{vm}/resources` `{cpu, memory}`
//! * `GET    /api/platform/vim/{vc}/vms/{vm}/notes`, `POST` `{notes}`
//! * `GET    /api/platform/vim/{vc}/clusters/{cluster}/groups` (DRS VM and host groups)
//! * `POST   /api/platform/vim/{vc}/clusters/{cluster}/groups` `{name, kind, members}`
//! * `POST   /api/platform/vim/{vc}/clusters/{cluster}/groups/{name}` (same body: new members)
//! * `DELETE /api/platform/vim/{vc}/clusters/{cluster}/groups/{name}`
//! * `GET    /api/platform/vim/{vc}/hosts/{host}/details` (hardware, version, NICs, services)
//! * `POST   /api/platform/vim/{vc}/hosts/{host}/services/{key}` `{action}` or `{policy}`
//! * `GET    /api/platform/vim/{vc}/port-groups` (distributed switches and port groups)
//! * `POST   /api/platform/vim/{vc}/switches/{switch}/port-groups` `{name, vlan, ports, description?}`
//! * `POST   /api/platform/vim/{vc}/port-groups/{pg}` (same body: reconfigure)
//! * `DELETE /api/platform/vim/{vc}/port-groups/{pg}`
//!
//! And one REST flow kept server side (several calls that must go together):
//!
//! * `POST   /api/platform/vim/{vc}/library/imports` `{library, name, description?, url}`
//!   (an `.ova` or `.iso` vCenter downloads itself; answers `{item, session}`)
//! * `GET    /api/platform/vim/{vc}/library/imports/{session}`
//! * `DELETE /api/platform/vim/{vc}/library/imports/{session}` (cancel)
//! * `PUT    /api/platform/vim/{vc}/library/uploads?library=&name=&file=&description=`
//!   (the file is the body, streamed on to vCenter; Content-Length is required; answers
//!   `{item, session}`, followed like an import)
//!
//! Changes answer `{task}`; the page follows it with the tasks route.

use axum::{
    Json, Router,
    body::Body,
    extract::{DefaultBodyLimit, Path, Query, State},
    http::{HeaderMap, Method, StatusCode, header},
    routing::{get, post, put},
};
use rassvet_ext_api::ApiError;
use rassvet_vsphere_client::{
    Session, Vsphere,
    drs_groups::{DrsGroup, DrsGroupSpec},
    dvs::{PortGroupSpec, Switches, Vlan},
    host::HostDetails,
    library,
    vim::{
        AlarmState, ClusterSettings, DatastoreListing, DrsRule, DrsRuleSpec, EventInfo, FolderInfo,
        Perf, RecentTask, Snapshots, TaskInfo, VmResources, VmSnapshotSummary,
    },
};
use serde::{Deserialize, Serialize};

use super::{api_error, audit, resolve, signed_out_on_401, vcenter};
use crate::{
    api::{SelectedCloud, SessionId},
    state::AppState,
};

pub fn router() -> Router<AppState> {
    super::vim_access::router()
        .route(
            "/{vc}/vms/{vm}/snapshots",
            get(snapshots).post(create_snapshot).delete(remove_all),
        )
        .route("/{vc}/snapshots/{snapshot}/revert", post(revert))
        .route(
            "/{vc}/snapshots/{snapshot}",
            axum::routing::delete(remove_snapshot),
        )
        .route("/{vc}/vms/{vm}/rename", post(rename))
        .route("/{vc}/vms/{vm}/disks/{disk}/extend", post(extend_disk))
        .route("/{vc}/tasks/{task}", get(task))
        .route("/{vc}/alarms", get(alarms))
        .route("/{vc}/alarms/acknowledge", post(acknowledge))
        .route("/{vc}/hosts/maintenance", get(maintenance))
        .route("/{vc}/hosts/{host}/maintenance", post(set_maintenance))
        .route("/{vc}/snapshots", get(snapshot_summary))
        .route("/{vc}/folders", get(folders).post(create_folder))
        .route("/{vc}/folders/{folder}/rename", post(rename_folder))
        .route(
            "/{vc}/folders/{folder}",
            axum::routing::delete(delete_folder),
        )
        .route("/{vc}/folders/{folder}/move", post(move_into_folder))
        .route("/{vc}/recent-tasks", get(recent_tasks))
        .route("/{vc}/events/{ty}/{entity}", get(events))
        .route("/{vc}/perf/{ty}/{entity}", get(performance))
        .route(
            "/{vc}/clusters/{cluster}/settings",
            get(cluster_settings).post(set_cluster_settings),
        )
        .route("/{vc}/hosts/{host}/power", post(host_power))
        .route(
            "/{vc}/datastores/{datastore}/files",
            get(browse).delete(delete_datastore_file),
        )
        .route(
            "/{vc}/datastores/{datastore}/folders",
            post(make_datastore_folder),
        )
        .route(
            "/{vc}/clusters/{cluster}/rules",
            get(drs_rules).post(add_drs_rule),
        )
        .route(
            "/{vc}/clusters/{cluster}/rules/{key}",
            post(edit_drs_rule).delete(remove_drs_rule),
        )
        .route(
            "/{vc}/vms/{vm}/resources",
            get(vm_resources).post(set_vm_resources),
        )
        .route("/{vc}/vms/{vm}/notes", get(vm_notes).post(set_vm_notes))
        .route(
            "/{vc}/clusters/{cluster}/groups",
            get(drs_groups).post(add_drs_group),
        )
        .route(
            "/{vc}/clusters/{cluster}/groups/{name}",
            post(edit_drs_group).delete(remove_drs_group),
        )
        .route("/{vc}/hosts/{host}/details", get(host_details))
        .route("/{vc}/hosts/{host}/services/{key}", post(host_service))
        .route("/{vc}/port-groups", get(port_groups))
        .route(
            "/{vc}/switches/{switch}/port-groups",
            post(create_port_group),
        )
        .route(
            "/{vc}/port-groups/{pg}",
            post(reconfigure_port_group).delete(delete_port_group),
        )
        .route("/{vc}/library/imports", post(start_import))
        .route(
            "/{vc}/library/uploads",
            put(upload).layer(DefaultBodyLimit::disable()),
        )
        .route(
            "/{vc}/library/imports/{session}",
            get(import_status).delete(cancel_import),
        )
}

#[derive(Serialize)]
pub struct Started {
    pub task: String,
}

pub(super) type Sid = Option<axum::Extension<SessionId>>;
pub(super) type Sel = Option<axum::Extension<SelectedCloud>>;

pub(super) fn map(e: rassvet_vsphere_client::Error) -> ApiError {
    match e {
        rassvet_vsphere_client::Error::Unauthorized(m) => {
            ApiError::new(StatusCode::UNAUTHORIZED, m)
        }
        other => api_error(other.status(), other.to_string()),
    }
}

pub(super) fn bad(m: &str) -> ApiError {
    ApiError::new(StatusCode::BAD_REQUEST, m)
}

/// A VM or snapshot name vCenter accepts: 1–80 characters, no control characters.
fn name_ok(s: &str) -> bool {
    let n = s.trim().chars().count();
    (1..=80).contains(&n) && !s.chars().any(char::is_control)
}

/// Runs `op` with vCenter `vc`'s client and session; audits it when `change` names it, as
/// `202 Accepted` on success (a started task). Use [`with_status`] for other answers.
pub(super) async fn with<T, F>(
    st: &AppState,
    sid: Sid,
    sel: Sel,
    vc: &str,
    change: Option<(Method, String)>,
    op: F,
) -> Result<T, ApiError>
where
    F: AsyncFnOnce(Vsphere, Session) -> Result<T, rassvet_vsphere_client::Error>,
{
    with_status(st, sid, sel, vc, change, StatusCode::ACCEPTED, op).await
}

/// [`with`], auditing a success as `ok`: the status the route answers.
pub(super) async fn with_status<T, F>(
    st: &AppState,
    sid: Sid,
    sel: Sel,
    vc: &str,
    change: Option<(Method, String)>,
    ok: StatusCode,
    op: F,
) -> Result<T, ApiError>
where
    F: AsyncFnOnce(Vsphere, Session) -> Result<T, rassvet_vsphere_client::Error>,
{
    let (sid, cloud_id, cloud, login) = resolve(st, sid, sel).await?;
    let (client, session) = vcenter::target(&cloud, &login, vc)?;
    let result = op(client, session).await.map_err(map);
    if let Some((method, what)) = change {
        let shown = format!("vCenter {vc} vim25 {what}");
        let r = match &result {
            Ok(_) => Ok((ok, ())),
            Err(e) => Err(ApiError::new(e.status, e.message.clone())),
        };
        audit(&cloud_id, login.user_name(), &method, &shown, &r);
    }
    signed_out_on_401(st, &sid, &cloud_id, &cloud, result).await
}

async fn snapshots(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, vm)): Path<(String, String)>,
) -> Result<Json<Snapshots>, ApiError> {
    with(&st, sid, sel, &vc, None, async |c, s| {
        c.snapshots(&s, &vm).await
    })
    .await
    .map(Json)
}

#[derive(Deserialize)]
pub struct NewSnapshot {
    pub name: String,
    #[serde(default)]
    pub description: String,
    /// Include the VM's memory (a powered-on VM then reverts to running).
    #[serde(default)]
    pub memory: bool,
    /// Quiesce the guest file systems (needs VMware Tools).
    #[serde(default)]
    pub quiesce: bool,
}

async fn create_snapshot(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, vm)): Path<(String, String)>,
    Json(b): Json<NewSnapshot>,
) -> Result<(StatusCode, Json<Started>), ApiError> {
    if !name_ok(&b.name) || b.description.len() > 1024 {
        return Err(bad(
            "the name must be 1 to 80 characters and the description at most 1024",
        ));
    }
    let what = format!("CreateSnapshot_Task {vm}");
    let task = with(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::POST, what)),
        async |c, s| {
            c.create_snapshot(&s, &vm, b.name.trim(), &b.description, b.memory, b.quiesce)
                .await
        },
    )
    .await?;
    Ok((StatusCode::ACCEPTED, Json(Started { task })))
}

async fn remove_all(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, vm)): Path<(String, String)>,
) -> Result<(StatusCode, Json<Started>), ApiError> {
    let what = format!("RemoveAllSnapshots_Task {vm}");
    let task = with(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::DELETE, what)),
        async |c, s| c.remove_all_snapshots(&s, &vm).await,
    )
    .await?;
    Ok((StatusCode::ACCEPTED, Json(Started { task })))
}

async fn revert(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, snap)): Path<(String, String)>,
) -> Result<(StatusCode, Json<Started>), ApiError> {
    let what = format!("RevertToSnapshot_Task {snap}");
    let task = with(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::POST, what)),
        async |c, s| c.revert_snapshot(&s, &snap).await,
    )
    .await?;
    Ok((StatusCode::ACCEPTED, Json(Started { task })))
}

#[derive(Deserialize)]
pub struct RemoveQuery {
    #[serde(default)]
    pub children: bool,
}

async fn remove_snapshot(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, snap)): Path<(String, String)>,
    Query(q): Query<RemoveQuery>,
) -> Result<(StatusCode, Json<Started>), ApiError> {
    let what = format!("RemoveSnapshot_Task {snap} children={}", q.children);
    let task = with(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::DELETE, what)),
        async |c, s| c.remove_snapshot(&s, &snap, q.children).await,
    )
    .await?;
    Ok((StatusCode::ACCEPTED, Json(Started { task })))
}

#[derive(Deserialize)]
pub struct Rename {
    pub name: String,
}

async fn rename(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, vm)): Path<(String, String)>,
    Json(b): Json<Rename>,
) -> Result<(StatusCode, Json<Started>), ApiError> {
    if !name_ok(&b.name) {
        return Err(bad("the name must be 1 to 80 characters"));
    }
    let what = format!("Rename_Task {vm}");
    let task = with(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::POST, what)),
        async |c, s| c.rename_vm(&s, &vm, b.name.trim()).await,
    )
    .await?;
    Ok((StatusCode::ACCEPTED, Json(Started { task })))
}

#[derive(Deserialize)]
pub struct Extend {
    /// New size in bytes.
    pub capacity: u64,
}

/// Largest virtual disk vSphere supports: 62 TiB.
const MAX_DISK: u64 = 62 * 1024 * 1024 * 1024 * 1024;

async fn extend_disk(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, vm, disk)): Path<(String, String, String)>,
    Json(b): Json<Extend>,
) -> Result<(StatusCode, Json<Started>), ApiError> {
    if b.capacity == 0 || b.capacity > MAX_DISK {
        return Err(bad("the size must be at most 62 TiB"));
    }
    let what = format!("ReconfigVM_Task {vm} disk {disk} capacity={}", b.capacity);
    let task = with(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::POST, what)),
        async |c, s| c.extend_disk(&s, &vm, &disk, b.capacity).await,
    )
    .await?;
    Ok((StatusCode::ACCEPTED, Json(Started { task })))
}

async fn task(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, task)): Path<(String, String)>,
) -> Result<Json<TaskInfo>, ApiError> {
    with(&st, sid, sel, &vc, None, async |c, s| {
        c.task(&s, &task).await
    })
    .await
    .map(Json)
}

async fn alarms(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path(vc): Path<String>,
) -> Result<Json<Vec<AlarmState>>, ApiError> {
    with(&st, sid, sel, &vc, None, async |c, s| c.alarms(&s).await)
        .await
        .map(Json)
}

#[derive(Deserialize)]
pub struct Acknowledge {
    pub alarm: String,
    pub entity_type: String,
    pub entity: String,
}

async fn acknowledge(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path(vc): Path<String>,
    Json(b): Json<Acknowledge>,
) -> Result<StatusCode, ApiError> {
    if !rassvet_vsphere_client::vim::ALARM_ENTITY_TYPES.contains(&b.entity_type.as_str()) {
        return Err(bad("invalid entity type"));
    }
    let what = format!("AcknowledgeAlarm {} on {}", b.alarm, b.entity);
    with_status(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::POST, what)),
        StatusCode::NO_CONTENT,
        async |c, s| {
            c.acknowledge_alarm(&s, &b.alarm, &b.entity_type, &b.entity)
                .await
        },
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn maintenance(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path(vc): Path<String>,
) -> Result<Json<Vec<HostMaintenance>>, ApiError> {
    let found = with(&st, sid, sel, &vc, None, async |c, s| {
        let hosts: Vec<String> = c.hosts(&s).await?.into_iter().map(|h| h.host).collect();
        c.hosts_maintenance(&s, &hosts).await
    })
    .await?;
    let mut rows: Vec<HostMaintenance> = found
        .into_iter()
        .map(|(host, maintenance)| HostMaintenance { host, maintenance })
        .collect();
    rows.sort_by(|a, b| a.host.cmp(&b.host));
    Ok(Json(rows))
}

#[derive(Serialize)]
pub struct HostMaintenance {
    pub host: String,
    pub maintenance: bool,
}

#[derive(Deserialize)]
pub struct Maintenance {
    pub enter: bool,
    /// Also move powered-off VMs away (vSAN and DRS clusters).
    #[serde(default)]
    pub evacuate_powered_off: bool,
}

async fn set_maintenance(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, host)): Path<(String, String)>,
    Json(b): Json<Maintenance>,
) -> Result<(StatusCode, Json<Started>), ApiError> {
    let what = if b.enter {
        format!(
            "EnterMaintenanceMode_Task {host} evacuate_powered_off={}",
            b.evacuate_powered_off
        )
    } else {
        format!("ExitMaintenanceMode_Task {host}")
    };
    let task = with(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::POST, what)),
        async |c, s| {
            c.set_maintenance(&s, &host, b.enter, b.evacuate_powered_off)
                .await
        },
    )
    .await?;
    Ok((StatusCode::ACCEPTED, Json(Started { task })))
}

async fn snapshot_summary(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path(vc): Path<String>,
) -> Result<Json<Vec<VmSnapshotSummary>>, ApiError> {
    with(&st, sid, sel, &vc, None, async |c, s| {
        let vms: Vec<String> = c.vms(&s).await?.into_iter().map(|v| v.vm).collect();
        c.snapshot_summary(&s, &vms).await
    })
    .await
    .map(Json)
}

#[derive(Deserialize)]
struct RestFolder {
    folder: String,
    name: String,
}

async fn folders(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path(vc): Path<String>,
) -> Result<Json<Vec<FolderInfo>>, ApiError> {
    with(&st, sid, sel, &vc, None, async |c, s| {
        let list: Vec<RestFolder> = c
            .get(&s, "/api/vcenter/folder?type=VIRTUAL_MACHINE")
            .await?;
        let ids: Vec<(String, String)> = list.into_iter().map(|f| (f.folder, f.name)).collect();
        c.folders(&s, &ids).await
    })
    .await
    .map(Json)
}

#[derive(Deserialize)]
pub struct NewFolder {
    pub parent: String,
    pub name: String,
}

#[derive(Serialize)]
pub struct Created {
    pub folder: String,
}

/// A folder name vCenter accepts: 1–80 characters, no control characters, no `/ \ %`
/// (vCenter escapes those in inventory paths, which reads badly).
fn folder_name_ok(s: &str) -> bool {
    name_ok(s) && !s.contains(['/', '\\', '%'])
}

async fn create_folder(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path(vc): Path<String>,
    Json(b): Json<NewFolder>,
) -> Result<(StatusCode, Json<Created>), ApiError> {
    if !folder_name_ok(&b.name) {
        return Err(bad(
            "the name must be 1 to 80 characters, without / \\ or %",
        ));
    }
    let what = format!("CreateFolder in {}", b.parent);
    let folder = with_status(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::POST, what)),
        StatusCode::CREATED,
        async |c, s| c.create_folder(&s, &b.parent, b.name.trim()).await,
    )
    .await?;
    Ok((StatusCode::CREATED, Json(Created { folder })))
}

async fn rename_folder(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, folder)): Path<(String, String)>,
    Json(b): Json<Rename>,
) -> Result<(StatusCode, Json<Started>), ApiError> {
    if !folder_name_ok(&b.name) {
        return Err(bad(
            "the name must be 1 to 80 characters, without / \\ or %",
        ));
    }
    let what = format!("Rename_Task {folder}");
    let task = with(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::POST, what)),
        async |c, s| c.rename_folder(&s, &folder, b.name.trim()).await,
    )
    .await?;
    Ok((StatusCode::ACCEPTED, Json(Started { task })))
}

async fn delete_folder(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, folder)): Path<(String, String)>,
) -> Result<(StatusCode, Json<Started>), ApiError> {
    let what = format!("Destroy_Task {folder}");
    let task = with(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::DELETE, what)),
        async |c, s| c.delete_folder(&s, &folder).await,
    )
    .await?;
    Ok((StatusCode::ACCEPTED, Json(Started { task })))
}

#[derive(Deserialize)]
pub struct Move {
    pub vms: Vec<String>,
}

/// VMs moved in one request.
const MAX_MOVE: usize = 100;

async fn move_into_folder(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, folder)): Path<(String, String)>,
    Json(b): Json<Move>,
) -> Result<(StatusCode, Json<Started>), ApiError> {
    if b.vms.is_empty() || b.vms.len() > MAX_MOVE {
        return Err(bad("move 1 to 100 VMs at a time"));
    }
    let what = format!("MoveIntoFolder_Task {folder} vms={}", b.vms.join(","));
    let task = with(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::POST, what)),
        async |c, s| c.move_into_folder(&s, &folder, &b.vms).await,
    )
    .await?;
    Ok((StatusCode::ACCEPTED, Json(Started { task })))
}

async fn recent_tasks(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path(vc): Path<String>,
) -> Result<Json<Vec<RecentTask>>, ApiError> {
    with(&st, sid, sel, &vc, None, async |c, s| {
        c.recent_tasks(&s).await
    })
    .await
    .map(Json)
}

async fn events(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, ty, entity)): Path<(String, String, String)>,
) -> Result<Json<Vec<EventInfo>>, ApiError> {
    with(&st, sid, sel, &vc, None, async |c, s| {
        c.events(&s, &ty, &entity).await
    })
    .await
    .map(Json)
}

async fn performance(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, ty, entity)): Path<(String, String, String)>,
) -> Result<Json<Perf>, ApiError> {
    with(&st, sid, sel, &vc, None, async |c, s| {
        c.performance(&s, &ty, &entity).await
    })
    .await
    .map(Json)
}

async fn cluster_settings(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, cluster)): Path<(String, String)>,
) -> Result<Json<ClusterSettings>, ApiError> {
    with(&st, sid, sel, &vc, None, async |c, s| {
        c.cluster_settings(&s, &cluster).await
    })
    .await
    .map(Json)
}

async fn set_cluster_settings(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, cluster)): Path<(String, String)>,
    Json(b): Json<ClusterSettings>,
) -> Result<(StatusCode, Json<Started>), ApiError> {
    if !rassvet_vsphere_client::vim::DRS_BEHAVIORS.contains(&b.drs_behavior.as_str()) {
        return Err(bad("invalid DRS automation level"));
    }
    let what = format!(
        "ReconfigureComputeResource_Task {cluster} ha={} drs={} behavior={}",
        b.ha_enabled, b.drs_enabled, b.drs_behavior
    );
    let task = with(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::POST, what)),
        async |c, s| c.set_cluster_settings(&s, &cluster, &b).await,
    )
    .await?;
    Ok((StatusCode::ACCEPTED, Json(Started { task })))
}

#[derive(Deserialize)]
pub struct HostPower {
    pub action: String,
}

async fn host_power(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, host)): Path<(String, String)>,
    Json(b): Json<HostPower>,
) -> Result<(StatusCode, Json<Started>), ApiError> {
    let reboot = match b.action.as_str() {
        "reboot" => true,
        "shutdown" => false,
        _ => return Err(bad("action must be reboot or shutdown")),
    };
    let what = format!(
        "{} {host}",
        if reboot {
            "RebootHost_Task"
        } else {
            "ShutdownHost_Task"
        }
    );
    let task = with(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::POST, what)),
        async |c, s| c.host_power(&s, &host, reboot).await,
    )
    .await?;
    Ok((StatusCode::ACCEPTED, Json(Started { task })))
}

#[derive(Deserialize)]
pub struct BrowseQuery {
    #[serde(default)]
    pub path: String,
}

async fn browse(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, datastore)): Path<(String, String)>,
    Query(q): Query<BrowseQuery>,
) -> Result<Json<DatastoreListing>, ApiError> {
    if !rassvet_vsphere_client::vim::datastore_path_ok(&q.path) {
        return Err(bad("invalid path"));
    }
    with(&st, sid, sel, &vc, None, async |c, s| {
        c.browse_datastore(&s, &datastore, &q.path).await
    })
    .await
    .map(Json)
}

async fn delete_datastore_file(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, datastore)): Path<(String, String)>,
    Query(q): Query<BrowseQuery>,
) -> Result<(StatusCode, Json<Started>), ApiError> {
    let path = q.path.trim_matches('/');
    if path.is_empty() || !rassvet_vsphere_client::vim::datastore_path_ok(path) {
        return Err(bad(
            "give the path of a file or folder (not the datastore's root)",
        ));
    }
    if !rassvet_vsphere_client::vim::moref_ok(&datastore) {
        return Err(bad("invalid datastore"));
    }
    let what = format!("datastore {datastore} delete {path}");
    let task = with(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::DELETE, what)),
        async |c, s| c.delete_datastore_file(&s, &datastore, path).await,
    )
    .await?;
    Ok((StatusCode::ACCEPTED, Json(Started { task })))
}

#[derive(Deserialize)]
pub struct NewDatastoreFolder {
    pub path: String,
}

async fn make_datastore_folder(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, datastore)): Path<(String, String)>,
    Json(b): Json<NewDatastoreFolder>,
) -> Result<StatusCode, ApiError> {
    let path = b.path.trim_matches('/');
    if path.is_empty() || !rassvet_vsphere_client::vim::datastore_path_ok(path) {
        return Err(bad("invalid folder path"));
    }
    if !rassvet_vsphere_client::vim::moref_ok(&datastore) {
        return Err(bad("invalid datastore"));
    }
    let what = format!("datastore {datastore} new folder {path}");
    with_status(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::POST, what)),
        StatusCode::CREATED,
        async |c, s| c.make_datastore_folder(&s, &datastore, path).await,
    )
    .await?;
    Ok(StatusCode::CREATED)
}

#[derive(Deserialize)]
pub struct UploadQuery {
    pub library: String,
    pub name: String,
    pub file: String,
    #[serde(default)]
    pub description: String,
}

/// Streams the request body into a new library item: the browser never talks to vCenter.
async fn upload(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path(vc): Path<String>,
    Query(q): Query<UploadQuery>,
    headers: HeaderMap,
    body: Body,
) -> Result<(StatusCode, Json<library::ImportStarted>), ApiError> {
    if !name_ok(&q.name) || q.description.len() > 1024 {
        return Err(bad(
            "the name must be 1 to 80 characters and the description at most 1024",
        ));
    }
    library::check_file_name(&q.file).map_err(map)?;
    let size = headers
        .get(header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<u64>().ok())
        .ok_or_else(|| ApiError::new(StatusCode::LENGTH_REQUIRED, "Content-Length is required"))?;
    if size == 0 || size > library::MAX_UPLOAD {
        return Err(ApiError::new(
            StatusCode::PAYLOAD_TOO_LARGE,
            "the file is empty or larger than 64 GiB",
        ));
    }
    if !library::id_ok(&q.library) {
        return Err(bad("invalid library id"));
    }
    let what = format!(
        "library upload into {} name={} file={} size={size}",
        q.library,
        q.name.trim(),
        q.file
    );
    let stream = reqwest::Body::wrap_stream(body.into_data_stream());
    let started = with(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::PUT, what)),
        async |c, s| {
            c.upload(
                &s,
                &q.library,
                q.name.trim(),
                &q.description,
                &q.file,
                size,
                stream,
            )
            .await
        },
    )
    .await?;
    Ok((StatusCode::ACCEPTED, Json(started)))
}

#[derive(Deserialize)]
pub struct NewImport {
    pub library: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    pub url: String,
}

/// The URL as the audit log shows it: scheme, host and path, never the query or fragment
/// (pre-signed links carry their credentials there).
fn shown_url(raw: &str) -> String {
    reqwest::Url::parse(raw)
        .map(|u| {
            format!(
                "{}://{}{}",
                u.scheme(),
                u.host_str().unwrap_or_default(),
                u.path()
            )
        })
        .unwrap_or_else(|_| "(invalid URL)".into())
}

async fn start_import(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path(vc): Path<String>,
    Json(b): Json<NewImport>,
) -> Result<(StatusCode, Json<library::ImportStarted>), ApiError> {
    if !name_ok(&b.name) || b.description.len() > 1024 {
        return Err(bad(
            "the name must be 1 to 80 characters and the description at most 1024",
        ));
    }
    library::check_url(&b.url).map_err(map)?;
    if !library::id_ok(&b.library) {
        return Err(bad("invalid library id"));
    }
    let what = format!(
        "library import into {} name={} from {}",
        b.library,
        b.name.trim(),
        shown_url(&b.url)
    );
    let started = with(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::POST, what)),
        async |c, s| {
            c.import_from_url(&s, &b.library, b.name.trim(), &b.description, &b.url)
                .await
        },
    )
    .await?;
    Ok((StatusCode::ACCEPTED, Json(started)))
}

async fn import_status(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, session)): Path<(String, String)>,
) -> Result<Json<library::ImportStatus>, ApiError> {
    with(&st, sid, sel, &vc, None, async |c, s| {
        c.import_status(&s, &session).await
    })
    .await
    .map(Json)
}

async fn cancel_import(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, session)): Path<(String, String)>,
) -> Result<StatusCode, ApiError> {
    let what = format!("library import cancel {session}");
    with_status(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::DELETE, what)),
        StatusCode::NO_CONTENT,
        async |c, s| c.cancel_import(&s, &session).await,
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    #[test]
    fn names() {
        assert!(super::name_ok("before upgrade"));
        assert!(!super::name_ok("   "));
        assert!(!super::name_ok("a\nb"));
        assert!(!super::name_ok(&"x".repeat(81)));
        assert!(super::folder_name_ok("Production"));
        assert!(!super::folder_name_ok("a/b"));
        assert!(!super::folder_name_ok("50%"));
        assert_eq!(
            super::shown_url("https://s3.example.com/b/x.ova?X-Amz-Signature=secret#f"),
            "https://s3.example.com/b/x.ova"
        );
    }
}

// ------------------------------------------------------------ DRS rules, VM resources, notes

async fn drs_rules(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, cluster)): Path<(String, String)>,
) -> Result<Json<Vec<DrsRule>>, ApiError> {
    with(&st, sid, sel, &vc, None, async |c, s| {
        c.drs_rules(&s, &cluster).await
    })
    .await
    .map(Json)
}

fn rule_what(op: &str, cluster: &str, b: &DrsRuleSpec) -> String {
    let members = if b.kind == "vm-host" {
        format!(
            "{} {} {}",
            b.vm_group.trim(),
            b.relation,
            b.host_group.trim()
        )
    } else {
        format!("vms={}", b.vms.join(","))
    };
    format!(
        "DRS rule {op} on {cluster} {} name={} enabled={} {members}",
        b.kind,
        b.name.trim(),
        b.enabled,
    )
}

async fn add_drs_rule(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, cluster)): Path<(String, String)>,
    Json(b): Json<DrsRuleSpec>,
) -> Result<(StatusCode, Json<Started>), ApiError> {
    b.check().map_err(map)?;
    let what = rule_what("add", &cluster, &b);
    let task = with(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::POST, what)),
        async |c, s| c.add_drs_rule(&s, &cluster, &b).await,
    )
    .await?;
    Ok((StatusCode::ACCEPTED, Json(Started { task })))
}

async fn edit_drs_rule(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, cluster, key)): Path<(String, String, i64)>,
    Json(b): Json<DrsRuleSpec>,
) -> Result<(StatusCode, Json<Started>), ApiError> {
    b.check().map_err(map)?;
    let what = rule_what(&format!("edit {key}"), &cluster, &b);
    let task = with(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::POST, what)),
        async |c, s| c.edit_drs_rule(&s, &cluster, key, &b).await,
    )
    .await?;
    Ok((StatusCode::ACCEPTED, Json(Started { task })))
}

async fn remove_drs_rule(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, cluster, key)): Path<(String, String, i64)>,
) -> Result<(StatusCode, Json<Started>), ApiError> {
    let what = format!("DRS rule remove {key} on {cluster}");
    let task = with(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::DELETE, what)),
        async |c, s| c.remove_drs_rule(&s, &cluster, key).await,
    )
    .await?;
    Ok((StatusCode::ACCEPTED, Json(Started { task })))
}

async fn vm_resources(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, vm)): Path<(String, String)>,
) -> Result<Json<VmResources>, ApiError> {
    with(&st, sid, sel, &vc, None, async |c, s| {
        c.vm_resources(&s, &vm).await
    })
    .await
    .map(Json)
}

async fn set_vm_resources(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, vm)): Path<(String, String)>,
    Json(b): Json<VmResources>,
) -> Result<(StatusCode, Json<Started>), ApiError> {
    b.cpu.check("CPU").map_err(map)?;
    b.memory.check("memory").map_err(map)?;
    let a = |x: &rassvet_vsphere_client::vim::Allocation| {
        format!(
            "{}/{}/{}:{}",
            x.reservation, x.limit, x.shares_level, x.shares
        )
    };
    let what = format!(
        "ReconfigVM_Task {vm} resources cpu={} memory={}",
        a(&b.cpu),
        a(&b.memory)
    );
    let task = with(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::POST, what)),
        async |c, s| c.set_vm_resources(&s, &vm, &b).await,
    )
    .await?;
    Ok((StatusCode::ACCEPTED, Json(Started { task })))
}

#[derive(Serialize, Deserialize)]
pub struct Notes {
    pub notes: String,
}

async fn vm_notes(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, vm)): Path<(String, String)>,
) -> Result<Json<Notes>, ApiError> {
    with(&st, sid, sel, &vc, None, async |c, s| {
        c.vm_notes(&s, &vm).await
    })
    .await
    .map(|notes| Json(Notes { notes }))
}

async fn set_vm_notes(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, vm)): Path<(String, String)>,
    Json(b): Json<Notes>,
) -> Result<(StatusCode, Json<Started>), ApiError> {
    let what = format!(
        "ReconfigVM_Task {vm} notes ({} characters)",
        b.notes.chars().count()
    );
    let task = with(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::POST, what)),
        async |c, s| c.set_vm_notes(&s, &vm, &b.notes).await,
    )
    .await?;
    Ok((StatusCode::ACCEPTED, Json(Started { task })))
}

// ------------------------------------------------------------ distributed port groups

async fn port_groups(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path(vc): Path<String>,
) -> Result<Json<Switches>, ApiError> {
    with(&st, sid, sel, &vc, None, async |c, s| {
        c.distributed_port_groups(&s).await
    })
    .await
    .map(Json)
}

fn vlan_shown(v: &Vlan) -> String {
    match v {
        Vlan::None => "none".into(),
        Vlan::Vlan { id } => format!("vlan {id}"),
        Vlan::Trunk { ranges } => format!(
            "trunk {}",
            ranges
                .iter()
                .map(|r| format!("{}-{}", r.start, r.end))
                .collect::<Vec<_>>()
                .join(",")
        ),
        Vlan::Private { id } => format!("pvlan {id}"),
    }
}

async fn create_port_group(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, switch)): Path<(String, String)>,
    Json(b): Json<PortGroupSpec>,
) -> Result<(StatusCode, Json<Started>), ApiError> {
    b.check().map_err(map)?;
    let what = format!(
        "CreateDVPortgroup_Task on {switch} name={} {} ports={}",
        b.name.trim(),
        vlan_shown(&b.vlan),
        b.ports
    );
    let task = with(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::POST, what)),
        async |c, s| c.create_port_group(&s, &switch, &b).await,
    )
    .await?;
    Ok((StatusCode::ACCEPTED, Json(Started { task })))
}

async fn reconfigure_port_group(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, pg)): Path<(String, String)>,
    Json(b): Json<PortGroupSpec>,
) -> Result<(StatusCode, Json<Started>), ApiError> {
    b.check().map_err(map)?;
    let what = format!(
        "ReconfigureDVPortgroup_Task {pg} name={} {} ports={}",
        b.name.trim(),
        vlan_shown(&b.vlan),
        b.ports
    );
    let task = with(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::POST, what)),
        async |c, s| c.reconfigure_port_group(&s, &pg, &b).await,
    )
    .await?;
    Ok((StatusCode::ACCEPTED, Json(Started { task })))
}

async fn delete_port_group(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, pg)): Path<(String, String)>,
) -> Result<(StatusCode, Json<Started>), ApiError> {
    let what = format!("Destroy_Task port group {pg}");
    let task = with(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::DELETE, what)),
        async |c, s| c.delete_port_group(&s, &pg).await,
    )
    .await?;
    Ok((StatusCode::ACCEPTED, Json(Started { task })))
}

// ------------------------------------------------------------ DRS groups, host details

async fn drs_groups(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, cluster)): Path<(String, String)>,
) -> Result<Json<Vec<DrsGroup>>, ApiError> {
    with(&st, sid, sel, &vc, None, async |c, s| {
        c.drs_groups(&s, &cluster).await
    })
    .await
    .map(Json)
}

fn group_what(op: &str, cluster: &str, b: &DrsGroupSpec) -> String {
    format!(
        "DRS {} group {op} on {cluster} name={} members={}",
        b.kind,
        b.name.trim(),
        b.members.join(",")
    )
}

async fn add_drs_group(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, cluster)): Path<(String, String)>,
    Json(b): Json<DrsGroupSpec>,
) -> Result<(StatusCode, Json<Started>), ApiError> {
    b.check().map_err(map)?;
    let what = group_what("add", &cluster, &b);
    let task = with(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::POST, what)),
        async |c, s| c.add_drs_group(&s, &cluster, &b).await,
    )
    .await?;
    Ok((StatusCode::ACCEPTED, Json(Started { task })))
}

async fn edit_drs_group(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, cluster, name)): Path<(String, String, String)>,
    Json(b): Json<DrsGroupSpec>,
) -> Result<(StatusCode, Json<Started>), ApiError> {
    b.check().map_err(map)?;
    // Groups are keyed by name: renaming is not an edit vCenter supports.
    if b.name.trim() != name.trim() {
        return Err(bad("a group can't be renamed: create a new one"));
    }
    let what = group_what("edit", &cluster, &b);
    let task = with(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::POST, what)),
        async |c, s| c.edit_drs_group(&s, &cluster, &b).await,
    )
    .await?;
    Ok((StatusCode::ACCEPTED, Json(Started { task })))
}

async fn remove_drs_group(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, cluster, name)): Path<(String, String, String)>,
) -> Result<(StatusCode, Json<Started>), ApiError> {
    if !rassvet_vsphere_client::vim::group_name_ok(&name) {
        return Err(bad("invalid group name"));
    }
    let what = format!("DRS group remove on {cluster} name={}", name.trim());
    let task = with(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::DELETE, what)),
        async |c, s| c.remove_drs_group(&s, &cluster, &name).await,
    )
    .await?;
    Ok((StatusCode::ACCEPTED, Json(Started { task })))
}

async fn host_details(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, host)): Path<(String, String)>,
) -> Result<Json<HostDetails>, ApiError> {
    with(&st, sid, sel, &vc, None, async |c, s| {
        c.host_details(&s, &host).await
    })
    .await
    .map(Json)
}

#[derive(Deserialize)]
pub struct ServiceChange {
    pub action: Option<String>,
    pub policy: Option<String>,
}

async fn host_service(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, host, key)): Path<(String, String, String)>,
    Json(b): Json<ServiceChange>,
) -> Result<StatusCode, ApiError> {
    use rassvet_vsphere_client::host::{SERVICE_ACTIONS, SERVICE_POLICIES, service_key_ok};
    if !service_key_ok(&key) {
        return Err(bad("invalid service"));
    }
    let what = match (&b.action, &b.policy) {
        (Some(a), None) if SERVICE_ACTIONS.contains(&a.as_str()) => {
            format!("host {host} service {key} {a}")
        }
        (None, Some(p)) if SERVICE_POLICIES.contains(&p.as_str()) => {
            format!("host {host} service {key} policy={p}")
        }
        _ => {
            return Err(bad(
                "give either action (start, stop, restart) or policy (on, off, automatic)",
            ));
        }
    };
    with_status(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::POST, what)),
        StatusCode::NO_CONTENT,
        async |c, s| match (&b.action, &b.policy) {
            (Some(a), _) => c.host_service_action(&s, &host, &key, a).await,
            (_, Some(p)) => c.host_service_policy(&s, &host, &key, p).await,
            _ => unreachable!(),
        },
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}
