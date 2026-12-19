# VCF Operations: alerts and resource health

## Use case

Your VCF instance runs VCF Operations (Aria Operations on VCF 5.2), which watches every vCenter, host, VM,
datastore and NSX object and raises alerts. Operators on duty want to see what needs attention and act on
alerts — take ownership, add a note, suspend or cancel — in the same dashboard they manage the platform with.
The **VCF Operations** extension adds **Operations → VCF Operations**, with an **Alerts** tab and a
**Resource health** tab.

## Configuration

The extension is built in by default (feature `ext-vcf-operations`) and is on for every VCF cloud without
any setting. When you sign in, Rassvet asks the SDDC Manager where VCF Operations is (its load balancer name,
or else its first node) and signs in to it. To change that, add a table under the cloud in `rassvet.toml`:

```toml
[[cloud]]
id = "vcf"
name = "VCF"
platform = "vcf"
url = "https://sddc-manager.example.com"

[cloud.extensions.vcf-operations]
# url = "https://ops.example.com"     # skip discovery; required on a vCenter cloud
auth = "user"                         # or "service"
# user = "svc-rassvet"                # with auth = "service"
# password_file = "/etc/rassvet/operations-password"
# auth_source = "corp-ad"             # LDAP / AD source in VCF Operations; default: local users
# enabled = false                     # hide the extension on this cloud
```

| Key | Meaning |
|-----|---------|
| `enabled` | `true` by default; `false` hides the extension on this cloud |
| `url` | VCF Operations address (`https://…`). Without it, found through the SDDC Manager. A vCenter (non-VCF) cloud gets the extension only with `url` |
| `auth` | `user` (default): each person signs in with their own account. `service`: one account for everyone |
| `user`, `password_file` | the service account; both required with `auth = "service"`. The file is read at each sign-in (trailing newline removed, at most 4 KiB) |
| `auth_source` | the name of an authentication source (LDAP / Active Directory) defined in VCF Operations. Without it, accounts are VCF Operations local users |

Rassvet refuses to start if `url` isn't an http(s) URL, or if `auth = "service"` lacks `user` or a readable
`password_file`.

> With `auth = "user"` the user's password is only sent to a VCF Operations in the cloud's
> `vcenter_domains` (see [Configuration and access](01-configuration-and-access.md)) or at an explicit `url`.
> If the discovered address is in another domain, set `url` or `vcenter_domains`.

## How sign-in works

1. When a user signs in to the VCF cloud, Rassvet finds VCF Operations and takes a Suite API token with the
   user's account (or the service account).
2. The token stays on the Rassvet server, in the user's session; the browser never sees it. It is released at
   sign-out.
3. If VCF Operations can't be reached or refuses the account, the VCF sign-in still succeeds. The page then
   shows *Not signed in to VCF Operations <fqdn>: <error>*, and the tables stay empty.
4. When the token ends (VCF Operations keeps it for six hours after the last call), a service account signs in
   again by itself. With user accounts the page says so: sign out of the cloud and in again.

If the page says *No VCF Operations found for this cloud*, the SDDC Manager lists none and no `url` is set.

## Alerts

**Operations → VCF Operations → Alerts** lists alerts with **Criticality**, **Alert**, **Resource**,
**Impact**, **Status**, **State** (*Open*, *Assigned* or *Suspended until …*), **Owner** and **Started**.

![Alerts tab of the VCF Operations page](../images/admin/14-alerts.png)

- Use the first filter for *Active alerts* (default) or *All alerts*, the second (*Any criticality* by
  default) for one criticality: *Critical*, *Immediate*, *Warning* or *Information*.
- Up to 1000 alerts are read; a note below the table says when there are more.

Click **▸** at the start of a row to open the alert under it, without leaving the list: the alert definition's
description, the **Symptoms** that triggered it, the **Recommendations** in priority order and, beside them, the
alert's **Notes**, newest first. **Add note** takes 1 to 4000 characters; **Delete** removes a note (system notes
can't be deleted).

Each row's **⋮** menu:

| Action | What it does |
|--------|--------------|
| **Add note** | adds a note to the alert (1 to 4000 characters) |
| **Take ownership** | makes you the alert's owner, so others see who handles it |
| **Release ownership** | clears the owner (offered when the alert has one) |
| **Suspend** | hides the alert from the active list for a number of **Minutes** (1 to 525600, default 60) |
| **Cancel alert** | closes the alert. VCF Operations raises it again if its symptoms are still present |

Ownership, suspend and cancel are not offered on alerts that are already canceled.

![An alert opened under its row: symptoms, recommendations and notes](../images/admin/14-alert-details.png)

A typical shift:

1. Filter *Active alerts* and *Critical*.
2. Open the top alert with **▸** and read the recommendations.
3. **Take ownership** and add a note with what you are doing.
4. Fix the cause, or **Suspend** the alert during planned maintenance so it doesn't distract others.

   ![Suspend an alert for 240 minutes](../images/admin/14-suspend-alert.png)

## Resource health

The **Resource health** tab lists the objects VCF Operations watches: **Health** (*Critical*, *Immediate*,
*Warning*, *Healthy* or *Unknown*), **Resource**, **Kind**, **Adapter**, **Health score**, **Risk** and
**Efficiency**.

The filter defaults to *Needs attention* (critical, immediate and warning); choose one health colour or
*All resources* instead. Up to 1000 resources are read. The tab is read-only.

![Resource health tab](../images/admin/14-resource-health.png)

## Who can do what

With `auth = "user"` every user of the cloud can open these pages, and VCF Operations applies the user's own
permissions to reading alerts, taking and releasing ownership, suspending and cancelling alerts and notes. With
`auth = "service"` everyone would act as the service account, so Rassvet opens the pages to admins of the
cloud only (see [Roles and permissions](07-roles-and-permissions.md)); give that account only the rights you
want those admins to have. Every change is written to Rassvet's audit log.

## Not available yet

Metric charts, capacity and what-if analysis, reports, editing alert definitions and symptoms, and assigning
alerts to other users are done in VCF Operations itself.
