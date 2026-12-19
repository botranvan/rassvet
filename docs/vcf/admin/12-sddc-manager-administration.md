# SDDC Manager administration

## Use case

SDDC Manager needs some housekeeping besides domains and upgrades: license keys for the domains and
clusters it builds, the people and service accounts allowed to use it, the DNS and NTP servers of the whole
platform, the depot account it downloads bundles with, and regular health checks. Its long operations run as
tasks that sometimes fail and must be retried. These pages are **Management → License keys**,
**Management → SDDC Manager users**, **Management → Settings**, **SDDC Manager → Health checks** and
**SDDC Manager → Tasks**.

## License keys

**Management → License keys** lists the keys SDDC Manager assigns to vCenter Server, ESXi, vSAN and NSX when
it builds domains and clusters: **License key**, **Product**, **Description**, **Usage** (used / total, or
*Unlimited*), **Expires** (*Never* for perpetual keys) and **Status** (e.g. *Active*, *Never expires*,
*Expired*).

![License keys page](../images/admin/12-license-keys.png)

To add a key:

1. Click **Add license key**.
2. Enter the **License key**: five groups of five letters or digits, e.g. `AAAAA-BBBBB-CCCCC-DDDDD-EEEEE`
   (lower case is converted).
3. Pick the **Product** (vCenter Server, ESXi, vSAN, NSX, vSphere with Tanzu or HCX) and, optionally, a
   **Description** of up to 256 characters.
4. Click **Add**.

![Add license key dialog](../images/admin/12-add-license-key.png)

**⋮ → Remove** deletes a key from SDDC Manager. Only unused keys can be removed; products already licensed
with it keep their license.

## SDDC Manager users

**Management → SDDC Manager users** lists the vCenter Single Sign-On users and groups, and the service
accounts, that can use SDDC Manager, with their **Domain**, **Type**, **Role** (*Admin*, *Operator* or
*Viewer*) and the date they were **Added**. Service accounts show *Service* as their type and have no domain.

![SDDC Manager users page](../images/admin/12-users.png)

1. Click **Add user or group**.
2. Pick the **Type**: *User*, *Group* or *Service account* (for automation with an API key).
3. Enter the **User name** or **Group name** (letters, digits, `.`, `_`, `@`, `-`).
4. For users and groups, pick the **SSO domain** (e.g. `vsphere.local`). Service accounts have none.
5. Pick the **Role** (*Viewer* is preselected) and click **Add**.

![Add user or group dialog](../images/admin/12-add-user.png)

For a service account SDDC Manager creates an API key. Rassvet never shows API keys: copy it from SDDC
Manager (**Administration → Users**).

**⋮ → Remove** takes away the user's access to SDDC Manager. Their vCenter Single Sign-On account stays.

> SDDC Manager roles decide what a user may do in SDDC Manager itself. ADMIN and OPERATOR also give the
> account the Admin screens in Rassvet; VIEWER gets the user screens: see
> [Roles and permissions](07-roles-and-permissions.md).

## Settings: DNS, NTP and the depot

**Management → Settings** has three cards.

![Settings page with the DNS servers, NTP servers and Depot cards](../images/admin/12-settings.png)

### DNS and NTP servers

These are the servers SDDC Manager configures on itself and on every vCenter Server, NSX Manager and ESXi
host. Wrong servers break name resolution or time sync of the whole platform.

1. On the **DNS servers** card (**Primary**, **Secondary**) or the **NTP servers** card click **Edit**.
2. Enter the servers, one per line or separated by commas:
   - DNS: up to 3 IP addresses, primary first;
   - NTP: up to 5 IP addresses or host names.
3. Click **Validate and apply**. SDDC Manager checks the servers first (*Validating…*); only if the
   validation passes are they applied (*Applying…*). A failed validation lists the checks that failed and
   changes nothing.

   ![DNS servers dialog](../images/admin/12-dns-servers.png)

4. Follow the change in **SDDC Manager → Tasks**.

> From SDDC Manager 9.1 the page warns that these settings are deprecated: they still work, but may be removed
> in a later release. Each vCenter's own DNS and NTP settings are on **Management → vCenter appliance**, see
> [vCenter Servers and NSX Managers](10-vcenter-and-nsx-management.md).

### Depot

The **Depot** card shows the **Online depot account**, the **Offline depot** (host and port) when one is
configured, and the **Connection** status of that account as the SDDC Manager last checked it (*Connected* or
*Connection failed*, with SDDC Manager's message).

1. Click **Set account** (or **Change account**).
2. Enter the Broadcom support **User** and **Password** and click **Save**. The password is sent once to SDDC
   Manager, which keeps it.

   ![Online depot account dialog](../images/admin/12-depot-account.png)

**Remove** deletes the account: SDDC Manager stops downloading bundles until an account is set again. See
[Lifecycle](11-lifecycle-upgrades.md) for bundles.

## Health checks

**SDDC Manager → Health checks** runs SDDC Manager's health summary across the domains and keeps its reports.
The list shows **Started**, **Description**, **Status**, **Finished** and a **Report** link and refreshes every
10 seconds.

![Health checks page](../images/admin/12-health-checks.png)

1. Click **Run health check**.
2. Under **Checks**, keep or untick: Services, General, Certificates, Passwords, Connectivity, Compute,
   Storage, DNS, NTP, Hardware compatibility, Versions.
3. Keep **All workload domains** on, or switch it off and tick the domains to check.
4. Switch on **Include free hosts** to check commissioned hosts that are in no domain yet.
5. Click **Run**.

   ![Run a health check dialog](../images/admin/12-run-health-check.png)

6. When the check is done, download the report with the **tar.gz** link in the **Report** column.

A health check only reads; SDDC Manager decides who may start one.

## SDDC Manager tasks

**SDDC Manager → Tasks** lists SDDC Manager's long operations — commissioning, domain and cluster
changes, upgrades — newest first: **Task**, **Status**, **Type**, **Started** and **Finished**. It refreshes
every 15 seconds; the list at the top filters *All tasks*, *In progress*, *Failed* or *Successful*.

![SDDC Manager tasks page](../images/admin/12-sddc-tasks.png)

- Click a task's name to open its page: **Details** (status, type, started, finished, the resources it works
  on, ID), its **Errors** (message and error code), and its **Subtasks** with **#**, **Name**,
  **Description** and **Status**. While the task runs, the page refreshes every 5 seconds.

  ![A failed task's page](../images/admin/12-task-details.png)

- **⋮ → Retry task** (or **Retry task** on its page; failed or retryable tasks) starts the task again from the
  step that failed. Fix the cause first — the task's errors usually name it.

  ![Retry task confirmation](../images/admin/12-retry-task.png)

- **⋮ → Cancel task** (or **Cancel task** on its page) is offered only when SDDC Manager says the task can be
  cancelled.

vCenter's own tasks are on **Monitoring → vCenter tasks** (User screens), see
[Alarms and tasks](../workloads/11-alarms-and-tasks.md).

## Who can do what

Every role can read these pages and run health checks. Adding or removing
license keys and users, applying DNS or NTP servers, changing the depot account and retrying or cancelling
tasks need the `admin` role inside Rassvet, on top of SDDC Manager's own permissions. Every change is written
to Rassvet's audit log.
