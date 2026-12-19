# VM hardware and settings

## Use case

A virtual machine needs a change to its virtual hardware or settings: another disk or network, an ISO image to
boot from, a serial console, a GPU or a passed-through NIC, a guaranteed share of the host, a different boot
order, or encryption and a vTPM for Windows 11. Everything here is on the VM's page
(**Compute → Virtual machines** → the VM) and works the same on **vCenter** and **VCF** clouds.

Changes to hardware need the matching vCenter privileges (*Virtual machine → Change configuration*).
Many changes need the VM powered off: the button is then greyed out with *Power off the virtual machine first*.

## Disks

The **Disks** tab is a table with a row per virtual disk: **Name** (*Hard disk 1*…), **Controller** (bus and slot,
e.g. *SCSI 0:1*), **Capacity**, **Datastore** (click it to open the datastore) and **File** (the VMDK path on
the datastore).

- **Add disk** — a new thin disk on the VM's datastore. Enter the **Size (GiB)**.
- **⋮ → Extend disk** — enter the **New size (GiB)**. Disks only grow, and not while the VM has snapshots.
  Afterwards extend the partition and file system inside the guest.
- **⋮ → Remove disk** — detaches the disk from the VM. Its VMDK file stays on the datastore.

![Disks tab](../images/workloads/04-disks.png)

![Extend a disk](../images/workloads/04-extend-disk.png)

## Network adapters

The **Network adapters** tab lists each adapter with its **Network**, **Adapter type** (*VMXNET3*, *E1000E*…),
**MAC address**, **Status** (**Connected** / **Disconnected**) and whether it should **Connect at power on**.

- **Add network adapter** — pick the **Network** and keep **Connect at power on**. The adapter is a VMXNET3.
- **⋮ → Change network** — moves the adapter to another port group or NSX segment.
- **⋮ → Connect** / **Disconnect** (VM running) — plugs or unplugs the virtual cable.
- **⋮ → Remove network adapter**.

![Network adapters and the menu of an adapter](../images/workloads/04-network-adapters.png)

![Add a network adapter](../images/workloads/04-add-network-adapter-dialog.png)

## CD/DVD drives

The **CD/DVD drives** tab lists each drive with its **Controller** (e.g. *SATA 0:0*), **Media** (*Datastore ISO
file*, *Host device* or *Client device*), **Datastore** and **ISO file or device**, **Status** and **Connect at
power on**. Actions:

- **Mount ISO image** — adds a new drive with an ISO image from a content library.
- **⋮ → Insert ISO from datastore** — pick the **Datastore**, browse its folders (each entry shows its **Name**,
  **Modified** time and **Size**) and click an `.iso` file, then **Insert**. A connected drive shows it to the
  guest right away.
- **⋮ → Eject ISO** — the drive goes back to an empty client device.
- **⋮ → Connect** / **Disconnect** (VM running) — allowed to operators too.
- **⋮ → Remove CD/DVD drive**.

![Insert an ISO image from a datastore](../images/workloads/04-insert-iso.png)

## CPU and memory

**⋮ → Change CPU and memory** (also in the VM's **Actions** menu):

| Setting | Notes |
|---------|-------|
| **vCPUs**, **Memory (GiB)** | while the VM runs, only increases allowed by hot add work |
| **Cores per socket** | must divide the vCPU count; the hint shows the number of sockets. Powered-off VM only |
| **CPU hot add**, **Memory hot add** | let you add vCPUs or memory while the VM runs. Powered-off VM only |

The **Hardware** card on the Overview shows the current vCPUs, cores per socket, memory and hot add.

![Change CPU and memory of a running VM](../images/workloads/04-cpu-memory.png)

## Reservations, limits and shares

1. On the Overview, click **Edit** on the **Resource allocation** card.
2. For **CPU** (MHz) and **Memory** (MB) set:
   - **Reservation** — guaranteed to the VM (memory: at most the VM's memory). A reservation the host can't give
     stops the VM from powering on.
   - **Limit** — a cap even when the host has more; turn on **Unlimited** for none.
   - **Shares** — **Low**, **Normal**, **High** or **Custom** (then enter **Custom shares**): who gets more when
     VMs compete.
3. Click **Save**.

![Storage policy, resource allocation and boot options cards](../images/workloads/04-overview-settings.png)

![Edit the resource allocation](../images/workloads/04-resource-allocation.png)

## Notes, tags and custom attributes

- **Notes** card → **Edit** — free text up to 4096 characters, shown in vSphere as the VM's notes.
- **Tags** card → **Assign tag**, or the × on a tag to remove it.
- **Custom attributes** card — the pencil next to an attribute sets its value; **Manage** adds or removes
  attributes. See [Folders, tags and attributes](07-folders-tags-attributes.md).

## Boot options and boot order

The **Boot options** card shows the firmware, boot delay, boot order and whether setup opens at the next boot.
Click **Edit** to change:

- **Firmware** — **EFI** or **BIOS** (VM powered off). An installed guest OS usually won't boot after it changes.
- **Boot delay (seconds)** — time to press a key for the boot menu, 0 to 600.
- **Enter firmware setup at the next boot** — vCenter clears it after that boot.
- **Boot order** — tick the devices to try (**Hard disks**, **CD/DVD drive**, each adapter for network boot)
  and order them with the arrows. Tick none to use the firmware's default order.

![Boot options](../images/workloads/04-boot-options.png)

## Storage policy

The **Storage policy** card shows the policy of the VM home and of each disk (**Datastore default** when none).
Click **Change**, pick the **Storage policy**, keep **Apply to all disks too** to change the disks as well, and
click **Apply**. vCenter moves or reconfigures the files to meet the policy; this can take a while. Policies are
described in [Datastores and storage policies](08-datastores-and-storage-policies.md).

## Security and devices

The **Security and devices** tab (in the **Others ▾** menu of the tab row) groups the rest.

![Security and devices tab of a running VM](../images/workloads/04-security-devices.png)

### Encryption and vTPM

- **Encryption** → **Encrypt** (VM powered off, no snapshots): choose the **Key provider** (or the default),
  **What to encrypt** (**VM files and disks** or **VM files only**) and, for disks, an **Encryption storage
  policy** such as *VM Encryption Policy*. Encrypting disks rewrites them. A badge warns when a native key
  provider has no backup.
- **Decrypt** puts the files and disks back on the datastore's default policy. Remove the vTPM first.
- **Virtual TPM** → **Add vTPM** (VM powered off, EFI firmware) — needed for BitLocker, Secure Boot measurements
  and Windows 11. An unencrypted VM gets its files encrypted at the same time, with the default key provider.
- **Remove** the vTPM loses its secrets: the guest may ask for its recovery key. The VM stays encrypted.

![Encrypt a powered-off VM](../images/workloads/04-encrypt.png)

Key providers are set up in [Key providers and encryption](../admin/08-key-providers-and-encryption.md).

### Fault Tolerance

The card shows the state (*Off*, *Protected*, *Needs a secondary VM*…). **Turn on** creates a secondary VM on
another host that runs in lockstep and takes over if the host fails. The cluster needs vSphere HA and an FT
logging network on each host; the VM can have at most 8 vCPUs and no snapshots. **Turn off** deletes the
secondary VM.

### Serial ports

**Add serial port** (VM powered off) and choose what it is **Connected to**: network (VM listens, e.g.
`telnet://:2001`, or connects out, with an optional virtual serial port concentrator), a **File** on a
datastore, a named pipe or a host serial device. Set **Connect at power on** and **Yield CPU on poll**.
**⋮ → Edit** and **Remove** need the VM powered off; **Connect** / **Disconnect** work while it runs.

![Add a serial port](../images/workloads/04-add-serial-port.png)

### USB controllers and vGPUs

- **Add USB 3 controller** — USB devices are then connected from the remote console.
- **Add vGPU** (VM powered off) — pick a **Profile** of the GPUs on the VM's host. All of the VM's memory is
  reserved, and the guest needs the NVIDIA driver.
- **⋮ → Remove** a controller or vGPU (vGPUs only while powered off).

### PCI passthrough and SR-IOV

- **PCI passthrough (DirectPath I/O)** → **Add PCI device** (VM powered off): a **DirectPath** device of the
  VM's host, or **Dynamic DirectPath** (any free device of that model on the host the VM starts on).
- **SR-IOV network adapters** → **Add SR-IOV adapter** (VM powered off): pick the **Physical function** and the
  **Network** (standard or distributed port groups, NSX segments on a distributed switch), and optionally **Let
  the guest change the MTU**. The virtual function is assigned at power-on.

With either, the VM's memory becomes fully reserved and the VM can't be suspended or moved with vMotion. If the
host offers nothing, turn passthrough or SR-IOV on for the device on the host first and reboot it
([ESXi hosts](../admin/04-esxi-hosts.md)). Removing the device keeps the memory reservation; change it under
resource allocation.

![vGPU, Dynamic DirectPath device and SR-IOV adapter of a GPU VM](../images/workloads/04-passthrough.png)
