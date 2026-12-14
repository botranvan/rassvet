//! vSphere Kubernetes Service (Workload Management) — the first extension that serves VMware
//! clouds (vCenter / VCF) through `rassvet_ext_api::vmware`.
//!
//! Routes (`/api/ext/vks/...`):
//! * `GET supervisors`: `GET /api/vcenter/namespace-management/clusters` of every vCenter.
//! * `GET namespaces`: `GET /api/vcenter/namespaces/instances` of every vCenter.
//! * `POST namespaces` `{vc, namespace, cluster, description?}`:
//!   `POST /api/vcenter/namespaces/instances` (create a vSphere Namespace on a Supervisor).
//! * `DELETE namespaces/{vc}/{namespace}`: `DELETE /api/vcenter/namespaces/instances/{namespace}`.
//!
//! Endpoints are those of the vSphere Automation REST API (vSphere 7.0 U2 and later). Lists
//! are passed through with the vCenter id added as `vc`; a vCenter that fails is reported in
//! `errors` instead of hiding the others. The extension reaches only these two paths (and
//! below): see [`Extension::vcenter_paths`]. The server audits the changes.

use rassvet_ext_api::{
    ApiError, Extension, Manifest, NavItem, NavSection,
    axum::{
        Json, Router,
        extract::Path,
        http::{Method, StatusCode},
        routing::{delete, get},
    },
    vmware::{Target, VmwareContext},
};
use serde::{Deserialize, Serialize};

pub struct Vks;

pub const ID: &str = "vks";

const SUPERVISORS: &str = "vcenter/namespace-management/clusters";
const NAMESPACES: &str = "vcenter/namespaces/instances";

#[derive(Debug, Serialize)]
pub struct Merged {
    pub items: Vec<serde_json::Value>,
    /// `<vCenter FQDN>: <error>` for each vCenter that failed.
    pub errors: Vec<String>,
}

async fn merged(ctx: &VmwareContext, path: &str) -> Merged {
    let mut out = Merged {
        items: vec![],
        errors: vec![],
    };
    for (vc, r) in ctx.vcenter_get_all(path).await {
        match r {
            Ok(serde_json::Value::Array(list)) => {
                out.items.extend(list.into_iter().map(|mut x| {
                    if let Some(o) = x.as_object_mut() {
                        o.insert("vc".into(), vc.id.clone().into());
                    }
                    x
                }))
            }
            Ok(_) => out.errors.push(format!("{}: unexpected answer", vc.fqdn)),
            // Workload Management not available on this vCenter (API missing).
            Err(e) if e.status.as_u16() == 404 => {}
            Err(e) => out.errors.push(format!("{}: {}", vc.fqdn, e.message)),
        }
    }
    out
}

async fn supervisors(ctx: VmwareContext) -> Result<Json<Merged>, ApiError> {
    Ok(Json(merged(&ctx, SUPERVISORS).await))
}

async fn namespaces(ctx: VmwareContext) -> Result<Json<Merged>, ApiError> {
    Ok(Json(merged(&ctx, NAMESPACES).await))
}

/// A Kubernetes namespace name (DNS-1123 label), which vSphere Namespaces must be.
pub fn valid_namespace(s: &str) -> bool {
    (1..=63).contains(&s.len())
        && s.bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        && !s.starts_with('-')
        && !s.ends_with('-')
}

/// A vCenter or cluster id as the gateway accepts it.
fn valid_id(s: &str) -> bool {
    (1..=128).contains(&s.len())
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | ':'))
        && s.chars().any(|c| c.is_ascii_alphanumeric())
}

fn bad(m: &str) -> ApiError {
    ApiError::new(StatusCode::BAD_REQUEST, m)
}

#[derive(Debug, Deserialize)]
pub struct NewNamespace {
    pub vc: String,
    pub namespace: String,
    /// The Supervisor's cluster id (`domain-c8`).
    pub cluster: String,
    #[serde(default)]
    pub description: Option<String>,
}

async fn create_namespace(
    ctx: VmwareContext,
    Json(n): Json<NewNamespace>,
) -> Result<(StatusCode, Json<serde_json::Value>), ApiError> {
    if !valid_namespace(&n.namespace) {
        return Err(bad(
            "the name must be lowercase letters, digits and hyphens (at most 63)",
        ));
    }
    if !valid_id(&n.vc) || !valid_id(&n.cluster) {
        return Err(bad("invalid vCenter or Supervisor id"));
    }
    let description = n.description.unwrap_or_default();
    if description.len() > 1024 {
        return Err(bad("the description is too long"));
    }
    let body = serde_json::json!({
        "namespace": n.namespace,
        "cluster": n.cluster,
        "description": description,
    });
    let (status, v) = ctx
        .vcenter_send(&n.vc, Method::POST, NAMESPACES, Some(body))
        .await?;
    Ok((status, Json(v)))
}

async fn delete_namespace(
    ctx: VmwareContext,
    Path((vc, namespace)): Path<(String, String)>,
) -> Result<StatusCode, ApiError> {
    if !valid_namespace(&namespace) || !valid_id(&vc) {
        return Err(bad("invalid namespace"));
    }
    ctx.vcenter_send(
        &vc,
        Method::DELETE,
        &format!("{NAMESPACES}/{namespace}"),
        None,
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

impl Extension for Vks {
    fn manifest(&self) -> Manifest {
        Manifest {
            id: ID,
            name: "vSphere Kubernetes Service",
            version: env!("CARGO_PKG_VERSION"),
            description: "Supervisors and vSphere Namespaces of the vCenter Servers",
            service_types: &[],
        }
    }

    fn nav(&self) -> Vec<NavItem> {
        let item = |id: &str, label: &str, path: &str, icon: &str| NavItem {
            id: format!("{ID}.{id}"),
            group: "Kubernetes".into(),
            label: label.into(),
            path: format!("/ext/{ID}/{path}"),
            icon: icon.into(),
            section: NavSection::Project,
            role: None,
        };
        vec![
            item("supervisors", "Supervisors", "supervisors", "container"),
            item("namespaces", "vSphere Namespaces", "namespaces", "boxes"),
        ]
    }

    fn router(&self) -> Router {
        Router::new()
            .route("/supervisors", get(supervisors))
            .route("/namespaces", get(namespaces).post(create_namespace))
            .route("/namespaces/{vc}/{namespace}", delete(delete_namespace))
    }

    fn target(&self) -> Target {
        Target::Vmware
    }

    fn vcenter_paths(&self) -> &'static [&'static str] {
        &[SUPERVISORS, NAMESPACES]
    }

    fn vcenter_probe(&self) -> Option<&'static str> {
        Some(SUPERVISORS)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serves_vmware_only() {
        assert_eq!(Vks.target(), Target::Vmware);
        assert!(Vks.is_available_on_vmware("vcf", "vcf"));
        for p in Vks.vcenter_paths() {
            assert!(rassvet_ext_api::vmware::in_scope(Vks.vcenter_paths(), p));
        }
        assert!(!rassvet_ext_api::vmware::in_scope(
            Vks.vcenter_paths(),
            "vcenter/vm"
        ));
    }

    #[test]
    fn namespace_names() {
        for ok in ["team-a", "a", "ml-train-2"] {
            assert!(valid_namespace(ok), "{ok}");
        }
        for bad in ["", "Team", "-a", "a-", "a_b", "a.b", &"x".repeat(64)] {
            assert!(!valid_namespace(bad), "{bad}");
        }
    }
}
