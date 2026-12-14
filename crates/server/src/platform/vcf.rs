//! VMware Cloud Foundation through its SDDC Manager (client: `crates/clients/vcf`).

use axum::http::StatusCode;
use chrono::{Duration, Utc};
use rassvet_ext_api::ApiError;
use rassvet_vcf_client::{Error, Tokens, Vcf};

use super::{Product, Stat, Summary, api_error};
use crate::api::{SelectedCloud, SessionId};
use crate::{
    config::Platform,
    session::{CloudLogin, LinkedVcenter, VcfLogin},
    state::{AppState, Cloud},
};

/// SDDC Manager refresh tokens last 24 hours by default: the login lasts as long.
const REFRESH_HOURS: i64 = 24;

fn err(e: Error) -> ApiError {
    match e {
        Error::Unauthorized(m) => ApiError::new(StatusCode::UNAUTHORIZED, m),
        other => api_error(other.status(), other.to_string()),
    }
}

/// Sign in to the SDDC Manager, then with the same account to every workload domain's vCenter
/// Server (the password is used here and not kept). A vCenter that refuses or can't be
/// reached doesn't fail the sign-in: it is listed with its error.
pub async fn login(
    cloud: &Cloud,
    c: &Vcf,
    username: &str,
    password: &str,
) -> Result<CloudLogin, ApiError> {
    let tokens = c.login(username, password).await.map_err(|e| match e {
        Error::Unauthorized(_) => ApiError::new(
            StatusCode::UNAUTHORIZED,
            "the user name or password was not accepted",
        ),
        other => err(other),
    })?;
    let vcenters = match c.vcenters(&tokens).await {
        Ok(list) => {
            let mut set = tokio::task::JoinSet::new();
            for v in list {
                let url = vcenter_url(cloud, &v.fqdn);
                let vs = rassvet_vsphere_client::Vsphere::new(cloud.http.clone(), &url);
                let (user, pass) = (username.to_owned(), password.to_owned());
                set.spawn(async move {
                    let (session, error) = match vs
                        .login(rassvet_vsphere_client::Product::Vcenter, &user, &pass)
                        .await
                    {
                        Ok(s) => (Some(s), None),
                        Err(e) => {
                            tracing::warn!(vcenter = %v.fqdn, error = %e, "vCenter sign-in failed");
                            (None, Some(e.to_string()))
                        }
                    };
                    LinkedVcenter {
                        id: v.id,
                        fqdn: v.fqdn,
                        domain_id: v.domain.map(|d| d.id),
                        url,
                        session,
                        error,
                    }
                });
            }
            let mut out: Vec<LinkedVcenter> = set.join_all().await;
            out.sort_by(|a, b| a.fqdn.cmp(&b.fqdn));
            out
        }
        Err(e) => {
            tracing::warn!(error = %e, "listing the vCenter Servers failed");
            vec![]
        }
    };
    Ok(CloudLogin::Vcf(VcfLogin {
        user: username.to_owned(),
        tokens,
        expires_at: Utc::now() + Duration::hours(REFRESH_HOURS),
        vcenters,
    }))
}

/// Where Rassvet reaches the vCenter known to the SDDC Manager as `fqdn`.
fn vcenter_url(cloud: &Cloud, fqdn: &str) -> String {
    cloud
        .cfg
        .vcenter_urls
        .get(fqdn)
        .cloned()
        .unwrap_or_else(|| format!("https://{fqdn}"))
}

/// A valid access token: the session's, or a refreshed one (then saved in the session).
async fn access(
    st: &AppState,
    sid: &str,
    cloud_id: &str,
    c: &Vcf,
    l: &VcfLogin,
) -> Result<Tokens, ApiError> {
    if !l.tokens.access_expired() {
        return Ok(l.tokens.clone());
    }
    let fresh = c.refresh(&l.tokens).await.map_err(err)?;
    st.sessions
        .update(sid, |s| {
            if let Some(CloudLogin::Vcf(v)) = s.logins.get_mut(cloud_id) {
                v.tokens = fresh.clone();
            }
        })
        .await
        .ok_or_else(|| ApiError::new(StatusCode::UNAUTHORIZED, "session expired"))?;
    Ok(fresh)
}

pub async fn summary(
    st: &AppState,
    sid: &str,
    cloud_id: &str,
    c: &Vcf,
    l: &VcfLogin,
) -> Result<Summary, ApiError> {
    let t = access(st, sid, cloud_id, c, l).await?;
    let (managers, domains, clusters, hosts, vcenters, nsx) = tokio::join!(
        c.sddc_managers(&t),
        c.domains(&t),
        c.clusters(&t),
        c.hosts(&t),
        c.vcenters(&t),
        c.nsxt_clusters(&t),
    );
    let mut warnings = Vec::new();
    let managers = take(&mut warnings, "SDDC Manager", managers)?;
    let domains = take(&mut warnings, "Workload domains", domains)?;
    let clusters = take(&mut warnings, "Clusters", clusters)?;
    let hosts = take(&mut warnings, "Hosts", hosts)?;
    let vcenters = take(&mut warnings, "vCenter Servers", vcenters)?;
    let nsx = take(&mut warnings, "NSX Managers", nsx)?;

    let mut stats = Vec::new();
    if let Some(d) = domains {
        let mgmt = d
            .iter()
            .filter(|x| x.kind.as_deref() == Some("MANAGEMENT"))
            .count();
        stats.push(Stat {
            id: "domains",
            label: "Workload domains",
            value: d.len() as u64,
            detail: Some(format!("{mgmt} management, {} VI", d.len() - mgmt)),
        });
    }
    if let Some(c) = clusters {
        stats.push(Stat {
            id: "clusters",
            label: "Clusters",
            value: c.len() as u64,
            detail: None,
        });
    }
    if let Some(h) = hosts {
        let assigned = h
            .iter()
            .filter(|x| x.status.as_deref() == Some("ASSIGNED"))
            .count();
        stats.push(Stat {
            id: "hosts",
            label: "Hosts",
            value: h.len() as u64,
            detail: Some(format!("{assigned} assigned, {} free", h.len() - assigned)),
        });
    }
    if let Some(v) = vcenters {
        stats.push(Stat {
            id: "vcenters",
            label: "vCenter Servers",
            value: v.len() as u64,
            detail: None,
        });
    }
    if let Some(n) = nsx {
        stats.push(Stat {
            id: "nsx",
            label: "NSX Managers",
            value: n.len() as u64,
            detail: None,
        });
    }
    for v in &l.vcenters {
        if let Some(e) = &v.error {
            warnings.push(format!(
                "vCenter Server {}: not signed in ({e}); its virtual machines are not shown",
                v.fqdn
            ));
        }
    }
    let manager = managers.and_then(|m| m.into_iter().next());
    Ok(Summary {
        platform: Platform::Vcf,
        product: Some(Product {
            name: match manager.as_ref().and_then(|m| m.fqdn.clone()) {
                Some(fqdn) => format!("SDDC Manager {fqdn}"),
                None => "SDDC Manager".into(),
            },
            version: manager.and_then(|m| m.version),
            build: None,
        }),
        stats,
        warnings,
        notes: vec![],
    })
}

/// A list for the summary: an error becomes a warning, except a session the endpoint no
/// longer knows, which stops the summary (the caller signs the cloud out).
fn take<T>(
    warnings: &mut Vec<String>,
    label: &str,
    r: Result<T, Error>,
) -> Result<Option<T>, ApiError> {
    match r {
        Ok(v) => Ok(Some(v)),
        Err(Error::Unauthorized(m)) => Err(ApiError::new(axum::http::StatusCode::UNAUTHORIZED, m)),
        Err(e) => {
            warnings.push(format!("{label}: {e}"));
            Ok(None)
        }
    }
}

/// SDDC Manager resources the VCF pages may reach through [`gateway`] (first segment after
/// `/v1/`). Tokens and credentials (which hold passwords) are not among them.
const RESOURCES: &[&str] = &[
    "sddc-managers",
    "domains",
    "clusters",
    "hosts",
    "network-pools",
    "vcenters",
    "nsxt-clusters",
    "edge-clusters",
    "tasks",
    "bundles",
    "releases",
    "upgradables",
    "upgrades",
    "personalities",
    "avns",
    "system",
];

/// Whether `path` (after `/api/platform/vcf/`) may be forwarded.
pub(crate) fn allowed(path: &str) -> bool {
    let first = path.split('/').next().unwrap_or_default();
    !path.contains("..") && RESOURCES.contains(&first)
}

/// `ANY /api/platform/vcf/{*path}`: forwards to the SDDC Manager's `/v1/{path}` with the
/// session's access token (refreshed when needed). The answer's JSON is passed through.
pub async fn gateway(
    axum::extract::State(st): axum::extract::State<AppState>,
    sid_ext: Option<axum::Extension<SessionId>>,
    selected: Option<axum::Extension<SelectedCloud>>,
    method: axum::http::Method,
    axum::extract::Path(path): axum::extract::Path<String>,
    uri: axum::http::Uri,
    body: axum::body::Bytes,
) -> Result<(StatusCode, axum::Json<serde_json::Value>), ApiError> {
    if !allowed(&path) {
        return Err(ApiError::new(
            StatusCode::NOT_FOUND,
            format!("/v1/{path} is not available through Rassvet"),
        ));
    }
    let (sid, cloud_id, cloud, login) = super::resolve(&st, sid_ext, selected).await?;
    let (crate::state::Client::Vcf(c), CloudLogin::Vcf(l)) = (&cloud.client, &login) else {
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            "this is not a VMware Cloud Foundation cloud",
        ));
    };
    let body = if body.is_empty() {
        None
    } else {
        Some(serde_json::from_slice(&body).map_err(|e| {
            ApiError::new(StatusCode::BAD_REQUEST, format!("invalid JSON body: {e}"))
        })?)
    };
    let target = match uri.query() {
        Some(q) => format!("/v1/{path}?{q}"),
        None => format!("/v1/{path}"),
    };
    let method = reqwest::Method::from_bytes(method.as_str().as_bytes())
        .map_err(|_| ApiError::new(StatusCode::METHOD_NOT_ALLOWED, "method not allowed"))?;
    let result = async {
        let t = access(&st, &sid, &cloud_id, c, l).await?;
        let (status, value) = c.send(&t, method, &target, body).await.map_err(err)?;
        let status = StatusCode::from_u16(status.as_u16()).unwrap_or(StatusCode::OK);
        Ok((status, axum::Json(value)))
    }
    .await;
    super::signed_out_on_401(&st, &sid, &cloud_id, &cloud, result).await
}

#[cfg(test)]
mod tests {
    #[test]
    fn gateway_allowlist() {
        for ok in [
            "domains",
            "hosts/abc",
            "network-pools/1/networks",
            "tasks/x",
            "system/ntp-configuration",
        ] {
            assert!(super::allowed(ok), "{ok}");
        }
        for no in [
            "tokens",
            "credentials",
            "credentials/x",
            "domains/../tokens",
            "",
        ] {
            assert!(!super::allowed(no), "{no}");
        }
    }
}
