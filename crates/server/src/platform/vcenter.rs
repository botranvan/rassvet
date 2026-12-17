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

use super::rules::{self, Kind, Rule};
use super::{api_error, audit, resolve, signed_out_on_401};
use crate::{
    api::{SelectedCloud, SessionId},
    session::CloudLogin,
    state::{AppState, Client, Cloud},
};

/// Id of the single vCenter of a `vcenter` cloud.
const SINGLE: &str = "vc";

/// The vCenter REST calls (`/api/<path>`) the pages make. Endpoints: vSphere Automation
/// REST API (vSphere 7.0 U2+): `vcenter/*` (inventory, VM lifecycle, clone, relocate,
/// hardware, power, guest power, console tickets, VM templates, OVF deploy, ISO mount,
/// Tools and hardware upgrades, storage policies, customization specs, resource pools, host
/// connection, certificates), `content/*` (content libraries and items), `cis/tagging/*`
/// (tags), `cis/tasks` and `esx/settings/*` (vSphere Lifecycle Manager images).
pub(crate) const RULES: &[Rule] = &[
    // Inventory (read).
    Rule::get("vcenter/vm"),
    Rule::get("vcenter/vm/{id}"),
    Rule::get("vcenter/vm/{id}/power"),
    Rule::get("vcenter/vm/{id}/guest/identity"),
    Rule::get("vcenter/vm/{id}/guest/networking/interfaces"),
    Rule::get("vcenter/vm/{id}/guest/local-filesystem"),
    Rule::get("vcenter/vm/{id}/hardware/ethernet"),
    Rule::get("vcenter/vm/{id}/hardware/ethernet/{id}"),
    Rule::get("vcenter/vm/{id}/hardware/disk"),
    Rule::get("vcenter/vm/{id}/hardware/disk/{id}"),
    Rule::get("vcenter/vm/{id}/hardware/cdrom"),
    Rule::get("vcenter/vm/{id}/hardware/cdrom/{id}"),
    Rule::get("vcenter/vm/{id}/hardware/boot"),
    Rule::get("vcenter/vm/{id}/hardware/boot/device"),
    Rule::get("vcenter/datacenter"),
    Rule::get("vcenter/datacenter/{id}"),
    Rule::get("vcenter/cluster"),
    Rule::get("vcenter/cluster/{id}"),
    Rule::get("vcenter/host"),
    Rule::get("vcenter/host/{id}"),
    Rule::get("vcenter/resource-pool"),
    Rule::get("vcenter/resource-pool/{id}"),
    Rule::get("vcenter/folder"),
    Rule::get("vcenter/datastore"),
    Rule::get("vcenter/datastore/{id}"),
    Rule::get("vcenter/network"),
    Rule::get("content/library"),
    Rule::get("content/library/{id}"),
    Rule::get("content/library/item"),
    Rule::get("content/library/item/{id}"),
    Rule::get("vcenter/vm/{id}/tools"),
    Rule::get("vcenter/vm/{id}/storage/policy"),
    Rule::get("vcenter/storage/policies"),
    Rule::get("vcenter/guest/customization-specs"),
    Rule::get("vcenter/guest/customization-specs/{name}"),
    Rule::get("cis/tagging/category"),
    Rule::get("cis/tagging/category/{id}"),
    Rule::get("cis/tagging/tag"),
    Rule::get("cis/tagging/tag/{id}"),
    Rule::post("cis/tagging/tag-association")
        .with_actions(&["list-attached-tags"])
        .reads_only(),
    // Virtual machine lifecycle: create, clone (7.0 U1+), relocate / migrate (7.0 U1+), delete.
    Rule::post("vcenter/vm"),
    Rule::post("vcenter/vm").with_actions(&["clone"]),
    Rule::post("vcenter/vm/{id}").with_actions(&["relocate"]),
    Rule::delete("vcenter/vm/{id}"),
    Rule::post("vcenter/vm/{id}/power").with_actions(&["start", "stop", "suspend", "reset"]),
    Rule::post("vcenter/vm/{id}/guest/power").with_actions(&["shutdown", "reboot", "standby"]),
    Rule::post("vcenter/vm/{id}/console/tickets"),
    // Virtual machine hardware.
    Rule::patch("vcenter/vm/{id}/hardware/cpu"),
    Rule::patch("vcenter/vm/{id}/hardware/memory"),
    Rule::patch("vcenter/vm/{id}/hardware/boot"),
    Rule::put("vcenter/vm/{id}/hardware/boot/device"),
    // Customization specs: delete, apply to a powered-off VM. Import goes through
    // `spec_import` (the imported spec holds passwords, so it never comes to the browser);
    // duplicate and rename go through vim25 (`/api/platform/vim/<vc>/customization-specs/...`)
    // so passwords stay in vCenter; a spec read here has its passwords hidden (`hide_secrets`).
    Rule::delete("vcenter/guest/customization-specs/{name}"),
    Rule::put("vcenter/vm/{id}/guest/customization"),
    // Key providers: health, create a native one, delete. Exporting (backup) goes through
    // `/api/platform/vim/<vc>/key-providers/<p>/backup`, which downloads the file itself.
    Rule::get("vcenter/crypto-manager/kms/providers"),
    Rule::get("vcenter/crypto-manager/kms/providers/{name}"),
    Rule::post("vcenter/crypto-manager/kms/providers"),
    Rule::delete("vcenter/crypto-manager/kms/providers/{name}"),
    // Tags and categories: rename, describe (and a category's cardinality / types).
    Rule::patch("cis/tagging/tag/{id}"),
    Rule::patch("cis/tagging/category/{id}"),
    // Content libraries: local library settings and delete, item name / description,
    // subscribed library sync.
    Rule::get("content/local-library/{id}"),
    Rule::patch("content/local-library/{id}"),
    Rule::delete("content/local-library/{id}"),
    Rule::patch("content/library/item/{id}"),
    Rule::get("content/subscribed-library/{id}"),
    Rule::post("content/subscribed-library/{id}").with_actions(&["sync"]),
    Rule::post("vcenter/vm/{id}/hardware/disk"),
    Rule::delete("vcenter/vm/{id}/hardware/disk/{id}"),
    Rule::post("vcenter/vm/{id}/hardware/ethernet"),
    Rule::patch("vcenter/vm/{id}/hardware/ethernet/{id}"),
    Rule::delete("vcenter/vm/{id}/hardware/ethernet/{id}"),
    Rule::post("vcenter/vm/{id}/hardware/ethernet/{id}").with_actions(&["connect", "disconnect"]),
    Rule::post("vcenter/vm/{id}/hardware/cdrom"),
    Rule::patch("vcenter/vm/{id}/hardware/cdrom/{id}"),
    Rule::delete("vcenter/vm/{id}/hardware/cdrom/{id}"),
    Rule::post("vcenter/vm/{id}/hardware/cdrom/{id}").with_actions(&["connect", "disconnect"]),
    Rule::post("vcenter/iso/image").with_actions(&["mount"]),
    // Templates: deploy, create from a VM, OVF deploy; content libraries and their items.
    Rule::post("vcenter/vm-template/library-items"),
    Rule::post("vcenter/vm-template/library-items/{id}").with_actions(&["deploy"]),
    Rule::post("vcenter/ovf/library-item/{id}").with_actions(&["deploy"]),
    Rule::post("content/local-library"),
    Rule::delete("content/library/item/{id}"),
    // VMware Tools and virtual hardware (compatibility) upgrades; storage policies.
    Rule::post("vcenter/vm/{id}/tools").with_actions(&["upgrade"]),
    Rule::post("vcenter/vm/{id}/hardware").with_actions(&["upgrade"]),
    Rule::patch("vcenter/vm/{id}/storage/policy"),
    // Tags and categories (vSphere Automation `cis/tagging`), attached to VMs.
    Rule::post("cis/tagging/category"),
    Rule::delete("cis/tagging/category/{id}"),
    Rule::post("cis/tagging/tag"),
    Rule::delete("cis/tagging/tag/{id}"),
    Rule::post("cis/tagging/tag-association/{id}").with_actions(&["attach", "detach"]),
    // Resource pools.
    Rule::post("vcenter/resource-pool"),
    Rule::patch("vcenter/resource-pool/{id}"),
    Rule::delete("vcenter/resource-pool/{id}"),
    // ESXi host connection (adding / removing hosts stays with vCenter / SDDC Manager).
    Rule::post("vcenter/host/{id}").with_actions(&["connect", "disconnect"]),
    // Virtual serial ports.
    Rule::get("vcenter/vm/{id}/hardware/serial"),
    Rule::get("vcenter/vm/{id}/hardware/serial/{id}"),
    Rule::post("vcenter/vm/{id}/hardware/serial"),
    Rule::patch("vcenter/vm/{id}/hardware/serial/{id}"),
    Rule::delete("vcenter/vm/{id}/hardware/serial/{id}"),
    Rule::post("vcenter/vm/{id}/hardware/serial/{id}").with_actions(&["connect", "disconnect"]),
    // A VM captured as an OVF package in a content library item (OVF export).
    Rule::post("vcenter/ovf/library-item"),
    // Asynchronous operations started with `vmw-task=true` (vLCM).
    Rule::get("cis/tasks/{id}"),
    // vSphere Lifecycle Manager cluster images (`esx/settings`): the image, its last
    // compliance result, compliance scan and remediation, drafts (base image, components,
    // commit), the depot's base images and turning image management on.
    Rule::get("esx/settings/clusters/{id}/software"),
    Rule::post("esx/settings/clusters/{id}/software").with_actions(&["scan", "apply"]),
    Rule::get("esx/settings/clusters/{id}/software/compliance"),
    Rule::get("esx/settings/clusters/{id}/enablement/software"),
    Rule::put("esx/settings/clusters/{id}/enablement/software"),
    Rule::get("esx/settings/clusters/{id}/software/drafts"),
    Rule::post("esx/settings/clusters/{id}/software/drafts"),
    Rule::get("esx/settings/clusters/{id}/software/drafts/{id}"),
    Rule::delete("esx/settings/clusters/{id}/software/drafts/{id}"),
    Rule::post("esx/settings/clusters/{id}/software/drafts/{id}").with_actions(&["commit"]),
    Rule::get("esx/settings/clusters/{id}/software/drafts/{id}/software/base-image"),
    Rule::put("esx/settings/clusters/{id}/software/drafts/{id}/software/base-image"),
    Rule::get("esx/settings/clusters/{id}/software/drafts/{id}/software/components"),
    Rule::patch("esx/settings/clusters/{id}/software/drafts/{id}/software/components"),
    Rule::delete("esx/settings/clusters/{id}/software/drafts/{id}/software/components/{id}"),
    Rule::get("esx/settings/depot-content/base-images"),
    // vCenter machine SSL (TLS) certificate: view, renew (VMCA), replace with a VMCA-signed
    // or a custom certificate; trusted root certificate chains.
    Rule::get("vcenter/certificate-management/vcenter/tls"),
    Rule::put("vcenter/certificate-management/vcenter/tls"),
    Rule::post("vcenter/certificate-management/vcenter/tls")
        .with_actions(&["renew", "replace-vmca-signed"]),
    Rule::get("vcenter/certificate-management/vcenter/trusted-root-chains"),
    Rule::post("vcenter/certificate-management/vcenter/trusted-root-chains"),
    Rule::get("vcenter/certificate-management/vcenter/trusted-root-chains/{id}"),
    Rule::delete("vcenter/certificate-management/vcenter/trusted-root-chains/{id}"),
    // vCenter appliance DNS servers (`{mode: dhcp | is_static, servers}`), NTP servers and time
    // synchronization mode (DISABLED | NTP | HOST). With SDDC Manager's DNS / NTP API deprecated
    // in VCF 9.1, this is how a vCenter's own settings are changed.
    Rule::get("appliance/networking/dns/servers"),
    Rule::put("appliance/networking/dns/servers"),
    Rule::get("appliance/ntp"),
    Rule::put("appliance/ntp"),
    Rule::get("appliance/timesync"),
    Rule::put("appliance/timesync"),
];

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
pub(crate) fn list(cloud: &Cloud, login: &CloudLogin) -> Vec<VcenterInfo> {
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
pub(crate) fn target(
    cloud: &Cloud,
    login: &CloudLogin,
    vc: &str,
) -> Result<(Vsphere, Session), ApiError> {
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
    let kind = rules::check(RULES, &method, &path, uri.query(), &format!("/api/{path}"))?;
    let (sid, cloud_id, cloud, login) = resolve(&st, sid_ext, selected).await?;
    let (client, session) = target(&cloud, &login, &vc)?;
    let body = if body.is_empty() {
        None
    } else {
        Some(serde_json::from_slice(&body).map_err(|e| {
            ApiError::new(StatusCode::BAD_REQUEST, format!("invalid JSON body: {e}"))
        })?)
    };
    let target = match rules::canonical_query(uri.query()) {
        Some(q) => format!("/api/{}?{q}", rules::encode_path(&path)),
        None => format!("/api/{}", rules::encode_path(&path)),
    };
    let shown = format!("vCenter {vc} {target}");
    let verb = method.clone();
    let method = reqwest::Method::from_bytes(method.as_str().as_bytes())
        .map_err(|_| ApiError::new(StatusCode::METHOD_NOT_ALLOWED, "method not allowed"))?;
    let result = client
        .send(&session, method, &target, body)
        .await
        .map(|(status, mut value)| {
            if verb == Method::GET {
                hide_secrets(&mut value);
            }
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
    if kind == Kind::Change {
        audit(&cloud_id, login.user_name(), &verb, &shown, &result);
    }
    signed_out_on_401(&st, &sid, &cloud_id, &cloud, result).await
}

/// Body of `POST /api/platform/vsphere-spec-import/{vc}`: an exported customization spec
/// file, and the name to create it under (none: only read the file).
#[derive(serde::Deserialize)]
pub struct SpecImport {
    item: String,
    name: Option<String>,
}

/// Largest spec file accepted (the page refuses more than 256 KB too).
const MAX_SPEC_FILE: usize = 256 * 1024;

/// A customization spec name vCenter accepts: 1 to 80 characters, no control characters.
fn spec_name_ok(n: &str) -> bool {
    let n = n.trim();
    !n.is_empty() && n.chars().count() <= 80 && !n.chars().any(char::is_control)
}

/// `POST /api/platform/vsphere-spec-import/{vc}`: vCenter reads an exported customization
/// spec (`?action=import`). Without a name it answers that spec with its passwords hidden, for
/// the page to show; with one it creates the spec under that name, in the same call, so the
/// passwords of the file never come back to the browser.
pub async fn spec_import(
    State(st): State<AppState>,
    sid_ext: Option<axum::Extension<SessionId>>,
    selected: Option<axum::Extension<SelectedCloud>>,
    Path(vc): Path<String>,
    Json(req): Json<SpecImport>,
) -> Result<(StatusCode, Json<serde_json::Value>), ApiError> {
    if req.item.trim().is_empty() || req.item.len() > MAX_SPEC_FILE {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "the file must hold a customization spec of at most 256 KB",
        ));
    }
    if let Some(n) = &req.name
        && !spec_name_ok(n)
    {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "the name must have 1 to 80 characters",
        ));
    }
    let (sid, cloud_id, cloud, login) = resolve(&st, sid_ext, selected).await?;
    let (client, session) = target(&cloud, &login, &vc)?;
    let call = |path: &'static str, body: serde_json::Value| {
        let (client, session) = (client.clone(), session.clone());
        async move {
            client
                .send(&session, reqwest::Method::POST, path, Some(body))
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
                })
        }
    };
    let imported = call(
        "/api/vcenter/guest/customization-specs?action=import",
        serde_json::json!({ "item": req.item }),
    )
    .await;
    let result = match (imported, req.name) {
        (Err(e), _) => Err(e),
        (Ok((status, mut spec)), None) => {
            hide_secrets(&mut spec);
            Ok((status, Json(spec)))
        }
        (Ok((_, mut spec)), Some(name)) => {
            let name = name.trim().to_owned();
            if let Some(m) = spec.as_object_mut() {
                m.insert("name".into(), serde_json::Value::String(name.clone()));
            }
            let created = call("/api/vcenter/guest/customization-specs", spec)
                .await
                .map(|(status, _)| (status, Json(serde_json::json!({ "name": name }))));
            let shown =
                format!("vCenter {vc} /api/vcenter/guest/customization-specs (import {name:?})");
            audit(
                &cloud_id,
                login.user_name(),
                &Method::POST,
                &shown,
                &created,
            );
            created
        }
    };
    signed_out_on_401(&st, &sid, &cloud_id, &cloud, result).await
}

/// Replaces every value under a key that names a password, key or secret with a marker
/// (customization specs hold Windows administrator and domain passwords, and a product key).
fn hide_secrets(v: &mut serde_json::Value) {
    match v {
        serde_json::Value::Object(m) => {
            for (k, x) in m.iter_mut() {
                let k = k.to_ascii_lowercase();
                if (k.contains("password")
                    || k.contains("secret")
                    || k == "product_key"
                    || k == "private_key")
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
        let (path, q) = p.split_once('?').map_or((p, None), |(a, b)| (a, Some(b)));
        super::rules::check(super::RULES, &m, path, q, p).is_ok()
    }

    #[test]
    fn spec_names() {
        assert!(super::spec_name_ok("Linux web (DHCP)"));
        assert!(!super::spec_name_ok("  "));
        assert!(!super::spec_name_ok(&"a".repeat(81)));
        assert!(!super::spec_name_ok("a\nb"));
    }

    #[test]
    fn hides_spec_secrets() {
        let mut v = serde_json::json!({"spec": {"configuration_spec": {"windows_config": {"sysprep": {
            "gui_unattended": {"password": {"value": "p", "is_plain_text": true}, "auto_logon": false},
            "domain": {"domain_password": "d", "domain": "corp"},
            "user_data": {"product_key": "AAAA", "full_name": "x"}}}}}});
        super::hide_secrets(&mut v);
        let s = v.to_string();
        assert!(!s.contains("\"p\"") && !s.contains("\"d\"") && !s.contains("AAAA"));
        assert!(s.contains("corp") && s.contains("auto_logon"));
    }

    #[test]
    fn appliance_time_and_dns_only() {
        for p in [
            "appliance/networking/dns/servers",
            "appliance/ntp",
            "appliance/timesync",
        ] {
            assert!(ok(Method::GET, p), "{p}");
            assert!(ok(Method::PUT, p), "{p}");
            assert!(!ok(Method::DELETE, p), "{p}");
        }
        for p in [
            "appliance/access/ssh",
            "appliance/networking/interfaces",
            "appliance/shutdown",
        ] {
            assert!(!ok(Method::PUT, p), "{p}");
        }
    }

    #[test]
    fn gateway_rules() {
        for p in [
            "vcenter/vm",
            "vcenter/vm/vm-1",
            "vcenter/folder?type=VIRTUAL_MACHINE",
            "content/library/item?library_id=abc",
        ] {
            assert!(ok(Method::GET, p), "{p}");
        }
        assert!(ok(Method::POST, "vcenter/vm/vm-1/power?action=start"));
        assert!(ok(
            Method::POST,
            "vcenter/vm/vm-1/guest/power?action=shutdown"
        ));
        assert!(ok(Method::DELETE, "vcenter/vm/vm-1"));
        assert!(ok(
            Method::POST,
            "vcenter/ovf/library-item/abc?action=deploy"
        ));
        for p in ["session", "appliance/access/ssh", "vcenter/../session", ""] {
            assert!(!ok(Method::GET, p), "{p}");
        }
        assert!(ok(Method::POST, "vcenter/vm?action=clone"));
        assert!(ok(Method::POST, "vcenter/vm/vm-1?action=relocate"));
        assert!(ok(Method::POST, "vcenter/vm/vm-1/hardware/disk"));
        assert!(ok(Method::DELETE, "vcenter/vm/vm-1/hardware/disk/2000"));
        assert!(ok(
            Method::POST,
            "vcenter/vm/vm-1/hardware/ethernet/4000?action=disconnect"
        ));
        assert!(ok(Method::POST, "vcenter/resource-pool"));
        // Phase 19: specs by name, import / export read only, library and tag edits.
        assert!(ok(
            Method::DELETE,
            "vcenter/guest/customization-specs/Linux web (DHCP)"
        ));
        // Import and create go through `spec_import`, never the gateway (passwords).
        assert!(!ok(
            Method::POST,
            "vcenter/guest/customization-specs?action=import"
        ));
        assert!(!ok(Method::POST, "vcenter/guest/customization-specs"));
        assert!(!ok(
            Method::POST,
            "vcenter/guest/customization-specs/lin?action=export"
        ));
        assert!(!ok(Method::PUT, "vcenter/guest/customization-specs/lin"));
        assert!(!ok(
            Method::POST,
            "vcenter/guest/customization-specs/lin?action=delete"
        ));
        assert!(ok(Method::PUT, "vcenter/vm/vm-1/guest/customization"));
        // Key providers: export only through the backup route.
        assert!(ok(Method::POST, "vcenter/crypto-manager/kms/providers"));
        assert!(ok(
            Method::DELETE,
            "vcenter/crypto-manager/kms/providers/Native KP"
        ));
        assert!(!ok(
            Method::POST,
            "vcenter/crypto-manager/kms/providers?action=export"
        ));
        assert!(!ok(
            Method::POST,
            "vcenter/crypto-manager/kms/providers?action=import"
        ));
        assert!(ok(
            Method::POST,
            "content/subscribed-library/abc?action=sync"
        ));
        assert!(!ok(
            Method::POST,
            "content/subscribed-library/abc?action=evict"
        ));
        assert!(!ok(Method::DELETE, "content/subscribed-library/abc"));
        assert!(ok(Method::PATCH, "vcenter/vm/vm-1/hardware/boot"));
        assert!(ok(Method::PUT, "vcenter/vm/vm-1/hardware/boot/device"));
        assert!(!ok(Method::PUT, "vcenter/vm/vm-1/hardware/boot"));
        assert!(ok(Method::DELETE, "content/library/item/abc"));
        assert!(ok(Method::POST, "vcenter/host/host-1?action=connect"));
        assert!(ok(Method::POST, "vcenter/vm/vm-1/tools?action=upgrade"));
        assert!(ok(
            Method::POST,
            "cis/tagging/tag-association/urn:vmomi:InventoryServiceTag:abc:GLOBAL?action=attach"
        ));
        let (p, q) = (
            "cis/tagging/tag-association",
            Some("action=list-attached-tags"),
        );
        assert_eq!(
            super::rules::check(super::RULES, &Method::POST, p, q, p).unwrap(),
            super::rules::Kind::Read
        );
        assert!(!ok(
            Method::POST,
            "cis/tagging/tag-association?action=attach"
        ));
        // Adding / removing hosts and clusters stays with vCenter and SDDC Manager.
        assert!(!ok(Method::DELETE, "vcenter/host/host-1"));
        assert!(!ok(Method::POST, "vcenter/host"));
        assert!(!ok(Method::DELETE, "vcenter/cluster/domain-c1"));
        assert!(!ok(Method::POST, "vcenter/vm/vm-1/power?action=reboot"));
        assert!(!ok(Method::POST, "vcenter/vm?action=instant-clone"));
        assert_eq!(
            super::host_of("https://vc.example.com:443"),
            "vc.example.com"
        );
    }
}
