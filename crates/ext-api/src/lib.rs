//! The contract every rassvet extension implements.
//!
//! An extension is a crate under `extensions/<name>/` that:
//! * implements [`Extension`] (backend: manifest, nav entries, API routes), and
//! * ships its React pages in `extensions/<name>/ui/index.tsx` (frontend).
//!
//! Extensions are compiled in via Cargo features of the `rassvet` server crate and are
//! only shown to a user when every service type in [`Manifest::service_types`] has an
//! endpoint in the selected region of that user's Keystone catalog.
//!
//! An extension that needs settings reads them from `[cloud.extensions.<id>]` tables in
//! `rassvet.toml` (the server hands them to its constructor) and can override
//! [`Extension::is_available_in`] to show up only in the clouds it is configured for.

use std::sync::Arc;

use axum::{
    Json,
    extract::FromRequestParts,
    http::{StatusCode, request::Parts},
    response::{IntoResponse, Response},
};
use rassvet_os_client::{Catalog, Interface, Token};
use serde::Serialize;

pub mod gateway;
pub mod vmware;

pub use axum;
pub use rassvet_os_client as os;

/// Static description of an extension.
#[derive(Debug, Clone, Serialize)]
pub struct Manifest {
    /// Stable id, used in URLs: `/api/ext/<id>/...` and `/ext/<id>/...` in the UI.
    pub id: &'static str,
    pub name: &'static str,
    pub version: &'static str,
    pub description: &'static str,
    /// Catalog service types that must all be present for the extension to activate.
    pub service_types: &'static [&'static str],
}

/// Which UI mode shows a navigation entry: `Project` (everyday user view) or
/// `Admin` (cloud administration, only for users with the admin role).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum NavSection {
    Project,
    Admin,
}

#[derive(Debug, Clone, Serialize)]
pub struct NavItem {
    pub id: String,
    /// Group heading inside the section, e.g. "Compute" or "Network".
    pub group: String,
    pub label: String,
    /// UI route, e.g. `/compute/instances` or `/ext/octavia/load-balancers`.
    pub path: String,
    /// lucide icon name (kebab-case), e.g. `server`, `network`.
    pub icon: String,
    pub section: NavSection,
    /// Required role (case-insensitive). `None` = any authenticated user.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub role: Option<String>,
}

/// Backend side of an extension.
pub trait Extension: Send + Sync + 'static {
    fn manifest(&self) -> Manifest;

    fn nav(&self) -> Vec<NavItem>;

    /// API routes, mounted under `/api/ext/<id>`. Handlers receive [`RequestContext`]
    /// as an extractor; it is only present for authenticated sessions.
    fn router(&self) -> axum::Router {
        axum::Router::new()
    }

    /// Whether this extension is usable with the given catalog in `region`.
    fn is_available(&self, catalog: &Catalog, region: Option<&str>) -> bool {
        self.manifest()
            .service_types
            .iter()
            .all(|s| catalog.has_service(s, region))
    }

    /// Whether this extension is usable in the configured cloud `cloud_id` (the
    /// `[[cloud]] id` of rassvet.toml) with the given catalog in `region`. Defaults to
    /// [`Extension::is_available`]; extensions configured per cloud override it.
    fn is_available_in(&self, cloud_id: &str, catalog: &Catalog, region: Option<&str>) -> bool {
        let _ = cloud_id;
        self.is_available(catalog, region)
    }

    /// Which clouds the extension serves. VMware extensions take [`vmware::VmwareContext`]
    /// in their handlers instead of [`RequestContext`].
    fn target(&self) -> vmware::Target {
        vmware::Target::Openstack
    }

    /// VMware extensions: the vCenter REST paths (under `/api/`, e.g.
    /// `vcenter/namespace-management/clusters`) their routes may call (any method; changes are
    /// audited); nothing else is reachable.
    fn vcenter_paths(&self) -> &'static [&'static str] {
        &[]
    }

    /// VMware extensions: a vCenter path whose answer says whether the feature is deployed
    /// (a non-empty list: available; empty: not installed). Shown in capability discovery.
    fn vcenter_probe(&self) -> Option<&'static str> {
        None
    }

    /// VMware extensions: SDDC Manager paths (e.g. `v1/vropses`) [`vmware::SignInApi::sddc_get`]
    /// may read at sign-in.
    fn sddc_paths(&self) -> &'static [&'static str] {
        &[]
    }

    /// VMware extensions: called when the user signs in to a cloud the extension serves (after
    /// the platform sign-in succeeded). What it returns is kept as its state in the user's
    /// Rassvet session (server side only, never sent to the browser); `None` keeps nothing. It
    /// must not fail the sign-in: errors go into the state.
    fn vmware_sign_in<'a>(
        &'a self,
        sign_in: vmware::SignIn<'a>,
    ) -> vmware::BoxFuture<'a, Option<serde_json::Value>> {
        let _ = sign_in;
        Box::pin(async { None })
    }

    /// VMware extensions: called when the user signs out of the cloud, with the state
    /// (e.g. to release a token). Best effort.
    fn vmware_sign_out<'a>(
        &'a self,
        http: reqwest::Client,
        state: serde_json::Value,
    ) -> vmware::BoxFuture<'a, ()> {
        let _ = (http, state);
        Box::pin(async {})
    }

    /// VMware extensions: routes (method, path under `/api/ext/<id>/`, `*` for one segment,
    /// e.g. `("POST", "alerts/*/notes")`) the operator role of `[cloud.access]` may call. Other
    /// changes need the admin role; every role may read (GET).
    fn operator_routes(&self) -> &'static [(&'static str, &'static str)] {
        &[]
    }

    /// VMware extensions: whether to show in cloud `cloud_id` of `platform` (`vcenter` | `vcf`).
    fn is_available_on_vmware(&self, cloud_id: &str, platform: &str) -> bool {
        let _ = (cloud_id, platform);
        self.target() == vmware::Target::Vmware
    }
}

/// Per-request view of the authenticated session, injected by the server for every
/// `/api/*` route (core and extension).
#[derive(Clone)]
pub struct RequestContext {
    /// Id of the configured cloud this session belongs to.
    pub cloud_id: String,
    /// Keystone URL from the dashboard config; fallback when the catalog lacks identity.
    pub auth_url: String,
    pub http: reqwest::Client,
    pub token: Arc<Token>,
    pub region: Option<String>,
    pub interface: Interface,
    /// System-scoped token of the same user, kept only when it carries the admin role
    /// (clouds that enforce scope want one for some admin APIs). See [`Self::as_system`].
    pub system_token: Option<Arc<str>>,
}

impl RequestContext {
    /// Endpoint URL for `service_type` in the session's region.
    pub fn endpoint(&self, service_type: &str) -> Result<String, ApiError> {
        self.token
            .catalog
            .endpoint(service_type, self.interface, self.region.as_deref())
            .map(str::to_owned)
            .ok_or_else(|| {
                ApiError::new(
                    StatusCode::NOT_FOUND,
                    format!("service '{service_type}' is not available in this region"),
                )
            })
    }

    /// Keystone v3 client using the catalog identity endpoint of the session's
    /// region/interface, falling back to the configured auth URL.
    pub fn identity(&self) -> rassvet_os_client::Identity {
        let ep = self
            .token
            .catalog
            .endpoint("identity", self.interface, self.region.as_deref())
            .unwrap_or(&self.auth_url);
        rassvet_os_client::Identity::new(self.http.clone(), ep, &self.token.value)
    }

    /// Glance v2 client for the session's region/interface.
    pub fn glance(&self) -> Result<rassvet_os_client::Glance, ApiError> {
        let ep = self.endpoint("image")?;
        Ok(rassvet_os_client::Glance::new(
            self.http.clone(),
            &ep,
            &self.token.value,
        ))
    }

    /// Id of the project the session is scoped to, if any.
    pub fn project_id(&self) -> Option<&str> {
        self.token.project.as_ref().map(|p| p.id.as_str())
    }

    /// Whether the session is an admin: the admin role on its project, or a system-scoped
    /// admin token (admin calls may then need [`Self::as_system`]).
    pub fn is_admin(&self) -> bool {
        self.token.has_role("admin") || self.system_token.is_some()
    }

    /// Whether the project-scoped token itself has the admin role.
    pub fn is_project_admin(&self) -> bool {
        self.token.has_role("admin")
    }

    /// The same context, sending the system-scoped token instead (the project token's
    /// catalog is kept for endpoint lookups). None without a system token.
    pub fn as_system(&self) -> Option<Self> {
        let value = self.system_token.as_deref()?;
        let mut token = (*self.token).clone();
        token.value = value.to_owned();
        token.project = None;
        token.system = true;
        if !token.has_role("admin") {
            token.roles.push(rassvet_os_client::IdName {
                id: String::new(),
                name: "admin".into(),
            });
        }
        Some(Self {
            token: Arc::new(token),
            ..self.clone()
        })
    }

    /// Request builder with the session's token already attached.
    pub fn request(&self, method: reqwest::Method, url: &str) -> reqwest::RequestBuilder {
        self.http
            .request(method, url)
            .header("X-Auth-Token", &self.token.value)
    }
}

impl<S: Send + Sync> FromRequestParts<S> for RequestContext {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, _: &S) -> Result<Self, Self::Rejection> {
        parts
            .extensions
            .get::<RequestContext>()
            .cloned()
            .ok_or_else(|| ApiError::new(StatusCode::UNAUTHORIZED, "not logged in"))
    }
}

/// JSON error returned by every API route: `{"error": {"message", "request_id"}}`, plus a
/// machine-readable `code` when the UI has to react to it (e.g. `totp_required`).
#[derive(Debug)]
pub struct ApiError {
    pub status: StatusCode,
    pub message: String,
    pub request_id: Option<String>,
    pub code: Option<&'static str>,
}

impl ApiError {
    pub fn new(status: StatusCode, message: impl Into<String>) -> Self {
        Self {
            status,
            message: message.into(),
            request_id: None,
            code: None,
        }
    }

    pub fn with_code(mut self, code: &'static str) -> Self {
        self.code = Some(code);
        self
    }
}

impl From<rassvet_os_client::Error> for ApiError {
    fn from(e: rassvet_os_client::Error) -> Self {
        let status = match e.status() {
            Some(s) => StatusCode::from_u16(s.as_u16()).unwrap_or(StatusCode::BAD_GATEWAY),
            None => StatusCode::BAD_GATEWAY,
        };
        Self {
            status,
            request_id: e.request_id().map(str::to_owned),
            code: None,
            message: match &e {
                rassvet_os_client::Error::Api { message, .. } => message.clone(),
                other => other.to_string(),
            },
        }
    }
}

impl From<reqwest::Error> for ApiError {
    fn from(e: reqwest::Error) -> Self {
        rassvet_os_client::Error::from(e).into()
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let mut body = serde_json::json!({"error": {
            "message": self.message,
            "request_id": self.request_id,
        }});
        if let Some(code) = self.code {
            body["error"]["code"] = code.into();
        }
        (self.status, Json(body)).into_response()
    }
}
