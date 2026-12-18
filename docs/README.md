# Rassvet documentation

Rassvet is a single-binary dashboard for OpenStack and for VMware (vCenter, ESXi and VMware Cloud Foundation).
The documentation is split by platform; pick the one your cloud runs on.

| Platform | Guide | For |
|----------|-------|-----|
| OpenStack | [`openstack/`](openstack/README.md) | clouds with `platform = "openstack"` (the default): project guides and admin guides |
| VMware Cloud Foundation / vCenter | [`vcf/`](vcf/README.md) | clouds with `platform = "vcf"`, `"vcenter"` or `"esxi"`: workload guides and admin guides |

## Layout

```
docs/
  openstack/
    README.md      OpenStack guide index and feature list
    project/       guides for project users
    admin/         guides for cloud administrators
    images/        screenshots used by the OpenStack guides
    plans/         design plans of OpenStack extensions (Designate, Magnum)
    security/      security audit of the OpenStack side
  vcf/
    README.md      VCF / vCenter guide index and feature list
    workloads/     guides for people who run virtual machines
    admin/         guides for platform administrators (vCenter, SDDC Manager, NSX)
    images/        screenshots used by the VCF guides (taken with ui/mock/vcf)
    plans/         VMware phase plan
    security/      security audit of the VMware gateways
```
