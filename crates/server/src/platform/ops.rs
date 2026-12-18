//! VCF Operations of a VCF instance (Phase 37): alerts and resource health.
//!
//! * Sign-in: at VCF login, to the VCF Operations the SDDC Manager lists
//!   (`/v1/vcf-management-components` on 9.x, `/v1/vropses` on 5.2) or to `operations_url`,
//!   with the user's account (`operations_auth = "user"`, default; only within
//!   `vcenter_domains` or at an explicit `operations_url`) or a service account
//!   (`operations_user` / `operations_password_file`). The token stays on the server.
//! * `GET /api/platform/operations-info`: where it is and whether Rassvet is signed in.
//! * `ANY /api/platform/operations/{*path}`: forwards to `/suite-api/api/{path}` when [`RULES`]
//!   allow it. Changes (alert actions, notes) are audited.

use axum::{
    Json,
    body::Bytes,
    extract::{Path, State},
    http::{Method, StatusCode, Uri},
};
use rassvet_ext_api::ApiError;
use rassvet_ops_client::{Ops, Session};
use rassvet_vcf_client::{Tokens, Vcf};
use serde::Serialize;

use super::rules::{self, Kind, Rule};
use super::{api_error, audit, resolve};
use crate::{
    api::{SelectedCloud, SessionId},
    config::AccountMode,
    session::{CloudLogin, LinkedOps},
    state::{AppState, Cloud},
};

/// Suite API calls Rassvet makes (paths after `/suite-api/api/`).
pub(crate) const RULES: &[Rule] = &[
    Rule::get("versions/current"),
    // Alerts: list, query, details, symptoms, definitions and recommendations.
    Rule::get("alerts"),
    Rule::post("alerts/query").reads_only(),
    Rule::get("alerts/contributingsymptoms"),
    Rule::get("alerts/{id}"),
    Rule::get("alertdefinitions/{id}"),
    Rule::get("recommendations"),
    // Alert actions (body `{"uuids": [...]}`) and notes.
    Rule::post("alerts").with_actions(&["suspend", "cancel", "takeownership", "releaseownership"]),
    Rule::get("alerts/{id}/notes"),
    Rule::post("alerts/{id}/notes"),
    Rule::delete("alerts/{id}/notes/{id}"),
    // Resources and their health.
    Rule::get("resources"),
    Rule::get("resources/{id}"),
];

/// Alert actions and notes, which the operator role may use.
pub(crate) const OPERATOR_RULES: &[Rule] = &[
    Rule::post("alerts").with_actions(&["suspend", "cancel", "takeownership", "releaseownership"]),
    Rule::post("alerts/{id}/notes"),
    Rule::delete("alerts/{id}/notes/{id}"),
];

fn service_password(cloud: &Cloud) -> Result<String, String> {
    super::nsx::password_from(
        cloud.cfg.operations_password_file.as_deref(),
        "operations_password_file",
    )
}

/// Signs in to the instance's VCF Operations. `None` when there is none; a refusal is kept as
/// its error and never fails the VCF sign-in.
pub async fn sign_in(
    cloud: &Cloud,
    c: &Vcf,
    tokens: &Tokens,
    user: &str,
    password: &str,
) -> Option<LinkedOps> {
    let explicit = cloud.cfg.operations_url.clone();
    let (fqdn, url) = match &explicit {
        Some(u) => {
            let host = reqwest::Url::parse(u).ok()?.host_str()?.to_owned();
            (host, u.trim_end_matches('/').to_owned())
        }
        None => match c.operations_fqdn(tokens).await {
            Ok(Some(f)) => (f.clone(), format!("https://{f}")),
            Ok(None) => return None,
            Err(e) => {
                tracing::warn!(error = %e, "finding VCF Operations failed");
                return None;
            }
        },
    };
    let base = LinkedOps {
        fqdn: fqdn.clone(),
        url: url.clone(),
        session: None,
        error: None,
    };
    let acct = match cloud.cfg.operations_auth {
        AccountMode::User => {
            // The user's password only goes to an allowed domain or an explicit URL.
            if explicit.is_none()
                && let Err(why) = cloud.cfg.may_sign_in_to(&fqdn)
            {
                Err(format!(
                    "{why} (or set operations_url to the VCF Operations URL)"
                ))
            } else {
                Ok((user.to_owned(), password.to_owned()))
            }
        }
        AccountMode::Service => service_password(cloud)
            .map(|p| (cloud.cfg.operations_user.clone().unwrap_or_default(), p)),
    };
    let (u, p) = match acct {
        Ok(a) => a,
        Err(why) => {
            tracing::warn!(ops = %fqdn, "VCF Operations not signed in to: {why}");
            return Some(LinkedOps {
                error: Some(why),
                ..base
            });
        }
    };
    let source = cloud.cfg.operations_auth_source.as_deref();
    match Ops::new(cloud.http.clone(), &url)
        .login(&u, &p, source)
        .await
    {
        Ok(s) => Some(LinkedOps {
            session: Some(s),
            ..base
        }),
        Err(e) => {
            tracing::warn!(ops = %fqdn, error = %e, "VCF Operations sign-in failed");
            Some(LinkedOps {
                error: Some(e.to_string()),
                ..base
            })
        }
    }
}

#[derive(Debug, Serialize)]
pub struct OpsInfo {
    /// Whether the instance has a VCF Operations Rassvet knows of.
    pub present: bool,
    pub fqdn: Option<String>,
    pub connected: bool,
    pub error: Option<String>,
    /// `user` or `service`: whose account Rassvet uses there.
    pub auth: &'static str,
}

/// `GET /api/platform/operations-info`.
pub async fn info(
    State(st): State<AppState>,
    sid_ext: Option<axum::Extension<SessionId>>,
    selected: Option<axum::Extension<SelectedCloud>>,
) -> Result<Json<OpsInfo>, ApiError> {
    let (_, _, cloud, login) = resolve(&st, sid_ext, selected).await?;
    let auth = match cloud.cfg.operations_auth {
        AccountMode::User => "user",
        AccountMode::Service => "service",
    };
    let o = match &login {
        CloudLogin::Vcf(l) => l.operations.as_ref(),
        _ => None,
    };
    Ok(Json(OpsInfo {
        present: o.is_some(),
        fqdn: o.map(|o| o.fqdn.clone()),
        connected: o.is_some_and(|o| o.session.is_some()),
        error: o.and_then(|o| o.error.clone()),
        auth,
    }))
}

fn target(login: &CloudLogin) -> Result<(LinkedOps, Session), ApiError> {
    let o = match login {
        CloudLogin::Vcf(l) => l.operations.as_ref(),
        _ => None,
    }
    .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "this cloud has no VCF Operations"))?;
    let s = o.session.clone().ok_or_else(|| {
        ApiError::new(
            StatusCode::BAD_GATEWAY,
            format!(
                "not signed in to VCF Operations {}: {}",
                o.fqdn,
                o.error.as_deref().unwrap_or("unknown error")
            ),
        )
    })?;
    Ok((o.clone(), s))
}

/// Service account: a new token after the old one ended, saved in the Rassvet session.
async fn renew(
    st: &AppState,
    sid: &str,
    cloud_id: &str,
    cloud: &Cloud,
    o: &LinkedOps,
) -> Result<Session, ApiError> {
    let pass = service_password(cloud).map_err(|m| ApiError::new(StatusCode::BAD_GATEWAY, m))?;
    let user = cloud.cfg.operations_user.clone().unwrap_or_default();
    let s = Ops::new(cloud.http.clone(), &o.url)
        .login(&user, &pass, cloud.cfg.operations_auth_source.as_deref())
        .await
        .map_err(|e| {
            api_error(
                e.status().filter(|s| *s != StatusCode::UNAUTHORIZED),
                e.to_string(),
            )
        })?;
    let fresh = s.clone();
    st.sessions
        .update(sid, move |sess| {
            if let Some(CloudLogin::Vcf(v)) = sess.logins.get_mut(cloud_id)
                && let Some(x) = v.operations.as_mut()
            {
                x.session = Some(fresh.clone());
                x.error = None;
            }
        })
        .await
        .ok_or_else(|| ApiError::new(StatusCode::UNAUTHORIZED, "session expired"))?;
    Ok(s)
}

/// `ANY /api/platform/operations/{*path}`.
pub async fn gateway(
    State(st): State<AppState>,
    sid_ext: Option<axum::Extension<SessionId>>,
    selected: Option<axum::Extension<SelectedCloud>>,
    method: Method,
    Path(path): Path<String>,
    uri: Uri,
    body: Bytes,
) -> Result<(StatusCode, Json<serde_json::Value>), ApiError> {
    let shown_path = format!("/suite-api/api/{path}");
    let kind = rules::check(RULES, &method, &path, uri.query(), &shown_path)?;
    let (sid, cloud_id, cloud, login) = resolve(&st, sid_ext, selected).await?;
    let (o, mut session) = target(&login)?;
    let body: Option<serde_json::Value> = if body.is_empty() {
        None
    } else {
        Some(serde_json::from_slice(&body).map_err(|e| {
            ApiError::new(StatusCode::BAD_REQUEST, format!("invalid JSON body: {e}"))
        })?)
    };
    if body.as_ref().is_some_and(|b| !b.is_object()) {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "the body must be a JSON object",
        ));
    }
    let target = match rules::canonical_query(uri.query()) {
        Some(q) => format!("/suite-api/api/{}?{q}", rules::encode_path(&path)),
        None => format!("/suite-api/api/{}", rules::encode_path(&path)),
    };
    let shown = format!("VCF Operations {} {target}", o.fqdn);
    let client = Ops::new(cloud.http.clone(), &o.url);
    let verb = reqwest::Method::from_bytes(method.as_str().as_bytes())
        .map_err(|_| ApiError::new(StatusCode::METHOD_NOT_ALLOWED, "method not allowed"))?;
    let mut answer = client
        .send(&session, verb.clone(), &target, body.clone())
        .await;
    let expired = |a: &Result<_, rassvet_ops_client::Error>| {
        matches!(a, Err(rassvet_ops_client::Error::Unauthorized(_)))
    };
    if expired(&answer) && cloud.cfg.operations_auth == AccountMode::Service {
        session = renew(&st, &sid, &cloud_id, &cloud, &o).await?;
        answer = client.send(&session, verb, &target, body).await;
    }
    let result = answer
        .map(|(status, mut value)| {
            if method == Method::GET {
                super::vcf::hide_secrets(&mut value);
            }
            (
                StatusCode::from_u16(status.as_u16()).unwrap_or(StatusCode::OK),
                Json(value),
            )
        })
        .map_err(|e| match e {
            // Never the cloud's sign-out (401): at most the VCF Operations token ended.
            rassvet_ops_client::Error::Unauthorized(_) => ApiError::new(
                StatusCode::FORBIDDEN,
                format!(
                    "VCF Operations {} refused: {e} (if Rassvet's token ended, sign out and in again)",
                    o.fqdn
                ),
            ),
            _ => api_error(e.status(), e.to_string()),
        });
    if kind == Kind::Change {
        audit(&cloud_id, login.user_name(), &method, &shown, &result);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    fn kind(m: Method, p: &str, q: Option<&str>) -> Option<Kind> {
        rules::check(RULES, &m, p, q, p).ok()
    }

    #[test]
    fn only_listed_suite_api_calls() {
        assert_eq!(
            kind(Method::GET, "alerts", Some("page=0&pageSize=100")),
            Some(Kind::Read)
        );
        assert_eq!(kind(Method::POST, "alerts/query", None), Some(Kind::Read));
        assert_eq!(
            kind(Method::POST, "alerts", Some("action=suspend&minutes=60")),
            Some(Kind::Change)
        );
        assert_eq!(
            kind(Method::POST, "alerts", Some("action=cancel")),
            Some(Kind::Change)
        );
        assert_eq!(
            kind(Method::POST, "alerts/0b0c-42/notes", None),
            Some(Kind::Change)
        );
        assert_eq!(
            kind(Method::DELETE, "alerts/0b0c-42/notes/7", None),
            Some(Kind::Change)
        );
        // Not offered: other actions, plain POST, auth, deletes, other trees.
        assert_eq!(kind(Method::POST, "alerts", None), None);
        assert_eq!(
            kind(Method::POST, "alerts", Some("action=assignownership")),
            None
        );
        assert_eq!(kind(Method::GET, "auth/sources", None), None);
        assert_eq!(kind(Method::DELETE, "alerts/0b0c-42", None), None);
        assert_eq!(kind(Method::DELETE, "resources/r1", None), None);
        assert_eq!(kind(Method::GET, "alerts/../auth/sources", None), None);
        assert_eq!(kind(Method::POST, "credentials", None), None);
    }
}
