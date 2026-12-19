# Workload domains, clusters and hosts (SDDC Manager)

## Use case

New servers arrive and must become capacity: you commission them into the SDDC Manager, then build a new VI
workload domain for a team, or add the hosts to an existing cluster. Later you shrink a cluster, retire hosts
or delete a domain. In VMware Cloud Foundation the SDDC Manager must do these changes itself (so it keeps
managing the result); Rassvet drives it from **Inventory → Workload domains**, **SDDC Manager → Clusters** and
**SDDC Manager → Hosts**, and **Network → Edge clusters**.

Everything here is a long SDDC Manager operation. Rassvet starts it and shows *"… follow it in Tasks"*: follow
progress, retry or cancel on **SDDC Manager → Tasks** (see
[SDDC Manager administration](12-sddc-manager-administration.md)).

## How changes are checked first

Creating a domain, a cluster or an edge cluster, adding or removing hosts of a cluster, and renaming a cluster
all run an SDDC Manager **validation** first. The dialog shows *Validating the spec in SDDC Manager…* (or
*Validating the change in SDDC Manager…*) with the validation's state, and only starts the operation when the
validation **succeeded**. A result *with warnings* counts as failed. On failure the dialog shows *The validation
failed:* followed by every failed check with its message and remediation hint; fix the input and submit again.
If the validation still runs after 10 minutes (15 for a domain), Rassvet stops waiting: look at it again later.

## 1. Commission hosts

Hosts must be in the SDDC Manager's free pool before they can join a cluster.

1. Make sure a network pool with the vMotion and storage networks for the hosts exists (**Network → Network
   pools**, see [Networking and NSX](06-networking-nsx.md)).
2. Go to **SDDC Manager → Hosts** and click **Commission hosts**.
3. Choose the **Network pool** and the **Storage type**: *vSAN*, *vSAN ESA*, *NFS*, *VMFS on Fibre Channel*
   or *vVols*.
4. For each host enter its FQDN, the user name (default `root`) and the password. **Add a host** adds a row
   (up to 50) and copies the previous row's user name and password.
5. Click **Commission host** (or **Commission N hosts**). The SDDC Manager checks each host (reachable, ESXi
   version, network pool, storage) and adds it to the free pool.

![Commission hosts dialog](../images/admin/02-commission-hosts.png)

## 2. Read the hosts list

| Column | Meaning |
|---|---|
| **Host** | FQDN |
| **Status** | *Assigned* (in a cluster), *Free* (commissioned, usable) or *Unusable* |
| **Domain / cluster** | where an assigned host is |
| **IP address**, **ESXi** | management IP and ESXi version |
| **CPU / Memory / Storage** | usage bars; amber above 75%, red above 90% |
| **Network pool** | the pool it was commissioned into |

**Storage** and **Network pool** are only shown on wide screens.

![Hosts in the SDDC Manager](../images/admin/02-hosts.png)

Filter by status with the picker in the toolbar (**All hosts**, **Assigned**, **Free (commissioned)**,
**Unusable**). To decommission a host that is not assigned, use **⋮ → Decommission host**: it leaves the SDDC
Manager inventory, and must be re-imaged and commissioned again to be reused.

For the vCenter view of the same hosts (hardware, services, maintenance mode) see [ESXi hosts](04-esxi-hosts.md).

## 3. Create a workload domain

A VI workload domain gets its own vCenter Server, an NSX Manager cluster and a first vSAN cluster. It takes a
few hours.

1. Commission at least three free hosts (five for two failures to tolerate).
2. Go to **Inventory → Workload domains** and click **Create workload domain**.
3. Enter the **Domain name** (3 to 20 letters, digits or `-`; the cluster name follows as `<domain>-cl01`) and
   an optional **Organization**.
4. Under **Management network of the appliances** enter the **Gateway** and **Subnet mask**, then for the
   **vCenter Server**, the **NSX VIP** (the virtual IP of the NSX cluster) and **NSX Manager 1–3**: VM name,
   FQDN and IP address. Create the DNS records (forward and reverse) beforehand.
5. Enter the **Datacenter name** and pick the **vCenter Server size** (*tiny* to *xlarge*, default *small*)
   and **NSX Manager size** (*small* to *xlarge*, default *medium*).
6. Fill in the **First cluster** (see the cluster fields below).
7. Click **Validate and create**.

![Create workload domain dialog](../images/admin/02-create-workload-domain.png)

**Generated appliance passwords.** You never type the vCenter Server root password or the NSX Manager admin and
audit passwords. Rassvet generates them on the server (random, 16 characters, meeting the VCF password rules)
and sends them only to the SDDC Manager; they never reach the browser. Look them up or rotate them on
**Management → Passwords** ([Certificates, passwords and backups](09-certificates-passwords-backups.md)).

The list shows each domain's **Type** (*Management* or *VI*), **Status**, number of **Clusters**, **vCenter
Server**, **NSX Manager** and **SSO domain**. Click a domain's name to open its page:

- **Overview**: **Details** (name, type, status, vCenter Server, NSX Manager, SSO domain, ID) and
  **Capacity** (hosts, and CPU, memory and storage use of its clusters).
- **Clusters**: the domain's clusters with **Name**, **Status**, **Hosts**, **Primary datastore**, **Storage
  type** and **Stretched**; each row's **⋮** has the cluster actions of section 5.

A VI workload domain's page has **Delete** at the top, like **⋮ → Delete workload domain** in the list.

![Workload domains](../images/admin/02-workload-domains.png)

![A workload domain's page, Clusters tab](../images/admin/02-domain-page.png)

## 4. Cluster fields

The same fields appear when you create a domain or a cluster:

| Field | Notes |
|---|---|
| **Cluster name** | 3 to 20 letters, digits or `-` |
| **Storage** | *vSAN (original storage architecture)* or *vSAN Express Storage Architecture* |
| **vSAN datastore name** | empty: `<cluster>-ds-vsan01` |
| **Failures to tolerate** | *1 failure (3 hosts or more)* or *2 failures (5 hosts or more)* |
| **Distributed switch name** | empty: `<cluster>-vds01`. One switch carries management, vMotion, vSAN and NSX; its port groups are named `<cluster>-vds01-pg-mgmt`, `-pg-vmotion`, `-pg-vsan` |
| **Physical NICs of each host** | 2 to 8, e.g. `vmnic0, vmnic1` |
| **NSX host overlay VLAN** | 0 to 4094: the VLAN of the hosts' tunnel endpoints (TEP) |
| **Hosts** | tick free hosts in the table (**FQDN**, **Storage**, **Network pool**; a filter box once there are 8 or more); the counter shows how many you need |

## 5. Clusters: create, expand, shrink, rename, delete

On **SDDC Manager → Clusters** each cluster shows its **Workload domain**, **Status**, **Hosts**,
**Primary datastore** and whether it is **Stretched**.

![Clusters in the SDDC Manager](../images/admin/02-clusters.png)

- **Create cluster**: pick the **Workload domain**, fill in the cluster fields, click **Validate and create**.
- **⋮ → Add hosts** (expand): tick free hosts, check the **Distributed switch of the cluster** (default
  `<cluster>-vds01`) and the **Physical NICs of each host**, click **Validate and add**. Below, the SDDC
  Manager refused the change because a NIC of one host has no link:

  ![Add hosts: a failed validation](../images/admin/02-add-hosts-validation.png)
- **⋮ → Remove hosts** (shrink): tick the hosts. Their VMs (and vSAN data) move to the other hosts first; the
  removed hosts go back to the free pool. A cluster keeps at least one host. **Force: remove hosts that don't
  respond** is for dead hosts. Click **Validate and remove**.
- **⋮ → Rename**: up to 80 letters, digits, `-`, `_` or `.`.
- **⋮ → Delete cluster**: type the name to confirm. Its VMs and vSAN datastore are deleted, and its hosts go to
  the free pool, where they must be decommissioned and re-imaged before reuse. The last cluster of a domain
  can't be deleted: delete the domain.

> Create clusters here rather than on **vCenter → Clusters**: a cluster made directly in vCenter isn't managed
> by the SDDC Manager.

## 6. Delete a workload domain

**⋮ → Delete workload domain** (not offered for the management domain). Type the name to confirm. Its
clusters, vCenter Server and VMs are removed and its hosts go back to the free pool, where they must be
decommissioned and re-imaged before reuse.

## 7. Edge clusters

NSX Edge clusters give a domain north-south routing. **Network → Edge clusters** lists them with their **NSX
Manager** and **Edge nodes**; Rassvet can create them (changing or removing an edge cluster is done in the
SDDC Manager).

1. Click **Create edge cluster**.
2. Enter the **Name**, **Edge size** (*small* to *xlarge*), **Tier-0 availability** (*Active-active* or
   *Active-standby*), **Tier-0 routing** (*eBGP* with a **Local ASN**, or *Static*), **MTU** (1600 to 9000)
   and optional **Tier-0 name** / **Tier-1 name** (up to 30 characters).
3. For each **Edge node** (two to start; **Add edge node** up to 8 for active-active, 2 for active-standby):
   FQDN, vSphere cluster, management IP/prefix and gateway, TEP 1 and TEP 2 IP/prefix, TEP gateway and TEP
   VLAN, and two uplinks with VLAN, interface IP/prefix and the BGP peer IP (with **Peer ASN** and an optional
   BGP password) or next hop IP.
4. Click **Validate and create**.

As for domains, Rassvet generates the edge nodes' root, admin and audit passwords on the server. A BGP password
is sent once and not kept.
