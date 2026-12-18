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

Built-in roles (Administrator, Read-only, …) can't be changed: **⋮ → View privileges** shows them, and
**⋮ → Clone** starts a custom role from them.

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

- **⋮ → Edit** renames the role or changes its privileges. Changes apply at once to everyone with this role,
  on every object it is given on.
- **⋮ → Delete role** removes it. vCenter refuses while a permission still uses the role: remove those
  permissions first.

![Edit role dialog with the privileges of one group](../images/admin/07-edit-role.png)

## Permissions on inventory objects

A permission gives one user or group one role on one object, optionally for everything inside it. The
**Permissions** action is on:

| Object | Where |
|--------|-------|
| VM folder | **Compute → VM folders**, row **⋮ → Permissions** |
| Cluster | **vCenter → Clusters** (vCenter cloud: **Inventory → Clusters**), row **⋮ → Permissions** |
| ESXi host | host page (**vCenter → Hosts** → host; vCenter cloud: **Inventory → ESXi hosts**), **Permissions** button |
| Datastore | **Storage → Datastores**, row **⋮ → Permissions** |
| Virtual machine | VM page, actions menu → **Permissions** |

The **Permissions on …** dialog lists each **User or group**, its **Role** (with *This object only* when it
doesn't propagate) and where it is **Defined in**: *This object*, or *Inherited from* a parent folder,
cluster or datacenter. Inherited permissions are changed on the parent.

![Permissions on a cluster](../images/admin/07-permissions.png)

### Add a permission

1. Open the object's **Permissions** and click **Add permission**.
2. Enter the **User or group** as vCenter knows it, e.g. `VSPHERE.LOCAL\vm-operators` or
   `ops@rainpole.io`. Turn on **This is a group** for a group.
3. Choose the **Role** (Read-only is preselected).
4. Keep **Propagate to children** on to apply it to everything inside the object (folders, clusters and their
   VMs), or turn it off for this object only.
5. Click **Add**. A permission the principal already has on this object is replaced.

![Add permission dialog](../images/admin/07-add-permission.png)

> Choosing *Administrator* gives every privilege on the object; the dialog warns you.

### Remove a permission

Click the trash icon on a row set on this object. Permissions inherited from parents still apply. When you
remove an *Administrator* permission, make sure someone keeps administrator access, or you may lock yourself
out of the object.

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
