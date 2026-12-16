//! VM upkeep routes, merged into the `/api/platform/vim` router:
//!
//! * `GET  /api/platform/vim/{vc}/vms/{vm}/question` (the question the VM waits on, or null)
//! * `POST /api/platform/vim/{vc}/vms/{vm}/question` `{id, choice}` (`AnswerVM`)
//! * `GET  /api/platform/vim/{vc}/vms/{vm}/compatibility` (hardware version, upgrades, schedule)
//! * `POST /api/platform/vim/{vc}/vms/{vm}/compatibility/upgrade` `{version}` (powered off)
//! * `POST /api/platform/vim/{vc}/vms/{vm}/compatibility/schedule` `{policy, version}`
//!   (`policy` `never` cancels a scheduled upgrade)

use axum::{
    Json, Router,
    extract::{Path, State},
    http::{Method, StatusCode},
    routing::get,
};
use rassvet_ext_api::ApiError;
use rassvet_vsphere_client::{
    vim::moref_ok,
    vm_admin::{Compatibility, VmQuestion},
};
use serde::Deserialize;

use super::vim::{Sel, Sid, Started, bad, with, with_status};
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/{vc}/vms/{vm}/question", get(question).post(answer))
        .route("/{vc}/vms/{vm}/compatibility", get(compatibility))
        .route(
            "/{vc}/vms/{vm}/compatibility/upgrade",
            axum::routing::post(upgrade),
        )
        .route(
            "/{vc}/vms/{vm}/compatibility/schedule",
            axum::routing::post(schedule),
        )
}

fn vm_ok(vm: &str) -> Result<(), ApiError> {
    if moref_ok(vm) {
        Ok(())
    } else {
        Err(bad("invalid VM id"))
    }
}

/// Short printable values only: they go into the SOAP call and the audit line.
fn short_ok(v: &str, what: &str) -> Result<(), ApiError> {
    if (1..=64).contains(&v.len()) && v.chars().all(|c| c.is_ascii_graphic()) {
        Ok(())
    } else {
        Err(bad(&format!("invalid {what}")))
    }
}

async fn question(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, vm)): Path<(String, String)>,
) -> Result<Json<Option<VmQuestion>>, ApiError> {
    vm_ok(&vm)?;
    with(&st, sid, sel, &vc, None, async |c, s| {
        c.vm_question(&s, &vm).await
    })
    .await
    .map(Json)
}

#[derive(Deserialize)]
pub struct Answer {
    pub id: String,
    pub choice: String,
}

async fn answer(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, vm)): Path<(String, String)>,
    Json(b): Json<Answer>,
) -> Result<StatusCode, ApiError> {
    vm_ok(&vm)?;
    short_ok(&b.id, "question id")?;
    short_ok(&b.choice, "answer")?;
    with_status(
        &st,
        sid,
        sel,
        &vc,
        Some((
            Method::POST,
            format!("AnswerVM {vm} question {} answer {}", b.id, b.choice),
        )),
        StatusCode::NO_CONTENT,
        async |c, s| c.answer_vm(&s, &vm, &b.id, &b.choice).await,
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn compatibility(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, vm)): Path<(String, String)>,
) -> Result<Json<Compatibility>, ApiError> {
    vm_ok(&vm)?;
    with(&st, sid, sel, &vc, None, async |c, s| {
        c.compatibility(&s, &vm).await
    })
    .await
    .map(Json)
}

#[derive(Deserialize)]
pub struct Upgrade {
    pub version: String,
}

async fn upgrade(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, vm)): Path<(String, String)>,
    Json(b): Json<Upgrade>,
) -> Result<(StatusCode, Json<Started>), ApiError> {
    vm_ok(&vm)?;
    short_ok(&b.version, "version")?;
    let task = with(
        &st,
        sid,
        sel,
        &vc,
        Some((
            Method::POST,
            format!("UpgradeVM_Task {vm} to {}", b.version),
        )),
        async |c, s| c.upgrade_vm(&s, &vm, &b.version).await,
    )
    .await?;
    Ok((StatusCode::ACCEPTED, Json(Started { task })))
}

#[derive(Deserialize)]
pub struct Schedule {
    pub policy: String,
    #[serde(default)]
    pub version: Option<String>,
}

async fn schedule(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, vm)): Path<(String, String)>,
    Json(b): Json<Schedule>,
) -> Result<(StatusCode, Json<Started>), ApiError> {
    vm_ok(&vm)?;
    short_ok(&b.policy, "policy")?;
    if let Some(v) = &b.version {
        short_ok(v, "version")?;
    }
    let task = with(
        &st,
        sid,
        sel,
        &vc,
        Some((
            Method::POST,
            format!(
                "ReconfigVM_Task {vm} scheduled upgrade {} {}",
                b.policy,
                b.version.as_deref().unwrap_or("-")
            ),
        )),
        async |c, s| {
            c.schedule_upgrade(&s, &vm, &b.policy, b.version.as_deref())
                .await
        },
    )
    .await?;
    Ok((StatusCode::ACCEPTED, Json(Started { task })))
}
