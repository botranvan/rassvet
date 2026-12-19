# Datastores and storage policies

## Use case

You need to see where VM disks live and how full each datastore is, put an ISO image on a datastore to install
from, clean up leftover files, or define how resilient VM data on vSAN must be. Datastores are on
**Storage → Datastores** and policies on **Storage → Storage policies**, for `vcenter` and `vcf` clouds (in VCF,
across every workload domain's vCenter Server).

Uploading, deleting, renaming and policy changes need the Rassvet **admin** role; **operator** and **viewer**
can browse and download.

## Datastores

| Column | Meaning |
|--------|---------|
| **Name** | datastore name |
| **Type** | *VSAN*, *VMFS*, *NFS*, *VVOL*… as vCenter reports it |
| **Workload domain** | the vCenter Server (shown with several) |
| **Used** | a usage bar with "*free* free of *total*" |
| **Capacity** | total size |

Use the type picker in the table toolbar (**All types**, or one type) to filter the list.

![Datastores page](../images/workloads/08-datastores.png)

Click a datastore's name to open its page. Each row's **⋮** menu has **Browse files** and **Permissions**
(they open the page on its **Files** or **Permissions** tab, see
[Roles and permissions](../admin/07-roles-and-permissions.md)) and **Rename**.

### The datastore page

The header shows whether the datastore is accessible, its type and free space, with a **Rename** button. The
tabs:

| Tab | What you see |
|-----|--------------|
| **Overview** | **Details** (type, state, *Shared by hosts*, thin provisioning support, vCenter Server, ID) and **Capacity** (a usage bar, capacity, used and free) |
| **Files** | the datastore's folders and files (see [Browse a datastore](#browse-a-datastore)) |
| **Permissions** | who has which vCenter role on the datastore |

![A datastore page](../images/workloads/08-datastore-page.png)

### Rename a datastore

**⋮ → Rename** (or **Rename** on its page), enter the **New name** (1 to 42 characters, without `/ \ %`) and click **Rename**. VMs keep
working: vCenter updates their paths to the new name.

## Browse a datastore

The **Files** tab of the datastore page (**⋮ → Browse files** in the list) shows one folder at a time. The
path above the table (`[datastore] / folder / …`) is clickable to go back up, and so is **Up one level**; click a
folder name (or **⋮ → Open**) to open it. Files are listed with **Type** (*Virtual disk*, *ISO image*, *VM
configuration*, *Log*, *Snapshot*…), **Size** and **Modified**; the filter finds a name in the folder.

![The Files tab of a datastore in the iso folder](../images/workloads/08-browse.png)

### Upload a file (for example an ISO)

1. Open the folder you want (e.g. create an `iso` folder first with **New folder** → **Name** → **Create**).
2. Click **Upload file** and choose the **File** (any file up to 64 GiB).
3. If a file with that name exists, turn on **Replace the existing …** to overwrite it; the button becomes
   **Replace**.
4. Click **Upload** and keep the dialog open until the progress bar finishes — the file goes from your
   computer through Rassvet to vCenter. Closing the dialog cancels the upload.

An ISO uploaded this way can be mounted on a VM from its **CD/DVD drives** tab with **Insert ISO from
datastore** (see [VM hardware and settings](04-vm-hardware-and-settings.md)). To keep ISOs in a content library
instead, see [Templates and content libraries](05-templates-and-content-libraries.md).

### Download, delete, register

- **⋮ → Download** on a file downloads it to your computer.
- **⋮ → Delete** deletes a file, or a folder with everything in it (type the folder name to confirm). This
  can't be undone. vCenter refuses files a running VM holds open, but a disk of a powered-off or unregistered
  VM **is** deleted — check twice.
- On a `.vmx` file, **⋮ → Register virtual machine** adds that VM back to the inventory, powered
  off; its disks stay where they are. Leave **Name** empty to use the name in the `.vmx` file.

## Storage policies

A storage policy (SPBM) states what a VM's disks need from storage; on vSAN it sets how many failures the data
survives. The page lists each policy with **Name**, **Workload domain**, **Description** and **ID**.

![Storage policies page](../images/workloads/08-storage-policies.png)

- Click a policy's name to open its page: **Details** (name, description, vCenter, ID) and its **Rules**, one
  card per rule set. Built-in policies carry a *Built in* badge, are marked *Created by vCenter Server* and
  can't be changed here; custom ones have **Edit** and **Delete** at the top. A policy with no rules lets VMs
  go on any datastore; with several rule sets, a datastore is compatible when it meets any one of them.
- **⋮ → Delete** (or **Delete** on the policy's page) deletes a policy. vCenter refuses while a VM or disk
  uses it.

![Rules of a vSAN storage policy](../images/workloads/08-policy-rules.png)

### Create a vSAN policy

1. Click **New vSAN policy**.
2. Choose the **vCenter Server** (with several), enter a **Name** and **Description**.
3. Set the rules:
   - **Failures to tolerate** — **None (no data redundancy)**, 1, 2 or 3 failures.
   - **Method** — **RAID-1 (mirroring)** or **RAID-5/6 (erasure coding)**. Erasure coding tolerates 1 failure
     (RAID-5, 4+ hosts) or 2 (RAID-6, 6+ hosts).
   - **Disk stripes per object** — 1 to 12.
   - **Object space reservation (%)** — 0 means thin.
   - **Force provisioning** — create VMs even when the policy can't be met.
4. Check the summary line (e.g. *1 failure · RAID-1*) and click **Create**.

![New vSAN storage policy dialog](../images/workloads/08-new-policy.png)

### Edit a policy

**⋮ → Edit** changes the name, description and vSAN rules. VMs that use the policy are brought into line by
vSAN, which can move data. A policy with rules other than vSAN ones can only be renamed and described here.

### Assign a policy to a VM

Open the VM; on its **Overview** tab the **Storage policy** card shows the policy of the VM home and each disk.
Click **Change**, pick the **Storage policy**, keep **Apply to all disks too** on if wanted, and click **Apply**.

> Datastore clusters and Storage DRS are on the Admin screens, **Storage → Datastore clusters**; see
> [Resource pools and datastore clusters](../admin/05-resource-pools-and-datastore-clusters.md).
