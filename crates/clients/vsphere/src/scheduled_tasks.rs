//! Scheduled tasks of a virtual machine through vCenter's `ScheduledTaskManager` (vim25):
//! power on / off, guest shut down / reboot, or a snapshot, once at a time or daily / weekly.
//! Schedule times are UTC, as vCenter keeps them.

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

use crate::{
    Error, Result, Session, Vsphere,
    soap::escape,
    vim::{bad, check, moref_ok},
    xml::Element,
};

/// What a scheduled task does, and the vim25 method it calls on the VM.
pub const ACTIONS: &[(&str, &str)] = &[
    ("power_on", "PowerOnVM_Task"),
    ("power_off", "PowerOffVM_Task"),
    ("shutdown", "ShutdownGuest"),
    ("reboot", "RebootGuest"),
    ("suspend", "SuspendVM_Task"),
    ("snapshot", "CreateSnapshot_Task"),
];

pub const DAYS: &[&str] = &[
    "sunday",
    "monday",
    "tuesday",
    "wednesday",
    "thursday",
    "friday",
    "saturday",
];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Schedule {
    /// Once, at `run_at` (RFC 3339).
    Once { run_at: String },
    /// Every `interval` days at `hour:minute` UTC.
    Daily { hour: u8, minute: u8, interval: u16 },
    /// Every `interval` weeks on `days` at `hour:minute` UTC.
    Weekly {
        hour: u8,
        minute: u8,
        interval: u16,
        days: Vec<String>,
    },
    /// A scheduler Rassvet doesn't edit (hourly, monthly, after startup): shown only.
    Other { description: String },
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
pub struct SnapshotArgs {
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub memory: bool,
    #[serde(default)]
    pub quiesce: bool,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ScheduledTaskSpec {
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default = "yes")]
    pub enabled: bool,
    /// One of [`ACTIONS`].
    pub action: String,
    #[serde(default)]
    pub snapshot: Option<SnapshotArgs>,
    pub schedule: Schedule,
}

fn yes() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ScheduledTask {
    pub task: String,
    pub name: String,
    pub description: String,
    pub enabled: bool,
    /// One of [`ACTIONS`], or the vim25 method name of another action.
    pub action: String,
    pub snapshot: Option<SnapshotArgs>,
    pub schedule: Schedule,
    /// `scheduled`, `running`, `success` or `error`.
    pub state: String,
    pub error: Option<String>,
    pub next_run: Option<String>,
    pub prev_run: Option<String>,
    pub modified_by: Option<String>,
}

fn name_ok(s: &str) -> bool {
    let n = s.trim().chars().count();
    (1..=80).contains(&n) && !s.chars().any(char::is_control)
}

impl ScheduledTaskSpec {
    /// Checks the spec; answers the vim25 method of the action.
    pub fn check(&self, now: DateTime<Utc>) -> Result<&'static str> {
        if !name_ok(&self.name) {
            return Err(bad("the name must be 1 to 80 characters"));
        }
        if self.description.len() > 1024
            || self
                .description
                .chars()
                .any(|c| c.is_control() && c != '\n')
        {
            return Err(bad("the description must be at most 1024 characters"));
        }
        let method = ACTIONS
            .iter()
            .find(|(a, _)| *a == self.action)
            .map(|(_, m)| *m)
            .ok_or_else(|| bad("unknown action"))?;
        if method == "CreateSnapshot_Task" {
            let sn = self
                .snapshot
                .as_ref()
                .ok_or_else(|| bad("a snapshot task needs the snapshot's name"))?;
            if !name_ok(&sn.name) || sn.description.len() > 1024 {
                return Err(bad(
                    "the snapshot name must be 1 to 80 characters and its description at most 1024",
                ));
            }
        }
        match &self.schedule {
            Schedule::Once { run_at } => {
                let t = DateTime::parse_from_rfc3339(run_at)
                    .map_err(|_| bad("run_at must be a date and time (RFC 3339)"))?;
                if t.with_timezone(&Utc) <= now {
                    return Err(bad("the time must be in the future"));
                }
            }
            Schedule::Daily {
                hour,
                minute,
                interval,
            }
            | Schedule::Weekly {
                hour,
                minute,
                interval,
                ..
            } => {
                if *hour > 23 || *minute > 59 || !(1..=365).contains(interval) {
                    return Err(bad("hour 0–23, minute 0–59 and an interval of 1 to 365"));
                }
                if let Schedule::Weekly { days, .. } = &self.schedule
                    && (days.is_empty() || days.iter().any(|d| !DAYS.contains(&d.as_str())))
                {
                    return Err(bad("choose at least one day of the week"));
                }
            }
            Schedule::Other { .. } => {
                return Err(bad("choose once, daily or weekly"));
            }
        }
        Ok(method)
    }

    /// The `ScheduledTaskSpec` XML (element order of the WSDL: name, description, enabled,
    /// scheduler, action).
    fn xml(&self, method: &str) -> String {
        let scheduler = match &self.schedule {
            Schedule::Once { run_at } => {
                let t = DateTime::parse_from_rfc3339(run_at)
                    .map(|t| t.with_timezone(&Utc))
                    .unwrap_or_else(|_| Utc::now());
                format!(
                    r#"<urn:scheduler xsi:type="urn:OnceTaskScheduler"><urn:runAt>{}</urn:runAt></urn:scheduler>"#,
                    t.format("%Y-%m-%dT%H:%M:%SZ")
                )
            }
            Schedule::Daily {
                hour,
                minute,
                interval,
            } => format!(
                r#"<urn:scheduler xsi:type="urn:DailyTaskScheduler"><urn:interval>{interval}</urn:interval><urn:minute>{minute}</urn:minute><urn:hour>{hour}</urn:hour></urn:scheduler>"#
            ),
            Schedule::Weekly {
                hour,
                minute,
                interval,
                days,
            } => {
                let d: String = DAYS
                    .iter()
                    .map(|x| format!("<urn:{x}>{}</urn:{x}>", days.iter().any(|y| y == x)))
                    .collect();
                format!(
                    r#"<urn:scheduler xsi:type="urn:WeeklyTaskScheduler"><urn:interval>{interval}</urn:interval><urn:minute>{minute}</urn:minute><urn:hour>{hour}</urn:hour>{d}</urn:scheduler>"#
                )
            }
            Schedule::Other { .. } => String::new(),
        };
        let args = match (method, &self.snapshot) {
            ("CreateSnapshot_Task", Some(sn)) => format!(
                r#"<urn:argument><urn:value xsi:type="xsd:string">{}</urn:value></urn:argument><urn:argument><urn:value xsi:type="xsd:string">{}</urn:value></urn:argument><urn:argument><urn:value xsi:type="xsd:boolean">{}</urn:value></urn:argument><urn:argument><urn:value xsi:type="xsd:boolean">{}</urn:value></urn:argument>"#,
                escape(sn.name.trim()),
                escape(&sn.description),
                sn.memory,
                sn.quiesce
            ),
            _ => String::new(),
        };
        format!(
            r#"<urn:spec><urn:name>{}</urn:name><urn:description>{}</urn:description><urn:enabled>{}</urn:enabled>{scheduler}<urn:action xsi:type="urn:MethodAction"><urn:name>{method}</urn:name>{args}</urn:action></urn:spec>"#,
            escape(self.name.trim()),
            escape(&self.description),
            self.enabled
        )
    }
}

fn schedule_of(s: &Element) -> Schedule {
    let ty = s.attr("type").unwrap_or_default();
    let ty = ty.rsplit(':').next().unwrap_or(ty);
    let num = |n: &str| {
        s.child_text(n)
            .and_then(|v| v.parse::<u16>().ok())
            .unwrap_or(0)
    };
    match ty {
        "OnceTaskScheduler" => Schedule::Once {
            run_at: s.child_text("runAt").unwrap_or_default(),
        },
        "DailyTaskScheduler" => Schedule::Daily {
            hour: num("hour") as u8,
            minute: num("minute") as u8,
            interval: num("interval").max(1),
        },
        "WeeklyTaskScheduler" => Schedule::Weekly {
            hour: num("hour") as u8,
            minute: num("minute") as u8,
            interval: num("interval").max(1),
            days: DAYS
                .iter()
                .filter(|d| s.child_text(d).as_deref() == Some("true"))
                .map(|d| (*d).to_owned())
                .collect(),
        },
        other => Schedule::Other {
            description: other.trim_end_matches("TaskScheduler").to_owned(),
        },
    }
}

fn task_of(id: &str, info: &Element) -> ScheduledTask {
    let action = info.child("action");
    let method = action
        .and_then(|a| a.child_text("name"))
        .unwrap_or_default();
    let snapshot = (method == "CreateSnapshot_Task").then(|| {
        let vals: Vec<String> = action
            .map(|a| {
                a.all("argument")
                    .map(|x| x.child_text("value").unwrap_or_default())
                    .collect()
            })
            .unwrap_or_default();
        SnapshotArgs {
            name: vals.first().cloned().unwrap_or_default(),
            description: vals.get(1).cloned().unwrap_or_default(),
            memory: vals.get(2).map(String::as_str) == Some("true"),
            quiesce: vals.get(3).map(String::as_str) == Some("true"),
        }
    });
    ScheduledTask {
        task: id.to_owned(),
        name: info.child_text("name").unwrap_or_default(),
        description: info.child_text("description").unwrap_or_default(),
        enabled: info.child_text("enabled").as_deref() == Some("true"),
        action: ACTIONS
            .iter()
            .find(|(_, m)| *m == method)
            .map(|(a, _)| (*a).to_owned())
            .unwrap_or(method),
        snapshot,
        schedule: info
            .child("scheduler")
            .map(schedule_of)
            .unwrap_or(Schedule::Other {
                description: String::new(),
            }),
        state: info.child_text("state").unwrap_or_default(),
        error: info
            .child("error")
            .and_then(|e| e.child_text("localizedMessage")),
        next_run: info.child_text("nextRunTime"),
        prev_run: info.child_text("prevRunTime"),
        modified_by: info.child_text("lastModifiedUser"),
    }
}

impl Vsphere {
    fn scheduled_task_manager(&self, s: &Session) -> Result<String> {
        Ok(self
            .vim(s)?
            .scheduled_task_manager
            .clone()
            .unwrap_or_else(|| "ScheduledTaskManager".into()))
    }

    /// The scheduled tasks set on a VM.
    pub async fn vm_scheduled_tasks(&self, s: &Session, vm: &str) -> Result<Vec<ScheduledTask>> {
        check("VM", vm)?;
        let stm = self.scheduled_task_manager(s)?;
        let root = self
            .vim_call(
                s,
                &format!(
                    r#"<urn:RetrieveEntityScheduledTask><urn:_this type="ScheduledTaskManager">{}</urn:_this><urn:obj type="VirtualMachine">{}</urn:obj></urn:RetrieveEntityScheduledTask>"#,
                    escape(&stm),
                    escape(vm)
                ),
            )
            .await?;
        let objs: Vec<(String, String)> = root
            .find("RetrieveEntityScheduledTaskResponse")
            .map(|r| {
                r.all("returnval")
                    .map(Element::text)
                    .filter(|t| moref_ok(t))
                    .map(|t| ("ScheduledTask".to_owned(), t))
                    .collect()
            })
            .unwrap_or_default();
        if objs.is_empty() {
            return Ok(vec![]);
        }
        let got = self
            .properties_many(s, &objs, &[("ScheduledTask", &["info"])])
            .await?;
        let mut out: Vec<ScheduledTask> = got
            .iter()
            .filter_map(|o| o.get("info").map(|i| task_of(&o.id, i)))
            .collect();
        out.sort_by_key(|t| t.name.to_lowercase());
        Ok(out)
    }

    /// Checks that `task` is one of the VM's scheduled tasks (so a task id can't be used to
    /// reach another object's).
    async fn own_task(&self, s: &Session, vm: &str, task: &str) -> Result<()> {
        check("scheduled task", task)?;
        if self
            .vm_scheduled_tasks(s, vm)
            .await?
            .iter()
            .any(|t| t.task == task)
        {
            Ok(())
        } else {
            Err(Error::Api {
                status: reqwest::StatusCode::NOT_FOUND,
                message: format!("{vm} has no scheduled task {task}"),
            })
        }
    }

    /// Creates a scheduled task on a VM; answers its id.
    pub async fn create_scheduled_task(
        &self,
        s: &Session,
        vm: &str,
        spec: &ScheduledTaskSpec,
    ) -> Result<String> {
        check("VM", vm)?;
        let method = spec.check(Utc::now())?;
        let stm = self.scheduled_task_manager(s)?;
        let root = self
            .vim_call(
                s,
                &format!(
                    r#"<urn:CreateScheduledTask><urn:_this type="ScheduledTaskManager">{}</urn:_this><urn:obj type="VirtualMachine">{}</urn:obj>{}</urn:CreateScheduledTask>"#,
                    escape(&stm),
                    escape(vm),
                    spec.xml(method)
                ),
            )
            .await?;
        root.find("returnval")
            .map(Element::text)
            .filter(|t| moref_ok(t))
            .ok_or_else(|| Error::InvalidResponse("CreateScheduledTask answered no task".into()))
    }

    /// Replaces a scheduled task's settings.
    pub async fn reconfigure_scheduled_task(
        &self,
        s: &Session,
        vm: &str,
        task: &str,
        spec: &ScheduledTaskSpec,
    ) -> Result<()> {
        let method = spec.check(Utc::now())?;
        self.own_task(s, vm, task).await?;
        self.vim_call(
            s,
            &format!(
                r#"<urn:ReconfigureScheduledTask><urn:_this type="ScheduledTask">{}</urn:_this>{}</urn:ReconfigureScheduledTask>"#,
                escape(task),
                spec.xml(method)
            ),
        )
        .await
        .map(|_| ())
    }

    /// Runs a scheduled task now, or removes it.
    pub async fn scheduled_task_op(
        &self,
        s: &Session,
        vm: &str,
        task: &str,
        op: &str,
    ) -> Result<()> {
        let method = match op {
            "run" => "RunScheduledTask",
            "remove" => "RemoveScheduledTask",
            _ => return Err(bad("unknown operation")),
        };
        self.own_task(s, vm, task).await?;
        self.vim_call(
            s,
            &format!(
                r#"<urn:{method}><urn:_this type="ScheduledTask">{}</urn:_this></urn:{method}>"#,
                escape(task)
            ),
        )
        .await
        .map(|_| ())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spec(schedule: Schedule, action: &str) -> ScheduledTaskSpec {
        ScheduledTaskSpec {
            name: "nightly <snap>".into(),
            description: String::new(),
            enabled: true,
            action: action.into(),
            snapshot: Some(SnapshotArgs {
                name: "auto & co".into(),
                ..Default::default()
            }),
            schedule,
        }
    }

    #[test]
    fn checks_and_writes_specs() {
        let now = DateTime::parse_from_rfc3339("2026-12-16T00:00:00Z")
            .unwrap()
            .with_timezone(&Utc);
        let weekly = spec(
            Schedule::Weekly {
                hour: 2,
                minute: 30,
                interval: 1,
                days: vec!["monday".into(), "friday".into()],
            },
            "snapshot",
        );
        let m = weekly.check(now).unwrap();
        let x = weekly.xml(m);
        assert!(x.contains("<urn:name>nightly &lt;snap&gt;</urn:name>"));
        assert!(x.contains(r#"xsi:type="urn:WeeklyTaskScheduler"><urn:interval>1</urn:interval><urn:minute>30</urn:minute><urn:hour>2</urn:hour><urn:sunday>false</urn:sunday><urn:monday>true</urn:monday>"#));
        assert!(x.contains(r#"<urn:name>CreateSnapshot_Task</urn:name><urn:argument><urn:value xsi:type="xsd:string">auto &amp; co</urn:value>"#));

        let once = spec(
            Schedule::Once {
                run_at: "2026-12-17T08:00:00+07:00".into(),
            },
            "power_off",
        );
        assert!(
            once.xml(once.check(now).unwrap())
                .contains("<urn:runAt>2026-12-17T01:00:00Z</urn:runAt>")
        );
        assert!(
            spec(
                Schedule::Once {
                    run_at: "2026-12-15T08:00:00Z".into()
                },
                "power_on"
            )
            .check(now)
            .is_err()
        );
        assert!(
            spec(
                Schedule::Daily {
                    hour: 24,
                    minute: 0,
                    interval: 1
                },
                "power_on"
            )
            .check(now)
            .is_err()
        );
        assert!(
            spec(
                Schedule::Weekly {
                    hour: 1,
                    minute: 0,
                    interval: 1,
                    days: vec![]
                },
                "reboot"
            )
            .check(now)
            .is_err()
        );
        assert!(
            spec(
                Schedule::Daily {
                    hour: 1,
                    minute: 0,
                    interval: 1
                },
                "destroy"
            )
            .check(now)
            .is_err()
        );
    }

    #[test]
    fn reads_tasks() {
        let x = crate::xml::parse(r#"<info><name>n</name><description></description><enabled>true</enabled><scheduler xsi:type="DailyTaskScheduler"><interval>2</interval><minute>5</minute><hour>3</hour></scheduler><action xsi:type="MethodAction"><name>PowerOffVM_Task</name></action><state>scheduled</state><nextRunTime>2026-12-18T03:05:00Z</nextRunTime></info>"#).unwrap();
        let t = task_of("schedule-1", &x);
        assert_eq!(t.action, "power_off");
        assert_eq!(
            t.schedule,
            Schedule::Daily {
                hour: 3,
                minute: 5,
                interval: 2
            }
        );
        assert_eq!(t.next_run.as_deref(), Some("2026-12-18T03:05:00Z"));
    }
}
