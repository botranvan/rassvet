//! More vim25 routes, merged into the `/api/platform/vim` router:
//!
//! * `GET    /api/platform/vim/{vc}/templates` (vCenter VM templates)
//! * `POST   /api/platform/vim/{vc}/templates/{vm}/deploy` `{name, folder, pool, datastore, host, power_on}`
//! * `POST   /api/platform/vim/{vc}/templates/{vm}/convert` `{pool, host}` (back to a VM)
//! * `DELETE /api/platform/vim/{vc}/templates/{vm}`
//! * `POST   /api/platform/vim/{vc}/vms/{vm}/make-template` (powered off)
//! * `GET    /api/platform/vim/{vc}/vms/{vm}/consolidation`, `POST …/consolidate`
//! * `POST   /api/platform/vim/{vc}/rename/{type}/{id}` `{name}` (datastores, clusters)
//! * `GET/POST /api/platform/vim/{vc}/custom-fields`, `POST/DELETE …/custom-fields/{key}`
//! * `GET    /api/platform/vim/{vc}/vms/{vm}/custom-values`, `POST …/custom-values/{key}` `{value}`
//!
//! Changes are audited with the status they answer.

use axum::{
    Json, Router,
    extract::{Path, State},
    http::{Method, StatusCode},
    routing::{get, post},
};
use rassvet_ext_api::ApiError;
use rassvet_vsphere_client::{
    custom_fields::{CustomField, CustomValue, FIELD_TYPES, field_name_ok, field_value_ok},
    templates::{DeploySpec, RENAMABLE, VmTemplate},
    vim::moref_ok,
};
use serde::{Deserialize, Serialize};

use super::vim::{Sel, Sid, Started, bad, with, with_status};
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .merge(super::vim_vm_admin::router())
        .merge(super::vim_host_admin::router())
        .merge(super::vim_policy_admin::router())
        .merge(super::vim_vm_devices::router())
        .merge(super::vim_crypto::router())
        .merge(super::vim_kmip::router())
        .merge(super::vim_passthrough::router())
        .route("/{vc}/templates", get(templates))
        .route(
            "/{vc}/templates/{vm}",
            axum::routing::delete(delete_template),
        )
        .route("/{vc}/templates/{vm}/deploy", post(deploy))
        .route("/{vc}/templates/{vm}/convert", post(convert))
        .route("/{vc}/vms/{vm}/make-template", post(make_template))
        .route("/{vc}/vms/{vm}/consolidation", get(consolidation))
        .route("/{vc}/vms/{vm}/consolidate", post(consolidate))
        .route("/{vc}/rename/{ty}/{id}", post(rename))
        .route("/{vc}/custom-fields", get(fields).post(add_field))
        .route(
            "/{vc}/custom-fields/{key}",
            post(rename_field).delete(remove_field),
        )
        .route("/{vc}/vms/{vm}/custom-values", get(values))
        .route("/{vc}/vms/{vm}/custom-values/{key}", post(set_value))
}

fn id_ok(id: &str, what: &str) -> Result<(), ApiError> {
    if moref_ok(id) {
        Ok(())
    } else {
        Err(bad(&format!("invalid {what} id")))
    }
}

/// A client-side check's message as a 400 (without the "vSphere API error" prefix).
fn checked(r: rassvet_vsphere_client::Result<()>) -> Result<(), ApiError> {
    r.map_err(|e| match e {
        rassvet_vsphere_client::Error::Api { message, .. } => bad(&message),
        other => bad(&other.to_string()),
    })
}

// ------------------------------------------------------------------ templates

async fn templates(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path(vc): Path<String>,
) -> Result<Json<Vec<VmTemplate>>, ApiError> {
    with(&st, sid, sel, &vc, None, async |c, s| {
        c.vm_templates(&s).await
    })
    .await
    .map(Json)
}

async fn deploy(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, vm)): Path<(String, String)>,
    Json(b): Json<DeploySpec>,
) -> Result<(StatusCode, Json<Started>), ApiError> {
    id_ok(&vm, "template")?;
    checked(b.check())?;
    let what = format!(
        "CloneVM_Task {vm} as {:?} into {} pool {} power_on={}",
        b.name, b.folder, b.pool, b.power_on
    );
    let task = with(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::POST, what)),
        async |c, s| c.deploy_template(&s, &vm, &b).await,
    )
    .await?;
    Ok((StatusCode::ACCEPTED, Json(Started { task })))
}

#[derive(Deserialize)]
pub struct Convert {
    pub pool: String,
    #[serde(default)]
    pub host: Option<String>,
}

async fn convert(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, vm)): Path<(String, String)>,
    Json(b): Json<Convert>,
) -> Result<StatusCode, ApiError> {
    id_ok(&vm, "template")?;
    id_ok(&b.pool, "resource pool")?;
    if let Some(h) = &b.host {
        id_ok(h, "host")?;
    }
    let what = format!("MarkAsVirtualMachine {vm} pool {}", b.pool);
    with_status(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::POST, what)),
        StatusCode::NO_CONTENT,
        async |c, s| c.mark_as_vm(&s, &vm, &b.pool, b.host.as_deref()).await,
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn delete_template(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, vm)): Path<(String, String)>,
) -> Result<(StatusCode, Json<Started>), ApiError> {
    id_ok(&vm, "template")?;
    let task = with(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::DELETE, format!("Destroy_Task template {vm}"))),
        async |c, s| c.delete_template(&s, &vm).await,
    )
    .await?;
    Ok((StatusCode::ACCEPTED, Json(Started { task })))
}

async fn make_template(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, vm)): Path<(String, String)>,
) -> Result<StatusCode, ApiError> {
    id_ok(&vm, "VM")?;
    with_status(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::POST, format!("MarkAsTemplate {vm}"))),
        StatusCode::NO_CONTENT,
        async |c, s| c.mark_as_template(&s, &vm).await,
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

// ------------------------------------------------------------------ consolidation, rename

#[derive(Serialize)]
pub struct Consolidation {
    pub needed: bool,
}

async fn consolidation(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, vm)): Path<(String, String)>,
) -> Result<Json<Consolidation>, ApiError> {
    id_ok(&vm, "VM")?;
    let needed = with(&st, sid, sel, &vc, None, async |c, s| {
        c.consolidation_needed(&s, &vm).await
    })
    .await?;
    Ok(Json(Consolidation { needed }))
}

async fn consolidate(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, vm)): Path<(String, String)>,
) -> Result<(StatusCode, Json<Started>), ApiError> {
    id_ok(&vm, "VM")?;
    let task = with(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::POST, format!("ConsolidateVMDisks_Task {vm}"))),
        async |c, s| c.consolidate_disks(&s, &vm).await,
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
    Path((vc, ty, id)): Path<(String, String, String)>,
    Json(b): Json<Rename>,
) -> Result<(StatusCode, Json<Started>), ApiError> {
    if !RENAMABLE.iter().any(|(t, _)| *t == ty) {
        return Err(bad("only datastores and clusters are renamed here"));
    }
    id_ok(&id, "object")?;
    let name = b.name.trim().to_owned();
    if !rassvet_vsphere_client::templates::rename_ok(&name, 80) {
        return Err(bad(
            "the name must be 1 to 80 characters, without control characters, / \\ or %",
        ));
    }
    let what = format!("Rename_Task {ty} {id} to {name:?}");
    let task = with(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::POST, what)),
        async |c, s| c.rename_entity(&s, &ty, &id, &name).await,
    )
    .await?;
    Ok((StatusCode::ACCEPTED, Json(Started { task })))
}

// ------------------------------------------------------------------ custom attributes

async fn fields(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path(vc): Path<String>,
) -> Result<Json<Vec<CustomField>>, ApiError> {
    with(&st, sid, sel, &vc, None, async |c, s| {
        c.custom_fields(&s).await
    })
    .await
    .map(Json)
}

#[derive(Deserialize)]
pub struct NewField {
    pub name: String,
    #[serde(default)]
    pub object_type: String,
}

async fn add_field(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path(vc): Path<String>,
    Json(b): Json<NewField>,
) -> Result<(StatusCode, Json<CustomField>), ApiError> {
    let name = b.name.trim().to_owned();
    if !field_name_ok(&name) {
        return Err(bad("the name must be 1 to 80 characters"));
    }
    if !FIELD_TYPES.contains(&b.object_type.as_str()) {
        return Err(bad("unknown object type"));
    }
    let what = format!("AddCustomFieldDef {name:?} type={:?}", b.object_type);
    let f = with_status(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::POST, what)),
        StatusCode::CREATED,
        async |c, s| c.add_custom_field(&s, &name, &b.object_type).await,
    )
    .await?;
    Ok((StatusCode::CREATED, Json(f)))
}

async fn rename_field(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, key)): Path<(String, i32)>,
    Json(b): Json<Rename>,
) -> Result<StatusCode, ApiError> {
    let name = b.name.trim().to_owned();
    if !field_name_ok(&name) {
        return Err(bad("the name must be 1 to 80 characters"));
    }
    with_status(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::POST, format!("RenameCustomFieldDef {key} {name:?}"))),
        StatusCode::NO_CONTENT,
        async |c, s| c.rename_custom_field(&s, key, &name).await,
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn remove_field(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, key)): Path<(String, i32)>,
) -> Result<StatusCode, ApiError> {
    with_status(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::DELETE, format!("RemoveCustomFieldDef {key}"))),
        StatusCode::NO_CONTENT,
        async |c, s| c.remove_custom_field(&s, key).await,
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn values(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, vm)): Path<(String, String)>,
) -> Result<Json<Vec<CustomValue>>, ApiError> {
    id_ok(&vm, "VM")?;
    with(&st, sid, sel, &vc, None, async |c, s| {
        c.vm_custom_values(&s, &vm).await
    })
    .await
    .map(Json)
}

#[derive(Deserialize)]
pub struct Value {
    pub value: String,
}

async fn set_value(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, vm, key)): Path<(String, String, i32)>,
    Json(b): Json<Value>,
) -> Result<StatusCode, ApiError> {
    id_ok(&vm, "VM")?;
    if !field_value_ok(&b.value) {
        return Err(bad(
            "the value must be at most 1024 characters, without control characters other than new lines",
        ));
    }
    // The value itself isn't logged (it may be anything); its length is.
    let what = format!(
        "SetField {vm} key {key} ({} characters)",
        b.value.chars().count()
    );
    with_status(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::POST, what)),
        StatusCode::NO_CONTENT,
        async |c, s| c.set_vm_custom_value(&s, &vm, key, &b.value).await,
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}
