//! VMware Cloud Foundation through its SDDC Manager (client: `crates/clients/vcf`).

use axum::http::StatusCode;
use chrono::{Duration, Utc};
use rassvet_ext_api::ApiError;
use rassvet_vcf_client::{Error, Tokens, Vcf};

use super::capabilities::State;
use super::rules::{self, Kind, Rule};
use super::{Product, Stat, Summary, api_error, audit};
use crate::api::{SelectedCloud, SessionId};
use crate::{
    config::Platform,
    session::{CloudLogin, LinkedVcenter, VcfLogin},
    state::{AppState, Cloud},
};

/// SDDC Manager refresh tokens last 24 hours by default: the login lasts as long.
const REFRESH_HOURS: i64 = 24;

pub(crate) fn err(e: Error) -> ApiError {
    match e {
        Error::Unauthorized(m) => ApiError::new(StatusCode::UNAUTHORIZED, m),
        other => api_error(other.status(), other.to_string()),
    }
}

/// Sign in to the SDDC Manager, then with the same account to every workload domain's vCenter
/// Server and NSX Manager (`nsx_auth`; the password is used here and not kept). A vCenter that refuses or can't be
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
    let vcenters =
        match c.vcenters(&tokens).await {
            Ok(list) => {
                let mut set = tokio::task::JoinSet::new();
                for v in list {
                    if let Err(why) = cloud.cfg.may_sign_in_to(&v.fqdn) {
                        tracing::warn!(vcenter = %v.fqdn, "vCenter not signed in to: {why}");
                        set.spawn(async move {
                            LinkedVcenter {
                                id: v.id,
                                url: String::new(),
                                fqdn: v.fqdn,
                                domain_id: v.domain.map(|d| d.id),
                                session: None,
                                error: Some(why),
                                error_kind: Some(State::NotConfigured),
                            }
                        });
                        continue;
                    }
                    let url = vcenter_url(cloud, &v.fqdn);
                    let vs = rassvet_vsphere_client::Vsphere::new(cloud.http.clone(), &url);
                    let (user, pass) = (username.to_owned(), password.to_owned());
                    set.spawn(async move {
                    let (session, error, error_kind) = match vs
                        .login(rassvet_vsphere_client::Product::Vcenter, &user, &pass)
                        .await
                    {
                        Ok(s) => (Some(s), None, None),
                        Err(e) => {
                            tracing::warn!(vcenter = %v.fqdn, error = %e, "vCenter sign-in failed");
                            (None, Some(e.to_string()), Some(State::from_status(e.status())))
                        }
                    };
                    LinkedVcenter {
                        id: v.id,
                        fqdn: v.fqdn,
                        domain_id: v.domain.map(|d| d.id),
                        url,
                        session,
                        error,
                        error_kind,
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
    let nsx = super::nsx::sign_in(cloud, c, &tokens, username, password).await;
    // The account as vCenter spells it (the same SSO account signed in to every vCenter):
    // the SDDC Manager's user list is matched on that, not on an alias that was typed.
    let verified = vcenters
        .iter()
        .filter_map(|v| v.session.as_ref())
        .find(|s| s.user_verified)
        .map(|s| s.user.clone());
    let role = role(cloud, c, &tokens, verified.as_deref(), &vcenters).await;
    Ok(CloudLogin::Vcf(VcfLogin {
        role,
        user_verified: verified.is_some(),
        user: verified.unwrap_or_else(|| username.to_owned()),
        tokens,
        expires_at: Utc::now() + Duration::hours(REFRESH_HOURS),
        vcenters,
        nsx,
        ext: Default::default(),
    }))
}

/// The account's role: its SDDC Manager role (when the user list names it), else whether it
/// is an admin of one of the instance's vCenter Servers (roles given through SSO groups).
async fn role(
    cloud: &Cloud,
    c: &Vcf,
    tokens: &Tokens,
    verified: Option<&str>,
    vcenters: &[LinkedVcenter],
) -> super::roles::PlatformRole {
    use super::roles::{PlatformRole, sddc_admin, sddc_role};
    let sddc = match verified {
        Some(user) => {
            let (users, roles) = tokio::join!(
                c.get::<serde_json::Value>(tokens, "/v1/users"),
                c.get::<serde_json::Value>(tokens, "/v1/roles")
            );
            match (users, roles) {
                (Ok(u), Ok(r)) => sddc_role(&u, &r, user),
                (Err(e), _) | (_, Err(e)) => {
                    tracing::debug!(error = %e, "the SDDC Manager's users or roles could not be read");
                    None
                }
            }
        }
        None => None,
    };
    if let Some(r) = sddc.as_deref().filter(|r| sddc_admin(r)) {
        return PlatformRole {
            admin: true,
            label: Some(format!("SDDC Manager {r}")),
        };
    }
    for v in vcenters {
        let Some(s) = &v.session else { continue };
        let vs = rassvet_vsphere_client::Vsphere::new(cloud.http.clone(), &v.url);
        let r = super::roles::of_vcenter(&vs, s).await;
        if r.admin {
            return PlatformRole {
                admin: true,
                label: Some(format!("vCenter administrator ({})", v.fqdn)),
            };
        }
    }
    PlatformRole {
        admin: false,
        label: Some(match sddc {
            Some(r) => format!("SDDC Manager {r}"),
            None => "VCF user".into(),
        }),
    }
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
pub(crate) async fn access(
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

/// SDDC Manager calls (`/v1/<path>`) the VCF pages make (VMware Cloud Foundation API
/// reference). Tokens and credentials (which hold passwords) are not among them.
pub(crate) const RULES: &[Rule] = &[
    Rule::get("sddc-managers"),
    Rule::get("sddc-managers/{id}"),
    Rule::get("domains"),
    Rule::get("domains/{id}"),
    Rule::get("clusters"),
    Rule::get("clusters/{id}"),
    Rule::get("hosts"),
    Rule::get("hosts/{id}"),
    Rule::get("network-pools"),
    Rule::get("network-pools/{id}"),
    Rule::get("network-pools/{id}/networks"),
    Rule::get("vcenters"),
    Rule::get("vcenters/{id}"),
    Rule::get("nsxt-clusters"),
    Rule::get("nsxt-clusters/{id}"),
    Rule::get("edge-clusters"),
    Rule::get("edge-clusters/{id}"),
    // Validation results (POSTs that start them are below, or in `vcf_ops` for specs with
    // passwords).
    Rule::get("domains/validations/{id}"),
    Rule::get("clusters/validations/{id}"),
    Rule::get("clusters/{id}/validations/{id}"),
    Rule::get("edge-clusters/validations/{id}"),
    // Certificates (no private keys pass: SDDC Manager makes them with the CSRs) and the
    // certificate authority settings (a Microsoft CA's secret is write-only).
    Rule::get("domains/{id}/resource-certificates"),
    Rule::get("domains/{id}/resource-certificates/validations/{id}"),
    Rule::get("domains/{id}/certificates"),
    Rule::get("domains/{id}/csrs"),
    Rule::get("certificate-authorities"),
    Rule::get("certificate-authorities/{id}"),
    // Backups (the SFTP password and the passphrase are never answered).
    Rule::get("system/backup-configuration"),
    // Password expiry checks; credential lists go through `vcf_ops`, which removes passwords.
    Rule::get("credentials/expirations/{id}"),
    // Upgrades (per-upgrade prechecks, deprecated in 9.1, are not used: check sets are).
    Rule::get("system/upgradables"),
    Rule::get("upgradables/domains/{id}"),
    Rule::get("upgrades"),
    Rule::get("upgrades/{id}"),
    // Upgrade prechecks as check sets (`/v1/system/check-sets`, in VCF 5.2 and 9.x; the older
    // `/v1/system/prechecks` was deprecated in 5.2 and removed in 9.0).
    Rule::get("system/check-sets/{id}"),
    // System settings: DNS, NTP, depot (its password comes back null, hidden anyway).
    Rule::get("system/dns-configuration"),
    Rule::get("system/dns-configuration/validations/{id}"),
    Rule::get("system/ntp-configuration"),
    Rule::get("system/ntp-configuration/validations/{id}"),
    Rule::get("system/settings/depot"),
    // Licenses, users and roles (service users' API keys are hidden), cluster images.
    Rule::get("license-keys"),
    Rule::get("license-keys/{id}"),
    Rule::get("license-keys/product-types"),
    Rule::get("users"),
    Rule::get("roles"),
    Rule::get("sso-domains"),
    Rule::get("personalities"),
    Rule::get("personalities/{id}"),
    // Health checks (the result tar.gz is served by vcf-ops).
    Rule::get("system/health-summary"),
    Rule::get("system/health-summary/{id}"),
    Rule::get("tasks"),
    Rule::get("tasks/{id}"),
    Rule::get("bundles"),
    Rule::get("bundles/{id}"),
    // Changes: delete a workload domain (mark, then delete),
    // commission / decommission hosts, network pools, bundle download, task retry / cancel.
    Rule::patch("domains/{id}"),
    Rule::delete("domains/{id}"),
    Rule::post("hosts"),
    Rule::delete("hosts"),
    Rule::post("network-pools"),
    Rule::delete("network-pools/{id}"),
    Rule::patch("bundles/{id}"),
    Rule::patch("tasks/{id}"),
    Rule::delete("tasks/{id}"),
    // Clusters: create, expand / shrink / rename / mark for deletion, delete; each with its
    // validation. Their specs hold no passwords. Domain and edge cluster creation carry
    // appliance passwords: see `vcf_ops`.
    Rule::post("clusters/validations").reads_only(),
    Rule::post("clusters"),
    Rule::post("clusters/{id}/validations").reads_only(),
    Rule::patch("clusters/{id}"),
    Rule::delete("clusters/{id}"),
    // Certificates: CSRs, generate with the CA, install, upload signed ones (validated first).
    Rule::put("domains/{id}/csrs"),
    Rule::put("domains/{id}/certificates"),
    Rule::patch("domains/{id}/certificates"),
    Rule::put("domains/{id}/resource-certificates/validations").reads_only(),
    Rule::put("domains/{id}/resource-certificates"),
    Rule::put("certificate-authorities"),
    Rule::patch("certificate-authorities"),
    Rule::delete("certificate-authorities/{id}"),
    // Backups: settings and a backup now.
    Rule::put("system/backup-configuration"),
    Rule::patch("system/backup-configuration"),
    Rule::post("backups/tasks"),
    // Passwords: check expiry (reads only), cancel a rotation task.
    Rule::post("credentials/expirations").reads_only(),
    Rule::delete("credentials/tasks/{id}"),
    // Upgrades: plan / schedule, reschedule, prechecks (they only read).
    Rule::post("upgrades"),
    Rule::patch("upgrades/{id}"),
    Rule::post("system/check-sets/queries").reads_only(),
    // Starting a check-set run creates a job: a change (audited, not for viewers).
    Rule::post("system/check-sets"),
    // DNS and NTP (validate first), depot account.
    Rule::post("system/dns-configuration/validations").reads_only(),
    Rule::put("system/dns-configuration"),
    Rule::post("system/ntp-configuration/validations").reads_only(),
    Rule::put("system/ntp-configuration"),
    Rule::put("system/settings/depot"),
    Rule::delete("system/settings/depot"),
    // Licenses, users, cluster images.
    Rule::post("license-keys"),
    Rule::delete("license-keys/{id}"),
    Rule::post("users"),
    Rule::delete("users/{id}"),
    Rule::post("personalities"),
    Rule::delete("personalities"),
    Rule::post("system/health-summary").reads_only(),
];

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
    let kind = rules::check(RULES, &method, &path, uri.query(), &format!("/v1/{path}"))?;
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
    let target = match rules::canonical_query(uri.query()) {
        Some(q) => format!("/v1/{path}?{q}"),
        None => format!("/v1/{path}"),
    };
    let shown = format!("SDDC Manager {target}");
    let verb = method.clone();
    let method = reqwest::Method::from_bytes(method.as_str().as_bytes())
        .map_err(|_| ApiError::new(StatusCode::METHOD_NOT_ALLOWED, "method not allowed"))?;
    let result = async {
        let t = access(&st, &sid, &cloud_id, c, l).await?;
        let (status, mut value) = c.send(&t, method, &target, body).await.map_err(err)?;
        hide_secrets(&mut value);
        let status = StatusCode::from_u16(status.as_u16()).unwrap_or(StatusCode::OK);
        Ok((status, axum::Json(value)))
    }
    .await;
    if kind == Kind::Change {
        audit(&cloud_id, &l.user, &verb, &shown, &result);
    }
    super::signed_out_on_401(&st, &sid, &cloud_id, &cloud, result).await
}

/// Replaces values under keys that hold secrets (`*password*`, `*secret*`, `*passphrase*`,
/// `apiKey`) with "(hidden)", whatever the answer: none of the allowed calls should carry one,
/// and this keeps it so if an SDDC Manager version adds one.
pub(crate) fn hide_secrets(v: &mut serde_json::Value) {
    match v {
        serde_json::Value::Object(m) => {
            for (k, x) in m.iter_mut() {
                let l = k.to_ascii_lowercase();
                if (l.contains("password")
                    || l.contains("secret")
                    || l.contains("passphrase")
                    || l == "apikey"
                    || l == "privatekey"
                    || l == "private_key")
                    && !x.is_null()
                {
                    *x = serde_json::Value::String("(hidden)".into());
                } else {
                    hide_secrets(x);
                }
            }
        }
        serde_json::Value::Array(a) => a.iter_mut().for_each(hide_secrets),
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use axum::http::Method;

    fn ok(m: Method, p: &str) -> bool {
        super::rules::check(super::RULES, &m, p, None, p).is_ok()
    }

    #[test]
    fn gateway_rules() {
        for p in [
            "domains",
            "hosts/abc",
            "network-pools/1/networks",
            "tasks/x",
        ] {
            assert!(ok(Method::GET, p), "{p}");
        }
        for p in [
            "tokens",
            "credentials",
            "credentials/x",
            "domains/../tokens",
            "system/settings",
            "",
        ] {
            assert!(!ok(Method::GET, p), "{p}");
        }
        assert!(ok(Method::DELETE, "tasks/t-1"));
        assert!(ok(Method::POST, "hosts"));
        // Not exposed: creating domains here, changing hosts, credentials.
        assert!(!ok(Method::POST, "domains"));
        assert!(ok(Method::POST, "clusters"));
        assert!(ok(Method::POST, "clusters/validations"));
        assert!(ok(Method::GET, "clusters/c-1/validations/v-1"));
        assert!(ok(
            Method::DELETE,
            "license-keys/AAAAA-BBBBB-CCCCC-DDDDD-EEEEE"
        ));
        assert!(ok(Method::GET, "system/upgradables"));
        assert!(ok(Method::PATCH, "upgrades/u-1"));
        assert!(!ok(Method::PATCH, "users/u-1"));
        assert!(!ok(Method::PUT, "system/settings"));
        let kind = |m: Method, p: &str| super::rules::check(super::RULES, &m, p, None, p).unwrap();
        assert_eq!(
            kind(Method::POST, "system/check-sets"),
            super::rules::Kind::Change
        );
        assert_eq!(
            kind(Method::POST, "system/check-sets/queries"),
            super::rules::Kind::Read
        );
        assert!(ok(Method::GET, "system/check-sets/run-1"));
        // Removed in VCF 9.0.
        assert!(!ok(Method::POST, "system/prechecks"));
        assert_eq!(kind(Method::POST, "upgrades"), super::rules::Kind::Change);
        assert!(ok(Method::PATCH, "clusters/c-1"));
        assert!(ok(Method::DELETE, "clusters/c-1"));
        // Specs with passwords go through `vcf_ops`, never the plain gateway.
        assert!(!ok(Method::POST, "domains/validations"));
        assert!(!ok(Method::POST, "edge-clusters"));
        assert!(!ok(Method::POST, "edge-clusters/validations"));
        assert!(!ok(Method::PATCH, "hosts/h-1"));
        assert!(!ok(Method::PATCH, "credentials"));
        assert!(!ok(Method::DELETE, "domains"));
        // Credentials only through `vcf_ops` (passwords removed); changes only as rotations there.
        assert!(!ok(Method::GET, "credentials/tasks"));
        assert!(!ok(
            Method::GET,
            "credentials/tasks/t-1/resource-credentials"
        ));
        assert!(ok(Method::DELETE, "credentials/tasks/t-1"));
        assert!(ok(Method::PUT, "domains/d-1/csrs"));
        assert!(ok(Method::PATCH, "system/backup-configuration"));
        assert!(!ok(Method::POST, "restores/tasks"));
        let mut v = serde_json::json!({"a": [{"password": "x", "apiKey": "k", "n": {"passphrase": "p"}}], "username": "u"});
        super::hide_secrets(&mut v);
        assert_eq!(v["a"][0]["password"], "(hidden)");
        assert_eq!(v["a"][0]["apiKey"], "(hidden)");
        assert_eq!(v["a"][0]["n"]["passphrase"], "(hidden)");
        assert_eq!(v["username"], "u");
    }
}
