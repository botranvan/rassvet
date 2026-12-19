# Create a virtual machine

## Use case

You need a new virtual machine in a workload domain: an empty one to install from an ISO image, or a copy of a
ready-made template from a content library, with the size, placement, disks and networks you choose. On a VCF
cloud you also pick which workload domain's vCenter Server it goes to.

## Start the wizard

1. Open **Compute → Virtual machines** and click **Create virtual machine**.
2. The wizard has seven steps, listed on the left: **Details**, **Source**, **Size**, **Placement**,
   **Disks & media**, **Networks** and **Review**. Move with **Next** and **Back**, or click a step. A step
   that still needs something shows a hint at the bottom and an amber number once you've passed it.

The page header shows the vCenter Server the VM is created on (*On vCenter Server vc01.example.com.*).

## Details

1. Enter the **Virtual machine name** (up to 80 characters).
2. On a VCF cloud with several domains, pick the **Workload domain**. Rassvet proposes a VI workload domain
   rather than the management domain (which runs VCF itself). Domains whose vCenter you aren't signed in to are
   greyed out with the reason.
3. For a new, empty VM choose the **Guest OS** (grouped as Windows, Linux and Other) and the **Firmware**:
   **UEFI** (recommended for current operating systems) or **BIOS** (for old ones). A template brings its own,
   so both are locked when you deploy from one.

Changing the workload domain resets the template, ISO image and customization spec you picked, since those
belong to one vCenter.

![Details step](../images/workloads/02-details.png)

## Source

Pick one of the two tabs:

- **New virtual machine** — an empty VM. Install its operating system from an ISO image (step *Disks & media*)
  or over the network.
- **From a template (n)** — a table of the VM and OVF templates in the content libraries of the chosen vCenter:
  **Name** (with the description), **Type** (**VM template** or **OVF template**), **Size** and **Updated**.
  Click a row to select it; with more than seven templates a **Filter** box narrows the list.

For a **VM template** you can also choose a **Guest customization** spec: it sets the host name, network and
domain in the guest on first boot (VMware Tools must be installed in the template). See
[Customization specs](06-customization-specs.md).

![A content library template with a customization spec](../images/workloads/02-source.png)

> vSphere templates (VMs converted to templates in the inventory) are deployed from
> **Compute → Templates** instead; see [Templates and content libraries](05-templates-and-content-libraries.md).

## Size

1. Click a ready-made size: **x-small** (1 vCPU, 2 GiB), **small** (2, 4 GiB), **medium** (4, 8 GiB), **large**
   (8, 16 GiB), **x-large** (8, 32 GiB) or **2x-large** (16, 64 GiB).
2. Or type your own **vCPUs** and **Memory (GiB)** (in steps of 0.25 GiB).

For a template, the size you choose replaces the template's own CPU and memory.

![Size step](../images/workloads/02-size.png)

## Placement

1. **Cluster** — DRS picks the host in the cluster. Each cluster shows whether it has DRS and HA.
2. **Folder** — the VM folder of the inventory (Rassvet proposes the root `vm` folder).
3. **Datastore** — only the datastores every connected host of the chosen cluster mounts (for example
   `w01-cl01-ds-vsan01` for cluster `w01-cl01`, not the other cluster's vSAN datastore); each shows free space,
   capacity and type. Rassvet proposes the one with the most free space, and proposes again when you change the
   cluster.

![Placement step](../images/workloads/02-placement.png)

## Disks & media

- **Disks** (new VM) — the **Boot disk** (40 GiB by default) and any **Data disk** you add with
  **Add a data disk**. Each needs at least 1 GiB. A template brings its own disks, placed on the chosen datastore.
- **CD/DVD drive** (new VM) — pick an **ISO image** from the vCenter's content libraries. It is mounted at first
  boot so you can install the operating system.

![Disks and an ISO image for a new VM](../images/workloads/02-disks-media.png)

## Networks

1. Choose a network for **Adapter 1**: standard or distributed port groups, and NSX segments.
2. For a new VM, click **Add an adapter** for more (up to 10).

With a template, the template's first adapter is connected to the network you choose.

![Networks step](../images/workloads/02-networks.png)

## Review and create

1. Check each line; **Change** jumps back to its step.
2. Leave **Power on after creation** on to start the VM right away.
3. Click **Create virtual machine**. When it is done, Rassvet opens the new VM's page.

![Review step](../images/workloads/02-review.png)

For an empty VM with an ISO, open the remote console to install the guest OS
([Manage virtual machines](03-manage-vms.md#remote-console-and-screenshot)), then install VMware Tools.

## Other ways to get a VM

- **Clone** an existing VM, from its **⋮** menu ([Manage virtual machines](03-manage-vms.md#clone-migrate-and-templates)).
- **Deploy** a vSphere template from **Compute → Templates**
  ([Templates and content libraries](05-templates-and-content-libraries.md)).
- **Register** a VM whose files are already on a datastore
  ([Manage virtual machines](03-manage-vms.md#remove-from-inventory-and-register)).

## Tips

- Creating a VM needs the vCenter privileges to create VMs on the chosen folder, resource pool and datastore.
- If the source list is empty, the vCenter has no content library templates yet: save a VM as a template first
  ([Manage virtual machines](03-manage-vms.md#clone-migrate-and-templates)).
