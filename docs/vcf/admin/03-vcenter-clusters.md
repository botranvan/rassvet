# vCenter clusters: HA, DRS, vSAN and images

## Use case

You look after the vSphere clusters themselves: high availability must be on, DRS must balance the load, two
database VMs must never share a host, licensed software must stay on licensed hosts, vSAN must be healthy, and
every host should run the same ESXi image. These settings live in each workload domain's vCenter Server, and
Rassvet shows the clusters of all of them on one page: **vCenter → Clusters** (on a vCenter cloud:
**Inventory → Clusters**).

> On VMware Cloud Foundation, create clusters and add or remove their hosts through the SDDC Manager
> ([Workload domains, clusters and hosts](02-workload-domains.md)), so it keeps managing them. Use this page for
> the settings of clusters that exist.

## Read the list

| Column | Meaning |
|---|---|
| **Name** | click to open the cluster page |
| **Workload domain** | the domain whose vCenter Server holds it (shown when there are several) |
| **vSphere HA** / **DRS** | *On* or *Off* |
| **ID** | the vCenter managed object ID |

The row's **⋮** menu has **Edit HA and DRS**, **DRS rules**, **Rename**, **Permissions** (opens the cluster
page on its **Permissions** tab, see [Roles and permissions](07-roles-and-permissions.md)) and **Delete**.

![Clusters in vCenter](../images/admin/03-clusters.png)

## 1. Turn HA and DRS on or off

1. Choose **⋮ → Edit HA and DRS**.
2. Switch **vSphere HA** (restarts the VMs of a failed host on the other hosts) and **vSphere DRS** (balances
   VMs across the hosts).
3. With DRS on, pick the **DRS automation level**:
   - **Fully automated**: vCenter places and migrates VMs itself;
   - **Partially automated**: vCenter places new VMs, migrations are only recommended;
   - **Manual**: placement and migrations are only recommended.
4. Click **Save**. The dialog waits for the vCenter task (up to 5 minutes; after that it says it is still
   running in vCenter).

![HA and DRS dialog](../images/admin/03-ha-drs.png)

> Turning DRS off deletes the cluster's resource pools and VM-host rules. Turning HA off leaves VMs unprotected.
> Maintenance mode and image remediation only move VMs by themselves in a fully automated DRS cluster.

## 2. Keep VMs together or apart: DRS rules

Open the cluster's page on its **DRS rules** tab (or choose **⋮ → DRS rules** in the list). The tab has two
tables, **Rules** and, under it, **Groups**. Rules only apply while vSphere DRS is on: the tab says so when DRS
is off.

- **Rules** shows each rule's **Name**, **Type** (with *Must* for a rule that is never broken), **Applies to**
  (its VMs) and **Status** (*Enabled*, *Disabled* or *Not in compliance*).
- **Groups** shows each group's **Name**, **Type** (*VM group* or *Host group*), **Members** and the rules it is
  **Used by**.

Click **▸** at the start of a row to see the members, each linked to its VM or host page (for a VM-host rule:
the VM group, the relation and the host group).

### Keep apart / keep together

1. Above **Rules** click **Add rule**.
2. Enter a **Name** and pick the **Rule**: **Keep apart** (anti-affinity: different hosts) or **Keep
   together** (affinity: the same host).
3. Pick at least two **Virtual machines** of this cluster. Keep **Enabled** on and click **Add rule**.

A rule that can't be met (more VMs to keep apart than hosts, for example) shows as **Not in compliance**.

![DRS rules of a cluster](../images/admin/03-drs-rules.png)

### VMs on hosts (VM-host rules)

1. Above **Groups** click **Add group**, enter a **Name**, choose the **Type** (**VM group** or **Host group**)
   and pick the members. Make one of each. A VM or host can be in several groups.
2. Above **Rules** click **Add rule**, pick **VMs on hosts**, the **VM group**, the **Relation** and the **Host
   group**:
   - **Must run on hosts in group** / **Must not run on hosts in group**: never broken, even by HA;
   - **Should run on hosts in group** / **Should not run on hosts in group**: DRS may break it when it has to.
3. Click **Add rule**.

Each rule's menu has **Edit**, **Enable** / **Disable** (a disabled rule is kept but ignored) and **Delete**
(the VMs stay where they are). A group's menu has **Edit members** and **Delete**; a group still used by a rule
can't be deleted, and groups can't be renamed.

## 3. The cluster page

Click a cluster name. It has five tabs: **Overview**, **DRS rules** (see above), **vSAN**, **Image and
updates** and **Permissions** (see [Roles and permissions](07-roles-and-permissions.md)).

### Overview

HA and DRS state, the ID, and a table of the cluster's **ESXi hosts** with their **Connection** and **Power**
state (click a host to open it, see [ESXi hosts](04-esxi-hosts.md)).

### vSAN

Shown when vSAN is on for the cluster.

- **Capacity**: used and total, **Free**, and **Promised to thin disks, not written**.
- **Services**: **Deduplication and compression** (or *Compression only*), **Performance service**,
  **Guest TRIM/UNMAP** and **Data-at-rest encryption**.
- **Health**: the overall state and each health test with its group and result (*Healthy*, *Warning*,
  *Error*). **Run tests again** runs a fresh health check instead of the cached one.

![The vSAN tab of a cluster](../images/admin/03-cluster-vsan.png)

To change the services, click **Edit** on the Services card, switch **Deduplication and compression**,
**Compression**, **Performance service** or **Guest TRIM/UNMAP**, and click **Save**.

> Changing deduplication or compression (all-flash clusters only) makes vSAN reformat every disk group one at a
> time, moving data off each first: it can take hours. VMs pick up an UNMAP change after a power off and on.
> Encryption is shown but changed with key providers ([Key providers and encryption](08-key-providers-and-encryption.md)).

### Image and updates (vSphere Lifecycle Manager)

If the cluster is still managed with baselines, the tab offers **Manage with a single image**: vCenter builds
an image from the software on the hosts and checks every host can use it. Tick *I understand this cannot be
switched back to baselines* and click **Manage with an image**.

For an image-managed cluster:

- **Desired image** shows the **ESXi version**, release date, **Vendor add-on** and number of
  **Components**; the components are listed below with vendor and version.
- **Compliance** shows the status (*Compliant*, *Not compliant*, *Incompatible*, *Not checked yet*), when it
  was **Last checked**, the **Impact** (hosts restart, or enter maintenance mode) and which hosts are not
  compliant, incompatible or not checked, with vCenter's warnings and errors.

![The Image and updates tab of a cluster](../images/admin/03-cluster-image.png)

To update the hosts:

1. Click **Change ESXi version**, pick a base image from the vCenter depot, add an optional **Note** and click
   **Save image**. This only changes the desired image. (**⋮ → Remove from image** on a component works the
   same way.)
2. Click **Check compliance**: vCenter compares every host with the image; hosts keep running.
3. Click **Remediate**, choose **Every host that is not compliant** or a single host, accept the VMware EULA
   and click **Remediate**. Each host in turn enters maintenance mode, gets the image and restarts if needed.
   Running VMs move only if DRS is fully automated; otherwise move or power them off first. Long remediations
   keep running in vCenter after the dialog closes.

Image changes are made through a draft that Rassvet commits at once (and discards if a step fails). Drafts left
behind by other tools show under **Unfinished image changes** (draft, owner, creation time), with **⋮ → Discard**.

For VCF-wide upgrades through the SDDC Manager see [Lifecycle and upgrades](11-lifecycle-upgrades.md).

## 4. Datacenters and new clusters

- The **Datacenters** tab of the page lists the datacenters of each vCenter Server (**Name**, **Workload
  domain** with several vCenters, **ID**). **New datacenter** creates one; **⋮ → Delete** removes a datacenter
  if it is empty (no hosts or clusters), after you type its name.
- **New cluster** (page header, on the **Clusters** tab) creates an empty cluster: pick the **Datacenter**, enter the **Name**, choose **vSphere HA**
  and **DRS** and click **Create**. On VCF, prefer **SDDC Manager → Clusters → Create cluster**.

## 5. Rename or delete a cluster

- **⋮ → Rename**: 1 to 80 characters, without `/`, `\` or `%`.
- **⋮ → Delete**: only an empty cluster (no hosts) can be deleted; type its name to confirm.
