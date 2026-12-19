# Networking: network pools, edge clusters and NSX

## Use case

Before hosts can be commissioned they need IP ranges and VLANs for vMotion and storage traffic. Workload
domains need NSX Edge clusters to reach the physical network, and the virtual machines need NSX segments,
tier-1 gateways and firewall rules. In a VCF cloud the **Network** group of the menu holds
**Network pools** and **Edge clusters**, which come from the SDDC Manager, and the **NSX** group holds
**Segments**, **Gateways** and **Distributed firewall**, from the NSX Managers of the workload domains.

## Network pools

A network pool holds the vMotion, vSAN, NFS and iSCSI networks of hosts. Each host is commissioned into a
network pool (see [ESXi hosts](04-esxi-hosts.md)).

The list on **Network → Network pools** shows each pool's **Networks** (types), its **vMotion** and **vSAN**
subnet with VLAN, and the number of **Free IPs** left in its ranges. Hover a subnet to see its IP ranges.

![Network pools](../images/admin/06-network-pools.png)

### Create a network pool

1. Click **Create network pool** and enter a **Name** (e.g. `np-wld01`).
2. A vMotion and a vSAN network are prefilled. For each network choose its type and fill in **VLAN ID**,
   **MTU** (default `9000`), **Subnet**, **Mask**, **Gateway**, **Range start** and **Range end**.
3. Use **Add a network** for NFS or iSCSI (each type once), or the **×** button to remove one.
4. Click **Create network pool**.

![Create network pool dialog](../images/admin/06-create-network-pool.png)

> Size the range for the hosts you will commission: every host takes one address per network.

### Delete a network pool

Choose **⋮ → Delete network pool**. Only a pool that no host uses can be deleted.

## Edge clusters

**Network → Edge clusters** lists the NSX Edge clusters with their **NSX Manager** and **Edge nodes**. An edge
cluster gives a workload domain north-south routing (a tier-0 and a tier-1 gateway) and network services.

![Edge clusters](../images/admin/06-edge-clusters.png)

### Create an edge cluster

1. Click **Create edge cluster**.
2. Enter the **Name** (e.g. `sfo-w02-ec01`) and choose the **Edge size** (*small* to *xlarge*).
3. Choose **Tier-0 availability**: *Active-active* (up to 8 edge nodes) or *Active-standby* (at most 2).
4. Choose **Tier-0 routing**: *eBGP* (enter the **Local ASN**) or *Static*. Set the **MTU** (1600–9000).
5. Optionally name the gateways with **Tier-0 name (optional)** and **Tier-1 name (optional)**.
6. For each **Edge node** enter its **FQDN**, the **vSphere cluster** to deploy it on, the **Management
   IP/prefix** and **Management gateway**, **TEP 1 IP/prefix** and **TEP 2 IP/prefix**, the
   **TEP gateway** and **TEP VLAN**. The two uplinks are rows under the headings **VLAN**,
   **Interface IP/prefix** and **BGP peer IP** (with *eBGP*, also **Peer ASN** and an optional
   **BGP password (optional)**) or **Next hop IP** (with *Static*). Use **Add edge node** or **Remove the last edge
   node** to change the count.
7. Click **Validate and create**. SDDC Manager validates the spec first; the edge cluster is created only if
   it passes. Follow the creation under **SDDC Manager → Tasks**.

![Create edge cluster dialog](../images/admin/06-create-edge-cluster.png)

> Rassvet generates the edge nodes' root, admin and audit passwords on the server; they never reach the
> browser. SDDC Manager keeps them — see [Passwords](09-certificates-passwords-backups.md#passwords). A BGP
> password is sent once and not kept by Rassvet.

Creating workload domains and clusters, which edge clusters serve, is described in
[Workload domains](02-workload-domains.md).

## NSX pages: choose the manager

The three NSX pages work on one NSX Manager at a time. With several managers, pick one in the selector at the
top right (it shows each manager's workload domains and version). A manager Rassvet could not sign in to is
greyed out and a note shows the reason, e.g. *Not signed in to NSX Manager … : …*.

## Segments

**NSX → Segments** lists the networks VMs connect to: **Connected gateway**, **Gateway address**,
**VLAN**, **Transport zone** and **ID**. A segment connected to a tier-1 gateway is routed; one without a
gateway is isolated.

![NSX segments](../images/admin/06-nsx-segments.png)

1. Click **New segment** and enter a **Name** (the NSX ID is derived from it and shown below the field).
2. Choose the **Transport zone** (an overlay zone is preselected). It is fixed once the segment exists.
3. For an overlay zone choose the **Connected gateway** (a tier-1 gateway) or leave *None (isolated)*. For a
   VLAN zone enter the **VLAN IDs** instead (e.g. `120`, or ranges such as `100-110`).
4. Enter the **Gateway address** with its prefix length, e.g. `10.10.10.1/24`.
5. Optionally enter **DHCP ranges** (e.g. `10.10.10.100-10.10.10.200`); they need a gateway address and a
   DHCP profile on the gateway or segment in NSX.
6. Add a **Description** and click **Create**.

![New segment dialog](../images/admin/06-new-segment.png)

**⋮ → Edit** changes the same fields; **⋮ → Delete** removes the segment — NSX refuses while VMs or other
objects are connected to it.

Segments then show up as networks for VM network adapters (see
[VM networks](../workloads/09-vm-networks.md)). An **SR-IOV network adapter** can also use an NSX segment, as
long as the segment is on a distributed switch (NSX doesn't support SR-IOV on N-VDS networks); it is added on
the VM's **Others → Security and devices** tab (see
[VM hardware and settings](../workloads/04-vm-hardware-and-settings.md)).

## Tier-1 gateways

**NSX → Gateways** has four tabs: **Tier-1 gateways** (editable), and **Tier-0 gateways**,
**Edge clusters** and **Transport zones** (read only).

![Tier-1 gateways](../images/admin/06-nsx-gateways.png)

1. On **Tier-1 gateways** click **New tier-1 gateway** and enter a **Name**.
2. Choose the **Tier-0 gateway** it connects to (or *None*).
3. Choose an **Edge cluster** only if the gateway needs services such as NAT, load balancing or the gateway
   firewall; plain routing doesn't need one (*None (distributed routing only)*).
4. Pick what to advertise under **Route advertisement** (default *Connected segments and service ports*;
   also static routes, NAT IPs, load balancer VIPs and SNAT IPs, DNS forwarder and IPsec endpoint IPs).
5. Click **Create**.

![New tier-1 gateway dialog](../images/admin/06-new-tier1-gateway.png)

**⋮ → Delete** is refused by NSX while segments are connected to the gateway.

## Distributed firewall

**NSX → Distributed firewall** manages the east-west firewall applied at every VM's network
adapter. Policies run by category (Ethernet, Emergency, Infrastructure, Environment, Application), then by
sequence number; the first matching rule wins. The page has two tabs, **Policies** and **Groups**; with
several NSX Managers, choose one in the **NSX Manager** selector.

![Distributed firewall policies](../images/admin/06-nsx-firewall.png)

### Groups

On the **Groups** tab, **New IP address group** creates a group from addresses, CIDRs or ranges
(e.g. `10.10.10.0/24, 10.20.0.5`). Groups with other membership criteria are listed but edited in NSX.

### Policies and rules

The **Policies** tab lists each **Policy** with its **Category**, **Sequence**, whether it is **Stateful**,
and its **ID**.

1. Click **New policy**: enter the **Name**, the **Category**, the **Sequence number** (lower runs first; the
   next free number is suggested) and whether it is **Stateful** (fixed once created). Click **Create**.
2. Click the policy's name. Its page shows the category, sequence and stateful setting, and the rules in
   sequence order: **Sequence**, **Rule**, **Sources**, **Destinations**, **Services**, **Direction** and
   **Action** (a disabled rule is struck through and marked *Disabled*). **Edit policy** and
   **Delete policy** are at the top.

   ![A firewall policy's page with its rules](../images/admin/06-nsx-firewall-policy.png)
3. Click **New rule**. Enter the **Name** and **Sequence number**, pick **Sources**, **Destinations** and
   **Services** (none chosen means *Any*), the **Action** (*Allow*, *Drop*, *Reject* or
   *Jump to application*) and **Direction** (*In and out*, *In* or *Out*), and optionally **Log matches** or
   **Disabled**. Click **Create**.

![New rule dialog](../images/admin/06-new-firewall-rule.png)

A rule's **⋮** has **Edit** and **Delete**; a policy's **⋮** in the list has **Edit** and **Delete**.
Deleting a policy deletes its rules; traffic they matched falls to the next policies.

> Rassvet reads each NSX object, applies your change and sends it back whole, so settings the form doesn't
> show are kept.

## How Rassvet signs in to NSX

At VCF sign-in Rassvet signs in to every NSX Manager cluster the SDDC Manager lists. With `nsx_auth = "user"`
(default) it uses your own account, but only for managers inside the allowed domains; with `"service"` it uses
a service account from the configuration. A manager that refuses never fails the VCF sign-in — it is just
shown as not signed in. If your NSX session ended after idling, sign out and in again. See
[Configuration and access](01-configuration-and-access.md).

All NSX changes are audited. The NSX pages are for admins of the cloud only: Rassvet refuses them to other
users, also when NSX is reached with a service account (see
[Roles and permissions](07-roles-and-permissions.md#vcenter-permissions-and-the-rassvet-screens)).
