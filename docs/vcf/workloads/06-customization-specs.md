# Customization specs

## Use case

Every VM you deploy from a template starts as an exact copy: same host name, same IP address, same machine
identity. A **guest customization spec** tells vCenter what to change inside the guest on first boot — computer
name, network settings, DNS, domain or workgroup, time zone. Specs are kept in vCenter; Rassvet lists them
on **Compute → Customization specs** (for `vcenter` and `vcf` clouds; in VCF, the specs of every workload
domain's vCenter Server) and applies them to new or powered-off VMs.

Customization runs inside the guest, so the template must have **VMware Tools** installed.

> Specs are not created or edited in Rassvet: their passwords and product keys never reach the browser.
> Create them in the vSphere Client, or import one exported from vCenter (below). Managing specs needs the
> Rassvet **admin** role.

## Read the list

| Column | Meaning |
|--------|---------|
| **Name** | the spec's name in vCenter; click it to open the spec's page |
| **Guest OS** | *Linux* or *Windows* |
| **Workload domain** | the vCenter Server holding it (shown with several) |
| **Description** | free text |
| **Updated** | last change |

![Customization specs page](../images/workloads/06-specs.png)

## View a spec

Click the spec's name. Its page has two tabs:

- **Overview**: **Details** (name, description, **Guest OS**, when it was **Updated**, vCenter), **Guest
  customization**: the **Computer name** (fixed, a prefix plus a number, the VM's name, or *Asked when
  applied*), **Domain** and **Time zone** (Linux) or **Join** domain/workgroup (Windows), **DNS servers** and
  **DNS suffixes**, and **Network adapters**: each **Adapter** with its **IPv4 settings** (static or DHCP),
  **IP address** and **Gateway**.
- **All settings**: the full spec as JSON. Passwords and product keys are shown as *(hidden)*.

The buttons at the top (**Duplicate**, **Rename**, **Delete spec**) do the same as the row's **⋮** menu.

![Settings of a customization spec](../images/workloads/06-spec-details.png)

## Duplicate, rename or delete

- **⋮ → Duplicate** — enter the **New name** and click **Duplicate**. vCenter copies the spec with its settings
  and passwords: a quick way to make a variant you then adjust in the vSphere Client.
- **⋮ → Rename** — enter the **New name** and click **Rename**.
- **⋮ → Delete spec** — VMs already customized with it keep their settings.

Names are 1 to 80 letters, digits, spaces or `-_.()+,@`.

![Duplicate a customization spec](../images/workloads/06-duplicate.png)

## Import a spec from a file

1. Click **Import spec**.
2. With several vCenter Servers, choose the **Workload domain**.
3. Choose the **File**: a spec exported from vCenter (XML or JSON, at most 256 KB). Rassvet asks vCenter to read
   it (*Reading the file…*) and fills in the **Name**.
4. Change the **Name** if needed and click **Create spec**.

![Import customization spec dialog](../images/workloads/06-import-spec.png)

> Passwords in an exported spec stay encrypted for the vCenter that exported it. If you import into another
> vCenter, re-enter them in the vSphere Client.

## Use a spec when you create a VM

1. Open **Compute → Virtual machines → Create virtual machine** (see [Create a virtual machine](02-create-vm.md)).
2. On the **Source** step open the **From a template** tab and pick a *VM template* from a content library.
3. In **Guest customization** pick the spec (or **None**). The summary shows *customized with <spec>*.
4. Finish the wizard. On first boot vCenter sets the host name, network and domain in the guest.

**Guest customization** is offered for content-library *VM templates* only — not for OVF templates or a blank
VM.

## Apply a spec to an existing VM

Use this after deploying from a vCenter VM template (see
[Templates and content libraries](05-templates-and-content-libraries.md)) or to re-identify a cloned VM.

1. Power the VM off.
2. Open its menu and choose **Customize guest OS** (greyed out while the VM is on).
3. Pick the **Customization spec** and click **Apply spec**.
4. Power the VM on. vCenter applies the computer name, network and domain settings during that boot.

> Tip: Rassvet applies a spec as it is and doesn't ask for any values. Use specs with fixed settings or DHCP
> here; a spec whose computer name or addresses are *Asked when applied* needs the vSphere Client.
