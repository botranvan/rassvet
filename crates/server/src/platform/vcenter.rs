//! vCenter Server REST calls of the virtual machine pages, for `vcenter` clouds (their one
//! vCenter, id `vc`) and `vcf` clouds (the workload domains' vCenters, by SDDC Manager id).

use axum::{
    Json,
    body::Bytes,
    extract::{Path, State},
    http::{Method, StatusCode, Uri},
};
use rassvet_ext_api::ApiError;
use rassvet_vsphere_client::{Product, Session, Vsphere};
use serde::Serialize;

use super::{api_error, resolve, signed_out_on_401};
use crate::{
    api::{SelectedCloud, SessionId},
    session::CloudLogin,
    state::{AppState, Client, Cloud},
};

/// Id of the single vCenter of a `vcenter` cloud.
const SINGLE: &str = "vc";

/// First segments of `/api/...` the pages may reach.
const RESOURCES: &[&str] = &["vcenter", "content"];

pub(crate) fn allowed(path: &str) -> bool {
    let first = path.split('/').next().unwrap_or_default();
    !path.contains("..") && RESOURCES.contains(&first)
}

#[derive(Debug, Serialize)]
pub struct VcenterInfo {
    pub id: String,
    pub fqdn: String,
    /// VCF: the workload domain the vCenter belongs to.
    pub domain_id: Option<String>,
    pub connected: bool,
    pub error: Option<String>,
}

fn host_of(url: &str) -> String {
    reqwest::Url::parse(url)
        .ok()
        .and_then(|u| u.host_str().map(str::to_owned))
        .unwrap_or_else(|| url.to_owned())
}

/// The vCenters of a login.
fn list(cloud: &Cloud, login: &CloudLogin) -> Vec<VcenterInfo> {
    match (&cloud.client, login) {
        (Client::Vsphere(c), CloudLogin::Vsphere(l)) if l.session.product == Product::Vcenter => {
            vec![VcenterInfo {
                id: SINGLE.into(),
                fqdn: host_of(c.base_url()),
                domain_id: None,
                connected: true,
                error: None,
            }]
        }
        (Client::Vcf(_), CloudLogin::Vcf(l)) => l
            .vcenters
            .iter()
            .map(|v| VcenterInfo {
                id: v.id.clone(),
                fqdn: v.fqdn.clone(),
                domain_id: v.domain_id.clone(),
                connected: v.session.is_some(),
                error: v.error.clone(),
            })
            .collect(),
        _ => vec![],
    }
}

/// Client and session for vCenter `vc` of a login.
fn target(cloud: &Cloud, login: &CloudLogin, vc: &str) -> Result<(Vsphere, Session), ApiError> {
    match (&cloud.client, login) {
        (Client::Vsphere(c), CloudLogin::Vsphere(l))
            if vc == SINGLE && l.session.product == Product::Vcenter =>
        {
            Ok((c.clone(), l.session.clone()))
        }
        (Client::Vcf(_), CloudLogin::Vcf(l)) => {
            let v =
                l.vcenters.iter().find(|v| v.id == vc).ok_or_else(|| {
                    ApiError::new(StatusCode::NOT_FOUND, "unknown vCenter Server")
                })?;
            let s = v.session.clone().ok_or_else(|| {
                ApiError::new(
                    StatusCode::BAD_GATEWAY,
                    format!(
                        "not signed in to vCenter Server {}: {}",
                        v.fqdn,
                        v.error.as_deref().unwrap_or("unknown error")
                    ),
                )
            })?;
            Ok((Vsphere::new(cloud.http.clone(), &v.url), s))
        }
        _ => Err(ApiError::new(
            StatusCode::NOT_FOUND,
            "this cloud has no vCenter Server",
        )),
    }
}

/// `GET /api/platform/vcenters`: the vCenter Servers the virtual machine pages use.
pub async fn vcenters(
    State(st): State<AppState>,
    sid_ext: Option<axum::Extension<SessionId>>,
    selected: Option<axum::Extension<SelectedCloud>>,
) -> Result<Json<Vec<VcenterInfo>>, ApiError> {
    let (_, _, cloud, login) = resolve(&st, sid_ext, selected).await?;
    Ok(Json(list(&cloud, &login)))
}

/// `ANY /api/platform/vsphere/{vc}/{*path}`: forwards to `/api/{path}` of vCenter `vc` with
/// Rassvet's session there. A session vCenter no longer knows signs the cloud out (401).
pub async fn gateway(
    State(st): State<AppState>,
    sid_ext: Option<axum::Extension<SessionId>>,
    selected: Option<axum::Extension<SelectedCloud>>,
    method: Method,
    Path((vc, path)): Path<(String, String)>,
    uri: Uri,
    body: Bytes,
) -> Result<(StatusCode, Json<serde_json::Value>), ApiError> {
    if !allowed(&path) {
        return Err(ApiError::new(
            StatusCode::NOT_FOUND,
            format!("/api/{path} is not available through Rassvet"),
        ));
    }
    let (sid, cloud_id, cloud, login) = resolve(&st, sid_ext, selected).await?;
    let (client, session) = target(&cloud, &login, &vc)?;
    let body = if body.is_empty() {
        None
    } else {
        Some(serde_json::from_slice(&body).map_err(|e| {
            ApiError::new(StatusCode::BAD_REQUEST, format!("invalid JSON body: {e}"))
        })?)
    };
    let target = match uri.query() {
        Some(q) => format!("/api/{path}?{q}"),
        None => format!("/api/{path}"),
    };
    let method = reqwest::Method::from_bytes(method.as_str().as_bytes())
        .map_err(|_| ApiError::new(StatusCode::METHOD_NOT_ALLOWED, "method not allowed"))?;
    let result = client
        .send(&session, method, &target, body)
        .await
        .map(|(status, value)| {
            (
                StatusCode::from_u16(status.as_u16()).unwrap_or(StatusCode::OK),
                Json(value),
            )
        })
        .map_err(|e| match e {
            rassvet_vsphere_client::Error::Unauthorized(m) => {
                ApiError::new(StatusCode::UNAUTHORIZED, m)
            }
            other => api_error(other.status(), other.to_string()),
        });
    signed_out_on_401(&st, &sid, &cloud_id, &cloud, result).await
}

#[cfg(test)]
mod tests {
    #[test]
    fn gateway_allowlist() {
        for ok in [
            "vcenter/vm",
            "vcenter/vm/vm-1/power",
            "content/library/item",
        ] {
            assert!(super::allowed(ok), "{ok}");
        }
        for no in ["session", "appliance/access/ssh", "vcenter/../session", ""] {
            assert!(!super::allowed(no), "{no}");
        }
        assert_eq!(
            super::host_of("https://vc.example.com:443"),
            "vc.example.com"
        );
    }
}
