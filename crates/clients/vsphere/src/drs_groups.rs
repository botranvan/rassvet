//! DRS VM groups and host groups of a cluster (`configurationEx.group`), which VM-host rules
//! name: list, create, change members, delete (vCenter refuses a group a rule still uses).

use serde::{Deserialize, Serialize};

use crate::{
    Result, Session, Vsphere,
    soap::escape,
    vim::{NamedRef, bad, check, group_name_ok},
};

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct DrsGroup {
    pub name: String,
    /// `vm` or `host`.
    pub kind: String,
    pub members: Vec<NamedRef>,
}

#[derive(Debug, Clone, Deserialize, PartialEq)]
pub struct DrsGroupSpec {
    pub name: String,
    pub kind: String,
    pub members: Vec<String>,
}

pub const MAX_MEMBERS: usize = 500;

impl DrsGroupSpec {
    pub fn check(&self) -> Result<()> {
        if !group_name_ok(&self.name) {
            return Err(bad("the group name must be 1 to 80 characters"));
        }
        if !matches!(self.kind.as_str(), "vm" | "host") {
            return Err(bad("the group kind must be vm or host"));
        }
        if self.members.len() > MAX_MEMBERS {
            return Err(bad("a group holds at most 500 members"));
        }
        let mut seen = std::collections::HashSet::new();
        for m in &self.members {
            check(if self.kind == "vm" { "VM" } else { "host" }, m)?;
            if !seen.insert(m) {
                return Err(bad("a member is listed twice"));
            }
        }
        Ok(())
    }

    /// `ClusterGroupInfo` (name, …) then `vm` or `host` references.
    fn xml(&self) -> String {
        let (ty, tag, mo) = if self.kind == "vm" {
            ("ClusterVmGroup", "vm", "VirtualMachine")
        } else {
            ("ClusterHostGroup", "host", "HostSystem")
        };
        let mut s = format!(
            r#"<urn:info xsi:type="urn:{ty}"><urn:name>{}</urn:name>"#,
            escape(self.name.trim())
        );
        for m in &self.members {
            s.push_str(&format!(
                r#"<urn:{tag} type="{mo}">{}</urn:{tag}>"#,
                escape(m)
            ));
        }
        s.push_str("</urn:info>");
        s
    }
}

fn group(e: &crate::xml::Element) -> Option<DrsGroup> {
    let ty = e.attr("type").unwrap_or_default();
    let (kind, tag) = match ty.rsplit(':').next().unwrap_or(ty) {
        "ClusterVmGroup" => ("vm", "vm"),
        "ClusterHostGroup" => ("host", "host"),
        _ => return None,
    };
    Some(DrsGroup {
        name: e.child_text("name").unwrap_or_default(),
        kind: kind.into(),
        members: e
            .all(tag)
            .map(|m| NamedRef {
                id: m.text(),
                name: String::new(),
            })
            .collect(),
    })
}

impl Vsphere {
    /// VM and host groups of a cluster, with member names.
    pub async fn drs_groups(&self, s: &Session, cluster: &str) -> Result<Vec<DrsGroup>> {
        check("cluster", cluster)?;
        let Some(c) = self
            .property(s, "ClusterComputeResource", cluster, "configurationEx")
            .await?
        else {
            return Ok(vec![]);
        };
        let mut groups: Vec<DrsGroup> = c.all("group").filter_map(group).collect();
        let mut objs: Vec<(String, String)> = groups
            .iter()
            .flat_map(|g| {
                let ty = if g.kind == "vm" {
                    "VirtualMachine"
                } else {
                    "HostSystem"
                };
                g.members.iter().map(move |m| (ty.to_owned(), m.id.clone()))
            })
            .collect();
        objs.sort();
        objs.dedup();
        if !objs.is_empty() {
            let names = self.names(s, &objs, |_| "name").await?;
            for g in &mut groups {
                for m in &mut g.members {
                    m.name = names.get(&m.id).cloned().unwrap_or_else(|| m.id.clone());
                }
            }
        }
        groups.sort_by_key(|g| (g.kind.clone(), g.name.to_lowercase()));
        Ok(groups)
    }

    async fn group_spec(&self, s: &Session, cluster: &str, spec: &str) -> Result<String> {
        check("cluster", cluster)?;
        // ClusterConfigSpecEx: groupSpec comes after rulesSpec and the vSAN / DPM fields,
        // all left out.
        let args = format!(
            r#"<urn:spec xsi:type="urn:ClusterConfigSpecEx"><urn:groupSpec>{spec}</urn:groupSpec></urn:spec><urn:modify>true</urn:modify>"#
        );
        self.task_call(
            s,
            "ReconfigureComputeResource_Task",
            "ClusterComputeResource",
            cluster,
            &args,
        )
        .await
    }

    pub async fn add_drs_group(
        &self,
        s: &Session,
        cluster: &str,
        g: &DrsGroupSpec,
    ) -> Result<String> {
        g.check()?;
        let spec = format!("<urn:operation>add</urn:operation>{}", g.xml());
        self.group_spec(s, cluster, &spec).await
    }

    /// Replaces the members of group `g.name` (groups are keyed by name).
    pub async fn edit_drs_group(
        &self,
        s: &Session,
        cluster: &str,
        g: &DrsGroupSpec,
    ) -> Result<String> {
        g.check()?;
        let spec = format!("<urn:operation>edit</urn:operation>{}", g.xml());
        self.group_spec(s, cluster, &spec).await
    }

    pub async fn remove_drs_group(&self, s: &Session, cluster: &str, name: &str) -> Result<String> {
        if !group_name_ok(name) {
            return Err(bad("invalid group name"));
        }
        let spec = format!(
            r#"<urn:operation>remove</urn:operation><urn:removeKey xsi:type="xsd:string">{}</urn:removeKey>"#,
            escape(name.trim())
        );
        self.group_spec(s, cluster, &spec).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::xml;

    #[test]
    fn groups() {
        let x = xml::parse(r#"<Envelope><val><group xsi:type="ClusterVmGroup"><name>ml</name><userCreated>true</userCreated><vm type="VirtualMachine">vm-7</vm></group><group xsi:type="ClusterHostGroup"><name>gpu</name><host type="HostSystem">host-1</host><host type="HostSystem">host-2</host></group></val></Envelope>"#).unwrap();
        let g: Vec<DrsGroup> = x
            .find("val")
            .unwrap()
            .all("group")
            .filter_map(group)
            .collect();
        assert_eq!((g[0].kind.as_str(), g[0].members.len()), ("vm", 1));
        assert_eq!((g[1].kind.as_str(), g[1].members.len()), ("host", 2));
        let spec = DrsGroupSpec {
            name: "gpu".into(),
            kind: "host".into(),
            members: vec!["host-1".into()],
        };
        assert!(spec.check().is_ok());
        assert_eq!(
            spec.xml(),
            r#"<urn:info xsi:type="urn:ClusterHostGroup"><urn:name>gpu</urn:name><urn:host type="HostSystem">host-1</urn:host></urn:info>"#
        );
        assert!(
            DrsGroupSpec {
                kind: "pool".into(),
                ..spec.clone()
            }
            .check()
            .is_err()
        );
        assert!(
            DrsGroupSpec {
                members: vec!["host-1".into(), "host-1".into()],
                ..spec
            }
            .check()
            .is_err()
        );
    }
}
