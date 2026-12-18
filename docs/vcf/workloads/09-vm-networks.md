# VM networks and port groups

## Use case

Before you connect a VM you need to know which networks exist and which VLAN each one carries; and when a new
application VLAN is trunked to the hosts, someone has to create the port group for it. All networks VMs can
connect to are listed on **Network → VM networks**, for `vcenter` and `vcf` clouds (in VCF, across every
workload domain's vCenter Server). Distributed port groups can be created, edited and deleted right there.

Creating, editing and deleting port groups needs the Rassvet **admin** role.

## Read the list

| Column | Meaning |
|--------|---------|
| **Name** | network name |
| **Type** | *Distributed port group*, *Uplink port group*, *Standard port group* or *NSX segment* |
| **Switch** | the distributed switch of a distributed port group |
| **VLAN** | *None*, *VLAN 120*, *Trunk 100–199, 300* or *Private VLAN …* |
| **VMs** | how many VMs are connected (distributed port groups) |
| **Workload domain** | the vCenter Server (shown with several) |
| **ID** | vCenter's ID of the network |

![VM networks page](../images/workloads/09-networks.png)

Only distributed port groups can be changed here. The **⋮** menu of the other rows explains why:

- uplink port groups — *Uplink port groups are changed in the vSphere Client*;
- standard port groups — *Standard port groups are set on each host*;
- NSX segments — *NSX segments are managed in NSX* (see [Networking with NSX](../admin/06-networking-nsx.md)).

## Create a port group

The **Create port group** button appears when at least one vCenter has a distributed switch.

1. Click **Create port group**.
2. With several vCenter Servers, choose the **Workload domain**, then the **Distributed switch**.
3. Enter a **Name** (up to 80 characters).
4. Choose the **VLAN type**:
   - **None** — untagged traffic.
   - **VLAN** — the switch tags traffic with one **VLAN ID** (1–4094).
   - **VLAN trunking** — the guest tags its own traffic within the allowed **VLAN ranges**, e.g. `100-199, 300`
     (0 to 4094).
5. Set the **Number of ports** (default 8; it grows by itself when more VMs connect) and an optional
   **Description**.
6. Click **Create port group**. The port group appears on every host of the switch.

![Create port group dialog](../images/workloads/09-create-port-group.png)

> The VLAN must also be allowed on the physical switch ports of the hosts' uplinks, or VMs on it won't reach
> anything.

## Edit a port group

1. Choose **⋮ → Edit port group**.
2. Change the **Name**, **VLAN type**, VLAN, **Number of ports** or **Description** and click **Save**.

If VMs are connected the dialog warns *N VMs are connected: a VLAN change applies to them at once* — a wrong
VLAN cuts them off immediately. A port group that uses a private VLAN can be edited, but saving replaces the
private VLAN with the type you choose.

![Edit port group with connected VMs](../images/workloads/09-edit-port-group.png)

## Delete a port group

**⋮ → Delete port group** removes it from every host of the switch. It is greyed out with
*VMs are connected* while any VM uses it: move their network adapters to another network first (VM page →
**Network adapters** tab → **Change network**, see [VM hardware and settings](04-vm-hardware-and-settings.md)).

## Connect a VM to a network

Pick the network on the **Networks** step when you create a VM ([Create a virtual machine](02-create-vm.md)), or
on an existing VM use the **Network adapters** tab: **Add network adapter**, or **Change network** on an
adapter.

> Network pools, edge clusters and the NSX segments, gateways and firewall of a VCF cloud are covered in
> [Networking with NSX](../admin/06-networking-nsx.md).
