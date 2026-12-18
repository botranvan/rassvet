//! VCF Operations (formerly Aria Operations) Suite API client.
//!
//! Sign-in: `POST /suite-api/api/auth/token/acquire` `{username, password, authSource?}` answers
//! `{token, validity, expiresAt}`; later calls send `Authorization: OpsToken <token>` (the
//! token lasts six hours after the last call). `POST /suite-api/api/auth/token/release` ends
//! it. Calls go to `/suite-api/api/...`; answers are read up to [`MAX_BODY`] bytes.

use reqwest::{StatusCode, header};
use serde::{Deserialize, Serialize};

pub type Result<T, E = Error> = std::result::Result<T, E>;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("transport error: {0}")]
    Http(#[from] reqwest::Error),

    /// The user name or password was refused, or the token is no longer valid.
    #[error("{0}")]
    Unauthorized(String),

    #[error("VCF Operations API error {status}: {message}")]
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

/// Largest answer body read from VCF Operations.
pub const MAX_BODY: usize = 16 * 1024 * 1024;

/// A VCF Operations token (a secret: kept on the server only).
#[derive(Clone, Serialize, Deserialize)]
pub struct Session {
    pub token: String,
    pub user: String,
}

impl std::fmt::Debug for Session {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Session")
            .field("user", &self.user)
            .finish_non_exhaustive()
    }
}

#[derive(Clone)]
pub struct Ops {
    http: reqwest::Client,
    base: String,
}

async fn read_text(mut resp: reqwest::Response, max: usize) -> Result<String> {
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

/// The message of an error body: `{"message": "...", "httpStatusCode": 400, ...}`.
fn message_of(status: StatusCode, body: &str) -> String {
    let v = serde_json::from_str::<serde_json::Value>(body).ok();
    let m = v.as_ref().and_then(|v| {
        v["message"]
            .as_str()
            .or_else(|| v["moreInformation"][0]["value"].as_str())
            .map(str::to_owned)
    });
    m.unwrap_or_else(|| {
        let t = body.trim();
        if t.is_empty() || t.starts_with('<') {
            status.canonical_reason().unwrap_or("error").to_owned()
        } else {
            t.chars().take(300).collect()
        }
    })
}

async fn check(resp: reqwest::Response) -> Result<reqwest::Response> {
    let status = resp.status();
    if status.is_success() {
        return Ok(resp);
    }
    let body = read_text(resp, 64 * 1024).await.unwrap_or_default();
    let message = message_of(status, &body);
    Err(match status {
        StatusCode::UNAUTHORIZED => Error::Unauthorized(message),
        _ => Error::Api { status, message },
    })
}

#[derive(Deserialize)]
struct Acquired {
    token: String,
}

impl Ops {
    /// `base` is the VCF Operations (load balancer) URL, e.g. `https://ops.example.com`.
    pub fn new(http: reqwest::Client, base: &str) -> Self {
        Self {
            http,
            base: base.trim_end_matches('/').to_owned(),
        }
    }

    pub async fn login(
        &self,
        user: &str,
        password: &str,
        auth_source: Option<&str>,
    ) -> Result<Session> {
        let mut body = serde_json::json!({ "username": user, "password": password });
        if let Some(a) = auth_source.filter(|a| !a.is_empty()) {
            body["authSource"] = a.into();
        }
        let resp = self
            .http
            .post(format!("{}/suite-api/api/auth/token/acquire", self.base))
            .header(header::ACCEPT, "application/json")
            .json(&body)
            .send()
            .await?;
        if matches!(
            resp.status(),
            StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN
        ) {
            return Err(Error::Unauthorized(
                "VCF Operations did not accept the user name or password".into(),
            ));
        }
        let text = read_text(check(resp).await?, 64 * 1024).await?;
        let a: Acquired = serde_json::from_str(&text)
            .map_err(|e| Error::InvalidResponse(format!("token answer: {e}")))?;
        if a.token.is_empty() {
            return Err(Error::InvalidResponse(
                "VCF Operations answered no token".into(),
            ));
        }
        Ok(Session {
            token: a.token,
            user: user.to_owned(),
        })
    }

    /// Releases the token (errors ignored).
    pub async fn logout(&self, s: &Session) {
        let _ = self
            .http
            .post(format!("{}/suite-api/api/auth/token/release", self.base))
            .header(header::AUTHORIZATION, format!("OpsToken {}", s.token))
            .header(header::ACCEPT, "application/json")
            .send()
            .await;
    }

    /// Calls `path` (starting with `/suite-api/api/`) with the token.
    pub async fn send(
        &self,
        s: &Session,
        method: reqwest::Method,
        path: &str,
        body: Option<serde_json::Value>,
    ) -> Result<(StatusCode, serde_json::Value)> {
        if !path.starts_with("/suite-api/api/") || path.starts_with("/suite-api/api/auth/") {
            return Err(Error::InvalidResponse(format!(
                "not a Suite API path: {path}"
            )));
        }
        let mut req = self
            .http
            .request(method, format!("{}{path}", self.base))
            .header(header::AUTHORIZATION, format!("OpsToken {}", s.token))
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
            serde_json::from_str(&text).map_err(|e| {
                Error::InvalidResponse(format!("VCF Operations answered invalid JSON: {e}"))
            })?
        };
        Ok((status, value))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use wiremock::{
        Mock, MockServer, ResponseTemplate,
        matchers::{body_json, header as h, method, path},
    };

    #[tokio::test]
    async fn token_sign_in_and_calls() {
        let srv = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/suite-api/api/auth/token/acquire"))
            .and(body_json(
                serde_json::json!({"username": "u@corp", "password": "p", "authSource": "corp"}),
            ))
            .respond_with(
                ResponseTemplate::new(200).set_body_string(
                    r#"{"token":"tok-1","validity":1,"expiresAt":"x","roles":[]}"#,
                ),
            )
            .mount(&srv)
            .await;
        Mock::given(method("GET"))
            .and(path("/suite-api/api/alerts"))
            .and(h("authorization", "OpsToken tok-1"))
            .respond_with(ResponseTemplate::new(200).set_body_string(r#"{"alerts":[]}"#))
            .mount(&srv)
            .await;
        let c = Ops::new(reqwest::Client::new(), &srv.uri());
        let s = c.login("u@corp", "p", Some("corp")).await.unwrap();
        assert!(!format!("{s:?}").contains("tok-1"));
        let (_, v) = c
            .send(&s, reqwest::Method::GET, "/suite-api/api/alerts", None)
            .await
            .unwrap();
        assert!(v["alerts"].is_array());
        assert!(
            c.send(
                &s,
                reqwest::Method::GET,
                "/suite-api/api/auth/sources",
                None
            )
            .await
            .is_err()
        );
        assert!(
            c.send(&s, reqwest::Method::GET, "/other", None)
                .await
                .is_err()
        );
    }

    #[tokio::test]
    async fn refused_sign_in_and_errors() {
        let srv = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/suite-api/api/auth/token/acquire"))
            .respond_with(ResponseTemplate::new(401))
            .mount(&srv)
            .await;
        let c = Ops::new(reqwest::Client::new(), &srv.uri());
        assert!(matches!(
            c.login("u", "p", None).await,
            Err(Error::Unauthorized(_))
        ));
        assert_eq!(
            message_of(
                StatusCode::BAD_REQUEST,
                r#"{"message":"Invalid alert id","httpStatusCode":400}"#
            ),
            "Invalid alert id"
        );
    }
}
