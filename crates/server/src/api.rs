//! Core JSON API: clouds, login/logout, session, cloud/project/region switching, navigation.
//!
//! Clouds are OpenStack (Keystone), VMware vCenter / ESXi or VMware Cloud Foundation
//! (`[[cloud]] platform`): sign-in goes to the cloud's platform; the platform-specific parts
//! of other platforms live in `platform/`.
//!
//! A session can be signed in to several clouds at once (`POST /session/clouds` adds one);
//! each request names its cloud, so switching clouds needs no new sign-in.

use rassvet_ext_api::vmware::Target;
use std::{collections::BTreeMap, sync::Arc};

use axum::{
    Json, Router,
    extract::{Path, Request, State},
    http::{HeaderValue, Method, StatusCode, header},
    middleware::Next,
    response::{IntoResponse, Response},
    routing::{delete, get, post, put},
};
use axum_extra::extract::{
    CookieJar,
    cookie::{Cookie, SameSite},
};
use chrono::Utc;
use rassvet_ext_api::{ApiError, Manifest, NavItem, NavSection, RequestContext};
use rassvet_os_client::{AuthMethod, IdName, ProjectRef, Scope};
use serde::{Deserialize, Serialize};

use crate::{
    config::Platform,
    nav,
    session::{CloudLogin, OsLogin, Session, cookie_name},
    state::AppState,
};

/// Header the UI sends on every mutating request (CSRF defence in depth on top of
/// the SameSite=Strict cookie).
pub const CSRF_HEADER: &str = "x-rassvet-csrf";

/// Header naming the cloud of a request: each browser tab works on one of the session's clouds.
pub const CLOUD_HEADER: &str = "x-rassvet-cloud";
/// Query parameter doing the same for plain links (downloads), which can't send headers.
const CLOUD_PARAM: &str = "rassvet_cloud";

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/clouds", get(clouds))
        .route("/auth/login", post(login))
        .route("/auth/logout", post(logout))
        .route("/session", get(session))
        .route("/session/clouds", post(add_cloud))
        .route("/session/clouds/{cloud}", delete(sign_out_cloud))
        .route("/session/cloud", post(switch_cloud))
        .route("/session/project", post(switch_project))
        .route("/session/region", post(switch_region))
        .route("/session/prefs/{key}", put(put_pref))
        .route("/nav", get(nav_items))
        .nest("/platform", crate::platform::router())
        .nest("/identity", crate::identity::router())
        .nest("/image", crate::image::router())
        .nest("/key-manager", crate::barbican::router())
        .nest("/object-store", crate::swift::router())
        .route(
            "/os/{service}/{*path}",
            axum::routing::any(crate::gateway::handle),
        )
        .route("/compute/launch", post(crate::compute::launch))
        .route("/compute/keypairs", post(crate::keypair::create))
        .route(
            "/compute/servers/{id}",
            axum::routing::delete(crate::compute::delete_server),
        )
        .route("/placement/capacity", get(crate::compute::capacity))
}

/// Whether a state-changing request may come from where the browser says it comes from.
/// `Sec-Fetch-Site` is set by every current browser and can't be forged by page script;
/// only the UI's own origin (or no browser context, e.g. curl) is accepted.
fn cross_site(req: &Request) -> bool {
    req.headers()
        .get("sec-fetch-site")
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| !matches!(v, "same-origin" | "none"))
}

/// Middleware for `/api/*`: CSRF checks + inject [`RequestContext`] for live sessions.
/// API responses are never cached (they carry secrets: keys, credentials, payloads).
pub async fn session_layer(
    State(st): State<AppState>,
    jar: CookieJar,
    req: Request,
    next: Next,
) -> Response {
    let mut res = session_layer_inner(st, jar, req, next).await;
    res.headers_mut()
        .entry(header::CACHE_CONTROL)
        .or_insert(HeaderValue::from_static("no-store"));
    res
}

async fn session_layer_inner(
    st: AppState,
    jar: CookieJar,
    mut req: Request,
    next: Next,
) -> Response {
    if !matches!(*req.method(), Method::GET | Method::HEAD | Method::OPTIONS) {
        if req.headers().get(CSRF_HEADER).is_none() {
            return ApiError::new(StatusCode::FORBIDDEN, "missing CSRF header").into_response();
        }
        if cross_site(&req) {
            return ApiError::new(StatusCode::FORBIDDEN, "cross-site request refused")
                .into_response();
        }
    }
    let requested = requested_cloud(&mut req);
    if let Some(sid) = jar
        .get(cookie_name(st.config.server.secure_cookies))
        .map(|c| c.value().to_owned())
        && let Some(s) = st.sessions.get(&sid).await
    {
        // A request for a cloud this session isn't signed in to gets no context (401),
        // never another cloud's: the tab's cached ids and names belong to that cloud.
        let cloud_id = requested.unwrap_or_else(|| s.active.clone());
        if let Some(login) = s.logins.get(&cloud_id)
            && let Some(cloud) = st.by_id.get(&cloud_id)
        {
            match login.openstack() {
                Some(l) => {
                    req.extensions_mut().insert(RequestContext {
                        cloud_id: cloud.cfg.id.clone(),
                        auth_url: cloud.cfg.auth_url.clone(),
                        http: cloud.http.clone(),
                        token: l.token.clone(),
                        region: l.region.clone(),
                        interface: cloud.cfg.interface,
                        // admin_scope = "project" (also after a config change): never the
                        // system token, even one a stored session still holds.
                        system_token: l.system.clone().filter(|_| {
                            cloud.cfg.admin_scope != crate::config::AdminScope::Project
                        }),
                    });
                }
                // vCenter / VCF: extensions that serve VMware clouds get a VMware session
                // (`rassvet_ext_api::vmware::VmwareContext`), never credentials.
                None if req.uri().path().starts_with("/ext/")
                    && let Some(vs) = req
                        .uri()
                        .path()
                        .strip_prefix("/ext/")
                        .and_then(|p| p.split('/').next())
                        .and_then(|id| {
                            crate::platform::ext::session_for(&st, &sid, cloud, login, id)
                        }) =>
                {
                    req.extensions_mut().insert(vs);
                }
                // vCenter, ESXi, VCF: no OpenStack API behind them. A clear answer instead of
                // the 401 a missing context would give (the UI reads 401 as "signed out").
                None if !crate::platform::allowed_path(req.uri().path()) => {
                    return ApiError::new(
                        StatusCode::CONFLICT,
                        format!(
                            "{} is a {} cloud: this OpenStack API is not available on it",
                            cloud.cfg.name,
                            cloud.cfg.platform.label()
                        ),
                    )
                    .into_response();
                }
                None => {}
            }
            // vCenter / ESXi / VCF: the platform's role (admin-only calls, see `platform::roles`).
            if let Some(role) = login.platform_role()
                && let Err(msg) = crate::platform::roles::allows(role.admin, req.uri().path())
            {
                return ApiError::new(StatusCode::FORBIDDEN, msg).into_response();
            }
            req.extensions_mut()
                .insert(CloudPlatform(cloud.cfg.platform));
        }
        req.extensions_mut().insert(SessionId(sid));
        req.extensions_mut().insert(SelectedCloud(cloud_id));
    }
    next.run(req).await
}

/// The cloud a request is for: the `X-Rassvet-Cloud` header the UI sends from each tab, or
/// `?rassvet_cloud=` on plain links (downloads), which is removed before routing.
fn requested_cloud(req: &mut Request) -> Option<String> {
    if let Some(v) = req.headers().get(CLOUD_HEADER) {
        return v.to_str().ok().map(str::to_owned);
    }
    let query = req.uri().query()?;
    let mut found = None;
    let rest: Vec<&str> = query
        .split('&')
        .filter(|kv| {
            match kv
                .strip_prefix(CLOUD_PARAM)
                .and_then(|v| v.strip_prefix('='))
            {
                Some(v) => {
                    found = Some(v.to_owned());
                    false
                }
                None => true,
            }
        })
        .collect();
    let found = found?;
    let path = req.uri().path();
    let pq = match rest.is_empty() {
        true => path.to_owned(),
        false => format!("{path}?{}", rest.join("&")),
    };
    let mut parts = req.uri().clone().into_parts();
    parts.path_and_query = pq.parse().ok();
    if let Ok(uri) = axum::http::Uri::from_parts(parts) {
        *req.uri_mut() = uri;
    }
    Some(found)
}

#[derive(Clone)]
pub struct SessionId(pub String);

/// Platform of the request's cloud, when the session is signed in to it.
#[derive(Clone, Copy)]
pub struct CloudPlatform(pub Platform);

/// The cloud the request is for (see [`requested_cloud`]), whether or not the session is
/// signed in to it.
#[derive(Clone)]
pub struct SelectedCloud(pub String);

fn sid(req_sid: Option<axum::Extension<SessionId>>) -> Result<String, ApiError> {
    req_sid
        .map(|e| e.0.0)
        .ok_or_else(|| ApiError::new(StatusCode::UNAUTHORIZED, "not logged in"))
}

// ---------------------------------------------------------------------------

/// Rassvet's version: `RASSVET_VERSION` at build time (e.g. a release tag), else the crate version.
pub const VERSION: &str = match option_env!("RASSVET_VERSION") {
    Some(v) => v,
    None => env!("CARGO_PKG_VERSION"),
};

#[derive(Serialize)]
struct CloudInfo<'a> {
    id: &'a str,
    name: &'a str,
    /// Picks the sign-in form: openstack | vcenter | esxi | vcf.
    platform: Platform,
    default_domain: &'a str,
}

async fn clouds(State(st): State<AppState>) -> Json<serde_json::Value> {
    let list: Vec<CloudInfo> = st
        .clouds
        .iter()
        .map(|c| CloudInfo {
            id: &c.cfg.id,
            name: &c.cfg.name,
            platform: c.cfg.platform,
            default_domain: &c.cfg.default_domain,
        })
        .collect();
    Json(serde_json::json!({ "clouds": list, "version": VERSION }))
}

#[derive(Deserialize)]
#[serde(tag = "method", rename_all = "snake_case")]
enum LoginRequest {
    Password {
        cloud: String,
        domain: Option<String>,
        username: String,
        password: String,
        project_id: Option<String>,
        /// TOTP passcode, for accounts whose multi-factor rules require it (asked for after
        /// a `totp_required` answer).
        #[serde(default)]
        totp: Option<String>,
    },
    ApplicationCredential {
        cloud: String,
        id: String,
        secret: String,
    },
}

#[derive(Serialize)]
pub struct SessionInfo {
    cloud: IdName,
    /// Platform of `cloud`: the UI shows OpenStack pages only for `openstack`.
    platform: Platform,
    user: ProjectRef,
    project: Option<ProjectRef>,
    roles: Vec<IdName>,
    is_admin: bool,
    /// Admin through a system-scoped token (`admin_scope`), whatever the project role.
    system_admin: bool,
    expires_at: chrono::DateTime<Utc>,
    region: Option<String>,
    regions: Vec<String>,
    projects: Vec<ProjectRef>,
    services: Vec<String>,
    can_switch_project: bool,
    /// Every cloud this session is signed in to (`cloud` is one of them).
    clouds: Vec<SignedInCloud>,
    prefs: BTreeMap<String, serde_json::Value>,
    /// Rassvet's own version, shown in the UI.
    version: &'static str,
    /// vCenter / ESXi / VCF: the account's role as the platform names it (`is_admin` says
    /// whether it gets the admin screens).
    platform_role: Option<String>,
}

#[derive(Serialize)]
struct SignedInCloud {
    id: String,
    name: String,
    platform: Platform,
    user: ProjectRef,
    project: Option<ProjectRef>,
    expires_at: chrono::DateTime<Utc>,
}

fn cloud_name(st: &AppState, id: &str) -> String {
    st.by_id
        .get(id)
        .map_or_else(|| id.to_owned(), |c| c.cfg.name.clone())
}

fn cloud_platform(st: &AppState, id: &str) -> Platform {
    st.by_id
        .get(id)
        .map_or(Platform::Openstack, |c| c.cfg.platform)
}

/// The signed-in user of a login (other platforms have no user id: the name is used).
fn login_user(l: &CloudLogin) -> ProjectRef {
    match l.openstack() {
        Some(o) => o.token.user.clone(),
        None => ProjectRef {
            id: l.user_name().to_owned(),
            name: l.user_name().to_owned(),
            domain: None,
        },
    }
}

/// The session as seen from `cloud_id`, which must be one of its clouds.
fn info(st: &AppState, s: &Session, cloud_id: &str) -> SessionInfo {
    let login = &s.logins[cloud_id];
    let clouds = s
        .logins
        .iter()
        .map(|(id, l)| SignedInCloud {
            id: id.clone(),
            name: cloud_name(st, id),
            platform: cloud_platform(st, id),
            user: login_user(l),
            project: l.openstack().and_then(|o| o.token.project.clone()),
            expires_at: l.expires_at(),
        })
        .collect();
    let cloud = IdName {
        id: cloud_id.to_owned(),
        name: cloud_name(st, cloud_id),
    };
    let platform = cloud_platform(st, cloud_id);
    let Some(l) = login.openstack() else {
        // vCenter / ESXi / VCF: no projects, regions or catalog.
        return SessionInfo {
            cloud,
            platform,
            user: login_user(login),
            project: None,
            roles: vec![],
            is_admin: login.platform_role().is_some_and(|r| r.admin),
            system_admin: false,
            expires_at: login.expires_at(),
            region: None,
            regions: vec![],
            projects: vec![],
            services: vec![],
            can_switch_project: false,
            clouds,
            prefs: s.prefs.clone(),
            version: VERSION,
            platform_role: login.platform_role().and_then(|r| r.label.clone()),
        };
    };
    SessionInfo {
        cloud,
        platform,
        user: l.token.user.clone(),
        project: l.token.project.clone(),
        roles: l.token.roles.clone(),
        is_admin: l.token.has_role("admin") || l.system.is_some(),
        system_admin: l.system.is_some(),
        expires_at: l.token.expires_at,
        region: l.region.clone(),
        regions: l.token.catalog.regions(),
        projects: l.projects.clone(),
        services: l.token.catalog.service_types(l.region.as_deref()),
        can_switch_project: l.unscoped.is_some(),
        clouds,
        prefs: s.prefs.clone(),
        version: VERSION,
        platform_role: None,
    }
}

/// The cookie that removes the session cookie (same name and attributes as when set).
pub fn clear_cookie(st: &AppState) -> Cookie<'static> {
    Cookie::build(cookie_name(st.config.server.secure_cookies))
        .path("/")
        .secure(st.config.server.secure_cookies)
        .build()
}

fn session_cookie(st: &AppState, value: String) -> Cookie<'static> {
    Cookie::build((cookie_name(st.config.server.secure_cookies), value))
        .path("/")
        .http_only(true)
        .same_site(SameSite::Strict)
        .secure(st.config.server.secure_cookies)
        .build()
}

/// Configured default region if the catalog has it, else the region with most services.
fn pick_region(
    cloud_default: Option<&str>,
    catalog: &rassvet_os_client::Catalog,
) -> Option<String> {
    match cloud_default {
        Some(r) if catalog.regions().iter().any(|x| x == r) => Some(r.to_owned()),
        _ => catalog.primary_region(),
    }
}

/// Best effort: revoke a cloud's tokens (or end its vSphere / SDDC Manager session) so they
/// can't be reused.
async fn revoke(st: &AppState, cloud_id: &str, l: &CloudLogin) {
    let Some(c) = st.by_id.get(cloud_id) else {
        return;
    };
    match (c.keystone(), l.openstack()) {
        (Some(ks), Some(l)) => {
            let _ = ks.revoke(&l.token.value).await;
            if let Some(u) = &l.unscoped {
                let _ = ks.revoke(u).await;
            }
            if let Some(t) = &l.system {
                let _ = ks.revoke(t).await;
            }
        }
        _ => {
            crate::platform::ext::sign_out_all(st, c, l).await;
            crate::platform::revoke(c, l).await
        }
    }
}

/// `POST /api/auth/login`: a new session signed in to one cloud. Signing in again from the
/// same browser ends the previous session (and its tokens) instead of leaving it alive
/// under a cookie the browser no longer sends.
async fn login(
    State(st): State<AppState>,
    jar: CookieJar,
    Json(req): Json<LoginRequest>,
) -> Response {
    let (cloud_id, login) = match sign_in(&st, req).await {
        Ok(ok) => ok,
        Err(res) => return *res,
    };
    if let Some(old) = jar
        .get(cookie_name(st.config.server.secure_cookies))
        .map(|c| c.value().to_owned())
        && let Some(prev) = st.sessions.remove(&old).await
    {
        for (id, l) in &prev.logins {
            revoke(&st, id, l).await;
        }
    }
    let s = Session::new(cloud_id.clone(), login);
    let body = info(&st, &s, &cloud_id);
    let id = st.sessions.create(s).await;
    (jar.add(session_cookie(&st, id)), Json(body)).into_response()
}

/// `POST /api/session/clouds` (same body as login): sign this session in to one more cloud,
/// or again to one it has (e.g. as another user), which becomes the active cloud.
async fn add_cloud(
    State(st): State<AppState>,
    jar: CookieJar,
    sid_ext: Option<axum::Extension<SessionId>>,
    Json(req): Json<LoginRequest>,
) -> Response {
    let id = match sid(sid_ext) {
        Ok(id) => id,
        Err(e) => return e.into_response(),
    };
    let (cloud_id, login) = match sign_in(&st, req).await {
        Ok(ok) => ok,
        Err(res) => return *res,
    };
    let mut replaced = None;
    // New credentials in the session: move it to a new id, so an id planted in the browser
    // beforehand (session fixation) doesn't end up holding them.
    let updated = st
        .sessions
        .update_and_rotate(&id, |s| {
            replaced = s.logins.insert(cloud_id.clone(), login.clone());
            s.active = cloud_id.clone();
        })
        .await;
    let Some((new_id, s)) = updated else {
        // The session ended meanwhile: don't leave the new tokens behind.
        revoke(&st, &cloud_id, &login).await;
        return ApiError::new(StatusCode::UNAUTHORIZED, "session expired").into_response();
    };
    if let Some(old) = &replaced {
        revoke(&st, &cloud_id, old).await;
    }
    (
        jar.add(session_cookie(&st, new_id)),
        Json(info(&st, &s, &cloud_id)),
    )
        .into_response()
}

/// Authenticate to one cloud, with per-account throttling of failed attempts.
async fn sign_in(st: &AppState, req: LoginRequest) -> Result<(String, CloudLogin), Box<Response>> {
    let key = match &req {
        LoginRequest::Password {
            cloud,
            domain,
            username,
            ..
        } => {
            let default = st
                .by_id
                .get(cloud)
                .map(|c| c.cfg.default_domain.as_str())
                .unwrap_or("");
            let domain = domain.as_deref().filter(|d| !d.trim().is_empty());
            crate::throttle::password_key(cloud, domain.unwrap_or(default), username)
        }
        LoginRequest::ApplicationCredential { cloud, id, .. } => {
            crate::throttle::app_cred_key(cloud, id)
        }
    };
    let attempt = match st.login_throttle.begin(&key) {
        Ok(a) => a,
        Err(wait) => {
            let mut res = ApiError::new(
                StatusCode::TOO_MANY_REQUESTS,
                "too many failed sign-ins for this account; try again later",
            )
            .into_response();
            res.headers_mut()
                .insert(header::RETRY_AFTER, HeaderValue::from(wait));
            return Err(Box::new(res));
        }
    };
    match authenticate(st, req).await {
        Ok(ok) => {
            st.login_throttle.success(&attempt);
            tracing::info!(cloud = %ok.0, user = %ok.1.user_name(), "login");
            Ok(ok)
        }
        Err(e) => {
            // A right password that only lacks the TOTP code isn't a failed attempt; a wrong
            // code is (the lockout also limits guessing codes).
            if e.status == StatusCode::UNAUTHORIZED && e.code != Some(TOTP_REQUIRED) {
                st.login_throttle.failure(&attempt);
                tracing::info!(account = %key, "sign-in failed");
            }
            Err(Box::new(e.into_response()))
        }
    }
}

/// `error.code` when the account needs a TOTP code (sign in again with `totp`).
const TOTP_REQUIRED: &str = "totp_required";
/// `error.code` when the TOTP code given was refused.
const TOTP_INVALID: &str = "totp_invalid";

/// A TOTP passcode as typed: digits only (spaces removed), 4-10 of them.
fn totp_code(raw: Option<String>) -> Result<Option<String>, ApiError> {
    let Some(raw) = raw else { return Ok(None) };
    let code: String = raw.chars().filter(|c| !c.is_whitespace()).collect();
    if code.is_empty() {
        return Ok(None);
    }
    if !(4..=10).contains(&code.len()) || !code.bytes().all(|b| b.is_ascii_digit()) {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "the authentication code is the 6 digits shown by your authenticator app",
        )
        .with_code(TOTP_INVALID));
    }
    Ok(Some(code))
}

/// Keystone wants more than what was sent (`Openstack-Auth-Receipt`): ask for the TOTP code
/// when a rule can be met with password + TOTP, otherwise say the account can't sign in here.
fn mfa_error(methods: &[Vec<String>], totp_sent: bool) -> ApiError {
    let by_totp = methods.is_empty()
        || methods.iter().any(|rule| {
            rule.iter().any(|m| m == "totp") && rule.iter().all(|m| m == "password" || m == "totp")
        });
    if !by_totp {
        let rules: Vec<String> = methods.iter().map(|r| r.join(" + ")).collect();
        return ApiError::new(
            StatusCode::UNAUTHORIZED,
            format!(
                "this account must sign in with {}, which Rassvet doesn't support",
                rules.join(" or ")
            ),
        );
    }
    if totp_sent {
        ApiError::new(
            StatusCode::UNAUTHORIZED,
            "the authentication code was not accepted; wait for a new code and try again",
        )
        .with_code(TOTP_INVALID)
    } else {
        ApiError::new(
            StatusCode::UNAUTHORIZED,
            "enter the code from your authenticator app",
        )
        .with_code(TOTP_REQUIRED)
    }
}

async fn authenticate(st: &AppState, req: LoginRequest) -> Result<(String, CloudLogin), ApiError> {
    let cloud_id = match &req {
        LoginRequest::Password { cloud, .. }
        | LoginRequest::ApplicationCredential { cloud, .. } => cloud,
    };
    let cloud = st
        .by_id
        .get(cloud_id)
        .cloned()
        .ok_or_else(|| ApiError::new(StatusCode::BAD_REQUEST, "unknown cloud"))?;
    let Some(ks) = cloud.keystone() else {
        // vCenter, ESXi, VCF: user name and password, nothing else.
        return match req {
            LoginRequest::Password {
                username, password, ..
            } => {
                let mut l = crate::platform::authenticate(&cloud, &username, &password).await?;
                crate::platform::ext::sign_in_all(st, &cloud, &mut l, &password).await;
                Ok((cloud.cfg.id.clone(), l))
            }
            LoginRequest::ApplicationCredential { .. } => Err(ApiError::new(
                StatusCode::BAD_REQUEST,
                format!(
                    "application credentials are OpenStack's; sign in to this {} cloud with a user name and password",
                    cloud.cfg.platform.label()
                ),
            )),
        };
    };

    let (unscoped, token, projects, system) = match req {
        LoginRequest::Password {
            domain,
            username,
            password,
            project_id,
            totp,
            ..
        } => {
            let totp = totp_code(totp)?;
            let totp_sent = totp.is_some();
            let method = AuthMethod::Password {
                username,
                password,
                user_domain: domain
                    .filter(|d| !d.trim().is_empty())
                    .unwrap_or_else(|| cloud.cfg.default_domain.clone()),
                totp,
            };
            let unscoped = match ks.authenticate(&method, &Scope::Unscoped).await {
                Ok(t) => t,
                Err(rassvet_os_client::Error::MfaRequired { methods }) => {
                    return Err(mfa_error(&methods, totp_sent));
                }
                // With a code, Keystone refuses a wrong code (or password) with a plain 401:
                // keep the code field open.
                Err(e) if totp_sent && e.status() == Some(reqwest::StatusCode::UNAUTHORIZED) => {
                    return Err(ApiError::new(
                        StatusCode::UNAUTHORIZED,
                        "the password or the authentication code was not accepted",
                    )
                    .with_code(TOTP_INVALID));
                }
                Err(e) => return Err(e.into()),
            };
            let projects = ks.list_auth_projects(&unscoped.value).await?;
            // No scope asked: Keystone scopes the token to the user's default project when
            // there is one the user can still use. That project is where the session starts;
            // without one, the first of the list.
            let default_project = unscoped.project.as_ref().map(|p| p.id.clone());
            let usable = |id: &String| projects.iter().any(|p| &p.id == id);
            let target = project_id
                .filter(usable)
                .or_else(|| default_project.filter(usable))
                .or_else(|| projects.first().map(|p| p.id.clone()));
            let token = match target {
                Some(pid) => {
                    ks.authenticate(
                        &AuthMethod::Token(unscoped.value.clone()),
                        &Scope::ProjectId(pid),
                    )
                    .await?
                }
                None => unscoped.clone(),
            };
            let system = system_token(&cloud, ks, &unscoped.value).await;
            (Some(unscoped.value), token, projects, system)
        }
        LoginRequest::ApplicationCredential { id, secret, .. } => {
            let token = ks
                .authenticate(
                    &AuthMethod::ApplicationCredential { id, secret },
                    &Scope::Unscoped,
                )
                .await?;
            let projects = token.project.clone().into_iter().collect();
            (None, token, projects, None)
        }
    };

    Ok((
        cloud.cfg.id.clone(),
        CloudLogin::Openstack(OsLogin {
            unscoped,
            region: pick_region(cloud.cfg.default_region.as_deref(), &token.catalog),
            token: Arc::new(token),
            projects,
            system,
        }),
    ))
}

/// A system-scoped token for `admin_scope` = auto / system, kept only when it carries the
/// admin role. Users without a system role assignment get a 401 from Keystone: no token.
async fn system_token(
    cloud: &crate::state::Cloud,
    ks: &rassvet_os_client::Keystone,
    unscoped: &str,
) -> Option<Arc<str>> {
    if cloud.cfg.admin_scope == crate::config::AdminScope::Project {
        return None;
    }
    match ks
        .authenticate(&AuthMethod::Token(unscoped.to_owned()), &Scope::System)
        .await
    {
        Ok(t) if t.has_role("admin") => Some(Arc::from(t.value)),
        Ok(t) => {
            // A system reader / member token is no use to admin pages: drop it.
            let _ = ks.revoke(&t.value).await;
            None
        }
        Err(e) => {
            tracing::debug!(cloud = %cloud.cfg.id, error = %e, "no system-scoped token");
            None
        }
    }
}

/// `POST /api/auth/logout`: end the session and every cloud's tokens.
async fn logout(
    State(st): State<AppState>,
    jar: CookieJar,
    sid_ext: Option<axum::Extension<SessionId>>,
) -> (CookieJar, StatusCode) {
    if let Some(axum::Extension(SessionId(id))) = sid_ext
        && let Some(s) = st.sessions.remove(&id).await
    {
        for (cloud_id, l) in &s.logins {
            revoke(&st, cloud_id, l).await;
        }
    }
    (jar.remove(clear_cookie(&st)), StatusCode::NO_CONTENT)
}

/// Sign the session out of one cloud, revoking its tokens unless Keystone already did (e.g.
/// after a password change). The session ends with its last cloud: then None.
pub async fn drop_cloud(
    st: &AppState,
    sid: &str,
    cloud_id: &str,
    revoke_tokens: bool,
) -> Option<Session> {
    let mut gone = None;
    let s = st
        .sessions
        .update(sid, |s| gone = s.sign_out(cloud_id))
        .await;
    if revoke_tokens && let Some(l) = &gone {
        revoke(st, cloud_id, l).await;
    }
    match s {
        Some(s) if !s.logins.is_empty() => Some(s),
        Some(_) => {
            st.sessions.remove(sid).await;
            None
        }
        None => None,
    }
}

/// `DELETE /api/session/clouds/{cloud}`: sign out of one cloud. Answers the session as seen
/// from its active cloud, or 204 and no cookie when that was the last one.
async fn sign_out_cloud(
    State(st): State<AppState>,
    jar: CookieJar,
    sid_ext: Option<axum::Extension<SessionId>>,
    Path(cloud): Path<String>,
) -> Result<Response, ApiError> {
    let id = sid(sid_ext)?;
    tracing::info!(cloud = %cloud, "signed out of one cloud");
    Ok(match drop_cloud(&st, &id, &cloud, true).await {
        Some(s) => Json(info(&st, &s, &s.active)).into_response(),
        None => (jar.remove(clear_cookie(&st)), StatusCode::NO_CONTENT).into_response(),
    })
}

/// `GET /api/session`: the session as seen from the request's cloud, or from the active
/// cloud when the request's cloud was signed out (the UI then moves the tab there).
async fn session(
    State(st): State<AppState>,
    sid_ext: Option<axum::Extension<SessionId>>,
    selected: Option<axum::Extension<SelectedCloud>>,
) -> Result<Json<SessionInfo>, ApiError> {
    let id = sid(sid_ext)?;
    let s = st
        .sessions
        .get(&id)
        .await
        .ok_or_else(|| ApiError::new(StatusCode::UNAUTHORIZED, "session expired"))?;
    let cloud = selected
        .map(|e| e.0.0)
        .filter(|c| s.logins.contains_key(c))
        .unwrap_or_else(|| s.active.clone());
    Ok(Json(info(&st, &s, &cloud)))
}

#[derive(Deserialize)]
struct SwitchCloud {
    cloud: String,
}

/// `POST /api/session/cloud`: make one of the session's clouds the active one (the default
/// for new tabs) and answer the session as seen from it. No sign-in involved.
async fn switch_cloud(
    State(st): State<AppState>,
    sid_ext: Option<axum::Extension<SessionId>>,
    Json(req): Json<SwitchCloud>,
) -> Result<Json<SessionInfo>, ApiError> {
    let id = sid(sid_ext)?;
    let s = st
        .sessions
        .get(&id)
        .await
        .ok_or_else(|| ApiError::new(StatusCode::UNAUTHORIZED, "session expired"))?;
    if !s.logins.contains_key(&req.cloud) {
        return Err(ApiError::new(
            StatusCode::UNAUTHORIZED,
            "not signed in to that cloud",
        ));
    }
    let s = st
        .sessions
        .update(&id, |s| s.active = req.cloud.clone())
        .await
        .ok_or_else(|| ApiError::new(StatusCode::UNAUTHORIZED, "session expired"))?;
    Ok(Json(info(&st, &s, &req.cloud)))
}

/// Session id and the request's cloud, which the session must be signed in to.
fn session_cloud(
    sid_ext: Option<axum::Extension<SessionId>>,
    ctx: Option<axum::Extension<RequestContext>>,
) -> Result<(String, String), ApiError> {
    let id = sid(sid_ext)?;
    let ctx = ctx.ok_or_else(|| ApiError::new(StatusCode::UNAUTHORIZED, "not logged in"))?;
    Ok((id, ctx.0.cloud_id))
}

#[derive(Deserialize)]
struct SwitchProject {
    project_id: String,
}

async fn switch_project(
    State(st): State<AppState>,
    sid_ext: Option<axum::Extension<SessionId>>,
    ctx: Option<axum::Extension<RequestContext>>,
    Json(req): Json<SwitchProject>,
) -> Result<Json<SessionInfo>, ApiError> {
    let (id, cloud_id) = session_cloud(sid_ext, ctx)?;
    let s = st
        .sessions
        .get(&id)
        .await
        .ok_or_else(|| ApiError::new(StatusCode::UNAUTHORIZED, "session expired"))?;
    let l = s
        .logins
        .get(&cloud_id)
        .and_then(CloudLogin::openstack)
        .ok_or_else(|| ApiError::new(StatusCode::UNAUTHORIZED, "not logged in"))?;
    let unscoped = l.unscoped.clone().ok_or_else(|| {
        ApiError::new(
            StatusCode::CONFLICT,
            "application credential sessions are bound to one project",
        )
    })?;
    if !l.projects.iter().any(|p| p.id == req.project_id) {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "no access to that project",
        ));
    }
    let cloud = &st.by_id[&cloud_id];
    let ks = cloud
        .keystone()
        .ok_or_else(|| ApiError::new(StatusCode::CONFLICT, "not an OpenStack cloud"))?;
    let token = ks
        .authenticate(
            &AuthMethod::Token(unscoped),
            &Scope::ProjectId(req.project_id),
        )
        .await?;
    let old = l.token.value.clone();
    let new_value = token.value.clone();
    let regions = token.catalog.regions();
    let mut applied = false;
    let s = st
        .sessions
        .update(&id, |s| {
            // Only over the token we started from: a concurrent switch or a new sign-in to
            // this cloud (maybe as another user) wins, and our token is revoked below.
            if let Some(l) = s
                .logins
                .get_mut(&cloud_id)
                .and_then(CloudLogin::openstack_mut)
                .filter(|l| l.token.value == old)
            {
                applied = true;
                if !l.region.as_ref().is_some_and(|r| regions.contains(r)) {
                    l.region = pick_region(cloud.cfg.default_region.as_deref(), &token.catalog);
                }
                l.token = Arc::new(token);
            }
        })
        .await
        .filter(|s| s.logins.contains_key(&cloud_id))
        .ok_or_else(|| ApiError::new(StatusCode::UNAUTHORIZED, "session expired"));
    if !applied {
        let _ = ks.revoke(&new_value).await;
        s?;
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            "the session changed meanwhile; try again",
        ));
    }
    let s = s?;
    let _ = ks.revoke(&old).await;
    Ok(Json(info(&st, &s, &cloud_id)))
}

#[derive(Deserialize)]
struct SwitchRegion {
    region: String,
}

async fn switch_region(
    State(st): State<AppState>,
    sid_ext: Option<axum::Extension<SessionId>>,
    ctx: Option<axum::Extension<RequestContext>>,
    Json(req): Json<SwitchRegion>,
) -> Result<Json<SessionInfo>, ApiError> {
    let (id, cloud_id) = session_cloud(sid_ext, ctx)?;
    let s = st
        .sessions
        .get(&id)
        .await
        .ok_or_else(|| ApiError::new(StatusCode::UNAUTHORIZED, "session expired"))?;
    let l = s
        .logins
        .get(&cloud_id)
        .and_then(CloudLogin::openstack)
        .ok_or_else(|| ApiError::new(StatusCode::UNAUTHORIZED, "not logged in"))?;
    if !l.token.catalog.regions().contains(&req.region) {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "unknown region"));
    }
    let s = st
        .sessions
        .update(&id, |s| {
            if let Some(l) = s
                .logins
                .get_mut(&cloud_id)
                .and_then(CloudLogin::openstack_mut)
            {
                l.region = Some(req.region);
            }
        })
        .await
        .filter(|s| s.logins.contains_key(&cloud_id))
        .ok_or_else(|| ApiError::new(StatusCode::UNAUTHORIZED, "session expired"))?;
    Ok(Json(info(&st, &s, &cloud_id)))
}

/// Limits for UI preferences kept in the session (and so in memcached).
const PREF_KEY_MAX: usize = 120;
const PREF_VALUE_MAX: usize = 4096;
const PREFS_MAX: usize = 200;

/// `PUT /api/session/prefs/{key}` with any JSON value (null removes it). Used by the UI to
/// remember each table's last filter while the login lasts, across pages and instances.
async fn put_pref(
    State(st): State<AppState>,
    sid_ext: Option<axum::Extension<SessionId>>,
    Path(key): Path<String>,
    Json(value): Json<serde_json::Value>,
) -> Result<StatusCode, ApiError> {
    let id = sid(sid_ext)?;
    let ok_key = !key.is_empty()
        && key.len() <= PREF_KEY_MAX
        && key
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-:".contains(&b));
    if !ok_key {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "invalid preference key",
        ));
    }
    if value.to_string().len() > PREF_VALUE_MAX {
        return Err(ApiError::new(
            StatusCode::PAYLOAD_TOO_LARGE,
            "preference value too large",
        ));
    }
    st.sessions
        .update(&id, |s| {
            if value.is_null() {
                s.prefs.remove(&key);
            } else {
                if !s.prefs.contains_key(&key) && s.prefs.len() >= PREFS_MAX {
                    let first = s.prefs.keys().next().cloned();
                    if let Some(k) = first {
                        s.prefs.remove(&k);
                    }
                }
                s.prefs.insert(key, value);
            }
        })
        .await
        .ok_or_else(|| ApiError::new(StatusCode::UNAUTHORIZED, "session expired"))?;
    Ok(StatusCode::NO_CONTENT)
}

/// How long a policy probe result is reused (per cloud, region, user, project and path).
const PROBE_TTL: std::time::Duration = std::time::Duration::from_secs(600);

/// Whether the token may call `GET <path>?limit=1` on the entry's service: hidden only on
/// 401/403 (policy) or 404 (API or extension not offered). Other failures keep the entry,
/// so a slow or broken service still shows its pages (with their own error).
async fn probe(st: &AppState, ctx: &RequestContext, service_type: &str, path: &str) -> bool {
    let svc = match service_type {
        "block-storage" => crate::gateway::Svc::Volume,
        other => match crate::gateway::Svc::parse(other) {
            Some(s) => s,
            None => return true,
        },
    };
    let key = format!(
        "{}|{}|{}|{}|{}|{service_type}|{path}",
        ctx.cloud_id,
        ctx.token.catalog.regions().join(","),
        ctx.region.as_deref().unwrap_or(""),
        ctx.token.user.id,
        ctx.project_id().unwrap_or("")
    );
    if let Some((ok, at)) = st.probes.lock().unwrap().get(&key).copied()
        && at.elapsed() < PROBE_TTL
    {
        return ok;
    }
    let q = [("limit".to_owned(), "1".to_owned())];
    let ok = match crate::gateway::call(st, ctx, svc, reqwest::Method::GET, path, &q, None).await {
        Ok(_) => true,
        Err(e) => !matches!(e.status.as_u16(), 401 | 403 | 404),
    };
    if !ok {
        tracing::debug!(path, "nav entry hidden: not allowed by the cloud's policy");
    }
    st.probes
        .lock()
        .unwrap()
        .insert(key, (ok, std::time::Instant::now()));
    ok
}

#[derive(Serialize)]
struct NavResponse {
    items: Vec<NavItem>,
    extensions: Vec<Manifest>,
}

async fn nav_items(
    State(st): State<AppState>,
    sid_ext: Option<axum::Extension<SessionId>>,
    ctx: Option<axum::Extension<RequestContext>>,
    platform: Option<axum::Extension<CloudPlatform>>,
    selected: Option<axum::Extension<SelectedCloud>>,
) -> Result<Json<NavResponse>, ApiError> {
    let Some(axum::Extension(ctx)) = ctx else {
        // vCenter / ESXi / VCF: the overview (always in the menu) and the platform's pages.
        return match platform {
            Some(axum::Extension(CloudPlatform(p))) if p != Platform::Openstack => {
                let selected_id = selected.as_ref().map(|s| s.0.0.clone());
                let mut items = nav::platform(p);
                let mut extensions = Vec::new();
                if let (Some(kind), Some(axum::Extension(SelectedCloud(cloud_id)))) =
                    (crate::platform::ext::vmware_platform(p), selected)
                {
                    for ext in st.extensions.iter().filter(|e| {
                        e.target() == Target::Vmware && e.is_available_on_vmware(&cloud_id, kind)
                    }) {
                        extensions.push(ext.manifest());
                        items.extend(ext.nav());
                    }
                }
                // The admin screens only for the platform's admins (as OpenStack's admin role).
                let admin = match (sid_ext, &selected_id) {
                    (Some(axum::Extension(SessionId(sid))), Some(cloud_id)) => st
                        .sessions
                        .get(&sid)
                        .await
                        .and_then(|s| {
                            s.logins
                                .get(cloud_id)
                                .and_then(|l| l.platform_role().map(|r| r.admin))
                        })
                        .unwrap_or(false),
                    _ => false,
                };
                items.retain(|i| admin || i.section != NavSection::Admin);
                Ok(Json(NavResponse { items, extensions }))
            }
            _ => Err(ApiError::new(StatusCode::UNAUTHORIZED, "not logged in")),
        };
    };
    let catalog = &ctx.token.catalog;
    let region = ctx.region.as_deref();
    let allowed = |role: &Option<String>| role.as_deref().is_none_or(|r| ctx.token.has_role(r));

    let mut items: Vec<NavItem> = Vec::new();
    for c in nav::core()
        .into_iter()
        .filter(|c| catalog.has_service(c.service_type, region) && allowed(&c.item.role))
    {
        if let Some(path) = c.probe
            && !probe(&st, &ctx, c.service_type, path).await
        {
            continue;
        }
        items.push(c.item);
    }
    let mut extensions = Vec::new();
    for ext in st
        .extensions
        .iter()
        .filter(|e| e.target() == Target::Openstack)
        .filter(|e| e.is_available_in(&ctx.cloud_id, catalog, region))
    {
        extensions.push(ext.manifest());
        items.extend(ext.nav().into_iter().filter(|i| allowed(&i.role)));
    }
    Ok(Json(NavResponse { items, extensions }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use wiremock::{
        Mock, MockServer, ResponseTemplate,
        matchers::{body_partial_json, method, path},
    };

    /// A Keystone where alice's MFA rules need password + TOTP (code 123456).
    async fn mfa_keystone() -> MockServer {
        let ks = MockServer::start().await;
        let receipt = ResponseTemplate::new(401)
            .insert_header("Openstack-Auth-Receipt", "rcpt")
            .set_body_json(serde_json::json!({
                "receipt": {"methods": ["password"], "user": {"id": "u1"}},
                "required_auth_methods": [["password", "totp"]],
            }));
        Mock::given(method("POST"))
            .and(path("/v3/auth/tokens"))
            .and(body_partial_json(serde_json::json!({"auth": {"identity": {
                "methods": ["password", "totp"],
                "totp": {"user": {"name": "alice", "passcode": "123456"}},
            }}})))
            .respond_with(
                ResponseTemplate::new(201)
                    .insert_header("X-Subject-Token", "tok")
                    .set_body_json(serde_json::json!({"token": {
                        "expires_at": "2099-01-01T00:00:00.000000Z",
                        "methods": ["password", "totp"],
                        "user": {"id": "u1", "name": "alice"},
                        "roles": [],
                    }})),
            )
            .with_priority(1)
            .mount(&ks)
            .await;
        Mock::given(method("POST"))
            .and(path("/v3/auth/tokens"))
            .and(body_partial_json(
                serde_json::json!({"auth": {"identity": {"methods": ["password"]}}}),
            ))
            .respond_with(receipt)
            .with_priority(2)
            .mount(&ks)
            .await;
        // Any other code: refused.
        Mock::given(method("POST"))
            .and(path("/v3/auth/tokens"))
            .respond_with(ResponseTemplate::new(401).set_body_json(serde_json::json!({
                "error": {"code": 401, "message": "The request you have made requires authentication."}
            })))
            .with_priority(5)
            .mount(&ks)
            .await;
        Mock::given(method("GET"))
            .and(path("/v3/auth/projects"))
            .respond_with(
                ResponseTemplate::new(200).set_body_json(serde_json::json!({"projects": []})),
            )
            .mount(&ks)
            .await;
        ks
    }

    fn state_for(ks: &MockServer) -> AppState {
        let cfg: crate::config::Config = toml::from_str(&format!(
            "[[cloud]]\nid = \"lab\"\nname = \"Lab\"\nauth_url = \"{}/v3\"\n",
            ks.uri()
        ))
        .unwrap();
        crate::state::build(cfg, vec![]).unwrap()
    }

    fn login(totp: Option<&str>) -> LoginRequest {
        serde_json::from_value(serde_json::json!({
            "method": "password", "cloud": "lab", "username": "alice", "password": "secret",
            "totp": totp,
        }))
        .unwrap()
    }

    /// The refusal of a sign-in that must fail.
    fn refused(r: Result<(String, CloudLogin), Box<Response>>) -> Box<Response> {
        match r {
            Ok(_) => panic!("sign-in should have been refused"),
            Err(res) => res,
        }
    }

    async fn error_of(res: Box<Response>) -> (StatusCode, serde_json::Value) {
        let status = res.status();
        let body = axum::body::to_bytes(res.into_body(), 1 << 20)
            .await
            .unwrap();
        (status, serde_json::from_slice(&body).unwrap())
    }

    #[tokio::test]
    async fn totp_accounts_sign_in_in_two_steps() {
        let ks = mfa_keystone().await;
        let st = state_for(&ks);

        // Step 1: the right password alone asks for the code.
        let (status, body) = error_of(refused(sign_in(&st, login(None)).await)).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
        assert_eq!(body["error"]["code"], "totp_required");

        // A wrong code is refused, the code field stays open.
        let (status, body) = error_of(refused(sign_in(&st, login(Some("000000"))).await)).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
        assert_eq!(body["error"]["code"], "totp_invalid");

        // Not digits: refused before Keystone.
        let (status, body) = error_of(refused(sign_in(&st, login(Some("12ab56"))).await)).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(body["error"]["code"], "totp_invalid");

        // Step 2: password and code together.
        let Ok((_, cl)) = sign_in(&st, login(Some("123 456"))).await else {
            panic!("password + code should sign in");
        };
        let cl = cl.openstack().unwrap();
        assert_eq!(cl.token.value, "tok");
        assert_eq!(cl.token.methods, ["password", "totp"]);
    }

    /// A Keystone where alice can use projects `alpha` and `infra`; `default` is the project
    /// Keystone scopes her password token to (her default project), if any.
    async fn projects_keystone(default: Option<&str>) -> MockServer {
        let ks = MockServer::start().await;
        let token = |project: Option<&str>| {
            let mut t = serde_json::json!({
                "expires_at": "2099-01-01T00:00:00.000000Z",
                "methods": ["password"],
                "user": {"id": "u1", "name": "alice"},
                "roles": [],
            });
            if let Some(p) = project {
                t["project"] = serde_json::json!({"id": p, "name": p});
            }
            serde_json::json!({ "token": t })
        };
        for p in ["alpha", "infra"] {
            Mock::given(method("POST"))
                .and(path("/v3/auth/tokens"))
                .and(body_partial_json(
                    serde_json::json!({"auth": {"scope": {"project": {"id": p}}}}),
                ))
                .respond_with(
                    ResponseTemplate::new(201)
                        .insert_header("X-Subject-Token", format!("tok-{p}"))
                        .set_body_json(token(Some(p))),
                )
                .with_priority(1)
                .mount(&ks)
                .await;
        }
        Mock::given(method("POST"))
            .and(path("/v3/auth/tokens"))
            .respond_with(
                ResponseTemplate::new(201)
                    .insert_header("X-Subject-Token", "tok-password")
                    .set_body_json(token(default)),
            )
            .with_priority(5)
            .mount(&ks)
            .await;
        Mock::given(method("GET"))
            .and(path("/v3/auth/projects"))
            .respond_with(ResponseTemplate::new(200).set_body_json(
                serde_json::json!({"projects": [
                    {"id": "alpha", "name": "alpha"},
                    {"id": "infra", "name": "infra"},
                ]}),
            ))
            .mount(&ks)
            .await;
        ks
    }

    async fn signed_in_project(ks: &MockServer, project_id: Option<&str>) -> String {
        let req: LoginRequest = serde_json::from_value(serde_json::json!({
            "method": "password", "cloud": "lab", "username": "alice", "password": "secret",
            "project_id": project_id,
        }))
        .unwrap();
        let Ok((_, cl)) = sign_in(&state_for(ks), req).await else {
            panic!("sign-in should succeed");
        };
        let cl = cl.openstack().unwrap();
        assert_eq!(cl.unscoped.as_deref(), Some("tok-password"));
        cl.token.project.as_ref().unwrap().id.clone()
    }

    #[tokio::test]
    async fn sign_in_keeps_a_system_admin_token() {
        let ks = projects_keystone(Some("infra")).await;
        // Without a system admin role (the catch-all answers a role-less token): none kept.
        let Ok((_, cl)) = sign_in(&state_for(&ks), login(None)).await else {
            panic!("sign-in should succeed");
        };
        assert!(cl.openstack().unwrap().system.is_none());

        Mock::given(method("POST"))
            .and(path("/v3/auth/tokens"))
            .and(body_partial_json(
                serde_json::json!({"auth": {"scope": {"system": {"all": true}}}}),
            ))
            .respond_with(
                ResponseTemplate::new(201)
                    .insert_header("X-Subject-Token", "tok-system")
                    .set_body_json(serde_json::json!({"token": {
                        "expires_at": "2099-01-01T00:00:00.000000Z",
                        "methods": ["token"],
                        "user": {"id": "u1", "name": "alice"},
                        "system": {"all": true},
                        "roles": [{"id": "r1", "name": "admin"}],
                    }})),
            )
            .with_priority(1)
            .mount(&ks)
            .await;
        let Ok((_, cl)) = sign_in(&state_for(&ks), login(None)).await else {
            panic!("sign-in should succeed");
        };
        let l = cl.openstack().unwrap();
        assert_eq!(l.system.as_deref(), Some("tok-system"));
        assert_eq!(l.token.value, "tok-infra");

        // admin_scope = "project": never asked for.
        let cfg: crate::config::Config = toml::from_str(&format!(
            "[[cloud]]\nid = \"lab\"\nname = \"Lab\"\nauth_url = \"{}/v3\"\nadmin_scope = \"project\"\n",
            ks.uri()
        ))
        .unwrap();
        let st = crate::state::build(cfg, vec![]).unwrap();
        let Ok((_, cl)) = sign_in(&st, login(None)).await else {
            panic!("sign-in should succeed");
        };
        assert!(cl.openstack().unwrap().system.is_none());
    }

    #[tokio::test]
    async fn sign_in_starts_in_the_default_project() {
        // The default project wins over the first of the list.
        let ks = projects_keystone(Some("infra")).await;
        assert_eq!(signed_in_project(&ks, None).await, "infra");
        // A project asked for at sign-in wins over the default.
        assert_eq!(signed_in_project(&ks, Some("alpha")).await, "alpha");

        // No default project: the first of the list.
        let ks = projects_keystone(None).await;
        assert_eq!(signed_in_project(&ks, None).await, "alpha");

        // A default project that is not in the list (disabled, say): the first of the list.
        let ks = projects_keystone(Some("gone")).await;
        assert_eq!(signed_in_project(&ks, None).await, "alpha");
    }

    #[tokio::test]
    async fn asking_for_the_code_is_not_a_failed_attempt() {
        let ks = mfa_keystone().await;
        let st = state_for(&ks);
        for _ in 0..crate::throttle::MAX_FAILURES + 2 {
            let (status, _) = error_of(refused(sign_in(&st, login(None)).await)).await;
            assert_eq!(status, StatusCode::UNAUTHORIZED);
        }
        assert!(sign_in(&st, login(Some("123456"))).await.is_ok());
        // Wrong codes count: guessing is locked out.
        for _ in 0..crate::throttle::MAX_FAILURES {
            let _ = sign_in(&st, login(Some("000000"))).await;
        }
        let (status, _) = error_of(refused(sign_in(&st, login(Some("123456"))).await)).await;
        assert_eq!(status, StatusCode::TOO_MANY_REQUESTS);
    }

    #[tokio::test]
    async fn vcenter_clouds_sign_in_with_their_own_client() {
        let vc = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/api/session"))
            .respond_with(ResponseTemplate::new(201).set_body_json("vc-sess"))
            .mount(&vc)
            .await;
        Mock::given(method("GET"))
            .and(path("/api/session"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_json(serde_json::json!({"user": "VSPHERE.LOCAL\\alice"})),
            )
            .mount(&vc)
            .await;
        let cfg: crate::config::Config = toml::from_str(&format!(
            "[[cloud]]\nid = \"vc\"\nname = \"DC1\"\nplatform = \"vcenter\"\nurl = \"{}\"\n",
            vc.uri()
        ))
        .unwrap();
        let st = crate::state::build(cfg, vec![]).unwrap();
        let req = |method: &str| -> LoginRequest {
            serde_json::from_value(serde_json::json!({
                "method": method, "cloud": "vc", "username": "alice@vsphere.local",
                "password": "pw", "id": "x", "secret": "y",
            }))
            .unwrap()
        };
        let Ok((id, l)) = sign_in(&st, req("password")).await else {
            panic!("vCenter sign-in should work");
        };
        assert_eq!(id, "vc");
        assert!(matches!(l, CloudLogin::Vsphere(_)));
        let s = Session::new(id.clone(), l);
        let i = info(&st, &s, &id);
        assert_eq!(i.platform, Platform::Vcenter);
        assert_eq!(i.user.name, "VSPHERE.LOCAL\\alice");
        assert!(i.services.is_empty() && i.projects.is_empty());

        // OpenStack's application credentials don't apply.
        let (status, _) =
            error_of(refused(sign_in(&st, req("application_credential")).await)).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
    }

    #[test]
    fn mfa_rules_rassvet_cannot_meet() {
        let e = mfa_error(
            &[vec!["password".into(), "application_credential".into()]],
            false,
        );
        assert_eq!(e.code, None);
        assert!(
            e.message.contains("password + application_credential"),
            "{}",
            e.message
        );
        assert_eq!(
            mfa_error(&[vec!["password".into(), "totp".into()]], false).code,
            Some(TOTP_REQUIRED)
        );
        assert_eq!(
            mfa_error(&[vec!["totp".into()]], true).code,
            Some(TOTP_INVALID)
        );
    }

    fn req(uri: &str, header: Option<&str>) -> Request {
        let mut b = Request::builder().uri(uri);
        if let Some(h) = header {
            b = b.header(CLOUD_HEADER, h);
        }
        b.body(axum::body::Body::empty()).unwrap()
    }

    #[test]
    fn cloud_comes_from_the_header_or_a_link_parameter() {
        let mut r = req("/image/images/x/file?a=1", Some("stg2"));
        assert_eq!(requested_cloud(&mut r).as_deref(), Some("stg2"));
        assert_eq!(r.uri(), "/image/images/x/file?a=1");

        // Downloads: the parameter is taken out before the request reaches the handler.
        let mut r = req(
            "/object-store/containers/c/objects/o?rassvet_cloud=stg1&x=2",
            None,
        );
        assert_eq!(requested_cloud(&mut r).as_deref(), Some("stg1"));
        assert_eq!(r.uri(), "/object-store/containers/c/objects/o?x=2");
        let mut r = req("/image/images/x/file?rassvet_cloud=stg1", None);
        assert_eq!(requested_cloud(&mut r).as_deref(), Some("stg1"));
        assert_eq!(r.uri(), "/image/images/x/file");

        let mut r = req("/nav?rassvet_cloudy=1", None);
        assert_eq!(requested_cloud(&mut r), None);
        assert_eq!(r.uri(), "/nav?rassvet_cloudy=1");
    }
}
