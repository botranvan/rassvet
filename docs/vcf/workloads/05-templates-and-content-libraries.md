# Templates and content libraries

## Use case

You want new virtual machines to start from a prepared image instead of an empty disk: a golden Linux or
Windows template, a vendor appliance shipped as an `.ova`, or an `.iso` to install from. In vCenter these live
in two places — **content libraries** (VM templates, OVF templates and ISO images on a datastore) and
**vCenter VM templates** (virtual machines marked as templates in the inventory). Both are on
**Compute → Templates**, for `vcenter` and `vcf` clouds alike; in a VCF cloud the page covers the vCenter
Server of every workload domain.

Creating, changing and deleting libraries and templates needs the Rassvet **admin** role on the cloud;
**operator** and **viewer** can only browse (see [Configuration and access](../admin/01-configuration-and-access.md)).

The page has three tabs:

| Tab | What you see |
|-----|--------------|
| **Library items** | every item of every library: **Name**, **Type** (*VM template*, *OVF template* or *ISO image*), **Content library** (click it to open the library), **Workload domain** (with several vCenters), **Size**, **Description**, **Updated**. **Upload file** and **Import from URL** sit above the table. |
| **Content libraries** | every library: **Name**, **Type** (**Local** or **Subscribed**), **Items**, **Workload domain**, **Last synced**, **Subscription URL**, **Description**. **Create content library** sits above the table. |
| **vCenter templates** | inventory templates: **Name**, **Guest OS**, **vCPUs / memory**, **Workload domain**, **Notes** |

![Templates page, Library items tab](../images/workloads/05-templates.png)

## Create a content library

1. On the **Content libraries** tab, click **Create content library**.
2. With several vCenter Servers, choose the **Workload domain** first.
3. Enter a **Name** (up to 80 characters), pick the **Datastore** that holds the files (the list shows free
   space and type), and optionally a **Description**.
4. Click **Create content library**. Rassvet always creates a *local* library.

![Create content library dialog](../images/workloads/05-create-library.png)

## Manage libraries

The **Content libraries** tab lists every library with its type, the number of items and, for subscribed
ones, the subscription URL and **Last synced** time.

![Content libraries tab](../images/workloads/05-libraries.png)

Click a library's name to open its page. The header shows the type and the number of items; the page has two
tabs:

- **Overview**: **Details** (name, type, description, **Storage** — click the datastore to open it — creation
  time, vCenter Server and ID) and, for a subscribed library, **Subscription** (URL, whether content is
  downloaded **Immediately** or **When needed**, **Automatic sync**, **Last synced**).
- **Items**: the library's items, with the same columns and **⋮** menu as the **Library items** tab, and the
  **Imports** card for uploads and imports into this library.

![Content library page, Items tab](../images/workloads/05-library-page.png)

Actions, from the row's **⋮** on the **Content libraries** tab or from the library page:

- Local library: **Edit** changes the name and description; **Delete library** deletes it together with all
  its items and their files on the datastore. Virtual machines already created from them are not affected. Its
  page also has **Upload file** and, under **⋮**, **Import from URL** — both preselect this library.
- Subscribed library: **Sync now** brings it up to date with the published library. An on-demand library only
  refreshes the item list; files are copied when used.

## Import an .ova or .iso from a URL

vCenter downloads the file itself, so the URL must be reachable from the vCenter Server.

1. On the **Library items** tab, click **Import from URL** (or open a local library and choose **⋮ → Import from
   URL**).
2. Choose the **vCenter Server** (with several) and the **Content library** — only local libraries are offered.
   If there is none, the dialog says *This vCenter has no local content library: create one first.*
3. Paste the **URL**: an `http(s)` link ending in `.ova` or `.iso`. No user name or password in the link — use a
   public or pre-signed URL.
4. Check the **Name** (filled in from the file name) and add a **Description** if you like.
5. Click **Start import**. An `.ova` becomes an *OVF template*, an `.iso` an *ISO image*.

![Import from URL dialog](../images/workloads/05-import-url.png)

An **Imports** card appears above the items table (on the **Library items** tab and on the library's page):
each import shows *Downloading* with a percentage, then *Imported* or *Failed* with the reason. **Cancel** stops
a running download (the empty item stays — delete it from the list); the **×** dismisses a finished row.

![Imports card with a download in progress](../images/workloads/05-imports.png)

> The Imports card is kept for the current browser tab only. Closing the tab doesn't stop vCenter; the item
> appears in the table when vCenter is done.

## Upload a file from this computer

1. On the **Library items** tab (or on a local library's page), click **Upload file**.
2. Choose the **Content library**, then the **File**: drop an `.ova` (single-file OVF template) or an `.iso` on
   the field, or click **Choose file**. At most 64 GiB.
3. Adjust **Name** and **Description** and click **Upload**.
4. Keep the dialog open: the file goes from your computer through Rassvet to vCenter, with a progress bar
   (*Uploading…*, then *Sending to vCenter…*). Closing the dialog cancels the upload.

After the upload the item appears in the **Imports** card as *Checking* until vCenter has verified it.

## Work with library items

Each item row's **⋮** menu (on the **Library items** tab and on a library's **Items** tab) has:

- **Create a virtual machine** (VM and OVF templates) — opens the create wizard; pick the template on its
  **Source** step (see [Create a virtual machine](02-create-vm.md)).
- **Edit name and description**.
- **Delete** — deletes the item and its files from the library. VMs already created from it are not affected.

To put an existing VM into a library, open it and use **Save as template** (a VM template in a local library) or
**Export as OVF to a library** (an OVF package; power the VM off first for a consistent copy). See
[Manage virtual machines](03-manage-vms.md).

## vCenter VM templates

![vCenter templates tab](../images/workloads/05-vcenter-templates.png)

On the **vCenter templates** tab, each row's **⋮** menu has:

| Action | What it does |
|--------|--------------|
| **Deploy a virtual machine** | Full copy of the template's disks. Enter a **Name**, choose the **Folder**, **Runs in** (cluster or resource pool) and optionally a **Datastore** (empty: the template's), turn on **Power on when ready** if wanted, click **Deploy**. |
| **Convert to virtual machine** | The template becomes a powered-off VM again in its folder; choose where it **Runs in** and click **Convert**. |
| **Delete template** | Deletes the template and its disks from the datastore. |

Large templates take a few minutes to deploy; if Rassvet stops waiting, the dialog says *Still running in
vCenter* and the task carries on (follow it in [vCenter tasks](11-alarms-and-tasks.md)).

![Deploy a virtual machine from a vCenter template](../images/workloads/05-deploy-template.png)

To make a new vCenter template, power a VM off and choose **Convert to template** in its menu. A deployed VM
gets no guest customization at deploy time: apply a spec from its menu before the first power-on (see
[Customization specs](06-customization-specs.md)).
