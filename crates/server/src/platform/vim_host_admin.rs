//! Host networking, host storage and datacenter / cluster routes, merged into the
//! `/api/platform/vim` router (every change audited):
//!
//! * `GET    /{vc}/hosts/{host}/networking` (standard switches, port groups, VMkernel adapters)
//! * `POST   /{vc}/hosts/{host}/vswitches` `{name, nics, mtu?}`
//! * `PUT    /{vc}/hosts/{host}/vswitches/{name}` `{nics, mtu?}`, `DELETE` the same path
//! * `POST   /{vc}/hosts/{host}/portgroups` `{vswitch, name, vlan}`
//! * `PUT    /{vc}/hosts/{host}/portgroups/{name}` `{vlan}`, `DELETE` the same path
//! * `POST   /{vc}/hosts/{host}/vmknics` `{portgroup, ip: {dhcp, ip, mask}, mtu?, services}`
//! * `PUT    /{vc}/hosts/{host}/vmknics/{device}` `{ip, mtu?}`, `DELETE` the same path
//! * `PUT    /{vc}/hosts/{host}/vmknics/{device}/services` `{services}`
//! * `GET    /{vc}/hosts/{host}/storage` (datastores, adapters)
//! * `POST   /{vc}/hosts/{host}/storage/rescan`
//! * `GET    /{vc}/hosts/{host}/storage/free-disks`
//! * `POST   /{vc}/hosts/{host}/datastores/vmfs` `{device_path, name}`
//! * `POST   /{vc}/hosts/{host}/datastores/nfs` `{server, path, name, version: "3"|"4.1", read_only}`
//! * `DELETE /{vc}/hosts/{host}/datastores/{datastore}` (unmount an NFS datastore)
//! * `POST   /{vc}/datacenters` `{name, folder?}`, `DELETE /{vc}/datacenters/{dc}` (empty only)
//! * `POST   /{vc}/datacenters/{dc}/clusters` `{name, ha, drs}`, `DELETE /{vc}/clusters/{cluster}`

use axum::{
    Json, Router,
    extract::{Path, State},
    http::{Method, StatusCode},
    routing::{delete, get, post, put},
};
use rassvet_ext_api::ApiError;
use rassvet_vsphere_client::{
    host_network::{HostNetworking, IpSettings},
    host_storage::{FreeDisk, HostStorage},
    vim::moref_ok,
};
use serde::Deserialize;
use serde_json::{Value, json};

use super::vim::{Sel, Sid, Started, bad, with, with_status};
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/{vc}/hosts/{host}/networking", get(networking))
        .route("/{vc}/hosts/{host}/vswitches", post(add_vswitch))
        .route(
            "/{vc}/hosts/{host}/vswitches/{name}",
            put(set_vswitch).delete(remove_vswitch),
        )
        .route("/{vc}/hosts/{host}/portgroups", post(add_portgroup))
        .route(
            "/{vc}/hosts/{host}/portgroups/{name}",
            put(set_portgroup).delete(remove_portgroup),
        )
        .route("/{vc}/hosts/{host}/vmknics", post(add_vmknic))
        .route(
            "/{vc}/hosts/{host}/vmknics/{device}",
            put(set_vmknic).delete(remove_vmknic),
        )
        .route(
            "/{vc}/hosts/{host}/vmknics/{device}/services",
            put(set_services),
        )
        .route("/{vc}/hosts/{host}/storage", get(storage))
        .route("/{vc}/hosts/{host}/storage/rescan", post(rescan))
        .route("/{vc}/hosts/{host}/storage/free-disks", get(free_disks))
        .route("/{vc}/hosts/{host}/datastores/vmfs", post(create_vmfs))
        .route("/{vc}/hosts/{host}/datastores/nfs", post(create_nfs))
        .route(
            "/{vc}/hosts/{host}/datastores/{datastore}",
            delete(unmount_nfs),
        )
        .route("/{vc}/datacenters", post(create_datacenter))
        .route("/{vc}/datacenters/{dc}", delete(delete_datacenter))
        .route("/{vc}/datacenters/{dc}/clusters", post(create_cluster))
        .route("/{vc}/clusters/{cluster}", delete(delete_cluster))
}

fn id_ok(id: &str, what: &str) -> Result<(), ApiError> {
    if moref_ok(id) {
        Ok(())
    } else {
        Err(bad(&format!("invalid {what} id")))
    }
}

type Done = Result<StatusCode, ApiError>;

// ------------------------------------------------------------------ networking

async fn networking(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, host)): Path<(String, String)>,
) -> Result<Json<HostNetworking>, ApiError> {
    id_ok(&host, "host")?;
    with(&st, sid, sel, &vc, None, async |c, s| {
        c.host_networking(&s, &host).await
    })
    .await
    .map(Json)
}

#[derive(Deserialize)]
pub struct NewSwitch {
    pub name: String,
    #[serde(default)]
    pub nics: Vec<String>,
    pub mtu: Option<u64>,
}

async fn add_vswitch(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, host)): Path<(String, String)>,
    Json(b): Json<NewSwitch>,
) -> Done {
    id_ok(&host, "host")?;
    let what = format!("AddVirtualSwitch {host} {:?} uplinks {:?}", b.name, b.nics);
    with_status(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::POST, what)),
        StatusCode::CREATED,
        async |c, s| c.add_vswitch(&s, &host, &b.name, &b.nics, b.mtu).await,
    )
    .await?;
    Ok(StatusCode::CREATED)
}

#[derive(Deserialize)]
pub struct SwitchChange {
    #[serde(default)]
    pub nics: Vec<String>,
    pub mtu: Option<u64>,
}

async fn set_vswitch(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, host, name)): Path<(String, String, String)>,
    Json(b): Json<SwitchChange>,
) -> Done {
    id_ok(&host, "host")?;
    let what = format!(
        "UpdateVirtualSwitch {host} {name:?} uplinks {:?} mtu {:?}",
        b.nics, b.mtu
    );
    with_status(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::PUT, what)),
        StatusCode::NO_CONTENT,
        async |c, s| c.set_vswitch(&s, &host, &name, &b.nics, b.mtu).await,
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn remove_vswitch(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, host, name)): Path<(String, String, String)>,
) -> Done {
    id_ok(&host, "host")?;
    with_status(
        &st,
        sid,
        sel,
        &vc,
        Some((
            Method::DELETE,
            format!("RemoveVirtualSwitch {host} {name:?}"),
        )),
        StatusCode::NO_CONTENT,
        async |c, s| c.remove_vswitch(&s, &host, &name).await,
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
pub struct NewPortGroup {
    pub vswitch: String,
    pub name: String,
    #[serde(default)]
    pub vlan: i64,
}

async fn add_portgroup(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, host)): Path<(String, String)>,
    Json(b): Json<NewPortGroup>,
) -> Done {
    id_ok(&host, "host")?;
    let what = format!(
        "AddPortGroup {host} {:?} on {:?} VLAN {}",
        b.name, b.vswitch, b.vlan
    );
    with_status(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::POST, what)),
        StatusCode::CREATED,
        async |c, s| {
            c.add_portgroup(&s, &host, &b.vswitch, &b.name, b.vlan)
                .await
        },
    )
    .await?;
    Ok(StatusCode::CREATED)
}

#[derive(Deserialize)]
pub struct Vlan {
    pub vlan: i64,
}

async fn set_portgroup(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, host, name)): Path<(String, String, String)>,
    Json(b): Json<Vlan>,
) -> Done {
    id_ok(&host, "host")?;
    with_status(
        &st,
        sid,
        sel,
        &vc,
        Some((
            Method::PUT,
            format!("UpdatePortGroup {host} {name:?} VLAN {}", b.vlan),
        )),
        StatusCode::NO_CONTENT,
        async |c, s| c.set_portgroup_vlan(&s, &host, &name, b.vlan).await,
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn remove_portgroup(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, host, name)): Path<(String, String, String)>,
) -> Done {
    id_ok(&host, "host")?;
    with_status(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::DELETE, format!("RemovePortGroup {host} {name:?}"))),
        StatusCode::NO_CONTENT,
        async |c, s| c.remove_portgroup(&s, &host, &name).await,
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
pub struct NewVmk {
    pub portgroup: String,
    pub ip: IpSettings,
    pub mtu: Option<u64>,
    #[serde(default)]
    pub services: Vec<String>,
}

fn ip_text(ip: &IpSettings) -> String {
    if ip.dhcp {
        "DHCP".into()
    } else {
        format!("{}/{}", ip.ip, ip.mask)
    }
}

async fn add_vmknic(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, host)): Path<(String, String)>,
    Json(b): Json<NewVmk>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    id_ok(&host, "host")?;
    let what = format!(
        "AddVirtualNic {host} on {:?} {} services {:?}",
        b.portgroup,
        ip_text(&b.ip),
        b.services
    );
    let device = with_status(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::POST, what)),
        StatusCode::CREATED,
        async |c, s| {
            c.add_vmknic(&s, &host, &b.portgroup, &b.ip, b.mtu, &b.services)
                .await
        },
    )
    .await?;
    Ok((StatusCode::CREATED, Json(json!({ "device": device }))))
}

#[derive(Deserialize)]
pub struct VmkChange {
    pub ip: IpSettings,
    pub mtu: Option<u64>,
}

async fn set_vmknic(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, host, device)): Path<(String, String, String)>,
    Json(b): Json<VmkChange>,
) -> Done {
    id_ok(&host, "host")?;
    let what = format!(
        "UpdateVirtualNic {host} {device:?} {} mtu {:?}",
        ip_text(&b.ip),
        b.mtu
    );
    with_status(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::PUT, what)),
        StatusCode::NO_CONTENT,
        async |c, s| c.set_vmknic(&s, &host, &device, &b.ip, b.mtu).await,
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
pub struct Services {
    pub services: Vec<String>,
}

async fn set_services(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, host, device)): Path<(String, String, String)>,
    Json(b): Json<Services>,
) -> Done {
    id_ok(&host, "host")?;
    with_status(
        &st,
        sid,
        sel,
        &vc,
        Some((
            Method::PUT,
            format!("VMkernel services {host} {device:?} {:?}", b.services),
        )),
        StatusCode::NO_CONTENT,
        async |c, s| c.set_vmknic_services(&s, &host, &device, &b.services).await,
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn remove_vmknic(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, host, device)): Path<(String, String, String)>,
) -> Done {
    id_ok(&host, "host")?;
    with_status(
        &st,
        sid,
        sel,
        &vc,
        Some((
            Method::DELETE,
            format!("RemoveVirtualNic {host} {device:?}"),
        )),
        StatusCode::NO_CONTENT,
        async |c, s| c.remove_vmknic(&s, &host, &device).await,
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

// ------------------------------------------------------------------ storage

async fn storage(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, host)): Path<(String, String)>,
) -> Result<Json<HostStorage>, ApiError> {
    id_ok(&host, "host")?;
    with(&st, sid, sel, &vc, None, async |c, s| {
        c.host_storage(&s, &host).await
    })
    .await
    .map(Json)
}

async fn rescan(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, host)): Path<(String, String)>,
) -> Done {
    id_ok(&host, "host")?;
    // A rescan changes nothing but what the host sees: not audited.
    with(&st, sid, sel, &vc, None, async |c, s| {
        c.rescan_storage(&s, &host).await
    })
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn free_disks(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, host)): Path<(String, String)>,
) -> Result<Json<Vec<FreeDisk>>, ApiError> {
    id_ok(&host, "host")?;
    with(&st, sid, sel, &vc, None, async |c, s| {
        c.free_disks(&s, &host).await
    })
    .await
    .map(Json)
}

#[derive(Deserialize)]
pub struct NewVmfs {
    pub device_path: String,
    pub name: String,
}

async fn create_vmfs(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, host)): Path<(String, String)>,
    Json(b): Json<NewVmfs>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    id_ok(&host, "host")?;
    let what = format!(
        "CreateVmfsDatastore {host} {:?} on {:?}",
        b.name, b.device_path
    );
    let id = with_status(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::POST, what)),
        StatusCode::CREATED,
        async |c, s| c.create_vmfs(&s, &host, &b.device_path, &b.name).await,
    )
    .await?;
    Ok((StatusCode::CREATED, Json(json!({ "id": id }))))
}

#[derive(Deserialize)]
pub struct NewNfs {
    pub server: String,
    pub path: String,
    pub name: String,
    pub version: String,
    #[serde(default)]
    pub read_only: bool,
}

async fn create_nfs(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, host)): Path<(String, String)>,
    Json(b): Json<NewNfs>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    id_ok(&host, "host")?;
    let v41 = match b.version.as_str() {
        "3" => false,
        "4.1" => true,
        _ => return Err(bad("the NFS version must be 3 or 4.1")),
    };
    let what = format!(
        "CreateNasDatastore {host} {:?} NFS {} {}:{}{}",
        b.name,
        b.version,
        b.server,
        b.path,
        if b.read_only { " read-only" } else { "" }
    );
    let id = with_status(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::POST, what)),
        StatusCode::CREATED,
        async |c, s| {
            c.create_nfs(&s, &host, &b.server, &b.path, &b.name, v41, b.read_only)
                .await
        },
    )
    .await?;
    Ok((StatusCode::CREATED, Json(json!({ "id": id }))))
}

async fn unmount_nfs(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, host, datastore)): Path<(String, String, String)>,
) -> Done {
    id_ok(&host, "host")?;
    id_ok(&datastore, "datastore")?;
    with_status(
        &st,
        sid,
        sel,
        &vc,
        Some((
            Method::DELETE,
            format!("RemoveDatastore (unmount NFS) {datastore} from {host}"),
        )),
        StatusCode::NO_CONTENT,
        async |c, s| c.unmount_nfs(&s, &host, &datastore).await,
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

// ------------------------------------------------------------------ datacenters and clusters

#[derive(Deserialize)]
pub struct NewDatacenter {
    pub name: String,
    pub folder: Option<String>,
}

async fn create_datacenter(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path(vc): Path<String>,
    Json(b): Json<NewDatacenter>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let id = with_status(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::POST, format!("CreateDatacenter {:?}", b.name))),
        StatusCode::CREATED,
        async |c, s| c.create_datacenter(&s, b.folder.as_deref(), &b.name).await,
    )
    .await?;
    Ok((StatusCode::CREATED, Json(json!({ "id": id }))))
}

async fn delete_datacenter(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, dc)): Path<(String, String)>,
) -> Result<(StatusCode, Json<Started>), ApiError> {
    id_ok(&dc, "datacenter")?;
    let task = with(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::DELETE, format!("Destroy_Task datacenter {dc}"))),
        async |c, s| c.delete_datacenter(&s, &dc).await,
    )
    .await?;
    Ok((StatusCode::ACCEPTED, Json(Started { task })))
}

#[derive(Deserialize)]
pub struct NewCluster {
    pub name: String,
    #[serde(default)]
    pub ha: bool,
    #[serde(default)]
    pub drs: bool,
}

async fn create_cluster(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, dc)): Path<(String, String)>,
    Json(b): Json<NewCluster>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    id_ok(&dc, "datacenter")?;
    let what = format!(
        "CreateClusterEx {:?} in {dc} HA {} DRS {}",
        b.name, b.ha, b.drs
    );
    let id = with_status(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::POST, what)),
        StatusCode::CREATED,
        async |c, s| c.create_cluster(&s, &dc, &b.name, b.ha, b.drs).await,
    )
    .await?;
    Ok((StatusCode::CREATED, Json(json!({ "id": id }))))
}

async fn delete_cluster(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, cluster)): Path<(String, String)>,
) -> Result<(StatusCode, Json<Started>), ApiError> {
    id_ok(&cluster, "cluster")?;
    let task = with(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::DELETE, format!("Destroy_Task cluster {cluster}"))),
        async |c, s| c.delete_cluster(&s, &cluster).await,
    )
    .await?;
    Ok((StatusCode::ACCEPTED, Json(Started { task })))
}
