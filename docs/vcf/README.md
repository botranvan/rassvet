# Rassvet user guide — VMware Cloud Foundation and vCenter

This guide covers clouds whose `[[cloud]]` entry has `platform = "vcf"`, `"vcenter"` or `"esxi"`. It explains how
to use Rassvet with VMware, one task at a time. Each page starts with the **use case** (who needs it and why),
then gives **step-by-step** instructions. The OpenStack guide is in [`../openstack/`](../openstack/README.md).

- **Workload guides** — for everyone who creates and runs virtual machines: [`workloads/`](workloads/)
- **Admin guides** — for administrators who run vCenter, the SDDC Manager and NSX: [`admin/`](admin/)

Screenshots were taken against a mock VCF lab ([`ui/mock/vcf`](../../ui/mock/vcf/README.md): SDDC Manager 9.0,
a management domain `m01` and a VI domain `w01`); names, sizes and addresses on your cloud will differ.

Most pages work the same on a `vcenter` cloud and a `vcf` cloud. Pages that come from the SDDC Manager or NSX
(workload domains, network pools, edge clusters, segments, certificates, passwords, backups, bundles, upgrades…)
only exist on a `vcf` cloud. An `esxi` cloud only shows its overview: a host that belongs to a vCenter is managed
through that vCenter.

Which screens you see depends on your **role on the platform**, read at sign-in as OpenStack reads Keystone roles:
vCenter administrators and SDDC Manager ADMIN / OPERATOR accounts get a **User / Admin** switch and the admin
screens (under `/admin`); everyone else gets the user screens (see
[Configuration and access](admin/01-configuration-and-access.md#7-user-and-admin-screens-roles-from-the-platform)).
What you may change is then decided by your own vCenter, SDDC Manager and NSX permissions. The Kubernetes (VKS) and VCF Operations pages are extensions and only appear when they
are built in and enabled.

## Workload guides

| # | Guide | You will learn to |
|---|-------|-------------------|
| 1 | [Getting started](workloads/01-getting-started.md) | sign in to a VCF, vCenter or ESXi cloud, read the overview dashboard and its component states, find pages in the menu groups, switch clouds, see whether you have the user or the admin screens |
| 2 | [Create a virtual machine](workloads/02-create-vm.md) | create a VM with the wizard: empty with an ISO, or from a content library VM / OVF template with guest customization; choose workload domain, size, placement, disks and networks |
| 3 | [Manage virtual machines](workloads/03-manage-vms.md) | power, answer VM questions, open the console in the page or in VMRC, snapshot, clone, migrate, save as template, rename and move, resize, upgrade VMware Tools and compatibility, unregister / register, delete, bulk actions, events and performance |
| 4 | [VM hardware and settings](workloads/04-vm-hardware-and-settings.md) | change disks, network adapters, CD/DVD, CPU / memory hot add, reservations and shares, boot options, storage policy, encryption and vTPM, Fault Tolerance, serial ports, USB, vGPU, DirectPath I/O and SR-IOV |
| 5 | [Templates and content libraries](workloads/05-templates-and-content-libraries.md) | create and sync content libraries, import `.ova` / `.iso` from a URL or upload them, deploy, convert and delete VM templates, export a VM to a library |
| 6 | [Customization specs](workloads/06-customization-specs.md) | view, duplicate, rename, delete and import guest customization specs and apply them to VMs |
| 7 | [Folders, tags and custom attributes](workloads/07-folders-tags-attributes.md) | organize VMs with folders, tag categories and tags, and custom attributes |
| 8 | [Datastores and storage policies](workloads/08-datastores-and-storage-policies.md) | check datastore usage, browse, upload and download files, and manage vSAN storage policies |
| 9 | [VM networks](workloads/09-vm-networks.md) | read the VM networks list and create, edit and delete distributed port groups (VLAN, trunk, none) |
| 10 | [Snapshots and scheduled tasks](workloads/10-snapshots-and-scheduled-tasks.md) | find and delete old snapshots, schedule power, restart and snapshot actions |
| 11 | [Alarms and tasks](workloads/11-alarms-and-tasks.md) | filter and acknowledge alarms, manage alarm definitions, follow vCenter and SDDC Manager tasks |

## Admin guides

These pages are on the **Admin** screens: admins switch to them with **User / Admin** at the top of the left
menu. There, a VCF cloud has a group per product beside **Inventory** (workload domains and resource pools):
**SDDC Manager** (clusters, hosts, certificates, tasks, health checks), **vCenter** (clusters, hosts) and **NSX** (segments,
gateways, distributed firewall).

| # | Guide | You will learn to |
|---|-------|-------------------|
| 1 | [Configuration and access](admin/01-configuration-and-access.md) | add VCF, vCenter and ESXi clouds to `rassvet.toml`, limit where passwords are sent, set NSX and VCF Operations sign-in, understand how the platform role picks the user or admin screens |
| 2 | [Workload domains](admin/02-workload-domains.md) | commission and decommission hosts, create and delete workload domains, create, grow, shrink and delete clusters, create NSX edge clusters through the SDDC Manager |
| 3 | [vCenter clusters](admin/03-vcenter-clusters.md) | set HA and DRS, build DRS rules and VM / host groups, check and tune vSAN, update hosts with a vLCM image, manage datacenters and clusters |
| 4 | [ESXi hosts](admin/04-esxi-hosts.md) | enter maintenance mode with the impact preview, reboot or shut down, connect / disconnect, manage services, networking, storage, PCI passthrough and SR-IOV |
| 5 | [Resource pools and datastore clusters](admin/05-resource-pools-and-datastore-clusters.md) | create and nest resource pools with CPU / memory allocation, build datastore clusters with Storage DRS |
| 6 | [Networking with NSX](admin/06-networking-nsx.md) | manage network pools and edge clusters, NSX segments, tier-1 gateways and the distributed firewall |
| 7 | [Roles and permissions](admin/07-roles-and-permissions.md) | create custom vCenter roles, give users and groups permissions on inventory objects, understand which vCenter permissions make an admin in Rassvet |
| 8 | [Key providers and encryption](admin/08-key-providers-and-encryption.md) | add, back up and restore a native key provider, add a KMIP provider and its trust, set the default provider for VM encryption and vTPM |
| 9 | [Certificates, passwords and backups](admin/09-certificates-passwords-backups.md) | replace SDDC Manager and vCenter certificates, rotate managed passwords, configure SDDC Manager backups |
| 10 | [vCenter and NSX management](admin/10-vcenter-and-nsx-management.md) | review the vCenter Servers and NSX Managers of each domain, set a vCenter appliance's DNS and NTP |
| 11 | [Lifecycle and upgrades](admin/11-lifecycle-upgrades.md) | download bundles, run upgrade prechecks, plan domain and cluster upgrades, manage cluster images, know the VCF 5.2 / 9.x differences |
| 12 | [SDDC Manager administration](admin/12-sddc-manager-administration.md) | manage license keys and SDDC Manager users, set DNS, NTP and the depot, run health checks, retry or cancel tasks |
| 13 | [Kubernetes (VKS)](admin/13-kubernetes-vks.md) | check Supervisors, create and delete vSphere Namespaces |
| 14 | [VCF Operations](admin/14-vcf-operations.md) | configure the VCF Operations extension and work with its alerts and resource health |

## Features

**Every VMware cloud** (vCenter and VCF)
- Sign-in in two steps: pick the platform, then a user name and password. A VCF cloud signs in to every workload
  domain's vCenter with the same account (only those in `vcenter_domains` / `vcenter_urls`) and to NSX.
- Overview dashboard: product and version, capacity, health, components and their state, recent tasks, alarms,
  topology.
- Virtual machines: create (empty with an ISO, from a content library template), power, web console, VMRC and
  screenshot, snapshots, clone, migrate, save as / convert to template, rename, move to a folder, resize, VMware
  Tools and compatibility upgrades, VM questions, register / unregister, delete, bulk actions, events and real-time
  performance charts, guest networking and file systems.
- VM hardware: disks, network adapters (incl. SR-IOV), CD/DVD with datastore ISOs, serial ports, USB 3, vGPU,
  DirectPath I/O, Fault Tolerance, CPU / memory hot add, cores per socket, reservations / limits / shares, notes,
  boot options and order, storage policy, encryption and vTPM.
- Templates and content libraries (import from a URL, upload from this computer, OVF export), customization specs,
  VM folders, tags and categories, custom attributes, snapshot report, scheduled VM tasks.
- Storage: datastores with a browser (folders, upload, download, delete, register `.vmx`), vSAN storage policies,
  datastore clusters and Storage DRS.
- Network: VM networks and distributed port groups (VLAN or trunk).
- Inventory: clusters (HA, DRS, DRS rules and groups, vSAN health / capacity / services, vLCM images), ESXi hosts
  (maintenance mode with impact preview, reboot / shutdown, services, networking, storage, PCI passthrough,
  SR-IOV), resource pools, datacenters, alarms and alarm definitions, vCenter tasks.
- Management: vCenter roles and permissions on inventory objects, key providers (native and KMIP), vCenter
  certificates, vCenter appliance DNS / NTP.
- User and admin screens from the platform role (vCenter privileges, SDDC Manager roles), changes logged on the
  `rassvet::audit` target.

**VCF clouds only** (SDDC Manager and NSX)
- Workload domains, clusters and hosts: commission / decommission hosts, create and delete domains, create, expand,
  shrink and delete clusters, with validations; network pools; edge clusters.
- NSX: segments, tier-1 gateways, distributed firewall policies, rules and groups.
- vCenter Servers and NSX Managers of each domain.
- Certificates (CA, CSR, replace), password rotation and auto-rotation, backup settings.
- Bundles, upgrades with prechecks, cluster images; license keys, SDDC Manager users, DNS / NTP / depot settings,
  health checks, SDDC Manager tasks (retry, cancel).
- Extensions: vSphere Kubernetes Service (Supervisors, vSphere Namespaces) and VCF Operations (alerts, resource
  health).

## Background

- [VMware phase plan](plans/vmware.md) — design and status of every VMware phase.
- [Security audit](security/vmware-audit.md) — review of the VMware gateways.
