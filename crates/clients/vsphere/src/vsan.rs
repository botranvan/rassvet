//! vSAN cluster health, capacity and settings through the vSAN Management API at
//! `/vsanHealth` (namespace `urn:vsan`): `VsanQueryVcClusterHealthSummary` on
//! `vsan-cluster-health-system`, `VsanQuerySpaceUsage` on `vsan-cluster-space-report-system`,
//! `VsanClusterGetConfig` and `VsanClusterReconfig` on `vsan-cluster-config-system`. The
//! vim25 session cookie is the only credential sent. The SOAPAction version is the one
//! vCenter publishes in `/sdk/vsanServiceVersions.xml`.

use serde::{Deserialize, Serialize};

use crate::{
    Error, Result, Session, Vsphere,
    soap::{self, escape},
    vim::{bad, check, moref_ok},
    xml::{self, Element},
};

const HEALTH: (&str, &str) = ("VsanVcClusterHealthSystem", "vsan-cluster-health-system");
const SPACE: (&str, &str) = ("VsanSpaceReportSystem", "vsan-cluster-space-report-system");
const CONFIG: (&str, &str) = ("VsanVcClusterConfigSystem", "vsan-cluster-config-system");

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct VsanHealth {
    /// `green`, `yellow`, `red` or what vCenter reports.
    pub overall: String,
    pub description: String,
    pub groups: Vec<HealthGroup>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct HealthGroup {
    pub id: String,
    pub name: String,
    pub health: String,
    pub tests: Vec<HealthTest>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct HealthTest {
    pub id: String,
    pub name: String,
    pub health: String,
    pub description: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct VsanSpace {
    pub total: i64,
    pub free: i64,
    /// Space promised to thin objects but not written yet.
    pub uncommitted: i64,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct VsanSettings {
    pub enabled: bool,
    pub dedup: bool,
    pub compression: bool,
    pub encryption: bool,
    pub performance_service: bool,
    pub unmap: bool,
}

/// What Rassvet changes; fields left out stay as they are.
#[derive(Debug, Clone, Deserialize, PartialEq, Default)]
pub struct VsanChange {
    /// Deduplication and compression (all-flash clusters). Dedup needs compression.
    pub dedup: Option<bool>,
    pub compression: Option<bool>,
    pub performance_service: Option<bool>,
    /// Guest TRIM/UNMAP.
    pub unmap: Option<bool>,
}

impl VsanChange {
    pub fn check(&self) -> Result<()> {
        if self.dedup == Some(true) && self.compression == Some(false) {
            return Err(bad("deduplication needs compression"));
        }
        if self.dedup.is_some() != self.compression.is_some() {
            return Err(bad("give deduplication and compression together"));
        }
        if self.dedup.is_none() && self.performance_service.is_none() && self.unmap.is_none() {
            return Err(bad("nothing to change"));
        }
        Ok(())
    }

    fn spec(&self) -> String {
        let mut s = String::new();
        if let (Some(d), Some(c)) = (self.dedup, self.compression) {
            s += &format!(
                "<dataEfficiencyConfig><dedupEnabled>{d}</dedupEnabled><compressionEnabled>{c}</compressionEnabled></dataEfficiencyConfig>"
            );
        }
        s += "<modify>true</modify>";
        if let Some(p) = self.performance_service {
            s += &format!("<perfsvcConfig><enabled>{p}</enabled></perfsvcConfig>");
        }
        if let Some(u) = self.unmap {
            s += &format!("<unmapConfig><enable>{u}</enable></unmapConfig>");
        }
        format!("<vsanReconfigSpec>{s}</vsanReconfigSpec>")
    }
}

fn envelope(body: &str) -> String {
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?><soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema"><soapenv:Body>{body}</soapenv:Body></soapenv:Envelope>"#
    )
}

/// `<method xmlns="urn:vsan"><_this type=..>..</_this><cluster type="ClusterComputeResource">..`
fn request(method: &str, this: (&str, &str), cluster: &str, rest: &str) -> String {
    format!(
        r#"<{method} xmlns="urn:vsan"><_this type="{}">{}</_this><cluster type="ClusterComputeResource">{}</cluster>{rest}</{method}>"#,
        this.0,
        this.1,
        escape(cluster)
    )
}

/// The `urn:vsan` version in `vsanServiceVersions.xml`.
fn published_version(xml_text: &str) -> Option<String> {
    let root = xml::parse(xml_text)?;
    root.all("namespace")
        .chain(root.find("namespace"))
        .find(|n| n.child_text("name").as_deref() == Some("urn:vsan"))
        .and_then(|n| n.child_text("version"))
        .filter(|v| {
            !v.is_empty()
                && v.len() <= 32
                && v.chars().all(|c| c.is_ascii_alphanumeric() || c == '.')
        })
}

fn returnval<'a>(root: &'a Element, method: &str) -> Result<&'a Element> {
    root.find(&format!("{method}Response"))
        .and_then(|r| r.child("returnval"))
        .ok_or_else(|| Error::InvalidResponse(format!("{method} answered nothing")))
}

fn flag(e: Option<&Element>, name: &str) -> bool {
    e.and_then(|e| e.child_text(name)).as_deref() == Some("true")
}

fn int(e: &Element, name: &str) -> i64 {
    e.child_text(name).and_then(|t| t.parse().ok()).unwrap_or(0)
}

fn text(e: &Element, name: &str) -> String {
    e.child_text(name).unwrap_or_default()
}

pub(crate) fn health_of(r: &Element) -> VsanHealth {
    VsanHealth {
        overall: text(r, "overallHealth"),
        description: text(r, "overallHealthDescription"),
        groups: r
            .all("groups")
            .map(|g| HealthGroup {
                id: text(g, "groupId"),
                name: text(g, "groupName"),
                health: text(g, "groupHealth"),
                tests: g
                    .all("groupTests")
                    .map(|t| HealthTest {
                        id: text(t, "testId"),
                        name: text(t, "testName"),
                        health: text(t, "testHealth"),
                        description: text(t, "testShortDescription"),
                    })
                    .collect(),
            })
            .collect(),
    }
}

pub(crate) fn settings_of(r: &Element) -> VsanSettings {
    VsanSettings {
        enabled: flag(Some(r), "enabled"),
        dedup: flag(r.child("dataEfficiencyConfig"), "dedupEnabled"),
        compression: flag(r.child("dataEfficiencyConfig"), "compressionEnabled"),
        encryption: flag(r.child("dataEncryptionConfig"), "encryptionEnabled"),
        performance_service: flag(r.child("perfsvcConfig"), "enabled"),
        unmap: flag(r.child("unmapConfig"), "enable"),
    }
}

impl Vsphere {
    async fn vsan_version(&self, fallback: &str) -> String {
        let url = format!("{}/sdk/vsanServiceVersions.xml", self.base);
        let text = match self.http.get(&url).send().await {
            Ok(r) if r.status().is_success() => crate::error::read_text(r, 64 * 1024).await.ok(),
            _ => None,
        };
        text.as_deref()
            .and_then(published_version)
            .unwrap_or_else(|| fallback.to_owned())
    }

    async fn vsan_call(&self, s: &Session, body: &str) -> Result<Element> {
        let v = self.vim(s)?;
        let version = self.vsan_version(&v.version).await;
        let (_, text) = soap::post(
            &self.http,
            &format!("{}/vsanHealth", self.base),
            &format!("urn:vsan/{version}"),
            Some(&v.cookie),
            envelope(body),
        )
        .await?;
        xml::parse(&text).ok_or_else(|| Error::InvalidResponse("unreadable vSAN answer".into()))
    }

    /// The cluster's vSAN health; `fresh` runs the tests again instead of the cached result.
    pub async fn vsan_health(&self, s: &Session, cluster: &str, fresh: bool) -> Result<VsanHealth> {
        check("cluster", cluster)?;
        let body = request(
            "VsanQueryVcClusterHealthSummary",
            HEALTH,
            cluster,
            &format!(
                "<includeObjUuids>false</includeObjUuids><fetchFromCache>{}</fetchFromCache>",
                !fresh
            ),
        );
        let root = self.vsan_call(s, &body).await?;
        Ok(health_of(returnval(
            &root,
            "VsanQueryVcClusterHealthSummary",
        )?))
    }

    pub async fn vsan_space(&self, s: &Session, cluster: &str) -> Result<VsanSpace> {
        check("cluster", cluster)?;
        let root = self
            .vsan_call(s, &request("VsanQuerySpaceUsage", SPACE, cluster, ""))
            .await?;
        let r = returnval(&root, "VsanQuerySpaceUsage")?;
        Ok(VsanSpace {
            total: int(r, "totalCapacityB"),
            free: int(r, "freeCapacityB"),
            uncommitted: int(r, "uncommittedB"),
        })
    }

    pub async fn vsan_settings(&self, s: &Session, cluster: &str) -> Result<VsanSettings> {
        check("cluster", cluster)?;
        let root = self
            .vsan_call(s, &request("VsanClusterGetConfig", CONFIG, cluster, ""))
            .await?;
        Ok(settings_of(returnval(&root, "VsanClusterGetConfig")?))
    }

    /// `VsanClusterReconfig`; the vCenter task id.
    pub async fn change_vsan(&self, s: &Session, cluster: &str, c: &VsanChange) -> Result<String> {
        check("cluster", cluster)?;
        c.check()?;
        let root = self
            .vsan_call(
                s,
                &request("VsanClusterReconfig", CONFIG, cluster, &c.spec()),
            )
            .await?;
        returnval(&root, "VsanClusterReconfig")
            .map(Element::text)
            .ok()
            .filter(|t| moref_ok(t))
            .ok_or_else(|| Error::InvalidResponse("VsanClusterReconfig answered no task".into()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_health_settings_and_version() {
        let root = xml::parse(r#"<Envelope><Body><VsanQueryVcClusterHealthSummaryResponse xmlns="urn:vsan"><returnval><groups><groupId>com.vmware.vsan.health.test.network</groupId><groupName>Network</groupName><groupHealth>green</groupHealth><groupTests><testId>hostdisconnected</testId><testName>Host disconnected</testName><testShortDescription>Is the host connected?</testShortDescription><testHealth>green</testHealth></groupTests></groups><overallHealth>yellow</overallHealth><overallHealthDescription>Warnings</overallHealthDescription></returnval></VsanQueryVcClusterHealthSummaryResponse></Body></Envelope>"#).unwrap();
        let h = health_of(returnval(&root, "VsanQueryVcClusterHealthSummary").unwrap());
        assert_eq!(h.overall, "yellow");
        assert_eq!(h.groups[0].name, "Network");
        assert_eq!(h.groups[0].tests[0].description, "Is the host connected?");

        let cfg = xml::parse(r#"<Envelope><Body><VsanClusterGetConfigResponse><returnval><enabled>true</enabled><dataEfficiencyConfig><dedupEnabled>false</dedupEnabled><compressionEnabled>true</compressionEnabled></dataEfficiencyConfig><perfsvcConfig><enabled>true</enabled></perfsvcConfig></returnval></VsanClusterGetConfigResponse></Body></Envelope>"#).unwrap();
        let st = settings_of(returnval(&cfg, "VsanClusterGetConfig").unwrap());
        assert!(st.enabled && st.compression && st.performance_service);
        assert!(!st.dedup && !st.unmap && !st.encryption);

        let v = r#"<namespaces version="1.0"><namespace><name>urn:vsan</name><version>8.0.3.0</version></namespace></namespaces>"#;
        assert_eq!(published_version(v).as_deref(), Some("8.0.3.0"));
        assert_eq!(
            published_version(
                "<namespaces><namespace><name>urn:vsan</name><version>a\"b</version></namespace></namespaces>"
            ),
            None
        );
    }

    #[test]
    fn change_spec_and_checks() {
        let c = VsanChange {
            dedup: Some(true),
            compression: Some(true),
            performance_service: None,
            unmap: Some(false),
        };
        c.check().unwrap();
        assert_eq!(
            c.spec(),
            "<vsanReconfigSpec><dataEfficiencyConfig><dedupEnabled>true</dedupEnabled><compressionEnabled>true</compressionEnabled></dataEfficiencyConfig><modify>true</modify><unmapConfig><enable>false</enable></unmapConfig></vsanReconfigSpec>"
        );
        assert!(
            VsanChange {
                dedup: Some(true),
                compression: Some(false),
                ..Default::default()
            }
            .check()
            .is_err()
        );
        assert!(
            VsanChange {
                dedup: Some(false),
                ..Default::default()
            }
            .check()
            .is_err()
        );
        assert!(VsanChange::default().check().is_err());
    }
}
