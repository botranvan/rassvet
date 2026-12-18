//! Minimal VMware Cloud Foundation client: SDDC Manager public API (`/v1`).
//!
//! Sign-in: `POST /v1/tokens` with a vCenter SSO user (e.g. `administrator@vsphere.local`)
//! gives a short-lived access token (JWT, sent as `Authorization: Bearer`) and a refresh token
//! (`PATCH /v1/tokens/access-token/refresh`) that lasts much longer.

use base64::Engine;
use chrono::{DateTime, Duration, Utc};
use reqwest::{StatusCode, header};
use serde::{Deserialize, Serialize, de::DeserializeOwned};

pub type Result<T, E = Error> = std::result::Result<T, E>;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("transport error: {0}")]
    Http(#[from] reqwest::Error),

    /// The user name or password was refused, or the token is no longer valid.
    #[error("{0}")]
    Unauthorized(String),

    #[error("SDDC Manager API error {status}: {message}")]
    Api { status: StatusCode, message: String },

    #[error("invalid response: {0}")]
    InvalidResponse(String),
}

impl Error {
    pub fn status(&self) -> Option<StatusCode> {
        match self {
            Error::Unauthorized(_) => Some(StatusCode::UNAUTHORIZED),
            Error::Api { status, .. } => Some(*status),
            Error::Http(e) => e.status(),
            Error::InvalidResponse(_) => None,
        }
    }
}

/// SDDC Manager error bodies: `{"errorCode": "…", "message": "…", "remediationMessage": "…"}`.
async fn check(resp: reqwest::Response) -> Result<reqwest::Response> {
    let status = resp.status();
    if status.is_success() {
        return Ok(resp);
    }
    let body = read_text(resp, 64 * 1024).await.unwrap_or_default();
    let message = serde_json::from_str::<serde_json::Value>(&body)
        .ok()
        .and_then(|v| {
            v["message"]
                .as_str()
                .or_else(|| v["errorCode"].as_str())
                .map(str::to_owned)
        })
        .unwrap_or_else(|| {
            let t = body.trim();
            if t.is_empty() {
                status.canonical_reason().unwrap_or("error").to_owned()
            } else {
                t.chars().take(300).collect()
            }
        });
    Err(match status {
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN if message.is_empty() => {
            Error::Unauthorized("access denied".into())
        }
        StatusCode::UNAUTHORIZED => Error::Unauthorized(message),
        _ => Error::Api { status, message },
    })
}

/// Tokens of a signed-in SDDC Manager user. Holds secrets: keep it on the server.
#[derive(Clone, Serialize, Deserialize)]
pub struct Tokens {
    pub access_token: String,
    pub refresh_token: String,
    /// When the access token expires (from its JWT `exp`, else one hour after issue).
    pub access_expires_at: DateTime<Utc>,
}

// Written by hand so a debug print never shows the tokens.
impl std::fmt::Debug for Tokens {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Tokens")
            .field("access_token", &"(hidden)")
            .field("refresh_token", &"(hidden)")
            .field("access_expires_at", &self.access_expires_at)
            .finish()
    }
}

impl Tokens {
    /// Expired, or about to (a minute of margin for clock skew and slow calls).
    pub fn access_expired(&self) -> bool {
        self.access_expires_at - Duration::seconds(60) <= Utc::now()
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TokenPair {
    access_token: String,
    refresh_token: RefreshToken,
}

#[derive(Serialize, Deserialize)]
struct RefreshToken {
    id: String,
}

/// A page of SDDC Manager results.
#[derive(Debug, Deserialize)]
pub struct Page<T> {
    #[serde(default = "Vec::new")]
    pub elements: Vec<T>,
}

#[derive(Clone)]
pub struct Vcf {
    http: reqwest::Client,
    base: String,
}

impl Vcf {
    /// `url` is the SDDC Manager, e.g. `https://sddc-manager.example.com` (a trailing `/v1`
    /// is ignored).
    pub fn new(http: reqwest::Client, url: &str) -> Self {
        let mut base = url.trim().trim_end_matches('/').to_owned();
        if let Some(b) = base.strip_suffix("/v1") {
            base = b.to_owned();
        }
        Self { http, base }
    }

    pub fn base_url(&self) -> &str {
        &self.base
    }

    pub async fn login(&self, username: &str, password: &str) -> Result<Tokens> {
        let resp = self
            .http
            .post(format!("{}/v1/tokens", self.base))
            .json(&serde_json::json!({ "username": username, "password": password }))
            .send()
            .await?;
        let pair: TokenPair = read_json(check(resp).await?, "tokens").await?;
        Ok(Tokens {
            access_expires_at: jwt_expiry(&pair.access_token)
                .unwrap_or_else(|| Utc::now() + Duration::hours(1)),
            access_token: pair.access_token,
            refresh_token: pair.refresh_token.id,
        })
    }

    /// A new access token from the refresh token.
    pub async fn refresh(&self, t: &Tokens) -> Result<Tokens> {
        let resp = self
            .http
            .patch(format!("{}/v1/tokens/access-token/refresh", self.base))
            .json(&t.refresh_token)
            .send()
            .await?;
        let access: String = read_json(check(resp).await?, "refreshed token").await?;
        Ok(Tokens {
            access_expires_at: jwt_expiry(&access)
                .unwrap_or_else(|| Utc::now() + Duration::hours(1)),
            access_token: access,
            refresh_token: t.refresh_token.clone(),
        })
    }

    /// Invalidate the refresh token (best effort: the access token expires by itself).
    pub async fn logout(&self, t: &Tokens) -> Result<()> {
        let resp = self
            .http
            .delete(format!("{}/v1/tokens/refresh-token", self.base))
            .bearer_auth(&t.access_token)
            .json(&RefreshToken {
                id: t.refresh_token.clone(),
            })
            .send()
            .await?;
        check(resp).await.map(|_| ())
    }

    pub async fn get<T: DeserializeOwned>(&self, t: &Tokens, path: &str) -> Result<T> {
        let resp = self
            .http
            .get(format!("{}{path}", self.base))
            .bearer_auth(&t.access_token)
            .header(header::ACCEPT, "application/json")
            .send()
            .await?;
        read_json(check(resp).await?, path).await
    }

    /// Any call to the SDDC Manager API (`path` includes `/v1` and the query string). The
    /// answer's body is returned as JSON (`null` when empty); errors are mapped as usual.
    pub async fn send(
        &self,
        t: &Tokens,
        method: reqwest::Method,
        path: &str,
        body: Option<serde_json::Value>,
    ) -> Result<(StatusCode, serde_json::Value)> {
        let mut req = self
            .http
            .request(method, format!("{}{path}", self.base))
            .bearer_auth(&t.access_token)
            .header(header::ACCEPT, "application/json");
        if let Some(b) = body {
            req = req.json(&b);
        }
        let resp = check(req.send().await?).await?;
        let status = resp.status();
        let text = read_text(resp, MAX_BODY).await?;
        let value = if text.trim().is_empty() {
            serde_json::Value::Null
        } else {
            serde_json::from_str(&text).unwrap_or(serde_json::Value::String(text))
        };
        Ok((status, value))
    }

    /// A file the SDDC Manager serves (a health summary's tar.gz), at most `max` bytes.
    pub async fn download(&self, t: &Tokens, path: &str, max: usize) -> Result<Vec<u8>> {
        let mut resp = check(
            self.http
                .get(format!("{}{path}", self.base))
                .bearer_auth(&t.access_token)
                .header(header::ACCEPT, "application/octet-stream")
                .send()
                .await?,
        )
        .await?;
        let too_big =
            || Error::InvalidResponse(format!("the file is larger than {} MiB", max >> 20));
        if resp.content_length().is_some_and(|n| n > max as u64) {
            return Err(too_big());
        }
        let mut buf = Vec::new();
        while let Some(chunk) = resp.chunk().await? {
            if buf.len() + chunk.len() > max {
                return Err(too_big());
            }
            buf.extend_from_slice(&chunk);
        }
        Ok(buf)
    }

    pub async fn sddc_managers(&self, t: &Tokens) -> Result<Vec<SddcManager>> {
        Ok(self.get::<Page<_>>(t, "/v1/sddc-managers").await?.elements)
    }

    pub async fn domains(&self, t: &Tokens) -> Result<Vec<Domain>> {
        Ok(self.get::<Page<_>>(t, "/v1/domains").await?.elements)
    }

    pub async fn clusters(&self, t: &Tokens) -> Result<Vec<Named>> {
        Ok(self.get::<Page<_>>(t, "/v1/clusters").await?.elements)
    }

    pub async fn hosts(&self, t: &Tokens) -> Result<Vec<Host>> {
        Ok(self.get::<Page<_>>(t, "/v1/hosts").await?.elements)
    }

    pub async fn vcenters(&self, t: &Tokens) -> Result<Vec<Vcenter>> {
        Ok(self.get::<Page<_>>(t, "/v1/vcenters").await?.elements)
    }

    pub async fn nsxt_clusters(&self, t: &Tokens) -> Result<Vec<NsxtCluster>> {
        Ok(self.get::<Page<_>>(t, "/v1/nsxt-clusters").await?.elements)
    }

    /// The FQDN of the instance's VCF Operations (load balancer, else first node): from
    /// `/v1/vcf-management-components` (9.x), else `/v1/vropses` (5.2). `None` when neither
    /// lists one.
    pub async fn operations_fqdn(&self, t: &Tokens) -> Result<Option<String>> {
        match self
            .get::<serde_json::Value>(t, "/v1/vcf-management-components")
            .await
        {
            Ok(v) => return Ok(ops_fqdn_9(&v)),
            Err(Error::Api { status, .. })
                if status == StatusCode::NOT_FOUND || status == StatusCode::METHOD_NOT_ALLOWED => {}
            Err(e) => return Err(e),
        }
        let v = self.get::<serde_json::Value>(t, "/v1/vropses").await?;
        Ok(ops_fqdn_5(&v))
    }
}

fn non_empty(v: &serde_json::Value) -> Option<String> {
    v.as_str().filter(|s| !s.is_empty()).map(str::to_owned)
}

/// VCF 9: `{vcfOperations: {loadBalancerFqdn, nodes: [{fqdn, type}]}}`.
fn ops_fqdn_9(v: &serde_json::Value) -> Option<String> {
    let o = &v["vcfOperations"];
    non_empty(&o["loadBalancerFqdn"]).or_else(|| non_empty(&o["nodes"][0]["fqdn"]))
}

/// VCF 5.2: `{elements: [{loadBalancerFqdn, nodes: [{fqdn}]}]}`.
fn ops_fqdn_5(v: &serde_json::Value) -> Option<String> {
    let o = &v["elements"][0];
    non_empty(&o["loadBalancerFqdn"]).or_else(|| non_empty(&o["nodes"][0]["fqdn"]))
}

/// The `exp` claim of a JWT (not verified: only used to know when to refresh).
fn jwt_expiry(token: &str) -> Option<DateTime<Utc>> {
    let payload = token.split('.').nth(1)?;
    let raw = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(payload.trim_end_matches('='))
        .ok()?;
    let exp = serde_json::from_slice::<serde_json::Value>(&raw).ok()?["exp"].as_i64()?;
    DateTime::from_timestamp(exp, 0)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SddcManager {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub fqdn: Option<String>,
    #[serde(default)]
    pub version: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Domain {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub name: String,
    /// `MANAGEMENT` or `VI`.
    #[serde(rename = "type", default)]
    pub kind: Option<String>,
    #[serde(default)]
    pub status: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Host {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub fqdn: Option<String>,
    /// `ASSIGNED`, `UNASSIGNED_USEABLE`, `UNASSIGNED_UNUSEABLE`.
    #[serde(default)]
    pub status: Option<String>,
}

/// A vCenter Server of a workload domain.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Vcenter {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub fqdn: String,
    #[serde(default)]
    pub ip_address: Option<String>,
    #[serde(default)]
    pub domain: Option<IdRef>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IdRef {
    #[serde(default)]
    pub id: String,
}

/// An NSX Manager cluster (`/v1/nsxt-clusters`): its VIP FQDN and version.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NsxtCluster {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub vip_fqdn: Option<String>,
    #[serde(default)]
    pub version: Option<String>,
    /// The workload domains it serves.
    #[serde(default)]
    pub domains: Vec<Named>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Named {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub fqdn: Option<String>,
}

/// Largest answer body read from the endpoint: a bigger one is an error, not a memory spike.
pub const MAX_BODY: usize = 32 * 1024 * 1024;

/// The body of `resp` as text, at most `max` bytes.
pub(crate) async fn read_text(mut resp: reqwest::Response, max: usize) -> Result<String> {
    let too_big =
        || Error::InvalidResponse(format!("the answer is larger than {} KiB", max / 1024));
    if resp.content_length().is_some_and(|n| n > max as u64) {
        return Err(too_big());
    }
    let mut buf = Vec::new();
    while let Some(chunk) = resp.chunk().await? {
        if buf.len() + chunk.len() > max {
            return Err(too_big());
        }
        buf.extend_from_slice(&chunk);
    }
    Ok(String::from_utf8_lossy(&buf).into_owned())
}

/// The JSON body of `resp` (at most [`MAX_BODY`]); `what` names it in errors.
pub(crate) async fn read_json<T: serde::de::DeserializeOwned>(
    resp: reqwest::Response,
    what: &str,
) -> Result<T> {
    let text = read_text(resp, MAX_BODY).await?;
    serde_json::from_str(&text).map_err(|e| Error::InvalidResponse(format!("{what}: {e}")))
}

#[cfg(test)]
mod tests {
    use super::*;
    use wiremock::{
        Mock, MockServer, ResponseTemplate,
        matchers::{body_json, header as h, method, path},
    };

    fn jwt(exp: i64) -> String {
        let e = base64::engine::general_purpose::URL_SAFE_NO_PAD;
        format!(
            "{}.{}.sig",
            e.encode(br#"{"alg":"HS256"}"#),
            e.encode(format!(r#"{{"sub":"admin","exp":{exp}}}"#))
        )
    }

    #[tokio::test]
    async fn login_refresh_and_inventory() {
        let s = MockServer::start().await;
        let exp = Utc::now().timestamp() + 3600;
        Mock::given(method("POST"))
            .and(path("/v1/tokens"))
            .and(body_json(
                serde_json::json!({"username": "administrator@vsphere.local", "password": "pw"}),
            ))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "accessToken": jwt(exp), "refreshToken": {"id": "r-1"}
            })))
            .mount(&s)
            .await;
        Mock::given(method("POST"))
            .and(path("/v1/tokens"))
            .respond_with(ResponseTemplate::new(401).set_body_json(serde_json::json!({
                "errorCode": "AUTHENTICATION_FAILED", "message": "Invalid credentials"
            })))
            .mount(&s)
            .await;
        Mock::given(method("PATCH"))
            .and(path("/v1/tokens/access-token/refresh"))
            .and(body_json(serde_json::json!("r-1")))
            .respond_with(ResponseTemplate::new(200).set_body_json(jwt(exp + 60)))
            .mount(&s)
            .await;
        Mock::given(method("GET"))
            .and(path("/v1/domains"))
            .and(h("authorization", format!("Bearer {}", jwt(exp)).as_str()))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "elements": [{"id": "d1", "name": "mgmt", "type": "MANAGEMENT"}, {"id": "d2", "name": "wld01", "type": "VI"}]
            })))
            .mount(&s)
            .await;

        let v = Vcf::new(reqwest::Client::new(), &format!("{}/v1/", s.uri()));
        let t = v.login("administrator@vsphere.local", "pw").await.unwrap();
        assert_eq!(t.refresh_token, "r-1");
        assert_eq!(t.access_expires_at.timestamp(), exp);
        assert!(!t.access_expired());
        let domains = v.domains(&t).await.unwrap();
        assert_eq!(domains.len(), 2);
        assert_eq!(domains[1].kind.as_deref(), Some("VI"));

        let t2 = v.refresh(&t).await.unwrap();
        assert_eq!(t2.access_expires_at.timestamp(), exp + 60);

        let err = v
            .login("administrator@vsphere.local", "bad")
            .await
            .unwrap_err();
        assert!(
            matches!(err, Error::Unauthorized(ref m) if m == "Invalid credentials"),
            "{err:?}"
        );
    }

    #[test]
    fn expiry_without_jwt_falls_back() {
        assert!(jwt_expiry("opaque-token").is_none());
        assert_eq!(
            jwt_expiry(&jwt(1_900_000_000)).unwrap().timestamp(),
            1_900_000_000
        );
    }

    #[tokio::test]
    async fn answers_are_size_capped() {
        let s = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/big"))
            .respond_with(ResponseTemplate::new(200).set_body_string("x".repeat(4096)))
            .mount(&s)
            .await;
        let get = || reqwest::get(format!("{}/big", s.uri()));
        let small = read_text(get().await.unwrap(), 1024).await;
        assert!(matches!(small, Err(Error::InvalidResponse(m)) if m.contains("larger than 1 KiB")));
        assert_eq!(
            read_text(get().await.unwrap(), 8192).await.unwrap().len(),
            4096
        );
    }
}
