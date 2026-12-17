//! Key provider and VM encryption routes, merged into the `/api/platform/vim` router (changes
//! audited; passwords never logged):
//!
//! * `GET    /{vc}/key-providers` (every provider, the default, native backups)
//! * `POST   /{vc}/key-providers/{provider}/default` (make it vCenter's default)
//! * `POST   /{vc}/key-providers/{provider}/backup` `{password}` (a native provider's PKCS#12
//!   backup, downloaded)
//! * `GET    /{vc}/vms/{vm}/encryption` (VM files, disks, vTPM)
//! * `POST   /{vc}/vms/{vm}/encryption` `{provider?, policy?}` (encrypt), `DELETE` (decrypt)
//! * `POST   /{vc}/vms/{vm}/vtpm` (add), `DELETE` (remove)
//!
//! Creating and deleting native key providers go through the vCenter REST gateway.

use axum::{
    Json, Router,
    body::Bytes,
    extract::{Path, State},
    http::{HeaderValue, Method, StatusCode, header},
    response::IntoResponse,
    routing::{get, post},
};
use rassvet_ext_api::ApiError;
use rassvet_vsphere_client::{
    crypto::{KeyProvider, VmEncryption, provider_id_ok},
    pbm::profile_id_ok,
    vim::moref_ok,
};
use serde::Deserialize;

use super::vim::{Sel, Sid, Started, bad, with, with_status};
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/{vc}/key-providers", get(providers))
        .route("/{vc}/key-providers/{provider}/default", post(make_default))
        .route("/{vc}/key-providers/{provider}/backup", post(backup))
        .route(
            "/{vc}/vms/{vm}/encryption",
            get(encryption).post(encrypt).delete(decrypt),
        )
        .route("/{vc}/vms/{vm}/vtpm", post(add_vtpm).delete(remove_vtpm))
}

fn vm_ok(vm: &str) -> Result<(), ApiError> {
    if moref_ok(vm) {
        Ok(())
    } else {
        Err(bad("invalid VM id"))
    }
}

fn provider_ok(p: &str) -> Result<(), ApiError> {
    if provider_id_ok(p) {
        Ok(())
    } else {
        Err(bad("invalid key provider"))
    }
}

fn started(task: String) -> (StatusCode, Json<Started>) {
    (StatusCode::ACCEPTED, Json(Started { task }))
}

async fn providers(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path(vc): Path<String>,
) -> Result<Json<Vec<KeyProvider>>, ApiError> {
    with(&st, sid, sel, &vc, None, async |c, s| {
        c.key_providers(&s).await
    })
    .await
    .map(Json)
}

async fn make_default(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, provider)): Path<(String, String)>,
) -> Result<StatusCode, ApiError> {
    provider_ok(&provider)?;
    with(
        &st,
        sid,
        sel,
        &vc,
        Some((
            Method::POST,
            format!("MarkDefault key provider {provider:?}"),
        )),
        async |c, s| c.mark_default_provider(&s, &provider).await,
    )
    .await
    .map(|()| StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
pub struct Backup {
    password: String,
}

async fn backup(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, provider)): Path<(String, String)>,
    Json(b): Json<Backup>,
) -> Result<impl IntoResponse, ApiError> {
    provider_ok(&provider)?;
    if b.password.chars().count() < 8 || b.password.len() > 256 {
        return Err(bad("the backup password must have 8 to 256 characters"));
    }
    let file = with_status(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::POST, format!("export key provider {provider:?}"))),
        StatusCode::OK,
        async |c, s| c.export_key_provider(&s, &provider, &b.password).await,
    )
    .await?;
    // The provider id holds only letters, digits, spaces and `-_.`.
    let name = format!(
        "attachment; filename=\"{}.p12\"",
        provider.replace(' ', "_")
    );
    Ok((
        [
            (
                header::CONTENT_TYPE,
                HeaderValue::from_static("application/x-pkcs12"),
            ),
            (header::CACHE_CONTROL, HeaderValue::from_static("no-store")),
            (
                header::CONTENT_DISPOSITION,
                HeaderValue::from_str(&name).map_err(|_| bad("invalid key provider"))?,
            ),
        ],
        Bytes::from(file),
    ))
}

async fn encryption(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, vm)): Path<(String, String)>,
) -> Result<Json<VmEncryption>, ApiError> {
    vm_ok(&vm)?;
    with(&st, sid, sel, &vc, None, async |c, s| {
        c.vm_encryption(&s, &vm).await
    })
    .await
    .map(Json)
}

#[derive(Deserialize)]
pub struct Encrypt {
    /// Key provider of the new key (none: the default provider).
    provider: Option<String>,
    /// Encryption storage policy: the disks are encrypted too (none: only the VM files).
    policy: Option<String>,
}

async fn encrypt(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, vm)): Path<(String, String)>,
    Json(b): Json<Encrypt>,
) -> Result<(StatusCode, Json<Started>), ApiError> {
    vm_ok(&vm)?;
    if let Some(p) = &b.provider {
        provider_ok(p)?;
    }
    if let Some(p) = &b.policy
        && !profile_id_ok(p)
    {
        return Err(bad("invalid storage policy"));
    }
    let what = format!(
        "ReconfigVM_Task {vm} encrypt (provider {}, {})",
        b.provider.as_deref().unwrap_or("default"),
        b.policy
            .as_deref()
            .map_or("VM files only".to_owned(), |p| format!("policy {p}"))
    );
    with(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::POST, what)),
        async |c, s| {
            c.encrypt_vm(&s, &vm, b.provider.as_deref(), b.policy.as_deref())
                .await
        },
    )
    .await
    .map(started)
}

async fn decrypt(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, vm)): Path<(String, String)>,
) -> Result<(StatusCode, Json<Started>), ApiError> {
    vm_ok(&vm)?;
    with(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::DELETE, format!("ReconfigVM_Task {vm} decrypt"))),
        async |c, s| c.decrypt_vm(&s, &vm).await,
    )
    .await
    .map(started)
}

async fn add_vtpm(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, vm)): Path<(String, String)>,
) -> Result<(StatusCode, Json<Started>), ApiError> {
    vm_ok(&vm)?;
    with(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::POST, format!("ReconfigVM_Task {vm} add vTPM"))),
        async |c, s| c.add_vtpm(&s, &vm).await,
    )
    .await
    .map(started)
}

async fn remove_vtpm(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, vm)): Path<(String, String)>,
) -> Result<(StatusCode, Json<Started>), ApiError> {
    vm_ok(&vm)?;
    with(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::DELETE, format!("ReconfigVM_Task {vm} remove vTPM"))),
        async |c, s| c.remove_vtpm(&s, &vm).await,
    )
    .await
    .map(started)
}
