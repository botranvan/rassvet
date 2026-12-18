//! The VMware side of the extension contract: what an extension that serves vCenter / VCF
//! clouds (VKS, HCX, …) gets. It never sees credentials or session ids: it asks the server to
//! make vCenter REST calls for it (reads and changes), limited to the paths it declares in
//! [`crate::Extension::vcenter_paths`]. The server audits every change.
//!
//! An extension for a product of its own beside vCenter (VCF Operations, …) can also sign in to
//! it when the user signs in ([`crate::Extension::vmware_sign_in`]): it gets the user's password
//! for that moment only, with the cloud's rule of where a password may go, and keeps what it
//! needs (a token) as its state in the user's Rassvet session, on the server only. Its routes read
//! and renew that state through [`VmwareContext`], and record their changes with
//! [`VmwareContext::audit`].

use std::{future::Future, pin::Pin, sync::Arc};

use axum::{
    extract::FromRequestParts,
    http::{Method, StatusCode, request::Parts},
};
use serde::Serialize;

use crate::ApiError;

/// Which clouds an extension serves.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Target {
    /// OpenStack clouds (shown when its service types are in the catalog).
    #[default]
    Openstack,
    /// vCenter and VMware Cloud Foundation clouds.
    Vmware,
}

/// A vCenter Server the cloud reaches (a `vcenter` cloud has one, `vc`; a VCF cloud one per
/// workload domain, by SDDC Manager id).
#[derive(Debug, Clone, Serialize)]
pub struct VcenterRef {
    pub id: String,
    pub fqdn: String,
    pub connected: bool,
}

pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// Implemented by the server for the request's cloud and session.
pub trait VmwareApi: Send + Sync {
    fn vcenters(&self) -> Vec<VcenterRef>;
    /// Whether the platform makes the signed-in account an admin of the cloud (vCenter
    /// privileges, SDDC Manager role). An extension that acts with its own service account
    /// should keep changes to admins: the platform can't check the user then.
    fn is_admin(&self) -> bool;
    /// `GET /api/<path>` on vCenter `vc` (`path` may carry a query string), as JSON.
    fn vcenter_get<'a>(
        &'a self,
        vc: &'a str,
        path: &'a str,
    ) -> BoxFuture<'a, Result<serde_json::Value, ApiError>>;
    /// `<method> /api/<path>` on vCenter `vc` with an optional JSON body: the status and the
    /// JSON answer (`null` when empty). Changes (anything but GET) are audited by the server.
    fn vcenter_send<'a>(
        &'a self,
        vc: &'a str,
        method: Method,
        path: &'a str,
        body: Option<serde_json::Value>,
    ) -> BoxFuture<'a, Result<(StatusCode, serde_json::Value), ApiError>>;
    /// The cloud's HTTP client.
    fn http(&self) -> reqwest::Client;
    /// The requesting extension's state in this session (from its sign-in), if any.
    fn state(&self) -> Option<serde_json::Value>;
    /// Replaces the requesting extension's state in this session (e.g. a renewed token).
    fn set_state<'a>(&'a self, state: serde_json::Value) -> BoxFuture<'a, Result<(), ApiError>>;
    /// Records a change in the audit log: `what` (e.g. `VCF Operations ops.example.com
    /// /suite-api/api/alerts?action=cancel`) and its answer status or error.
    fn audit(&self, method: &Method, what: &str, outcome: Result<StatusCode, &ApiError>);
}

/// What the server offers an extension while the user signs in.
pub trait SignInApi: Send + Sync {
    /// The cloud's HTTP client (its TLS trust settings and time-outs).
    fn http(&self) -> reqwest::Client;
    /// Whether the user's password may be sent to `host` (the cloud's `vcenter_domains` rule).
    fn may_send_password(&self, host: &str) -> Result<(), String>;
    /// VCF: `GET /<path>` on the SDDC Manager (e.g. `v1/vropses`), limited to the extension's
    /// [`crate::Extension::sddc_paths`]. A vCenter cloud answers 404.
    fn sddc_get<'a>(&'a self, path: &'a str) -> BoxFuture<'a, Result<serde_json::Value, ApiError>>;
}

/// The user's sign-in, handed to [`crate::Extension::vmware_sign_in`].
pub struct SignIn<'a> {
    pub cloud_id: &'a str,
    /// `vcenter` or `vcf`.
    pub platform: &'static str,
    pub user: &'a str,
    /// Only for sign-ins to hosts [`SignInApi::may_send_password`] allows (or that the
    /// administrator configured explicitly); never kept.
    pub password: &'a str,
    pub api: &'a dyn SignInApi,
}

/// The VMware session of a request, inserted by the server for vCenter / VCF clouds.
#[derive(Clone)]
pub struct VmwareSession {
    pub cloud_id: String,
    /// `vcenter` or `vcf`.
    pub platform: &'static str,
    pub api: Arc<dyn VmwareApi>,
}

/// The vCenter paths an extension's routes may call, inserted by the server per extension.
#[derive(Clone, Copy)]
pub struct VcenterScope(pub &'static [&'static str]);

/// Extractor for the handlers of a VMware extension.
#[derive(Clone)]
pub struct VmwareContext {
    pub cloud_id: String,
    pub platform: &'static str,
    api: Arc<dyn VmwareApi>,
    scope: &'static [&'static str],
}

/// One path segment the gateway accepts: ids and names, no dot-only segments or escapes.
fn segment_ok(s: &str) -> bool {
    !s.is_empty()
        && s.chars().any(|c| c.is_ascii_alphanumeric())
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | ':'))
}

/// Whether `path` (no leading slash, optional `?query`) is inside `scope`: it equals a
/// declared path or continues it with whole segments.
pub fn in_scope(scope: &[&str], path: &str) -> bool {
    let p = path.split_once('?').map_or(path, |(p, _)| p);
    p.split('/').all(segment_ok)
        && scope
            .iter()
            .any(|s| p == *s || p.strip_prefix(s).is_some_and(|rest| rest.starts_with('/')))
}

impl VmwareContext {
    pub fn vcenters(&self) -> Vec<VcenterRef> {
        self.api.vcenters()
    }

    /// See [`VmwareApi::is_admin`].
    pub fn is_admin(&self) -> bool {
        self.api.is_admin()
    }

    /// `GET /api/<path>` on vCenter `vc`; refused (403) outside the extension's paths.
    pub async fn vcenter_get(&self, vc: &str, path: &str) -> Result<serde_json::Value, ApiError> {
        if !in_scope(self.scope, path) {
            return Err(ApiError::new(
                StatusCode::FORBIDDEN,
                format!("/api/{path} is outside this extension's vCenter paths"),
            ));
        }
        self.api.vcenter_get(vc, path).await
    }

    /// `<method> /api/<path>` on vCenter `vc` (create, update, delete, `?action=`); refused
    /// (403) outside the extension's paths. Audited by the server.
    pub async fn vcenter_send(
        &self,
        vc: &str,
        method: Method,
        path: &str,
        body: Option<serde_json::Value>,
    ) -> Result<(StatusCode, serde_json::Value), ApiError> {
        if !in_scope(self.scope, path) {
            return Err(ApiError::new(
                StatusCode::FORBIDDEN,
                format!("/api/{path} is outside this extension's vCenter paths"),
            ));
        }
        self.api.vcenter_send(vc, method, path, body).await
    }

    /// The cloud's HTTP client (its TLS trust settings and time-outs).
    pub fn http(&self) -> reqwest::Client {
        self.api.http()
    }

    /// This extension's state in the user's session (set at sign-in), if any.
    pub fn state(&self) -> Option<serde_json::Value> {
        self.api.state()
    }

    /// Replaces this extension's state in the user's session.
    pub async fn set_state(&self, state: serde_json::Value) -> Result<(), ApiError> {
        self.api.set_state(state).await
    }

    /// Records a change made on the extension's own product in the audit log.
    pub fn audit(&self, method: &Method, what: &str, outcome: Result<StatusCode, &ApiError>) {
        self.api.audit(method, what, outcome)
    }

    /// The same GET on every connected vCenter: `(vCenter id, answer)` each; one failing
    /// vCenter doesn't hide the others.
    pub async fn vcenter_get_all(
        &self,
        path: &str,
    ) -> Vec<(VcenterRef, Result<serde_json::Value, ApiError>)> {
        let mut out = Vec::new();
        for v in self.vcenters().into_iter().filter(|v| v.connected) {
            let r = self.vcenter_get(&v.id, path).await;
            out.push((v, r));
        }
        out
    }
}

impl<S: Send + Sync> FromRequestParts<S> for VmwareContext {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, _: &S) -> Result<Self, Self::Rejection> {
        let s = parts
            .extensions
            .get::<VmwareSession>()
            .cloned()
            .ok_or_else(|| {
                ApiError::new(StatusCode::UNAUTHORIZED, "not signed in to a VMware cloud")
            })?;
        let scope = parts
            .extensions
            .get::<VcenterScope>()
            .copied()
            .unwrap_or(VcenterScope(&[]));
        Ok(Self {
            cloud_id: s.cloud_id,
            platform: s.platform,
            api: s.api,
            scope: scope.0,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::in_scope;

    #[test]
    fn scope() {
        let s = &[
            "vcenter/namespace-management/clusters",
            "vcenter/namespaces/instances",
        ];
        assert!(in_scope(s, "vcenter/namespace-management/clusters"));
        assert!(in_scope(
            s,
            "vcenter/namespace-management/clusters/domain-c8"
        ));
        assert!(in_scope(s, "vcenter/namespaces/instances?x=1"));
        assert!(!in_scope(s, "vcenter/namespace-management/clusters-x"));
        assert!(!in_scope(
            s,
            "vcenter/namespace-management/clusters/../../vm"
        ));
        assert!(!in_scope(s, "vcenter/vm"));
        assert!(!in_scope(s, "vcenter/namespaces/instances/%2e%2e"));
        assert!(!in_scope(&[], "vcenter/vm"));
    }
}
