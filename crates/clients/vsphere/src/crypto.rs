//! Key providers and VM encryption (vim25 `CryptoManagerKmip`, `ReconfigVM_Task`).
//!
//! - Key providers: `ListKmipServers` (standard, native and Trust Authority providers, which one
//!   is the default, whether a native provider was backed up), `MarkDefault`. Native providers
//!   are created, deleted and exported through the REST API (`vcenter/crypto-manager/kms/providers`).
//! - A VM's encryption: `config.keyId` (VM files) and each disk's `backing.keyId`, its vTPM.
//! - Encrypt: a key from `GenerateKey` (the chosen provider, else the default) in a
//!   `CryptoSpecEncrypt`; with an encryption storage policy, the VM home and each disk also get
//!   that policy and are encrypted with the same key. Decrypt: `CryptoSpecDecrypt` for the VM
//!   and each encrypted disk, which go back to the datastore's default policy.
//! - vTPM: add a `VirtualTPM` (EFI firmware; a VM not yet encrypted gets its files encrypted in
//!   the same change, as vCenter requires), remove it.

use reqwest::StatusCode;
use serde::Serialize;

use crate::error::{Error, Result};
use crate::soap::escape;
use crate::vim::{bad, check, moref_ok};
use crate::xml::Element;
use crate::{Session, Vsphere};

/// A key provider vCenter knows.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct KeyProvider {
    pub id: String,
    /// `vCenter` (standard KMIP), `nativeProvider`, `trustAuthority` or `unknown`.
    pub kind: String,
    pub default: bool,
    /// Native providers: whether it was backed up (exported) since it was created.
    pub has_backup: Option<bool>,
    pub tpm_required: Option<bool>,
    /// KMIP servers of a standard provider, as `name (address:port)`.
    pub servers: Vec<String>,
}

/// A disk and whether it is encrypted.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct DiskCrypto {
    pub key: i64,
    pub label: String,
    pub encrypted: bool,
}

/// A VM's encryption and vTPM.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct VmEncryption {
    /// The VM files are encrypted (`config.keyId` is set).
    pub encrypted: bool,
    /// Key provider of the VM's key.
    pub key_provider: Option<String>,
    pub disks: Vec<DiskCrypto>,
    /// Device key of the vTPM, if the VM has one.
    pub vtpm: Option<i64>,
    /// `efi` or `bios`: a vTPM needs EFI.
    pub firmware: String,
    pub has_snapshots: bool,
}

/// A key provider id vCenter accepts: 1 to 80 letters, digits, spaces or `-_.`.
pub fn provider_id_ok(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 80
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, ' ' | '-' | '_' | '.'))
        && id.trim() == id
}

fn providers_of(root: &Element) -> Vec<KeyProvider> {
    root.find("ListKmipServersResponse")
        .map(|r| {
            r.elements()
                .filter(|e| e.name == "returnval")
                .filter_map(|c| {
                    let id = c.child("clusterId")?.child_text("id")?;
                    let flag = |n: &str| c.child_text(n).map(|v| v.trim() == "true");
                    Some(KeyProvider {
                        id,
                        kind: c
                            .child_text("managementType")
                            .unwrap_or_else(|| "vCenter".into()),
                        default: flag("useAsDefault").unwrap_or(false),
                        has_backup: flag("hasBackup"),
                        tpm_required: flag("tpmRequired"),
                        servers: c
                            .elements()
                            .filter(|e| e.name == "servers")
                            .filter_map(|sv| sv.child("info"))
                            .map(|i| {
                                format!(
                                    "{} ({}:{})",
                                    i.child_text("name").unwrap_or_default(),
                                    i.child_text("address").unwrap_or_default(),
                                    i.child_text("port").unwrap_or_default()
                                )
                            })
                            .collect(),
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

/// The key provider of a `CryptoKeyId` element.
fn provider_of(key: &Element) -> Option<String> {
    key.child("providerId").and_then(|p| p.child_text("id"))
}

fn disks_of(devices: &Element) -> Vec<DiskCrypto> {
    devices
        .elements()
        .filter(|d| d.attr("type") == Some("VirtualDisk"))
        .filter_map(|d| {
            Some(DiskCrypto {
                key: d.child_text("key")?.trim().parse().ok()?,
                label: d
                    .child("deviceInfo")
                    .and_then(|i| i.child_text("label"))
                    .unwrap_or_default(),
                encrypted: d.child("backing").and_then(|b| b.child("keyId")).is_some(),
            })
        })
        .collect()
}

fn vtpm_of(devices: &Element) -> Option<i64> {
    devices
        .elements()
        .find(|d| d.attr("type") == Some("VirtualTPM"))
        .and_then(|d| d.child_text("key"))
        .and_then(|k| k.trim().parse().ok())
}

/// `<urn:crypto>` with a new key.
fn encrypt_spec(tag: &str, key_id: &str, provider: &str) -> String {
    format!(
        r#"<urn:{tag} xsi:type="urn:CryptoSpecEncrypt"><urn:cryptoKeyId><urn:keyId>{}</urn:keyId><urn:providerId><urn:id>{}</urn:id></urn:providerId></urn:cryptoKeyId></urn:{tag}>"#,
        escape(key_id),
        escape(provider)
    )
}

/// The `deviceChange` editing a disk (read from `config.hardware.device`): its policy and
/// backing crypto change, the rest stays.
fn disk_edit(disk: &Element, profile: &str, crypto: &str) -> String {
    let mut device = disk.clone();
    device.name = "device".into();
    device.attrs = vec![("xsi:type".into(), "VirtualDisk".into())];
    let mut dev = String::new();
    device.write(&mut dev);
    format!(
        r#"<urn:deviceChange><urn:operation>edit</urn:operation><device xmlns="urn:vim25"{}{profile}<urn:backing>{crypto}</urn:backing></urn:deviceChange>"#,
        &dev["<device".len()..]
    )
}

fn conflict(message: &str) -> Error {
    Error::Api {
        status: StatusCode::CONFLICT,
        message: message.into(),
    }
}

/// Largest native key provider backup Rassvet passes on (they are a few KB).
const MAX_BACKUP: usize = 1024 * 1024;

/// Whether `url` (from vCenter's export answer) is on the vCenter at `base`: same scheme, host
/// and port. The download carries a token, so it must never go anywhere else.
pub(crate) fn same_origin(base: &str, url: &str) -> bool {
    match (reqwest::Url::parse(base), reqwest::Url::parse(url)) {
        (Ok(b), Ok(u)) => {
            b.scheme() == u.scheme()
                && b.host_str().map(str::to_ascii_lowercase)
                    == u.host_str().map(str::to_ascii_lowercase)
                && b.port_or_known_default() == u.port_or_known_default()
                && u.username().is_empty()
                && u.password().is_none()
        }
        _ => false,
    }
}

impl Vsphere {
    /// Exports (backs up) a native key provider, encrypted with `password`: the PKCS#12 file
    /// vCenter makes (`crypto-manager/kms/providers?action=export`, then its download URL).
    pub async fn export_key_provider(
        &self,
        s: &Session,
        provider: &str,
        password: &str,
    ) -> Result<Vec<u8>> {
        if !provider_id_ok(provider) {
            return Err(bad("invalid key provider"));
        }
        if password.chars().count() < 8 || password.len() > 256 {
            return Err(bad("the backup password must have 8 to 256 characters"));
        }
        let (_, v) = self
            .send(
                s,
                reqwest::Method::POST,
                "/api/vcenter/crypto-manager/kms/providers?action=export",
                Some(serde_json::json!({ "provider": provider, "password": password })),
            )
            .await?;
        let loc = v.get("location").ok_or_else(|| {
            Error::InvalidResponse("the export answered no download location".into())
        })?;
        let url = loc.get("url").and_then(|u| u.as_str()).unwrap_or_default();
        let token = loc
            .get("download_token")
            .and_then(|t| t.get("token"))
            .and_then(|t| t.as_str())
            .unwrap_or_default();
        if token.is_empty() || !same_origin(&self.base, url) {
            return Err(Error::InvalidResponse(
                "the export answered a download location outside this vCenter".into(),
            ));
        }
        let resp = self
            .http
            .get(url)
            .bearer_auth(token)
            .timeout(std::time::Duration::from_secs(60))
            .send()
            .await?;
        let resp = crate::error::check(resp).await?;
        let file = crate::error::read_bytes(resp, MAX_BACKUP).await?;
        if file.is_empty() {
            return Err(Error::InvalidResponse("the backup is empty".into()));
        }
        Ok(file)
    }

    pub(crate) fn crypto_manager(&self, s: &Session) -> Result<String> {
        self.vim(s)?
            .crypto_manager
            .clone()
            .filter(|m| moref_ok(m))
            .ok_or_else(|| Error::Api {
                status: StatusCode::NOT_IMPLEMENTED,
                message: "this vCenter has no key management (or sign in again)".into(),
            })
    }

    /// The key providers of this vCenter.
    pub async fn key_providers(&self, s: &Session) -> Result<Vec<KeyProvider>> {
        let cm = self.crypto_manager(s)?;
        let root = self
            .vim_call(
                s,
                &format!(
                    r#"<urn:ListKmipServers><urn:_this type="CryptoManagerKmip">{}</urn:_this></urn:ListKmipServers>"#,
                    escape(&cm)
                ),
            )
            .await?;
        Ok(providers_of(&root))
    }

    /// Makes `provider` the default key provider of vCenter.
    pub async fn mark_default_provider(&self, s: &Session, provider: &str) -> Result<()> {
        if !provider_id_ok(provider) {
            return Err(bad("invalid key provider"));
        }
        let cm = self.crypto_manager(s)?;
        self.vim_call(
            s,
            &format!(
                r#"<urn:MarkDefault><urn:_this type="CryptoManagerKmip">{}</urn:_this><urn:clusterId><urn:id>{}</urn:id></urn:clusterId></urn:MarkDefault>"#,
                escape(&cm),
                escape(provider)
            ),
        )
        .await
        .map(|_| ())
    }

    /// A new key from `provider` (none: the default provider): (key id, provider id).
    async fn generate_key(&self, s: &Session, provider: Option<&str>) -> Result<(String, String)> {
        let cm = self.crypto_manager(s)?;
        let kp = match provider {
            Some(p) if provider_id_ok(p) => {
                format!(
                    "<urn:keyProvider><urn:id>{}</urn:id></urn:keyProvider>",
                    escape(p)
                )
            }
            Some(_) => return Err(bad("invalid key provider")),
            None => String::new(),
        };
        let root = self
            .vim_call(
                s,
                &format!(
                    r#"<urn:GenerateKey><urn:_this type="CryptoManagerKmip">{}</urn:_this>{kp}</urn:GenerateKey>"#,
                    escape(&cm)
                ),
            )
            .await?;
        let r = root
            .find("returnval")
            .ok_or_else(|| Error::InvalidResponse("GenerateKey answered nothing".into()))?;
        if r.child_text("success").as_deref() != Some("true") {
            return Err(Error::Api {
                status: StatusCode::BAD_GATEWAY,
                message: format!(
                    "the key provider gave no key: {}",
                    r.child_text("reason").unwrap_or_else(|| {
                        "no reason given (is a default key provider set?)".into()
                    })
                ),
            });
        }
        let key = r
            .child("keyId")
            .ok_or_else(|| Error::InvalidResponse("GenerateKey answered no key".into()))?;
        let id = key.child_text("keyId").unwrap_or_default();
        let pid = provider_of(key).unwrap_or_default();
        if id.is_empty() || pid.is_empty() {
            return Err(Error::InvalidResponse("GenerateKey answered no key".into()));
        }
        Ok((id, pid))
    }

    /// The VM's encryption state, disks and vTPM.
    pub async fn vm_encryption(&self, s: &Session, vm: &str) -> Result<VmEncryption> {
        check("VM", vm)?;
        let o = self
            .properties_many(
                s,
                &[("VirtualMachine".to_owned(), vm.to_owned())],
                &[(
                    "VirtualMachine",
                    &[
                        "config.keyId",
                        "config.firmware",
                        "config.hardware.device",
                        "snapshot",
                    ],
                )],
            )
            .await?;
        let o = o
            .into_iter()
            .next()
            .ok_or_else(|| Error::InvalidResponse("the VM was not found".into()))?;
        let key = o.get("config.keyId");
        let devices = o.get("config.hardware.device");
        Ok(VmEncryption {
            encrypted: key.is_some(),
            key_provider: key.and_then(provider_of),
            disks: devices.map(disks_of).unwrap_or_default(),
            vtpm: devices.and_then(vtpm_of),
            firmware: o
                .get("config.firmware")
                .map(Element::text)
                .unwrap_or_else(|| "bios".into()),
            has_snapshots: o.get("snapshot").is_some(),
        })
    }

    async fn devices(&self, s: &Session, vm: &str) -> Result<Element> {
        self.property(s, "VirtualMachine", vm, "config.hardware.device")
            .await?
            .ok_or_else(|| Error::InvalidResponse("the VM has no devices".into()))
    }

    /// Encrypts the VM's files with a key of `provider` (none: the default one) and, with an
    /// encryption storage `policy`, its disks too (they and the VM home get that policy).
    pub async fn encrypt_vm(
        &self,
        s: &Session,
        vm: &str,
        provider: Option<&str>,
        policy: Option<&str>,
    ) -> Result<String> {
        check("VM", vm)?;
        if let Some(p) = policy
            && !crate::pbm::profile_id_ok(p)
        {
            return Err(bad("invalid storage policy"));
        }
        let now = self.vm_encryption(s, vm).await?;
        if now.encrypted {
            return Err(conflict("the VM is already encrypted"));
        }
        if now.has_snapshots {
            return Err(conflict(
                "delete the VM's snapshots first: a VM with snapshots can't be encrypted",
            ));
        }
        let (key, pid) = self.generate_key(s, provider).await?;
        let mut spec = String::new();
        if let Some(p) = policy {
            let profile = format!(
                r#"<urn:profile xsi:type="urn:VirtualMachineDefinedProfileSpec"><urn:profileId>{}</urn:profileId></urn:profile>"#,
                escape(p)
            );
            let devices = self.devices(s, vm).await?;
            for d in devices
                .elements()
                .filter(|d| d.attr("type") == Some("VirtualDisk"))
            {
                spec.push_str(&disk_edit(d, &profile, &encrypt_spec("crypto", &key, &pid)));
            }
            spec.push_str(&format!(
                r#"<urn:vmProfile xsi:type="urn:VirtualMachineDefinedProfileSpec"><urn:profileId>{}</urn:profileId></urn:vmProfile>"#,
                escape(p)
            ));
        }
        spec.push_str(&encrypt_spec("crypto", &key, &pid));
        self.task_call(
            s,
            "ReconfigVM_Task",
            "VirtualMachine",
            vm,
            &format!("<urn:spec>{spec}</urn:spec>"),
        )
        .await
    }

    /// Decrypts the VM's files and disks; they go back to the datastore's default policy.
    pub async fn decrypt_vm(&self, s: &Session, vm: &str) -> Result<String> {
        check("VM", vm)?;
        let now = self.vm_encryption(s, vm).await?;
        if !now.encrypted {
            return Err(conflict("the VM is not encrypted"));
        }
        if now.vtpm.is_some() {
            return Err(conflict(
                "remove the vTPM first: a VM with a vTPM stays encrypted",
            ));
        }
        if now.has_snapshots {
            return Err(conflict(
                "delete the VM's snapshots first: a VM with snapshots can't be decrypted",
            ));
        }
        let default = r#"<urn:profile xsi:type="urn:VirtualMachineDefaultProfileSpec"/>"#;
        let decrypt = r#"<urn:crypto xsi:type="urn:CryptoSpecDecrypt"/>"#;
        let mut spec = String::new();
        let devices = self.devices(s, vm).await?;
        for d in devices.elements().filter(|d| {
            d.attr("type") == Some("VirtualDisk")
                && d.child("backing").and_then(|b| b.child("keyId")).is_some()
        }) {
            spec.push_str(&disk_edit(d, default, decrypt));
        }
        spec.push_str(r#"<urn:vmProfile xsi:type="urn:VirtualMachineDefaultProfileSpec"/>"#);
        spec.push_str(decrypt);
        self.task_call(
            s,
            "ReconfigVM_Task",
            "VirtualMachine",
            vm,
            &format!("<urn:spec>{spec}</urn:spec>"),
        )
        .await
    }

    /// Adds a vTPM (EFI firmware). A VM not yet encrypted has its files encrypted in the same
    /// change, with a key of the default provider.
    pub async fn add_vtpm(&self, s: &Session, vm: &str) -> Result<String> {
        check("VM", vm)?;
        let now = self.vm_encryption(s, vm).await?;
        if now.vtpm.is_some() {
            return Err(conflict("the VM already has a vTPM"));
        }
        if now.firmware != "efi" {
            return Err(conflict(
                "a vTPM needs EFI firmware: change the VM's boot firmware first",
            ));
        }
        let crypto = if now.encrypted {
            String::new()
        } else {
            if now.has_snapshots {
                return Err(conflict(
                    "delete the VM's snapshots first: adding a vTPM encrypts the VM",
                ));
            }
            let (key, pid) = self.generate_key(s, None).await?;
            encrypt_spec("crypto", &key, &pid)
        };
        self.task_call(
            s,
            "ReconfigVM_Task",
            "VirtualMachine",
            vm,
            &format!(
                r#"<urn:spec><urn:deviceChange><urn:operation>add</urn:operation><urn:device xsi:type="urn:VirtualTPM"><urn:key>-1</urn:key></urn:device></urn:deviceChange>{crypto}</urn:spec>"#
            ),
        )
        .await
    }

    /// Removes the VM's vTPM (the VM stays encrypted).
    pub async fn remove_vtpm(&self, s: &Session, vm: &str) -> Result<String> {
        check("VM", vm)?;
        let key = self
            .vm_encryption(s, vm)
            .await?
            .vtpm
            .ok_or_else(|| Error::Api {
                status: StatusCode::NOT_FOUND,
                message: "the VM has no vTPM".into(),
            })?;
        self.task_call(
            s,
            "ReconfigVM_Task",
            "VirtualMachine",
            vm,
            &format!(
                r#"<urn:spec><urn:deviceChange><urn:operation>remove</urn:operation><urn:device xsi:type="urn:VirtualTPM"><urn:key>{key}</urn:key></urn:device></urn:deviceChange></urn:spec>"#
            ),
        )
        .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::xml;

    #[test]
    fn provider_ids() {
        assert!(provider_id_ok("Native-KP_1.0"));
        assert!(provider_id_ok("native kp"));
        assert!(!provider_id_ok(""));
        assert!(!provider_id_ok(" lead"));
        assert!(!provider_id_ok("a<b"));
        assert!(!provider_id_ok(&"a".repeat(81)));
    }

    #[test]
    fn reads_providers() {
        let r = xml::parse(r#"<Envelope><Body><ListKmipServersResponse xmlns="urn:vim25"><returnval><clusterId><id>nkp</id></clusterId><useAsDefault>true</useAsDefault><managementType>nativeProvider</managementType><hasBackup>false</hasBackup><tpmRequired>true</tpmRequired></returnval><returnval><clusterId><id>kmip</id></clusterId><servers><info><name>kms1</name><address>10.0.0.5</address><port>5696</port></info></servers><useAsDefault>false</useAsDefault><managementType>vCenter</managementType></returnval></ListKmipServersResponse></Body></Envelope>"#).unwrap();
        let p = providers_of(&r);
        assert_eq!(p.len(), 2);
        assert_eq!(p[0].id, "nkp");
        assert!(p[0].default);
        assert_eq!(p[0].has_backup, Some(false));
        assert_eq!(p[1].servers, vec!["kms1 (10.0.0.5:5696)"]);
    }

    #[test]
    fn reads_disks_and_vtpm() {
        let d = xml::parse(r#"<val><VirtualDevice xsi:type="VirtualDisk"><key>2000</key><deviceInfo><label>Hard disk 1</label></deviceInfo><backing xsi:type="VirtualDiskFlatVer2BackingInfo"><fileName>[ds] a/a.vmdk</fileName><keyId><keyId>k1</keyId><providerId><id>nkp</id></providerId></keyId></backing></VirtualDevice><VirtualDevice xsi:type="VirtualDisk"><key>2001</key><backing xsi:type="VirtualDiskFlatVer2BackingInfo"><fileName>[ds] a/a_1.vmdk</fileName></backing></VirtualDevice><VirtualDevice xsi:type="VirtualTPM"><key>11000</key></VirtualDevice></val>"#).unwrap();
        let disks = disks_of(&d);
        assert_eq!(disks.len(), 2);
        assert!(disks[0].encrypted && !disks[1].encrypted);
        assert_eq!(disks[0].label, "Hard disk 1");
        assert_eq!(vtpm_of(&d), Some(11000));
        let edit = disk_edit(
            d.elements().next().unwrap(),
            "<urn:profile/>",
            r#"<urn:crypto xsi:type="urn:CryptoSpecDecrypt"/>"#,
        );
        assert!(edit.starts_with("<urn:deviceChange><urn:operation>edit</urn:operation><device xmlns=\"urn:vim25\" xsi:type=\"VirtualDisk\">"));
        assert!(edit.ends_with(r#"</device><urn:profile/><urn:backing><urn:crypto xsi:type="urn:CryptoSpecDecrypt"/></urn:backing></urn:deviceChange>"#));
    }

    #[test]
    fn export_urls_stay_on_vcenter() {
        let b = "https://vc.example.com";
        assert!(same_origin(
            b,
            "https://vc.example.com/cryptomanager/kms/export?x=1"
        ));
        assert!(same_origin(b, "https://VC.example.com:443/x"));
        assert!(!same_origin(b, "https://evil.example.com/x"));
        assert!(!same_origin(b, "http://vc.example.com/x"));
        assert!(!same_origin(b, "https://vc.example.com:8443/x"));
        assert!(!same_origin(b, "https://u:p@vc.example.com/x"));
        assert!(!same_origin(b, "not a url"));
    }

    #[test]
    fn escapes_keys() {
        let e = encrypt_spec("crypto", "k<1", "p&q");
        assert!(e.contains("k&lt;1") && e.contains("p&amp;q"));
    }
}
