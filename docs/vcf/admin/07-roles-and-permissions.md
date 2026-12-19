# vCenter roles and permissions

## Use case

A team should manage its own virtual machines in one folder, an operations group should power VMs on and
off but not change hardware, and auditors should only look. In vCenter this is done with **roles** (sets of
privileges) given to SSO users and groups on inventory objects as **permissions**. Rassvet lets you create
custom roles and set permissions without opening the vSphere Client.

## The roles list

Open **Management → vCenter roles**. The list
shows every role of every vCenter:

| Column | Meaning |
|--------|---------|
| **Role** | name and summary, with a *Built in* or *Custom* badge |
| **Privileges** | how many privileges the role holds |
| **Workload domain** | which vCenter the role belongs to (only when there are several) |
| **ID** | vCenter's role ID |

![vCenter roles](../images/admin/07-vcenter-roles.png)

Click a role's name to open its page. **Details** shows the name, description, *Built in* or *Custom*, how
many privileges it holds, the vCenter and the ID. **Privileges** shows the privilege groups with the
role's privileges ticked: **Only this role's privileges** (on at first) hides the others, and
**Search privileges** finds one by name or ID. The buttons at the top (**Edit**, **Clone**, **Delete role**)
do the same as the row's **⋮** menu.

![A role's page](../images/admin/07-role-page.png)

Built-in roles (Administrator, Read-only, …) can't be changed: their page and menu offer only **Clone**,
which starts a custom role from them.

## Create a custom role

1. Click **Create role** (or **⋮ → Clone** on an existing role).
2. With several workload domains, choose the **Workload domain**: a role exists in one vCenter only. Repeat
   for each vCenter that needs it.
3. Enter the **Name** (up to 80 characters).
4. Under **Privileges**, tick the privileges. They are grouped (e.g. *Virtual machine*, *Datastore*);
   the group checkbox selects the whole group and the counter shows how many are chosen. Use
   **Search privileges** to find one by name or ID, e.g. `VirtualMachine.Interact.PowerOn`.
5. Click **Create role**.

> *System.Anonymous*, *System.Read* and *System.View* are always included: vCenter adds them to every role.

## Edit or delete a custom role

- **⋮ → Edit** (or **Edit** on the role's page) renames the role or changes its privileges. Changes apply at
  once to everyone with this role, on every object it is given on.
- **⋮ → Delete role** (or **Delete role** on its page) removes it. vCenter refuses while a permission still
  uses the role: remove those permissions first.

![Edit role dialog with the privileges of one group](../images/admin/07-edit-role.png)

## Permissions on inventory objects

A permission gives one user or group one role on one object, optionally for everything inside it. Each
object's page has a **Permissions** tab (on the host and VM pages it is in the **Others ▾** menu of the tab
row); the lists open it straight from a row's **⋮** menu:

| Object | Where |
|--------|-------|
| VM folder | **Compute → VM folders** → folder name, **Permissions** tab (or row **⋮ → Permissions**) |
| Cluster | **vCenter → Clusters** (vCenter cloud: **Inventory → Clusters**) → cluster name, **Permissions** tab (or row **⋮ → Permissions**) |
| ESXi host | **vCenter → Hosts** (vCenter cloud: **Inventory → ESXi hosts**) → host name, **Others → Permissions** |
| Datastore | **Storage → Datastores** → datastore name, **Permissions** tab (or row **⋮ → Permissions**) |
| Virtual machine | VM page, **Others → Permissions** (or **Actions → Permissions**) |

The tab lists each permission that applies to the object:

| Column | What it shows |
|--------|---------------|
| **User or group** | the name, with its domain and *User* or *Group* underneath |
| **Role** | the vCenter role, with *This object and its children* or *This object only* underneath |
| **Defined in** | the object the permission is set on, with *Set on this object* or *Inherited from the* folder, cluster or datacenter |

Long names (such as `VSPHERE.LOCAL\certificateauthority-…`) are shortened; point at one to see it whole. The picker next to the filter shows **All permissions**, only those **Set on this
object**, or only the **Inherited** ones. Inherited permissions are changed on the object they are set on, so
their rows have no menu.

![Permissions tab of a cluster](../images/admin/07-permissions.png)

### Add a permission

1. Open the object's **Permissions** tab and click **Add permission**.
2. Enter the **User or group** as vCenter knows it, e.g. `VSPHERE.LOCAL\vm-operators` or
   `ops@rainpole.io`. Turn on **This is a group** for a group.
3. Choose the **Role** (Read-only is preselected).
4. Keep **Propagate to children** on to apply it to everything inside the object (folders, clusters and their
   VMs), or turn it off for this object only.
5. Click **Add**. A permission the principal already has on this object is replaced.

![Add permission dialog](../images/admin/07-add-permission.png)

> Choosing *Administrator* gives every privilege on the object; the dialog warns you.

### Change a role

Click the name of a user or group whose permission is set on this object (or use **⋮ → Change role**), choose
the **Role**, keep or change **Propagate to children**, and click **Save**. vCenter replaces the permission.
Taking *Administrator* away warns you, as removing it does.

![Change role dialog](../images/admin/07-change-role.png)

### Remove a permission

**⋮ → Remove** on a permission set on this object, then **Remove**. Permissions inherited from parents still
apply. When you remove an *Administrator* permission, make sure someone keeps administrator access, or you may
lock yourself out of the object.

Rassvet changes and removes permissions of users and groups whose names have letters, digits, spaces and
`. _ - @ \` only; for any other name, **Change role** and **Remove** are greyed out: use the vSphere Client.

## vCenter permissions and the Rassvet screens

Rassvet signs in with the user's own account, so vCenter (and SDDC Manager / NSX) roles and permissions apply
as in the vSphere Client: what vCenter refuses, Rassvet can't do.

The same permissions also decide which screens the user gets. An account with **Permissions → Modify
permission** (`Authorization.ModifyPermissions`) on the vCenter root — the *Administrator* role given at the
root, directly or through a group — is an admin: it gets the **User / Admin** switch and the admin pages,
this one included. On a VCF cloud the SDDC Manager roles ADMIN and OPERATOR also make an admin. Everyone
else gets the user screens. The role is read at sign-in, so a user sees a change of permissions after
signing in again. See [Configuration and access](01-configuration-and-access.md#7-user-and-admin-screens-roles-from-the-platform).

SDDC Manager users and their roles are a separate list: see
[SDDC Manager administration](12-sddc-manager-administration.md).
