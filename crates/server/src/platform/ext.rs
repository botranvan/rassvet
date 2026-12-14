//! The server's side of VMware extensions (`rassvet_ext_api::vmware`): vCenter calls on an
//! extension's behalf with the session's vCenter sessions, which the extension never sees.
//! Changes are audited like the gateway's.

use std::sync::Arc;

use axum::http::{Method, StatusCode};
use rassvet_ext_api::{
    ApiError,
    vmware::{BoxFuture, Target, VcenterRef, VmwareApi, VmwareSession},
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
    cloud_id: String,
    cloud: Arc<Cloud>,
    login: CloudLogin,
}

impl VmwareApi for Api {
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
    st.extensions.iter().find(|e| {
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
