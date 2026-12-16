//! Datastore clusters (vim25 `StoragePod`): list (a container view on the root folder),
//! create in a datacenter's datastore folder (`Folder.CreateStoragePod`), add and take out
//! datastores (`Folder.MoveIntoFolder_Task`), Storage DRS settings
//! (`StorageResourceManager.ConfigureStorageDrsForPod_Task`), delete an empty one.

use reqwest::StatusCode;
use serde::{Deserialize, Serialize};

use crate::{
    Error, Result, Session, Vsphere,
    host_storage::entity_name_ok,
    soap::escape,
    templates::view_ref_ok,
    vim::{bad, check, moref_ok},
    xml::Element,
};

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct StoragePod {
    pub id: String,
    pub name: String,
    pub datacenter: Option<String>,
    pub capacity: u64,
    pub free: u64,
    pub datastores: Vec<String>,
    pub sdrs: SdrsSettings,
}

/// The Storage DRS settings Rassvet shows and changes.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct SdrsSettings {
    pub enabled: bool,
    /// `automated` or `manual`.
    pub automation: String,
    /// Datastore space used (%) above which Storage DRS moves disks: 50–100.
    pub space_threshold: u32,
    /// How often Storage DRS checks the balance, in minutes: 60–43200.
    pub interval_minutes: u32,
}

impl SdrsSettings {
    pub fn check(&self) -> Result<()> {
        if !matches!(self.automation.as_str(), "automated" | "manual") {
            return Err(bad("automation is automated or manual"));
        }
        if !(50..=100).contains(&self.space_threshold) {
            return Err(bad("the space threshold is 50–100 %"));
        }
        if !(60..=43200).contains(&self.interval_minutes) {
            return Err(bad("the interval is 60–43200 minutes"));
        }
        Ok(())
    }

    fn spec(&self) -> String {
        format!(
            r#"<urn:spec><urn:podConfigSpec><urn:enabled>{}</urn:enabled><urn:defaultVmBehavior>{}</urn:defaultVmBehavior><urn:loadBalanceInterval>{}</urn:loadBalanceInterval><urn:spaceLoadBalanceConfig><urn:spaceUtilizationThreshold>{}</urn:spaceUtilizationThreshold></urn:spaceLoadBalanceConfig></urn:podConfigSpec></urn:spec>"#,
            self.enabled, self.automation, self.interval_minutes, self.space_threshold
        )
    }
}

/// The settings in a `podStorageDrsEntry`.
fn sdrs_of(entry: Option<&Element>) -> SdrsSettings {
    let pc = entry
        .and_then(|e| e.child("storageDrsConfig"))
        .and_then(|c| c.child("podConfig"));
    let num = |e: Option<&Element>, k: &str, d: u32| {
        e.and_then(|e| e.child_text(k))
            .and_then(|t| t.parse().ok())
            .unwrap_or(d)
    };
    SdrsSettings {
        enabled: pc.and_then(|p| p.child_text("enabled")).as_deref() == Some("true"),
        automation: pc
            .and_then(|p| p.child_text("defaultVmBehavior"))
            .unwrap_or_else(|| "manual".into()),
        space_threshold: num(
            pc.and_then(|p| p.child("spaceLoadBalanceConfig")),
            "spaceUtilizationThreshold",
            80,
        ),
        interval_minutes: num(pc, "loadBalanceInterval", 480),
    }
}

fn conflict(m: &str) -> Error {
    Error::Api {
        status: StatusCode::CONFLICT,
        message: m.into(),
    }
}

fn not_found(m: String) -> Error {
    Error::Api {
        status: StatusCode::NOT_FOUND,
        message: m,
    }
}

fn list_of(ty: &str, ids: &[String]) -> Result<String> {
    let mut out = String::new();
    for id in ids {
        check(ty, id)?;
        out.push_str(&format!(
            r#"<urn:list type="{ty}">{}</urn:list>"#,
            escape(id)
        ));
    }
    Ok(out)
}

impl Vsphere {
    /// Every object of `ty` in the inventory (a container view, destroyed after).
    async fn all_of(&self, s: &Session, ty: &str) -> Result<Vec<String>> {
        let v = self.vim(s)?;
        let vm_mgr = v
            .view_manager
            .clone()
            .unwrap_or_else(|| "ViewManager".into());
        let root = v.root_folder.clone().unwrap_or_else(|| "group-d1".into());
        let created = self
            .vim_call(
                s,
                &format!(
                    r#"<urn:CreateContainerView><urn:_this type="ViewManager">{}</urn:_this><urn:container type="Folder">{}</urn:container><urn:type>{ty}</urn:type><urn:recursive>true</urn:recursive></urn:CreateContainerView>"#,
                    escape(&vm_mgr),
                    escape(&root)
                ),
            )
            .await?;
        let view = created
            .find("returnval")
            .map(Element::text)
            .filter(|t| view_ref_ok(t))
            .ok_or_else(|| Error::InvalidResponse("CreateContainerView answered no view".into()))?;
        let got = self.property(s, "ContainerView", &view, "view").await;
        let _ = self
            .vim_call(
                s,
                &format!(
                    r#"<urn:DestroyView><urn:_this type="ContainerView">{}</urn:_this></urn:DestroyView>"#,
                    escape(&view)
                ),
            )
            .await;
        Ok(got?
            .map(|l| {
                l.elements()
                    .map(Element::text)
                    .filter(|t| moref_ok(t))
                    .take(1000)
                    .collect()
            })
            .unwrap_or_default())
    }

    /// The datacenter holding a datastore cluster (walks up `parent`).
    async fn datacenter_of(&self, s: &Session, pod: &str) -> Result<Option<String>> {
        let mut at = ("StoragePod".to_owned(), pod.to_owned());
        for _ in 0..8 {
            let Some(p) = self.property(s, &at.0, &at.1, "parent").await? else {
                return Ok(None);
            };
            let ty = p.attr("type").unwrap_or_default().to_owned();
            let id = p.text();
            if !moref_ok(&id) {
                return Ok(None);
            }
            if ty == "Datacenter" {
                return Ok(Some(id));
            }
            at = (ty, id);
        }
        Ok(None)
    }

    async fn datastore_folder(&self, s: &Session, datacenter: &str) -> Result<String> {
        check("datacenter", datacenter)?;
        self.property(s, "Datacenter", datacenter, "datastoreFolder")
            .await?
            .map(|e| e.text())
            .filter(|t| moref_ok(t))
            .ok_or_else(|| not_found(format!("datacenter {datacenter} not found")))
    }

    pub async fn storage_pods(&self, s: &Session) -> Result<Vec<StoragePod>> {
        let ids = self.all_of(s, "StoragePod").await?;
        if ids.is_empty() {
            return Ok(vec![]);
        }
        let objs: Vec<(String, String)> = ids
            .iter()
            .map(|i| ("StoragePod".to_owned(), i.clone()))
            .collect();
        let got = self
            .properties_many(
                s,
                &objs,
                &[(
                    "StoragePod",
                    &["summary", "childEntity", "podStorageDrsEntry"],
                )],
            )
            .await?;
        let mut out = vec![];
        for o in got {
            let sum = o.get("summary");
            let n = |k: &str| {
                sum.and_then(|x| x.child_text(k))
                    .and_then(|t| t.parse().ok())
                    .unwrap_or(0)
            };
            out.push(StoragePod {
                name: sum.and_then(|x| x.child_text("name")).unwrap_or_default(),
                datacenter: self.datacenter_of(s, &o.id).await.ok().flatten(),
                capacity: n("capacity"),
                free: n("freeSpace"),
                datastores: o
                    .get("childEntity")
                    .map(|c| {
                        c.elements()
                            .filter(|e| e.attr("type") == Some("Datastore"))
                            .map(Element::text)
                            .collect()
                    })
                    .unwrap_or_default(),
                sdrs: sdrs_of(o.get("podStorageDrsEntry")),
                id: o.id,
            });
        }
        out.sort_by_key(|p| p.name.to_lowercase());
        Ok(out)
    }

    /// A new datastore cluster in a datacenter; its id.
    pub async fn create_storage_pod(
        &self,
        s: &Session,
        datacenter: &str,
        name: &str,
    ) -> Result<String> {
        if !entity_name_ok(name) {
            return Err(bad("invalid datastore cluster name"));
        }
        let folder = self.datastore_folder(s, datacenter).await?;
        let root = self
            .vim_call(
                s,
                &format!(
                    r#"<urn:CreateStoragePod><urn:_this type="Folder">{}</urn:_this><urn:name>{}</urn:name></urn:CreateStoragePod>"#,
                    escape(&folder),
                    escape(name)
                ),
            )
            .await?;
        root.find("returnval")
            .map(Element::text)
            .filter(|t| moref_ok(t))
            .ok_or_else(|| Error::InvalidResponse("CreateStoragePod answered no pod".into()))
    }

    /// Moves datastores into a datastore cluster; the task.
    pub async fn add_to_storage_pod(
        &self,
        s: &Session,
        pod: &str,
        datastores: &[String],
    ) -> Result<String> {
        check("datastore cluster", pod)?;
        if datastores.is_empty() || datastores.len() > 64 {
            return Err(bad("give 1–64 datastores"));
        }
        let list = list_of("Datastore", datastores)?;
        self.task_call(s, "MoveIntoFolder_Task", "StoragePod", pod, &list)
            .await
    }

    /// Takes a datastore out of its cluster, back to the datacenter's datastore folder; the task.
    pub async fn remove_from_storage_pod(
        &self,
        s: &Session,
        pod: &str,
        datastore: &str,
    ) -> Result<String> {
        check("datastore cluster", pod)?;
        check("datastore", datastore)?;
        let kids = self.property(s, "StoragePod", pod, "childEntity").await?;
        if !kids.is_some_and(|k| k.elements().any(|e| e.text() == datastore)) {
            return Err(not_found(format!("datastore {datastore} isn't in {pod}")));
        }
        let dc = self
            .datacenter_of(s, pod)
            .await?
            .ok_or_else(|| not_found(format!("no datacenter above {pod}")))?;
        let folder = self.datastore_folder(s, &dc).await?;
        let list = list_of("Datastore", &[datastore.to_owned()])?;
        self.task_call(s, "MoveIntoFolder_Task", "Folder", &folder, &list)
            .await
    }

    /// Changes the Storage DRS settings of a datastore cluster; the task.
    pub async fn configure_sdrs(&self, s: &Session, pod: &str, c: &SdrsSettings) -> Result<String> {
        check("datastore cluster", pod)?;
        c.check()?;
        let srm = self
            .vim(s)?
            .storage_resource_manager
            .clone()
            .unwrap_or_else(|| "StorageResourceManager".into());
        let args = format!(
            r#"<urn:pod type="StoragePod">{}</urn:pod>{}<urn:modify>true</urn:modify>"#,
            escape(pod),
            c.spec()
        );
        self.task_call(
            s,
            "ConfigureStorageDrsForPod_Task",
            "StorageResourceManager",
            &srm,
            &args,
        )
        .await
    }

    /// Deletes an empty datastore cluster; the task.
    pub async fn delete_storage_pod(&self, s: &Session, pod: &str) -> Result<String> {
        check("datastore cluster", pod)?;
        let kids = self.property(s, "StoragePod", pod, "childEntity").await?;
        if kids.is_some_and(|k| k.elements().next().is_some()) {
            return Err(conflict(
                "the datastore cluster has datastores: take them out first",
            ));
        }
        self.task_call(s, "Destroy_Task", "StoragePod", pod, "")
            .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::xml;

    #[test]
    fn reads_and_writes_sdrs() {
        let e = xml::parse(r#"<val><storageDrsConfig><podConfig><enabled>true</enabled><ioLoadBalanceEnabled>false</ioLoadBalanceEnabled><defaultVmBehavior>automated</defaultVmBehavior><loadBalanceInterval>240</loadBalanceInterval><spaceLoadBalanceConfig><spaceUtilizationThreshold>85</spaceUtilizationThreshold></spaceLoadBalanceConfig></podConfig></storageDrsConfig></val>"#).unwrap();
        let c = sdrs_of(Some(&e));
        assert_eq!(
            c,
            SdrsSettings {
                enabled: true,
                automation: "automated".into(),
                space_threshold: 85,
                interval_minutes: 240
            }
        );
        assert!(c.spec().contains("<urn:enabled>true</urn:enabled><urn:defaultVmBehavior>automated</urn:defaultVmBehavior><urn:loadBalanceInterval>240</urn:loadBalanceInterval><urn:spaceLoadBalanceConfig><urn:spaceUtilizationThreshold>85"));
        assert_eq!(sdrs_of(None).automation, "manual");
        let mut bad = c.clone();
        bad.space_threshold = 40;
        assert!(bad.check().is_err());
        bad.space_threshold = 80;
        bad.automation = "auto".into();
        assert!(bad.check().is_err());
        assert!(list_of("Datastore", &["datastore-1".into(), "x<y".into()]).is_err());
    }
}
