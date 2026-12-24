//! More vim25 routes under `/api/platform/vim/{vc}` (merged into [`super::vim::router`]):
//!
//! * `GET    /api/platform/vim/{vc}/datastores/{datastore}/download?path=` (the file, streamed)
//! * `PUT    /api/platform/vim/{vc}/datastores/{datastore}/upload?path=&overwrite=` (the
//!   file is the body; Content-Length required)
//! * `GET    /api/platform/vim/{vc}/roles`
//! * `GET    /api/platform/vim/{vc}/permissions/{type}/{id}` (set here and inherited)
//! * `POST   /api/platform/vim/{vc}/permissions/{type}/{id}` `{principal, group, role, propagate}`
//! * `DELETE /api/platform/vim/{vc}/permissions/{type}/{id}?principal=&group=`
//! * `GET    /api/platform/vim/{vc}/privileges`
//! * `POST   /api/platform/vim/{vc}/roles` `{name, privileges}` (answers `{id}`)
//! * `POST   /api/platform/vim/{vc}/roles/{id}` (same body: rename, set privileges)
//! * `DELETE /api/platform/vim/{vc}/roles/{id}` (custom roles no permission uses)
//! * `GET    /api/platform/vim/{vc}/vms/{vm}/scheduled-tasks`
//! * `POST   /api/platform/vim/{vc}/vms/{vm}/scheduled-tasks` `{name, action, schedule, …}`
//!   (answers `{task}`)
//! * `POST   /api/platform/vim/{vc}/vms/{vm}/scheduled-tasks/{task}` (same body: reconfigure)
//! * `POST   /api/platform/vim/{vc}/vms/{vm}/scheduled-tasks/{task}/run`
//! * `DELETE /api/platform/vim/{vc}/vms/{vm}/scheduled-tasks/{task}`
//! * `POST   /api/platform/vim/{vc}/customization-specs/{name}/duplicate` `{new_name}` (201)
//! * `POST   /api/platform/vim/{vc}/customization-specs/{name}/rename` `{new_name}` (204)
//! * `POST   /api/platform/vim/{vc}/vms/register` `{datastore, path, name, folder, pool, host}`
//! * `POST   /api/platform/vim/{vc}/vms/{vm}/unregister` (powered-off VMs; files kept)

use axum::{
    Json, Router,
    body::Body,
    extract::{DefaultBodyLimit, Path, Query, State},
    http::{HeaderMap, Method, StatusCode, header},
    response::{IntoResponse, Response},
    routing::get,
};
use rassvet_ext_api::ApiError;
use rassvet_vsphere_client::{
    customization,
    datastore_files::{self, file_path_ok},
    permissions::{
        Permission, PermissionSpec, Privileges, Role, RoleSpec, principal_ok, role_name_ok,
    },
    scheduled_tasks::{ScheduledTask, ScheduledTaskSpec},
    vim::moref_ok,
    vm_register::RegisterSpec,
};
use serde::{Deserialize, Serialize};

use super::vim::{Sel, Sid, bad, with, with_status};
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .merge(super::vim_templates::router())
        .merge(super::vim_console::router())
        .route("/{vc}/datastores/{datastore}/download", get(download))
        .route(
            "/{vc}/datastores/{datastore}/upload",
            axum::routing::put(upload).layer(DefaultBodyLimit::disable()),
        )
        .route("/{vc}/roles", get(roles).post(create_role))
        .route(
            "/{vc}/roles/{id}",
            axum::routing::post(update_role).delete(delete_role),
        )
        .route("/{vc}/privileges", get(privileges))
        .route("/{vc}/vms/register", axum::routing::post(register_vm))
        .route(
            "/{vc}/customization-specs/{name}/{op}",
            axum::routing::post(copy_or_rename_spec),
        )
        .route(
            "/{vc}/vms/{vm}/unregister",
            axum::routing::post(unregister_vm),
        )
        .route(
            "/{vc}/vms/{vm}/scheduled-tasks",
            get(scheduled_tasks).post(create_scheduled_task),
        )
        .route(
            "/{vc}/vms/{vm}/scheduled-tasks/{task}",
            axum::routing::post(reconfigure_scheduled_task).delete(remove_scheduled_task),
        )
        .route(
            "/{vc}/vms/{vm}/scheduled-tasks/{task}/run",
            axum::routing::post(run_scheduled_task),
        )
        .route(
            "/{vc}/permissions/{ty}/{id}",
            get(permissions)
                .post(set_permission)
                .delete(remove_permission),
        )
}

#[derive(Deserialize)]
pub struct FileQuery {
    pub path: String,
    #[serde(default)]
    pub overwrite: bool,
}

fn check_file(datastore: &str, path: &str) -> Result<(), ApiError> {
    if !moref_ok(datastore) {
        return Err(bad("invalid datastore"));
    }
    if !file_path_ok(path) {
        return Err(bad("invalid file path"));
    }
    Ok(())
}

/// A download name the browser can't misread: the path's last segment, other characters
/// than letters, digits, `.`, `_` and `-` replaced.
fn attachment_name(path: &str) -> String {
    let name: String = path
        .rsplit('/')
        .next()
        .unwrap_or("file")
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || "._-".contains(c) {
                c
            } else {
                '_'
            }
        })
        .take(200)
        .collect();
    if name.trim_matches('.').is_empty() {
        "file".into()
    } else {
        name
    }
}

async fn download(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, datastore)): Path<(String, String)>,
    Query(q): Query<FileQuery>,
) -> Result<Response, ApiError> {
    check_file(&datastore, &q.path)?;
    let resp = with(&st, sid, sel, &vc, None, async |c, s| {
        c.download_datastore_file(&s, &datastore, &q.path).await
    })
    .await?;
    tracing::info!(vc = %vc, datastore = %datastore, path = %q.path, "datastore file download");
    let mut out = Response::builder()
        .header(header::CONTENT_TYPE, "application/octet-stream")
        .header(
            header::CONTENT_DISPOSITION,
            format!("attachment; filename=\"{}\"", attachment_name(&q.path)),
        )
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .header(header::CONTENT_SECURITY_POLICY, "sandbox");
    if let Some(len) = resp.headers().get(header::CONTENT_LENGTH) {
        out = out.header(header::CONTENT_LENGTH, len.clone());
    }
    Ok(out
        .body(Body::from_stream(resp.bytes_stream()))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response()))
}

async fn upload(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, datastore)): Path<(String, String)>,
    Query(q): Query<FileQuery>,
    headers: HeaderMap,
    body: Body,
) -> Result<StatusCode, ApiError> {
    check_file(&datastore, &q.path)?;
    let size = headers
        .get(header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<u64>().ok())
        .ok_or_else(|| ApiError::new(StatusCode::LENGTH_REQUIRED, "Content-Length is required"))?;
    if size > datastore_files::MAX_FILE {
        return Err(ApiError::new(
            StatusCode::PAYLOAD_TOO_LARGE,
            "the file is larger than 64 GiB",
        ));
    }
    let what = format!(
        "datastore {datastore} upload {} size={size}{}",
        q.path,
        if q.overwrite { " overwrite" } else { "" }
    );
    let stream = reqwest::Body::wrap_stream(body.into_data_stream());
    with_status(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::PUT, what)),
        StatusCode::CREATED,
        async |c, s| {
            c.upload_datastore_file(&s, &datastore, &q.path, size, q.overwrite, stream)
                .await
        },
    )
    .await?;
    Ok(StatusCode::CREATED)
}

async fn roles(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path(vc): Path<String>,
) -> Result<Json<Vec<Role>>, ApiError> {
    with(&st, sid, sel, &vc, None, async |c, s| c.roles(&s).await)
        .await
        .map(Json)
}

fn check_entity(ty: &str, id: &str) -> Result<(), ApiError> {
    if !rassvet_vsphere_client::permissions::ENTITY_TYPES.contains(&ty) || !moref_ok(id) {
        return Err(bad("invalid object"));
    }
    Ok(())
}

async fn permissions(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, ty, id)): Path<(String, String, String)>,
) -> Result<Json<Vec<Permission>>, ApiError> {
    check_entity(&ty, &id)?;
    with(&st, sid, sel, &vc, None, async |c, s| {
        c.permissions(&s, &ty, &id).await
    })
    .await
    .map(Json)
}

async fn set_permission(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, ty, id)): Path<(String, String, String)>,
    Json(b): Json<PermissionSpec>,
) -> Result<StatusCode, ApiError> {
    check_entity(&ty, &id)?;
    if !principal_ok(&b.principal) {
        return Err(bad("give the user or group as DOMAIN\\name or name@domain"));
    }
    let what = format!(
        "permission on {ty} {id}: {} {} role={} propagate={}",
        if b.group { "group" } else { "user" },
        b.principal.trim(),
        b.role,
        b.propagate
    );
    with_status(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::POST, what)),
        StatusCode::NO_CONTENT,
        async |c, s| c.set_permission(&s, &ty, &id, &b).await,
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
pub struct Who {
    pub principal: String,
    #[serde(default)]
    pub group: bool,
}

async fn remove_permission(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, ty, id)): Path<(String, String, String)>,
    Query(w): Query<Who>,
) -> Result<StatusCode, ApiError> {
    check_entity(&ty, &id)?;
    if !principal_ok(&w.principal) {
        return Err(bad("invalid user or group"));
    }
    let what = format!(
        "remove permission on {ty} {id}: {} {}",
        if w.group { "group" } else { "user" },
        w.principal.trim()
    );
    with_status(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::DELETE, what)),
        StatusCode::NO_CONTENT,
        async |c, s| {
            c.remove_permission(&s, &ty, &id, &w.principal, w.group)
                .await
        },
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn privileges(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path(vc): Path<String>,
) -> Result<Json<Privileges>, ApiError> {
    with(&st, sid, sel, &vc, None, async |c, s| {
        c.privileges(&s).await
    })
    .await
    .map(Json)
}

#[derive(Serialize)]
pub struct CreatedRole {
    pub id: i32,
}

fn check_role(b: &RoleSpec) -> Result<(), ApiError> {
    if !role_name_ok(&b.name) {
        return Err(bad(
            "the role name must be 1 to 80 characters, without < > &",
        ));
    }
    if b.privileges.len() > rassvet_vsphere_client::permissions::MAX_PRIVILEGES
        || b.privileges.iter().any(|p| !moref_ok(p) || p.len() > 128)
    {
        return Err(bad("invalid privilege list"));
    }
    Ok(())
}

async fn create_role(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path(vc): Path<String>,
    Json(b): Json<RoleSpec>,
) -> Result<(StatusCode, Json<CreatedRole>), ApiError> {
    check_role(&b)?;
    let what = format!(
        "new role {} with {} privileges",
        b.name.trim(),
        b.privileges.len()
    );
    let id = with_status(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::POST, what)),
        StatusCode::CREATED,
        async |c, s| c.create_role(&s, &b).await,
    )
    .await?;
    Ok((StatusCode::CREATED, Json(CreatedRole { id })))
}

async fn update_role(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, id)): Path<(String, i32)>,
    Json(b): Json<RoleSpec>,
) -> Result<StatusCode, ApiError> {
    check_role(&b)?;
    let what = format!(
        "role {id} name={} privileges={}",
        b.name.trim(),
        b.privileges.len()
    );
    with_status(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::POST, what)),
        StatusCode::NO_CONTENT,
        async |c, s| c.update_role(&s, id, &b).await,
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn delete_role(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, id)): Path<(String, i32)>,
) -> Result<StatusCode, ApiError> {
    with_status(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::DELETE, format!("delete role {id}"))),
        StatusCode::NO_CONTENT,
        async |c, s| c.delete_role(&s, id).await,
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

fn check_vm_task(vm: &str, task: Option<&str>) -> Result<(), ApiError> {
    if !moref_ok(vm) || task.is_some_and(|t| !moref_ok(t)) {
        return Err(bad("invalid id"));
    }
    Ok(())
}

async fn scheduled_tasks(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, vm)): Path<(String, String)>,
) -> Result<Json<Vec<ScheduledTask>>, ApiError> {
    check_vm_task(&vm, None)?;
    with(&st, sid, sel, &vc, None, async |c, s| {
        c.vm_scheduled_tasks(&s, &vm).await
    })
    .await
    .map(Json)
}

fn task_what(b: &ScheduledTaskSpec) -> String {
    format!(
        "{} action={} enabled={} schedule={}",
        b.name.trim(),
        b.action,
        b.enabled,
        serde_json::to_string(&b.schedule).unwrap_or_default()
    )
}

#[derive(Serialize)]
pub struct CreatedTask {
    pub task: String,
}

async fn create_scheduled_task(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, vm)): Path<(String, String)>,
    Json(b): Json<ScheduledTaskSpec>,
) -> Result<(StatusCode, Json<CreatedTask>), ApiError> {
    check_vm_task(&vm, None)?;
    b.check(chrono::Utc::now()).map_err(super::vim::map)?;
    let what = format!("VM {vm} new scheduled task {}", task_what(&b));
    let task = with_status(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::POST, what)),
        StatusCode::CREATED,
        async |c, s| c.create_scheduled_task(&s, &vm, &b).await,
    )
    .await?;
    Ok((StatusCode::CREATED, Json(CreatedTask { task })))
}

async fn reconfigure_scheduled_task(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, vm, task)): Path<(String, String, String)>,
    Json(b): Json<ScheduledTaskSpec>,
) -> Result<StatusCode, ApiError> {
    check_vm_task(&vm, Some(&task))?;
    b.check(chrono::Utc::now()).map_err(super::vim::map)?;
    let what = format!("VM {vm} scheduled task {task}: {}", task_what(&b));
    with_status(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::POST, what)),
        StatusCode::NO_CONTENT,
        async |c, s| c.reconfigure_scheduled_task(&s, &vm, &task, &b).await,
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

#[allow(clippy::too_many_arguments)]
async fn task_op(
    st: AppState,
    sid: Sid,
    sel: Sel,
    vc: String,
    vm: String,
    task: String,
    op: &str,
    method: Method,
) -> Result<StatusCode, ApiError> {
    check_vm_task(&vm, Some(&task))?;
    with_status(
        &st,
        sid,
        sel,
        &vc,
        Some((method, format!("VM {vm} scheduled task {task} {op}"))),
        StatusCode::NO_CONTENT,
        async |c, s| c.scheduled_task_op(&s, &vm, &task, op).await,
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn run_scheduled_task(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, vm, task)): Path<(String, String, String)>,
) -> Result<StatusCode, ApiError> {
    task_op(st, sid, sel, vc, vm, task, "run", Method::POST).await
}

async fn remove_scheduled_task(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, vm, task)): Path<(String, String, String)>,
) -> Result<StatusCode, ApiError> {
    task_op(st, sid, sel, vc, vm, task, "remove", Method::DELETE).await
}

// ------------------------------------------------------------------ customization specs

#[derive(Deserialize)]
pub struct NewSpecName {
    pub new_name: String,
}

async fn copy_or_rename_spec(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, name, op)): Path<(String, String, String)>,
    Json(b): Json<NewSpecName>,
) -> Result<StatusCode, ApiError> {
    let copy = match op.as_str() {
        "duplicate" => true,
        "rename" => false,
        _ => return Err(ApiError::new(StatusCode::NOT_FOUND, "unknown operation")),
    };
    let new_name = b.new_name.trim().to_owned();
    if !customization::spec_name_ok(&name) || !customization::spec_name_ok(&new_name) {
        return Err(bad(
            "a spec name is 1 to 80 letters, digits, spaces or -_.()+,@",
        ));
    }
    let ok = if copy {
        StatusCode::CREATED
    } else {
        StatusCode::NO_CONTENT
    };
    let what = format!(
        "{} customization spec {name:?} as {new_name:?}",
        if copy { "duplicate" } else { "rename" }
    );
    with_status(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::POST, what)),
        ok,
        async |c, s| c.copy_or_rename_spec(&s, &name, &new_name, copy).await,
    )
    .await?;
    Ok(ok)
}

// ------------------------------------------------------------------ register / unregister

async fn register_vm(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path(vc): Path<String>,
    Json(b): Json<RegisterSpec>,
) -> Result<(StatusCode, Json<super::vim::Started>), ApiError> {
    b.check().map_err(|e| match e {
        rassvet_vsphere_client::Error::Api { message, .. } => bad(&message),
        other => bad(&other.to_string()),
    })?;
    let what = format!(
        "RegisterVM_Task {} {} into {} pool {}",
        b.datastore, b.path, b.folder, b.pool
    );
    let task = with(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::POST, what)),
        async |c, s| c.register_vm(&s, &b).await,
    )
    .await?;
    Ok((StatusCode::ACCEPTED, Json(super::vim::Started { task })))
}

async fn unregister_vm(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, vm)): Path<(String, String)>,
) -> Result<StatusCode, ApiError> {
    if !moref_ok(&vm) {
        return Err(bad("invalid VM id"));
    }
    with_status(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::POST, format!("UnregisterVM {vm}"))),
        StatusCode::NO_CONTENT,
        async |c, s| c.unregister_vm(&s, &vm).await,
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn attachment_names_are_plain() {
        assert_eq!(attachment_name("vm1/vmware.log"), "vmware.log");
        assert_eq!(attachment_name("a/\"x\"; y.iso"), "_x___y.iso");
        assert_eq!(attachment_name(".."), "file");
    }
}
