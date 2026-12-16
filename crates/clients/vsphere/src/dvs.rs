//! Distributed port groups of vSphere Distributed Switches (vim25), the networks VMs connect
//! to: list with VLAN settings, create, reconfigure, delete. The port groups are found with
//! the REST network list (`types=DISTRIBUTED_PORTGROUP`), their settings read with
//! `RetrievePropertiesEx`.

use reqwest::{Method, StatusCode};
use serde::{Deserialize, Serialize};

use crate::{
    Error, Result, Session, Vsphere,
    soap::escape,
    vim::{NamedRef, bad, check},
    xml::Element,
};

/// VLAN setting of a port group (`defaultPortConfig.vlan`).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "mode", rename_all = "lowercase")]
pub enum Vlan {
    /// No VLAN tag (VLAN id 0).
    None,
    /// One VLAN, 1–4094.
    Vlan { id: u16 },
    /// VLAN trunking: the guest tags its traffic within these ranges.
    Trunk { ranges: Vec<VlanRange> },
    /// Private VLAN (read only here: it needs the switch's PVLAN map).
    Private { id: u16 },
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct VlanRange {
    pub start: u16,
    pub end: u16,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct PortGroup {
    pub id: String,
    pub name: String,
    pub switch: NamedRef,
    /// The switch's uplink port group (host physical NICs): not changed here.
    pub uplink: bool,
    pub vlan: Option<Vlan>,
    pub ports: u32,
    /// `earlyBinding` (static), `ephemeral`, …
    pub binding: String,
    pub description: String,
    /// VMs connected.
    pub vms: usize,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Switches {
    pub switches: Vec<NamedRef>,
    pub port_groups: Vec<PortGroup>,
}

/// A port group to create, or the new settings of one.
#[derive(Debug, Clone, Deserialize, PartialEq)]
pub struct PortGroupSpec {
    pub name: String,
    pub vlan: Vlan,
    pub ports: u32,
    #[serde(default)]
    pub description: String,
}

pub const MAX_PORTS: u32 = 8192;

impl PortGroupSpec {
    pub fn check(&self) -> Result<()> {
        let n = self.name.trim();
        if n.is_empty() || n.chars().count() > 80 || n.chars().any(char::is_control) {
            return Err(bad("the name must be 1 to 80 characters"));
        }
        if self.description.chars().count() > 255 || self.description.chars().any(char::is_control)
        {
            return Err(bad("the description is limited to 255 characters"));
        }
        if !(1..=MAX_PORTS).contains(&self.ports) {
            return Err(bad("the number of ports must be 1 to 8192"));
        }
        match &self.vlan {
            Vlan::None => {}
            Vlan::Vlan { id } if (1..=4094).contains(id) => {}
            Vlan::Vlan { .. } => return Err(bad("the VLAN id must be 1 to 4094")),
            Vlan::Trunk { ranges } => {
                if ranges.is_empty() || ranges.len() > 64 {
                    return Err(bad("VLAN trunking needs 1 to 64 ranges"));
                }
                if ranges.iter().any(|r| r.start > r.end || r.end > 4094) {
                    return Err(bad(
                        "VLAN ranges must be within 0 to 4094, start before end",
                    ));
                }
            }
            Vlan::Private { .. } => {
                return Err(bad("private VLANs are set up in the vSphere Client"));
            }
        }
        Ok(())
    }

    /// `DVPortgroupConfigSpec` fields after `configVersion`, in WSDL order: name, numPorts,
    /// defaultPortConfig, description (then `type` / `autoExpand` on create only).
    fn xml(&self, create: bool) -> String {
        let vlan = match &self.vlan {
            Vlan::None => vlan_id(0),
            Vlan::Vlan { id } => vlan_id(*id),
            Vlan::Trunk { ranges } => {
                let mut s = String::from(
                    r#"<urn:vlan xsi:type="urn:VmwareDistributedVirtualSwitchTrunkVlanSpec"><urn:inherited>false</urn:inherited>"#,
                );
                for r in ranges {
                    s.push_str(&format!(
                        "<urn:vlanId><urn:start>{}</urn:start><urn:end>{}</urn:end></urn:vlanId>",
                        r.start, r.end
                    ));
                }
                s.push_str("</urn:vlan>");
                s
            }
            Vlan::Private { .. } => unreachable!("refused by check"),
        };
        let mut s = format!(
            r#"<urn:name>{}</urn:name><urn:numPorts>{}</urn:numPorts><urn:defaultPortConfig xsi:type="urn:VMwareDVSPortSetting">{vlan}</urn:defaultPortConfig><urn:description>{}</urn:description>"#,
            escape(self.name.trim()),
            self.ports,
            escape(&self.description)
        );
        if create {
            // Static binding with elastic ports, as the vSphere Client creates them.
            s.push_str("<urn:type>earlyBinding</urn:type><urn:autoExpand>true</urn:autoExpand>");
        }
        s
    }
}

fn vlan_id(id: u16) -> String {
    format!(
        r#"<urn:vlan xsi:type="urn:VmwareDistributedVirtualSwitchVlanIdSpec"><urn:inherited>false</urn:inherited><urn:vlanId>{id}</urn:vlanId></urn:vlan>"#
    )
}

fn read_vlan(port_config: &Element) -> Option<Vlan> {
    let v = port_config.child("vlan")?;
    let ty = v.attr("type").unwrap_or_default();
    let ty = ty.rsplit(':').next().unwrap_or(ty);
    let num = |e: &Element, k: &str| e.child_text(k).and_then(|t| t.trim().parse::<u16>().ok());
    match ty {
        "VmwareDistributedVirtualSwitchVlanIdSpec" => match num(v, "vlanId")? {
            0 => Some(Vlan::None),
            id => Some(Vlan::Vlan { id }),
        },
        "VmwareDistributedVirtualSwitchTrunkVlanSpec" => Some(Vlan::Trunk {
            ranges: v
                .all("vlanId")
                .filter_map(|r| {
                    Some(VlanRange {
                        start: num(r, "start")?,
                        end: num(r, "end")?,
                    })
                })
                .collect(),
        }),
        "VmwareDistributedVirtualSwitchPvlanSpec" => Some(Vlan::Private {
            id: num(v, "pvlanId")?,
        }),
        _ => None,
    }
}

const PATHS: &[&str] = &[
    "name",
    "config.distributedVirtualSwitch",
    "config.numPorts",
    "config.defaultPortConfig",
    "config.uplink",
    "config.description",
    "config.type",
    "vm",
];

impl Vsphere {
    /// Distributed switches and their port groups.
    pub async fn distributed_port_groups(&self, s: &Session) -> Result<Switches> {
        let (_, list) = self
            .send(
                s,
                Method::GET,
                "/api/vcenter/network?types=DISTRIBUTED_PORTGROUP",
                None,
            )
            .await?;
        let objs: Vec<(String, String)> = list
            .as_array()
            .map(|a| {
                a.iter()
                    // The query filters already; checked again in case a vCenter ignores it.
                    .filter(|n| {
                        n["type"]
                            .as_str()
                            .is_none_or(|t| t == "DISTRIBUTED_PORTGROUP")
                    })
                    .filter_map(|n| n["network"].as_str())
                    .filter(|id| crate::vim::moref_ok(id))
                    .map(|id| ("DistributedVirtualPortgroup".to_owned(), id.to_owned()))
                    .collect()
            })
            .unwrap_or_default();
        if objs.is_empty() {
            return Ok(Switches {
                switches: vec![],
                port_groups: vec![],
            });
        }
        let found = self
            .properties_many(s, &objs, &[("DistributedVirtualPortgroup", PATHS)])
            .await?;
        let mut port_groups: Vec<PortGroup> = found
            .into_iter()
            .filter(|o| !o.props.is_empty())
            .map(|o| {
                let get = |k: &str| o.props.iter().find(|(n, _)| n == k).map(|(_, v)| v);
                let text = |k: &str| get(k).map(Element::text).unwrap_or_default();
                PortGroup {
                    name: text("name"),
                    switch: NamedRef {
                        id: text("config.distributedVirtualSwitch"),
                        name: String::new(),
                    },
                    uplink: text("config.uplink").trim() == "true",
                    vlan: get("config.defaultPortConfig").and_then(read_vlan),
                    ports: text("config.numPorts").trim().parse().unwrap_or(0),
                    binding: text("config.type"),
                    description: text("config.description"),
                    vms: get("vm").map_or(0, |v| v.elements().count()),
                    id: o.id,
                }
            })
            .collect();
        let mut sw: Vec<(String, String)> = port_groups
            .iter()
            .filter(|p| !p.switch.id.is_empty())
            .map(|p| {
                (
                    "VmwareDistributedVirtualSwitch".to_owned(),
                    p.switch.id.clone(),
                )
            })
            .collect();
        sw.sort();
        sw.dedup();
        let names = if sw.is_empty() {
            Default::default()
        } else {
            self.names(s, &sw, |_| "name").await?
        };
        for p in &mut port_groups {
            p.switch.name = names
                .get(&p.switch.id)
                .cloned()
                .unwrap_or_else(|| p.switch.id.clone());
        }
        port_groups.sort_by_key(|p| (p.switch.name.to_lowercase(), p.name.to_lowercase()));
        let mut switches: Vec<NamedRef> = sw
            .into_iter()
            .map(|(_, id)| NamedRef {
                name: names.get(&id).cloned().unwrap_or_else(|| id.clone()),
                id,
            })
            .collect();
        switches.sort_by_key(|n| n.name.to_lowercase());
        Ok(Switches {
            switches,
            port_groups,
        })
    }

    pub async fn create_port_group(
        &self,
        s: &Session,
        switch: &str,
        p: &PortGroupSpec,
    ) -> Result<String> {
        check("switch", switch)?;
        p.check()?;
        let args = format!("<urn:spec>{}</urn:spec>", p.xml(true));
        self.task_call(
            s,
            "CreateDVPortgroup_Task",
            "VmwareDistributedVirtualSwitch",
            switch,
            &args,
        )
        .await
    }

    /// Fails with 409 for a switch's uplink port group.
    async fn not_uplink(&self, s: &Session, pg: &str) -> Result<()> {
        let up = self
            .property(s, "DistributedVirtualPortgroup", pg, "config.uplink")
            .await?
            .map(|e| e.text().trim() == "true")
            .unwrap_or(false);
        if up {
            return Err(Error::Api {
                status: StatusCode::CONFLICT,
                message: "this is the switch's uplink port group: change it in the vSphere Client"
                    .into(),
            });
        }
        Ok(())
    }

    pub async fn reconfigure_port_group(
        &self,
        s: &Session,
        pg: &str,
        p: &PortGroupSpec,
    ) -> Result<String> {
        check("port group", pg)?;
        p.check()?;
        self.not_uplink(s, pg).await?;
        // vCenter refuses a reconfiguration without the current configVersion.
        let version = self
            .property(s, "DistributedVirtualPortgroup", pg, "config.configVersion")
            .await?
            .map(|e| e.text())
            .unwrap_or_default();
        let args = format!(
            "<urn:spec><urn:configVersion>{}</urn:configVersion>{}</urn:spec>",
            escape(version.trim()),
            p.xml(false)
        );
        self.task_call(
            s,
            "ReconfigureDVPortgroup_Task",
            "DistributedVirtualPortgroup",
            pg,
            &args,
        )
        .await
    }

    /// Deletes a port group. vCenter refuses one VMs are still connected to.
    pub async fn delete_port_group(&self, s: &Session, pg: &str) -> Result<String> {
        check("port group", pg)?;
        self.not_uplink(s, pg).await?;
        self.task_call(s, "Destroy_Task", "DistributedVirtualPortgroup", pg, "")
            .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::xml;

    #[test]
    fn reads_vlans() {
        let x = xml::parse(r#"<Envelope><a><vlan xsi:type="VmwareDistributedVirtualSwitchVlanIdSpec"><inherited>false</inherited><vlanId>120</vlanId></vlan></a><b><vlan xsi:type="VmwareDistributedVirtualSwitchTrunkVlanSpec"><inherited>false</inherited><vlanId><start>100</start><end>199</end></vlanId><vlanId><start>300</start><end>300</end></vlanId></vlan></b><c><vlan xsi:type="VmwareDistributedVirtualSwitchVlanIdSpec"><inherited>false</inherited><vlanId>0</vlanId></vlan></c></Envelope>"#).unwrap();
        assert_eq!(
            read_vlan(x.find("a").unwrap()),
            Some(Vlan::Vlan { id: 120 })
        );
        assert_eq!(
            read_vlan(x.find("b").unwrap()),
            Some(Vlan::Trunk {
                ranges: vec![
                    VlanRange {
                        start: 100,
                        end: 199
                    },
                    VlanRange {
                        start: 300,
                        end: 300
                    }
                ]
            })
        );
        assert_eq!(read_vlan(x.find("c").unwrap()), Some(Vlan::None));
    }

    #[test]
    fn checks_and_writes_specs() {
        let mut p = PortGroupSpec {
            name: "app-vlan120".into(),
            vlan: Vlan::Vlan { id: 120 },
            ports: 8,
            description: "a <b>".into(),
        };
        assert!(p.check().is_ok());
        assert_eq!(
            p.xml(true),
            r#"<urn:name>app-vlan120</urn:name><urn:numPorts>8</urn:numPorts><urn:defaultPortConfig xsi:type="urn:VMwareDVSPortSetting"><urn:vlan xsi:type="urn:VmwareDistributedVirtualSwitchVlanIdSpec"><urn:inherited>false</urn:inherited><urn:vlanId>120</urn:vlanId></urn:vlan></urn:defaultPortConfig><urn:description>a &lt;b&gt;</urn:description><urn:type>earlyBinding</urn:type><urn:autoExpand>true</urn:autoExpand>"#
        );
        p.vlan = Vlan::Vlan { id: 4095 };
        assert!(p.check().is_err());
        p.vlan = Vlan::Trunk {
            ranges: vec![VlanRange { start: 10, end: 5 }],
        };
        assert!(p.check().is_err());
        p.vlan = Vlan::Private { id: 5 };
        assert!(p.check().is_err());
        p.vlan = Vlan::None;
        p.ports = 0;
        assert!(p.check().is_err());
        p.ports = 8;
        p.name = " ".into();
        assert!(p.check().is_err());
    }
}
