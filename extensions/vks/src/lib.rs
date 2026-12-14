//! vSphere Kubernetes Service (Workload Management), read-only — the first extension that
//! serves VMware clouds (vCenter / VCF) through `rassvet_ext_api::vmware`.
//!
//! Routes (`/api/ext/vks/...`), each merging every connected vCenter's answer:
//! * `GET supervisors`: `GET /api/vcenter/namespace-management/clusters` (Supervisors).
//! * `GET namespaces`: `GET /api/vcenter/namespaces/instances` (vSphere Namespaces).
//!
//! Endpoints are those of the vSphere Automation REST API (vSphere 7.0 U2 and later). The
//! answers are passed through, with the vCenter id added as `vc`; a vCenter that fails is
//! reported in `errors` instead of hiding the others. The extension can only GET these two
//! paths (and below): see [`Extension::vcenter_paths`].

use rassvet_ext_api::{
    ApiError, Extension, Manifest, NavItem, NavSection,
    axum::{Json, Router, routing::get},
    vmware::{Target, VmwareContext},
};
use serde::Serialize;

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

impl Extension for Vks {
    fn manifest(&self) -> Manifest {
        Manifest {
            id: ID,
            name: "vSphere Kubernetes Service",
            version: env!("CARGO_PKG_VERSION"),
            description: "Supervisors and vSphere Namespaces of the vCenter Servers (read-only)",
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
            .route("/namespaces", get(namespaces))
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
}
