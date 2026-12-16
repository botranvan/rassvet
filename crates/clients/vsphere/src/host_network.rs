//! An ESXi host's standard networking through vCenter (vim25 `HostNetworkSystem` and
//! `HostVirtualNicManager`): standard switches with their uplinks and MTU, port groups with
//! their VLAN, VMkernel adapters with their IP settings and services (management, vMotion,
//! vSAN, …).

use reqwest::StatusCode;
use serde::{Deserialize, Serialize};

use crate::{
    Error, Result, Session, Vsphere,
    soap::escape,
    vim::{bad, check},
    xml::{Element, Node},
};

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct HostNetworking {
    pub vswitches: Vec<VSwitch>,
    pub portgroups: Vec<PortGroup>,
    pub vmknics: Vec<VmkNic>,
    /// Physical NICs no switch (standard or distributed) uses.
    pub free_nics: Vec<String>,
    /// VMkernel services the host offers (`management`, `vmotion`, `vsan`, …).
    pub services: Vec<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct VSwitch {
    pub name: String,
    pub ports: u64,
    pub mtu: Option<u64>,
    pub nics: Vec<String>,
    pub portgroups: Vec<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct PortGroup {
    pub name: String,
    pub vswitch: String,
    pub vlan: i64,
    /// Ports in use (VMs and VMkernel adapters connected).
    pub used_ports: usize,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct VmkNic {
    pub device: String,
    /// Standard port group, empty when on a distributed switch.
    pub portgroup: String,
    pub distributed: bool,
    pub dhcp: bool,
    pub ip: String,
    pub mask: String,
    pub mac: String,
    pub mtu: Option<u64>,
    pub services: Vec<String>,
}

/// IP settings of a VMkernel adapter: DHCP, or a static IPv4 address and mask.
#[derive(Debug, Clone, Deserialize, PartialEq)]
pub struct IpSettings {
    #[serde(default)]
    pub dhcp: bool,
    #[serde(default)]
    pub ip: String,
    #[serde(default)]
    pub mask: String,
}

/// A standard switch or port group name: ESXi allows most characters; this keeps to the ones
/// that are safe in paths and XML and that people use.
pub fn net_name_ok(n: &str) -> bool {
    (1..=59).contains(&n.chars().count())
        && n.trim() == n
        && n.chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, ' ' | '-' | '_' | '.' | '(' | ')'))
}

fn nic_ok(n: &str) -> bool {
    (1..=32).contains(&n.len()) && n.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
}

pub fn vmk_ok(n: &str) -> bool {
    n.len() <= 8
        && n.strip_prefix("vmk")
            .is_some_and(|d| !d.is_empty() && d.bytes().all(|b| b.is_ascii_digit()))
}

fn ipv4_ok(s: &str) -> bool {
    s.parse::<std::net::Ipv4Addr>().is_ok()
}

fn mask_ok(s: &str) -> bool {
    s.parse::<std::net::Ipv4Addr>().is_ok_and(|m| {
        let b = u32::from(m);
        b != 0 && b.leading_ones() + b.trailing_zeros() == 32
    })
}

fn mtu_ok(m: u64) -> bool {
    (1280..=9000).contains(&m)
}

fn service_ok(s: &str) -> bool {
    (1..=48).contains(&s.len()) && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
}

impl IpSettings {
    pub fn check(&self) -> Result<()> {
        if self.dhcp {
            return Ok(());
        }
        if !ipv4_ok(&self.ip) {
            return Err(bad("give an IPv4 address, or DHCP"));
        }
        if !mask_ok(&self.mask) {
            return Err(bad("invalid subnet mask"));
        }
        Ok(())
    }

    fn xml(&self) -> String {
        if self.dhcp {
            "<urn:ip><urn:dhcp>true</urn:dhcp></urn:ip>".into()
        } else {
            format!(
                "<urn:ip><urn:dhcp>false</urn:dhcp><urn:ipAddress>{}</urn:ipAddress><urn:subnetMask>{}</urn:subnetMask></urn:ip>",
                escape(&self.ip),
                escape(&self.mask)
            )
        }
    }
}

const PATHS: &[&str] = &[
    "config.network.vswitch",
    "config.network.portgroup",
    "config.network.vnic",
    "config.network.pnic",
    "config.network.proxySwitch",
    "config.virtualNicManagerInfo.netConfig",
];

fn num(e: Option<&Element>, k: &str) -> Option<u64> {
    e?.child_text(k)?.trim().parse().ok()
}

fn texts(e: Option<&Element>, k: &str) -> Vec<String> {
    e.map(|e| e.all(k).map(Element::text).collect())
        .unwrap_or_default()
}

/// Texts of every element named `local` under `e`, at any depth.
fn descendants(e: &Element, local: &str, out: &mut Vec<String>) {
    for c in e.elements() {
        if c.local() == local {
            out.push(c.text());
        } else {
            descendants(c, local, out);
        }
    }
}

fn networking(props: &[(String, Element)]) -> HostNetworking {
    let get = |k: &str| props.iter().find(|(n, _)| n == k).map(|(_, v)| v);
    let vswitches: Vec<VSwitch> = get("config.network.vswitch")
        .map(|v| {
            v.elements()
                .map(|s| {
                    let spec = s.child("spec");
                    VSwitch {
                        name: s.child_text("name").unwrap_or_default(),
                        ports: num(Some(s), "numPorts").unwrap_or(0),
                        mtu: num(Some(s), "mtu"),
                        nics: texts(spec.and_then(|x| x.child("bridge")), "nicDevice"),
                        portgroups: s
                            .all("portgroup")
                            .map(|p| {
                                let t = p.text();
                                t.strip_prefix("key-vim.host.PortGroup-")
                                    .unwrap_or(&t)
                                    .to_owned()
                            })
                            .collect(),
                    }
                })
                .collect()
        })
        .unwrap_or_default();
    let portgroups = get("config.network.portgroup")
        .map(|v| {
            v.elements()
                .map(|p| {
                    let spec = p.child("spec");
                    PortGroup {
                        name: spec.and_then(|s| s.child_text("name")).unwrap_or_default(),
                        vswitch: spec
                            .and_then(|s| s.child_text("vswitchName"))
                            .unwrap_or_default(),
                        vlan: spec
                            .and_then(|s| s.child_text("vlanId"))
                            .and_then(|v| v.trim().parse().ok())
                            .unwrap_or(0),
                        used_ports: p.all("port").count(),
                    }
                })
                .collect()
        })
        .unwrap_or_default();
    // Services: `management.key-vim.host.VirtualNic-vmk0` selected for `management`.
    let net_config: Vec<&Element> = get("config.virtualNicManagerInfo.netConfig")
        .map(|v| v.elements().collect())
        .unwrap_or_default();
    let services: Vec<String> = net_config
        .iter()
        .filter_map(|c| c.child_text("nicType"))
        .collect();
    let services_of = |device: &str| -> Vec<String> {
        net_config
            .iter()
            .filter(|c| {
                c.all("selectedVnic")
                    .any(|s| s.text().rsplit('-').next() == Some(device))
            })
            .filter_map(|c| c.child_text("nicType"))
            .collect()
    };
    let vmknics = get("config.network.vnic")
        .map(|v| {
            v.elements()
                .map(|n| {
                    let device = n.child_text("device").unwrap_or_default();
                    let spec = n.child("spec");
                    let ip = spec.and_then(|s| s.child("ip"));
                    VmkNic {
                        services: services_of(&device),
                        portgroup: n.child_text("portgroup").unwrap_or_default(),
                        distributed: spec
                            .and_then(|s| s.child("distributedVirtualPort"))
                            .is_some(),
                        dhcp: ip.and_then(|i| i.child_text("dhcp")).as_deref() == Some("true"),
                        ip: ip
                            .and_then(|i| i.child_text("ipAddress"))
                            .unwrap_or_default(),
                        mask: ip
                            .and_then(|i| i.child_text("subnetMask"))
                            .unwrap_or_default(),
                        mac: spec.and_then(|s| s.child_text("mac")).unwrap_or_default(),
                        mtu: num(spec, "mtu"),
                        device,
                    }
                })
                .collect()
        })
        .unwrap_or_default();
    let mut used: Vec<String> = vswitches.iter().flat_map(|s| s.nics.clone()).collect();
    if let Some(p) = get("config.network.proxySwitch") {
        for ps in p.elements() {
            descendants(ps, "pnicDevice", &mut used);
        }
    }
    let free_nics = get("config.network.pnic")
        .map(|v| {
            v.elements()
                .filter_map(|n| n.child_text("device"))
                .filter(|d| !used.contains(d))
                .collect()
        })
        .unwrap_or_default();
    HostNetworking {
        vswitches,
        portgroups,
        vmknics,
        free_nics,
        services,
    }
}

/// The spec of switch `name` (as read) with its uplinks set to `nics` (all active) and its
/// MTU to `mtu`; the rest (security, shaping, failover) is kept.
fn switch_spec(read: &Element, nics: &[String], mtu: Option<u64>) -> Element {
    let mut spec = read.clone();
    spec.name = "spec".into();
    spec.attrs.clear();
    let el = |name: &str, text: &str| {
        Node::Element(Element {
            name: name.into(),
            attrs: vec![],
            children: vec![Node::Text(text.into())],
        })
    };
    let devices: Vec<Node> = nics.iter().map(|n| el("nicDevice", n)).collect();
    let bridge_at = spec
        .children
        .iter()
        .position(|n| matches!(n, Node::Element(e) if e.local() == "bridge"));
    match (bridge_at, nics.is_empty()) {
        (Some(i), true) => {
            spec.children.remove(i);
        }
        (Some(i), false) => {
            if let Node::Element(b) = &mut spec.children[i] {
                b.children
                    .retain(|n| !matches!(n, Node::Element(e) if e.local() == "nicDevice"));
                b.children.splice(0..0, devices);
            }
        }
        (None, false) => {
            let at = spec
                .children
                .iter()
                .position(|n| matches!(n, Node::Element(e) if e.local() == "numPorts"))
                .map_or(0, |i| i + 1);
            spec.children.insert(
                at,
                Node::Element(Element {
                    name: "bridge".into(),
                    attrs: vec![("xsi:type".into(), "HostVirtualSwitchBondBridge".into())],
                    children: devices,
                }),
            );
        }
        (None, true) => {}
    }
    // Failover order: the new uplinks, all active (an order naming a removed NIC is refused).
    for n in &mut spec.children {
        if let Node::Element(p) = n
            && p.local() == "policy"
        {
            for t in &mut p.children {
                if let Node::Element(team) = t
                    && team.local() == "nicTeaming"
                {
                    team.children
                        .retain(|n| !matches!(n, Node::Element(e) if e.local() == "nicOrder"));
                    if !nics.is_empty() {
                        // nicOrder comes after policy … failureCriteria (schema order).
                        let at = team
                            .children
                            .iter()
                            .position(|n| {
                                matches!(n, Node::Element(e) if !matches!(e.local(), "policy" | "reversePolicy" | "notifySwitches" | "rollingOrder" | "failureCriteria"))
                            })
                            .unwrap_or(team.children.len());
                        team.children.insert(
                            at,
                            Node::Element(Element {
                                name: "nicOrder".into(),
                                attrs: vec![],
                                children: nics.iter().map(|n| el("activeNic", n)).collect(),
                            }),
                        );
                    }
                }
            }
        }
    }
    if let Some(m) = mtu
        && !spec.set_child_text("mtu", &m.to_string())
    {
        spec.children.push(el("mtu", &m.to_string()));
    }
    spec
}

/// An element read from an answer, written as an argument (default namespace urn:vim25).
pub(crate) fn as_arg(e: &Element) -> String {
    let mut out = String::new();
    e.write(&mut out);
    let tag = format!("<{}", e.name);
    format!("{tag} xmlns=\"urn:vim25\"{}", &out[tag.len()..])
}

impl Vsphere {
    pub async fn host_networking(&self, s: &Session, host: &str) -> Result<HostNetworking> {
        check("host", host)?;
        let objs = [("HostSystem".to_owned(), host.to_owned())];
        let o = self
            .properties_many(s, &objs, &[("HostSystem", PATHS)])
            .await?
            .into_iter()
            .next()
            .ok_or_else(|| Error::Api {
                status: StatusCode::NOT_FOUND,
                message: format!("host {host} not found"),
            })?;
        Ok(networking(&o.props))
    }

    async fn host_manager(&self, s: &Session, host: &str, which: &str) -> Result<String> {
        self.property(s, "HostSystem", host, &format!("configManager.{which}"))
            .await?
            .map(|e| e.text())
            .filter(|t| crate::vim::moref_ok(t))
            .ok_or_else(|| Error::Api {
                status: StatusCode::CONFLICT,
                message: "the host can't be configured now (disconnected?)".into(),
            })
    }

    async fn net_call(&self, s: &Session, host: &str, method: &str, args: &str) -> Result<Element> {
        let sys = self.host_manager(s, host, "networkSystem").await?;
        let body = format!(
            r#"<urn:{method}><urn:_this type="HostNetworkSystem">{}</urn:_this>{args}</urn:{method}>"#,
            escape(&sys)
        );
        self.vim_call(s, &body).await
    }

    pub async fn add_vswitch(
        &self,
        s: &Session,
        host: &str,
        name: &str,
        nics: &[String],
        mtu: Option<u64>,
    ) -> Result<()> {
        check("host", host)?;
        if !net_name_ok(name) {
            return Err(bad("invalid switch name"));
        }
        if nics.len() > 8 || !nics.iter().all(|n| nic_ok(n)) {
            return Err(bad("invalid physical NICs"));
        }
        if mtu.is_some_and(|m| !mtu_ok(m)) {
            return Err(bad("the MTU must be between 1280 and 9000"));
        }
        let bridge = if nics.is_empty() {
            String::new()
        } else {
            format!(
                r#"<urn:bridge xsi:type="HostVirtualSwitchBondBridge">{}</urn:bridge>"#,
                nics.iter()
                    .map(|n| format!("<urn:nicDevice>{}</urn:nicDevice>", escape(n)))
                    .collect::<String>()
            )
        };
        let mtu = mtu
            .map(|m| format!("<urn:mtu>{m}</urn:mtu>"))
            .unwrap_or_default();
        let args = format!(
            "<urn:vswitchName>{}</urn:vswitchName><urn:spec><urn:numPorts>128</urn:numPorts>{bridge}{mtu}</urn:spec>",
            escape(name)
        );
        self.net_call(s, host, "AddVirtualSwitch", &args)
            .await
            .map(|_| ())
    }

    /// Sets the uplinks (all active) and MTU of a standard switch, keeping its other policies.
    pub async fn set_vswitch(
        &self,
        s: &Session,
        host: &str,
        name: &str,
        nics: &[String],
        mtu: Option<u64>,
    ) -> Result<()> {
        check("host", host)?;
        if !net_name_ok(name) {
            return Err(bad("invalid switch name"));
        }
        if nics.len() > 8 || !nics.iter().all(|n| nic_ok(n)) {
            return Err(bad("invalid physical NICs"));
        }
        if mtu.is_some_and(|m| !mtu_ok(m)) {
            return Err(bad("the MTU must be between 1280 and 9000"));
        }
        let all = self
            .property(s, "HostSystem", host, "config.network.vswitch")
            .await?
            .ok_or_else(|| Error::InvalidResponse("the host has no switches".into()))?;
        let read = all
            .elements()
            .find(|v| v.child_text("name").as_deref() == Some(name))
            .and_then(|v| v.child("spec"))
            .ok_or_else(|| Error::Api {
                status: StatusCode::NOT_FOUND,
                message: format!("switch {name} not found"),
            })?;
        let spec = switch_spec(read, nics, mtu);
        let args = format!(
            "<urn:vswitchName>{}</urn:vswitchName>{}",
            escape(name),
            as_arg(&spec)
        );
        self.net_call(s, host, "UpdateVirtualSwitch", &args)
            .await
            .map(|_| ())
    }

    pub async fn remove_vswitch(&self, s: &Session, host: &str, name: &str) -> Result<()> {
        check("host", host)?;
        if !net_name_ok(name) {
            return Err(bad("invalid switch name"));
        }
        let args = format!("<urn:vswitchName>{}</urn:vswitchName>", escape(name));
        self.net_call(s, host, "RemoveVirtualSwitch", &args)
            .await
            .map(|_| ())
    }

    pub async fn add_portgroup(
        &self,
        s: &Session,
        host: &str,
        vswitch: &str,
        name: &str,
        vlan: i64,
    ) -> Result<()> {
        check("host", host)?;
        if !net_name_ok(name) || !net_name_ok(vswitch) {
            return Err(bad("invalid port group or switch name"));
        }
        if !(0..=4095).contains(&vlan) {
            return Err(bad("the VLAN must be 0–4094, or 4095 for all VLANs"));
        }
        let args = format!(
            "<urn:portgrp><urn:name>{}</urn:name><urn:vlanId>{vlan}</urn:vlanId><urn:vswitchName>{}</urn:vswitchName><urn:policy/></urn:portgrp>",
            escape(name),
            escape(vswitch)
        );
        self.net_call(s, host, "AddPortGroup", &args)
            .await
            .map(|_| ())
    }

    /// Changes the VLAN of a port group, keeping its policies.
    pub async fn set_portgroup_vlan(
        &self,
        s: &Session,
        host: &str,
        name: &str,
        vlan: i64,
    ) -> Result<()> {
        check("host", host)?;
        if !net_name_ok(name) {
            return Err(bad("invalid port group name"));
        }
        if !(0..=4095).contains(&vlan) {
            return Err(bad("the VLAN must be 0–4094, or 4095 for all VLANs"));
        }
        let all = self
            .property(s, "HostSystem", host, "config.network.portgroup")
            .await?
            .ok_or_else(|| Error::InvalidResponse("the host has no port groups".into()))?;
        let mut spec = all
            .elements()
            .filter_map(|p| p.child("spec"))
            .find(|p| p.child_text("name").as_deref() == Some(name))
            .cloned()
            .ok_or_else(|| Error::Api {
                status: StatusCode::NOT_FOUND,
                message: format!("port group {name} not found"),
            })?;
        spec.name = "portgrp".into();
        spec.attrs.clear();
        spec.set_child_text("vlanId", &vlan.to_string());
        let args = format!("<urn:pgName>{}</urn:pgName>{}", escape(name), as_arg(&spec));
        self.net_call(s, host, "UpdatePortGroup", &args)
            .await
            .map(|_| ())
    }

    pub async fn remove_portgroup(&self, s: &Session, host: &str, name: &str) -> Result<()> {
        check("host", host)?;
        if !net_name_ok(name) {
            return Err(bad("invalid port group name"));
        }
        let args = format!("<urn:pgName>{}</urn:pgName>", escape(name));
        self.net_call(s, host, "RemovePortGroup", &args)
            .await
            .map(|_| ())
    }

    /// A new VMkernel adapter on a standard port group; its device name (`vmk2`).
    pub async fn add_vmknic(
        &self,
        s: &Session,
        host: &str,
        portgroup: &str,
        ip: &IpSettings,
        mtu: Option<u64>,
        services: &[String],
    ) -> Result<String> {
        check("host", host)?;
        if !net_name_ok(portgroup) {
            return Err(bad("invalid port group name"));
        }
        ip.check()?;
        if mtu.is_some_and(|m| !mtu_ok(m)) {
            return Err(bad("the MTU must be between 1280 and 9000"));
        }
        if services.len() > 16 || !services.iter().all(|x| service_ok(x)) {
            return Err(bad("invalid services"));
        }
        let mtu = mtu
            .map(|m| format!("<urn:mtu>{m}</urn:mtu>"))
            .unwrap_or_default();
        let args = format!(
            "<urn:portgroup>{}</urn:portgroup><urn:nic>{}{mtu}</urn:nic>",
            escape(portgroup),
            ip.xml()
        );
        let device = self
            .net_call(s, host, "AddVirtualNic", &args)
            .await?
            .find("returnval")
            .map(Element::text)
            .filter(|d| vmk_ok(d))
            .ok_or_else(|| Error::InvalidResponse("AddVirtualNic answered no device".into()))?;
        if !services.is_empty() {
            self.set_vmknic_services(s, host, &device, services).await?;
        }
        Ok(device)
    }

    /// Changes the IP settings and MTU of a VMkernel adapter.
    pub async fn set_vmknic(
        &self,
        s: &Session,
        host: &str,
        device: &str,
        ip: &IpSettings,
        mtu: Option<u64>,
    ) -> Result<()> {
        check("host", host)?;
        if !vmk_ok(device) {
            return Err(bad("invalid VMkernel adapter"));
        }
        ip.check()?;
        if mtu.is_some_and(|m| !mtu_ok(m)) {
            return Err(bad("the MTU must be between 1280 and 9000"));
        }
        let mtu = mtu
            .map(|m| format!("<urn:mtu>{m}</urn:mtu>"))
            .unwrap_or_default();
        let args = format!(
            "<urn:device>{}</urn:device><urn:nic>{}{mtu}</urn:nic>",
            escape(device),
            ip.xml()
        );
        self.net_call(s, host, "UpdateVirtualNic", &args)
            .await
            .map(|_| ())
    }

    /// Removes a VMkernel adapter; one that carries management traffic is refused (the host
    /// would drop out of vCenter).
    pub async fn remove_vmknic(&self, s: &Session, host: &str, device: &str) -> Result<()> {
        check("host", host)?;
        if !vmk_ok(device) {
            return Err(bad("invalid VMkernel adapter"));
        }
        let net = self.host_networking(s, host).await?;
        let nic = net
            .vmknics
            .iter()
            .find(|n| n.device == device)
            .ok_or_else(|| Error::Api {
                status: StatusCode::NOT_FOUND,
                message: format!("{device} not found"),
            })?;
        if nic.services.iter().any(|x| x == "management") {
            return Err(Error::Api {
                status: StatusCode::CONFLICT,
                message: format!(
                    "{device} carries management traffic: move it to another adapter first"
                ),
            });
        }
        let args = format!("<urn:device>{}</urn:device>", escape(device));
        self.net_call(s, host, "RemoveVirtualNic", &args)
            .await
            .map(|_| ())
    }

    /// Sets which services use a VMkernel adapter. Taking management away from the only
    /// adapter that has it is refused.
    pub async fn set_vmknic_services(
        &self,
        s: &Session,
        host: &str,
        device: &str,
        services: &[String],
    ) -> Result<()> {
        check("host", host)?;
        if !vmk_ok(device) {
            return Err(bad("invalid VMkernel adapter"));
        }
        let net = self.host_networking(s, host).await?;
        if let Some(x) = services.iter().find(|x| !net.services.contains(x)) {
            return Err(bad(&format!("the host has no service {x}")));
        }
        let now: Vec<String> = net
            .vmknics
            .iter()
            .find(|n| n.device == device)
            .map(|n| n.services.clone())
            .ok_or_else(|| Error::Api {
                status: StatusCode::NOT_FOUND,
                message: format!("{device} not found"),
            })?;
        let others_manage = net
            .vmknics
            .iter()
            .any(|n| n.device != device && n.services.iter().any(|x| x == "management"));
        if now.iter().any(|x| x == "management")
            && !services.iter().any(|x| x == "management")
            && !others_manage
        {
            return Err(Error::Api {
                status: StatusCode::CONFLICT,
                message: "no other adapter carries management traffic: the host would drop out of vCenter".into(),
            });
        }
        let mgr = self.host_manager(s, host, "virtualNicManager").await?;
        let call = |method: &'static str, ty: String| {
            format!(
                r#"<urn:{method}><urn:_this type="HostVirtualNicManager">{}</urn:_this><urn:nicType>{}</urn:nicType><urn:device>{}</urn:device></urn:{method}>"#,
                escape(&mgr),
                escape(&ty),
                escape(device)
            )
        };
        for x in services.iter().filter(|x| !now.contains(x)) {
            self.vim_call(s, &call("SelectVnicForNicType", x.clone()))
                .await?;
        }
        for x in now.iter().filter(|x| !services.contains(x)) {
            self.vim_call(s, &call("DeselectVnicForNicType", x.clone()))
                .await?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::xml;

    const NET: &str = r#"<Envelope><vs><HostVirtualSwitch><name>vSwitch0</name><key>key-vim.host.VirtualSwitch-vSwitch0</key><numPorts>2560</numPorts><mtu>1500</mtu><portgroup>key-vim.host.PortGroup-Management Network</portgroup><spec><numPorts>128</numPorts><bridge xsi:type="HostVirtualSwitchBondBridge"><nicDevice>vmnic0</nicDevice><beacon><interval>1</interval></beacon></bridge><policy><security><allowPromiscuous>false</allowPromiscuous></security><nicTeaming><policy>loadbalance_srcid</policy><reversePolicy>true</reversePolicy><notifySwitches>true</notifySwitches><rollingOrder>false</rollingOrder><nicOrder><activeNic>vmnic0</activeNic></nicOrder></nicTeaming></policy><mtu>1500</mtu></spec></HostVirtualSwitch></vs><pg><HostPortGroup><key>key-vim.host.PortGroup-Management Network</key><port><key>p1</key></port><spec><name>Management Network</name><vlanId>1611</vlanId><vswitchName>vSwitch0</vswitchName><policy/></spec></HostPortGroup></pg><vnic><HostVirtualNic><device>vmk0</device><portgroup>Management Network</portgroup><spec><ip><dhcp>false</dhcp><ipAddress>172.16.11.101</ipAddress><subnetMask>255.255.255.0</subnetMask></ip><mac>00:50:56:aa:00:01</mac><mtu>1500</mtu></spec></HostVirtualNic><HostVirtualNic><device>vmk1</device><portgroup></portgroup><spec><ip><dhcp>true</dhcp></ip><distributedVirtualPort><switchUuid>x</switchUuid></distributedVirtualPort><mtu>9000</mtu></spec></HostVirtualNic></vnic><pnic><PhysicalNic><device>vmnic0</device></PhysicalNic><PhysicalNic><device>vmnic1</device></PhysicalNic><PhysicalNic><device>vmnic2</device></PhysicalNic></pnic><ps><HostProxySwitch><spec><backing><pnicSpec><pnicDevice>vmnic1</pnicDevice></pnicSpec></backing></spec></HostProxySwitch></ps><nc><VirtualNicManagerNetConfig><nicType>management</nicType><selectedVnic>management.key-vim.host.VirtualNic-vmk0</selectedVnic></VirtualNicManagerNetConfig><VirtualNicManagerNetConfig><nicType>vmotion</nicType><selectedVnic>vmotion.key-vim.host.VirtualNic-vmk1</selectedVnic></VirtualNicManagerNetConfig><VirtualNicManagerNetConfig><nicType>vsan</nicType></VirtualNicManagerNetConfig></nc></Envelope>"#;

    fn props() -> Vec<(String, Element)> {
        let x = xml::parse(NET).unwrap();
        [
            ("config.network.vswitch", "vs"),
            ("config.network.portgroup", "pg"),
            ("config.network.vnic", "vnic"),
            ("config.network.pnic", "pnic"),
            ("config.network.proxySwitch", "ps"),
            ("config.virtualNicManagerInfo.netConfig", "nc"),
        ]
        .iter()
        .map(|(k, t)| (k.to_string(), x.find(t).unwrap().clone()))
        .collect()
    }

    #[test]
    fn reads_networking() {
        let n = networking(&props());
        assert_eq!(n.vswitches[0].nics, vec!["vmnic0"]);
        assert_eq!(n.vswitches[0].portgroups, vec!["Management Network"]);
        assert_eq!(n.portgroups[0].vlan, 1611);
        assert_eq!(n.portgroups[0].used_ports, 1);
        assert_eq!(n.vmknics[0].services, vec!["management"]);
        assert_eq!(n.vmknics[0].ip, "172.16.11.101");
        assert!(n.vmknics[1].distributed && n.vmknics[1].dhcp);
        assert_eq!(n.vmknics[1].services, vec!["vmotion"]);
        assert_eq!(n.free_nics, vec!["vmnic2"]);
        assert_eq!(n.services, vec!["management", "vmotion", "vsan"]);
    }

    #[test]
    fn switch_spec_keeps_policies() {
        let x = xml::parse(NET).unwrap();
        let read = x.find("spec").unwrap();
        let spec = switch_spec(read, &["vmnic0".into(), "vmnic2".into()], Some(9000));
        let mut out = String::new();
        spec.write(&mut out);
        assert!(out.starts_with("<spec><numPorts>128</numPorts><bridge xsi:type=\"HostVirtualSwitchBondBridge\"><nicDevice>vmnic0</nicDevice><nicDevice>vmnic2</nicDevice><beacon>"));
        assert!(out.contains("<rollingOrder>false</rollingOrder><nicOrder><activeNic>vmnic0</activeNic><activeNic>vmnic2</activeNic></nicOrder>"));
        assert!(out.contains("<allowPromiscuous>false</allowPromiscuous>"));
        assert!(out.ends_with("<mtu>9000</mtu></spec>"));
        let none = switch_spec(read, &[], None);
        let mut out = String::new();
        none.write(&mut out);
        assert!(!out.contains("bridge") && !out.contains("nicOrder"));
        assert!(as_arg(&none).starts_with("<spec xmlns=\"urn:vim25\">"));
    }

    #[test]
    fn checks_input() {
        assert!(net_name_ok("VM Network (prod)"));
        assert!(!net_name_ok("a<b") && !net_name_ok("") && !net_name_ok(" x"));
        assert!(vmk_ok("vmk12") && !vmk_ok("vmk") && !vmk_ok("eth0"));
        assert!(mask_ok("255.255.252.0") && !mask_ok("255.0.255.0") && !mask_ok("0.0.0.0"));
        assert!(
            IpSettings {
                dhcp: false,
                ip: "10.0.0.5".into(),
                mask: "255.255.255.0".into()
            }
            .check()
            .is_ok()
        );
        assert!(
            IpSettings {
                dhcp: false,
                ip: "10.0.0".into(),
                mask: "255.255.255.0".into()
            }
            .check()
            .is_err()
        );
        assert!(
            IpSettings {
                dhcp: true,
                ip: String::new(),
                mask: String::new()
            }
            .check()
            .is_ok()
        );
    }
}
