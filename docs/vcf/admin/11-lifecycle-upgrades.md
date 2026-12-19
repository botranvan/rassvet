# Lifecycle: bundles, upgrades and cluster images

## Use case

You keep a VCF instance current: SDDC Manager, NSX, vCenter Server and ESXi are upgraded together, domain by
domain, with bundles that SDDC Manager downloads from the Broadcom depot. Before each upgrade you want to
know that the domain is ready, and you want to plan the upgrade itself for a maintenance window. New
clusters should be built from a known ESXi image. All of this is in the **Lifecycle** menu group of a VCF
cloud: **Bundles**, **Upgrades** and **Cluster images**.

## Supported SDDC Manager releases

Rassvet supports VCF 5.2 and VCF 9.x (9.0 and 9.1). The cloud's overview page shows the SDDC Manager version
on its **Components** card. Any other release (for example 4.5) is flagged there with *SDDC Manager <version>
is not a supported release: Rassvet supports VCF 5.2 and 9.x*: pages may still load, but they are not tested
against it.

What differs between the releases is handled for you:

- **Prechecks** use SDDC Manager *check sets* on both 5.2 and 9.x. The older precheck API, deprecated in 5.2
  and removed in 9.0, is not used, nor are the per-upgrade prechecks deprecated in 9.1.
- **VCF 9.1** deprecates SDDC Manager's DNS and NTP settings (still served; see
  [SDDC Manager administration](12-sddc-manager-administration.md) and the vCenter appliance page in
  [vCenter Servers and NSX Managers](10-vcenter-and-nsx-management.md)) and the SDDC Manager edge cluster API
  (edge clusters are read from NSX, see [Networking with NSX](06-networking-nsx.md)).

## Bundles

**Lifecycle → Bundles** lists the upgrade and install bundles SDDC Manager knows for SDDC Manager, vCenter
Server, NSX and ESXi.

| Column | Meaning |
|--------|---------|
| **Bundle** | the bundle's description; click it to open the bundle's page |
| **Type** | the bundle type, e.g. *SDDC Manager* (highlighted) or *VMware software* |
| **Version**, **Released**, **Size** | the target version, release date and download size |
| **Download** | whether the bundle is on SDDC Manager's storage: e.g. *Successful*, *In progress*, *Pending* (not downloaded yet), *Failed* |

![Bundles page](../images/admin/11-bundles.png)

A bundle's page shows its **Details** (type, version, release date, size, download state, whether it is
**Cumulative**, ID) and its **Components**: each component's **Type**, **Description**, **From version** and
**To version**. **Download now** at the top starts the download (see below); while it runs, the page
refreshes by itself every 10 seconds.

![A bundle's page](../images/admin/11-bundle-details.png)

To download a bundle:

1. Make sure SDDC Manager has a depot account (**Management → Settings → Depot**, see
   [SDDC Manager administration](12-sddc-manager-administration.md)). Without one the list stays empty:
   *No bundles. Connect the SDDC Manager to the online depot, or upload bundles offline.*
2. Choose **⋮ → Download now** on the bundle (or **Download now** on its page) and confirm with
   **Download now**. SDDC Manager copies the bundle from the depot to its own storage. The action is hidden
   while a download runs or once it succeeded.

   ![Download a bundle](../images/admin/11-bundle-download.png)
3. Follow the **Download** column (refresh the table) or **SDDC Manager → Tasks**.

> Offline bundle upload is not available in Rassvet: use SDDC Manager's own tools for air-gapped sites.

## Run an upgrade precheck

**Lifecycle → Upgrades** lists, in its first table, what each workload domain or cluster can be upgraded to:
**Domain or cluster**, **Scope**, **Bundle**, **Components** and **Status**. The upgrade order is the one SDDC
Manager offers: SDDC Manager first, then NSX, vCenter Server and ESXi. When nothing is listed, no bundle is
downloaded or everything is current. A row whose status is *Pending* waits for an earlier step, e.g. the NSX
upgrade of the management domain until SDDC Manager itself is upgraded.

![Upgrades page with the upgradable domains and clusters and the planned and past upgrades](../images/admin/11-upgrades.png)

1. Choose **⋮ → Run precheck** on the row. Rassvet asks SDDC Manager which upgrade check sets apply to the
   domain (*Finding the checks that apply…*).
2. The dialog lists each resource of the domain (vCenter Server, clusters, …) with its type, version and
   check sets. Those of the upgraded cluster — or of the whole domain for a domain upgrade — are ticked.
   Untick the ones you don't need.

   ![Precheck dialog with the check sets of domain w01](../images/admin/11-precheck-checks.png)
3. Click **Run checks**. Rassvet opens the precheck's page, which follows the run (it can take several
   minutes; the page refreshes every 3 seconds while it runs). **Upgrades** at the top goes back.
4. Read the result: the status in the header, then each finding with its **Severity**, **Resource**,
   **Finding** and **Remediation** (what to do about it). *No findings.* means the checks passed.

   ![Precheck result with an error and a warning](../images/admin/11-precheck-result.png)

A precheck changes nothing, so you can run it as often as you like.

## Upgrade a domain or cluster

1. Download the bundle and run the precheck first.
2. Choose **⋮ → Upgrade…** on the row (only offered when its status is *Available*).
3. Read the warning: components restart during the upgrade; on ESXi clusters, VMs move off each host in
   turn. It can't be undone.
4. Keep **Start now** on, or switch it off and set **Start at (your time)** to a time in the future.

   ![Upgrade dialog planned for a maintenance window](../images/admin/11-upgrade-dialog.png)

5. Click **Upgrade**. The upgrade is planned; follow it in **SDDC Manager → Tasks** (see
   [SDDC Manager administration](12-sddc-manager-administration.md#sddc-manager-tasks)).

The second table, **Planned and past upgrades**, shows each upgrade with its domain or cluster, bundle,
**When** (*Now* or the planned time) and status. It refreshes every 30 seconds. For an upgrade that is
*Scheduled* or *Pending*, **⋮ → Reschedule…** moves it: choose **Start now** or a new time and click **Save**.

> Before upgrading ESXi clusters, check that DRS is fully automated and that the other hosts have room: see
> [ESXi hosts](04-esxi-hosts.md) for what maintenance mode needs.

## Cluster images

**Lifecycle → Cluster images** lists the vSphere Lifecycle Manager images (ESXi version, vendor add-on,
firmware and drivers) that SDDC Manager uses to build and upgrade clusters: **Name**, **ESXi** version,
**Imported by** and **Imported**.

![Cluster images page](../images/admin/11-cluster-images.png)

To add an image, import it from a cluster that already runs the image you want:

1. Click **Import from cluster**.
2. Pick the **Cluster**. If SDDC Manager doesn't report the cluster's vCenter id, the dialog says so and you
   can't import from it.
3. Enter an **Image name** (letters, digits, spaces, dots, hyphens and underscores, up to 80 characters), e.g.
   `esxi-8.0u3-dell`.
4. Click **Import**, then follow the import in **SDDC Manager → Tasks**.

![Import a cluster image dialog](../images/admin/11-import-image.png)

**⋮ → Delete** removes an image. Clusters built with it keep their image; it just can't be picked for new
clusters any more. A cluster's own desired image, compliance and remediation are on its vCenter cluster page, see
[vCenter clusters](03-vcenter-clusters.md).

## Who can do what

These pages are on the Admin screens (see [Roles and permissions](07-roles-and-permissions.md)). What each
admin may change — downloading bundles, planning or rescheduling upgrades, importing or deleting images — is
decided by SDDC Manager's own permissions. Every change
is written to Rassvet's audit log.
