//! VM devices and protection through vim25: console screenshot (`CreateScreenshot_Task`, the
//! PNG read back through the datastore HTTP access and deleted), Fault Tolerance
//! (`CreateSecondaryVMEx_Task`, `TurnOffFaultToleranceForVM_Task`), USB 3 controllers and NVIDIA
//! vGPU devices (`ReconfigVM_Task` device changes; vGPU profiles from the host's
//! `config.sharedPassthruGpuTypes`).

use reqwest::StatusCode;
use serde::Serialize;

use crate::{
    Error, Result, Session, Vsphere,
    soap::escape,
    vim::{bad, check, moref_ok},
    xml::Element,
};

/// Largest screenshot read back.
const MAX_SCREENSHOT: usize = 16 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct VmDevices {
    /// `runtime.faultToleranceState`: notConfigured, disabled, enabled, needSecondary,
    /// starting, running.
    pub fault_tolerance: String,
    pub usb: Vec<Device>,
    pub vgpus: Vec<Device>,
    /// vGPU profiles the VM's host offers.
    pub gpu_profiles: Vec<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Device {
    pub key: i64,
    pub label: String,
    /// USB: `usb3` or `usb2`; vGPU: the profile.
    pub kind: String,
}

/// A vGPU profile name as NVIDIA and vCenter write them (`grid_a100-4c`).
pub fn gpu_profile_ok(p: &str) -> bool {
    (1..=64).contains(&p.len())
        && p.chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.'))
}

pub(crate) fn devices_of(list: &Element) -> (Vec<Device>, Vec<Device>) {
    let mut usb = vec![];
    let mut vgpus = vec![];
    for d in list.elements() {
        let key = d
            .child_text("key")
            .and_then(|k| k.parse().ok())
            .unwrap_or_default();
        let label = d
            .child("deviceInfo")
            .and_then(|i| i.child_text("label"))
            .unwrap_or_default();
        match d.attr("type") {
            Some("VirtualUSBXHCIController") => usb.push(Device {
                key,
                label,
                kind: "usb3".into(),
            }),
            Some("VirtualUSBController") => usb.push(Device {
                key,
                label,
                kind: "usb2".into(),
            }),
            Some("VirtualPCIPassthrough") => {
                if let Some(b) = d
                    .child("backing")
                    .filter(|b| b.attr("type") == Some("VirtualPCIPassthroughVmiopBackingInfo"))
                {
                    vgpus.push(Device {
                        key,
                        label,
                        kind: b.child_text("vgpu").unwrap_or_default(),
                    });
                }
            }
            _ => {}
        }
    }
    (usb, vgpus)
}

/// `[datastore] folder/file.png` → (`datastore`, `folder/file.png`).
pub(crate) fn split_ds_path(p: &str) -> Option<(&str, &str)> {
    let rest = p.strip_prefix('[')?;
    let (ds, path) = rest.split_once("] ")?;
    (!ds.is_empty() && !path.is_empty()).then_some((ds, path))
}

/// Longest wait for a console screenshot to download.
const SCREENSHOT_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(60);

/// A screenshot path vCenter may answer for a VM whose configuration file is `vmx`
/// (`[ds] folder/vm.vmx`): a `.png` file directly in that folder, on that datastore.
pub(crate) fn screenshot_path_ok(vmx: &str, ds: &str, file: &str) -> bool {
    let Some((vmx_ds, vmx_file)) = split_ds_path(vmx) else {
        return false;
    };
    let Some((folder, _)) = vmx_file.rsplit_once('/') else {
        return false;
    };
    let Some((file_folder, name)) = file.rsplit_once('/') else {
        return false;
    };
    ds == vmx_ds
        && file_folder == folder
        && !name.is_empty()
        && name.to_ascii_lowercase().ends_with(".png")
        && crate::vim::datastore_path_ok(file)
}

impl Vsphere {
    pub async fn vm_devices(&self, s: &Session, vm: &str) -> Result<VmDevices> {
        check("VM", vm)?;
        let objs = [("VirtualMachine".to_owned(), vm.to_owned())];
        let got = self
            .properties_many(
                s,
                &objs,
                &[(
                    "VirtualMachine",
                    &[
                        "config.hardware.device",
                        "runtime.faultToleranceState",
                        "runtime.host",
                    ],
                )],
            )
            .await?;
        let o = got.first().ok_or_else(|| Error::Api {
            status: StatusCode::NOT_FOUND,
            message: format!("VM {vm} not found"),
        })?;
        let (usb, vgpus) = o
            .get("config.hardware.device")
            .map(devices_of)
            .unwrap_or_default();
        let mut gpu_profiles = vec![];
        if let Some(h) = o
            .get("runtime.host")
            .map(Element::text)
            .filter(|h| moref_ok(h))
            && let Some(v) = self
                .property(s, "HostSystem", &h, "config.sharedPassthruGpuTypes")
                .await?
        {
            gpu_profiles = v
                .elements()
                .map(Element::text)
                .filter(|p| gpu_profile_ok(p))
                .collect();
        }
        Ok(VmDevices {
            fault_tolerance: o
                .get("runtime.faultToleranceState")
                .map(Element::text)
                .unwrap_or_default(),
            usb,
            vgpus,
            gpu_profiles,
        })
    }

    pub(crate) async fn device_change(
        &self,
        s: &Session,
        vm: &str,
        change: &str,
        extra: &str,
    ) -> Result<String> {
        self.task_call(
            s,
            "ReconfigVM_Task",
            "VirtualMachine",
            vm,
            &format!("<urn:spec><urn:deviceChange>{change}</urn:deviceChange>{extra}</urn:spec>"),
        )
        .await
    }

    /// Adds a USB 3 (xHCI) controller; a VM has at most one.
    pub async fn add_usb_controller(&self, s: &Session, vm: &str) -> Result<String> {
        check("VM", vm)?;
        if self
            .vm_devices(s, vm)
            .await?
            .usb
            .iter()
            .any(|d| d.kind == "usb3")
        {
            return Err(Error::Api {
                status: StatusCode::CONFLICT,
                message: "the VM already has a USB 3 controller".into(),
            });
        }
        self.device_change(
            s,
            vm,
            r#"<urn:operation>add</urn:operation><urn:device xsi:type="urn:VirtualUSBXHCIController"><urn:key>-1</urn:key><urn:autoConnectDevices>false</urn:autoConnectDevices></urn:device>"#,
            "",
        )
        .await
    }

    /// Adds a vGPU with `profile`, one the host offers. vGPUs need all VM memory reserved,
    /// which the same change turns on.
    pub async fn add_vgpu(&self, s: &Session, vm: &str, profile: &str) -> Result<String> {
        check("VM", vm)?;
        if !gpu_profile_ok(profile) {
            return Err(bad("invalid vGPU profile"));
        }
        if !self
            .vm_devices(s, vm)
            .await?
            .gpu_profiles
            .iter()
            .any(|p| p == profile)
        {
            return Err(bad("the VM's host doesn't offer this vGPU profile"));
        }
        self.device_change(
            s,
            vm,
            &format!(
                r#"<urn:operation>add</urn:operation><urn:device xsi:type="urn:VirtualPCIPassthrough"><urn:key>-1</urn:key><urn:backing xsi:type="urn:VirtualPCIPassthroughVmiopBackingInfo"><urn:vgpu>{}</urn:vgpu></urn:backing></urn:device>"#,
                escape(profile)
            ),
            "<urn:memoryReservationLockedToMax>true</urn:memoryReservationLockedToMax>",
        )
        .await
    }

    /// Removes a USB controller or vGPU (`key` from [`Self::vm_devices`]).
    pub async fn remove_device(&self, s: &Session, vm: &str, key: i64) -> Result<String> {
        check("VM", vm)?;
        let d = self.vm_devices(s, vm).await?;
        let Some(dev) = d.usb.iter().chain(&d.vgpus).find(|x| x.key == key) else {
            return Err(Error::Api {
                status: StatusCode::NOT_FOUND,
                message: format!("device {key} not found"),
            });
        };
        let ty = match dev.kind.as_str() {
            "usb3" => "VirtualUSBXHCIController",
            "usb2" => "VirtualUSBController",
            _ => "VirtualPCIPassthrough",
        };
        self.device_change(
            s,
            vm,
            &format!(
                r#"<urn:operation>remove</urn:operation><urn:device xsi:type="urn:{ty}"><urn:key>{key}</urn:key></urn:device>"#
            ),
            "",
        )
        .await
    }

    /// Turns Fault Tolerance on: vCenter places the secondary VM.
    pub async fn turn_on_ft(&self, s: &Session, vm: &str) -> Result<String> {
        check("VM", vm)?;
        self.task_call(s, "CreateSecondaryVMEx_Task", "VirtualMachine", vm, "")
            .await
    }

    /// Turns Fault Tolerance off: the secondary VM is deleted.
    pub async fn turn_off_ft(&self, s: &Session, vm: &str) -> Result<String> {
        check("VM", vm)?;
        self.task_call(
            s,
            "TurnOffFaultToleranceForVM_Task",
            "VirtualMachine",
            vm,
            "",
        )
        .await
    }

    /// A PNG of the VM's console: vCenter writes it next to the VM's files, Rassvet reads it
    /// back and deletes it.
    pub async fn vm_screenshot(&self, s: &Session, vm: &str) -> Result<Vec<u8>> {
        check("VM", vm)?;
        let task = self
            .task_call(s, "CreateScreenshot_Task", "VirtualMachine", vm, "")
            .await?;
        let path = self
            .task_result(s, &task)
            .await?
            .map(|r| r.text())
            .ok_or_else(|| {
                Error::InvalidResponse("CreateScreenshot_Task answered no file".into())
            })?;
        // Only a PNG in the VM's own folder is read and deleted: a wrong answer must never
        // make Rassvet delete another file or folder of the datastore.
        let vmx = self
            .property(s, "VirtualMachine", vm, "config.files.vmPathName")
            .await?
            .map(|v| v.text())
            .unwrap_or_default();
        let (ds_name, file) = split_ds_path(&path)
            .filter(|(ds, file)| screenshot_path_ok(&vmx, ds, file))
            .ok_or_else(|| Error::InvalidResponse(format!("unexpected screenshot path {path}")))?;
        let datastores = self
            .property(s, "VirtualMachine", vm, "datastore")
            .await?
            .map(|v| v.elements().map(Element::text).collect::<Vec<_>>())
            .unwrap_or_default();
        let mut found = None;
        for d in datastores.iter().filter(|d| moref_ok(d)) {
            let name = self
                .property(s, "Datastore", d, "name")
                .await?
                .map(|n| n.text());
            if name.as_deref() == Some(ds_name) {
                found = Some(d.clone());
                break;
            }
        }
        let ds = found.ok_or_else(|| {
            Error::InvalidResponse(format!("screenshot datastore {ds_name} is not the VM's"))
        })?;
        let resp = self
            .download_datastore_file_within(s, &ds, file, SCREENSHOT_TIMEOUT)
            .await?;
        let png = crate::error::read_bytes(resp, MAX_SCREENSHOT).await?;
        if !png.starts_with(b"\x89PNG\r\n\x1a\n") {
            return Err(Error::InvalidResponse("the screenshot is not a PNG".into()));
        }
        // Read and checked: the file is not needed any more.
        let _ = self.delete_datastore_file(s, &ds, file).await;
        Ok(png)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::xml;

    #[test]
    fn screenshot_paths() {
        let vmx = "[ds1] web-01/web-01.vmx";
        assert!(screenshot_path_ok(vmx, "ds1", "web-01/web-01-1.png"));
        assert!(!screenshot_path_ok(vmx, "ds1", "web-01"));
        assert!(!screenshot_path_ok(vmx, "ds1", "web-01/web-01-flat.vmdk"));
        assert!(!screenshot_path_ok(vmx, "ds2", "web-01/web-01-1.png"));
        assert!(!screenshot_path_ok(vmx, "ds1", "db-01/x.png"));
        assert!(!screenshot_path_ok(vmx, "ds1", "web-01/../x.png"));
        assert!(!screenshot_path_ok("", "ds1", "web-01/x.png"));
    }

    #[test]
    fn reads_devices_and_paths() {
        let v = xml::parse(r#"<val xsi:type="ArrayOfVirtualDevice"><VirtualDevice xsi:type="VirtualUSBXHCIController"><key>14000</key><deviceInfo><label>USB xHCI controller </label></deviceInfo></VirtualDevice><VirtualDevice xsi:type="VirtualPCIPassthrough"><key>13000</key><deviceInfo><label>PCI device 0</label></deviceInfo><backing xsi:type="VirtualPCIPassthroughVmiopBackingInfo"><vgpu>grid_a100-4c</vgpu></backing></VirtualDevice><VirtualDevice xsi:type="VirtualPCIPassthrough"><key>13001</key><backing xsi:type="VirtualPCIPassthroughDeviceBackingInfo"><id>0000:3b:00.0</id></backing></VirtualDevice><VirtualDevice xsi:type="VirtualDisk"><key>2000</key></VirtualDevice></val>"#).unwrap();
        let (usb, vgpus) = devices_of(&v);
        assert_eq!(usb.len(), 1);
        assert_eq!(usb[0].key, 14000);
        assert_eq!(usb[0].kind, "usb3");
        assert_eq!(vgpus.len(), 1);
        assert_eq!(vgpus[0].kind, "grid_a100-4c");

        assert_eq!(
            split_ds_path("[ds-01] web-01/web-01-1.png"),
            Some(("ds-01", "web-01/web-01-1.png"))
        );
        assert_eq!(split_ds_path("ds-01/web.png"), None);
        assert!(gpu_profile_ok("grid_a100-4c"));
        assert!(!gpu_profile_ok("a<b"));
    }
}
