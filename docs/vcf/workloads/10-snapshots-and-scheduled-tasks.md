# Snapshot report and scheduled tasks

## Use case

Snapshots taken "just before the upgrade" are easily forgotten. They are not backups: their delta disks keep
growing, slow the VM down and fill the datastore. The **Snapshot report** finds every VM that still has
snapshots, oldest first, so you can clean up. **Scheduled tasks** let vCenter power a VM on or off, restart it
or take a snapshot at set times — a nightly shutdown of a test VM, a weekly snapshot before patch day — even when
nobody is signed in.

Both work for `vcenter` and `vcf` clouds (in VCF, across every workload domain's vCenter Server).

## Snapshot report

Open **Compute → Snapshot report**.

| Column | Meaning |
|--------|---------|
| **Virtual machine** | click to open the VM page |
| **Snapshots** | how many snapshots the VM has |
| **Age** | age of the oldest snapshot (e.g. *9 days*, *5 hours*); highlighted when older than the chosen limit |
| **Oldest** / **Newest** | dates of the oldest and newest snapshot |
| **Workload domain** | the vCenter Server (shown with several) |

![Snapshot report](../images/workloads/10-snapshot-report.png)

### Find old snapshots

1. In the toolbar pick the limit: **Older than 3 days**, **Older than 7 days** (default) or
   **Older than 30 days**.
2. A line above the table says how many VMs have snapshots older than that; click **Show only those** to filter
   the table (**Show all** to go back).

### Delete all snapshots of a VM

1. Choose **⋮ → Delete all snapshots** on the VM's row.
2. Confirm with **Delete all**. All snapshots are merged into the VM's disks and removed; the VM keeps its
   current state and can keep running.

![Delete all snapshots of a VM](../images/workloads/10-delete-snapshots.png)

Merging large snapshots takes a while. If Rassvet stops waiting, you see *Still running in vCenter* — the task
continues; follow it in [vCenter tasks](11-alarms-and-tasks.md).

To keep some snapshots and delete others, or to revert, open the VM and use its **Snapshots** tab (see
[Manage virtual machines](03-manage-vms.md)). If the VM page shows *Disk consolidation is needed*, click
**Consolidate disks** to merge leftover delta files.

> Deleting snapshots works with the Rassvet **operator** or **admin** role.

## Scheduled tasks

Scheduled tasks belong to a VM. Open the VM and choose **Others → Scheduled tasks**. Creating, editing and
deleting them needs the **admin** role.

![Scheduled tasks tab of a VM](../images/workloads/10-scheduled-tasks.png)

### Create a scheduled task

1. Click **New scheduled task**.
2. Enter a **Name** (e.g. *Nightly shutdown*) and an optional **Description**.
3. Choose the **Action**:

   | Action | What it does |
   |--------|--------------|
   | **Power on** | starts the VM |
   | **Shut down guest OS** | asks the guest to shut down (needs VMware Tools) |
   | **Restart guest OS** | asks the guest to restart (needs VMware Tools) |
   | **Power off** | cuts the power, like pulling the plug |
   | **Suspend** | pauses it, keeping the memory on disk |
   | **Take a snapshot** | a restore point of the disks, optionally the memory |

4. For **Take a snapshot**, set the **Snapshot name** and choose **Include the memory** (only if the VM is
   running then) or **Quiesce the guest file systems** (needs VMware Tools). Each run adds a new snapshot:
   delete old ones regularly.
5. Under **Runs** choose:
   - **Once** — pick the **Date and time** (must be in the future);
   - **Every few days** — the **Time** and **Every … days**;
   - **Every few weeks** — the **Time**, **Every … weeks** and the days under **On**.
6. Keep **Enabled** on and click **Create**.

![New scheduled task dialog](../images/workloads/10-new-scheduled-task.png)

> Times are in your browser's time zone (shown in the dialog). vCenter stores them in UTC; Rassvet converts
> both ways, so a task set to 02:00 shows as 02:00 for you.

### Follow and manage tasks

The table shows each task's **Name**, **Action**, **Schedule**, **Next run**, **Last run**, **Status**
(*Enabled*, *Disabled*, *Running* or *Last run failed*, with the error under the name) and **Modified by**. Its
**⋮** menu has:

- **Run now** — runs the action at once; the schedule stays as it is.
- **Edit** — change any setting and click **Save**.
- **Disable** / **Enable** — a disabled task is kept but doesn't run.
- **Delete** — the task no longer runs; the VM itself is not changed.

**Edit** and **Disable** are greyed out for tasks created in the vSphere Client with a schedule or action
Rassvet doesn't support (for example monthly); you can still run or delete them.
