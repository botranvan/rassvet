//! VM upkeep through vim25: pending VM questions (`runtime.question`, `AnswerVM`) and the VM
//! compatibility (virtual hardware version): the versions its host can run
//! (`EnvironmentBrowser.QueryConfigOptionDescriptor`), `UpgradeVM_Task`, and an upgrade
//! scheduled for the next power cycle (`config.scheduledHardwareUpgradeInfo`).

use reqwest::StatusCode;
use serde::{Deserialize, Serialize};

use crate::{
    Error, Result, Session, Vsphere,
    soap::escape,
    vim::{bad, check, moref_ok},
    xml::Element,
};

/// A question a VM waits on (it doesn't run on until answered), such as "moved or copied?".
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct VmQuestion {
    pub id: String,
    pub text: String,
    pub choices: Vec<Choice>,
    /// Index into `choices` of the default answer.
    pub default: Option<usize>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Choice {
    pub key: String,
    pub label: String,
}

/// The VM's virtual hardware version and what it can be upgraded to.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Compatibility {
    /// E.g. `vmx-19`.
    pub version: String,
    /// Description of the current version, when the host knows it.
    pub label: Option<String>,
    /// Newer versions the VM's host supports, newest first.
    pub upgrades: Vec<HwVersion>,
    pub scheduled: Option<Scheduled>,
    /// `runtime.powerState`.
    pub power_state: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct HwVersion {
    pub key: String,
    pub label: String,
    pub default: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Scheduled {
    /// `onSoftPowerOff` (after a guest shutdown) or `always` (at the next power off).
    pub policy: String,
    #[serde(default)]
    pub version: Option<String>,
    /// vCenter's status of the last scheduled upgrade (`none`, `pending`, `success`, `failed`).
    #[serde(default)]
    pub status: Option<String>,
}

/// Upgrade policies a schedule can take; `never` cancels one.
pub const POLICIES: [&str; 3] = ["never", "onSoftPowerOff", "always"];

/// `vmx-19` → 19.
pub fn hw_number(key: &str) -> Option<u32> {
    key.strip_prefix("vmx-")?.parse().ok()
}

fn version_ok(key: &str) -> bool {
    hw_number(key).is_some_and(|n| (3..=99).contains(&n))
}

fn question(val: &Element) -> Option<VmQuestion> {
    let id = val.child_text("id").filter(|t| !t.is_empty())?;
    let choice = val.child("choice");
    let choices: Vec<Choice> = choice
        .map(|c| {
            c.all("choiceInfo")
                .filter_map(|i| {
                    Some(Choice {
                        key: i.child_text("key")?,
                        label: i
                            .child_text("label")
                            .or_else(|| i.child_text("summary"))
                            .unwrap_or_default(),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    let mut text = val.child_text("text").unwrap_or_default();
    if text.is_empty() {
        text = val
            .all("message")
            .filter_map(|m| m.child_text("text"))
            .collect::<Vec<_>>()
            .join("\n");
    }
    let default = choice
        .and_then(|c| c.child_text("defaultIndex"))
        .and_then(|d| d.parse().ok())
        .filter(|i: &usize| *i < choices.len());
    Some(VmQuestion {
        id,
        text,
        choices,
        default,
    })
}

fn conflict(m: impl Into<String>) -> Error {
    Error::Api {
        status: StatusCode::CONFLICT,
        message: m.into(),
    }
}

impl Vsphere {
    /// The question the VM waits on, if any.
    pub async fn vm_question(&self, s: &Session, vm: &str) -> Result<Option<VmQuestion>> {
        check("VM", vm)?;
        Ok(self
            .property(s, "VirtualMachine", vm, "runtime.question")
            .await?
            .as_ref()
            .and_then(question))
    }

    /// `AnswerVM`, only with the id and one of the choices of the question pending now
    /// (409 when it was answered meanwhile or another question came up).
    pub async fn answer_vm(&self, s: &Session, vm: &str, id: &str, choice: &str) -> Result<()> {
        let q = self
            .vm_question(s, vm)
            .await?
            .ok_or_else(|| conflict("the virtual machine has no question to answer"))?;
        if q.id != id {
            return Err(conflict("the question changed meanwhile: look at it again"));
        }
        if !q.choices.iter().any(|c| c.key == choice) {
            return Err(bad("not one of the question's answers"));
        }
        self.vim_call(
            s,
            &format!(
                r#"<urn:AnswerVM><urn:_this type="VirtualMachine">{}</urn:_this><urn:questionId>{}</urn:questionId><urn:answerChoice>{}</urn:answerChoice></urn:AnswerVM>"#,
                escape(vm),
                escape(id),
                escape(choice)
            ),
        )
        .await
        .map(|_| ())
    }

    /// The VM's hardware version, the newer ones its host supports and any scheduled upgrade.
    pub async fn compatibility(&self, s: &Session, vm: &str) -> Result<Compatibility> {
        check("VM", vm)?;
        let objs = [("VirtualMachine".to_owned(), vm.to_owned())];
        let got = self
            .properties_many(
                s,
                &objs,
                &[(
                    "VirtualMachine",
                    &[
                        "config.version",
                        "config.scheduledHardwareUpgradeInfo",
                        "environmentBrowser",
                        "runtime.powerState",
                    ],
                )],
            )
            .await?;
        let o = got.first().ok_or_else(|| Error::Api {
            status: StatusCode::NOT_FOUND,
            message: format!("VM {vm} not found"),
        })?;
        let version = o
            .get("config.version")
            .map(Element::text)
            .unwrap_or_default();
        let scheduled = o.get("config.scheduledHardwareUpgradeInfo").and_then(|e| {
            let policy = e.child_text("upgradePolicy")?;
            (policy != "never").then(|| Scheduled {
                policy,
                version: e.child_text("versionKey"),
                status: e.child_text("scheduledHardwareUpgradeStatus"),
            })
        });
        let power_state = o
            .get("runtime.powerState")
            .map(Element::text)
            .unwrap_or_default();
        let mut label = None;
        let mut upgrades = vec![];
        if let Some(eb) = o
            .get("environmentBrowser")
            .map(Element::text)
            .filter(|t| moref_ok(t))
        {
            let root = self
                .vim_call(
                    s,
                    &format!(
                        r#"<urn:QueryConfigOptionDescriptor><urn:_this type="EnvironmentBrowser">{}</urn:_this></urn:QueryConfigOptionDescriptor>"#,
                        escape(&eb)
                    ),
                )
                .await?;
            let now = hw_number(&version).unwrap_or(0);
            let body = root
                .find("QueryConfigOptionDescriptorResponse")
                .unwrap_or(&root);
            for d in body.all("returnval") {
                let Some(key) = d.child_text("key") else {
                    continue;
                };
                let text = d.child_text("description").unwrap_or_default();
                if key == version {
                    label = Some(text.clone());
                }
                let n = hw_number(&key).unwrap_or(0);
                if n > now && d.child_text("upgradeSupported").as_deref() != Some("false") {
                    upgrades.push(HwVersion {
                        key,
                        label: text,
                        default: d.child_text("defaultConfigOption").as_deref() == Some("true"),
                    });
                }
            }
            upgrades.sort_by_key(|u| std::cmp::Reverse(hw_number(&u.key)));
        }
        Ok(Compatibility {
            version,
            label,
            upgrades,
            scheduled,
            power_state,
        })
    }

    /// Checks `version` is a newer version the VM's host supports.
    async fn upgrade_target(&self, s: &Session, vm: &str, version: &str) -> Result<Compatibility> {
        if !version_ok(version) {
            return Err(bad("the version must look like vmx-19"));
        }
        let c = self.compatibility(s, vm).await?;
        if !c.upgrades.iter().any(|u| u.key == version) {
            return Err(bad(&format!(
                "{version} is not a newer version the virtual machine's host supports"
            )));
        }
        Ok(c)
    }

    /// `UpgradeVM_Task` on a powered-off VM. Can't be undone.
    pub async fn upgrade_vm(&self, s: &Session, vm: &str, version: &str) -> Result<String> {
        let c = self.upgrade_target(s, vm, version).await?;
        if c.power_state != "poweredOff" {
            return Err(conflict(
                "power the virtual machine off first, or schedule the upgrade",
            ));
        }
        self.task_call(
            s,
            "UpgradeVM_Task",
            "VirtualMachine",
            vm,
            &format!("<urn:version>{}</urn:version>", escape(version)),
        )
        .await
    }

    /// Schedules (`onSoftPowerOff` / `always`) or cancels (`never`) an upgrade at the next
    /// power cycle (`ReconfigVM_Task` with `scheduledHardwareUpgradeInfo`).
    pub async fn schedule_upgrade(
        &self,
        s: &Session,
        vm: &str,
        policy: &str,
        version: Option<&str>,
    ) -> Result<String> {
        if !POLICIES.contains(&policy) {
            return Err(bad("unknown upgrade policy"));
        }
        let key = match (policy, version) {
            ("never", _) => {
                check("VM", vm)?;
                None
            }
            (_, Some(v)) => {
                self.upgrade_target(s, vm, v).await?;
                Some(v)
            }
            (_, None) => return Err(bad("choose the version to upgrade to")),
        };
        let args = format!(
            "<urn:spec><urn:scheduledHardwareUpgradeInfo><urn:upgradePolicy>{}</urn:upgradePolicy>{}</urn:scheduledHardwareUpgradeInfo></urn:spec>",
            escape(policy),
            key.map(|k| format!("<urn:versionKey>{}</urn:versionKey>", escape(k)))
                .unwrap_or_default()
        );
        self.task_call(s, "ReconfigVM_Task", "VirtualMachine", vm, &args)
            .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::xml::parse;

    #[test]
    fn versions() {
        assert_eq!(hw_number("vmx-21"), Some(21));
        assert_eq!(hw_number("vmx-"), None);
        assert!(version_ok("vmx-19"));
        assert!(!version_ok("vmx-19<x>"));
        assert!(!version_ok("19"));
        assert!(!version_ok("vmx-1000"));
    }

    #[test]
    fn parses_question() {
        let e = parse(
            r#"<val><id>52</id><text>Did you move or copy it?</text><choice><choiceInfo><key>0</key><label>Cancel</label><summary>Cancel</summary></choiceInfo><choiceInfo><key>1</key><label>I Moved It</label><summary>I Moved It</summary></choiceInfo><choiceInfo><key>2</key><label>I Copied It</label><summary>I Copied It</summary></choiceInfo><defaultIndex>2</defaultIndex></choice></val>"#,
        )
        .unwrap();
        let q = question(&e).unwrap();
        assert_eq!(q.id, "52");
        assert_eq!(q.choices.len(), 3);
        assert_eq!(q.choices[1].label, "I Moved It");
        assert_eq!(q.default, Some(2));
        let none = parse("<val><text>x</text></val>").unwrap();
        assert!(question(&none).is_none());
    }
}
