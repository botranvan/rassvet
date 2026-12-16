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

use axum::{
    Extension, Json, Router,
    extract::{Path, State},
    http::{Method, StatusCode},
    routing::post,
};
use rand::{Rng, seq::SliceRandom};
use rassvet_ext_api::ApiError;
use serde_json::{Map, Value};

use super::{audit, vcf};
use crate::{
    api::{SelectedCloud, SessionId},
    session::CloudLogin,
    state::{AppState, Client},
};

pub fn router() -> Router<AppState> {
    Router::new()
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
}
