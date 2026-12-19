# Getting started

## Use case

You have a vCenter Single Sign-On account for a VMware Cloud Foundation (VCF) instance or a vCenter Server and
want to start working: sign in, see how much capacity is left and what needs attention, and find the page you
need. The same Rassvet can also hold OpenStack clouds; this guide covers the VMware side only.

## Choose the platform

When Rassvet holds several kinds of cloud, signing in takes two steps. The first one is **Cloud platform**,
which offers only the kinds your operator configured:

| Platform | Sign in with | What you get |
|----------|--------------|--------------|
| **VMware Cloud Foundation** | a vCenter Single Sign-On account with a role in SDDC Manager | every workload domain's vCenter, plus the SDDC Manager and NSX pages |
| **VMware vCenter** | a vCenter Single Sign-On account, with its domain (`user@vsphere.local` or `DOMAIN\user`) | one vCenter Server |
| **VMware ESXi** | a local account of the host (e.g. `root`) | the overview only: manage a standalone host through its vCenter |

1. Open Rassvet in your browser (your operator gives you the address).
2. Click the platform. When a platform has more than one cloud, the line under its name shows how many.
3. To go back, click the platform name above the form (**Change**).

![Choose the cloud platform](../images/workloads/01-platform-picker.png)

When only one platform is configured, Rassvet skips this step.

## Sign in to a VCF cloud

1. Choose **VMware Cloud Foundation**.
2. If there are several VCF clouds, pick one in **Cloud**.
3. Enter **Username** (e.g. `administrator@vsphere.local`) and **Password**, then click **Sign in**.

![Sign in to a VCF cloud](../images/workloads/01-sign-in.png)

One sign-in is enough for the whole VCF instance. Rassvet signs you in to the SDDC Manager, then, with the
same account, to the vCenter Server of every workload domain the SDDC Manager lists, and to the NSX Managers
(with your account, or with a service account your operator set up). For safety, Rassvet only sends your
password to the host names your operator allowed.

> A vCenter that refuses the sign-in doesn't stop you: the overview shows a warning such as *vCenter Server
> vc02.example.com: not signed in (...); its virtual machines are not shown*, and the other domains work as
> usual. Sign out and in again once the problem is fixed.

Signing in to a **VMware vCenter** cloud works the same way, with one vCenter only. Your session ends after a
period of inactivity or when you click **Sign out** in the account menu.

## The overview

**Overview** at the top of the left menu is the home page of the cloud. Click **Refresh** to read it again.
Everyone sees the counters, the endpoint and the session. Admins (see [User and admin screens](#user-and-admin-screens))
find the full overview below, with health, alarms, topology, tasks and components, under **Admin → Overview**.

![Overview of a VCF cloud: counters, capacity and health](../images/workloads/01-overview.png)

- **Counters** — for VCF: **Workload domains** (management and VI), **Clusters**, **Hosts** (assigned and
  free), **vCenter Servers** and **NSX Managers**. For vCenter: virtual machines, hosts, clusters,
  datacenters, datastores and networks.
- **Capacity** — on VCF, CPU, memory and storage used on the hosts, plus datastore space on every vCenter.
  On a vCenter cloud only datastore space is shown (the vCenter REST API doesn't report host usage).
- **Health** — **Workload domains** (VCF), **vCenter hosts** and **Virtual machines**, split into
  *Healthy*, *Warning*, *Critical*, *Disconnected* or *Unknown*, and *Powered on*, *Suspended*, *Powered off*.
  Click a title to open its list.
- **Alarms** — the unacknowledged vCenter alarms, with the number of critical and warning ones. **All alarms**
  opens the full list ([Alarms and tasks](11-alarms-and-tasks.md)).
- **Topology** (VCF) — each workload domain with its vCenter Server, NSX Manager and clusters (number of
  hosts, primary storage type), as the SDDC Manager links them.
- **Recent tasks** (VCF) — the last SDDC Manager tasks and how many failed. **All tasks** opens the list.
- **Components** — every VMware module and whether Rassvet can use it: **SDDC Manager** (version, and a note
  when the release isn't supported: Rassvet supports VCF 5.2 and 9.x), **vCenter Server** (one line per
  vCenter, e.g. *3 of 3 signed in*), **vSAN**, **NSX** (VCF: one line per NSX Manager, signed in at sign-in),
  **VCF Automation**, and the enabled extensions: **vSphere Kubernetes Service** (*Enabled on N of M vCenter
  Servers*) and **VCF Operations** (its address, or why Rassvet couldn't sign in to it). Each shows a state:

![Alarms, topology and recent tasks on the overview](../images/workloads/01-overview-lower.png)

  | State | Meaning |
  |-------|---------|
  | **Available** | present and usable with your account |
  | **Not configured** | Rassvet has no connection for it |
  | **Not installed** | the platform reports it isn't deployed |
  | **Unsupported** | this kind of cloud or API version doesn't have it |
  | **Unauthorized** | your account may not read it |
  | **Connection failed** | it couldn't be reached, or answered with an error |

- **Endpoint** and **Session** — product, version and build, your user and **Signed in until**.

![Components, endpoint and session](../images/workloads/01-overview-components.png)

An ESXi cloud shows only the components, the endpoint and a note: manage the host through its vCenter for
the full inventory.

## Find your way around

The left menu of a VMware cloud has two modes, as on OpenStack: **User** for the virtual machines and what they
use, and **Admin** for the infrastructure. Only admins have the **User / Admin** switch next to the cloud name.

**User** (everyone):

| Group | Pages |
|-------|-------|
| **Compute** | Virtual machines, Templates, Customization specs, VM folders, Tags, Snapshot report |
| **Storage** | Datastores, Storage policies |
| **Network** | VM networks |
| **Monitoring** | Alarms, vCenter tasks |
| **Kubernetes** | Supervisors, vSphere Namespaces (when the vSphere Kubernetes Service extension is enabled) |
| **Operations** | VCF Operations (when that extension is enabled) |

**Admin** (VCF cloud):

| Group | Pages |
|-------|-------|
| **Inventory** | Workload domains, Resource pools |
| **SDDC Manager** | Clusters, Hosts (as the SDDC Manager knows them: commissioning, domains), Certificates, Tasks, Health checks |
| **vCenter** | Clusters, Hosts (as the vCenter Servers see them: HA, DRS, vSAN, maintenance mode) |
| **NSX** | Segments, Gateways, Distributed firewall |
| **Storage** | Datastore clusters |
| **Network** | Network pools, Edge clusters |
| **Monitoring** | Alarm definitions |
| **Management** | vCenter Servers, NSX Managers, vCenter roles, Key providers, vCenter certificates, vCenter appliance, Passwords, Backups, License keys, SDDC Manager users, Settings |
| **Lifecycle** | Bundles, Upgrades, Cluster images |

A vCenter cloud has the same User pages and an Admin menu with clusters, hosts, resource pools, datastore
clusters, alarm definitions, vCenter roles, key providers, certificates and the appliance (no SDDC Manager,
vCenter or NSX groups: with one vCenter, its clusters and hosts are in Inventory). An ESXi cloud has only the overview. Admin pages have addresses under `/admin`.

On a VCF cloud, lists such as virtual machines merge every workload domain and add a **Workload domain**
column and filter. The top bar shows where you are, the cloud switcher and your account menu. VMware clouds
have no projects, regions or command palette.

In a list, click a name (or **⋮ → View details**) to open that item's page; the other ⋮ entries are quick
actions. Every dropdown has a search box: type to narrow its choices. A page shows at most six tabs (fewer in a
narrow window); the others are in the **Others ▾** menu at the end of the tab row.

## Work with several clouds

1. Click the cloud name in the top bar and choose **Sign in to another cloud**.
2. Pick the platform and the cloud, enter its credentials and click **Sign in**. You stay signed in to the
   others.
3. To switch, click the cloud name and pick another one under **Signed in to** (each shows your user and
   platform, e.g. *administrator@vsphere.local · VMware Cloud Foundation*). The sign-out icon next to a cloud
   leaves that cloud only.

Each browser tab remembers its own cloud, so you can keep a VCF cloud and an OpenStack cloud side by side.

![The cloud menu](../images/workloads/01-cloud-menu.png)

## User and admin screens

Rassvet reads your role from the platform when you sign in, as it reads Keystone roles on OpenStack:

| Cloud | You are an admin when |
|-------|-----------------------|
| **VMware Cloud Foundation** | SDDC Manager gives your account the role ADMIN or OPERATOR, or you are an administrator of one of its vCenter Servers |
| **VMware vCenter** | you hold *Permissions → Modify permission* on the vCenter root (as the *Administrator* role does) |
| **VMware ESXi** | always (the host's own account) |

Admins get the **User / Admin** switch and the admin pages; everyone else gets the user pages only. Your role
is shown in the account menu (**Role: SDDC Manager ADMIN**, **Role: vCenter user**, …). It is read at sign-in:
after your permissions change, sign out and in again.

Everything you do still goes to vCenter, the SDDC Manager or NSX as your own account, so their permissions
always apply: a change they refuse shows their error. For the details see
[Configuration and access](../admin/01-configuration-and-access.md#7-user-and-admin-screens-roles-from-the-platform).

## Collapse the menu and personal settings

- Click **Collapse menu** (panel icon next to the logo) to shrink the menu to icons; **Expand menu** brings
  the labels back. On narrow screens the menu is a drawer opened with the ☰ button.
- Open the account menu (your initial, top right) for the **Light / Dark / System** theme, the **Language**
  (English or Tiếng Việt, also on the sign-in page) and **Sign out**, which signs you out of every cloud.

## Next

- [Create a virtual machine](02-create-vm.md)
- [Manage virtual machines](03-manage-vms.md)
