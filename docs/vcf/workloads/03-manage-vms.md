# Manage virtual machines

## Use case

Your virtual machines run in vCenter and you operate them day to day: start and stop them, look at their
screen, take a snapshot before a patch, copy or move them, change their size, keep VMware Tools and the
virtual hardware current, and see what happened to them. These pages are the same for **vCenter** and **VCF**
clouds; on VCF they cover every workload domain at once.

## The list

**Compute → Virtual machines** lists the VMs with their **Power** state, **vCPUs**, **Memory** and **ID**. On a
VCF cloud a **Workload domain** column shows which domain's vCenter each one belongs to. The list refreshes
every 20 seconds.

- Filter by power state (**All states**, **Powered on**, **Powered off**, **Suspended**) and, on VCF, by
  workload domain.
- Type in the filter box, sort by a column, choose columns and export to CSV, as in every list.
- The **⋮** menu at the end of a row holds every action below; click a name to open the VM's page.

![Virtual machines of every workload domain](../images/workloads/03-vm-list.png)

## The VM page

The header shows power state, guest OS, vCPUs, memory and (on VCF) the workload domain, with a
**Console** button and an **Actions** menu. Up to six tabs are shown (fewer in a narrow window);
**Others ▾** at the end of the row lists the rest (it reads *Others: Events* while one of them is open):

| Tab | What you see |
|-----|--------------|
| **Overview** | details (ID, guest OS, firmware, hardware version, instance UUID, vCenter Server), guest host name, IP and OS, guest networking and storage, hardware, VMware Tools, storage policy, resource allocation, boot options, tags, notes, custom attributes |
| **Performance** | real-time charts: CPU usage, memory usage, network and disk |
| **Disks**, **Network adapters**, **CD/DVD drives** | the VM's devices; see [VM hardware and settings](04-vm-hardware-and-settings.md) |
| **Snapshots** | the snapshot tree |
| **Others → Security and devices** | encryption, vTPM, Fault Tolerance, serial ports, USB, vGPU, PCI and SR-IOV devices |
| **Others → Scheduled tasks** | vCenter scheduled tasks of this VM ([Snapshots and scheduled tasks](10-snapshots-and-scheduled-tasks.md)) |
| **Others → Events** | the newest 200 vCenter events of the VM: time, event type, message, user; errors in red |
| **Others → Permissions** | who has which vCenter role on the VM, set on it or inherited from its folders, cluster and datacenter ([Roles and permissions](../admin/07-roles-and-permissions.md)) |

![The Others menu of the VM page](../images/workloads/03-vm-others-menu.png)

![The Overview tab of a VM](../images/workloads/03-vm-overview.png)

![The Actions menu of a running VM](../images/workloads/03-vm-actions-menu.png)

## Power

| Action | What it does |
|--------|--------------|
| **Power on** | starts the VM |
| **Shut down guest OS** | asks the guest to shut down cleanly through VMware Tools |
| **Restart guest OS** | asks the guest to restart through VMware Tools |
| **Suspend** | saves the memory to the datastore and stops the VM |
| **Power off** / **Reset** | like pulling the power cord / pressing reset: unsaved data is lost |

Each asks for confirmation. Prefer the guest actions; they need VMware Tools running. Power actions are allowed
to the **operator** role.

## Answer a VM question

When a VM is blocked waiting for an answer (for example *was it moved or copied?*), its page shows **The virtual
machine waits for an answer:** with the question. Click **Answer**, pick a choice (the default one is marked)
and confirm. Operators can answer.

## Console and screenshot

- **Console** (the button, the tab, or **Open web console** in the row menu) shows the VM's screen in the page,
  with nothing to install. Click inside the screen to type. The bar above it has **Send Ctrl+Alt+Del**,
  **Reconnect** and **Full screen**. The VM must be powered on, and your account needs the
  *Virtual machine → Interaction → Console interaction* privilege. The console closes when you sign out.
- **Actions → Open in VMware Remote Console** opens the VM in **VMware Remote Console** (VMRC), which must be
  installed on your computer (needed for example to connect USB devices). If nothing on the computer opens
  `vmrc://` links, a message offers the web console and the VMRC download page.
- **Actions → Console screenshot** shows the current screen in the page, without VMRC. Click **Take again**
  to refresh it or **Download PNG** to save it. The VM must be powered on.

![Web console](../images/workloads/03-web-console.png)

**For administrators.** Rassvet's server connects to the ESXi host the VM runs on, so it must resolve the hosts'
names as vCenter shows them and reach them on **TCP 443**. The browser only talks to Rassvet. A host's certificate
is accepted when it is the one vCenter reports, or when `ca_file` (or a public CA) signed it. A reverse proxy in
front of Rassvet must pass WebSockets on; for nginx:

```nginx
location / {
    proxy_pass http://127.0.0.1:8080;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection $connection_upgrade;  # map $http_upgrade $connection_upgrade { default upgrade; "" close; }
}
```

![Console screenshot](../images/workloads/03-console-screenshot.png)

## Snapshots

The **Snapshots** tab is a table of the snapshot tree: each snapshot sits under the one it was taken after
(hover a name for its full path), with its **State** (*With memory*, *Suspended* or *Powered off*, and
*quiesced*), **Created** time and **Description**.

1. Click **Take snapshot**, enter a **Name** and **Description**. For a running VM, choose **Include the
   memory** (reverting then resumes it running) or **Quiesce the guest file systems** (needs VMware Tools).
2. **⋮ → Revert to this snapshot** goes back to it; changes since then are lost. *You are here* marks the
   current one.
3. **⋮ → Delete snapshot** merges it into the next one; **Delete all** removes every snapshot and keeps the VM
   as it is now.

![Snapshot tree](../images/workloads/03-snapshots.png)

Snapshots are short-term restore points, not backups: delete them when done. If snapshot files were left behind,
the page shows a notice with **Consolidate disks**. Operators can take, revert and delete snapshots. See also
the **Snapshot report** in [Snapshots and scheduled tasks](10-snapshots-and-scheduled-tasks.md).

![Take a snapshot](../images/workloads/03-take-snapshot.png)

## Clone, migrate and templates

- **Clone** — a full copy: enter its **Name**, **Cluster**, **Folder** and optionally a **Datastore**, and turn
  on **Power on the clone** if needed.
- **Migrate** — move to another **Cluster** or **Host** (compute), **Datastore** (storage), **Folder**, or
  several at once. Leave a field on **Keep the current one**; with a cluster and no host, DRS picks the host. A
  running VM moves with vMotion.
- **Save as template** — a copy as a VM template in a local **Content library**, with a **Template name** and
  **Description**. The VM stays as it is.
- **Convert to template** — turns the powered-off VM itself into a vSphere template.
- **Actions → Export as OVF to a library** — an OVF package in a local content library (power the VM off for a
  consistent copy).
- **Customize guest OS** — applies a customization spec to a powered-off VM
  ([Customization specs](06-customization-specs.md)).

![Clone a VM](../images/workloads/03-clone.png)

![Migrate a VM to another host](../images/workloads/03-migrate.png)

Templates and libraries are described in [Templates and content libraries](05-templates-and-content-libraries.md).

## Rename, move, permissions

- **Actions → Rename** changes the name in vCenter only (not the guest host name or the datastore folder).
- **Actions → Move to folder** moves it to another VM folder; the VM keeps running where it is
  ([Folders, tags and attributes](07-folders-tags-attributes.md)).
- **Actions → Permissions** opens the **Permissions** tab (in **Others**): vCenter permissions on the VM
  ([Roles and permissions](../admin/07-roles-and-permissions.md)).

## Change CPU and memory

1. **⋮ → Change CPU and memory**.
2. Set **vCPUs** and **Memory (GiB)**; each shows the current value.
3. Click **Apply**.

While the VM runs, only increases allowed by CPU or memory hot add work. Cores per socket and the hot add
switches are in the same dialog; see [VM hardware and settings](04-vm-hardware-and-settings.md#cpu-and-memory).

## VMware Tools and compatibility

- The **VMware Tools** card shows the version and status (*Current*, *Upgrade available*, *Too old
  (unsupported)*, *Not installed*…), whether Tools run and how they are installed. When an upgrade is possible
  on a running VM, click **Upgrade**; some guests restart to finish.
- **Hardware version** under Details shows the compatibility and an **Upgrade** link when a newer one exists.
  Choose the **Version** and **When**: **Now** (VM powered off), **At the next guest OS shutdown** or **At the
  next power off or guest shutdown**. A scheduled upgrade shows a badge; **Change** lets you pick **Cancel the
  scheduled upgrade**. **Actions → Upgrade compatibility** upgrades a powered-off VM to the newest version.
- An upgrade can't be undone and older hosts can no longer run the VM. Upgrade VMware Tools first and take a
  snapshot.

## Remove from inventory and register

- **Remove from inventory** (powered-off VM) — vCenter forgets the VM but its files stay on the datastore. Its
  snapshots stay; its tags, permissions and scheduled tasks are lost.
- To bring it back, open **Storage → Datastores**, **⋮ → Browse files**, find the `.vmx` file and choose
  **⋮ → Register virtual machine**. Enter a **Name** (empty keeps the name in the `.vmx`), a **Folder** and where it
  **Runs in** (a cluster or resource pool), then **Register**. See
  [Datastores and storage policies](08-datastores-and-storage-policies.md).

## Delete

**⋮ → Delete virtual machine**, type the VM's name and confirm. A running VM is powered off first; its disks
are deleted with it.

![Delete a VM](../images/workloads/03-delete.png)

## Bulk actions

Tick several VMs (shift-click selects a range) and use the bar that appears: **Power on**, **Shut down**,
**Power off**, **Delete**, and under **More**: **Restart guest OS**, **Suspend**, **Reset**, **Take snapshot**
(one name for all, optionally with memory) and **Schedule compatibility upgrade** (at each VM's next guest OS
shutdown). Rows the action doesn't apply to are skipped with the reason, and each row reports its result. A
bulk delete asks you to type `delete`.

![Bulk actions on three selected VMs](../images/workloads/03-bulk-actions.png)

## Performance and guest details

- **Performance** shows real-time statistics: the last hour, one sample every 20 seconds, with average and peak.
  **Show as table** lists the values. A powered-off VM has none.
- **Guest networking and storage** (Overview, VM running) has two tables, as VMware Tools report them:
  **Network adapters** (adapter, MAC address, IP addresses) and **File systems** (mount point, type, usage).

![Performance tab](../images/workloads/03-performance.png)

**Others → Events** lists what happened to the VM in vCenter (power changes, snapshots, migrations by DRS,
reconfigurations), newest first, with **Time**, **Event type**, **Message** and **User**; failures are shown in
red. Long messages are cut in the row: click **▸** to read the whole message.

![Events tab](../images/workloads/03-events.png)
