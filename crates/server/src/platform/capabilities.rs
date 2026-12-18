//! Capability discovery: which VMware components a cloud has and whether Rassvet can use
//! them, as one state per module. The overview shows it; a module that isn't `ok` explains
//! why instead of showing empty pages. Only what the APIs report is used.

use axum::{Json, extract::State as AxState, http::StatusCode};
use rassvet_ext_api::ApiError;
use rassvet_vsphere_client::{Product, Session, Vsphere};
use serde::{Deserialize, Serialize};

use super::{resolve, signed_out_on_401};
use crate::{
    api::{SelectedCloud, SessionId},
    session::{CloudLogin, VcfLogin},
    state::{AppState, Client},
};

/// What Rassvet knows about a module.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum State {
    /// Present and usable with this account.
    Ok,
    /// Rassvet has no connection for it (nothing in rassvet.toml, or not built yet).
    NotConfigured,
    /// The platform reports it isn't deployed.
    NotInstalled,
    /// This kind of cloud (or this API version) doesn't have it.
    Unsupported,
    /// The account may not read it.
    Unauthorized,
    /// It couldn't be reached or answered with an error.
    ConnectionFailed,
}

impl State {
    /// The state of a refused or failed call, from its HTTP status (`None`: no answer).
    pub fn from_status(status: Option<reqwest::StatusCode>) -> State {
        match status.map(|s| s.as_u16()) {
            Some(401 | 403) => State::Unauthorized,
            Some(404 | 501) => State::Unsupported,
            _ => State::ConnectionFailed,
        }
    }
}

/// One part of a module (e.g. each workload domain's vCenter).
#[derive(Debug, Serialize)]
pub struct Instance {
    pub name: String,
    pub state: State,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct Module {
    pub id: &'static str,
    pub label: &'static str,
    pub state: State,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub instances: Vec<Instance>,
}

impl Module {
    fn new(id: &'static str, label: &'static str, state: State, detail: impl Into<String>) -> Self {
        let detail: String = detail.into();
        Self {
            id,
            label,
            state,
            version: None,
            detail: (!detail.is_empty()).then_some(detail),
            instances: vec![],
        }
    }
}

#[derive(Debug, Serialize)]
pub struct Capabilities {
    pub modules: Vec<Module>,
}

/// SDDC Manager releases Rassvet supports: VCF 5.2 (the 5.2 API) and 9.x (the SDDC Manager API
/// 9.0 – 9.1); the APIs Rassvet calls exist in both (`/v1/system/check-sets` for prechecks).
pub(crate) fn supported_release(version: &str) -> bool {
    let mut p = version.split(['.', '-']);
    matches!(
        (p.next(), p.next()),
        (Some("5"), Some("2")) | (Some("9"), Some(_))
    )
}

fn version_of(s: &Session) -> Option<String> {
    (!s.about.version.is_empty()).then(|| s.about.version.clone())
}

/// Modules Rassvet has no connection for: VCF Automation, and VCF Operations unless the
/// `vcf-operations` extension serves this cloud (it then reports its own state).
fn not_connected(extensions: &[Module]) -> Vec<Module> {
    let ops_extension = extensions.iter().any(|m| m.id == "vcf-operations");
    [
        Module::new(
            "operations",
            "VCF Operations",
            State::NotConfigured,
            "Rassvet has no VCF Operations connection for this cloud.",
        ),
        Module::new(
            "automation",
            "VCF Automation",
            State::NotConfigured,
            "Rassvet has no VCF Automation connection for this cloud.",
        ),
    ]
    .into_iter()
    .filter(|m| !(ops_extension && m.id == "operations"))
    .collect()
}

/// State of an extension that has no vCenter probe, from what its sign-in kept in the
/// session: `{"session": …, "error": "…", "fqdn": "…"}` (`None`: it kept nothing).
fn signed_in_state(state: Option<&serde_json::Value>) -> (State, String) {
    let Some(v) = state else {
        return (State::Ok, String::new());
    };
    let fqdn = v
        .get("fqdn")
        .and_then(|f| f.as_str())
        .unwrap_or_default()
        .to_owned();
    let signed_in = v.get("session").is_some_and(|s| !s.is_null());
    match v.get("error").and_then(|e| e.as_str()) {
        Some(e) if !signed_in => (
            State::ConnectionFailed,
            if fqdn.is_empty() {
                e.to_owned()
            } else {
                format!("{fqdn}: {e}")
            },
        ),
        _ => (State::Ok, fqdn),
    }
}

/// vSAN from the datastores of the reachable vCenters: deployed when one is of type VSAN.
async fn vsan(targets: &[(String, Vsphere, Session)]) -> Module {
    let mut set = tokio::task::JoinSet::new();
    for (name, c, s) in targets {
        let (name, c, s) = (name.clone(), c.clone(), s.clone());
        set.spawn(async move { (name, c.datastores(&s).await) });
    }
    let results = set.join_all().await;
    if results.is_empty() {
        return Module::new(
            "vsan",
            "vSAN",
            State::ConnectionFailed,
            "No vCenter Server is signed in to.",
        );
    }
    let mut count = 0;
    let mut failed = None;
    let mut read = 0;
    for (name, r) in results {
        match r {
            Ok(list) => {
                read += 1;
                count += list
                    .iter()
                    .filter(|d| d.kind.as_deref() == Some("VSAN"))
                    .count();
            }
            Err(e) => failed = Some((name, State::from_status(e.status()), e.to_string())),
        }
    }
    match (count, read, failed) {
        (n, _, _) if n > 0 => {
            Module::new("vsan", "vSAN", State::Ok, format!("{n} vSAN datastores"))
        }
        (_, 0, Some((name, state, e))) => {
            Module::new("vsan", "vSAN", state, format!("{name}: {e}"))
        }
        _ => Module::new(
            "vsan",
            "vSAN",
            State::NotInstalled,
            "No vSAN datastore on the vCenter Servers.",
        ),
    }
}

/// Compiled-in VMware extensions available in this cloud, with their probe's answer: a
/// non-empty list on any vCenter means deployed.
async fn extension_modules(
    st: &AppState,
    cloud_id: &str,
    kind: &str,
    targets: &[(String, Vsphere, Session)],
    ext_state: &std::collections::BTreeMap<String, serde_json::Value>,
) -> Vec<Module> {
    use rassvet_ext_api::vmware::Target;
    let mut out = Vec::new();
    for e in st
        .extensions
        .iter()
        .filter(|e| e.target() == Target::Vmware && e.is_available_on_vmware(cloud_id, kind))
    {
        let m = e.manifest();
        let Some(probe) = e.vcenter_probe() else {
            let (state, detail) = signed_in_state(ext_state.get(m.id));
            out.push(Module::new(m.id, m.name, state, detail));
            continue;
        };
        let (mut found, mut empty, mut failed) = (0, 0, None);
        for (name, c, s) in targets {
            match c
                .get::<serde_json::Value>(s, &format!("/api/{probe}"))
                .await
            {
                Ok(v) if v.as_array().is_some_and(|a| !a.is_empty()) => found += 1,
                Ok(_) => empty += 1,
                Err(e) => failed = Some((State::from_status(e.status()), format!("{name}: {e}"))),
            }
        }
        out.push(match (found, empty, failed) {
            (n, _, _) if n > 0 => Module::new(
                m.id,
                m.name,
                State::Ok,
                format!("Enabled on {n} of {} vCenter Servers", targets.len()),
            ),
            (_, 0, Some((state, e))) => Module::new(m.id, m.name, state, e),
            (_, 0, None) => Module::new(
                m.id,
                m.name,
                State::ConnectionFailed,
                "No vCenter Server is signed in to.",
            ),
            _ => Module::new(
                m.id,
                m.name,
                State::NotInstalled,
                "Not enabled on the vCenter Servers.",
            ),
        });
    }
    out
}

async fn vcenter_cloud(
    st: &AppState,
    cloud_id: &str,
    c: &Vsphere,
    s: &Session,
    ext_state: &std::collections::BTreeMap<String, serde_json::Value>,
) -> Vec<Module> {
    if s.product == Product::Esxi {
        let mut esxi = Module::new("esxi", "ESXi host", State::Ok, "");
        esxi.version = version_of(s);
        let mut out = vec![esxi];
        for (id, label) in [
            ("vcenter", "vCenter Server"),
            ("vsan", "vSAN"),
            ("nsx", "NSX"),
            ("sddc_manager", "SDDC Manager"),
        ] {
            out.push(Module::new(
                id,
                label,
                State::Unsupported,
                "A standalone ESXi host: manage it through its vCenter Server.",
            ));
        }
        return out;
    }
    let mut vc = Module::new("vcenter", "vCenter Server", State::Ok, "");
    vc.version = version_of(s);
    let targets = [("vCenter".to_owned(), c.clone(), s.clone())];
    let vsan = vsan(&targets).await;
    let mut out = vec![
        vc,
        vsan,
        Module::new(
            "nsx",
            "NSX",
            State::Unsupported,
            "Rassvet reaches NSX through the SDDC Manager: only VCF clouds have the NSX pages.",
        ),
        Module::new(
            "sddc_manager",
            "SDDC Manager",
            State::Unsupported,
            "Only VMware Cloud Foundation clouds have an SDDC Manager.",
        ),
    ];
    let ext = extension_modules(st, cloud_id, "vcenter", &targets, ext_state).await;
    out.extend(not_connected(&ext));
    out.extend(ext);
    out
}

async fn vcf_cloud(
    http: &reqwest::Client,
    st: &AppState,
    sid: &str,
    cloud_id: &str,
    c: &rassvet_vcf_client::Vcf,
    l: &VcfLogin,
) -> Result<Vec<Module>, ApiError> {
    let t = super::vcf::access(st, sid, cloud_id, c, l).await?;
    let targets: Vec<(String, Vsphere, Session)> = l
        .vcenters
        .iter()
        .filter_map(|v| {
            let s = v.session.clone()?;
            Some((v.fqdn.clone(), Vsphere::new(http.clone(), &v.url), s))
        })
        .collect();
    let (managers, nsx, vsan) =
        tokio::join!(c.sddc_managers(&t), c.nsxt_clusters(&t), vsan(&targets));

    let sddc = match managers {
        Ok(m) => {
            let mut x = Module::new("sddc_manager", "SDDC Manager", State::Ok, "");
            x.version = m.first().and_then(|m| m.version.clone());
            x.detail = m.first().and_then(|m| m.fqdn.clone());
            if let Some(v) = x.version.as_deref().filter(|v| !supported_release(v)) {
                let note = format!(
                    "SDDC Manager {v} is not a supported release: Rassvet supports VCF 5.2 and 9.x"
                );
                x.detail = Some(match x.detail.take() {
                    Some(f) => format!("{f} · {note}"),
                    None => note,
                });
            }
            x
        }
        Err(rassvet_vcf_client::Error::Unauthorized(m)) => {
            return Err(ApiError::new(StatusCode::UNAUTHORIZED, m));
        }
        Err(e) => Module::new(
            "sddc_manager",
            "SDDC Manager",
            State::from_status(e.status()),
            e.to_string(),
        ),
    };

    let instances: Vec<Instance> = l
        .vcenters
        .iter()
        .map(|v| Instance {
            name: v.fqdn.clone(),
            state: match &v.session {
                Some(_) => State::Ok,
                None => v.error_kind.unwrap_or(State::ConnectionFailed),
            },
            version: v.session.as_ref().and_then(version_of),
            detail: v.error.clone(),
        })
        .collect();
    let ok = instances.iter().filter(|i| i.state == State::Ok).count();
    let mut vc = Module::new(
        "vcenter",
        "vCenter Server",
        match (ok, instances.first()) {
            (0, Some(first)) => first.state,
            (0, None) => State::NotInstalled,
            _ => State::Ok,
        },
        format!("{ok} of {} signed in", instances.len()),
    );
    vc.version = instances.iter().find_map(|i| i.version.clone());
    vc.instances = instances;

    let nsx = match nsx {
        Ok(list) if list.is_empty() => Module::new(
            "nsx",
            "NSX",
            State::NotInstalled,
            "The SDDC Manager lists no NSX Manager cluster.",
        ),
        Ok(list) => {
            // The NSX Managers signed in to at login (`nsx_auth`), by SDDC Manager id.
            let instances: Vec<Instance> = list
                .into_iter()
                .map(|n| {
                    let linked = l.nsx.iter().find(|x| x.id == n.id);
                    Instance {
                        name: n.vip_fqdn.unwrap_or(n.id),
                        state: match linked {
                            Some(x) if x.session.is_some() => State::Ok,
                            Some(x) => x.error_kind.unwrap_or(State::ConnectionFailed),
                            None => State::NotConfigured,
                        },
                        version: linked.and_then(|x| x.version.clone()).or(n.version),
                        detail: linked.and_then(|x| x.error.clone()),
                    }
                })
                .collect();
            let ok = instances.iter().filter(|i| i.state == State::Ok).count();
            let mut m = Module::new(
                "nsx",
                "NSX",
                match (ok, instances.iter().find(|i| i.state != State::Ok)) {
                    (0, Some(first)) => first.state,
                    _ => State::Ok,
                },
                format!("{ok} of {} signed in", instances.len()),
            );
            m.version = instances.iter().find_map(|i| i.version.clone());
            m.instances = instances;
            m
        }
        Err(e) => Module::new("nsx", "NSX", State::from_status(e.status()), e.to_string()),
    };
    let mut out = vec![sddc, vc, vsan, nsx];
    let ext = extension_modules(st, cloud_id, "vcf", &targets, &l.ext).await;
    out.extend(not_connected(&ext));
    out.extend(ext);
    Ok(out)
}

/// `GET /api/platform/capabilities`: the state of each VMware module of the request's cloud.
pub async fn capabilities(
    AxState(st): AxState<AppState>,
    sid_ext: Option<axum::Extension<SessionId>>,
    selected: Option<axum::Extension<SelectedCloud>>,
) -> Result<Json<Capabilities>, ApiError> {
    let (sid, cloud_id, cloud, login) = resolve(&st, sid_ext, selected).await?;
    let result = match (&cloud.client, &login) {
        (Client::Vsphere(c), CloudLogin::Vsphere(l)) => {
            Ok(vcenter_cloud(&st, &cloud_id, c, &l.session, &l.ext).await)
        }
        (Client::Vcf(c), CloudLogin::Vcf(l)) => {
            vcf_cloud(&cloud.http, &st, &sid, &cloud_id, c, l).await
        }
        _ => {
            return Err(ApiError::new(
                StatusCode::CONFLICT,
                "this is an OpenStack cloud: use its own pages",
            ));
        }
    };
    signed_out_on_401(&st, &sid, &cloud_id, &cloud, result)
        .await
        .map(|modules| Json(Capabilities { modules }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn supported_releases() {
        assert!(supported_release("5.2.1.0-24307856"));
        assert!(supported_release("9.0.0.0-24703748"));
        assert!(supported_release("9.1.2.0"));
        assert!(!supported_release("5.1.1.0-23480823"));
        assert!(!supported_release("4.5.2.0"));
        assert!(!supported_release(""));
    }

    #[test]
    fn extension_state_from_sign_in() {
        use serde_json::json;
        assert_eq!(signed_in_state(None), (State::Ok, String::new()));
        assert_eq!(
            signed_in_state(Some(
                &json!({"fqdn": "ops.vcf.lab", "session": {"token": "t"}, "error": null})
            )),
            (State::Ok, "ops.vcf.lab".into())
        );
        assert_eq!(
            signed_in_state(Some(
                &json!({"fqdn": "ops.vcf.lab", "session": null, "error": "401 Unauthorized"})
            )),
            (
                State::ConnectionFailed,
                "ops.vcf.lab: 401 Unauthorized".into()
            )
        );
    }

    #[test]
    fn operations_extension_replaces_placeholder() {
        let ids = |v: Vec<Module>| v.into_iter().map(|m| m.id).collect::<Vec<_>>();
        assert_eq!(ids(not_connected(&[])), ["operations", "automation"]);
        let ext = [Module::new(
            "vcf-operations",
            "VCF Operations",
            State::Ok,
            "",
        )];
        assert_eq!(ids(not_connected(&ext)), ["automation"]);
    }

    #[test]
    fn states_from_status() {
        use reqwest::StatusCode as S;
        assert_eq!(State::from_status(Some(S::FORBIDDEN)), State::Unauthorized);
        assert_eq!(State::from_status(Some(S::NOT_FOUND)), State::Unsupported);
        assert_eq!(
            State::from_status(Some(S::BAD_GATEWAY)),
            State::ConnectionFailed
        );
        assert_eq!(State::from_status(None), State::ConnectionFailed);
        assert_eq!(
            serde_json::to_value(State::NotConfigured).unwrap(),
            "not_configured"
        );
    }
}
