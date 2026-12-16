//! VM devices and protection routes, merged into the `/api/platform/vim` router (changes
//! audited):
//!
//! * `GET    /{vc}/vms/{vm}/devices` (USB controllers, vGPUs, Fault Tolerance state, the
//!   host's vGPU profiles)
//! * `POST   /{vc}/vms/{vm}/devices/usb` (a USB 3 controller), `POST .../devices/vgpu`
//!   `{profile}`, `DELETE .../devices/{key}`
//! * `POST   /{vc}/vms/{vm}/fault-tolerance` (turn on), `DELETE` the same (turn off)
//! * `GET    /{vc}/vms/{vm}/screenshot` (a PNG of the console)

use axum::{
    Json, Router,
    body::Bytes,
    extract::{Path, State},
    http::{Method, StatusCode, header},
    response::IntoResponse,
    routing::{delete, get, post},
};
use rassvet_ext_api::ApiError;
use rassvet_vsphere_client::{
    vim::moref_ok,
    vm_devices::{VmDevices, gpu_profile_ok},
};
use serde::Deserialize;

use super::vim::{Sel, Sid, Started, bad, with, with_status};
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/{vc}/vms/{vm}/devices", get(devices))
        .route("/{vc}/vms/{vm}/devices/usb", post(add_usb))
        .route("/{vc}/vms/{vm}/devices/vgpu", post(add_vgpu))
        .route("/{vc}/vms/{vm}/devices/{key}", delete(remove_device))
        .route("/{vc}/vms/{vm}/fault-tolerance", post(ft_on).delete(ft_off))
        .route("/{vc}/vms/{vm}/screenshot", get(screenshot))
}

fn vm_ok(vm: &str) -> Result<(), ApiError> {
    if moref_ok(vm) {
        Ok(())
    } else {
        Err(bad("invalid VM id"))
    }
}

fn started(task: String) -> (StatusCode, Json<Started>) {
    (StatusCode::ACCEPTED, Json(Started { task }))
}

async fn devices(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, vm)): Path<(String, String)>,
) -> Result<Json<VmDevices>, ApiError> {
    vm_ok(&vm)?;
    with(&st, sid, sel, &vc, None, async |c, s| {
        c.vm_devices(&s, &vm).await
    })
    .await
    .map(Json)
}

async fn add_usb(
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
        Some((
            Method::POST,
            format!("ReconfigVM_Task {vm} add USB 3 controller"),
        )),
        async |c, s| c.add_usb_controller(&s, &vm).await,
    )
    .await
    .map(started)
}

#[derive(Deserialize)]
pub struct Vgpu {
    pub profile: String,
}

async fn add_vgpu(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, vm)): Path<(String, String)>,
    Json(b): Json<Vgpu>,
) -> Result<(StatusCode, Json<Started>), ApiError> {
    vm_ok(&vm)?;
    if !gpu_profile_ok(&b.profile) {
        return Err(bad("invalid vGPU profile"));
    }
    with(
        &st,
        sid,
        sel,
        &vc,
        Some((
            Method::POST,
            format!("ReconfigVM_Task {vm} add vGPU {}", b.profile),
        )),
        async |c, s| c.add_vgpu(&s, &vm, &b.profile).await,
    )
    .await
    .map(started)
}

async fn remove_device(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, vm, key)): Path<(String, String, String)>,
) -> Result<(StatusCode, Json<Started>), ApiError> {
    vm_ok(&vm)?;
    let key: i64 = key.parse().map_err(|_| bad("invalid device key"))?;
    with(
        &st,
        sid,
        sel,
        &vc,
        Some((
            Method::DELETE,
            format!("ReconfigVM_Task {vm} remove device {key}"),
        )),
        async |c, s| c.remove_device(&s, &vm, key).await,
    )
    .await
    .map(started)
}

async fn ft_on(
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
        Some((Method::POST, format!("CreateSecondaryVMEx_Task {vm}"))),
        async |c, s| c.turn_on_ft(&s, &vm).await,
    )
    .await
    .map(started)
}

async fn ft_off(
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
        Some((
            Method::DELETE,
            format!("TurnOffFaultToleranceForVM_Task {vm}"),
        )),
        async |c, s| c.turn_off_ft(&s, &vm).await,
    )
    .await
    .map(started)
}

async fn screenshot(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, vm)): Path<(String, String)>,
) -> Result<impl IntoResponse, ApiError> {
    vm_ok(&vm)?;
    let png = with_status(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::GET, format!("CreateScreenshot_Task {vm}"))),
        StatusCode::OK,
        async |c, s| c.vm_screenshot(&s, &vm).await,
    )
    .await?;
    Ok((
        [
            (header::CONTENT_TYPE, "image/png"),
            (header::CACHE_CONTROL, "no-store"),
        ],
        Bytes::from(png),
    ))
}
