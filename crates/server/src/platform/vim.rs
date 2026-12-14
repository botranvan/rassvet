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
//!
//! Changes answer `{task}`; the page follows it with the tasks route.

use axum::{
    Json, Router,
    extract::{Path, Query, State},
    http::{Method, StatusCode},
    routing::{get, post},
};
use rassvet_ext_api::ApiError;
use rassvet_vsphere_client::{
    Session, Vsphere,
    vim::{Snapshots, TaskInfo},
};
use serde::{Deserialize, Serialize};

use super::{api_error, audit, resolve, signed_out_on_401, vcenter};
use crate::{
    api::{SelectedCloud, SessionId},
    state::AppState,
};

pub fn router() -> Router<AppState> {
    Router::new()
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
}

#[derive(Serialize)]
pub struct Started {
    pub task: String,
}

type Sid = Option<axum::Extension<SessionId>>;
type Sel = Option<axum::Extension<SelectedCloud>>;

fn map(e: rassvet_vsphere_client::Error) -> ApiError {
    match e {
        rassvet_vsphere_client::Error::Unauthorized(m) => {
            ApiError::new(StatusCode::UNAUTHORIZED, m)
        }
        other => api_error(other.status(), other.to_string()),
    }
}

fn bad(m: &str) -> ApiError {
    ApiError::new(StatusCode::BAD_REQUEST, m)
}

/// A VM or snapshot name vCenter accepts: 1–80 characters, no control characters.
fn name_ok(s: &str) -> bool {
    let n = s.trim().chars().count();
    (1..=80).contains(&n) && !s.chars().any(char::is_control)
}

/// Runs `op` with vCenter `vc`'s client and session; audits it when `change` names it.
async fn with<T, F>(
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
    let (sid, cloud_id, cloud, login) = resolve(st, sid, sel).await?;
    let (client, session) = vcenter::target(&cloud, &login, vc)?;
    let result = op(client, session).await.map_err(map);
    if let Some((method, what)) = change {
        let shown = format!("vCenter {vc} vim25 {what}");
        let r = match &result {
            Ok(_) => Ok((StatusCode::ACCEPTED, ())),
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

#[cfg(test)]
mod tests {
    #[test]
    fn names() {
        assert!(super::name_ok("before upgrade"));
        assert!(!super::name_ok("   "));
        assert!(!super::name_ok("a\nb"));
        assert!(!super::name_ok(&"x".repeat(81)));
    }
}
