//! Alarm definitions (vim25 `AlarmManager.GetAlarm` / `CreateAlarm`, `Alarm.info`,
//! `Alarm.ReconfigureAlarm`, `Alarm.RemoveAlarm`): those defined on the root folder, which
//! apply to the whole vCenter. New alarms watch CPU or memory usage of VMs or hosts
//! (`MetricAlarmExpression`) and can send an email (`SendEmailAction`). Built-in alarms
//! (with a `systemName`) can be turned off or renamed, not removed.

use reqwest::StatusCode;
use serde::{Deserialize, Serialize};

use crate::{
    Error, Result, Session, Vsphere,
    host_network::as_arg,
    soap::escape,
    vim::{bad, check, moref_ok, perf_counters},
    xml::{Element, Node},
};

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct AlarmDefinition {
    pub id: String,
    pub name: String,
    pub description: String,
    pub enabled: bool,
    /// Built in (it has a `systemName`): it can be turned off, not removed.
    pub system: bool,
    /// What triggers it: `metric`, `state`, `event`, or `mixed`.
    pub kind: String,
    /// The object types its expressions watch (`VirtualMachine`, `HostSystem`, ...).
    pub targets: Vec<String>,
    /// Email addresses of its `SendEmailAction`s.
    pub email: Vec<String>,
    pub modified: Option<String>,
    pub modified_by: Option<String>,
}

/// A new usage alarm.
#[derive(Debug, Clone, Deserialize)]
pub struct NewUsageAlarm {
    pub name: String,
    #[serde(default)]
    pub description: String,
    /// `VirtualMachine` or `HostSystem`.
    pub target: String,
    /// `cpu` or `memory`.
    pub metric: String,
    /// Warning and alert levels, in percent.
    pub warning: u32,
    pub alert: u32,
    /// How long the usage must stay above the level, in seconds.
    pub for_seconds: u32,
    /// Addresses to email when the alarm turns red.
    #[serde(default)]
    pub email: Vec<String>,
}

/// Name, description and on/off of an alarm.
#[derive(Debug, Clone, Deserialize)]
pub struct AlarmChange {
    pub name: String,
    #[serde(default)]
    pub description: String,
    pub enabled: bool,
}

/// The `AlarmSpec` fields, in schema order: the rest of `AlarmInfo` is dropped.
const SPEC_FIELDS: &[&str] = &[
    "name",
    "systemName",
    "description",
    "enabled",
    "expression",
    "action",
    "actionFrequency",
    "setting",
];

pub fn alarm_name_ok(n: &str) -> bool {
    (1..=80).contains(&n.chars().count())
        && n.trim() == n
        && !n
            .chars()
            .any(|c| c.is_control() || matches!(c, '<' | '>' | '&'))
}

fn description_ok(d: &str) -> bool {
    d.chars().count() <= 256 && !d.chars().any(|c| c.is_control() && c != '\n')
}

pub fn email_ok(e: &str) -> bool {
    let Some((user, host)) = e.split_once('@') else {
        return false;
    };
    e.len() <= 254
        && !user.is_empty()
        && user
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "._%+-".contains(c))
        && host.contains('.')
        && host
            .split('.')
            .all(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_alphanumeric() || c == '-'))
}

impl NewUsageAlarm {
    pub fn check(&self) -> Result<()> {
        if !alarm_name_ok(&self.name) {
            return Err(bad("invalid alarm name"));
        }
        if !description_ok(&self.description) {
            return Err(bad("the description is too long"));
        }
        if !matches!(self.target.as_str(), "VirtualMachine" | "HostSystem") {
            return Err(bad("the alarm watches virtual machines or hosts"));
        }
        if !matches!(self.metric.as_str(), "cpu" | "memory") {
            return Err(bad("the alarm watches CPU or memory usage"));
        }
        if !(1..=100).contains(&self.warning)
            || !(1..=100).contains(&self.alert)
            || self.warning >= self.alert
        {
            return Err(bad(
                "levels are 1–100 %, and the warning level is below the alert level",
            ));
        }
        if self.for_seconds > 3600 {
            return Err(bad("the duration is at most an hour"));
        }
        if self.email.len() > 10 || !self.email.iter().all(|e| email_ok(e)) {
            return Err(bad("invalid email address"));
        }
        Ok(())
    }

    /// The `AlarmSpec`, given the counter id of the metric.
    fn spec(&self, counter: &str) -> String {
        let action = if self.email.is_empty() {
            String::new()
        } else {
            let to = escape(&self.email.join(","));
            let subject = escape(&format!("[vCenter] {}", self.name));
            // Red from yellow or straight from green; the deprecated flags are still required.
            format!(
                r#"<urn:action xsi:type="urn:AlarmTriggeringAction"><urn:action xsi:type="urn:SendEmailAction"><urn:toList>{to}</urn:toList><urn:ccList></urn:ccList><urn:subject>{subject}</urn:subject><urn:body></urn:body></urn:action><urn:transitionSpecs><urn:startState>yellow</urn:startState><urn:finalState>red</urn:finalState><urn:repeats>false</urn:repeats></urn:transitionSpecs><urn:transitionSpecs><urn:startState>green</urn:startState><urn:finalState>red</urn:finalState><urn:repeats>false</urn:repeats></urn:transitionSpecs><urn:green2yellow>false</urn:green2yellow><urn:yellow2red>false</urn:yellow2red><urn:red2yellow>false</urn:red2yellow><urn:yellow2green>false</urn:yellow2green></urn:action>"#
            )
        };
        // Usage counters are in hundredths of a percent.
        format!(
            r#"<urn:spec><urn:name>{name}</urn:name><urn:description>{desc}</urn:description><urn:enabled>true</urn:enabled><urn:expression xsi:type="urn:OrAlarmExpression"><urn:expression xsi:type="urn:MetricAlarmExpression"><urn:operator>isAbove</urn:operator><urn:type>{ty}</urn:type><urn:metric><urn:counterId>{counter}</urn:counterId><urn:instance></urn:instance></urn:metric><urn:yellow>{y}</urn:yellow><urn:yellowInterval>{t}</urn:yellowInterval><urn:red>{r}</urn:red><urn:redInterval>{t}</urn:redInterval></urn:expression></urn:expression>{action}<urn:setting><urn:toleranceRange>0</urn:toleranceRange><urn:reportingFrequency>300</urn:reportingFrequency></urn:setting></urn:spec>"#,
            name = escape(&self.name),
            desc = escape(&self.description),
            ty = self.target,
            y = self.warning * 100,
            r = self.alert * 100,
            t = self.for_seconds,
        )
    }
}

fn local_type(e: &Element) -> String {
    let t = e.attr("type").unwrap_or_default();
    t.rsplit(':').next().unwrap_or(t).to_owned()
}

/// The leaf expressions under an `AlarmInfo`'s expression (`Or` / `And` unwrapped).
fn leaves(e: &Element, out: &mut Vec<Element>) {
    let ty = local_type(e);
    if ty == "OrAlarmExpression" || ty == "AndAlarmExpression" {
        for c in e.all("expression") {
            leaves(c, out);
        }
    } else {
        out.push(e.clone());
    }
}

/// Every element named `local` under `e`, at any depth.
fn descendants<'a>(e: &'a Element, local: &str, out: &mut Vec<&'a Element>) {
    for c in e.elements() {
        if c.local() == local {
            out.push(c);
        }
        descendants(c, local, out);
    }
}

fn definition(id: &str, info: &Element) -> AlarmDefinition {
    let mut ls = vec![];
    if let Some(x) = info.child("expression") {
        leaves(x, &mut ls);
    }
    let mut kinds: Vec<&str> = ls
        .iter()
        .map(|l| match local_type(l).as_str() {
            "MetricAlarmExpression" => "metric",
            "StateAlarmExpression" => "state",
            "EventAlarmExpression" => "event",
            _ => "other",
        })
        .collect();
    kinds.sort();
    kinds.dedup();
    let mut targets: Vec<String> = ls
        .iter()
        .filter_map(|l| l.child_text("type").or_else(|| l.child_text("objectType")))
        .filter(|t| !t.is_empty())
        .collect();
    targets.sort();
    targets.dedup();
    let mut email = vec![];
    if let Some(a) = info.child("action") {
        let mut acts = vec![];
        descendants(a, "action", &mut acts);
        for x in acts.into_iter().chain([a]) {
            if local_type(x) == "SendEmailAction" {
                for to in x.child_text("toList").unwrap_or_default().split([',', ';']) {
                    let to = to.trim();
                    if !to.is_empty() && !email.iter().any(|e: &String| e == to) {
                        email.push(to.to_owned());
                    }
                }
            }
        }
    }
    AlarmDefinition {
        id: id.to_owned(),
        name: info.child_text("name").unwrap_or_default(),
        description: info.child_text("description").unwrap_or_default(),
        enabled: info.child_text("enabled").as_deref() == Some("true"),
        system: info.child_text("systemName").is_some_and(|s| !s.is_empty()),
        kind: match kinds.as_slice() {
            [k] => (*k).to_owned(),
            [] => "other".into(),
            _ => "mixed".into(),
        },
        targets,
        email,
        modified: info.child_text("lastModifiedTime"),
        modified_by: info.child_text("lastModifiedUser"),
    }
}

/// The `AlarmSpec` of an `AlarmInfo` with a new name, description and on/off.
fn changed_spec(info: &Element, c: &AlarmChange) -> String {
    let mut spec = Element {
        name: "spec".into(),
        attrs: vec![("xsi:type".into(), "AlarmSpec".into())],
        children: vec![],
    };
    let text = |name: &str, v: &str| {
        let mut e = Element {
            name: name.into(),
            attrs: vec![],
            children: vec![],
        };
        e.children.push(Node::Text(v.to_owned()));
        Node::Element(e)
    };
    for f in SPEC_FIELDS {
        match *f {
            "name" => spec.children.push(text("name", &c.name)),
            "description" => spec.children.push(text("description", &c.description)),
            "enabled" => spec
                .children
                .push(text("enabled", if c.enabled { "true" } else { "false" })),
            _ => {
                for e in info.all(f) {
                    spec.children.push(Node::Element(e.clone()));
                }
            }
        }
    }
    as_arg(&spec)
}

fn conflict(m: &str) -> Error {
    Error::Api {
        status: StatusCode::CONFLICT,
        message: m.into(),
    }
}

impl Vsphere {
    fn alarm_manager(&self, s: &Session) -> Result<String> {
        Ok(self
            .vim(s)?
            .alarm_manager
            .clone()
            .unwrap_or_else(|| "AlarmManager".into()))
    }

    fn root(&self, s: &Session) -> Result<String> {
        Ok(self
            .vim(s)?
            .root_folder
            .clone()
            .unwrap_or_else(|| "group-d1".into()))
    }

    /// The alarms defined on the root folder, by name.
    pub async fn alarm_definitions(&self, s: &Session) -> Result<Vec<AlarmDefinition>> {
        let root = self
            .vim_call(
                s,
                &format!(
                    r#"<urn:GetAlarm><urn:_this type="AlarmManager">{}</urn:_this><urn:entity type="Folder">{}</urn:entity></urn:GetAlarm>"#,
                    escape(&self.alarm_manager(s)?),
                    escape(&self.root(s)?)
                ),
            )
            .await?;
        let objs: Vec<(String, String)> = root
            .find("GetAlarmResponse")
            .map(|r| {
                r.all("returnval")
                    .map(Element::text)
                    .filter(|t| moref_ok(t))
                    .map(|t| ("Alarm".to_owned(), t))
                    .collect()
            })
            .unwrap_or_default();
        if objs.is_empty() {
            return Ok(vec![]);
        }
        let mut out: Vec<AlarmDefinition> = self
            .properties_many(s, &objs, &[("Alarm", &["info"])])
            .await?
            .iter()
            .filter_map(|o| Some(definition(&o.id, o.get("info")?)))
            .collect();
        out.sort_by_key(|a| a.name.to_lowercase());
        Ok(out)
    }

    async fn alarm_info(&self, s: &Session, alarm: &str) -> Result<Element> {
        check("alarm", alarm)?;
        self.property(s, "Alarm", alarm, "info")
            .await?
            .ok_or_else(|| Error::Api {
                status: StatusCode::NOT_FOUND,
                message: format!("alarm {alarm} not found"),
            })
    }

    /// A new CPU / memory usage alarm on the root folder; its id.
    pub async fn create_usage_alarm(&self, s: &Session, a: &NewUsageAlarm) -> Result<String> {
        a.check()?;
        let pm = escape(self.vim(s)?.perf_manager.as_deref().unwrap_or("PerfMgr"));
        let counters = perf_counters(
            &self
                .vim_call(
                    s,
                    &format!(r#"<urn:QueryPerfCounterByLevel><urn:_this type="PerformanceManager">{pm}</urn:_this><urn:level>1</urn:level></urn:QueryPerfCounterByLevel>"#),
                )
                .await?,
        );
        let want = if a.metric == "cpu" {
            "cpu.usage.average"
        } else {
            "mem.usage.average"
        };
        let counter = counters
            .iter()
            .find(|(_, n, _)| n == want)
            .map(|(id, _, _)| id.clone())
            .ok_or_else(|| conflict("this vCenter Server doesn't collect that usage counter"))?;
        let root = self
            .vim_call(
                s,
                &format!(
                    r#"<urn:CreateAlarm><urn:_this type="AlarmManager">{}</urn:_this><urn:entity type="Folder">{}</urn:entity>{}</urn:CreateAlarm>"#,
                    escape(&self.alarm_manager(s)?),
                    escape(&self.root(s)?),
                    a.spec(&counter)
                ),
            )
            .await?;
        root.find("returnval")
            .map(Element::text)
            .filter(|t| moref_ok(t))
            .ok_or_else(|| Error::InvalidResponse("CreateAlarm answered no alarm".into()))
    }

    /// Renames, describes, turns on or off an alarm, keeping its triggers and actions.
    pub async fn change_alarm(&self, s: &Session, alarm: &str, c: &AlarmChange) -> Result<()> {
        if !alarm_name_ok(&c.name) {
            return Err(bad("invalid alarm name"));
        }
        if !description_ok(&c.description) {
            return Err(bad("the description is too long"));
        }
        let info = self.alarm_info(s, alarm).await?;
        let body = format!(
            r#"<urn:ReconfigureAlarm><urn:_this type="Alarm">{}</urn:_this>{}</urn:ReconfigureAlarm>"#,
            escape(alarm),
            changed_spec(&info, c)
        );
        self.vim_call(s, &body).await.map(|_| ())
    }

    /// Removes an alarm that isn't built in.
    pub async fn remove_alarm(&self, s: &Session, alarm: &str) -> Result<()> {
        let info = self.alarm_info(s, alarm).await?;
        if info.child_text("systemName").is_some_and(|n| !n.is_empty()) {
            return Err(conflict(
                "a built-in alarm can't be removed: turn it off instead",
            ));
        }
        self.vim_call(
            s,
            &format!(
                r#"<urn:RemoveAlarm><urn:_this type="Alarm">{}</urn:_this></urn:RemoveAlarm>"#,
                escape(alarm)
            ),
        )
        .await
        .map(|_| ())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::xml;

    const INFO: &str = r#"<val xsi:type="AlarmInfo"><name>Host CPU usage</name><systemName>alarm.HostCPUUsageAlarm</systemName><description>Default alarm</description><enabled>true</enabled><expression xsi:type="OrAlarmExpression"><expression xsi:type="MetricAlarmExpression"><operator>isAbove</operator><type>HostSystem</type><metric><counterId>2</counterId><instance></instance></metric><yellow>7500</yellow><red>9000</red></expression></expression><action xsi:type="GroupAlarmAction"><action xsi:type="AlarmTriggeringAction"><action xsi:type="SendEmailAction"><toList>ops@rainpole.io, noc@rainpole.io</toList><ccList></ccList><subject>s</subject><body></body></action><green2yellow>false</green2yellow><yellow2red>true</yellow2red><red2yellow>false</red2yellow><yellow2green>false</yellow2green></action></action><setting><toleranceRange>0</toleranceRange><reportingFrequency>300</reportingFrequency></setting><key>alarm-7.group-d1</key><alarm type="Alarm">alarm-7</alarm><entity type="Folder">group-d1</entity><lastModifiedTime>2026-01-01T00:00:00Z</lastModifiedTime><lastModifiedUser>VSPHERE.LOCAL\admin</lastModifiedUser><creationEventId>0</creationEventId></val>"#;

    #[test]
    fn reads_definition() {
        let d = definition("alarm-7", &xml::parse(INFO).unwrap());
        assert!(d.system && d.enabled);
        assert_eq!(d.kind, "metric");
        assert_eq!(d.targets, ["HostSystem"]);
        assert_eq!(d.email, ["ops@rainpole.io", "noc@rainpole.io"]);
    }

    #[test]
    fn writes_changed_spec() {
        let c = AlarmChange {
            name: "CPU".into(),
            description: "x & y".into(),
            enabled: false,
        };
        let s = changed_spec(&xml::parse(INFO).unwrap(), &c);
        assert!(s.starts_with(r#"<spec xmlns="urn:vim25" xsi:type="AlarmSpec"><name>CPU</name><systemName>alarm.HostCPUUsageAlarm</systemName><description>x &amp; y</description><enabled>false</enabled><expression"#));
        assert!(s.ends_with("<reportingFrequency>300</reportingFrequency></setting></spec>"));
        assert!(!s.contains("<key>") && !s.contains("lastModified") && !s.contains("<entity"));
    }

    #[test]
    fn checks_new_alarm() {
        let mut a = NewUsageAlarm {
            name: "VM memory".into(),
            description: String::new(),
            target: "VirtualMachine".into(),
            metric: "memory".into(),
            warning: 80,
            alert: 95,
            for_seconds: 300,
            email: vec!["ops@rainpole.io".into()],
        };
        assert!(a.check().is_ok());
        let s = a.spec("24");
        assert!(s.contains("<urn:counterId>24</urn:counterId><urn:instance></urn:instance></urn:metric><urn:yellow>8000</urn:yellow><urn:yellowInterval>300</urn:yellowInterval><urn:red>9500</urn:red>"));
        assert!(s.contains("<urn:toList>ops@rainpole.io</urn:toList>"));
        a.warning = 95;
        assert!(a.check().is_err());
        a.warning = 80;
        a.email = vec!["a@b".into()];
        assert!(a.check().is_err());
        a.email = vec![];
        a.target = "Datastore".into();
        assert!(a.check().is_err());
        assert!(!alarm_name_ok("a<b") && alarm_name_ok("CPU above 90 %") && !email_ok("x y@z.io"));
    }
}
