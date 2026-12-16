//! Alarm definitions, storage policies and datastore cluster routes, merged into the
//! `/api/platform/vim` router (every change audited):
//!
//! * `GET    /{vc}/alarm-definitions`, `POST` the same path (a CPU / memory usage alarm)
//! * `PUT    /{vc}/alarm-definitions/{alarm}` `{name, description, enabled}`, `DELETE` the same
//! * `GET    /{vc}/storage-policies/{id}` (rules), `PUT` `{name, description, vsan?}`, `DELETE`
//! * `POST   /{vc}/storage-policies` `{name, description, vsan}` (a vSAN policy)
//! * `GET    /{vc}/datastore-clusters`, `POST` `{datacenter, name, datastores, sdrs?}`
//! * `PUT    /{vc}/datastore-clusters/{pod}/sdrs`, `DELETE /{vc}/datastore-clusters/{pod}`
//! * `POST   /{vc}/datastore-clusters/{pod}/datastores` `{datastores}`
//! * `DELETE /{vc}/datastore-clusters/{pod}/datastores/{datastore}`
//! * `GET    /{vc}/clusters/{cluster}/vsan/health?fresh=`, `GET .../vsan/space`
//! * `GET    /{vc}/clusters/{cluster}/vsan/settings`, `PUT` the same
//!   `{dedup?, compression?, performance_service?, unmap?}`

use axum::{
    Json, Router,
    extract::{Path, Query, State},
    http::{Method, StatusCode},
    routing::{delete, get, post, put},
};
use rassvet_ext_api::ApiError;
use rassvet_vsphere_client::{
    alarm_defs::{AlarmChange, AlarmDefinition, NewUsageAlarm},
    pbm::{PolicyRules, VsanRules, profile_id_ok},
    storage_pods::{SdrsSettings, StoragePod},
    vim::moref_ok,
    vsan::{VsanChange, VsanHealth, VsanSettings, VsanSpace},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::vim::{Sel, Sid, Started, bad, with, with_status};
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route(
            "/{vc}/alarm-definitions",
            get(alarm_definitions).post(create_alarm),
        )
        .route(
            "/{vc}/alarm-definitions/{alarm}",
            put(change_alarm).delete(remove_alarm),
        )
        .route("/{vc}/storage-policies", post(create_policy))
        .route(
            "/{vc}/storage-policies/{id}",
            get(policy_rules).put(update_policy).delete(delete_policy),
        )
        .route(
            "/{vc}/datastore-clusters",
            get(storage_pods).post(create_pod),
        )
        .route("/{vc}/datastore-clusters/{pod}", delete(delete_pod))
        .route("/{vc}/datastore-clusters/{pod}/sdrs", put(configure_sdrs))
        .route(
            "/{vc}/datastore-clusters/{pod}/datastores",
            post(add_datastores),
        )
        .route(
            "/{vc}/datastore-clusters/{pod}/datastores/{datastore}",
            delete(remove_datastore),
        )
        .route("/{vc}/clusters/{cluster}/vsan/health", get(vsan_health))
        .route("/{vc}/clusters/{cluster}/vsan/space", get(vsan_space))
        .route(
            "/{vc}/clusters/{cluster}/vsan/settings",
            get(vsan_settings).put(change_vsan),
        )
}

fn id_ok(id: &str, what: &str) -> Result<(), ApiError> {
    if moref_ok(id) {
        Ok(())
    } else {
        Err(bad(&format!("invalid {what} id")))
    }
}

fn policy_ok(id: &str) -> Result<(), ApiError> {
    if profile_id_ok(id) {
        Ok(())
    } else {
        Err(bad("invalid storage policy id"))
    }
}

// ------------------------------------------------------------------ alarm definitions

async fn alarm_definitions(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path(vc): Path<String>,
) -> Result<Json<Vec<AlarmDefinition>>, ApiError> {
    with(&st, sid, sel, &vc, None, async |c, s| {
        c.alarm_definitions(&s).await
    })
    .await
    .map(Json)
}

async fn create_alarm(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path(vc): Path<String>,
    Json(b): Json<NewUsageAlarm>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    b.check().map_err(|e| bad(&e.to_string()))?;
    let what = format!(
        "CreateAlarm {:?} {} {} above {}%/{}% for {}s email {:?}",
        b.name, b.target, b.metric, b.warning, b.alert, b.for_seconds, b.email
    );
    let id = with_status(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::POST, what)),
        StatusCode::CREATED,
        async |c, s| c.create_usage_alarm(&s, &b).await,
    )
    .await?;
    Ok((StatusCode::CREATED, Json(json!({ "id": id }))))
}

async fn change_alarm(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, alarm)): Path<(String, String)>,
    Json(b): Json<AlarmChange>,
) -> Result<StatusCode, ApiError> {
    id_ok(&alarm, "alarm")?;
    let what = format!(
        "ReconfigureAlarm {alarm} name {:?} enabled {}",
        b.name, b.enabled
    );
    with_status(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::PUT, what)),
        StatusCode::NO_CONTENT,
        async |c, s| c.change_alarm(&s, &alarm, &b).await,
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn remove_alarm(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, alarm)): Path<(String, String)>,
) -> Result<StatusCode, ApiError> {
    id_ok(&alarm, "alarm")?;
    with_status(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::DELETE, format!("RemoveAlarm {alarm}"))),
        StatusCode::NO_CONTENT,
        async |c, s| c.remove_alarm(&s, &alarm).await,
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

// ------------------------------------------------------------------ storage policies

async fn policy_rules(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, id)): Path<(String, String)>,
) -> Result<Json<PolicyRules>, ApiError> {
    policy_ok(&id)?;
    with(&st, sid, sel, &vc, None, async |c, s| {
        c.policy_rules(&s, &id).await
    })
    .await
    .map(Json)
}

#[derive(Deserialize)]
pub struct NewPolicy {
    pub name: String,
    #[serde(default)]
    pub description: String,
    pub vsan: VsanRules,
}

async fn create_policy(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path(vc): Path<String>,
    Json(b): Json<NewPolicy>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    b.vsan.check().map_err(|e| bad(&e.to_string()))?;
    let what = format!("PbmCreate {:?} vSAN {:?}", b.name, b.vsan);
    let id = with_status(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::POST, what)),
        StatusCode::CREATED,
        async |c, s| {
            c.create_vsan_policy(&s, &b.name, &b.description, &b.vsan)
                .await
        },
    )
    .await?;
    Ok((StatusCode::CREATED, Json(json!({ "id": id }))))
}

#[derive(Deserialize)]
pub struct PolicyChange {
    pub name: String,
    #[serde(default)]
    pub description: String,
    pub vsan: Option<VsanRules>,
}

async fn update_policy(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, id)): Path<(String, String)>,
    Json(b): Json<PolicyChange>,
) -> Result<StatusCode, ApiError> {
    policy_ok(&id)?;
    let what = format!("PbmUpdate {id} name {:?} vSAN {:?}", b.name, b.vsan);
    with_status(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::PUT, what)),
        StatusCode::NO_CONTENT,
        async |c, s| {
            c.update_policy(&s, &id, &b.name, &b.description, b.vsan.as_ref())
                .await
        },
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn delete_policy(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, id)): Path<(String, String)>,
) -> Result<StatusCode, ApiError> {
    policy_ok(&id)?;
    with_status(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::DELETE, format!("PbmDelete {id}"))),
        StatusCode::NO_CONTENT,
        async |c, s| c.delete_policy(&s, &id).await,
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

// ------------------------------------------------------------------ datastore clusters

async fn storage_pods(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path(vc): Path<String>,
) -> Result<Json<Vec<StoragePod>>, ApiError> {
    with(&st, sid, sel, &vc, None, async |c, s| {
        c.storage_pods(&s).await
    })
    .await
    .map(Json)
}

#[derive(Deserialize)]
pub struct NewPod {
    pub datacenter: String,
    pub name: String,
    #[serde(default)]
    pub datastores: Vec<String>,
    pub sdrs: Option<SdrsSettings>,
}

#[derive(Serialize)]
pub struct PodCreated {
    pub id: String,
    /// Moving the datastores in, and applying the Storage DRS settings.
    pub tasks: Vec<String>,
}

async fn create_pod(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path(vc): Path<String>,
    Json(b): Json<NewPod>,
) -> Result<(StatusCode, Json<PodCreated>), ApiError> {
    id_ok(&b.datacenter, "datacenter")?;
    if b.datastores.iter().any(|d| !moref_ok(d)) || b.datastores.len() > 64 {
        return Err(bad("invalid datastores"));
    }
    if let Some(c) = &b.sdrs {
        c.check().map_err(|e| bad(&e.to_string()))?;
    }
    let what = format!(
        "CreateStoragePod {:?} in {} datastores {:?} sdrs {:?}",
        b.name, b.datacenter, b.datastores, b.sdrs
    );
    let out = with_status(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::POST, what)),
        StatusCode::CREATED,
        async |c, s| {
            let id = c.create_storage_pod(&s, &b.datacenter, &b.name).await?;
            let mut tasks = vec![];
            if !b.datastores.is_empty() {
                tasks.push(c.add_to_storage_pod(&s, &id, &b.datastores).await?);
            }
            if let Some(cfg) = &b.sdrs {
                tasks.push(c.configure_sdrs(&s, &id, cfg).await?);
            }
            Ok(PodCreated { id, tasks })
        },
    )
    .await?;
    Ok((StatusCode::CREATED, Json(out)))
}

async fn configure_sdrs(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, pod)): Path<(String, String)>,
    Json(b): Json<SdrsSettings>,
) -> Result<(StatusCode, Json<Started>), ApiError> {
    id_ok(&pod, "datastore cluster")?;
    b.check().map_err(|e| bad(&e.to_string()))?;
    let task = with(
        &st,
        sid,
        sel,
        &vc,
        Some((
            Method::PUT,
            format!("ConfigureStorageDrsForPod_Task {pod} {b:?}"),
        )),
        async |c, s| c.configure_sdrs(&s, &pod, &b).await,
    )
    .await?;
    Ok((StatusCode::ACCEPTED, Json(Started { task })))
}

#[derive(Deserialize)]
pub struct Datastores {
    pub datastores: Vec<String>,
}

async fn add_datastores(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, pod)): Path<(String, String)>,
    Json(b): Json<Datastores>,
) -> Result<(StatusCode, Json<Started>), ApiError> {
    id_ok(&pod, "datastore cluster")?;
    let task = with(
        &st,
        sid,
        sel,
        &vc,
        Some((
            Method::POST,
            format!("MoveIntoFolder_Task {pod} datastores {:?}", b.datastores),
        )),
        async |c, s| c.add_to_storage_pod(&s, &pod, &b.datastores).await,
    )
    .await?;
    Ok((StatusCode::ACCEPTED, Json(Started { task })))
}

async fn remove_datastore(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, pod, datastore)): Path<(String, String, String)>,
) -> Result<(StatusCode, Json<Started>), ApiError> {
    id_ok(&pod, "datastore cluster")?;
    id_ok(&datastore, "datastore")?;
    let task = with(
        &st,
        sid,
        sel,
        &vc,
        Some((
            Method::DELETE,
            format!("MoveIntoFolder_Task {datastore} out of {pod}"),
        )),
        async |c, s| c.remove_from_storage_pod(&s, &pod, &datastore).await,
    )
    .await?;
    Ok((StatusCode::ACCEPTED, Json(Started { task })))
}

async fn delete_pod(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, pod)): Path<(String, String)>,
) -> Result<(StatusCode, Json<Started>), ApiError> {
    id_ok(&pod, "datastore cluster")?;
    let task = with(
        &st,
        sid,
        sel,
        &vc,
        Some((
            Method::DELETE,
            format!("Destroy_Task datastore cluster {pod}"),
        )),
        async |c, s| c.delete_storage_pod(&s, &pod).await,
    )
    .await?;
    Ok((StatusCode::ACCEPTED, Json(Started { task })))
}

// ------------------------------------------------------------------------------ vSAN

#[derive(Deserialize)]
pub struct Fresh {
    #[serde(default)]
    pub fresh: bool,
}

async fn vsan_health(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, cluster)): Path<(String, String)>,
    Query(q): Query<Fresh>,
) -> Result<Json<VsanHealth>, ApiError> {
    id_ok(&cluster, "cluster")?;
    with(&st, sid, sel, &vc, None, async |c, s| {
        c.vsan_health(&s, &cluster, q.fresh).await
    })
    .await
    .map(Json)
}

async fn vsan_space(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, cluster)): Path<(String, String)>,
) -> Result<Json<VsanSpace>, ApiError> {
    id_ok(&cluster, "cluster")?;
    with(&st, sid, sel, &vc, None, async |c, s| {
        c.vsan_space(&s, &cluster).await
    })
    .await
    .map(Json)
}

async fn vsan_settings(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, cluster)): Path<(String, String)>,
) -> Result<Json<VsanSettings>, ApiError> {
    id_ok(&cluster, "cluster")?;
    with(&st, sid, sel, &vc, None, async |c, s| {
        c.vsan_settings(&s, &cluster).await
    })
    .await
    .map(Json)
}

async fn change_vsan(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, cluster)): Path<(String, String)>,
    Json(b): Json<VsanChange>,
) -> Result<(StatusCode, Json<Started>), ApiError> {
    id_ok(&cluster, "cluster")?;
    b.check().map_err(|e| bad(&e.to_string()))?;
    let task = with(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::PUT, format!("VsanClusterReconfig {cluster} {b:?}"))),
        async |c, s| c.change_vsan(&s, &cluster, &b).await,
    )
    .await?;
    Ok((StatusCode::ACCEPTED, Json(Started { task })))
}
