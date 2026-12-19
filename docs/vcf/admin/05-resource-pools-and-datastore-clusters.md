# Resource pools and datastore clusters

## Use case

Several teams share a cluster, and one of them must always get a guaranteed share of CPU and memory while a test
environment must never take more than a fixed amount. Resource pools do this for compute. For storage, you want
new disks placed on the emptiest datastore and moved when a datastore fills up: datastore clusters with Storage
DRS do this.

Resource pools are on **Inventory → Resource pools**; datastore clusters on **Storage → Datastore clusters**.
Both pages show every workload domain's vCenter Server together.

## Resource pools

Every cluster has a root pool named **Resources**: it can't be renamed, deleted or given an allocation, but you
can create pools under it. The list shows each pool's **Name**, **Workload domain** (when there are several)
and **ID**. When two pools of a vCenter share a name (each cluster has its own **Resources**), a **Cluster**
column says which cluster each one is in; click it to open the cluster. Resource pools need vSphere DRS on in the cluster: turning DRS off deletes them (see
[vCenter clusters](03-vcenter-clusters.md)).

![Resource pools](../images/admin/05-resource-pools.png)

### 1. Create a pool

1. Click **Create resource pool**, or **⋮ → Create child pool** on an existing pool to nest one under it.
2. Choose the **Workload domain** (when there are several) and the **Parent pool**. Each cluster has its own
   **Resources** pool; the cluster and the ID under each name tell them apart.
3. Enter the **Name** (up to 80 characters) and click **Create resource pool**.

The new pool starts with vCenter's defaults. Set its allocation next.

### 2. Set CPU and memory allocation

1. Choose **⋮ → Edit resource allocation**.
2. For **CPU** (in MHz) and **Memory** (in MB) set:
   - **Reservation**: what the pool guarantees to its VMs and child pools;
   - **Limit**: the most it may use even when the cluster has more; or switch on **Unlimited**;
   - **Shares**: *Low*, *Normal*, *High* or *Custom* (with **Custom shares**, 1 to 1,000,000), which decide who
     gets more when pools compete.
3. **Expandable CPU reservation** / **Expandable memory reservation** let the pool borrow unreserved capacity
   from its parent when its own reservation is used up.
4. Click **Save** (enabled once something changed and the values are valid: the limit can't be below the
   reservation).

![Resource allocation of a pool](../images/admin/05-resource-allocation.png)

If the dialog says *This vCenter doesn't report the pool's allocation*, the vCenter Server is older than vSphere
7.0 Update 1.

> A reservation the parent can't give makes VMs fail to power on. Start with shares, and reserve only what must
> be guaranteed.

### 3. Rename or delete a pool

- **⋮ → Rename**: up to 80 characters.
- **⋮ → Delete resource pool**: its virtual machines and child pools move to the parent pool.

To put a VM in a pool, choose the pool when you create the VM ([Create a VM](../workloads/02-create-vm.md)), or
set a VM's own reservation, limit and shares in its settings
([VM hardware and settings](../workloads/04-vm-hardware-and-settings.md)).

## Datastore clusters and Storage DRS

A datastore cluster groups datastores of one datacenter that the same hosts see. Storage DRS places new disks
on them and moves disks when a datastore fills past the space threshold.

### Read the list

| Column | Meaning |
|---|---|
| **Name** | the datastore cluster; click it to open its page |
| **vCenter Server** / **Datacenter** | where it lives |
| **Datastores** | how many member datastores it has; click the number to open the page's **Datastores** tab |
| **Used** | used / total space of the members; amber above 75%, red above 90% |
| **Storage DRS** | *Fully automated*, *Manual* or *Off* |
| **Space threshold** | the fill level at which Storage DRS acts (wide screens only) |

![Datastore clusters](../images/admin/05-datastore-clusters.png)

A datastore cluster's page has two tabs:

- **Overview**: **Details** (name, datacenter, number of datastores, vCenter, ID), **Storage DRS** (state,
  automation, space threshold, check interval; **Edit** changes them) and **Capacity** (used and free space).
- **Datastores**: the member datastores with **Name**, **Type**, **Used**, **Capacity** and **ID**; a
  datastore's name opens its page.

The buttons at the top (**Storage DRS settings**, **Delete**) do the same as the row's **⋮** menu.

![A datastore cluster's Datastores tab](../images/admin/05-datastore-cluster-page.png)

### 1. Create a datastore cluster

1. Click **New datastore cluster**.
2. Choose the vCenter Server (when there are several) and the **Datacenter**, and enter the **Name**.
3. Tick the **Datastores** to put in it. Only datastores not yet in a datastore cluster are offered; you can add
   more later.
4. Set Storage DRS (on by default):
   - **Automation**: **Manual (recommendations)** or **Fully automated**;
   - **Space threshold (%)**: 50 to 100 (default 80);
   - **Check every (minutes)**: 60 to 43200 (default 480).
5. Click **Create**.

![New datastore cluster dialog](../images/admin/05-new-datastore-cluster.png)

The dialog offers the VMFS and NFS datastores of the vCenter Server that aren't in a datastore cluster yet:
Storage DRS doesn't take vSAN or vVols datastores, so they are not listed.

### 2. Change Storage DRS

**⋮ → Storage DRS settings** (or **Storage DRS settings** on the cluster's page) opens the same fields,
including **Turn on Storage DRS**. Click **Save**.

### 3. Add or take out datastores

- **⋮ → Add datastores** (or **Add datastores** on the page's **Datastores** tab): tick free datastores and
  click **Add N**. VMs keep running; their disks stay where they are until Storage DRS moves them.
- On the page's **Datastores** tab, a datastore's **⋮ → Take out of the cluster**, then **Take out**. It goes
  back to the datacenter's datastores; disks on it stay, and Storage DRS no longer balances them.

### 4. Delete a datastore cluster

**⋮ → Delete** (or **Delete** on the cluster's page), type the name to confirm. Only an empty datastore cluster can be deleted: take its datastores
out first.

For single datastores, browsing files and storage policies see
[Datastores and storage policies](../workloads/08-datastores-and-storage-policies.md).
