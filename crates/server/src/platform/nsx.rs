//! NSX Managers of a VCF instance (Phase 35).
//!
//! * Sign-in: at VCF login, to each NSX Manager cluster the SDDC Manager lists
//!   (`/v1/nsxt-clusters`, by VIP FQDN, reached through `nsx_urls`), with the user's account
//!   (`nsx_auth = "user"`, default; only within `vcenter_domains`) or the service account of
//!   `nsx_user` / `nsx_password_file` (`"service"`). Sessions stay on the server.
//! * `GET /api/platform/nsx-managers`: each manager, its domains and whether Rassvet is signed in.
//! * `ANY /api/platform/nsx/{nsx}/{*path}`: forwards to `/policy/api/v1/{path}` of manager `nsx`
//!   when [`RULES`] allow it (segments, tier-1 and tier-0 gateways, distributed firewall policies
//!   and rules, groups, services, edge clusters, transport zones). Changes are audited.

use axum::{
    Json,
    body::Bytes,
    extract::{Path, State},
    http::{Method, StatusCode, Uri},
};
use rassvet_ext_api::ApiError;
use rassvet_nsx_client::{Nsx, Session};
use rassvet_vcf_client::{Tokens, Vcf};
use serde::Serialize;

use super::capabilities::State as Cap;
use super::rules::{self, Kind, Rule};
use super::{api_error, audit, resolve};
use crate::{
    api::{SelectedCloud, SessionId},
    config::AccountMode,
    session::{CloudLogin, LinkedNsx},
    state::{AppState, Cloud},
};

/// Largest service-account password file read.
const MAX_PASSWORD_FILE: u64 = 4096;

/// Policy API calls Rassvet makes (paths after `/policy/api/v1/`). Ids are `{name}` segments:
/// NSX ids may hold spaces and parentheses.
pub(crate) const RULES: &[Rule] = &[
    // Segments.
    Rule::get("infra/segments"),
    Rule::get("infra/segments/{name}"),
    Rule::patch("infra/segments/{name}"),
    Rule::delete("infra/segments/{name}"),
    // Tier-1 gateways and their locale services (edge cluster).
    Rule::get("infra/tier-1s"),
    Rule::get("infra/tier-1s/{name}"),
    Rule::patch("infra/tier-1s/{name}"),
    Rule::delete("infra/tier-1s/{name}"),
    Rule::get("infra/tier-1s/{name}/locale-services"),
    Rule::get("infra/tier-1s/{name}/locale-services/{name}"),
    Rule::patch("infra/tier-1s/{name}/locale-services/{name}"),
    // Tier-0 gateways: listed (their uplinks and BGP are later work).
    Rule::get("infra/tier-0s"),
    // Distributed firewall: policies and rules, groups, services.
    Rule::get("infra/domains/{name}/security-policies"),
    Rule::get("infra/domains/{name}/security-policies/{name}"),
    Rule::patch("infra/domains/{name}/security-policies/{name}"),
    Rule::delete("infra/domains/{name}/security-policies/{name}"),
    Rule::get("infra/domains/{name}/security-policies/{name}/rules"),
    Rule::get("infra/domains/{name}/security-policies/{name}/rules/{name}"),
    Rule::patch("infra/domains/{name}/security-policies/{name}/rules/{name}"),
    Rule::delete("infra/domains/{name}/security-policies/{name}/rules/{name}"),
    Rule::get("infra/domains/{name}/groups"),
    Rule::get("infra/domains/{name}/groups/{name}"),
    Rule::patch("infra/domains/{name}/groups/{name}"),
    Rule::delete("infra/domains/{name}/groups/{name}"),
    Rule::get("infra/services"),
    Rule::get("infra/services/{name}"),
    // Edge clusters and transport zones (read).
    Rule::get("infra/sites/{name}/enforcement-points/{name}/edge-clusters"),
    Rule::get("infra/sites/{name}/enforcement-points/{name}/edge-clusters/{name}"),
    Rule::get("infra/sites/{name}/enforcement-points/{name}/transport-zones"),
];

/// Where Rassvet reaches the NSX Manager known to the SDDC Manager as `fqdn`.
fn nsx_url(cloud: &Cloud, fqdn: &str) -> String {
    cloud
        .cfg
        .nsx_urls
        .get(fqdn)
        .cloned()
        .unwrap_or_else(|| format!("https://{fqdn}"))
}

/// A service account's password, read from the file of `setting` (trailing newline removed).
pub(crate) fn password_from(file: Option<&str>, setting: &str) -> Result<String, String> {
    use std::io::Read;
    let f = file.ok_or_else(|| format!("{setting} is not set"))?;
    // One open: the checks apply to what is read (no swap in between), and a FIFO or device
    // can't make the read unbounded.
    let fh = std::fs::File::open(f).map_err(|e| format!("{setting}: {e}"))?;
    if !fh
        .metadata()
        .map_err(|e| format!("{setting}: {e}"))?
        .is_file()
    {
        return Err(format!("{setting} is not a regular file"));
    }
    let mut p = String::new();
    fh.take(MAX_PASSWORD_FILE + 1)
        .read_to_string(&mut p)
        .map_err(|e| format!("{setting}: {e}"))?;
    if p.len() as u64 > MAX_PASSWORD_FILE {
        return Err(format!("{setting} is too large"));
    }
    let p = p.trim_end_matches(['\r', '\n']).to_owned();
    if p.is_empty() {
        return Err(format!("{setting} is empty"));
    }
    Ok(p)
}

fn service_password(cloud: &Cloud) -> Result<String, String> {
    password_from(cloud.cfg.nsx_password_file.as_deref(), "nsx_password_file")
}

/// The account Rassvet signs in to NSX with: the user's, or the service account.
fn account(cloud: &Cloud, user: &str, password: &str) -> Result<(String, String), String> {
    match cloud.cfg.nsx_auth {
        AccountMode::User => Ok((user.to_owned(), password.to_owned())),
        AccountMode::Service => Ok((
            cloud.cfg.nsx_user.clone().unwrap_or_default(),
            service_password(cloud)?,
        )),
    }
}

/// Signs in to every NSX Manager of the instance. A manager that refuses or can't be reached
/// is listed with its error; it never fails the VCF sign-in.
pub async fn sign_in(
    cloud: &Cloud,
    c: &Vcf,
    tokens: &Tokens,
    user: &str,
    password: &str,
) -> Vec<LinkedNsx> {
    let list = match c.nsxt_clusters(tokens).await {
        Ok(l) => l,
        Err(e) => {
            tracing::warn!(error = %e, "listing the NSX Managers failed");
            return vec![];
        }
    };
    let acct = account(cloud, user, password);
    let mut set = tokio::task::JoinSet::new();
    for n in list {
        let Some(fqdn) = n.vip_fqdn.clone().filter(|f| !f.is_empty()) else {
            continue;
        };
        let domains = n
            .domains
            .iter()
            .filter_map(|d| d.name.clone())
            .collect::<Vec<_>>();
        let base = LinkedNsx {
            id: n.id.clone(),
            url: nsx_url(cloud, &fqdn),
            fqdn: fqdn.clone(),
            version: n.version.clone(),
            domains,
            session: None,
            signed_in_at: None,
            error: None,
            error_kind: None,
        };
        // A password (the user's or the service account's) only goes to managers listed in
        // nsx_urls or inside vcenter_domains: the SDDC Manager's answer alone doesn't decide.
        let refused = match &acct {
            Err(why) => Some((why.clone(), Cap::NotConfigured)),
            Ok(_) => cloud
                .cfg
                .may_sign_in_to_nsx(&fqdn)
                .err()
                .map(|w| (w, Cap::NotConfigured)),
        };
        if let Some((why, kind)) = refused {
            tracing::warn!(nsx = %fqdn, "NSX Manager not signed in to: {why}");
            set.spawn(async move {
                LinkedNsx {
                    error: Some(why),
                    error_kind: Some(kind),
                    ..base
                }
            });
            continue;
        }
        let (u, p) = acct.clone().unwrap_or_default();
        let client = Nsx::new(cloud.http.clone(), &base.url);
        set.spawn(async move {
            match client.login(&u, &p).await {
                Ok(s) => LinkedNsx {
                    session: Some(s),
                    signed_in_at: Some(chrono::Utc::now()),
                    ..base
                },
                Err(e) => {
                    tracing::warn!(nsx = %base.fqdn, error = %e, "NSX Manager sign-in failed");
                    LinkedNsx {
                        error: Some(e.to_string()),
                        error_kind: Some(Cap::from_status(e.status())),
                        ..base
                    }
                }
            }
        });
    }
    let mut out = set.join_all().await;
    out.sort_by(|a, b| a.fqdn.cmp(&b.fqdn));
    out
}

#[derive(Debug, Serialize)]
pub struct NsxInfo {
    pub id: String,
    pub fqdn: String,
    pub version: Option<String>,
    pub domains: Vec<String>,
    pub connected: bool,
    pub error: Option<String>,
    /// `user` or `service`: whose account Rassvet uses there.
    pub auth: &'static str,
}

/// `GET /api/platform/nsx-managers`.
pub async fn managers(
    State(st): State<AppState>,
    sid_ext: Option<axum::Extension<SessionId>>,
    selected: Option<axum::Extension<SelectedCloud>>,
) -> Result<Json<Vec<NsxInfo>>, ApiError> {
    let (_, _, cloud, login) = resolve(&st, sid_ext, selected).await?;
    let CloudLogin::Vcf(l) = &login else {
        return Ok(Json(vec![]));
    };
    let auth = match cloud.cfg.nsx_auth {
        AccountMode::User => "user",
        AccountMode::Service => "service",
    };
    Ok(Json(
        l.nsx
            .iter()
            .map(|n| NsxInfo {
                id: n.id.clone(),
                fqdn: n.fqdn.clone(),
                version: n.version.clone(),
                domains: n.domains.clone(),
                connected: n.session.is_some(),
                error: n.error.clone(),
                auth,
            })
            .collect(),
    ))
}

fn target(login: &CloudLogin, id: &str) -> Result<(LinkedNsx, Session), ApiError> {
    let CloudLogin::Vcf(l) = login else {
        return Err(ApiError::new(
            StatusCode::NOT_FOUND,
            "this cloud has no NSX Manager",
        ));
    };
    let n = l
        .nsx
        .iter()
        .find(|n| n.id == id)
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "unknown NSX Manager"))?;
    let s = n.session.clone().ok_or_else(|| {
        ApiError::new(
            StatusCode::BAD_GATEWAY,
            format!(
                "not signed in to NSX Manager {}: {}",
                n.fqdn,
                n.error.as_deref().unwrap_or("unknown error")
            ),
        )
    })?;
    Ok((n.clone(), s))
}

/// Service account: a new session after NSX ended the old one, saved in the Rassvet session.
async fn renew(
    st: &AppState,
    sid: &str,
    cloud_id: &str,
    cloud: &Cloud,
    n: &LinkedNsx,
    old: &Session,
) -> Result<Session, ApiError> {
    let pass = service_password(cloud).map_err(|m| ApiError::new(StatusCode::BAD_GATEWAY, m))?;
    let user = cloud.cfg.nsx_user.clone().unwrap_or_default();
    let client = Nsx::new(cloud.http.clone(), &n.url);
    // End the old session, in case it was still alive (NSX answers 403 for a missing
    // privilege too): no session piles up on the manager.
    client.logout(old).await;
    let s = client.login(&user, &pass).await.map_err(|e| {
        api_error(
            e.status().filter(|s| *s != StatusCode::UNAUTHORIZED),
            e.to_string(),
        )
    })?;
    let fresh = s.clone();
    let id = n.id.clone();
    st.sessions
        .update(sid, move |sess| {
            if let Some(CloudLogin::Vcf(v)) = sess.logins.get_mut(cloud_id)
                && let Some(x) = v.nsx.iter_mut().find(|x| x.id == id)
            {
                x.session = Some(fresh.clone());
                x.signed_in_at = Some(chrono::Utc::now());
                x.error = None;
            }
        })
        .await
        .ok_or_else(|| ApiError::new(StatusCode::UNAUTHORIZED, "session expired"))?;
    Ok(s)
}

/// Whether NSX may have ended the session (it answers 403 then, or 401).
fn ended(e: &rassvet_nsx_client::Error) -> bool {
    matches!(
        e.status(),
        Some(StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN)
    )
}

/// `ANY /api/platform/nsx/{nsx}/{*path}`.
pub async fn gateway(
    State(st): State<AppState>,
    sid_ext: Option<axum::Extension<SessionId>>,
    selected: Option<axum::Extension<SelectedCloud>>,
    method: Method,
    Path((id, path)): Path<(String, String)>,
    uri: Uri,
    body: Bytes,
) -> Result<(StatusCode, Json<serde_json::Value>), ApiError> {
    let shown_path = format!("/policy/api/v1/{path}");
    let kind = rules::check(RULES, &method, &path, uri.query(), &shown_path)?;
    let (sid, cloud_id, cloud, login) = resolve(&st, sid_ext, selected).await?;
    let (n, mut session) = target(&login, &id)?;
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
        Some(q) => format!("/policy/api/v1/{}?{q}", rules::encode_path(&path)),
        None => format!("/policy/api/v1/{}", rules::encode_path(&path)),
    };
    let shown = format!("NSX {} {target}", n.fqdn);
    let client = Nsx::new(cloud.http.clone(), &n.url);
    let verb = reqwest::Method::from_bytes(method.as_str().as_bytes())
        .map_err(|_| ApiError::new(StatusCode::METHOD_NOT_ALLOWED, "method not allowed"))?;
    let mut answer = client
        .send(&session, verb.clone(), &target, body.clone())
        .await;
    // An ended session answers 403 (401 on some releases), as a missing privilege does: the
    // service account signs in again once and retries.
    // At most once a minute: a refused change repeated on purpose must not open session after
    // session on the manager.
    let renewable = n
        .signed_in_at
        .is_none_or(|t| chrono::Utc::now() - t > chrono::Duration::seconds(60));
    if matches!(&answer, Err(e) if ended(e))
        && cloud.cfg.nsx_auth == AccountMode::Service
        && renewable
    {
        session = renew(&st, &sid, &cloud_id, &cloud, &n, &session).await?;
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
        .map_err(|e| {
            // Never the cloud's sign-out (401): at most the NSX session ended.
            if ended(&e) && cloud.cfg.nsx_auth == AccountMode::User {
                ApiError::new(
                    StatusCode::FORBIDDEN,
                    format!(
                        "NSX Manager {} refused: {e} (if Rassvet's NSX session ended after idling, sign out and in again)",
                        n.fqdn
                    ),
                )
            } else if matches!(e, rassvet_nsx_client::Error::Unauthorized(_)) {
                ApiError::new(StatusCode::BAD_GATEWAY, e.to_string())
            } else {
                api_error(e.status(), e.to_string())
            }
        });
    if kind == Kind::Change {
        audit(&cloud_id, login.user_name(), &method, &shown, &result);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ok(m: Method, p: &str) -> bool {
        rules::check(RULES, &m, p, None, p).is_ok()
    }

    #[test]
    fn password_files_are_read_once_and_bounded() {
        let dir = std::env::temp_dir().join(format!("rassvet-pw-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let ok = dir.join("ok");
        std::fs::write(&ok, "s3cret\n").unwrap();
        assert_eq!(password_from(ok.to_str(), "f").unwrap(), "s3cret");
        let big = dir.join("big");
        std::fs::write(&big, "x".repeat(5000)).unwrap();
        assert!(
            password_from(big.to_str(), "f")
                .unwrap_err()
                .contains("too large")
        );
        assert!(password_from(dir.to_str(), "f").is_err());
        assert!(
            password_from(Some("/dev/zero"), "f")
                .unwrap_err()
                .contains("regular file")
        );
        assert!(password_from(None, "f").is_err());
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn only_listed_policy_calls() {
        assert!(ok(Method::GET, "infra/segments"));
        assert!(ok(Method::PATCH, "infra/segments/web tier"));
        assert!(ok(Method::DELETE, "infra/segments/web-seg"));
        assert!(ok(
            Method::PATCH,
            "infra/tier-1s/t1-app/locale-services/default"
        ));
        assert!(ok(
            Method::PATCH,
            "infra/domains/default/security-policies/app/rules/allow-web"
        ));
        assert!(ok(
            Method::GET,
            "infra/sites/default/enforcement-points/default/edge-clusters"
        ));
        // Not offered: tier-0 changes, PUT, other trees, path tricks.
        assert!(ok(Method::GET, "infra/tier-0s"));
        assert!(!ok(Method::GET, "infra/tier-0s/t0"));
        assert!(!ok(Method::PATCH, "infra/tier-0s/t0"));
        assert!(!ok(Method::DELETE, "infra/tier-0s/t0"));
        assert!(!ok(Method::PUT, "infra/segments/web"));
        assert!(!ok(Method::PATCH, "infra"));
        assert!(!ok(Method::GET, "infra/segments/../tier-0s"));
        assert!(!ok(Method::GET, "infra/segments/a/b"));
        assert!(!ok(Method::POST, "infra/segments/web"));
        assert!(!ok(
            Method::GET,
            "infra/sites/default/enforcement-points/default/edge-transport-node-profiles"
        ));
    }
}
