//! An ESXi host's details through vCenter (vim25): hardware, ESXi version, uptime and usage,
//! physical NICs, and its services (SSH, NTP, …) with start / stop / restart and startup
//! policy (`HostServiceSystem`).

use reqwest::StatusCode;
use serde::Serialize;

use crate::{
    Error, Result, Session, Vsphere,
    soap::escape,
    vim::{bad, check},
    xml::Element,
};

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct HostDetails {
    pub name: String,
    pub vendor: String,
    pub model: String,
    pub cpu_model: String,
    pub cpu_mhz: u64,
    pub cpu_packages: u64,
    pub cpu_cores: u64,
    pub cpu_threads: u64,
    pub memory_bytes: u64,
    /// `VMware ESXi 8.0.2 build-22380479`.
    pub product: String,
    pub version: String,
    pub build: String,
    pub connection_state: String,
    pub power_state: String,
    pub maintenance: bool,
    pub boot_time: Option<String>,
    pub uptime_seconds: Option<u64>,
    pub cpu_usage_mhz: Option<u64>,
    pub memory_usage_mb: Option<u64>,
    pub nics: Vec<PhysicalNic>,
    pub services: Vec<HostService>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct PhysicalNic {
    pub device: String,
    pub mac: String,
    pub driver: String,
    /// Link speed in Mb/s; none when the link is down.
    pub speed_mb: Option<u64>,
    pub full_duplex: Option<bool>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct HostService {
    pub key: String,
    pub label: String,
    pub running: bool,
    /// `on` (start and stop with the host), `off` (manual) or `automatic` (with its ports).
    pub policy: String,
    pub required: bool,
}

pub const SERVICE_POLICIES: &[&str] = &["on", "off", "automatic"];
pub const SERVICE_ACTIONS: &[&str] = &["start", "stop", "restart"];

/// A service key as ESXi names them (`TSM-SSH`, `ntpd`, `vpxa`).
pub fn service_key_ok(k: &str) -> bool {
    (1..=64).contains(&k.len())
        && k.chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
}

const PATHS: &[&str] = &[
    "name",
    "summary.hardware",
    "summary.config.product",
    "summary.quickStats",
    "runtime.connectionState",
    "runtime.powerState",
    "runtime.inMaintenanceMode",
    "runtime.bootTime",
    "config.network.pnic",
    "config.service",
];

fn num(e: Option<&Element>, k: &str) -> Option<u64> {
    e?.child_text(k)?.trim().parse().ok()
}

fn details(props: &[(String, Element)]) -> HostDetails {
    let get = |k: &str| props.iter().find(|(n, _)| n == k).map(|(_, v)| v);
    let text = |k: &str| get(k).map(Element::text).unwrap_or_default();
    let hw = get("summary.hardware");
    let product = get("summary.config.product");
    let stats = get("summary.quickStats");
    let s = |e: Option<&Element>, k: &str| e.and_then(|e| e.child_text(k)).unwrap_or_default();
    HostDetails {
        name: text("name"),
        vendor: s(hw, "vendor"),
        model: s(hw, "model"),
        cpu_model: s(hw, "cpuModel"),
        cpu_mhz: num(hw, "cpuMhz").unwrap_or(0),
        cpu_packages: num(hw, "numCpuPkgs").unwrap_or(0),
        cpu_cores: num(hw, "numCpuCores").unwrap_or(0),
        cpu_threads: num(hw, "numCpuThreads").unwrap_or(0),
        memory_bytes: num(hw, "memorySize").unwrap_or(0),
        product: s(product, "fullName"),
        version: s(product, "version"),
        build: s(product, "build"),
        connection_state: text("runtime.connectionState"),
        power_state: text("runtime.powerState"),
        maintenance: text("runtime.inMaintenanceMode").trim() == "true",
        boot_time: get("runtime.bootTime").map(Element::text),
        uptime_seconds: num(stats, "uptime"),
        cpu_usage_mhz: num(stats, "overallCpuUsage"),
        memory_usage_mb: num(stats, "overallMemoryUsage"),
        nics: get("config.network.pnic")
            .map(|v| {
                v.elements()
                    .map(|n| PhysicalNic {
                        device: n.child_text("device").unwrap_or_default(),
                        mac: n.child_text("mac").unwrap_or_default(),
                        driver: n.child_text("driver").unwrap_or_default(),
                        speed_mb: num(n.child("linkSpeed"), "speedMb"),
                        full_duplex: n
                            .child("linkSpeed")
                            .and_then(|l| l.child_text("duplex"))
                            .map(|d| d.trim() == "true"),
                    })
                    .collect()
            })
            .unwrap_or_default(),
        services: get("config.service")
            .map(|v| {
                let mut list: Vec<HostService> = v
                    .all("service")
                    .map(|x| HostService {
                        key: x.child_text("key").unwrap_or_default(),
                        label: x.child_text("label").unwrap_or_default(),
                        running: x.child_text("running").as_deref() == Some("true"),
                        policy: x.child_text("policy").unwrap_or_default(),
                        required: x.child_text("required").as_deref() == Some("true"),
                    })
                    .collect();
                list.sort_by_key(|x| x.label.to_lowercase());
                list
            })
            .unwrap_or_default(),
    }
}

impl Vsphere {
    pub async fn host_details(&self, s: &Session, host: &str) -> Result<HostDetails> {
        check("host", host)?;
        let objs = [("HostSystem".to_owned(), host.to_owned())];
        let o = self
            .properties_many(s, &objs, &[("HostSystem", PATHS)])
            .await?
            .into_iter()
            .next()
            .filter(|o| !o.props.is_empty())
            .ok_or_else(|| Error::Api {
                status: StatusCode::NOT_FOUND,
                message: format!("host {host} not found"),
            })?;
        Ok(details(&o.props))
    }

    async fn service_system(&self, s: &Session, host: &str) -> Result<String> {
        self.property(s, "HostSystem", host, "configManager.serviceSystem")
            .await?
            .map(|e| e.text())
            .filter(|t| crate::vim::moref_ok(t))
            .ok_or_else(|| Error::Api {
                status: StatusCode::NOT_FOUND,
                message: "the host has no service system (disconnected?)".into(),
            })
    }

    /// Starts, stops or restarts service `key` of a host.
    pub async fn host_service_action(
        &self,
        s: &Session,
        host: &str,
        key: &str,
        action: &str,
    ) -> Result<()> {
        check("host", host)?;
        if !service_key_ok(key) {
            return Err(bad("invalid service"));
        }
        let method = match action {
            "start" => "StartService",
            "stop" => "StopService",
            "restart" => "RestartService",
            _ => return Err(bad("the action must be start, stop or restart")),
        };
        let sys = self.service_system(s, host).await?;
        let body = format!(
            r#"<urn:{method}><urn:_this type="HostServiceSystem">{}</urn:_this><urn:id>{}</urn:id></urn:{method}>"#,
            escape(&sys),
            escape(key)
        );
        self.vim_call(s, &body).await.map(|_| ())
    }

    /// Sets when service `key` starts: `on`, `off` or `automatic`.
    pub async fn host_service_policy(
        &self,
        s: &Session,
        host: &str,
        key: &str,
        policy: &str,
    ) -> Result<()> {
        check("host", host)?;
        if !service_key_ok(key) {
            return Err(bad("invalid service"));
        }
        if !SERVICE_POLICIES.contains(&policy) {
            return Err(bad("the policy must be on, off or automatic"));
        }
        let sys = self.service_system(s, host).await?;
        let body = format!(
            r#"<urn:UpdateServicePolicy><urn:_this type="HostServiceSystem">{}</urn:_this><urn:id>{}</urn:id><urn:policy>{policy}</urn:policy></urn:UpdateServicePolicy>"#,
            escape(&sys),
            escape(key)
        );
        self.vim_call(s, &body).await.map(|_| ())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::xml;

    #[test]
    fn reads_details() {
        let x = xml::parse(r#"<Envelope><hw><vendor>Dell Inc.</vendor><model>PowerEdge R650</model><cpuModel>Xeon Gold 6338</cpuModel><cpuMhz>2000</cpuMhz><numCpuPkgs>2</numCpuPkgs><numCpuCores>64</numCpuCores><numCpuThreads>128</numCpuThreads><memorySize>549755813888</memorySize></hw><pnic><PhysicalNic><device>vmnic0</device><mac>00:1b:21:aa:bb:01</mac><driver>ixgben</driver><linkSpeed><speedMb>25000</speedMb><duplex>true</duplex></linkSpeed></PhysicalNic><PhysicalNic><device>vmnic1</device><mac>00:1b:21:aa:bb:02</mac><driver>ixgben</driver></PhysicalNic></pnic><svc><service><key>TSM-SSH</key><label>SSH</label><required>false</required><uninstallable>false</uninstallable><running>true</running><policy>off</policy></service></svc></Envelope>"#).unwrap();
        let props = vec![
            ("summary.hardware".to_owned(), x.find("hw").unwrap().clone()),
            (
                "config.network.pnic".to_owned(),
                x.find("pnic").unwrap().clone(),
            ),
            ("config.service".to_owned(), x.find("svc").unwrap().clone()),
        ];
        let d = details(&props);
        assert_eq!(d.cpu_cores, 64);
        assert_eq!(d.memory_bytes, 512 * 1024 * 1024 * 1024);
        assert_eq!(d.nics[0].speed_mb, Some(25000));
        assert_eq!(d.nics[1].speed_mb, None);
        assert_eq!(d.services[0].key, "TSM-SSH");
        assert!(d.services[0].running);
        assert!(service_key_ok("TSM-SSH"));
        assert!(!service_key_ok("a b"));
        assert!(!service_key_ok(""));
    }
}
