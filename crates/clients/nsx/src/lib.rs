//! VMware NSX Manager client.
//!
//! Sign-in opens a session (`POST /api/session/create` with the form fields `j_username` and
//! `j_password`): NSX answers a `JSESSIONID` cookie and an `X-XSRF-TOKEN` header, both sent on
//! every later call; `POST /api/session/destroy` ends it. The password is used for the sign-in
//! only. Calls go to the Policy API (`/policy/api/v1/...`); answers are read up to
//! [`MAX_BODY`] bytes, and NSX error bodies (`error_message`) become [`Error::Api`].

use reqwest::{StatusCode, header};
use serde::{Deserialize, Serialize};

pub type Result<T, E = Error> = std::result::Result<T, E>;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("transport error: {0}")]
    Http(#[from] reqwest::Error),

    /// The user name or password was refused, or the session is no longer valid.
    #[error("{0}")]
    Unauthorized(String),

    /// Any other error answer of NSX Manager.
    #[error("NSX API error {status}: {message}")]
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

/// Largest answer body read from NSX Manager.
pub const MAX_BODY: usize = 16 * 1024 * 1024;

/// A session on an NSX Manager. Both values are secrets: kept on the server only.
#[derive(Clone, Serialize, Deserialize)]
pub struct Session {
    pub cookie: String,
    pub xsrf: String,
    /// The user it was opened for, as typed.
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
pub struct Nsx {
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

/// The message of an NSX error body: `{"httpStatus": …, "error_code": …, "error_message": …,
/// "related_errors": [{"error_message": …}]}`.
fn message_of(status: StatusCode, body: &str) -> String {
    let v = serde_json::from_str::<serde_json::Value>(body).ok();
    let mut parts: Vec<String> = vec![];
    if let Some(v) = &v {
        if let Some(m) = v["error_message"].as_str() {
            parts.push(m.to_owned());
        }
        if let Some(rel) = v["related_errors"].as_array() {
            parts.extend(
                rel.iter()
                    .filter_map(|r| r["error_message"].as_str())
                    .take(5)
                    .map(str::to_owned),
            );
        }
    }
    if parts.is_empty() {
        let t = body.trim();
        if t.is_empty() || t.starts_with('<') {
            return status.canonical_reason().unwrap_or("error").to_owned();
        }
        return t.chars().take(300).collect();
    }
    parts.join(" ")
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

/// The `JSESSIONID` value among the `Set-Cookie` headers.
fn session_cookie(headers: &header::HeaderMap) -> Option<String> {
    headers
        .get_all(header::SET_COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .find_map(|c| {
            let first = c.split(';').next()?.trim();
            let (k, v) = first.split_once('=')?;
            (k == "JSESSIONID" && !v.is_empty()).then(|| v.to_owned())
        })
}

impl Nsx {
    /// `base` is the NSX Manager (VIP) URL, e.g. `https://nsx01.example.com`.
    pub fn new(http: reqwest::Client, base: &str) -> Self {
        Self {
            http,
            base: base.trim_end_matches('/').to_owned(),
        }
    }

    pub fn base(&self) -> &str {
        &self.base
    }

    /// Opens a session for `user`.
    pub async fn login(&self, user: &str, password: &str) -> Result<Session> {
        let resp = self
            .http
            .post(format!("{}/api/session/create", self.base))
            .header(header::ACCEPT, "application/json")
            .form(&[("j_username", user), ("j_password", password)])
            .send()
            .await?;
        if matches!(
            resp.status(),
            StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN
        ) {
            return Err(Error::Unauthorized(
                "NSX Manager did not accept the user name or password".into(),
            ));
        }
        let resp = check(resp).await?;
        let cookie = session_cookie(resp.headers()).ok_or_else(|| {
            Error::InvalidResponse("NSX Manager answered no session cookie".into())
        })?;
        let xsrf = resp
            .headers()
            .get("x-xsrf-token")
            .and_then(|v| v.to_str().ok())
            .map(str::to_owned)
            .ok_or_else(|| Error::InvalidResponse("NSX Manager answered no XSRF token".into()))?;
        Ok(Session {
            cookie,
            xsrf,
            user: user.to_owned(),
        })
    }

    /// Ends the session (errors ignored: it may have timed out already).
    pub async fn logout(&self, s: &Session) {
        let _ = self
            .http
            .post(format!("{}/api/session/destroy", self.base))
            .header(header::COOKIE, format!("JSESSIONID={}", s.cookie))
            .header("X-XSRF-TOKEN", &s.xsrf)
            .send()
            .await;
    }

    /// Calls `path` (starting with `/policy/api/v1/` or `/api/v1/`) with the session.
    pub async fn send(
        &self,
        s: &Session,
        method: reqwest::Method,
        path: &str,
        body: Option<serde_json::Value>,
    ) -> Result<(StatusCode, serde_json::Value)> {
        if !(path.starts_with("/policy/api/v1/") || path.starts_with("/api/v1/")) {
            return Err(Error::InvalidResponse(format!(
                "not an NSX API path: {path}"
            )));
        }
        let mut req = self
            .http
            .request(method, format!("{}{path}", self.base))
            .header(header::COOKIE, format!("JSESSIONID={}", s.cookie))
            .header("X-XSRF-TOKEN", &s.xsrf)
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
                Error::InvalidResponse(format!("NSX Manager answered invalid JSON: {e}"))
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
        matchers::{body_string_contains, header as h, method, path},
    };

    #[test]
    fn error_messages() {
        let b = r#"{"httpStatus":"BAD_REQUEST","error_code":500012,"error_message":"Invalid subnet.","related_errors":[{"error_message":"Gateway is not in the subnet."}]}"#;
        assert_eq!(
            message_of(StatusCode::BAD_REQUEST, b),
            "Invalid subnet. Gateway is not in the subnet."
        );
        assert_eq!(message_of(StatusCode::NOT_FOUND, "<html>"), "Not Found");
    }

    #[tokio::test]
    async fn session_sign_in_and_calls() {
        let srv = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/api/session/create"))
            .and(body_string_contains("j_username=admin%40vsphere.local"))
            .and(body_string_contains("j_password=p%26w"))
            .respond_with(
                ResponseTemplate::new(200)
                    .insert_header("set-cookie", "JSESSIONID=abc123; Path=/; Secure; HttpOnly")
                    .insert_header("x-xsrf-token", "tok-1"),
            )
            .mount(&srv)
            .await;
        Mock::given(method("GET"))
            .and(path("/policy/api/v1/infra/segments"))
            .and(h("cookie", "JSESSIONID=abc123"))
            .and(h("x-xsrf-token", "tok-1"))
            .respond_with(
                ResponseTemplate::new(200).set_body_string(r#"{"results":[],"result_count":0}"#),
            )
            .mount(&srv)
            .await;
        let c = Nsx::new(reqwest::Client::new(), &srv.uri());
        let s = c.login("admin@vsphere.local", "p&w").await.unwrap();
        assert_eq!((s.cookie.as_str(), s.xsrf.as_str()), ("abc123", "tok-1"));
        assert!(!format!("{s:?}").contains("abc123"));
        let (st, v) = c
            .send(
                &s,
                reqwest::Method::GET,
                "/policy/api/v1/infra/segments",
                None,
            )
            .await
            .unwrap();
        assert_eq!((st, v["result_count"].as_i64()), (StatusCode::OK, Some(0)));
        assert!(
            c.send(&s, reqwest::Method::GET, "/other", None)
                .await
                .is_err()
        );
    }

    #[tokio::test]
    async fn refused_sign_in() {
        let srv = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/api/session/create"))
            .respond_with(ResponseTemplate::new(403))
            .mount(&srv)
            .await;
        let c = Nsx::new(reqwest::Client::new(), &srv.uri());
        assert!(matches!(
            c.login("u", "p").await,
            Err(Error::Unauthorized(_))
        ));
    }
}
