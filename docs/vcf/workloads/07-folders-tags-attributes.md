# VM folders, tags and custom attributes

## Use case

With more than a handful of VMs you need to know what belongs to whom: which team owns a VM, which environment
it is in, whether it is backed up. vCenter offers three tools, all available in Rassvet for `vcenter` and `vcf`
clouds (in VCF, across every workload domain's vCenter Server):

| Tool | Best for | Where |
|------|----------|-------|
| **VM folders** | a tree to organize VMs, and the place to set permissions for a team | **Compute → VM folders** |
| **Tags** | labels in categories (environment, owner, backup policy) used for searches, backup and policy tools | **Compute → Tags** |
| **Custom attributes** | free-text values per VM (cost center, ticket number) | **Compute → Tags**, **Custom attributes** tab; values on the VM page |

Creating, renaming and deleting folders, tags, categories and attributes needs the Rassvet **admin** role.

## VM folders

The page shows the folder tree of each vCenter with the number of **Virtual machines** and **Subfolders** in
each. The datacenter's own VM folder is marked **Datacenter root**. Click a folder's name to open its page; the
row's **⋮** menu has the quick actions (**Create subfolder**, **Permissions**, **Rename**, **Delete folder**).

![VM folders page](../images/workloads/07-folders.png)

### The folder page

The header shows the folder's path (and, with several vCenter Servers, which one), a **Create subfolder** button
and an **Actions** menu (**Rename**, **Delete folder**; not on the datacenter root). The tabs:

| Tab | What you see |
|-----|--------------|
| **Overview** | the name, path, **Parent folder** (click it to go up), vCenter Server, contents and ID, and a **Subfolders** table with the **VMs** and **Subfolders** of each (click one to open it) |
| **Virtual machines** | the VMs directly in this folder, with power state, vCPUs and memory; click a name to open the VM, or use its **⋮** for power and the other VM actions |
| **Permissions** | who has which vCenter role on the folder: set on it, or inherited from the folders above and the datacenter ([Roles and permissions](../admin/07-roles-and-permissions.md)) |

![A folder page](../images/workloads/07-folder-page.png)

![The Permissions tab of a folder](../images/workloads/07-folder-permissions.png)

### Create a folder

1. Click **Create folder** (or **⋮ → Create subfolder** on the parent's row).
2. With several vCenter Servers, choose the **vCenter Server**.
3. Pick the **Parent folder** and enter a **Name** (up to 80 characters, without `/ \ %`).
4. Click **Create folder**.

![Create folder dialog](../images/workloads/07-create-folder.png)

### Rename, delete, set permissions

- **⋮ → Rename** (or **Actions → Rename** on the folder page) changes the name.
- **⋮ → Delete folder** works only on empty folders (no VMs, subfolders or other objects); otherwise it is greyed
  out with *Only empty folders can be deleted*. Permissions set on the folder go with it. Deleted from its
  page, you go back to the folder list.
- **⋮ → Permissions** opens the folder page on its **Permissions** tab, where you grant vCenter roles on the
  folder to users or groups; see [Roles and permissions](../admin/07-roles-and-permissions.md).

The datacenter root can't be renamed or deleted.

### Move a VM into a folder

Open the VM and choose **Move to folder** in its menu, pick the **Folder** and click **Move**. Folders only
organize the inventory (and carry permissions): the VM keeps running where it is.

## Tags and categories

Every tag belongs to a **category**. The page has three tabs: **Tags**, **Categories** and **Custom attributes**
(see [below](#custom-attributes)).

![Tags page, Tags tab](../images/workloads/07-tags.png)

### Create a category

1. On the **Categories** tab, click **Create category**.
2. Choose the **Workload domain** (with several vCenters) and enter a **Name**.
3. **Tags per object**: **Many** (an object can carry several tags of this category) or **One** (at most one —
   good for "Environment").
4. **Applies to**: **All objects** or **Virtual machines**.
5. Add a **Description** and click **Create category**.

![Create category dialog](../images/workloads/07-create-category.png)

### Create a tag

1. On the **Tags** tab, click **Create tag** (available once a category exists).
2. Choose the **Category**, enter a **Name** and optionally a **Description**.
3. Click **Create tag**.

Rows on both tabs have **⋮ → Edit name and description** and a delete action:

- **Delete tag** removes the tag from every object it is attached to.
- **Delete category** deletes its tags too and removes them from every object.

![Tags page, Categories tab](../images/workloads/07-categories.png)

### Tag a VM

1. Open the VM. On the **Overview** tab find the **Tags** card.
2. Click **Assign tag**, pick the **Tag** (grouped by category) and click **Assign tag**. In a category that
   allows one tag per object, the new tag replaces the old one.
3. To remove a tag, click the **×** next to it and confirm **Remove tag**.

![Tags card of a VM](../images/workloads/07-vm-tags.png)

## Custom attributes

Custom attributes are vCenter-wide fields that every VM (or host) can carry a value for.

### Define attributes

1. Open **Compute → Tags** and the **Custom attributes** tab (from a VM, the **Manage** button on its **Custom
   attributes** card goes there too). The table lists each attribute's **Name**, **For** and, with several
   vCenters, **Workload domain**.
2. Click **Add attribute**, choose the **Workload domain** (with several vCenters), enter a **Name** (e.g. *Owner*),
   choose **For** — **All objects**, **Virtual machines** or **Hosts** — and click **Add attribute**.
3. Use **⋮ → Rename** or **⋮ → Remove attribute** on existing ones. Removing an attribute deletes its value from
   every object in that vCenter.

![Tags page, Custom attributes tab](../images/workloads/07-custom-attributes.png)

### Set a VM's value

1. On the VM's **Custom attributes** card click the pencil next to the attribute.
2. Enter the **Value** (up to 1024 characters; empty clears it) and click **Save**.

![Custom attributes card of a VM](../images/workloads/07-vm-attributes.png)

> Tip: use tags for anything you want to group or automate on (many backup tools select VMs by tag);
> use custom attributes for free text that differs on every VM.
