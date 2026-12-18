# vCenter Servers, NSX Managers and the vCenter appliance

## Use case

A VCF instance has one vCenter Server per workload domain and one or more NSX Manager clusters. You want to
see at a glance which appliances exist, which domain each one serves and which version it runs — before an
upgrade, when you rotate certificates, or when a domain behaves oddly. You also sometimes have to change a
vCenter appliance's own DNS servers or clock, for example after a DNS server is replaced. These pages are in
the **Management** menu group of a VCF cloud: **vCenter Servers**, **NSX Managers** and **vCenter appliance**.

## vCenter Servers

**Management → vCenter Servers** lists the vCenter Servers the SDDC Manager knows, one per workload domain.

| Column | Meaning |
|--------|---------|
| **FQDN** | the vCenter Server's name, as the SDDC Manager records it |
| **IP address** | its management address |
| **Workload domain** | the domain it manages (the management domain's vCenter included) |
| **Version** | the vCenter Server version; compare it with [Upgrades](11-lifecycle-upgrades.md) |

The page is read-only: vCenter Servers are deployed with their workload domain (see
[Workload domains](02-workload-domains.md)) and upgraded with bundles. Use the refresh button of the table to
read the list again.

![vCenter Servers page](../images/admin/10-vcenter-servers.png)

> Rassvet signs in to each of these vCenter Servers with your account when you sign in to the VCF cloud. If
> one is listed here but its pages stay empty, check `vcenter_urls` and `vcenter_domains` in
> [Configuration and access](01-configuration-and-access.md), and the **Components** card of the cloud's
> overview page, which shows for each vCenter whether Rassvet is signed in and why not.

## NSX Managers

**Management → NSX Managers** lists the NSX Manager clusters of the instance. One cluster can serve several
workload domains.

| Column | Meaning |
|--------|---------|
| **Cluster FQDN** | the cluster's virtual IP name, which Rassvet uses to reach NSX |
| **Status** | the cluster's state as the SDDC Manager reports it |
| **Workload domains** | the domains the cluster serves |
| **Managers** | the FQDNs of the manager nodes |
| **Version** | the NSX version |

![NSX Managers page](../images/admin/10-nsx-managers.png)

This page is read-only too. Segments, gateways and the distributed firewall are managed on the **Network**
pages, described in [Networking with NSX](06-networking-nsx.md).

## The vCenter appliance: DNS servers and time

**Management → vCenter appliance** shows and changes the vCenter Server appliance's own DNS servers and time
synchronization. It changes only the appliance, not the ESXi hosts, NSX or the SDDC Manager.

> SDDC Manager's own DNS and NTP settings (**Management → Settings**, see
> [SDDC Manager administration](12-sddc-manager-administration.md)) are pushed to every component, but they
> are deprecated from SDDC Manager 9.1. On 9.1 and later, change each vCenter's settings here.

1. Go to **Management → vCenter appliance**. With more than one connected vCenter Server, pick the vCenter in
   the list at the top right of the page; each vCenter is listed by the name of its workload domain (e.g.
   `m01`, `w01`).
2. Read the two cards:
   - **DNS servers**: **Source** (*DHCP* or *Static*) and the **Servers** in use.
   - **Time**: **Synchronized with** (*NTP servers*, *The ESXi host (VMware Tools)* or *Off*) and the
     **NTP servers** configured.

![vCenter appliance page with the DNS servers and Time cards](../images/admin/10-vcenter-appliance.png)

### Change the DNS servers

1. On the **DNS servers** card click **Edit**.
2. Choose the **Source**: *Static* or *DHCP*.
3. For *Static*, enter 1 to 8 IP addresses in **Servers**, separated by commas, in order of preference.
4. Click **Save**.

![vCenter DNS servers dialog](../images/admin/10-appliance-dns.png)

### Change the time synchronization

1. On the **Time** card click **Edit**.
2. Choose **Synchronize with**:
   - *NTP servers*: enter 1 to 8 host names or IP addresses in **NTP servers**, separated by commas.
     Rassvet saves the servers first, then switches the mode, so the appliance starts with the new list.
   - *The ESXi host (VMware Tools)*: the appliance follows the clock of the host it runs on.
   - *Off*: no synchronization. The dialog warns that a drifting clock breaks single sign-on and certificate
     checks.
3. Click **Save**.

![vCenter time dialog](../images/admin/10-appliance-time.png)

> Wrong DNS or time settings can break sign-in and certificates. Check from the vCenter appliance that the
> new servers answer before you save.

## Who can do what

Everyone with access to the cloud can read these pages. Changing the vCenter appliance settings needs the
`admin` role inside Rassvet (see [Roles and permissions](07-roles-and-permissions.md)), and vCenter must also
allow your account to change the appliance. Every change is written to Rassvet's audit log.
