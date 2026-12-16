//! SDDC Manager creates that carry passwords, so they don't go through the plain gateway
//! (`/api/platform/vcf/{*path}`):
//!
//! * `POST /api/platform/vcf-ops/domains/validations`, `POST …/domains` (`DomainCreationSpec`)
//! * `POST /api/platform/vcf-ops/edge-clusters/validations`, `POST …/edge-clusters`
//!   (`EdgeClusterCreationSpec`)
//!
//! The browser sends the spec without passwords; any password it holds is removed (except a
//! BGP peer's, which only the user knows). The server fills in the passwords of the new
//! appliances (vCenter root, NSX Manager admin and audit, edge node root / admin / audit)
//! with random ones that meet the VCF password rules. They are never sent back: SDDC Manager
//! keeps them (Security → Password management), where they can be looked up or rotated.
//! The spec bodies are not logged; the audit line names the operation and the new object.
//!
//! Passwords of the managed accounts (`/v1/credentials` answers them):
//!
//! * `GET  /api/platform/vcf-ops/credentials` (`?resourceType=&domainName=&resourceName=`),
//!   `GET …/credentials/tasks`, `GET …/credentials/tasks/{id}`: every password removed
//! * `POST /api/platform/vcf-ops/credentials/rotate` `{elements}`: `ROTATE` (SDDC Manager picks
//!   the new passwords); no other operation, so no password is ever sent from the browser
//! * `POST /api/platform/vcf-ops/credentials/auto-rotate` `{elements, enabled, frequencyInDays}`

use axum::{
    Extension, Json, Router,
    extract::{Path, State},
    http::{Method, StatusCode},
    routing::{get, post},
};
use rand::{Rng, seq::SliceRandom};
use rassvet_ext_api::ApiError;
use serde::Deserialize;
use serde_json::{Map, Value, json};

use super::{audit, vcf};
use crate::{
    api::{SelectedCloud, SessionId},
    session::CloudLogin,
    state::{AppState, Client},
};

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/credentials", get(credentials))
        .route("/credentials/tasks", get(credential_tasks))
        .route("/credentials/tasks/{id}", get(credential_task))
        .route("/credentials/rotate", post(rotate))
        .route("/credentials/auto-rotate", post(auto_rotate))
        .route("/health-summary/{id}/data", get(health_data))
        .route("/{kind}/validations", post(validate))
        .route("/{kind}", post(create))
}

/// Largest spec accepted from the browser (domain specs with many hosts stay far below).
const MAX_SPEC: usize = 256 * 1024;

/// Keys whose values the browser may set although they look like secrets.
const USER_SECRETS: [&str; 1] = ["bgpPeerPassword"];

const LOWER: &[u8] = b"abcdefghijkmnopqrstuvwxyz";
const UPPER: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZ";
const DIGIT: &[u8] = b"23456789";
/// Special characters every VCF component accepts in passwords.
const SPECIAL: &[u8] = b"!@#$%^*";

/// A random 16-character password with at least two of each character class (the VCF rules
/// for vCenter, NSX and edge passwords: 12–20 characters, upper, lower, digit, special).
pub fn generate_password() -> String {
    let mut rng = rand::rng();
    let mut out: Vec<u8> = Vec::with_capacity(16);
    for set in [LOWER, UPPER, DIGIT, SPECIAL] {
        for _ in 0..2 {
            out.push(set[rng.random_range(0..set.len())]);
        }
    }
    let all: Vec<u8> = [LOWER, UPPER, DIGIT, SPECIAL].concat();
    while out.len() < 16 {
        out.push(all[rng.random_range(0..all.len())]);
    }
    out.shuffle(&mut rng);
    // Start with a letter: some appliances refuse a leading special character.
    if !out[0].is_ascii_alphabetic() {
        let i = out.iter().position(u8::is_ascii_alphabetic).unwrap_or(0);
        out.swap(0, i);
    }
    String::from_utf8(out).unwrap_or_default()
}

/// Removes every key that looks like a secret (`*password*`, `*secret*`), except
/// [`USER_SECRETS`], at any depth.
fn strip_secrets(v: &mut Value) {
    match v {
        Value::Object(m) => {
            m.retain(|k, _| {
                let l = k.to_ascii_lowercase();
                USER_SECRETS.contains(&k.as_str())
                    || !(l.contains("password") || l.contains("secret"))
            });
            for x in m.values_mut() {
                strip_secrets(x);
            }
        }
        Value::Array(a) => a.iter_mut().for_each(strip_secrets),
        _ => {}
    }
}

fn obj<'a>(v: &'a mut Value, key: &str) -> Result<&'a mut Map<String, Value>, ApiError> {
    v.get_mut(key)
        .and_then(Value::as_object_mut)
        .ok_or_else(|| ApiError::new(StatusCode::BAD_REQUEST, format!("{key} is missing")))
}

fn text<'a>(v: &'a Value, key: &str) -> Result<&'a str, ApiError> {
    v.get(key)
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| ApiError::new(StatusCode::BAD_REQUEST, format!("{key} is missing")))
}

/// Checks the spec's shape, removes browser-sent secrets, fills in generated passwords and
/// returns the SDDC Manager path plus a name for the audit line.
fn prepare(kind: &str, spec: &mut Value) -> Result<(&'static str, String), ApiError> {
    if !spec.is_object() {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "the spec must be a JSON object",
        ));
    }
    strip_secrets(spec);
    match kind {
        "domains" => {
            let name = text(spec, "domainName")?.to_owned();
            obj(spec, "vcenterSpec")?.insert("rootPassword".into(), generate_password().into());
            let nsx = obj(spec, "nsxTSpec")?;
            nsx.insert("nsxManagerAdminPassword".into(), generate_password().into());
            nsx.insert("nsxManagerAuditPassword".into(), generate_password().into());
            obj(spec, "computeSpec")?;
            Ok(("/v1/domains", format!("workload domain {name:?}")))
        }
        "edge-clusters" => {
            let name = text(spec, "edgeClusterName")?.to_owned();
            let m = spec.as_object_mut().expect("checked above");
            for k in ["edgeRootPassword", "edgeAdminPassword", "edgeAuditPassword"] {
                m.insert(k.into(), generate_password().into());
            }
            if !spec
                .get("edgeNodeSpecs")
                .and_then(Value::as_array)
                .is_some_and(|a| !a.is_empty())
            {
                return Err(ApiError::new(
                    StatusCode::BAD_REQUEST,
                    "edgeNodeSpecs is missing",
                ));
            }
            Ok(("/v1/edge-clusters", format!("edge cluster {name:?}")))
        }
        _ => Err(ApiError::new(StatusCode::NOT_FOUND, "not found")),
    }
}

async fn forward(
    st: AppState,
    sid_ext: Option<Extension<SessionId>>,
    selected: Option<Extension<SelectedCloud>>,
    kind: String,
    validate: bool,
    body: axum::body::Bytes,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    if body.len() > MAX_SPEC {
        return Err(ApiError::new(
            StatusCode::PAYLOAD_TOO_LARGE,
            "the spec is too large",
        ));
    }
    let mut spec: Value = serde_json::from_slice(&body)
        .map_err(|e| ApiError::new(StatusCode::BAD_REQUEST, format!("invalid JSON body: {e}")))?;
    let (path, what) = prepare(&kind, &mut spec)?;
    let (sid, cloud_id, cloud, login) = super::resolve(&st, sid_ext, selected).await?;
    let (Client::Vcf(c), CloudLogin::Vcf(l)) = (&cloud.client, &login) else {
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            "this is not a VMware Cloud Foundation cloud",
        ));
    };
    let target = if validate {
        format!("{path}/validations")
    } else {
        path.to_owned()
    };
    let result = async {
        let t = vcf::access(&st, &sid, &cloud_id, c, l).await?;
        let (status, value) = c
            .send(&t, reqwest::Method::POST, &target, Some(spec))
            .await
            .map_err(vcf::err)?;
        let status = StatusCode::from_u16(status.as_u16()).unwrap_or(StatusCode::OK);
        Ok((status, Json(value)))
    }
    .await;
    let shown = format!(
        "SDDC Manager {target} ({}{what}, generated passwords)",
        if validate { "validate " } else { "create " }
    );
    // A validation changes nothing, but it is logged too: it shows who prepared what.
    audit(&cloud_id, &l.user, &Method::POST, &shown, &result);
    super::signed_out_on_401(&st, &sid, &cloud_id, &cloud, result).await
}

async fn validate(
    State(st): State<AppState>,
    sid_ext: Option<Extension<SessionId>>,
    selected: Option<Extension<SelectedCloud>>,
    Path(kind): Path<String>,
    body: axum::body::Bytes,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    forward(st, sid_ext, selected, kind, true, body).await
}

async fn create(
    State(st): State<AppState>,
    sid_ext: Option<Extension<SessionId>>,
    selected: Option<Extension<SelectedCloud>>,
    Path(kind): Path<String>,
    body: axum::body::Bytes,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    forward(st, sid_ext, selected, kind, false, body).await
}

// ------------------------------------------------------------------ credentials

/// Removes every key that holds a secret, at any depth (credentials, rotation subtasks).
fn drop_secrets(v: &mut Value) {
    match v {
        Value::Object(m) => {
            m.retain(|k, _| {
                let l = k.to_ascii_lowercase();
                !(l.contains("password") || l.contains("secret") || l == "apikey")
            });
            m.values_mut().for_each(drop_secrets);
        }
        Value::Array(a) => a.iter_mut().for_each(drop_secrets),
        _ => {}
    }
}

/// An SDDC Manager call on behalf of the session, answered without secrets, audited when
/// `audit_as` is given.
async fn call(
    st: &AppState,
    sid_ext: Option<Extension<SessionId>>,
    selected: Option<Extension<SelectedCloud>>,
    method: reqwest::Method,
    target: String,
    body: Option<Value>,
    audit_as: Option<String>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let (sid, cloud_id, cloud, login) = super::resolve(st, sid_ext, selected).await?;
    let (Client::Vcf(c), CloudLogin::Vcf(l)) = (&cloud.client, &login) else {
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            "this is not a VMware Cloud Foundation cloud",
        ));
    };
    let verb = Method::from_bytes(method.as_str().as_bytes()).unwrap_or(Method::GET);
    let result = async {
        let t = vcf::access(st, &sid, &cloud_id, c, l).await?;
        let (status, mut value) = c.send(&t, method, &target, body).await.map_err(vcf::err)?;
        drop_secrets(&mut value);
        let status = StatusCode::from_u16(status.as_u16()).unwrap_or(StatusCode::OK);
        Ok((status, Json(value)))
    }
    .await;
    if let Some(what) = audit_as {
        audit(&cloud_id, &l.user, &verb, &what, &result);
    }
    super::signed_out_on_401(st, &sid, &cloud_id, &cloud, result).await
}

#[derive(Deserialize)]
pub struct CredentialQuery {
    #[serde(rename = "resourceType")]
    resource_type: Option<String>,
    #[serde(rename = "domainName")]
    domain_name: Option<String>,
    #[serde(rename = "resourceName")]
    resource_name: Option<String>,
    #[serde(rename = "pageNumber")]
    page_number: Option<u32>,
    #[serde(rename = "pageSize")]
    page_size: Option<u32>,
}

fn word_ok(v: &str) -> bool {
    (1..=64).contains(&v.len()) && v.bytes().all(|b| b.is_ascii_uppercase() || b == b'_')
}

fn name_ok(v: &str) -> bool {
    (1..=255).contains(&v.len())
        && v.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_.@:".contains(&b))
}

async fn credentials(
    State(st): State<AppState>,
    sid_ext: Option<Extension<SessionId>>,
    selected: Option<Extension<SelectedCloud>>,
    axum::extract::Query(q): axum::extract::Query<CredentialQuery>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    // Built in its own scope: the serializer is not `Send`, so it must not live across an await.
    let target = {
        let mut qs = url::form_urlencoded::Serializer::new(String::new());
        if let Some(t) = q.resource_type.filter(|t| !t.is_empty()) {
            if !word_ok(&t) {
                return Err(ApiError::new(
                    StatusCode::BAD_REQUEST,
                    "invalid resourceType",
                ));
            }
            qs.append_pair("resourceType", &t);
        }
        for (k, v) in [
            ("domainName", q.domain_name),
            ("resourceName", q.resource_name),
        ] {
            if let Some(v) = v.filter(|v| !v.is_empty()) {
                if !name_ok(&v) {
                    return Err(ApiError::new(
                        StatusCode::BAD_REQUEST,
                        format!("invalid {k}"),
                    ));
                }
                qs.append_pair(k, &v);
            }
        }
        qs.append_pair(
            "pageNumber",
            &q.page_number.unwrap_or(0).min(10_000).to_string(),
        );
        qs.append_pair(
            "pageSize",
            &q.page_size.unwrap_or(500).clamp(1, 1000).to_string(),
        );
        format!("/v1/credentials?{}", qs.finish())
    };
    call(
        &st,
        sid_ext,
        selected,
        reqwest::Method::GET,
        target,
        None,
        None,
    )
    .await
}

async fn credential_tasks(
    State(st): State<AppState>,
    sid_ext: Option<Extension<SessionId>>,
    selected: Option<Extension<SelectedCloud>>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let target = "/v1/credentials/tasks".to_owned();
    call(
        &st,
        sid_ext,
        selected,
        reqwest::Method::GET,
        target,
        None,
        None,
    )
    .await
}

async fn credential_task(
    State(st): State<AppState>,
    sid_ext: Option<Extension<SessionId>>,
    selected: Option<Extension<SelectedCloud>>,
    Path(id): Path<String>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    if !(1..=80).contains(&id.len()) || !id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
    {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "invalid task id"));
    }
    let target = format!("/v1/credentials/tasks/{id}");
    call(
        &st,
        sid_ext,
        selected,
        reqwest::Method::GET,
        target,
        None,
        None,
    )
    .await
}

#[derive(Deserialize)]
pub struct Account {
    #[serde(rename = "credentialType")]
    credential_type: String,
    username: String,
}

#[derive(Deserialize)]
pub struct Resource {
    #[serde(rename = "resourceName")]
    resource_name: String,
    #[serde(rename = "resourceType")]
    resource_type: String,
    credentials: Vec<Account>,
}

/// The `elements` of a credentials change, rebuilt from checked fields only (no password can
/// pass), and a short list of the accounts for the audit line.
fn elements(list: Vec<Resource>) -> Result<(Value, String), ApiError> {
    let bad = |m: &str| ApiError::new(StatusCode::BAD_REQUEST, m.to_owned());
    if list.is_empty() || list.len() > 200 {
        return Err(bad("choose 1 to 200 resources"));
    }
    let mut shown = Vec::new();
    let mut out = Vec::new();
    for r in list {
        if !name_ok(&r.resource_name) || !word_ok(&r.resource_type) {
            return Err(bad("invalid resource"));
        }
        if r.credentials.is_empty() || r.credentials.len() > 20 {
            return Err(bad("choose 1 to 20 accounts per resource"));
        }
        let mut creds = Vec::new();
        for a in r.credentials {
            if !word_ok(&a.credential_type) || !name_ok(&a.username) {
                return Err(bad("invalid account"));
            }
            shown.push(format!("{}:{}", r.resource_name, a.username));
            creds.push(json!({"credentialType": a.credential_type, "username": a.username}));
        }
        out.push(json!({
            "resourceName": r.resource_name,
            "resourceType": r.resource_type,
            "credentials": creds,
        }));
    }
    let mut s = shown.join(", ");
    if s.len() > 300 {
        s.truncate(300);
        s.push('…');
    }
    Ok((Value::Array(out), s))
}

#[derive(Deserialize)]
pub struct Rotate {
    elements: Vec<Resource>,
}

async fn rotate(
    State(st): State<AppState>,
    sid_ext: Option<Extension<SessionId>>,
    selected: Option<Extension<SelectedCloud>>,
    Json(b): Json<Rotate>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let (els, shown) = elements(b.elements)?;
    let body = json!({"operationType": "ROTATE", "elements": els});
    let what = format!("SDDC Manager /v1/credentials ROTATE {shown}");
    call(
        &st,
        sid_ext,
        selected,
        reqwest::Method::PATCH,
        "/v1/credentials".into(),
        Some(body),
        Some(what),
    )
    .await
}

#[derive(Deserialize)]
pub struct AutoRotate {
    elements: Vec<Resource>,
    enabled: bool,
    #[serde(rename = "frequencyInDays")]
    frequency_in_days: Option<u32>,
}

async fn auto_rotate(
    State(st): State<AppState>,
    sid_ext: Option<Extension<SessionId>>,
    selected: Option<Extension<SelectedCloud>>,
    Json(b): Json<AutoRotate>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let (els, shown) = elements(b.elements)?;
    let policy = if b.enabled {
        let days = b
            .frequency_in_days
            .filter(|d| (1..=365).contains(d))
            .ok_or_else(|| {
                ApiError::new(StatusCode::BAD_REQUEST, "frequencyInDays must be 1 to 365")
            })?;
        json!({"enableAutoRotatePolicy": true, "frequencyInDays": days})
    } else {
        json!({"enableAutoRotatePolicy": false})
    };
    let body = json!({"operationType": "UPDATE_AUTO_ROTATE_POLICY", "elements": els, "autoRotatePolicy": policy});
    let what = format!(
        "SDDC Manager /v1/credentials UPDATE_AUTO_ROTATE_POLICY {} {shown}",
        if b.enabled { "on" } else { "off" }
    );
    call(
        &st,
        sid_ext,
        selected,
        reqwest::Method::PATCH,
        "/v1/credentials".into(),
        Some(body),
        Some(what),
    )
    .await
}

/// Largest health summary bundle passed on to the browser.
const MAX_HEALTH_BUNDLE: usize = 128 << 20;

/// `GET /api/platform/vcf-ops/health-summary/{id}/data`: the tar.gz of a finished health
/// check (`GET /v1/system/health-summary/{id}/data`), as a download.
async fn health_data(
    State(st): State<AppState>,
    sid_ext: Option<Extension<SessionId>>,
    selected: Option<Extension<SelectedCloud>>,
    Path(id): Path<String>,
) -> Result<axum::response::Response, ApiError> {
    use axum::response::IntoResponse;
    if !(1..=64).contains(&id.len()) || !id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
    {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "invalid health summary id",
        ));
    }
    let (sid, cloud_id, cloud, login) = super::resolve(&st, sid_ext, selected).await?;
    let (Client::Vcf(c), CloudLogin::Vcf(l)) = (&cloud.client, &login) else {
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            "this is not a VMware Cloud Foundation cloud",
        ));
    };
    let result = async {
        let t = vcf::access(&st, &sid, &cloud_id, c, l).await?;
        c.download(
            &t,
            &format!("/v1/system/health-summary/{id}/data"),
            MAX_HEALTH_BUNDLE,
        )
        .await
        .map_err(vcf::err)
    }
    .await;
    let bytes = super::signed_out_on_401(&st, &sid, &cloud_id, &cloud, result).await?;
    Ok((
        [
            (
                axum::http::header::CONTENT_TYPE,
                "application/gzip".to_string(),
            ),
            (
                axum::http::header::CONTENT_DISPOSITION,
                format!("attachment; filename=\"health-summary-{id}.tar.gz\""),
            ),
        ],
        bytes,
    )
        .into_response())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn passwords_meet_the_rules() {
        for _ in 0..200 {
            let p = generate_password();
            assert_eq!(p.len(), 16);
            assert!(p.chars().next().unwrap().is_ascii_alphabetic());
            assert!(p.chars().filter(char::is_ascii_lowercase).count() >= 2);
            assert!(p.chars().filter(char::is_ascii_uppercase).count() >= 2);
            assert!(p.chars().filter(char::is_ascii_digit).count() >= 2);
            assert!(p.bytes().filter(|b| SPECIAL.contains(b)).count() >= 2);
        }
        assert_ne!(generate_password(), generate_password());
    }

    #[test]
    fn browser_secrets_are_replaced() {
        let mut s = json!({
            "domainName": "w02",
            "vcenterSpec": {"name": "vc", "rootPassword": "from-browser"},
            "nsxTSpec": {"nsxManagerAdminPassword": "x", "licenseKey": "k"},
            "computeSpec": {"clusterSpecs": [{"name": "c", "secretThing": 1}]}
        });
        let (path, what) = prepare("domains", &mut s).unwrap();
        assert_eq!(path, "/v1/domains");
        assert!(what.contains("w02"));
        let root = s["vcenterSpec"]["rootPassword"].as_str().unwrap();
        assert_ne!(root, "from-browser");
        assert_eq!(root.len(), 16);
        assert_eq!(s["nsxTSpec"]["licenseKey"], "k");
        assert!(
            s["computeSpec"]["clusterSpecs"][0]
                .get("secretThing")
                .is_none()
        );

        let mut e = json!({
            "edgeClusterName": "ec1",
            "edgeRootPassword": "mine",
            "edgeNodeSpecs": [{"uplinkNetwork": [{"bgpPeerPassword": "peer"}]}]
        });
        prepare("edge-clusters", &mut e).unwrap();
        assert_ne!(e["edgeRootPassword"], "mine");
        assert_eq!(
            e["edgeNodeSpecs"][0]["uplinkNetwork"][0]["bgpPeerPassword"],
            "peer"
        );

        assert!(prepare("domains", &mut json!({"domainName": "x"})).is_err());
        assert!(prepare("edge-clusters", &mut json!({"edgeClusterName": "x"})).is_err());
        assert!(prepare("credentials", &mut json!({})).is_err());
        assert!(prepare("domains", &mut json!([1])).is_err());
    }

    #[test]
    fn credential_changes_carry_no_password() {
        let list: Vec<Resource> = serde_json::from_value(json!([{
            "resourceName": "sfo-w01-vc01.sfo.rainpole.io", "resourceType": "VCENTER",
            "credentials": [{"credentialType": "SSH", "username": "root", "password": "x"}]
        }]))
        .unwrap();
        let (els, shown) = elements(list).unwrap();
        assert!(!els.to_string().contains("password"));
        assert!(shown.contains("root"));
        let bad: Vec<Resource> = serde_json::from_value(json!([{
            "resourceName": "a b", "resourceType": "VCENTER",
            "credentials": [{"credentialType": "SSH", "username": "root"}]
        }]))
        .unwrap();
        assert!(elements(bad).is_err());
        assert!(elements(vec![]).is_err());
        let mut v = json!({"elements": [{"username": "root", "password": "p", "resource": {"secretX": 1}}]});
        drop_secrets(&mut v);
        assert_eq!(
            v,
            json!({"elements": [{"username": "root", "resource": {}}]})
        );
    }
}
