//! More vim25 routes under `/api/platform/vim/{vc}` (merged into [`super::vim::router`]):
//!
//! * `GET    /api/platform/vim/{vc}/datastores/{datastore}/download?path=` (the file, streamed)
//! * `PUT    /api/platform/vim/{vc}/datastores/{datastore}/upload?path=&overwrite=` (the
//!   file is the body; Content-Length required)
//! * `GET    /api/platform/vim/{vc}/roles`
//! * `GET    /api/platform/vim/{vc}/permissions/{type}/{id}` (set here and inherited)
//! * `POST   /api/platform/vim/{vc}/permissions/{type}/{id}` `{principal, group, role, propagate}`
//! * `DELETE /api/platform/vim/{vc}/permissions/{type}/{id}?principal=&group=`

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
    datastore_files::{self, file_path_ok},
    permissions::{Permission, PermissionSpec, Role, principal_ok},
    vim::moref_ok,
};
use serde::Deserialize;

use super::vim::{Sel, Sid, bad, with, with_status};
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/{vc}/datastores/{datastore}/download", get(download))
        .route(
            "/{vc}/datastores/{datastore}/upload",
            axum::routing::put(upload).layer(DefaultBodyLimit::disable()),
        )
        .route("/{vc}/roles", get(roles))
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
