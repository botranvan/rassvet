//! The server's side of VMware extensions (`rassvet_ext_api::vmware`): vCenter calls on an
//! extension's behalf with the session's vCenter sessions, which the extension never sees.
//! Changes are audited like the gateway's. Also the sign-in / sign-out hooks of extensions for
//! products of their own (VCF Operations, …) and their per-session state.

use std::sync::Arc;

use axum::http::{Method, StatusCode};
use rassvet_ext_api::{
    ApiError, Extension,
    vmware::{
        BoxFuture, SignIn, SignInApi, Target, VcenterRef, VmwareApi, VmwareSession, in_scope,
    },
};

use super::{api_error, audit, signed_out_on_401, vcenter};
use crate::{
    config::Platform,
    session::CloudLogin,
    state::{AppState, Cloud},
};

struct Api {
    st: AppState,
    sid: String,
    /// The requesting extension.
    ext_id: &'static str,
    cloud_id: String,
    cloud: Arc<Cloud>,
    login: CloudLogin,
}

impl VmwareApi for Api {
    fn is_admin(&self) -> bool {
        self.login.platform_role().is_some_and(|r| r.admin)
    }

    fn vcenters(&self) -> Vec<VcenterRef> {
        vcenter::list(&self.cloud, &self.login)
            .into_iter()
            .map(|v| VcenterRef {
                id: v.id,
                fqdn: v.fqdn,
                connected: v.connected,
            })
            .collect()
    }

    fn vcenter_get<'a>(
        &'a self,
        vc: &'a str,
        path: &'a str,
    ) -> BoxFuture<'a, Result<serde_json::Value, ApiError>> {
        Box::pin(async move {
            let (client, session) = vcenter::target(&self.cloud, &self.login, vc)?;
            let result = client
                .get::<serde_json::Value>(&session, &format!("/api/{path}"))
                .await
                .map_err(|e| match e {
                    rassvet_vsphere_client::Error::Unauthorized(m) => {
                        ApiError::new(StatusCode::UNAUTHORIZED, m)
                    }
                    other => api_error(other.status(), other.to_string()),
                });
            signed_out_on_401(&self.st, &self.sid, &self.cloud_id, &self.cloud, result).await
        })
    }

    fn vcenter_send<'a>(
        &'a self,
        vc: &'a str,
        method: Method,
        path: &'a str,
        body: Option<serde_json::Value>,
    ) -> BoxFuture<'a, Result<(StatusCode, serde_json::Value), ApiError>> {
        Box::pin(async move {
            let (client, session) = vcenter::target(&self.cloud, &self.login, vc)?;
            let verb = reqwest::Method::from_bytes(method.as_str().as_bytes())
                .map_err(|_| ApiError::new(StatusCode::METHOD_NOT_ALLOWED, "method not allowed"))?;
            let result = client
                .send(&session, verb, &format!("/api/{path}"), body)
                .await
                .map(|(status, value)| {
                    (
                        StatusCode::from_u16(status.as_u16()).unwrap_or(StatusCode::OK),
                        value,
                    )
                })
                .map_err(|e| match e {
                    rassvet_vsphere_client::Error::Unauthorized(m) => {
                        ApiError::new(StatusCode::UNAUTHORIZED, m)
                    }
                    other => api_error(other.status(), other.to_string()),
                });
            if method != Method::GET {
                let shown = format!("vCenter {vc} /api/{path}");
                audit(
                    &self.cloud_id,
                    self.login.user_name(),
                    &method,
                    &shown,
                    &result,
                );
            }
            signed_out_on_401(&self.st, &self.sid, &self.cloud_id, &self.cloud, result).await
        })
    }

    fn http(&self) -> reqwest::Client {
        self.cloud.http.clone()
    }

    fn state(&self) -> Option<serde_json::Value> {
        self.login.ext_states()?.get(self.ext_id).cloned()
    }

    fn set_state<'a>(&'a self, state: serde_json::Value) -> BoxFuture<'a, Result<(), ApiError>> {
        Box::pin(async move {
            let (cloud_id, id) = (self.cloud_id.clone(), self.ext_id);
            self.st
                .sessions
                .update(&self.sid, move |sess| {
                    if let Some(m) = sess
                        .logins
                        .get_mut(&cloud_id)
                        .and_then(CloudLogin::ext_states_mut)
                    {
                        m.insert(id.to_owned(), state.clone());
                    }
                })
                .await
                .map(|_| ())
                .ok_or_else(|| ApiError::new(StatusCode::UNAUTHORIZED, "session expired"))
        })
    }

    fn audit(&self, method: &Method, what: &str, outcome: Result<StatusCode, &ApiError>) {
        let result = match outcome {
            Ok(s) => Ok((s, ())),
            Err(e) => Err(ApiError::new(e.status, e.message.clone())),
        };
        audit(
            &self.cloud_id,
            self.login.user_name(),
            method,
            what,
            &result,
        );
    }
}

/// The VMware session for an extension request of a vCenter / VCF cloud, when extension `id`
/// serves VMware clouds and is available in this one.
pub fn session_for(
    st: &AppState,
    sid: &str,
    cloud: &Arc<Cloud>,
    login: &CloudLogin,
    id: &str,
) -> Option<VmwareSession> {
    let platform = vmware_platform(cloud.cfg.platform)?;
    let ext = st.extensions.iter().find(|e| {
        e.manifest().id == id
            && e.target() == Target::Vmware
            && e.is_available_on_vmware(&cloud.cfg.id, platform)
    })?;
    Some(VmwareSession {
        cloud_id: cloud.cfg.id.clone(),
        platform,
        api: Arc::new(Api {
            st: st.clone(),
            sid: sid.to_owned(),
            ext_id: ext.manifest().id,
            cloud_id: cloud.cfg.id.clone(),
            cloud: cloud.clone(),
            login: login.clone(),
        }),
    })
}

/// `vcenter` / `vcf` for the extension checks, `None` for other platforms.
pub fn vmware_platform(p: Platform) -> Option<&'static str> {
    match p {
        Platform::Vcenter => Some("vcenter"),
        Platform::Vcf => Some("vcf"),
        _ => None,
    }
}

/// What an extension may use while the user signs in.
struct SignInSide<'a> {
    cloud: &'a Cloud,
    login: &'a CloudLogin,
    sddc_paths: &'static [&'static str],
}

impl SignInApi for SignInSide<'_> {
    fn http(&self) -> reqwest::Client {
        self.cloud.http.clone()
    }

    fn may_send_password(&self, host: &str) -> Result<(), String> {
        self.cloud.cfg.may_sign_in_to(host)
    }

    fn sddc_get<'a>(&'a self, path: &'a str) -> BoxFuture<'a, Result<serde_json::Value, ApiError>> {
        Box::pin(async move {
            if !in_scope(self.sddc_paths, path) {
                return Err(ApiError::new(
                    StatusCode::FORBIDDEN,
                    format!("/{path} is outside this extension's SDDC Manager paths"),
                ));
            }
            let (crate::state::Client::Vcf(c), CloudLogin::Vcf(l)) =
                (&self.cloud.client, self.login)
            else {
                return Err(ApiError::new(StatusCode::NOT_FOUND, "not a VCF cloud"));
            };
            c.get::<serde_json::Value>(&l.tokens, &format!("/{path}"))
                .await
                .map_err(|e| api_error(e.status(), e.to_string()))
        })
    }
}

/// The VMware extensions serving this cloud.
fn serving<'a>(st: &'a AppState, cloud: &Cloud) -> Vec<&'a std::sync::Arc<dyn Extension>> {
    let Some(platform) = vmware_platform(cloud.cfg.platform) else {
        return vec![];
    };
    st.extensions
        .iter()
        .filter(|e| {
            e.target() == Target::Vmware && e.is_available_on_vmware(&cloud.cfg.id, platform)
        })
        .collect()
}

/// After a vCenter / VCF sign-in: each serving extension's sign-in hook, its state kept in
/// the login. The password is only lent for this call.
pub async fn sign_in_all(st: &AppState, cloud: &Cloud, login: &mut CloudLogin, password: &str) {
    let Some(platform) = vmware_platform(cloud.cfg.platform) else {
        return;
    };
    let mut states = Vec::new();
    for e in serving(st, cloud) {
        let side = SignInSide {
            cloud,
            login,
            sddc_paths: e.sddc_paths(),
        };
        let state = e
            .vmware_sign_in(SignIn {
                cloud_id: &cloud.cfg.id,
                platform,
                user: login.user_name(),
                password,
                api: &side,
            })
            .await;
        if let Some(v) = state {
            states.push((e.manifest().id.to_owned(), v));
        }
    }
    if let Some(m) = login.ext_states_mut() {
        m.extend(states);
    }
}

/// At sign-out: each extension's sign-out hook with its state (best effort).
pub async fn sign_out_all(st: &AppState, cloud: &Cloud, login: &CloudLogin) {
    let Some(states) = login.ext_states() else {
        return;
    };
    for (id, state) in states {
        if let Some(e) = st.extensions.iter().find(|e| e.manifest().id == id) {
            e.vmware_sign_out(cloud.http.clone(), state.clone()).await;
        }
    }
}
