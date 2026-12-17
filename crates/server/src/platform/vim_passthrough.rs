//! DirectPath I/O routes, merged into the `/api/platform/vim` router (changes audited):
//!
//! * `GET    /{vc}/hosts/{host}/pci-devices` (passthrough state of each device)
//! * `PUT    /{vc}/hosts/{host}/pci-devices/{id}/passthrough` `{enabled, virtual_functions?}`
//! * `GET    /{vc}/vms/{vm}/pci-devices` (the VM's DirectPath and Dynamic DirectPath devices)
//! * `GET    /{vc}/vms/{vm}/pci-options` (what the VM's host offers)
//! * `POST   /{vc}/vms/{vm}/pci-devices` `{kind: directpath, id}` or
//!   `{kind: dynamic, vendor_id, device_id}`, `DELETE /{vc}/vms/{vm}/pci-devices/{key}`
//! * `GET    /{vc}/vms/{vm}/sriov-nics`, `GET /{vc}/vms/{vm}/sriov-options` (physical functions
//!   and port groups of the VM's host)
//! * `POST   /{vc}/vms/{vm}/sriov-nics` `{physical_function, network, guest_mtu_change}`,
//!   `DELETE /{vc}/vms/{vm}/sriov-nics/{key}`

use axum::{
    Json, Router,
    extract::{Path, State},
    http::{Method, StatusCode},
    routing::{delete, get, put},
};
use rassvet_ext_api::ApiError;
use rassvet_vsphere_client::{
    passthrough::{
        AddPci, AddSriovNic, HostPci, PassthroughChange, PciOptions, SriovOptions, VmPci,
        VmSriovNic, pci_id_ok,
    },
    vim::moref_ok,
};

use super::vim::{Sel, Sid, Started, bad, with};
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/{vc}/hosts/{host}/pci-devices", get(host_devices))
        .route(
            "/{vc}/hosts/{host}/pci-devices/{id}/passthrough",
            put(set_passthrough),
        )
        .route("/{vc}/vms/{vm}/pci-devices", get(vm_devices).post(add))
        .route("/{vc}/vms/{vm}/pci-devices/{key}", delete(remove))
        .route("/{vc}/vms/{vm}/pci-options", get(options))
        .route("/{vc}/vms/{vm}/sriov-nics", get(sriov_nics).post(add_sriov))
        .route("/{vc}/vms/{vm}/sriov-nics/{key}", delete(remove_sriov))
        .route("/{vc}/vms/{vm}/sriov-options", get(sriov_options))
}

fn id_ok(kind: &str, id: &str) -> Result<(), ApiError> {
    if moref_ok(id) {
        Ok(())
    } else {
        Err(bad(&format!("invalid {kind} id")))
    }
}

async fn host_devices(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, host)): Path<(String, String)>,
) -> Result<Json<Vec<HostPci>>, ApiError> {
    id_ok("host", &host)?;
    with(&st, sid, sel, &vc, None, async |c, s| {
        c.host_pci_devices(&s, &host).await
    })
    .await
    .map(Json)
}

async fn set_passthrough(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, host, id)): Path<(String, String, String)>,
    Json(b): Json<PassthroughChange>,
) -> Result<StatusCode, ApiError> {
    id_ok("host", &host)?;
    if !pci_id_ok(&id) {
        return Err(bad("invalid PCI device id"));
    }
    let what = match b.virtual_functions {
        Some(n) => format!(
            "UpdatePassthruConfig {id} on host {host}: passthrough {}, {n} SR-IOV virtual functions",
            b.enabled
        ),
        None => format!(
            "UpdatePassthruConfig {id} on host {host}: passthrough {}",
            b.enabled
        ),
    };
    with(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::PUT, what)),
        async |c, s| c.set_host_passthrough(&s, &host, &id, &b).await,
    )
    .await
    .map(|()| StatusCode::NO_CONTENT)
}

async fn vm_devices(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, vm)): Path<(String, String)>,
) -> Result<Json<Vec<VmPci>>, ApiError> {
    id_ok("VM", &vm)?;
    with(&st, sid, sel, &vc, None, async |c, s| {
        c.vm_pci_devices(&s, &vm).await
    })
    .await
    .map(Json)
}

async fn options(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, vm)): Path<(String, String)>,
) -> Result<Json<PciOptions>, ApiError> {
    id_ok("VM", &vm)?;
    with(&st, sid, sel, &vc, None, async |c, s| {
        c.vm_pci_options(&s, &vm).await
    })
    .await
    .map(Json)
}

async fn add(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, vm)): Path<(String, String)>,
    Json(b): Json<AddPci>,
) -> Result<(StatusCode, Json<Started>), ApiError> {
    id_ok("VM", &vm)?;
    let what = match &b {
        AddPci::Directpath { id } => {
            if !pci_id_ok(id) {
                return Err(bad("invalid PCI device id"));
            }
            format!("add DirectPath device {id} to VM {vm}")
        }
        AddPci::Dynamic {
            vendor_id,
            device_id,
        } => format!("add Dynamic DirectPath device {vendor_id}:{device_id} to VM {vm}"),
    };
    with(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::POST, what)),
        async |c, s| c.add_vm_pci(&s, &vm, &b).await,
    )
    .await
    .map(|task| (StatusCode::ACCEPTED, Json(Started { task })))
}

async fn remove(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, vm, key)): Path<(String, String, i64)>,
) -> Result<(StatusCode, Json<Started>), ApiError> {
    id_ok("VM", &vm)?;
    with(
        &st,
        sid,
        sel,
        &vc,
        Some((
            Method::DELETE,
            format!("remove passthrough device {key} from VM {vm}"),
        )),
        async |c, s| c.remove_vm_pci(&s, &vm, key).await,
    )
    .await
    .map(|task| (StatusCode::ACCEPTED, Json(Started { task })))
}

async fn sriov_nics(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, vm)): Path<(String, String)>,
) -> Result<Json<Vec<VmSriovNic>>, ApiError> {
    id_ok("VM", &vm)?;
    with(&st, sid, sel, &vc, None, async |c, s| {
        c.vm_sriov_nics(&s, &vm).await
    })
    .await
    .map(Json)
}

async fn sriov_options(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, vm)): Path<(String, String)>,
) -> Result<Json<SriovOptions>, ApiError> {
    id_ok("VM", &vm)?;
    with(&st, sid, sel, &vc, None, async |c, s| {
        c.vm_sriov_options(&s, &vm).await
    })
    .await
    .map(Json)
}

async fn add_sriov(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, vm)): Path<(String, String)>,
    Json(b): Json<AddSriovNic>,
) -> Result<(StatusCode, Json<Started>), ApiError> {
    id_ok("VM", &vm)?;
    if !pci_id_ok(&b.physical_function) {
        return Err(bad("invalid physical function id"));
    }
    id_ok("port group", &b.network)?;
    let what = format!(
        "add SR-IOV network adapter on {} ({}) to VM {vm}",
        b.physical_function, b.network
    );
    with(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::POST, what)),
        async |c, s| c.add_vm_sriov_nic(&s, &vm, &b).await,
    )
    .await
    .map(|task| (StatusCode::ACCEPTED, Json(Started { task })))
}

async fn remove_sriov(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, vm, key)): Path<(String, String, i64)>,
) -> Result<(StatusCode, Json<Started>), ApiError> {
    id_ok("VM", &vm)?;
    with(
        &st,
        sid,
        sel,
        &vc,
        Some((
            Method::DELETE,
            format!("remove SR-IOV network adapter {key} from VM {vm}"),
        )),
        async |c, s| c.remove_vm_sriov_nic(&s, &vm, key).await,
    )
    .await
    .map(|task| (StatusCode::ACCEPTED, Json(Started { task })))
}
