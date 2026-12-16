//! VM storage policies through the Storage Policy (SPBM) API at `/pbm/sdk`: their rules
//! (`PbmRetrieveContent`), new vSAN policies (`PbmCreate`), name / description / vSAN rule
//! changes (`PbmUpdate`) and deletes (`PbmDelete`). The vim25 session is passed in the SOAP
//! header (`vcSessionCookie`); no other credential is used. Listing stays on the Automation
//! REST API (`/api/vcenter/storage/policies`).

use reqwest::StatusCode;
use serde::{Deserialize, Serialize};

use crate::{
    Error, Result, Session, Vsphere,
    soap::{self, escape},
    vim::bad,
    xml::{self, Element},
};

/// SOAPAction version of the SPBM API.
const PBM_VERSION: &str = "2.0";

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct PolicyRules {
    pub id: String,
    pub name: String,
    pub description: String,
    /// Created by vCenter (`isDefault`, `systemCreatedProfileType`): read only.
    pub system: bool,
    pub category: String,
    /// Each rule set (sub-profile) with its rules; rule sets are alternatives (OR).
    pub rule_sets: Vec<RuleSet>,
    /// The vSAN rules, when the policy is a single vSAN rule set Rassvet can edit.
    pub vsan: Option<VsanRules>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct RuleSet {
    pub name: String,
    pub rules: Vec<Rule>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Rule {
    pub namespace: String,
    pub id: String,
    pub value: String,
}

/// The vSAN capabilities Rassvet writes (namespace `VSAN`).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct VsanRules {
    /// `hostFailuresToTolerate`: 0–3.
    pub failures_to_tolerate: u32,
    /// `replicaPreference`: `mirroring` (RAID-1) or `erasure` (RAID-5/6).
    pub raid: String,
    /// `stripeWidth`: disk stripes per object, 1–12.
    pub stripe_width: u32,
    /// `proportionalCapacity`: object space reservation, 0–100 %.
    pub space_reservation: u32,
    /// `forceProvisioning`.
    pub force_provisioning: bool,
}

const MIRRORING: &str = "RAID-1 (Mirroring) - Performance";
const ERASURE: &str = "RAID-5/6 (Erasure Coding) - Capacity";
const VSAN_IDS: &[&str] = &[
    "hostFailuresToTolerate",
    "replicaPreference",
    "stripeWidth",
    "proportionalCapacity",
    "forceProvisioning",
];

impl VsanRules {
    pub fn check(&self) -> Result<()> {
        if self.failures_to_tolerate > 3 {
            return Err(bad("failures to tolerate is 0–3"));
        }
        match self.raid.as_str() {
            "mirroring" => {}
            "erasure" if (1..=2).contains(&self.failures_to_tolerate) => {}
            "erasure" => {
                return Err(bad(
                    "erasure coding tolerates 1 (RAID-5) or 2 (RAID-6) failures",
                ));
            }
            _ => return Err(bad("RAID is mirroring or erasure")),
        }
        if !(1..=12).contains(&self.stripe_width) {
            return Err(bad("stripes per object is 1–12"));
        }
        if self.space_reservation > 100 {
            return Err(bad("space reservation is 0–100 %"));
        }
        Ok(())
    }

    fn constraints(&self) -> String {
        let cap = |id: &str, ty: &str, v: &str| {
            format!(
                r#"<pbm:capability><pbm:id><pbm:namespace>VSAN</pbm:namespace><pbm:id>{id}</pbm:id></pbm:id><pbm:constraint><pbm:propertyInstance><pbm:id>{id}</pbm:id><pbm:value xsi:type="xsd:{ty}">{}</pbm:value></pbm:propertyInstance></pbm:constraint></pbm:capability>"#,
                escape(v)
            )
        };
        let raid = if self.raid == "erasure" {
            ERASURE
        } else {
            MIRRORING
        };
        format!(
            r#"<pbm:constraints xsi:type="pbm:PbmCapabilitySubProfileConstraints"><pbm:subProfiles><pbm:name>VSAN</pbm:name>{}{}{}{}{}</pbm:subProfiles></pbm:constraints>"#,
            cap(
                "hostFailuresToTolerate",
                "int",
                &self.failures_to_tolerate.to_string()
            ),
            cap("replicaPreference", "string", raid),
            cap("stripeWidth", "int", &self.stripe_width.to_string()),
            cap(
                "proportionalCapacity",
                "int",
                &self.space_reservation.to_string()
            ),
            cap(
                "forceProvisioning",
                "boolean",
                if self.force_provisioning {
                    "true"
                } else {
                    "false"
                }
            ),
        )
    }
}

pub fn policy_name_ok(n: &str) -> bool {
    (1..=80).contains(&n.chars().count())
        && n.trim() == n
        && !n
            .chars()
            .any(|c| c.is_control() || matches!(c, '<' | '>' | '&'))
}

fn description_ok(d: &str) -> bool {
    d.chars().count() <= 512 && !d.chars().any(|c| c.is_control() && c != '\n')
}

/// A profile id as vCenter writes them (UUIDs, `aa6d5a82-…`).
pub fn profile_id_ok(id: &str) -> bool {
    (1..=64).contains(&id.len()) && id.chars().all(|c| c.is_ascii_hexdigit() || c == '-')
}

fn envelope(cookie: &str, body: &str) -> String {
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?><soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:pbm="urn:pbm" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema"><soapenv:Header><vcSessionCookie>{}</vcSessionCookie></soapenv:Header><soapenv:Body>{body}</soapenv:Body></soapenv:Envelope>"#,
        escape(cookie)
    )
}

fn rules_of(p: &Element) -> PolicyRules {
    let mut rule_sets = vec![];
    if let Some(c) = p.child("constraints") {
        for sp in c.all("subProfiles") {
            let mut rules = vec![];
            for cap in sp.all("capability") {
                let uid = cap.child("id");
                let ns = uid
                    .and_then(|u| u.child_text("namespace"))
                    .unwrap_or_default();
                for ci in cap.all("constraint") {
                    for pi in ci.all("propertyInstance") {
                        let v = pi.child("value");
                        // Ranges and discrete sets are shown as their values joined.
                        let value = match v {
                            Some(v) if v.elements().next().is_some() => v
                                .elements()
                                .flat_map(|e| {
                                    let t = e.text();
                                    if t.is_empty() {
                                        e.elements().map(Element::text).collect::<Vec<_>>()
                                    } else {
                                        vec![t]
                                    }
                                })
                                .collect::<Vec<_>>()
                                .join(", "),
                            Some(v) => v.text(),
                            None => String::new(),
                        };
                        rules.push(Rule {
                            namespace: ns.clone(),
                            id: pi.child_text("id").unwrap_or_default(),
                            value,
                        });
                    }
                }
            }
            rule_sets.push(RuleSet {
                name: sp.child_text("name").unwrap_or_default(),
                rules,
            });
        }
    }
    let vsan = match rule_sets.as_slice() {
        [one]
            if !one.rules.is_empty()
                && one
                    .rules
                    .iter()
                    .all(|r| r.namespace == "VSAN" && VSAN_IDS.contains(&r.id.as_str())) =>
        {
            let get = |id: &str| {
                one.rules
                    .iter()
                    .find(|r| r.id == id)
                    .map(|r| r.value.as_str())
            };
            let num = |id: &str, d: u32| get(id).and_then(|v| v.parse().ok()).unwrap_or(d);
            Some(VsanRules {
                failures_to_tolerate: num("hostFailuresToTolerate", 1),
                raid: if get("replicaPreference").is_some_and(|v| v.contains("Erasure")) {
                    "erasure".into()
                } else {
                    "mirroring".into()
                },
                stripe_width: num("stripeWidth", 1),
                space_reservation: num("proportionalCapacity", 0),
                force_provisioning: get("forceProvisioning") == Some("true"),
            })
        }
        _ => None,
    };
    PolicyRules {
        id: p
            .child("profileId")
            .and_then(|i| i.child_text("uniqueId"))
            .unwrap_or_default(),
        name: p.child_text("name").unwrap_or_default(),
        description: p.child_text("description").unwrap_or_default(),
        system: p.child_text("isDefault").as_deref() == Some("true")
            || p.child_text("systemCreatedProfileType")
                .is_some_and(|t| !t.is_empty()),
        category: p.child_text("profileCategory").unwrap_or_default(),
        rule_sets,
        vsan,
    }
}

impl Vsphere {
    async fn pbm_call(&self, s: &Session, body: &str) -> Result<Element> {
        let v = self.vim(s)?;
        let (_, text) = soap::post(
            &self.http,
            &format!("{}/pbm/sdk", self.base),
            &format!("urn:pbm/{PBM_VERSION}"),
            None,
            envelope(&v.cookie, body),
        )
        .await?;
        xml::parse(&text).ok_or_else(|| Error::InvalidResponse("unreadable SPBM answer".into()))
    }

    async fn profile_manager(&self, s: &Session) -> Result<String> {
        let root = self
            .pbm_call(
                s,
                r#"<pbm:PbmRetrieveServiceContent><pbm:_this type="PbmServiceInstance">ServiceInstance</pbm:_this></pbm:PbmRetrieveServiceContent>"#,
            )
            .await?;
        root.find("profileManager")
            .map(Element::text)
            .filter(|t| crate::vim::moref_ok(t))
            .ok_or_else(|| Error::InvalidResponse("SPBM answered no profile manager".into()))
    }

    async fn profile(&self, s: &Session, pm: &str, id: &str) -> Result<PolicyRules> {
        if !profile_id_ok(id) {
            return Err(bad("invalid storage policy id"));
        }
        let root = self
            .pbm_call(
                s,
                &format!(
                    r#"<pbm:PbmRetrieveContent><pbm:_this type="PbmProfileProfileManager">{}</pbm:_this><pbm:profileIds><pbm:uniqueId>{}</pbm:uniqueId></pbm:profileIds></pbm:PbmRetrieveContent>"#,
                    escape(pm),
                    escape(id)
                ),
            )
            .await?;
        root.find("PbmRetrieveContentResponse")
            .and_then(|r| r.child("returnval"))
            .map(rules_of)
            .ok_or_else(|| Error::Api {
                status: StatusCode::NOT_FOUND,
                message: format!("storage policy {id} not found"),
            })
    }

    /// A storage policy with its rules.
    pub async fn policy_rules(&self, s: &Session, id: &str) -> Result<PolicyRules> {
        let pm = self.profile_manager(s).await?;
        self.profile(s, &pm, id).await
    }

    /// A new vSAN storage policy; its id.
    pub async fn create_vsan_policy(
        &self,
        s: &Session,
        name: &str,
        description: &str,
        rules: &VsanRules,
    ) -> Result<String> {
        if !policy_name_ok(name) {
            return Err(bad("invalid storage policy name"));
        }
        if !description_ok(description) {
            return Err(bad("the description is too long"));
        }
        rules.check()?;
        let pm = self.profile_manager(s).await?;
        let root = self
            .pbm_call(
                s,
                &format!(
                    r#"<pbm:PbmCreate><pbm:_this type="PbmProfileProfileManager">{}</pbm:_this><pbm:createSpec><pbm:name>{}</pbm:name><pbm:description>{}</pbm:description><pbm:category>REQUIREMENT</pbm:category><pbm:resourceType><pbm:resourceType>STORAGE</pbm:resourceType></pbm:resourceType>{}</pbm:createSpec></pbm:PbmCreate>"#,
                    escape(&pm),
                    escape(name),
                    escape(description),
                    rules.constraints()
                ),
            )
            .await?;
        root.find("returnval")
            .and_then(|r| r.child_text("uniqueId"))
            .filter(|t| profile_id_ok(t))
            .ok_or_else(|| Error::InvalidResponse("PbmCreate answered no policy id".into()))
    }

    /// Renames / describes a policy, and replaces its vSAN rules when given.
    pub async fn update_policy(
        &self,
        s: &Session,
        id: &str,
        name: &str,
        description: &str,
        rules: Option<&VsanRules>,
    ) -> Result<()> {
        if !policy_name_ok(name) {
            return Err(bad("invalid storage policy name"));
        }
        if !description_ok(description) {
            return Err(bad("the description is too long"));
        }
        if let Some(r) = rules {
            r.check()?;
        }
        let pm = self.profile_manager(s).await?;
        let cur = self.profile(s, &pm, id).await?;
        if cur.system {
            return Err(Error::Api {
                status: StatusCode::CONFLICT,
                message: "a policy vCenter created can't be changed: duplicate it instead".into(),
            });
        }
        if rules.is_some() && cur.vsan.is_none() {
            return Err(Error::Api {
                status: StatusCode::CONFLICT,
                message: "this policy has rules other than vSAN ones: change them in vCenter"
                    .into(),
            });
        }
        self.pbm_call(
            s,
            &format!(
                r#"<pbm:PbmUpdate><pbm:_this type="PbmProfileProfileManager">{}</pbm:_this><pbm:profileId><pbm:uniqueId>{}</pbm:uniqueId></pbm:profileId><pbm:updateSpec><pbm:name>{}</pbm:name><pbm:description>{}</pbm:description>{}</pbm:updateSpec></pbm:PbmUpdate>"#,
                escape(&pm),
                escape(id),
                escape(name),
                escape(description),
                rules.map(VsanRules::constraints).unwrap_or_default()
            ),
        )
        .await
        .map(|_| ())
    }

    /// Deletes a policy no VM or disk uses.
    pub async fn delete_policy(&self, s: &Session, id: &str) -> Result<()> {
        let pm = self.profile_manager(s).await?;
        let cur = self.profile(s, &pm, id).await?;
        if cur.system {
            return Err(Error::Api {
                status: StatusCode::CONFLICT,
                message: "a policy vCenter created can't be deleted".into(),
            });
        }
        let root = self
            .pbm_call(
                s,
                &format!(
                    r#"<pbm:PbmDelete><pbm:_this type="PbmProfileProfileManager">{}</pbm:_this><pbm:profileId><pbm:uniqueId>{}</pbm:uniqueId></pbm:profileId></pbm:PbmDelete>"#,
                    escape(&pm),
                    escape(id)
                ),
            )
            .await?;
        // Each outcome carries a fault when that profile wasn't deleted.
        if let Some(f) = root.find("PbmDeleteResponse").and_then(|r| r.find("fault")) {
            let msg = f
                .find("localizedMessage")
                .map(Element::text)
                .filter(|m| !m.is_empty())
                .unwrap_or_else(|| "the policy is in use".into());
            return Err(Error::Api {
                status: StatusCode::CONFLICT,
                message: msg,
            });
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_and_writes_rules() {
        let x = xml::parse(r#"<Envelope><PbmRetrieveContentResponse xmlns="urn:pbm"><returnval xsi:type="PbmCapabilityProfile"><profileId><uniqueId>aa6d5a82-1c88-45da-85d3-3d74b91a5bad</uniqueId></profileId><name>Gold</name><description>d</description><resourceType><resourceType>STORAGE</resourceType></resourceType><profileCategory>REQUIREMENT</profileCategory><constraints xsi:type="PbmCapabilitySubProfileConstraints"><subProfiles><name>VSAN</name><capability><id><namespace>VSAN</namespace><id>hostFailuresToTolerate</id></id><constraint><propertyInstance><id>hostFailuresToTolerate</id><value xsi:type="xsd:int">2</value></propertyInstance></constraint></capability><capability><id><namespace>VSAN</namespace><id>replicaPreference</id></id><constraint><propertyInstance><id>replicaPreference</id><value xsi:type="xsd:string">RAID-5/6 (Erasure Coding) - Capacity</value></propertyInstance></constraint></capability></subProfiles></constraints><isDefault>false</isDefault></returnval></PbmRetrieveContentResponse></Envelope>"#).unwrap();
        let p = rules_of(x.find("returnval").unwrap());
        assert_eq!(p.id, "aa6d5a82-1c88-45da-85d3-3d74b91a5bad");
        assert!(!p.system);
        assert_eq!(p.rule_sets[0].rules.len(), 2);
        let v = p.vsan.unwrap();
        assert_eq!((v.failures_to_tolerate, v.raid.as_str()), (2, "erasure"));
        assert!(v.check().is_ok());
        let c = v.constraints();
        assert!(c.contains(r#"<pbm:id><pbm:namespace>VSAN</pbm:namespace><pbm:id>hostFailuresToTolerate</pbm:id></pbm:id><pbm:constraint><pbm:propertyInstance><pbm:id>hostFailuresToTolerate</pbm:id><pbm:value xsi:type="xsd:int">2</pbm:value>"#));
        let mut bad = v.clone();
        bad.failures_to_tolerate = 3;
        assert!(bad.check().is_err());
        assert!(profile_id_ok("aa6d5a82-1c88") && !profile_id_ok("../x"));
        assert!(envelope("a&b", "").contains("<vcSessionCookie>a&amp;b</vcSessionCookie>"));
    }
}
