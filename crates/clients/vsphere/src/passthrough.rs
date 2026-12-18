//! DirectPath I/O: PCI devices passed through from hosts to VMs.
//!
//! - Host: its PCI devices (`hardware.pciDevice`) with passthrough state (`config.pciPassthruInfo`:
//!   capable, enabled, active, SR-IOV virtual functions), changed with `UpdatePassthruConfig` on
//!   `configManager.pciPassthruSystem` (`HostPciPassthruConfig`, or `HostSriovConfig` for
//!   SR-IOV). A change becomes active once the host reboots (`passthruActive`).
//! - VM: the devices it can use, from `QueryConfigTarget` on its environment browser for its
//!   host (`pciPassthrough`: DirectPath devices of that host; `dynamicPassthrough`: Dynamic
//!   DirectPath devices by vendor and model). A DirectPath device is added with a
//!   `VirtualPCIPassthroughDeviceBackingInfo` built from vCenter's answer (as `govc
//!   device.pci.add` does), a Dynamic one with a `VirtualPCIPassthroughDynamicBackingInfo`;
//!   both turn on `memoryReservationLockedToMax`, which passthrough needs.
//! - SR-IOV network adapters (`VirtualSriovEthernetCard`): the physical functions come from the
//!   same config target (`sriov`, entries that are not virtual functions), the port groups from
//!   its `network` (standard) and `distributedVirtualPortgroup` lists; NSX segments on a
//!   distributed switch (`backingType` `nsx`) connect like any distributed port group. N-VDS
//!   (opaque) networks are not offered: NSX doesn't support SR-IOV on them. ESXi picks the virtual
//!   function when the VM powers on; the VM's memory is reserved as for passthrough.

use reqwest::StatusCode;
use serde::{Deserialize, Serialize};

use crate::{
    Error, Result, Session, Vsphere,
    soap::escape,
    vim::{bad, check, moref_ok},
    xml::Element,
};

/// A host PCI device and its passthrough state.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct HostPci {
    /// `0000:3b:00.0`.
    pub id: String,
    pub name: String,
    pub vendor: String,
    /// `vendor:device` in hex (`10de:20b0`).
    pub ids: String,
    pub capable: bool,
    pub enabled: bool,
    /// The state in use now; differs from `enabled` until the host reboots.
    pub active: bool,
    /// Devices that pass through together with this one.
    pub dependent: String,
    pub sriov: Option<Sriov>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Sriov {
    pub capable: bool,
    pub enabled: bool,
    pub active: bool,
    pub virtual_functions: i64,
    pub requested: i64,
    pub max: i64,
}

/// A change of a host device's passthrough.
#[derive(Debug, Clone, Deserialize)]
pub struct PassthroughChange {
    pub enabled: bool,
    /// SR-IOV devices: virtual functions to create (0 turns SR-IOV off).
    #[serde(default)]
    pub virtual_functions: Option<u32>,
}

/// A DirectPath device of the VM's host.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct DirectPathOption {
    pub id: String,
    pub name: String,
    pub vendor: String,
    pub ids: String,
}

/// A Dynamic DirectPath device model available to the VM.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct DynamicOption {
    pub vendor_id: i64,
    pub device_id: i64,
    pub vendor: String,
    pub name: String,
    pub label: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Default)]
pub struct PciOptions {
    pub direct: Vec<DirectPathOption>,
    pub dynamic: Vec<DynamicOption>,
}

/// A passthrough device of a VM.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct VmPci {
    pub key: i64,
    pub label: String,
    /// `directpath` or `dynamic`.
    pub kind: String,
    /// DirectPath: the host device id; Dynamic: the assigned device, if powered on.
    pub device: String,
    /// Dynamic: the allowed models as `vendor:device` (hex), and the custom label.
    pub allowed: Vec<String>,
    pub custom_label: String,
}

/// How to add a passthrough device to a VM.
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum AddPci {
    Directpath { id: String },
    Dynamic { vendor_id: i64, device_id: i64 },
}

/// A physical function a VM's SR-IOV network adapter can use, from the VM's host.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct SriovFunction {
    pub id: String,
    pub name: String,
    pub vendor: String,
    /// The physical NIC (`vmnic2`).
    pub pnic: String,
}

/// A port group an SR-IOV adapter can connect to.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct NicNetwork {
    /// `Network` moref (standard) or distributed port group key.
    pub id: String,
    pub name: String,
    /// `standard`, `distributed`, or `nsx` (an NSX segment on a distributed switch,
    /// `backingType` `nsx`).
    pub kind: String,
    /// Distributed and NSX: the switch name.
    pub switch: String,
    /// NSX: the segment id.
    pub segment: String,
    #[serde(skip)]
    switch_uuid: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Default)]
pub struct SriovOptions {
    pub functions: Vec<SriovFunction>,
    pub networks: Vec<NicNetwork>,
}

/// An SR-IOV network adapter of a VM.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct VmSriovNic {
    pub key: i64,
    pub label: String,
    pub mac: String,
    /// The port group (name for standard, key for distributed).
    pub network: String,
    pub physical_function: String,
    /// Assigned while the VM runs.
    pub virtual_function: String,
    pub guest_mtu_change: bool,
}

/// An SR-IOV network adapter to add.
#[derive(Debug, Clone, Deserialize)]
pub struct AddSriovNic {
    pub physical_function: String,
    pub network: String,
    #[serde(default)]
    pub guest_mtu_change: bool,
}

/// A PCI address as ESXi writes it: `0000:3b:00.0`.
pub fn pci_id_ok(id: &str) -> bool {
    let b = id.as_bytes();
    b.len() == 12
        && b.iter().enumerate().all(|(i, c)| match i {
            4 | 7 => *c == b':',
            10 => *c == b'.',
            _ => c.is_ascii_hexdigit(),
        })
}

/// A 16-bit id vCenter answers as a signed `short`, as 4 hex digits.
fn hex16(v: &str) -> String {
    v.trim()
        .parse::<i32>()
        .map(|n| format!("{:04x}", n as u16))
        .unwrap_or_default()
}

fn int(e: &Element, n: &str) -> i64 {
    e.child_text(n)
        .and_then(|v| v.trim().parse().ok())
        .unwrap_or_default()
}

fn flag(e: &Element, n: &str) -> bool {
    e.child_text(n).is_some_and(|v| v.trim() == "true")
}

fn host_pci_of(devices: Option<&Element>, info: Option<&Element>) -> Vec<HostPci> {
    let Some(devices) = devices else {
        return vec![];
    };
    devices
        .elements()
        .filter_map(|d| {
            let id = d.child_text("id")?;
            let pi = info.and_then(|i| {
                i.elements()
                    .find(|p| p.child_text("id").as_deref() == Some(id.as_str()))
            });
            let sriov = pi
                .filter(|p| p.attr("type") == Some("HostSriovInfo"))
                .map(|p| Sriov {
                    capable: flag(p, "sriovCapable"),
                    enabled: flag(p, "sriovEnabled"),
                    active: flag(p, "sriovActive"),
                    virtual_functions: int(p, "numVirtualFunction"),
                    requested: int(p, "numVirtualFunctionRequested"),
                    max: int(p, "maxVirtualFunctionSupported"),
                });
            Some(HostPci {
                name: d.child_text("deviceName").unwrap_or_default(),
                vendor: d.child_text("vendorName").unwrap_or_default(),
                ids: format!(
                    "{}:{}",
                    hex16(&d.child_text("vendorId").unwrap_or_default()),
                    hex16(&d.child_text("deviceId").unwrap_or_default())
                ),
                capable: pi.is_some_and(|p| flag(p, "passthruCapable")),
                enabled: pi.is_some_and(|p| flag(p, "passthruEnabled")),
                active: pi.is_some_and(|p| flag(p, "passthruActive")),
                dependent: pi
                    .and_then(|p| p.child_text("dependentDevice"))
                    .filter(|x| *x != id)
                    .unwrap_or_default(),
                sriov,
                id,
            })
        })
        .collect()
}

/// The `config` of `UpdatePassthruConfig` for one device.
fn passthru_config(id: &str, change: &PassthroughChange, sriov: Option<&Sriov>) -> Result<String> {
    match (change.virtual_functions, sriov) {
        (None, _) => Ok(format!(
            r#"<urn:config xsi:type="urn:HostPciPassthruConfig"><urn:id>{}</urn:id><urn:passthruEnabled>{}</urn:passthruEnabled></urn:config>"#,
            escape(id),
            change.enabled
        )),
        (Some(_), None) => Err(bad("the device doesn't support SR-IOV")),
        (Some(n), Some(s)) => {
            if !s.capable {
                return Err(bad("the device doesn't support SR-IOV"));
            }
            if i64::from(n) > s.max {
                return Err(bad(&format!(
                    "the device supports at most {} virtual functions",
                    s.max
                )));
            }
            Ok(format!(
                r#"<urn:config xsi:type="urn:HostSriovConfig"><urn:id>{}</urn:id><urn:passthruEnabled>{}</urn:passthruEnabled><urn:sriovEnabled>{}</urn:sriovEnabled><urn:numVirtualFunction>{n}</urn:numVirtualFunction></urn:config>"#,
                escape(id),
                change.enabled,
                n > 0
            ))
        }
    }
}

fn options_of(target: &Element) -> PciOptions {
    let mut o = PciOptions::default();
    for e in target.elements() {
        match e.local() {
            "pciPassthrough" => {
                // Only plain DirectPath devices (not SR-IOV or vGPU entries).
                if e.attr("type")
                    .is_some_and(|t| t != "VirtualMachinePciPassthroughInfo")
                {
                    continue;
                }
                if let Some(d) = e.child("pciDevice") {
                    o.direct.push(DirectPathOption {
                        id: d.child_text("id").unwrap_or_default(),
                        name: d.child_text("deviceName").unwrap_or_default(),
                        vendor: d.child_text("vendorName").unwrap_or_default(),
                        ids: format!(
                            "{}:{}",
                            hex16(&d.child_text("vendorId").unwrap_or_default()),
                            hex16(&d.child_text("deviceId").unwrap_or_default())
                        ),
                    });
                }
            }
            "dynamicPassthrough" => o.dynamic.push(DynamicOption {
                vendor_id: int(e, "vendorId"),
                device_id: int(e, "deviceId"),
                vendor: e.child_text("vendorName").unwrap_or_default(),
                name: e.child_text("deviceName").unwrap_or_default(),
                label: e.child_text("customLabel").unwrap_or_default(),
            }),
            _ => {}
        }
    }
    o
}

/// The VM's DirectPath and Dynamic DirectPath devices (`config.hardware.device`).
pub(crate) fn vm_pci_of(list: &Element) -> Vec<VmPci> {
    list.elements()
        .filter(|d| d.attr("type") == Some("VirtualPCIPassthrough"))
        .filter_map(|d| {
            let b = d.child("backing")?;
            let kind = match b.attr("type")? {
                "VirtualPCIPassthroughDeviceBackingInfo" => "directpath",
                "VirtualPCIPassthroughDynamicBackingInfo" => "dynamic",
                _ => return None,
            };
            Some(VmPci {
                key: int(d, "key"),
                label: d
                    .child("deviceInfo")
                    .and_then(|i| i.child_text("label"))
                    .unwrap_or_default(),
                kind: kind.into(),
                device: b
                    .child_text(if kind == "directpath" {
                        "id"
                    } else {
                        "assignedId"
                    })
                    .unwrap_or_default(),
                allowed: b
                    .all("allowedDevice")
                    .map(|a| {
                        format!(
                            "{}:{}",
                            hex16(&a.child_text("vendorId").unwrap_or_default()),
                            hex16(&a.child_text("deviceId").unwrap_or_default())
                        )
                    })
                    .collect(),
                custom_label: b.child_text("customLabel").unwrap_or_default(),
            })
        })
        .collect()
}

/// The `device` of a DirectPath device to add, from the host device vCenter offers.
fn directpath_device(target: &Element, id: &str) -> Option<String> {
    let e = target
        .all("pciPassthrough")
        .filter(|e| {
            e.attr("type")
                .is_none_or(|t| t == "VirtualMachinePciPassthroughInfo")
        })
        .find(|e| {
            e.child("pciDevice")
                .and_then(|d| d.child_text("id"))
                .as_deref()
                == Some(id)
        })?;
    let d = e.child("pciDevice")?;
    let vendor: i32 = d.child_text("vendorId")?.trim().parse().ok()?;
    let system = e.child_text("systemId").unwrap_or_default();
    Some(format!(
        r#"<urn:device xsi:type="urn:VirtualPCIPassthrough"><urn:key>-1</urn:key><urn:backing xsi:type="urn:VirtualPCIPassthroughDeviceBackingInfo"><urn:deviceName></urn:deviceName><urn:id>{}</urn:id><urn:deviceId>{}</urn:deviceId><urn:systemId>{}</urn:systemId><urn:vendorId>{vendor}</urn:vendorId></urn:backing><urn:connectable><urn:startConnected>true</urn:startConnected><urn:allowGuestControl>false</urn:allowGuestControl><urn:connected>true</urn:connected></urn:connectable></urn:device>"#,
        escape(id),
        hex16(&d.child_text("deviceId")?),
        escape(&system)
    ))
}

/// The `device` of a Dynamic DirectPath device for a model vCenter offers.
fn dynamic_device(o: &PciOptions, vendor: i64, device: i64) -> Option<String> {
    let m = o
        .dynamic
        .iter()
        .find(|d| d.vendor_id == vendor && d.device_id == device)?;
    let label = if m.label.is_empty() {
        String::new()
    } else {
        format!("<urn:customLabel>{}</urn:customLabel>", escape(&m.label))
    };
    Some(format!(
        r#"<urn:device xsi:type="urn:VirtualPCIPassthrough"><urn:key>-1</urn:key><urn:backing xsi:type="urn:VirtualPCIPassthroughDynamicBackingInfo"><urn:deviceName></urn:deviceName><urn:allowedDevice><urn:vendorId>{vendor}</urn:vendorId><urn:deviceId>{device}</urn:deviceId></urn:allowedDevice>{label}</urn:backing></urn:device>"#
    ))
}

fn sriov_options_of(target: &Element) -> SriovOptions {
    let mut o = SriovOptions::default();
    for e in target.elements() {
        match e.local() {
            "sriov" if !flag(e, "virtualFunction") => {
                if let Some(d) = e.child("pciDevice") {
                    let id = d.child_text("id").unwrap_or_default();
                    if pci_id_ok(&id) && !o.functions.iter().any(|f| f.id == id) {
                        o.functions.push(SriovFunction {
                            name: d.child_text("deviceName").unwrap_or_default(),
                            vendor: d.child_text("vendorName").unwrap_or_default(),
                            pnic: e.child_text("pnic").unwrap_or_default(),
                            id,
                        });
                    }
                }
            }
            "network" => {
                let Some(n) = e.child("network") else {
                    continue;
                };
                let Some(m) = n
                    .child("network")
                    .filter(|m| m.attr("type") == Some("Network"))
                else {
                    continue;
                };
                o.networks.push(NicNetwork {
                    id: m.text(),
                    name: n.child_text("name").unwrap_or_default(),
                    kind: "standard".into(),
                    switch: String::new(),
                    segment: String::new(),
                    switch_uuid: String::new(),
                });
            }
            "distributedVirtualPortgroup" if !flag(e, "uplinkPortgroup") => {
                o.networks.push(NicNetwork {
                    id: e.child_text("portgroupKey").unwrap_or_default(),
                    name: e.child_text("portgroupName").unwrap_or_default(),
                    kind: if e.child_text("backingType").as_deref() == Some("nsx") {
                        "nsx".into()
                    } else {
                        "distributed".into()
                    },
                    switch: e.child_text("switchName").unwrap_or_default(),
                    segment: e.child_text("segmentId").unwrap_or_default(),
                    switch_uuid: e.child_text("switchUuid").unwrap_or_default(),
                });
            }
            _ => {}
        }
    }
    o.networks.retain(|n| moref_ok(&n.id));
    o
}

/// The VM's SR-IOV network adapters (`config.hardware.device`).
pub(crate) fn vm_sriov_of(list: &Element) -> Vec<VmSriovNic> {
    list.elements()
        .filter(|d| d.attr("type") == Some("VirtualSriovEthernetCard"))
        .map(|d| {
            let b = d.child("backing");
            let sb = d.child("sriovBacking");
            let fid = |n: &str| {
                sb.and_then(|x| x.child(n))
                    .and_then(|x| x.child_text("id"))
                    .unwrap_or_default()
            };
            VmSriovNic {
                key: int(d, "key"),
                label: d
                    .child("deviceInfo")
                    .and_then(|i| i.child_text("label"))
                    .unwrap_or_default(),
                mac: d.child_text("macAddress").unwrap_or_default(),
                network: b
                    .and_then(|b| {
                        b.child("port")
                            .and_then(|p| p.child_text("portgroupKey"))
                            .or_else(|| b.child_text("deviceName"))
                    })
                    .unwrap_or_default(),
                physical_function: fid("physicalFunctionBacking"),
                virtual_function: fid("virtualFunctionBacking"),
                guest_mtu_change: flag(d, "allowGuestOSMtuChange"),
            }
        })
        .collect()
}

/// The `device` of an SR-IOV adapter on `pf` connected to `net`, both from vCenter's answer.
fn sriov_nic_device(target: &Element, pf: &str, net: &NicNetwork, mtu: bool) -> Option<String> {
    let e = target.all("sriov").find(|e| {
        !flag(e, "virtualFunction")
            && e.child("pciDevice")
                .and_then(|d| d.child_text("id"))
                .as_deref()
                == Some(pf)
    })?;
    let d = e.child("pciDevice")?;
    let vendor: i32 = d.child_text("vendorId")?.trim().parse().ok()?;
    let system = e.child_text("systemId").unwrap_or_default();
    let backing = if net.kind != "standard" {
        format!(
            r#"<urn:backing xsi:type="urn:VirtualEthernetCardDistributedVirtualPortBackingInfo"><urn:port><urn:switchUuid>{}</urn:switchUuid><urn:portgroupKey>{}</urn:portgroupKey></urn:port></urn:backing>"#,
            escape(&net.switch_uuid),
            escape(&net.id)
        )
    } else {
        format!(
            r#"<urn:backing xsi:type="urn:VirtualEthernetCardNetworkBackingInfo"><urn:deviceName>{}</urn:deviceName><urn:network type="Network">{}</urn:network></urn:backing>"#,
            escape(&net.name),
            escape(&net.id)
        )
    };
    Some(format!(
        r#"<urn:device xsi:type="urn:VirtualSriovEthernetCard"><urn:key>-1</urn:key>{backing}<urn:connectable><urn:startConnected>true</urn:startConnected><urn:allowGuestControl>true</urn:allowGuestControl><urn:connected>true</urn:connected></urn:connectable><urn:addressType>generated</urn:addressType><urn:allowGuestOSMtuChange>{mtu}</urn:allowGuestOSMtuChange><urn:sriovBacking><urn:physicalFunctionBacking><urn:deviceName></urn:deviceName><urn:id>{}</urn:id><urn:deviceId>{}</urn:deviceId><urn:systemId>{}</urn:systemId><urn:vendorId>{vendor}</urn:vendorId></urn:physicalFunctionBacking></urn:sriovBacking></urn:device>"#,
        escape(pf),
        hex16(&d.child_text("deviceId")?),
        escape(&system)
    ))
}

impl Vsphere {
    /// The host's PCI devices and their passthrough state.
    pub async fn host_pci_devices(&self, s: &Session, host: &str) -> Result<Vec<HostPci>> {
        check("host", host)?;
        let got = self
            .properties_many(
                s,
                &[("HostSystem".to_owned(), host.to_owned())],
                &[(
                    "HostSystem",
                    &["hardware.pciDevice", "config.pciPassthruInfo"],
                )],
            )
            .await?;
        let o = got
            .first()
            .ok_or_else(|| Error::InvalidResponse("the host answered nothing".into()))?;
        Ok(host_pci_of(
            o.get("hardware.pciDevice"),
            o.get("config.pciPassthruInfo"),
        ))
    }

    /// Turns passthrough (and SR-IOV virtual functions) of a host device on or off.
    pub async fn set_host_passthrough(
        &self,
        s: &Session,
        host: &str,
        id: &str,
        change: &PassthroughChange,
    ) -> Result<()> {
        check("host", host)?;
        if !pci_id_ok(id) {
            return Err(bad("invalid PCI device id"));
        }
        let devices = self.host_pci_devices(s, host).await?;
        let d = devices
            .iter()
            .find(|d| d.id == id)
            .ok_or_else(|| Error::Api {
                status: StatusCode::NOT_FOUND,
                message: "no such PCI device on this host".into(),
            })?;
        if !d.capable && change.enabled {
            return Err(bad("this device can't be passed through"));
        }
        let config = passthru_config(id, change, d.sriov.as_ref())?;
        let sys = self
            .property(s, "HostSystem", host, "configManager.pciPassthruSystem")
            .await?
            .map(|e| e.text())
            .filter(|m| moref_ok(m))
            .ok_or_else(|| Error::Api {
                status: StatusCode::NOT_IMPLEMENTED,
                message: "this host offers no PCI passthrough settings".into(),
            })?;
        self.vim_call(
            s,
            &format!(
                r#"<urn:UpdatePassthruConfig><urn:_this type="HostPciPassthruSystem">{}</urn:_this>{config}</urn:UpdatePassthruConfig>"#,
                escape(&sys)
            ),
        )
        .await
        .map(|_| ())
    }

    /// `QueryConfigTarget` for the VM's host.
    async fn vm_config_target(&self, s: &Session, vm: &str) -> Result<Element> {
        let got = self
            .properties_many(
                s,
                &[("VirtualMachine".to_owned(), vm.to_owned())],
                &[("VirtualMachine", &["environmentBrowser", "runtime.host"])],
            )
            .await?;
        let o = got
            .first()
            .ok_or_else(|| Error::InvalidResponse("the VM answered nothing".into()))?;
        let eb = o
            .get("environmentBrowser")
            .map(Element::text)
            .filter(|m| moref_ok(m))
            .ok_or_else(|| Error::InvalidResponse("the VM has no environment browser".into()))?;
        let host = o
            .get("runtime.host")
            .map(Element::text)
            .filter(|m| moref_ok(m))
            .map(|h| format!(r#"<urn:host type="HostSystem">{}</urn:host>"#, escape(&h)))
            .unwrap_or_default();
        let root = self
            .vim_call(
                s,
                &format!(
                    r#"<urn:QueryConfigTarget><urn:_this type="EnvironmentBrowser">{}</urn:_this>{host}</urn:QueryConfigTarget>"#,
                    escape(&eb)
                ),
            )
            .await?;
        root.find("returnval")
            .cloned()
            .ok_or_else(|| Error::InvalidResponse("QueryConfigTarget answered nothing".into()))
    }

    /// The passthrough devices the VM can use on its host.
    pub async fn vm_pci_options(&self, s: &Session, vm: &str) -> Result<PciOptions> {
        check("VM", vm)?;
        Ok(options_of(&self.vm_config_target(s, vm).await?))
    }

    /// The VM's passthrough devices.
    pub async fn vm_pci_devices(&self, s: &Session, vm: &str) -> Result<Vec<VmPci>> {
        check("VM", vm)?;
        Ok(self
            .property(s, "VirtualMachine", vm, "config.hardware.device")
            .await?
            .map(|l| vm_pci_of(&l))
            .unwrap_or_default())
    }

    /// Adds a DirectPath or Dynamic DirectPath device vCenter offers for the VM's host, and
    /// reserves all the VM's memory (passthrough needs it).
    pub async fn add_vm_pci(&self, s: &Session, vm: &str, how: &AddPci) -> Result<String> {
        check("VM", vm)?;
        let target = self.vm_config_target(s, vm).await?;
        let device = match how {
            AddPci::Directpath { id } => {
                if !pci_id_ok(id) {
                    return Err(bad("invalid PCI device id"));
                }
                if self
                    .vm_pci_devices(s, vm)
                    .await?
                    .iter()
                    .any(|d| d.kind == "directpath" && d.device == *id)
                {
                    return Err(Error::Api {
                        status: StatusCode::CONFLICT,
                        message: "the VM already has this device".into(),
                    });
                }
                directpath_device(&target, id).ok_or_else(|| {
                    bad("the VM's host offers no such device for passthrough (is passthrough on and active?)")
                })?
            }
            AddPci::Dynamic {
                vendor_id,
                device_id,
            } => dynamic_device(&options_of(&target), *vendor_id, *device_id)
                .ok_or_else(|| bad("no host offers this device model for Dynamic DirectPath"))?,
        };
        self.device_change(
            s,
            vm,
            &format!("<urn:operation>add</urn:operation>{device}"),
            "<urn:memoryReservationLockedToMax>true</urn:memoryReservationLockedToMax>",
        )
        .await
    }

    /// Removes a passthrough device (`key` from [`Self::vm_pci_devices`]).
    pub async fn remove_vm_pci(&self, s: &Session, vm: &str, key: i64) -> Result<String> {
        check("VM", vm)?;
        if !self
            .vm_pci_devices(s, vm)
            .await?
            .iter()
            .any(|d| d.key == key)
        {
            return Err(Error::Api {
                status: StatusCode::NOT_FOUND,
                message: format!("device {key} not found"),
            });
        }
        self.device_change(
            s,
            vm,
            &format!(
                r#"<urn:operation>remove</urn:operation><urn:device xsi:type="urn:VirtualPCIPassthrough"><urn:key>{key}</urn:key></urn:device>"#
            ),
            "",
        )
        .await
    }

    /// The physical functions and port groups an SR-IOV adapter of the VM can use.
    pub async fn vm_sriov_options(&self, s: &Session, vm: &str) -> Result<SriovOptions> {
        check("VM", vm)?;
        Ok(sriov_options_of(&self.vm_config_target(s, vm).await?))
    }

    /// The VM's SR-IOV network adapters.
    pub async fn vm_sriov_nics(&self, s: &Session, vm: &str) -> Result<Vec<VmSriovNic>> {
        check("VM", vm)?;
        Ok(self
            .property(s, "VirtualMachine", vm, "config.hardware.device")
            .await?
            .map(|l| vm_sriov_of(&l))
            .unwrap_or_default())
    }

    /// Adds an SR-IOV network adapter on a physical function and port group vCenter offers
    /// for the VM's host, and reserves all the VM's memory (SR-IOV needs it).
    pub async fn add_vm_sriov_nic(
        &self,
        s: &Session,
        vm: &str,
        nic: &AddSriovNic,
    ) -> Result<String> {
        check("VM", vm)?;
        if !pci_id_ok(&nic.physical_function) {
            return Err(bad("invalid physical function id"));
        }
        if !moref_ok(&nic.network) {
            return Err(bad("invalid port group"));
        }
        let target = self.vm_config_target(s, vm).await?;
        let o = sriov_options_of(&target);
        let net = o
            .networks
            .iter()
            .find(|n| n.id == nic.network)
            .ok_or_else(|| bad("the VM's host has no such port group"))?;
        let device = sriov_nic_device(&target, &nic.physical_function, net, nic.guest_mtu_change)
            .ok_or_else(|| {
            bad("the VM's host offers no such SR-IOV physical function (is SR-IOV on and active?)")
        })?;
        self.device_change(
            s,
            vm,
            &format!("<urn:operation>add</urn:operation>{device}"),
            "<urn:memoryReservationLockedToMax>true</urn:memoryReservationLockedToMax>",
        )
        .await
    }

    /// Removes an SR-IOV network adapter (`key` from [`Self::vm_sriov_nics`]).
    pub async fn remove_vm_sriov_nic(&self, s: &Session, vm: &str, key: i64) -> Result<String> {
        check("VM", vm)?;
        if !self
            .vm_sriov_nics(s, vm)
            .await?
            .iter()
            .any(|d| d.key == key)
        {
            return Err(Error::Api {
                status: StatusCode::NOT_FOUND,
                message: format!("network adapter {key} not found"),
            });
        }
        self.device_change(
            s,
            vm,
            &format!(
                r#"<urn:operation>remove</urn:operation><urn:device xsi:type="urn:VirtualSriovEthernetCard"><urn:key>{key}</urn:key></urn:device>"#
            ),
            "",
        )
        .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::xml::parse;

    #[test]
    fn sriov_options_and_nics() {
        let t = parse(r#"<returnval><sriov><name>E810</name><pciDevice><id>0000:5e:00.0</id><vendorId>-32634</vendorId><vendorName>Intel</vendorName><deviceId>5515</deviceId><deviceName>E810</deviceName></pciDevice><systemId>sys-1</systemId><virtualFunction>false</virtualFunction><pnic>vmnic2</pnic></sriov><sriov><pciDevice><id>0000:5e:01.0</id><vendorId>1</vendorId><deviceId>1</deviceId></pciDevice><systemId>sys-1</systemId><virtualFunction>true</virtualFunction></sriov><network><name>VM Network</name><network><network type="Network">network-12</network><name>VM Network</name><accessible>true</accessible></network></network><network><network><network type="OpaqueNetwork">x</network><name>seg</name></network></network><distributedVirtualPortgroup><switchName>vds01</switchName><switchUuid>50 1a</switchUuid><portgroupName>app</portgroupName><portgroupKey>dvportgroup-43</portgroupKey><uplinkPortgroup>false</uplinkPortgroup></distributedVirtualPortgroup><distributedVirtualPortgroup><switchName>vds02</switchName><switchUuid>50 2b</switchUuid><portgroupName>app-seg</portgroupName><portgroupKey>dvportgroup-77</portgroupKey><uplinkPortgroup>false</uplinkPortgroup><backingType>nsx</backingType><logicalSwitchUuid>ls-1</logicalSwitchUuid><segmentId>/infra/segments/app-seg</segmentId></distributedVirtualPortgroup><distributedVirtualPortgroup><portgroupName>up</portgroupName><portgroupKey>dvportgroup-44</portgroupKey><uplinkPortgroup>true</uplinkPortgroup></distributedVirtualPortgroup></returnval>"#).unwrap();
        let o = sriov_options_of(&t);
        assert_eq!(o.functions.len(), 1);
        assert_eq!(o.functions[0].pnic, "vmnic2");
        let ids: Vec<_> = o.networks.iter().map(|n| n.id.as_str()).collect();
        assert_eq!(ids, ["network-12", "dvportgroup-43", "dvportgroup-77"]);
        assert_eq!(o.networks[2].kind, "nsx");
        assert_eq!(o.networks[2].segment, "/infra/segments/app-seg");
        let nsx = sriov_nic_device(&t, "0000:5e:00.0", &o.networks[2], false).unwrap();
        assert!(nsx.contains("<urn:switchUuid>50 2b</urn:switchUuid><urn:portgroupKey>dvportgroup-77</urn:portgroupKey>"));
        let dev = sriov_nic_device(&t, "0000:5e:00.0", &o.networks[1], true).unwrap();
        assert!(dev.contains("<urn:switchUuid>50 1a</urn:switchUuid><urn:portgroupKey>dvportgroup-43</urn:portgroupKey>"));
        assert!(dev.contains("<urn:id>0000:5e:00.0</urn:id><urn:deviceId>158b</urn:deviceId><urn:systemId>sys-1</urn:systemId><urn:vendorId>-32634</urn:vendorId>"));
        assert!(dev.contains("<urn:allowGuestOSMtuChange>true</urn:allowGuestOSMtuChange>"));
        let std = sriov_nic_device(&t, "0000:5e:00.0", &o.networks[0], false).unwrap();
        assert!(std.contains(r#"<urn:network type="Network">network-12</urn:network>"#));
        assert!(sriov_nic_device(&t, "0000:5e:01.0", &o.networks[0], false).is_none());
        let l = parse(r#"<val><VirtualDevice xsi:type="VirtualSriovEthernetCard"><key>4001</key><deviceInfo><label>SR-IOV network adapter 1</label></deviceInfo><backing xsi:type="VirtualEthernetCardDistributedVirtualPortBackingInfo"><port><switchUuid>u</switchUuid><portgroupKey>dvportgroup-43</portgroupKey></port></backing><macAddress>00:50:56:aa:bb:cc</macAddress><allowGuestOSMtuChange>true</allowGuestOSMtuChange><sriovBacking><physicalFunctionBacking><id>0000:5e:00.0</id></physicalFunctionBacking><virtualFunctionBacking><id>0000:5e:01.2</id></virtualFunctionBacking></sriovBacking></VirtualDevice><VirtualDevice xsi:type="VirtualVmxnet3"><key>4000</key></VirtualDevice></val>"#).unwrap();
        let n = vm_sriov_of(&l);
        assert_eq!(n.len(), 1);
        assert_eq!(
            (
                n[0].key,
                n[0].network.as_str(),
                n[0].virtual_function.as_str()
            ),
            (4001, "dvportgroup-43", "0000:5e:01.2")
        );
        assert!(n[0].guest_mtu_change);
    }

    #[test]
    fn pci_ids() {
        assert!(pci_id_ok("0000:3b:00.0"));
        assert!(!pci_id_ok("0000:3b:00"));
        assert!(!pci_id_ok("0000:3b:00.0<"));
        assert!(!pci_id_ok("zzzz:3b:00.0"));
        assert_eq!(hex16("-30175"), "8a21");
        assert_eq!(hex16("4318"), "10de");
    }

    #[test]
    fn reads_host_devices() {
        let devs = parse(r#"<val><HostPciDevice><id>0000:3b:00.0</id><vendorId>4318</vendorId><vendorName>NVIDIA</vendorName><deviceId>8368</deviceId><deviceName>A100</deviceName></HostPciDevice><HostPciDevice><id>0000:5e:00.0</id><vendorId>-32634</vendorId><vendorName>Intel</vendorName><deviceId>5515</deviceId><deviceName>E810</deviceName></HostPciDevice></val>"#).unwrap();
        let info = parse(r#"<val><HostPciPassthruInfo xsi:type="HostPciPassthruInfo"><id>0000:3b:00.0</id><dependentDevice>0000:3b:00.0</dependentDevice><passthruEnabled>true</passthruEnabled><passthruCapable>true</passthruCapable><passthruActive>false</passthruActive></HostPciPassthruInfo><HostPciPassthruInfo xsi:type="HostSriovInfo"><id>0000:5e:00.0</id><dependentDevice>0000:5e:00.1</dependentDevice><passthruEnabled>false</passthruEnabled><passthruCapable>true</passthruCapable><passthruActive>false</passthruActive><sriovEnabled>true</sriovEnabled><sriovCapable>true</sriovCapable><sriovActive>true</sriovActive><numVirtualFunctionRequested>8</numVirtualFunctionRequested><numVirtualFunction>8</numVirtualFunction><maxVirtualFunctionSupported>64</maxVirtualFunctionSupported></HostPciPassthruInfo></val>"#).unwrap();
        let h = host_pci_of(Some(&devs), Some(&info));
        assert_eq!(h[0].ids, "10de:20b0");
        assert!(h[0].enabled && !h[0].active && h[0].dependent.is_empty());
        assert_eq!(h[1].ids, "8086:158b");
        assert_eq!(h[1].dependent, "0000:5e:00.1");
        assert_eq!(h[1].sriov.as_ref().unwrap().max, 64);
    }

    #[test]
    fn passthru_configs() {
        let on = PassthroughChange {
            enabled: true,
            virtual_functions: None,
        };
        assert!(passthru_config("0000:3b:00.0", &on, None).unwrap().contains(r#"xsi:type="urn:HostPciPassthruConfig"><urn:id>0000:3b:00.0</urn:id><urn:passthruEnabled>true<"#));
        let vf = PassthroughChange {
            enabled: false,
            virtual_functions: Some(16),
        };
        assert!(passthru_config("x", &vf, None).is_err());
        let s = Sriov {
            capable: true,
            enabled: false,
            active: false,
            virtual_functions: 0,
            requested: 0,
            max: 8,
        };
        assert!(passthru_config("x", &vf, Some(&s)).is_err());
        let vf = PassthroughChange {
            enabled: false,
            virtual_functions: Some(4),
        };
        assert!(passthru_config("x", &vf, Some(&s)).unwrap().ends_with("<urn:sriovEnabled>true</urn:sriovEnabled><urn:numVirtualFunction>4</urn:numVirtualFunction></urn:config>"));
    }

    #[test]
    fn options_and_devices() {
        let t = parse(r#"<returnval><numCpus>8</numCpus><pciPassthrough xsi:type="VirtualMachinePciPassthroughInfo"><name>A100</name><pciDevice><id>0000:3b:00.0</id><vendorId>4318</vendorId><vendorName>NVIDIA</vendorName><deviceId>-30175</deviceId><deviceName>A100</deviceName></pciDevice><systemId>5f1a-sys</systemId></pciPassthrough><pciPassthrough xsi:type="VirtualMachineSriovInfo"><pciDevice><id>0000:5e:00.0</id><vendorId>1</vendorId><deviceId>1</deviceId></pciDevice><systemId>x</systemId></pciPassthrough><dynamicPassthrough><vendorName>NVIDIA</vendorName><deviceName>A100</deviceName><customLabel>ai</customLabel><vendorId>4318</vendorId><deviceId>8368</deviceId></dynamicPassthrough></returnval>"#).unwrap();
        let o = options_of(&t);
        assert_eq!(o.direct.len(), 1);
        assert_eq!(o.dynamic[0].label, "ai");
        let d = directpath_device(&t, "0000:3b:00.0").unwrap();
        assert!(d.contains("<urn:id>0000:3b:00.0</urn:id><urn:deviceId>8a21</urn:deviceId><urn:systemId>5f1a-sys</urn:systemId><urn:vendorId>4318</urn:vendorId>"));
        assert!(directpath_device(&t, "0000:5e:00.0").is_none());
        assert!(
            dynamic_device(&o, 4318, 8368)
                .unwrap()
                .contains("<urn:customLabel>ai</urn:customLabel>")
        );
        assert!(dynamic_device(&o, 1, 1).is_none());
        let list = parse(r#"<val><VirtualDevice xsi:type="VirtualPCIPassthrough"><key>13000</key><deviceInfo><label>PCI device 0</label></deviceInfo><backing xsi:type="VirtualPCIPassthroughDeviceBackingInfo"><deviceName></deviceName><id>0000:3b:00.0</id><deviceId>8a21</deviceId><systemId>s</systemId><vendorId>4318</vendorId></backing></VirtualDevice><VirtualDevice xsi:type="VirtualPCIPassthrough"><key>13001</key><backing xsi:type="VirtualPCIPassthroughDynamicBackingInfo"><deviceName></deviceName><allowedDevice><vendorId>4318</vendorId><deviceId>8368</deviceId></allowedDevice><customLabel>ai</customLabel></backing></VirtualDevice><VirtualDevice xsi:type="VirtualPCIPassthrough"><key>13002</key><backing xsi:type="VirtualPCIPassthroughVmiopBackingInfo"><vgpu>grid</vgpu></backing></VirtualDevice></val>"#).unwrap();
        let v = vm_pci_of(&list);
        assert_eq!(v.len(), 2);
        assert_eq!(
            (v[0].kind.as_str(), v[0].device.as_str()),
            ("directpath", "0000:3b:00.0")
        );
        assert_eq!(v[1].allowed, vec!["10de:20b0".to_owned()]);
    }
}
