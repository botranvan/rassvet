//! An ESXi host's storage through vCenter (vim25 `HostStorageSystem`, `HostDatastoreSystem`):
//! its datastores and storage adapters, rescans, new VMFS datastores on free disks, NFS
//! mounts and unmounts. Also new datacenters and clusters (`Folder.CreateDatacenter`,
//! `Folder.CreateClusterEx`) and deleting empty ones.

use reqwest::StatusCode;
use serde::Serialize;

use crate::{
    Error, Result, Session, Vsphere,
    soap::escape,
    vim::{bad, check, moref_ok},
    xml::{Element, Node},
};

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct HostStorage {
    pub datastores: Vec<HostDatastore>,
    pub adapters: Vec<Adapter>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct HostDatastore {
    pub id: String,
    pub name: String,
    /// `VMFS`, `NFS`, `NFS41`, `vsan`, `VVOL`.
    pub kind: String,
    pub capacity: u64,
    pub free: u64,
    pub accessible: bool,
    pub vms: usize,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Adapter {
    pub device: String,
    pub model: String,
    /// `FibreChannel`, `InternetScsi`, `ParallelScsi`, `BlockAdapter` (NVMe), …
    pub kind: String,
    pub status: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct FreeDisk {
    pub name: String,
    pub canonical_name: String,
    pub device_path: String,
    pub capacity: u64,
    pub ssd: bool,
}

/// A datastore name: vCenter allows up to 42 characters.
pub fn datastore_name_ok(n: &str) -> bool {
    (1..=42).contains(&n.chars().count())
        && n.trim() == n
        && n.chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, ' ' | '-' | '_' | '.' | '(' | ')'))
}

/// A datacenter or cluster name.
pub fn entity_name_ok(n: &str) -> bool {
    (1..=80).contains(&n.chars().count())
        && n.trim() == n
        && !n
            .chars()
            .any(|c| c.is_control() || matches!(c, '/' | '\\' | '%' | '<' | '>' | '&'))
}

fn disk_path_ok(p: &str) -> bool {
    p.len() <= 200
        && p.strip_prefix("/vmfs/devices/disks/").is_some_and(|d| {
            !d.is_empty()
                && d.chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | ':' | '-'))
        })
}

fn host_ok(h: &str) -> bool {
    h.parse::<std::net::IpAddr>().is_ok()
        || ((1..=253).contains(&h.len())
            && h.split('.').all(|l| {
                (1..=63).contains(&l.len())
                    && !l.starts_with('-')
                    && !l.ends_with('-')
                    && l.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
            }))
}

fn export_ok(p: &str) -> bool {
    p.starts_with('/')
        && p.len() <= 255
        && !p.split('/').any(|s| s == "..")
        && p.chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '/' | '-' | '_' | '.'))
}

fn num(e: Option<&Element>, k: &str) -> Option<u64> {
    e?.child_text(k)?.trim().parse().ok()
}

fn conflict(m: &str) -> Error {
    Error::Api {
        status: StatusCode::CONFLICT,
        message: m.into(),
    }
}

fn adapters(v: Option<&Element>) -> Vec<Adapter> {
    v.map(|v| {
        v.elements()
            .map(|a| Adapter {
                device: a.child_text("device").unwrap_or_default(),
                model: a.child_text("model").unwrap_or_default(),
                kind: a
                    .attr("type")
                    .map(|t| {
                        t.trim_start_matches("Host")
                            .trim_end_matches("Hba")
                            .to_owned()
                    })
                    .unwrap_or_default(),
                status: a.child_text("status").unwrap_or_default(),
            })
            .collect()
    })
    .unwrap_or_default()
}

/// The disks in a `QueryAvailableDisksForVmfs` answer (the whole envelope).
fn free_disks(root: &Element) -> Vec<FreeDisk> {
    let Some(ret) = root.find("QueryAvailableDisksForVmfsResponse") else {
        return Vec::new();
    };
    ret.all("returnval")
        .map(|d| {
            let cap = d.child("capacity");
            FreeDisk {
                name: d.child_text("displayName").unwrap_or_default(),
                canonical_name: d.child_text("canonicalName").unwrap_or_default(),
                device_path: d.child_text("devicePath").unwrap_or_default(),
                capacity: num(cap, "block").unwrap_or(0) * num(cap, "blockSize").unwrap_or(0),
                ssd: d.child_text("ssd").as_deref() == Some("true"),
            }
        })
        .collect()
}

/// The create spec of the first option, named `name`, as an argument.
fn vmfs_spec(option: &Element, name: &str) -> Option<String> {
    let mut spec = option.child("spec")?.clone();
    spec.name = "spec".into();
    let vmfs = spec.children.iter_mut().find_map(|n| match n {
        Node::Element(e) if e.local() == "vmfs" => Some(e),
        _ => None,
    })?;
    if !vmfs.set_child_text("volumeName", name) {
        // volumeName follows extent, blockSizeMb and majorVersion.
        let at = vmfs
            .children
            .iter()
            .position(|n| matches!(n, Node::Element(e) if !matches!(e.local(), "extent" | "blockSizeMb" | "majorVersion")))
            .unwrap_or(vmfs.children.len());
        vmfs.children.insert(
            at,
            Node::Element(Element {
                name: "volumeName".into(),
                attrs: vec![],
                children: vec![Node::Text(name.into())],
            }),
        );
    }
    let mut out = String::new();
    spec.write(&mut out);
    Some(format!(
        "<spec xmlns=\"urn:vim25\"{}",
        &out["<spec".len()..]
    ))
}

impl Vsphere {
    async fn host_mgr(&self, s: &Session, host: &str, which: &str) -> Result<String> {
        self.property(s, "HostSystem", host, &format!("configManager.{which}"))
            .await?
            .map(|e| e.text())
            .filter(|t| moref_ok(t))
            .ok_or_else(|| conflict("the host can't be configured now (disconnected?)"))
    }

    async fn ds_call(&self, s: &Session, host: &str, method: &str, args: &str) -> Result<Element> {
        let sys = self.host_mgr(s, host, "datastoreSystem").await?;
        self.vim_call(
            s,
            &format!(
                r#"<urn:{method}><urn:_this type="HostDatastoreSystem">{}</urn:_this>{args}</urn:{method}>"#,
                escape(&sys)
            ),
        )
        .await
    }

    pub async fn host_storage(&self, s: &Session, host: &str) -> Result<HostStorage> {
        check("host", host)?;
        let objs = [("HostSystem".to_owned(), host.to_owned())];
        let o = self
            .properties_many(
                s,
                &objs,
                &[(
                    "HostSystem",
                    &["datastore", "config.storageDevice.hostBusAdapter"],
                )],
            )
            .await?
            .into_iter()
            .next()
            .filter(|o| !o.props.is_empty())
            .ok_or_else(|| Error::Api {
                status: StatusCode::NOT_FOUND,
                message: format!("host {host} not found"),
            })?;
        let get = |k: &str| o.props.iter().find(|(n, _)| n == k).map(|(_, v)| v);
        let ids: Vec<(String, String)> = get("datastore")
            .map(|v| {
                v.elements()
                    .map(|e| ("Datastore".to_owned(), e.text()))
                    .collect()
            })
            .unwrap_or_default();
        let mut datastores: Vec<HostDatastore> = self
            .properties_many(
                s,
                &ids,
                &[(
                    "Datastore",
                    &[
                        "summary.name",
                        "summary.type",
                        "summary.capacity",
                        "summary.freeSpace",
                        "summary.accessible",
                        "vm",
                    ],
                )],
            )
            .await?
            .into_iter()
            .map(|d| {
                let p = |k: &str| {
                    d.props
                        .iter()
                        .find(|(n, _)| n == k)
                        .map(|(_, v)| v.text())
                        .unwrap_or_default()
                };
                HostDatastore {
                    name: p("summary.name"),
                    kind: p("summary.type"),
                    capacity: p("summary.capacity").trim().parse().unwrap_or(0),
                    free: p("summary.freeSpace").trim().parse().unwrap_or(0),
                    accessible: p("summary.accessible").trim() == "true",
                    vms: d
                        .props
                        .iter()
                        .find(|(n, _)| n == "vm")
                        .map_or(0, |(_, v)| v.elements().count()),
                    id: d.id,
                }
            })
            .collect();
        datastores.sort_by_key(|d| d.name.to_lowercase());
        Ok(HostStorage {
            datastores,
            adapters: adapters(get("config.storageDevice.hostBusAdapter")),
        })
    }

    /// Rescans every storage adapter for new devices, then for new VMFS volumes.
    pub async fn rescan_storage(&self, s: &Session, host: &str) -> Result<()> {
        check("host", host)?;
        let sys = self.host_mgr(s, host, "storageSystem").await?;
        for method in ["RescanAllHba", "RescanVmfs"] {
            self.vim_call(
                s,
                &format!(
                    r#"<urn:{method}><urn:_this type="HostStorageSystem">{}</urn:_this></urn:{method}>"#,
                    escape(&sys)
                ),
            )
            .await?;
        }
        Ok(())
    }

    /// Disks of the host that can hold a new VMFS datastore.
    pub async fn free_disks(&self, s: &Session, host: &str) -> Result<Vec<FreeDisk>> {
        check("host", host)?;
        let root = self
            .ds_call(s, host, "QueryAvailableDisksForVmfs", "")
            .await?;
        Ok(free_disks(&root))
    }

    /// A new VMFS datastore on the whole of a free disk; its id.
    pub async fn create_vmfs(
        &self,
        s: &Session,
        host: &str,
        device_path: &str,
        name: &str,
    ) -> Result<String> {
        check("host", host)?;
        if !disk_path_ok(device_path) {
            return Err(bad("invalid disk"));
        }
        if !datastore_name_ok(name) {
            return Err(bad("invalid datastore name (up to 42 characters)"));
        }
        if !self
            .free_disks(s, host)
            .await?
            .iter()
            .any(|d| d.device_path == device_path)
        {
            return Err(conflict(
                "the disk isn't free (in use, or not seen by the host: rescan)",
            ));
        }
        let opts = self
            .ds_call(
                s,
                host,
                "QueryVmfsDatastoreCreateOptions",
                &format!("<urn:devicePath>{}</urn:devicePath>", escape(device_path)),
            )
            .await?;
        let spec = opts
            .find("returnval")
            .and_then(|o| vmfs_spec(o, name))
            .ok_or_else(|| {
                conflict("vCenter offers no way to create a VMFS datastore on this disk")
            })?;
        self.ds_call(s, host, "CreateVmfsDatastore", &spec)
            .await?
            .find("returnval")
            .map(Element::text)
            .filter(|t| moref_ok(t))
            .ok_or_else(|| {
                Error::InvalidResponse("CreateVmfsDatastore answered no datastore".into())
            })
    }

    /// Mounts an NFS export as a datastore; its id.
    #[allow(clippy::too_many_arguments)]
    pub async fn create_nfs(
        &self,
        s: &Session,
        host: &str,
        server: &str,
        export: &str,
        name: &str,
        v41: bool,
        read_only: bool,
    ) -> Result<String> {
        check("host", host)?;
        if !host_ok(server) {
            return Err(bad("invalid NFS server"));
        }
        if !export_ok(export) {
            return Err(bad("invalid export path (e.g. /exports/vms)"));
        }
        if !datastore_name_ok(name) {
            return Err(bad("invalid datastore name (up to 42 characters)"));
        }
        let (kind, extra) = if v41 {
            (
                "NFS41",
                format!(
                    "<urn:remoteHostNames>{}</urn:remoteHostNames><urn:securityType>AUTH_SYS</urn:securityType>",
                    escape(server)
                ),
            )
        } else {
            ("NFS", String::new())
        };
        let args = format!(
            "<urn:spec><urn:remoteHost>{}</urn:remoteHost><urn:remotePath>{}</urn:remotePath><urn:localPath>{}</urn:localPath><urn:accessMode>{}</urn:accessMode><urn:type>{kind}</urn:type>{extra}</urn:spec>",
            escape(server),
            escape(export),
            escape(name),
            if read_only { "readOnly" } else { "readWrite" }
        );
        self.ds_call(s, host, "CreateNasDatastore", &args)
            .await?
            .find("returnval")
            .map(Element::text)
            .filter(|t| moref_ok(t))
            .ok_or_else(|| {
                Error::InvalidResponse("CreateNasDatastore answered no datastore".into())
            })
    }

    /// Unmounts an NFS datastore from the host. VMFS datastores are refused (removing one
    /// deletes its data), and so is a datastore with VMs on it.
    pub async fn unmount_nfs(&self, s: &Session, host: &str, datastore: &str) -> Result<()> {
        check("host", host)?;
        check("datastore", datastore)?;
        let kind = self
            .property(s, "Datastore", datastore, "summary.type")
            .await?
            .map(|e| e.text())
            .ok_or_else(|| Error::Api {
                status: StatusCode::NOT_FOUND,
                message: format!("datastore {datastore} not found"),
            })?;
        if !kind.starts_with("NFS") {
            return Err(conflict("only NFS datastores can be unmounted here"));
        }
        let vms = self.property(s, "Datastore", datastore, "vm").await?;
        if vms.is_some_and(|v| v.elements().next().is_some()) {
            return Err(conflict(
                "VMs are on this datastore: move or remove them first",
            ));
        }
        self.ds_call(
            s,
            host,
            "RemoveDatastore",
            &format!(
                r#"<urn:datastore type="Datastore">{}</urn:datastore>"#,
                escape(datastore)
            ),
        )
        .await
        .map(|_| ())
    }

    /// A new datacenter in `folder` (the inventory root when none); its id.
    pub async fn create_datacenter(
        &self,
        s: &Session,
        folder: Option<&str>,
        name: &str,
    ) -> Result<String> {
        if !entity_name_ok(name) {
            return Err(bad("invalid datacenter name"));
        }
        let root = match folder {
            Some(f) => {
                check("folder", f)?;
                f.to_owned()
            }
            None => self
                .vim(s)?
                .root_folder
                .clone()
                .unwrap_or_else(|| "group-d1".into()),
        };
        let root_el = self
            .vim_call(
                s,
                &format!(
                    r#"<urn:CreateDatacenter><urn:_this type="Folder">{}</urn:_this><urn:name>{}</urn:name></urn:CreateDatacenter>"#,
                    escape(&root),
                    escape(name)
                ),
            )
            .await?;
        root_el
            .find("returnval")
            .map(Element::text)
            .filter(|t| moref_ok(t))
            .ok_or_else(|| Error::InvalidResponse("CreateDatacenter answered no datacenter".into()))
    }

    /// A new cluster in a datacenter, with vSphere HA and DRS on or off; its id.
    pub async fn create_cluster(
        &self,
        s: &Session,
        datacenter: &str,
        name: &str,
        ha: bool,
        drs: bool,
    ) -> Result<String> {
        check("datacenter", datacenter)?;
        if !entity_name_ok(name) {
            return Err(bad("invalid cluster name"));
        }
        let folder = self
            .property(s, "Datacenter", datacenter, "hostFolder")
            .await?
            .map(|e| e.text())
            .filter(|t| moref_ok(t))
            .ok_or_else(|| Error::Api {
                status: StatusCode::NOT_FOUND,
                message: format!("datacenter {datacenter} not found"),
            })?;
        let body = format!(
            r#"<urn:CreateClusterEx><urn:_this type="Folder">{}</urn:_this><urn:name>{}</urn:name><urn:spec><urn:dasConfig><urn:enabled>{ha}</urn:enabled></urn:dasConfig><urn:drsConfig><urn:enabled>{drs}</urn:enabled></urn:drsConfig></urn:spec></urn:CreateClusterEx>"#,
            escape(&folder),
            escape(name)
        );
        self.vim_call(s, &body)
            .await?
            .find("returnval")
            .map(Element::text)
            .filter(|t| moref_ok(t))
            .ok_or_else(|| Error::InvalidResponse("CreateClusterEx answered no cluster".into()))
    }

    /// Deletes an empty cluster (no hosts); the task.
    pub async fn delete_cluster(&self, s: &Session, cluster: &str) -> Result<String> {
        check("cluster", cluster)?;
        let hosts = self
            .property(s, "ClusterComputeResource", cluster, "host")
            .await?;
        if hosts.is_some_and(|h| h.elements().next().is_some()) {
            return Err(conflict(
                "the cluster has hosts: move them out or decommission them first",
            ));
        }
        self.task_call(s, "Destroy_Task", "ClusterComputeResource", cluster, "")
            .await
    }

    /// Deletes an empty datacenter (no hosts or clusters); the task.
    pub async fn delete_datacenter(&self, s: &Session, datacenter: &str) -> Result<String> {
        check("datacenter", datacenter)?;
        let folder = self
            .property(s, "Datacenter", datacenter, "hostFolder")
            .await?
            .map(|e| e.text())
            .filter(|t| moref_ok(t))
            .ok_or_else(|| Error::Api {
                status: StatusCode::NOT_FOUND,
                message: format!("datacenter {datacenter} not found"),
            })?;
        let kids = self.property(s, "Folder", &folder, "childEntity").await?;
        if kids.is_some_and(|k| k.elements().next().is_some()) {
            return Err(conflict(
                "the datacenter holds hosts or clusters: delete or move them first",
            ));
        }
        self.task_call(s, "Destroy_Task", "Datacenter", datacenter, "")
            .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::xml;

    #[test]
    fn checks_input() {
        assert!(datastore_name_ok("nfs-iso (ro)"));
        assert!(!datastore_name_ok(&"x".repeat(43)) && !datastore_name_ok("a/b"));
        assert!(entity_name_ok("SFO DC 01") && !entity_name_ok("a/b") && !entity_name_ok(""));
        assert!(disk_path_ok("/vmfs/devices/disks/naa.600508b1001c3a0c"));
        assert!(!disk_path_ok("/vmfs/devices/disks/../x") && !disk_path_ok("/etc/passwd"));
        assert!(host_ok("nas01.rainpole.io") && host_ok("10.0.0.5") && !host_ok("a b"));
        assert!(export_ok("/exports/vms") && !export_ok("/a/../b") && !export_ok("exports"));
    }

    #[test]
    fn reads_disks_and_spec() {
        let x = xml::parse(r#"<Envelope><Body><QueryAvailableDisksForVmfsResponse><returnval xsi:type="HostScsiDisk"><displayName>Local NVMe (naa.1)</displayName><canonicalName>naa.1</canonicalName><devicePath>/vmfs/devices/disks/naa.1</devicePath><capacity><block>2097152</block><blockSize>512</blockSize></capacity><ssd>true</ssd></returnval></QueryAvailableDisksForVmfsResponse></Body><o><returnval><info xsi:type="VmfsDatastoreAllExtentOption"><layout/></info><spec xsi:type="VmfsDatastoreCreateSpec"><diskUuid>u1</diskUuid><partition><diskName>naa.1</diskName></partition><vmfs><extent><diskName>naa.1</diskName><partition>1</partition></extent><majorVersion>6</majorVersion><volumeName></volumeName></vmfs></spec></returnval></o><p><returnval><spec xsi:type="VmfsDatastoreCreateSpec"><vmfs><extent><diskName>naa.1</diskName></extent><majorVersion>6</majorVersion><unmapPriority>low</unmapPriority></vmfs></spec></returnval></p></Envelope>"#).unwrap();
        let d = free_disks(&x);
        assert_eq!(d[0].capacity, 1 << 30);
        assert!(d[0].ssd);
        let spec = vmfs_spec(x.find("o").unwrap().find("returnval").unwrap(), "ds-new").unwrap();
        assert!(spec.starts_with(r#"<spec xmlns="urn:vim25" xsi:type="VmfsDatastoreCreateSpec">"#));
        assert!(spec.contains("<volumeName>ds-new</volumeName>"));
        let spec = vmfs_spec(x.find("p").unwrap().find("returnval").unwrap(), "ds2").unwrap();
        assert!(
            spec.contains(
                "<majorVersion>6</majorVersion><volumeName>ds2</volumeName><unmapPriority>"
            )
        );
    }
}
