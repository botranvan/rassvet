# ESXi hosts and host maintenance

## Use case

You take ESXi hosts out of service for firmware, hardware or patch work without downtime for the VMs on them,
check a host's hardware and network links, start SSH for a support case, or set up a host's networking,
storage and PCI passthrough. All of this is on **vCenter → Hosts** (on a vCenter cloud:
**Inventory → ESXi hosts**), which shows the hosts of every workload domain's vCenter Server.

Hosts are added and removed in vCenter, or on VMware Cloud Foundation through the SDDC Manager: commissioning,
decommissioning and adding hosts to clusters are on **SDDC Manager → Hosts** and **SDDC Manager → Clusters**,
see [Workload domains, clusters and hosts](02-workload-domains.md). Hosts never need an entry in
`rassvet.toml`.

## Read the list

| Column | Meaning |
|---|---|
| **Host** | click to open the host page |
| **Connection** | *Connected*, *Disconnected* or *Not responding* (filter with the picker in the toolbar) |
| **Maintenance** | *In maintenance* or *No* |
| **Power** | *Powered on*, *Standby* or *Powered off* |
| **Workload domain** | shown when there are several vCenter Servers |
| **ID** | the vCenter managed object ID |

The list refreshes every 30 seconds. The row's **⋮** menu holds the actions below; which ones appear depends on
the host's state.

![Hosts in vCenter](../images/admin/04-hosts.png)

## Planned maintenance

1. Find the host and choose **⋮ → Enter maintenance mode**.
2. Read the impact preview in the dialog before you confirm:
   - how many **running** and **powered-off** virtual machines the host has (powered-off ones stay registered
     on it unless you switch on **Also move powered-off virtual machines**);
   - whether the other connected hosts of its cluster (not already in maintenance) have room: memory
     **Needed** (the configured memory of the running VMs) and CPU **Needed** (what the host uses now),
     against what is **Free on other hosts**;
   - warnings: *Not enough free memory / CPU on the other hosts*, *The largest virtual machine (…) fits on no
     single host*, *No other host of … can take them*, or *The host isn't in a cluster*;
   - whether DRS is on. With DRS off (or not fully automated) migrate the running VMs yourself, or the task
     waits.

   This is an estimate: HA admission control may reserve part of the free room, and hosts that couldn't be
   read aren't counted.

   ![Enter maintenance mode with the impact preview](../images/admin/04-enter-maintenance.png)
3. Click **Enter maintenance mode**. The dialog waits up to 5 minutes for the task; if the host isn't empty by
   then, it says the task is still running in vCenter. Running VMs must leave the host before it enters
   maintenance mode.
4. Do the work. Use **⋮ → Reboot host** or **⋮ → Shut down host** if needed: both only work for a host in
   maintenance mode (otherwise they are greyed out with *Put the host in maintenance mode first*). After a reboot the host stays in maintenance mode and shows as not responding
   until it is back. A host that was shut down needs its out-of-band console (iLO, iDRAC…) or someone at the
   server to start again.
5. Choose **⋮ → Exit maintenance mode**. The host runs VMs again, and DRS may move some back to it.

> Maintenance mode, reboot and shutdown need vCenter's vim25 session. When Rassvet couldn't open it, the
> **Maintenance** column shows "—" and these actions are hidden.

## Connect and disconnect

- **⋮ → Disconnect host**: vCenter stops managing the host. Its VMs keep running but can't be managed, and
  vSphere HA no longer protects them.
- **⋮ → Connect host**: vCenter connects to the host again with the credentials it already has.

**⋮ → Performance** opens the host's page on its **Performance** tab (see below).

## The host page

The header shows the connection state, *In maintenance* when it is, the product version and the workload
domain. Up to six tabs are shown; **Events** and **Permissions** are in the **Others ▾** menu after them (in a
narrow window, more tabs move there).

| Tab | What you find |
|---|---|
| **Overview** | **Hardware** (model, processor, sockets / cores / threads / MHz, memory), **ESXi** (version and build, boot time, uptime, ID), **Usage** (CPU and memory bars) and **Physical adapters**, a table with **Device**, **MAC address**, **Driver** and **Link speed** (with duplex, or *Link down*) |
| **Services** | each host service with its key, *Running* / *Stopped* state and startup policy |
| **Networking** | standard switches, port groups and VMkernel adapters |
| **Storage** | datastores and storage adapters |
| **PCI devices** | DirectPath I/O passthrough and SR-IOV |
| **Performance** | real-time CPU, memory, network and disk: the last hour, one sample every 20 seconds; **Show as table** switches to numbers |
| **Others → Events** | the newest 200 events vCenter keeps for the host: time, event type, message, user (**▸** shows a long message whole) |
| **Others → Permissions** | who has which vCenter role on the host; add, change and remove them ([Roles and permissions](07-roles-and-permissions.md)) |

![The Overview tab of a host](../images/admin/04-host-overview.png)

![The Performance tab of a host](../images/admin/04-host-performance.png)

### Services

1. Open the **Services** tab and use a service's **⋮**: **Start**, **Restart** or **Stop**. Services ESXi
   needs can't be stopped (*Required by ESXi*).
2. **Startup policy…** sets *Start and stop with host*, *Start and stop with firewall ports* or *Start and stop
   manually*.

![The Services tab of a host](../images/admin/04-host-services.png)

> Starting SSH (`TSM-SSH`) or the ESXi Shell (`TSM`) opens shell access to the host. Stop it again when you are
> done; ESXi shows a warning while it runs.

## Host networking (standard switches)

The **Networking** tab has three tables, each with its add button above it:

- **Standard switches**: **Add switch** (name, uplinks from the unused physical adapters, **MTU**: 1500, or
  9000 for jumbo frames if the physical network allows it). **⋮ → Edit uplinks and MTU** changes them; all
  chosen uplinks become active. Removing the uplink that carries management traffic disconnects the host, and a
  switch used by VMkernel adapters must keep at least one uplink. **⋮ → Remove** also removes its port groups.
- **Port groups**: **Add port group** (name, switch, **VLAN ID**: 0 for none, 4095 for all VLANs / guest
  tagging). **⋮ → Change VLAN**; **⋮ → Remove** only for a port group nothing is connected to.
- **VMkernel adapters**: **Add VMkernel adapter** on a standard port group no other adapter uses, with DHCP or
  a static **IPv4 address** and **Subnet mask**, the **MTU** and its **Services** (vMotion, provisioning,
  vSAN, replication, NVMe over TCP…). **⋮ → Edit IP settings**, **⋮ → Services** and **⋮ → Remove** (not for
  the management adapter). Services that have one adapter per host, like vMotion, move to the adapter you pick.

> Changing the management adapter's address, or taking management off the only adapter that has it, drops the
> host out of vCenter. Rassvet warns, and refuses the second.

On VMware Cloud Foundation hosts, management, vMotion and vSAN adapters sit on the cluster's distributed switch
(shown as *Distributed switch*); the standard switches only hold what was added by hand.

![Port groups and VMkernel adapters of a host](../images/admin/04-host-networking.png)

Distributed switches and NSX segments are managed elsewhere: see [VM networks](../workloads/09-vm-networks.md)
and [Networking and NSX](06-networking-nsx.md).

## Host storage

On the **Storage** tab, the **Datastores** table lists each datastore with type, used space, VM count and
whether it is accessible (click a name to open the datastore's page); **Storage adapters** lists HBAs with
model, type and status. **Rescan storage**, **New VMFS datastore** and **Mount NFS** sit above the datastores.

- **Rescan storage**: the host looks for new disks on every adapter, then for new VMFS volumes.
- **New VMFS datastore**: pick a free **Disk**, enter the **Datastore name** and type the disk's canonical name
  to confirm. The whole disk is formatted with VMFS 6 and anything on it is erased.
- **Mount NFS**: **NFS server**, **Export**, **Datastore name**, **NFS version** (3 or 4.1) and optionally
  **Read-only (ISO libraries)**. The export must allow the host's VMkernel address (root access for
  read-write).
- **⋮ → Unmount** an NFS datastore that has no VMs on it: the files stay on the server and other hosts keep
  their mount.

For datastores across all hosts see [Datastores and storage policies](../workloads/08-datastores-and-storage-policies.md).

## PCI passthrough and SR-IOV

On the **PCI devices** tab every PCI device shows its address, name and vendor, its **Passthrough** state and
its **SR-IOV** virtual functions. **Only devices that can be passed through** narrows the list.

1. **⋮ → Turn passthrough on** for a device. After the host reboots, ESXi stops using it and VMs on this host
   can use it as a DirectPath device. Don't pass through a device ESXi needs (its boot disk controller or
   management network adapter). A dependent device is passed through together with it.
2. For an SR-IOV capable NIC, **⋮ → SR-IOV virtual functions…** sets the number of virtual functions (0 turns
   SR-IOV off).
3. Both changes show *On after reboot* / *N after reboot* until the host restarts: put it in maintenance mode
   and reboot it as above.

![PCI devices of a host](../images/admin/04-host-pci-devices.png)

Then give a VM the device or a virtual function: see
[VM hardware and settings](../workloads/04-vm-hardware-and-settings.md).
