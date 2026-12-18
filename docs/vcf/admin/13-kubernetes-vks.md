# Kubernetes: vSphere Kubernetes Service

## Use case

Some of your vSphere clusters run Workload Management (vSphere Kubernetes Service, VKS): they are
*Supervisors*, and teams get *vSphere Namespaces* on them where VKS clusters and vSphere Pods run. You want to
see which Supervisors are healthy and hand out namespaces without opening each vCenter. The **vSphere
Kubernetes Service** extension adds **Kubernetes → Supervisors** and **Kubernetes → vSphere Namespaces** to
vCenter and VCF clouds.

## What the cloud needs

- vCenter Server 7.0 U2 or later (the vSphere Automation REST API the extension uses).
- Workload Management enabled on at least one cluster. Enabling it, and creating VKS clusters, is done in
  vCenter: Rassvet doesn't do it.
- Rassvet built with the `ext-vks` feature, which is on by default. The extension needs no settings: it
  appears on every vCenter and VCF cloud.

The cloud's overview page shows the extension on its **Components** card: *Enabled on N of M vCenter
Servers* when at least one vCenter has a Supervisor, *Not enabled on the vCenter Servers* otherwise.

On a VCF cloud the extension reads every vCenter Server Rassvet is signed in to (one per workload domain) and
merges their lists. A vCenter without Workload Management is skipped silently; a vCenter that fails is named
in an error notice above the table, and the others are still shown.

## Supervisors

**Kubernetes → Supervisors** lists the clusters with Workload Management enabled:

| Column | Meaning |
|--------|---------|
| **Cluster** | the vSphere cluster's name |
| **Configuration** | the Supervisor's configuration state, e.g. *Running* (green), *Configuring* (amber) or *Error* (red) |
| **Kubernetes** | the state of its Kubernetes control plane, e.g. *Ready* |
| **ID** | the cluster id in vCenter (e.g. `domain-c8`) |

![Supervisors page](../images/admin/13-supervisors.png)

The page is read-only and refreshes every minute. When it says *No Supervisor: Workload Management is not
enabled on these vCenter Servers.*, there is nothing to manage here yet.

## Create a vSphere Namespace

1. Go to **Kubernetes → vSphere Namespaces** and click **Create namespace** (disabled while no Supervisor
   exists).
2. Pick the **Supervisor** that will host the namespace.
3. Enter the **Name**: lowercase letters, digits and hyphens, at most 63 characters, not starting or ending
   with a hyphen (it becomes a Kubernetes namespace), e.g. `team-a`.
4. Optionally enter a **Description** (up to 1024 characters).
5. Click **Create namespace**. The new namespace shows its **Status** (*Configuring*, then *Running*) while
   vCenter configures it.

![Create vSphere Namespace dialog](../images/admin/13-create-namespace.png)

The namespace is created empty. Give it storage policies, VM classes, permissions and resource limits in
vCenter (**Workload Management → Namespaces**) before handing it to a team: Rassvet doesn't set them.

## Read and delete namespaces

**Kubernetes → vSphere Namespaces** lists every namespace of every Supervisor: **Namespace**, **Status**,
**Supervisor** (the cluster id) and **Description**.

![vSphere Namespaces page](../images/admin/13-namespaces.png)

To delete a namespace:

1. Choose **⋮ → Delete namespace** on its row.
2. Read the warning: everything in the namespace is deleted with it — VKS clusters, vSphere Pods, VMs and
   volumes.
3. Confirm with **Delete namespace**.

![Delete namespace confirmation](../images/admin/13-delete-namespace.png)

> Make sure the team has moved its workloads and data first. There is no undo.

## Who can do what

Everyone with access to the cloud can read both pages. Creating and deleting namespaces needs the `admin` role
inside Rassvet (see [Roles and permissions](07-roles-and-permissions.md)), and vCenter must allow your account
to manage namespaces. The extension can reach only the Supervisor and namespace paths of the vCenter API, and
every change is written to Rassvet's audit log.

## Not available yet

Creating or upgrading VKS clusters, VM classes, content libraries for namespaces and Harbor are not in
Rassvet; use vCenter or `kubectl` against the Supervisor for them.
