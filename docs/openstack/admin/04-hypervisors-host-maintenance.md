# Hypervisors and host maintenance

## Use case

You need to know how full your compute hosts are, and you regularly take hosts out of service — for a
kernel, firmware or hardware update — without downtime for the instances on them. Sometimes a host dies and
its instances must be restarted elsewhere. All of this is on **Compute → Hypervisors**.

![Hypervisors](../images/admin/admin-hypervisors.png)

## Read the list

| Column | Meaning |
|--------|---------|
| **Host** | hypervisor name; below it the compute host and availability zone. Click to open the host page. |
| **State** | *in service*, *in maintenance* (with the reason), *down* or *forced down*, plus a progress badge while instances are being moved off |
| **Instances** | how many instances run on the host |
| **vCPUs / RAM / Disk** | allocated vs. capacity from Placement (after allocation ratios); amber above 75%, red above 90% |

The row's **⋮** menu has **Open host** and the maintenance actions below.

## Planned maintenance: drain a host

1. Find the host and choose **⋮ → Start maintenance**.
2. Enter a **Reason** — other admins see it, e.g. "Firmware update, back at 18:00". Keep **Then drain the
   host** on and click **Disable and drain**. The host is disabled: the scheduler stops placing new instances on
   it; running instances are not touched yet.

   ![Start maintenance](../images/admin/dlg-start-maint.png)

3. The host page opens with the **Drain** dialog. It shows what will happen to each instance:
   - running and paused instances are **live-migrated** (they keep running);
   - stopped instances — and confidential (SEV/TDX) or vTPM instances that can't move while running — are
     **cold-migrated** and the move is confirmed automatically (switch **Cold-migrate what can't live-migrate**
     off to leave them);
   - the rest stays on the host, with the reason (e.g. *In ERROR: reset its state first*, *Shelved: not on a
     host*).
4. Check the **capacity estimate** in the dialog: the vCPU, RAM and local disk the moving instances need,
   next to what is free on the other usable hosts (enabled and up), read from Placement
   ((total − reserved) × allocation ratio − used). Rassvet places the instances largest first and lists those
   that would find no host with enough room (instances pinned to an availability zone only count hosts of that
   zone). The scheduler also applies aggregates, affinity, traits and NUMA, so "probably has room" is an
   estimate, but "may find no room" is a warning to take seriously: free up a host, or leave those instances.
5. Keep **Destination** on *Automatic* (the scheduler picks a host with room) or choose a host (the estimate then
   counts only that host), set **At a time** (2 parallel moves is a safe start) and click **Move N**.

   ![Drain dialog](../images/admin/dlg-drain.png)

6. Follow the progress card: each instance goes *Queued → Migrating (with % of memory copied) → Moved to
   <host>*. For a live migration that doesn't converge use the row's **Force complete**; **Abort migration**
   stops it. Failed moves show the reason and can be retried with **Retry**. **Cancel queued** stops moves that
   haven't started.

   ![Draining a host](../images/admin/admin-host-draining.png)

7. When **Instances on <host>** is empty (or holds only what you decided to leave), do the maintenance.
8. Back on the Hypervisors list (or the host page) choose **End maintenance**. The host is enabled and the
   scheduler can use it again. Instances that were moved stay where they are.

> Drains run in your browser tab: you can browse other pages meanwhile, but closing or reloading the tab
> stops moves that haven't started (moves already running finish in Nova).

## Move single instances

On the host page, tick instances in **Instances on <host>** and use **Live migrate**, **Cold migrate** or
**Confirm resize** in the bulk bar. Progress shows in the same card.

From an instance (**⋮ → Live migrate** or **Migrate**, admin view) you can pick the **Destination host**. Only
hosts that fit the instance are listed: up and enabled, in the instance's zone when it runs in a zone
aggregate (or is pinned to one), in an aggregate whose metadata matches the flavor's
`aggregate_instance_extra_specs:*`, and not in an aggregate reserved for other projects (`filter_tenant_id`).
The dialog names the aggregates in use, and **Why are N host(s) hidden?** gives the reason for each other host.
Capacity, affinity and traits are still checked by the scheduler.

![Live migrate: destination hosts](../images/admin/dlg-migrate.png)

## Unplanned: evacuate a failed host

When a host is down (or you have fenced it and marked it **forced down** on **Compute → Compute services**),
its instances can be rebuilt on other hosts from their volumes, shared storage or images.

1. Make sure the host is really off. Evacuating a host that is still running makes instances run twice.
2. On **Compute → Hypervisors** choose **⋮ → Evacuate host** for the down host.
3. Check the list, choose **Destination** and **At a time**, and click **Evacuate N**.
4. When the host is repaired and nova-compute runs again, choose **End maintenance** (it also clears *forced
   down*).

## The host page

Open a host from the list to see its capacity bars, hypervisor type and IP, maintenance state and reason, the
moves in progress and every instance on the host with its status and what a drain would do with it.

## VMware: before maintenance mode

On a vCenter or VCF cloud, **Hosts → ⋮ → Enter maintenance mode** shows what the host runs (running and
powered-off virtual machines) and whether the other connected hosts of its cluster have room for the running
ones: memory configured on the running VMs and the CPU the host uses now, against the free memory and CPU of the
other hosts. It warns when the largest VM fits on no single host, when the host is in no cluster, and whether
DRS is on (with DRS off, or not fully automated, migrate the VMs yourself or the task waits). HA admission
control may reserve part of the free room, so treat it as an estimate.
