# Alarms and tasks

## Use case

You are on call and need to see at a glance what vCenter is unhappy about — a host that lost redundancy, a
datastore filling up, a VM short of memory — mark what you've seen, and check whether a long operation (a
clone, a migration, an upgrade) finished or failed. Rassvet shows the triggered alarms and recent tasks of the
vCenter Servers on the **Monitoring** menu, for `vcenter` and `vcf` clouds (in VCF, of every workload domain).
Admins also find the alarm definitions and, on a VCF cloud, the SDDC Manager tasks on the Admin screens.

| Page | Menu |
|------|------|
| Triggered alarms | **Monitoring → Alarms** |
| What alarms exist | **Admin → Monitoring → Alarm definitions** |
| Recent vCenter tasks | **Monitoring → vCenter tasks** |
| SDDC Manager tasks (VCF only) | **Admin → Operations → Tasks (SDDC Manager)** |

The **Overview** page also has an **Alarms** card with the number of *Critical* and *Warning* alarms not yet
acknowledged, the newest of them, and an **All alarms** link.

## Alarms

The list is refreshed every minute and sorted worst first, then newest.

| Column | Meaning |
|--------|---------|
| **Severity** | *Critical* (red), *Warning* (yellow), *Normal*, *Unknown* |
| **Alarm** | the alarm definition's name |
| **Object** | what it fired on, with its type; VMs, hosts, clusters, datastores and resource pools link to their page |
| **Workload domain** | the vCenter Server (shown with several) |
| **Triggered** | when it fired |
| **Acknowledged** | who acknowledged it, if anyone |

Use the toolbar picker to show **Not acknowledged** (default), **All alarms**, **Critical** or **Warning**.

![Alarms page](../images/workloads/11-alarms.png)

### Acknowledge an alarm

1. Choose **⋮ → Acknowledge** on the alarm's row.
2. Confirm with **Acknowledge**. The alarm is marked as seen under your name and leaves the
   *Not acknowledged* view.

![Acknowledge an alarm](../images/workloads/11-acknowledge.png)

Acknowledging doesn't fix anything: the alarm stays listed until its condition clears in vCenter. Rassvet has no
"reset to green"; fix the cause, or use the vSphere Client for that. Acknowledging works with the Rassvet
**operator** or **admin** role.

## Alarm definitions

The definitions are vCenter-wide. The list shows **Name** (built-in ones marked **Built in**), the
**vCenter Server**, what it **Watches** (virtual machines, hosts, datastores…), the **Trigger** kind (*Usage*,
*State*, *Event*, *Mixed*), **Email** recipients, **State** (*On* / *Off*) and when it was **Changed**. Changing
definitions needs the **admin** role.

![Alarm definitions of the w01 vCenter Server](../images/workloads/11-alarm-definitions.png)

Each row's **⋮** menu has:

- **Turn off** / **Turn on** — vCenter stops (or starts again) checking it; alarms it already triggered clear when
  turned off. Built-in alarms can be turned off, not removed.
- **Rename / describe** — what triggers it and its actions are kept.
- **Remove** (your own alarms only) — alarms it triggered clear and its email actions stop.

### Create a usage alarm

1. Click **New usage alarm**.
2. Choose the **vCenter Server** (with several), enter a **Name** (e.g. *VM memory above 90 %*) and a
   **Description**.
3. Choose what to **Watch** (**Virtual machines** or **Hosts**) and the **Usage** (**CPU** or **Memory**).
4. Set **Warning (%)** and **Alert (%)** (1–100, warning below alert) and **For at least** (**At once**, 5, 10 or
   30 minutes, 1 hour).
5. Optionally fill **Email when it turns red** (addresses separated by commas; vCenter needs a mail server set).
6. Click **Create**.

![New usage alarm dialog](../images/workloads/11-new-usage-alarm.png)

## vCenter tasks

The tasks the vCenter Servers ran recently, from every user and tool — running ones and those that ended in the
last minutes. The list is refreshed every 10 seconds.

| Column | Meaning |
|--------|---------|
| **Task** | what was done; a failure reason appears below in red |
| **Object** | what it acted on (VMs link to their page) |
| **Status** | *Queued*, *Running* with %, *Completed*, *Failed* |
| **Initiator** | the user or service that started it |
| **Started** / **Completed** | times |

Pick **All tasks**, **Running** or **Failed** in the toolbar. When a Rassvet dialog says *Still running in
vCenter*, this is where you follow the task.

![vCenter tasks page](../images/workloads/11-vcenter-tasks.png)

## SDDC Manager tasks (VCF)

Long VCF operations — commissioning hosts, domain and cluster changes, upgrades — run as SDDC Manager tasks.
Open **Operations → Tasks (SDDC Manager)**; the list refreshes every 15 seconds and can be filtered by
**All tasks**, **In progress**, **Failed** or **Successful**.

![SDDC Manager tasks](../images/workloads/11-sddc-tasks.png)

- **⋮ → View details** shows the status, type, start and finish time, affected **Resources**, error messages and
  each subtask with its status — the failing step is usually obvious there.
- **⋮ → Retry task** (failed or retryable tasks) starts the task again from the step that failed. Fix the cause
  first.
- **⋮ → Cancel task** (only when the SDDC Manager allows it).

Retrying and cancelling need the **admin** role. Workload domain, cluster and upgrade operations themselves are
described in [Workload domains](../admin/02-workload-domains.md) and
[Lifecycle and upgrades](../admin/11-lifecycle-upgrades.md).
