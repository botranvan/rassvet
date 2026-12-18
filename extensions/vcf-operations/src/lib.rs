//! VCF Operations (Aria Operations on VCF 5.2) — an optional product beside the core of VCF, so
//! an extension rather than part of Rassvet's VCF support.
//!
//! * Sign-in ([`Extension::vmware_sign_in`]): when the user signs in to a VCF cloud, VCF
//!   Operations is found through the SDDC Manager (`v1/vcf-management-components` on 9.x,
//!   `v1/vropses` on 5.2) unless `url` is set, and Rassvet takes a Suite API token with the
//!   user's account (`auth = "user"`, default: the password only goes within the cloud's
//!   `vcenter_domains` or to an explicit `url`) or a service account (`auth = "service"`,
//!   `user`, `password_file`). The token is the extension's state in the Rassvet session, on the
//!   server only, and is released at sign-out. A vCenter cloud gets the extension only with `url`.
//! * Routes (`/api/ext/vcf-operations/...`): `GET info`, `GET alerts?active=&level=`,
//!   `GET alerts/{id}/detail?definition=`, `POST alerts/{id}/actions` (`suspend` with
//!   `minutes`, `cancel`, `takeownership`, `releaseownership`), `GET|POST alerts/{id}/notes`,
//!   `DELETE alerts/{id}/notes/{note}`, `GET resources?health=`. Changes are audited; the
//!   operator role may use the alert actions and notes.
//!
//! Settings: `[cloud.extensions.vcf-operations]` with `enabled`, `url`, `auth`, `user`,
//! `password_file`, `auth_source` (all optional).

use std::{collections::HashMap, sync::Arc};

use rassvet_ext_api::{
    ApiError, Extension, Manifest, NavItem, NavSection,
    axum::{
        Json, Router,
        extract::{Path, Query, State},
        http::{Method, StatusCode},
        routing::{delete, get, post},
    },
    gateway::valid_id,
    vmware::{BoxFuture, SignIn, SignInApi, Target, VmwareContext},
};
use rassvet_ops_client::{Error as OpsError, Ops, Session};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

pub const ID: &str = "vcf-operations";

/// Largest service-account password file read.
const MAX_PASSWORD_FILE: u64 = 4096;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Auth {
    #[default]
    User,
    Service,
}

/// `[cloud.extensions.vcf-operations]`.
#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Settings {
    #[serde(default = "yes")]
    pub enabled: bool,
    /// VCF Operations URL. Default: found through the SDDC Manager.
    pub url: Option<String>,
    #[serde(default)]
    pub auth: Auth,
    pub user: Option<String>,
    pub password_file: Option<String>,
    /// Authentication source (an LDAP / AD source name). Default: local users.
    pub auth_source: Option<String>,
}

fn yes() -> bool {
    true
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            enabled: true,
            url: None,
            auth: Auth::User,
            user: None,
            password_file: None,
            auth_source: None,
        }
    }
}

impl Settings {
    pub fn parse(cloud: &str, v: toml::Value) -> anyhow::Result<Self> {
        let s: Settings = v
            .try_into()
            .map_err(|e| anyhow::anyhow!("cloud '{cloud}': [cloud.extensions.{ID}]: {e}"))?;
        if let Some(u) = &s.url {
            let ok = (u.starts_with("https://") || u.starts_with("http://"))
                && reqwest::Url::parse(u).is_ok_and(|x| x.host_str().is_some());
            if !ok {
                anyhow::bail!(
                    "cloud '{cloud}': [cloud.extensions.{ID}] url must be an https:// (or, for tests, http://) URL"
                );
            }
            if u.starts_with("http://") {
                tracing::warn!(
                    cloud,
                    "[cloud.extensions.{ID}] url is plain http: passwords and tokens are sent unencrypted"
                );
            }
        }
        if s.auth == Auth::Service {
            let (Some(u), Some(f)) = (&s.user, &s.password_file) else {
                anyhow::bail!(
                    "cloud '{cloud}': [cloud.extensions.{ID}] auth = \"service\" needs user and password_file"
                );
            };
            if u.trim().is_empty() {
                anyhow::bail!("cloud '{cloud}': [cloud.extensions.{ID}] user is empty");
            }
            std::fs::metadata(f).map_err(|e| {
                anyhow::anyhow!("cloud '{cloud}': [cloud.extensions.{ID}] password_file {f}: {e}")
            })?;
        }
        Ok(s)
    }

    fn password(&self) -> Result<String, String> {
        let f = self
            .password_file
            .as_deref()
            .ok_or("password_file is not set")?;
        let meta = std::fs::metadata(f).map_err(|e| format!("password_file: {e}"))?;
        if meta.len() > MAX_PASSWORD_FILE {
            return Err("password_file is too large".into());
        }
        let p = std::fs::read_to_string(f).map_err(|e| format!("password_file: {e}"))?;
        let p = p.trim_end_matches(['\r', '\n']).to_owned();
        if p.is_empty() {
            return Err("password_file is empty".into());
        }
        Ok(p)
    }
}

/// The extension's state in a Rassvet session (server side only).
#[derive(Debug, Clone, Serialize, Deserialize)]
struct OpsState {
    fqdn: String,
    url: String,
    session: Option<Session>,
    error: Option<String>,
}

#[derive(Clone, Default)]
pub struct VcfOperations {
    clouds: Arc<HashMap<String, Settings>>,
}

impl VcfOperations {
    pub fn from_settings(clouds: Vec<(String, toml::Value)>) -> anyhow::Result<Self> {
        let mut map = HashMap::new();
        for (id, v) in clouds {
            map.insert(id.clone(), Settings::parse(&id, v)?);
        }
        Ok(Self {
            clouds: Arc::new(map),
        })
    }

    fn settings(&self, cloud: &str) -> Settings {
        self.clouds.get(cloud).cloned().unwrap_or_default()
    }

    async fn sign_in(&self, s: SignIn<'_>) -> Option<Value> {
        let set = self.settings(s.cloud_id);
        let (fqdn, url) = match &set.url {
            Some(u) => (
                reqwest::Url::parse(u).ok()?.host_str()?.to_owned(),
                u.trim_end_matches('/').to_owned(),
            ),
            None => {
                let f = discover(s.api).await?;
                (f.clone(), format!("https://{f}"))
            }
        };
        let account = match set.auth {
            // The user's password only goes to an allowed domain or an explicit URL.
            Auth::User => match (&set.url, s.api.may_send_password(&fqdn)) {
                (None, Err(why)) => Err(format!("{why} (or set url in [cloud.extensions.{ID}])")),
                _ => Ok((s.user.to_owned(), s.password.to_owned())),
            },
            Auth::Service => set
                .password()
                .map(|p| (set.user.clone().unwrap_or_default(), p)),
        };
        let mut state = OpsState {
            fqdn: fqdn.clone(),
            url: url.clone(),
            session: None,
            error: None,
        };
        match account {
            Err(why) => {
                tracing::warn!(ops = %fqdn, "VCF Operations not signed in to: {why}");
                state.error = Some(why);
            }
            Ok((u, p)) => match Ops::new(s.api.http(), &url)
                .login(&u, &p, set.auth_source.as_deref())
                .await
            {
                Ok(sess) => state.session = Some(sess),
                Err(e) => {
                    tracing::warn!(ops = %fqdn, error = %e, "VCF Operations sign-in failed");
                    state.error = Some(e.to_string());
                }
            },
        }
        serde_json::to_value(state).ok()
    }
}

fn non_empty(v: &Value) -> Option<String> {
    v.as_str().filter(|s| !s.is_empty()).map(str::to_owned)
}

/// VCF 9: `{vcfOperations: {loadBalancerFqdn, nodes: [{fqdn}]}}`.
fn fqdn_9(v: &Value) -> Option<String> {
    let o = &v["vcfOperations"];
    non_empty(&o["loadBalancerFqdn"]).or_else(|| non_empty(&o["nodes"][0]["fqdn"]))
}

/// VCF 5.2: `{elements: [{loadBalancerFqdn, nodes: [{fqdn}]}]}`.
fn fqdn_5(v: &Value) -> Option<String> {
    let o = &v["elements"][0];
    non_empty(&o["loadBalancerFqdn"]).or_else(|| non_empty(&o["nodes"][0]["fqdn"]))
}

const SDDC_9: &str = "v1/vcf-management-components";
const SDDC_5: &str = "v1/vropses";

/// The FQDN of the instance's VCF Operations, from the SDDC Manager.
async fn discover(api: &dyn SignInApi) -> Option<String> {
    match api.sddc_get(SDDC_9).await {
        Ok(v) => return fqdn_9(&v),
        Err(e) if matches!(e.status.as_u16(), 404 | 405) => {}
        Err(e) => {
            tracing::warn!(error = %e.message, "finding VCF Operations failed");
            return None;
        }
    }
    match api.sddc_get(SDDC_5).await {
        Ok(v) => fqdn_5(&v),
        Err(e) => {
            if e.status.as_u16() != 404 {
                tracing::warn!(error = %e.message, "finding VCF Operations failed");
            }
            None
        }
    }
}

fn status(s: reqwest::StatusCode) -> StatusCode {
    StatusCode::from_u16(s.as_u16()).unwrap_or(StatusCode::BAD_GATEWAY)
}

/// A Suite API call with this session's token. Service accounts sign in again once when the
/// token ended; changes are audited.
async fn call(
    ext: &VcfOperations,
    ctx: &VmwareContext,
    method: Method,
    path: &str,
    body: Option<Value>,
    change: bool,
) -> Result<Value, ApiError> {
    let state: OpsState = ctx
        .state()
        .and_then(|v| serde_json::from_value(v).ok())
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "this cloud has no VCF Operations"))?;
    let mut session = state.session.clone().ok_or_else(|| {
        ApiError::new(
            StatusCode::BAD_GATEWAY,
            format!(
                "not signed in to VCF Operations {}: {}",
                state.fqdn,
                state.error.as_deref().unwrap_or("unknown error")
            ),
        )
    })?;
    let set = ext.settings(&ctx.cloud_id);
    // A service account sees and changes everything, and VCF Operations can't check the
    // user then: only the cloud's admins (vCenter / SDDC Manager role) use it.
    if set.auth == Auth::Service && !ctx.is_admin() {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "VCF Operations is used through a service account here: only admins of this cloud can use it",
        ));
    }
    let client = Ops::new(ctx.http(), &state.url);
    let target = format!("/suite-api/api/{path}");
    let verb = reqwest::Method::from_bytes(method.as_str().as_bytes())
        .map_err(|_| ApiError::new(StatusCode::METHOD_NOT_ALLOWED, "method not allowed"))?;
    let mut answer = client
        .send(&session, verb.clone(), &target, body.clone())
        .await;
    if matches!(answer, Err(OpsError::Unauthorized(_))) && set.auth == Auth::Service {
        let pass = set
            .password()
            .map_err(|m| ApiError::new(StatusCode::BAD_GATEWAY, m))?;
        session = client
            .login(
                set.user.as_deref().unwrap_or_default(),
                &pass,
                set.auth_source.as_deref(),
            )
            .await
            .map_err(|e| ApiError::new(StatusCode::BAD_GATEWAY, e.to_string()))?;
        ctx.set_state(
            serde_json::to_value(OpsState {
                session: Some(session.clone()),
                error: None,
                ..state.clone()
            })
            .unwrap_or_default(),
        )
        .await?;
        answer = client.send(&session, verb, &target, body).await;
    }
    let result = answer.map_err(|e| match e {
        // Never the cloud's sign-out (401): at most the token ended.
        OpsError::Unauthorized(_) => ApiError::new(
            StatusCode::FORBIDDEN,
            format!(
                "VCF Operations {} refused: {e} (if Rassvet's token ended, sign out and in again)",
                state.fqdn
            ),
        ),
        other => ApiError::new(
            other.status().map_or(StatusCode::BAD_GATEWAY, status),
            other.to_string(),
        ),
    });
    if change {
        let what = format!("VCF Operations {} {target}", state.fqdn);
        ctx.audit(&method, &what, result.as_ref().map(|(s, _)| status(*s)));
    }
    result.map(|(_, v)| v)
}

fn bad(msg: &str) -> ApiError {
    ApiError::new(StatusCode::BAD_REQUEST, msg)
}

fn check_id(id: &str) -> Result<(), ApiError> {
    if valid_id(id) && id.len() <= 128 {
        Ok(())
    } else {
        Err(bad("invalid id"))
    }
}

#[derive(Serialize)]
struct Info {
    present: bool,
    fqdn: Option<String>,
    connected: bool,
    error: Option<String>,
    auth: &'static str,
}

async fn info(State(ext): State<VcfOperations>, ctx: VmwareContext) -> Json<Info> {
    let st: Option<OpsState> = ctx.state().and_then(|v| serde_json::from_value(v).ok());
    Json(Info {
        present: st.is_some(),
        fqdn: st.as_ref().map(|s| s.fqdn.clone()),
        connected: st.as_ref().is_some_and(|s| s.session.is_some()),
        error: st.and_then(|s| s.error),
        auth: match ext.settings(&ctx.cloud_id).auth {
            Auth::User => "user",
            Auth::Service => "service",
        },
    })
}

const LEVELS: &[&str] = &["CRITICAL", "IMMEDIATE", "WARNING", "INFORMATION"];
const HEALTH: &[&str] = &["RED", "ORANGE", "YELLOW", "GREEN", "GREY"];

#[derive(Deserialize)]
struct AlertsQuery {
    #[serde(default)]
    active: Option<bool>,
    #[serde(default)]
    level: Option<String>,
}

/// Names of resources by id (`resources?resourceId=...`), 50 per call, at most 1000.
async fn names(
    ext: &VcfOperations,
    ctx: &VmwareContext,
    ids: Vec<String>,
) -> serde_json::Map<String, Value> {
    let mut uniq = ids;
    uniq.sort();
    uniq.dedup();
    uniq.retain(|i| valid_id(i));
    let mut out = serde_json::Map::new();
    for chunk in uniq.chunks(50).take(20) {
        let q = chunk
            .iter()
            .map(|i| format!("resourceId={i}"))
            .collect::<Vec<_>>()
            .join("&");
        let Ok(v) = call(
            ext,
            ctx,
            Method::GET,
            &format!("resources?{q}&pageSize=50"),
            None,
            false,
        )
        .await
        else {
            break;
        };
        for r in v["resourceList"].as_array().into_iter().flatten() {
            if let (Some(id), Some(n)) =
                (r["identifier"].as_str(), r["resourceKey"]["name"].as_str())
            {
                out.insert(id.to_owned(), n.into());
            }
        }
    }
    out
}

async fn alerts(
    State(ext): State<VcfOperations>,
    ctx: VmwareContext,
    Query(q): Query<AlertsQuery>,
) -> Result<Json<Value>, ApiError> {
    let mut body = json!({ "activeOnly": q.active.unwrap_or(true) });
    if let Some(l) = q.level.filter(|l| !l.is_empty()) {
        if !LEVELS.contains(&l.as_str()) {
            return Err(bad("unknown criticality"));
        }
        body["alertCriticality"] = json!([l]);
    }
    let v = call(
        &ext,
        &ctx,
        Method::POST,
        "alerts/query?page=0&pageSize=1000",
        Some(body),
        false,
    )
    .await?;
    let list = v["alerts"].as_array().cloned().unwrap_or_default();
    let ids = list
        .iter()
        .filter_map(|a| a["resourceId"].as_str().map(str::to_owned))
        .collect();
    let names = names(&ext, &ctx, ids).await;
    let total = v["pageInfo"]["totalCount"]
        .as_u64()
        .unwrap_or(list.len() as u64);
    Ok(Json(
        json!({ "alerts": list, "names": names, "total": total }),
    ))
}

#[derive(Deserialize)]
struct DetailQuery {
    definition: Option<String>,
}

/// One symptom condition as text: `key operator value`, a message, or its id.
fn condition_text(c: &Value) -> String {
    let x = &c["condition"];
    if let Some(m) = non_empty(&x["message"]) {
        return m;
    }
    let parts: Vec<String> = [
        non_empty(&x["key"])
            .or_else(|| non_empty(&x["faultKey"]))
            .or_else(|| non_empty(&x["eventType"])),
        non_empty(&x["operator"]),
        non_empty(&x["value"]),
    ]
    .into_iter()
    .flatten()
    .collect();
    if parts.is_empty() {
        non_empty(&c["id"]).unwrap_or_else(|| "—".into())
    } else {
        parts.join(" ")
    }
}

async fn detail(
    State(ext): State<VcfOperations>,
    ctx: VmwareContext,
    Path(id): Path<String>,
    Query(q): Query<DetailQuery>,
) -> Result<Json<Value>, ApiError> {
    check_id(&id)?;
    let sym = call(
        &ext,
        &ctx,
        Method::GET,
        &format!("alerts/contributingsymptoms?id={id}"),
        None,
        false,
    )
    .await?;
    let conditions: Vec<Value> = sym["contributingSymptoms"]
        .as_array()
        .into_iter()
        .flatten()
        .flat_map(|s| {
            s["contributingSymptoms"]["contributingSymptoms"]
                .as_array()
                .cloned()
                .unwrap_or_default()
        })
        .flat_map(|s| s["alertConditions"].as_array().cloned().unwrap_or_default())
        .map(|c| json!({ "text": condition_text(&c), "severity": c["severity"] }))
        .collect();
    let mut description = Value::Null;
    let mut recommendations = vec![];
    if let Some(def) = q.definition.filter(|d| !d.is_empty()) {
        check_id(&def)?;
        let d = call(
            &ext,
            &ctx,
            Method::GET,
            &format!("alertdefinitions/{def}"),
            None,
            false,
        )
        .await?;
        description = d["description"].clone();
        let mut pri: Vec<(String, i64)> = d["states"]
            .as_array()
            .into_iter()
            .flatten()
            .flat_map(|s| {
                s["recommendationPriorityMap"]
                    .as_object()
                    .cloned()
                    .unwrap_or_default()
            })
            .map(|(k, v)| (k, v.as_i64().unwrap_or(99)))
            .filter(|(k, _)| valid_id(k))
            .collect();
        pri.sort_by_key(|(_, p)| *p);
        pri.dedup_by(|a, b| a.0 == b.0);
        pri.truncate(50);
        if !pri.is_empty() {
            let q = pri
                .iter()
                .map(|(k, _)| format!("id={k}"))
                .collect::<Vec<_>>()
                .join("&");
            let r = call(
                &ext,
                &ctx,
                Method::GET,
                &format!("recommendations?{q}"),
                None,
                false,
            )
            .await?;
            let by: HashMap<String, Value> = r["recommendations"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|x| Some((x["id"].as_str()?.to_owned(), x["description"].clone())))
                .collect();
            recommendations = pri
                .iter()
                .filter_map(|(k, _)| by.get(k).map(|d| json!({ "id": k, "description": d })))
                .collect();
        }
    }
    Ok(Json(
        json!({ "description": description, "conditions": conditions, "recommendations": recommendations }),
    ))
}

#[derive(Deserialize)]
struct ActionBody {
    action: String,
    minutes: Option<u32>,
}

/// The Suite API query of an alert action, or why it is refused.
fn action_query(b: &ActionBody) -> Result<String, ApiError> {
    match b.action.as_str() {
        "suspend" => match b.minutes {
            Some(m @ 1..=525_600) => Ok(format!("action=suspend&minutes={m}")),
            _ => Err(bad("minutes must be 1 to 525600")),
        },
        a @ ("cancel" | "takeownership" | "releaseownership") => Ok(format!("action={a}")),
        _ => Err(bad("unknown alert action")),
    }
}

async fn action(
    State(ext): State<VcfOperations>,
    ctx: VmwareContext,
    Path(id): Path<String>,
    Json(b): Json<ActionBody>,
) -> Result<Json<Value>, ApiError> {
    check_id(&id)?;
    let q = action_query(&b)?;
    call(
        &ext,
        &ctx,
        Method::POST,
        &format!("alerts?{q}"),
        Some(json!({ "uuids": [id] })),
        true,
    )
    .await?;
    Ok(Json(json!({})))
}

async fn notes(
    State(ext): State<VcfOperations>,
    ctx: VmwareContext,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    check_id(&id)?;
    let v = call(
        &ext,
        &ctx,
        Method::GET,
        &format!("alerts/{id}/notes"),
        None,
        false,
    )
    .await?;
    Ok(Json(
        json!({ "notes": v["alertNotes"].as_array().cloned().unwrap_or_default() }),
    ))
}

#[derive(Deserialize)]
struct NoteBody {
    content: String,
}

async fn add_note(
    State(ext): State<VcfOperations>,
    ctx: VmwareContext,
    Path(id): Path<String>,
    Json(b): Json<NoteBody>,
) -> Result<Json<Value>, ApiError> {
    check_id(&id)?;
    let text = b.content.trim();
    if text.is_empty() || text.chars().count() > 4000 {
        return Err(bad("a note has 1 to 4000 characters"));
    }
    let v = call(
        &ext,
        &ctx,
        Method::POST,
        &format!("alerts/{id}/notes"),
        Some(json!({ "content": text })),
        true,
    )
    .await?;
    Ok(Json(v))
}

async fn delete_note(
    State(ext): State<VcfOperations>,
    ctx: VmwareContext,
    Path((id, note)): Path<(String, String)>,
) -> Result<Json<Value>, ApiError> {
    check_id(&id)?;
    check_id(&note)?;
    call(
        &ext,
        &ctx,
        Method::DELETE,
        &format!("alerts/{id}/notes/{note}"),
        None,
        true,
    )
    .await?;
    Ok(Json(json!({})))
}

#[derive(Deserialize)]
struct ResourcesQuery {
    health: Option<String>,
}

/// The `resourceHealth` filter of a health choice: `attention` (red, orange, yellow), one
/// colour, or `all`.
fn health_filter(h: Option<&str>) -> Result<Vec<&'static str>, ApiError> {
    match h.unwrap_or("attention") {
        "attention" => Ok(vec!["RED", "ORANGE", "YELLOW"]),
        "all" => Ok(vec![]),
        x => HEALTH
            .iter()
            .find(|c| **c == x)
            .map(|c| vec![*c])
            .ok_or_else(|| bad("unknown health")),
    }
}

async fn resources(
    State(ext): State<VcfOperations>,
    ctx: VmwareContext,
    Query(q): Query<ResourcesQuery>,
) -> Result<Json<Value>, ApiError> {
    let filter: String = health_filter(q.health.as_deref())?
        .iter()
        .map(|h| format!("resourceHealth={h}&"))
        .collect();
    let v = call(
        &ext,
        &ctx,
        Method::GET,
        &format!("resources?{filter}page=0&pageSize=1000"),
        None,
        false,
    )
    .await?;
    let list = v["resourceList"].as_array().cloned().unwrap_or_default();
    let total = v["pageInfo"]["totalCount"]
        .as_u64()
        .unwrap_or(list.len() as u64);
    Ok(Json(json!({ "resources": list, "total": total })))
}

impl Extension for VcfOperations {
    fn manifest(&self) -> Manifest {
        Manifest {
            id: ID,
            name: "VCF Operations",
            version: env!("CARGO_PKG_VERSION"),
            description: "Alerts and resource health from VCF Operations",
            service_types: &[],
        }
    }

    fn nav(&self) -> Vec<NavItem> {
        vec![NavItem {
            id: format!("{ID}.alerts"),
            group: "Operations".into(),
            label: "VCF Operations".into(),
            path: format!("/ext/{ID}/alerts"),
            icon: "gauge".into(),
            section: NavSection::Project,
            role: None,
        }]
    }

    fn router(&self) -> Router {
        Router::new()
            .route("/info", get(info))
            .route("/alerts", get(alerts))
            .route("/alerts/{id}/detail", get(detail))
            .route("/alerts/{id}/actions", post(action))
            .route("/alerts/{id}/notes", get(notes).post(add_note))
            .route("/alerts/{id}/notes/{note}", delete(delete_note))
            .route("/resources", get(resources))
            .with_state(self.clone())
    }

    fn target(&self) -> Target {
        Target::Vmware
    }

    fn is_available_on_vmware(&self, cloud_id: &str, platform: &str) -> bool {
        let s = self.settings(cloud_id);
        s.enabled && (platform == "vcf" || s.url.is_some())
    }

    fn sddc_paths(&self) -> &'static [&'static str] {
        &[SDDC_9, SDDC_5]
    }

    fn vmware_sign_in<'a>(&'a self, s: SignIn<'a>) -> BoxFuture<'a, Option<Value>> {
        Box::pin(self.sign_in(s))
    }

    fn vmware_sign_out<'a>(&'a self, http: reqwest::Client, state: Value) -> BoxFuture<'a, ()> {
        Box::pin(async move {
            if let Ok(OpsState {
                url,
                session: Some(s),
                ..
            }) = serde_json::from_value::<OpsState>(state)
            {
                Ops::new(http, &url).logout(&s).await;
            }
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings() {
        let s = Settings::parse(
            "vcf",
            toml::toml! { url = "https://ops.example.com" }.into(),
        )
        .unwrap();
        assert_eq!(s.url.as_deref(), Some("https://ops.example.com"));
        assert!(s.enabled && s.auth == Auth::User);
        assert!(Settings::parse("vcf", toml::toml! { url = "ftp://x" }.into()).is_err());
        assert!(Settings::parse("vcf", toml::toml! { auth = "service" }.into()).is_err());
        assert!(Settings::parse("vcf", toml::toml! { other = 1 }.into()).is_err());
        let e = VcfOperations::from_settings(vec![(
            "vc".into(),
            toml::toml! { enabled = false }.into(),
        )])
        .unwrap();
        assert!(!e.is_available_on_vmware("vc", "vcf"));
        assert!(e.is_available_on_vmware("other", "vcf"));
        assert!(!e.is_available_on_vmware("other", "vcenter"));
    }

    #[test]
    fn discovery_answers() {
        let v9 = json!({"vcfOperations": {"loadBalancerFqdn": "", "nodes": [{"fqdn": "ops-a.example.com"}]}});
        assert_eq!(fqdn_9(&v9).as_deref(), Some("ops-a.example.com"));
        let v5 = json!({"elements": [{"loadBalancerFqdn": "ops.example.com", "nodes": []}]});
        assert_eq!(fqdn_5(&v5).as_deref(), Some("ops.example.com"));
        assert_eq!(fqdn_5(&json!({"elements": []})), None);
    }

    #[test]
    fn actions_and_filters() {
        let a = |action: &str, minutes| {
            action_query(&ActionBody {
                action: action.into(),
                minutes,
            })
        };
        assert_eq!(a("suspend", Some(30)).unwrap(), "action=suspend&minutes=30");
        assert!(a("suspend", None).is_err());
        assert!(a("suspend", Some(0)).is_err());
        assert_eq!(a("cancel", None).unwrap(), "action=cancel");
        assert!(a("assignownership", None).is_err());
        assert!(a("cancel&x=1", None).is_err());
        assert_eq!(
            health_filter(None).unwrap(),
            vec!["RED", "ORANGE", "YELLOW"]
        );
        assert!(health_filter(Some("all")).unwrap().is_empty());
        assert!(health_filter(Some("BLUE")).is_err());
        assert!(check_id("a-1").is_ok() && check_id("../x").is_err() && check_id("a&b").is_err());
    }

    #[test]
    fn conditions() {
        let c = json!({"id": "c1", "condition": {"key": "cpu|contention", "operator": "GT", "value": "10"}});
        assert_eq!(condition_text(&c), "cpu|contention GT 10");
        assert_eq!(condition_text(&json!({"id": "c2", "condition": {}})), "c2");
    }
}
