// Shared inventory of the mock VCF lab: two workload domains (management + VI), each with
// its own vCenter. Fixture modules read and change these objects, so a change made in one
// page (power off a VM, create a folder…) shows on the others.

const now = Date.now();
export const iso = (minutesAgo = 0) => new Date(now - minutesAgo * 60_000).toISOString();
export const GiB = 1024 ** 3;
export const TiB = 1024 ** 4;

export const cloud = { id: "vcf-lab", name: "VCF Lab", platform: "vcf", default_domain: "vsphere.local" };
export const clouds = [
  cloud,
  { id: "lab", name: "Lab cloud", platform: "openstack", default_domain: "Default" },
  { id: "branch-vc", name: "Branch vCenter", platform: "vcenter", default_domain: "vsphere.local" },
];

export const user = { id: "administrator@vsphere.local", name: "administrator@vsphere.local", domain: { id: "vsphere.local", name: "vsphere.local" } };

// ---------------------------------------------------------------- SDDC Manager

export const sddcManager = { id: "sddc-1", fqdn: "sddc-manager.vcf.lab", version: "9.0.1.0-24962180" };

export const domains = [
  {
    id: "dom-m01", name: "m01", type: "MANAGEMENT", status: "ACTIVE", ssoName: "vsphere.local",
    vcenters: [{ id: "vcs-m01", fqdn: "m01-vc01.vcf.lab" }],
    clusters: [{ id: "cl-m01", name: "m01-cl01" }],
    nsxtCluster: { id: "nsx-m01", vipFqdn: "m01-nsx.vcf.lab" },
  },
  {
    id: "dom-w01", name: "w01", type: "VI", status: "ACTIVE", ssoName: "vsphere.local",
    vcenters: [{ id: "vcs-w01", fqdn: "w01-vc01.vcf.lab" }],
    clusters: [{ id: "cl-w01", name: "w01-cl01" }, { id: "cl-w01b", name: "w01-cl02-gpu" }],
    nsxtCluster: { id: "nsx-w01", vipFqdn: "w01-nsx.vcf.lab" },
  },
];

const mkHost = (n, dom, cl, pool, status = "ASSIGNED", usedPct = 40) => ({
  id: `host-${dom}-${n}`,
  fqdn: `${dom}-esx${String(n).padStart(2, "0")}.vcf.lab`,
  status,
  esxiVersion: "9.0.1-24957456",
  hardwareVendor: "Dell Inc.",
  hardwareModel: "PowerEdge R760",
  storageType: "VSAN_ESA",
  ipAddresses: [{ ipAddress: `172.16.${dom === "m01" ? 11 : 21}.${100 + n}`, type: "MANAGEMENT" }],
  domain: status === "ASSIGNED" ? { id: `dom-${dom}`, name: dom } : undefined,
  cluster: status === "ASSIGNED" ? { id: cl, name: cl === "cl-m01" ? "m01-cl01" : cl === "cl-w01" ? "w01-cl01" : "w01-cl02-gpu" } : undefined,
  networkPool: { id: pool, name: pool === "np-m01" ? "m01-np01" : "w01-np01" },
  cpu: { cores: 64, frequencyMHz: 64 * 2600, usedFrequencyMHz: Math.round(64 * 2600 * usedPct / 100) },
  memory: { totalCapacityMB: 1024 * 1024, usedCapacityMB: Math.round(1024 * 1024 * (usedPct + 15) / 100) },
  storage: { totalCapacityMB: 15 * 1024 * 1024, usedCapacityMB: Math.round(15 * 1024 * 1024 * usedPct / 100) },
});

export const sddcHosts = [
  ...[1, 2, 3, 4].map((n) => mkHost(n, "m01", "cl-m01", "np-m01", "ASSIGNED", 35 + n * 3)),
  ...[1, 2, 3, 4].map((n) => mkHost(n, "w01", "cl-w01", "np-w01", "ASSIGNED", 50 + n * 4)),
  ...[5, 6, 7].map((n) => mkHost(n, "w01", "cl-w01b", "np-w01", "ASSIGNED", 30 + n)),
  { ...mkHost(8, "w01", null, "np-w01", "UNASSIGNED_USEABLE", 0), domain: undefined, cluster: undefined },
  { ...mkHost(9, "w01", null, "np-w01", "UNASSIGNED_USEABLE", 0), domain: undefined, cluster: undefined },
];

export const sddcClusters = [
  { id: "cl-m01", name: "m01-cl01", domain: { id: "dom-m01", name: "m01" }, hosts: sddcHosts.filter((h) => h.cluster?.id === "cl-m01").map((h) => ({ id: h.id, fqdn: h.fqdn })), status: "ACTIVE", primaryDatastoreName: "m01-cl01-ds-vsan01", primaryDatastoreType: "VSAN_ESA", isStretched: false, isDefault: true },
  { id: "cl-w01", name: "w01-cl01", domain: { id: "dom-w01", name: "w01" }, hosts: sddcHosts.filter((h) => h.cluster?.id === "cl-w01").map((h) => ({ id: h.id, fqdn: h.fqdn })), status: "ACTIVE", primaryDatastoreName: "w01-cl01-ds-vsan01", primaryDatastoreType: "VSAN_ESA", isStretched: false, isDefault: true },
  { id: "cl-w01b", name: "w01-cl02-gpu", domain: { id: "dom-w01", name: "w01" }, hosts: sddcHosts.filter((h) => h.cluster?.id === "cl-w01b").map((h) => ({ id: h.id, fqdn: h.fqdn })), status: "ACTIVE", primaryDatastoreName: "w01-cl02-ds-vsan01", primaryDatastoreType: "VSAN_ESA", isStretched: false, isDefault: false },
];

export const sddcVcenters = [
  { id: "vcs-m01", fqdn: "m01-vc01.vcf.lab", ipAddress: "172.16.11.62", version: "9.0.1.0-24957454", domain: { id: "dom-m01", name: "m01" } },
  { id: "vcs-w01", fqdn: "w01-vc01.vcf.lab", ipAddress: "172.16.11.63", version: "9.0.1.0-24957454", domain: { id: "dom-w01", name: "w01" } },
];

export const nsxClusters = [
  { id: "nsx-m01", vipFqdn: "m01-nsx.vcf.lab", vip: "172.16.11.65", version: "9.0.1.0.24952111", status: "ACTIVE", domains: [{ id: "dom-m01", name: "m01" }], nodes: [1, 2, 3].map((n) => ({ fqdn: `m01-nsx0${n}.vcf.lab`, ipAddress: `172.16.11.${65 + n}` })) },
  { id: "nsx-w01", vipFqdn: "w01-nsx.vcf.lab", vip: "172.16.11.75", version: "9.0.1.0.24952111", status: "ACTIVE", domains: [{ id: "dom-w01", name: "w01" }], nodes: [1, 2, 3].map((n) => ({ fqdn: `w01-nsx0${n}.vcf.lab`, ipAddress: `172.16.11.${75 + n}` })) },
];

// ---------------------------------------------------------------- vCenter inventories
// `vc` ids are what the pages put in URLs (/api/platform/vsphere/<vc>/…).

export const vcenters = [
  { id: "m01-vc01", fqdn: "m01-vc01.vcf.lab", domain_id: "dom-m01", connected: true, error: null },
  { id: "w01-vc01", fqdn: "w01-vc01.vcf.lab", domain_id: "dom-w01", connected: true, error: null },
];

const vm = (vm, name, power_state, cpu_count, memGiB, extra = {}) => ({ vm, name, power_state, cpu_count, memory_size_MiB: memGiB * 1024, ...extra });

export const inv = {
  "m01-vc01": {
    datacenters: [{ datacenter: "datacenter-1", name: "m01-dc01" }],
    clusters: [{ cluster: "domain-c10", name: "m01-cl01", ha_enabled: true, drs_enabled: true }],
    hosts: [1, 2, 3, 4].map((n) => ({ host: `host-${10 + n}`, name: `m01-esx0${n}.vcf.lab`, connection_state: "CONNECTED", power_state: "POWERED_ON", cluster: "domain-c10" })),
    datastores: [
      { datastore: "datastore-20", name: "m01-cl01-ds-vsan01", type: "VSAN", free_space: 31.2 * TiB, capacity: 57.6 * TiB },
    ],
    networks: [
      { network: "dvportgroup-30", name: "m01-cl01-vds01-pg-vm-mgmt", type: "DISTRIBUTED_PORTGROUP" },
      { network: "dvportgroup-31", name: "m01-cl01-vds01-pg-esx-mgmt", type: "DISTRIBUTED_PORTGROUP" },
      { network: "dvportgroup-32", name: "m01-cl01-vds01-pg-vmotion", type: "DISTRIBUTED_PORTGROUP" },
      { network: "dvportgroup-33", name: "m01-cl01-vds01-pg-vsan", type: "DISTRIBUTED_PORTGROUP" },
    ],
    vms: [
      vm("vm-101", "m01-vc01", "POWERED_ON", 4, 21, { guest_OS: "VMWARE_PHOTON_64", host: "host-11" }),
      vm("vm-102", "sddc-manager", "POWERED_ON", 4, 16, { guest_OS: "VMWARE_PHOTON_64", host: "host-12" }),
      vm("vm-103", "m01-nsx01", "POWERED_ON", 6, 24, { guest_OS: "UBUNTU_64", host: "host-11" }),
      vm("vm-104", "m01-nsx02", "POWERED_ON", 6, 24, { guest_OS: "UBUNTU_64", host: "host-12" }),
      vm("vm-105", "m01-nsx03", "POWERED_ON", 6, 24, { guest_OS: "UBUNTU_64", host: "host-13" }),
      vm("vm-106", "w01-vc01", "POWERED_ON", 4, 21, { guest_OS: "VMWARE_PHOTON_64", host: "host-14" }),
      vm("vm-107", "vcf-ops01", "POWERED_ON", 8, 32, { guest_OS: "VMWARE_PHOTON_64", host: "host-13" }),
    ],
  },
  "w01-vc01": {
    datacenters: [{ datacenter: "datacenter-2", name: "w01-dc01" }],
    clusters: [
      { cluster: "domain-c20", name: "w01-cl01", ha_enabled: true, drs_enabled: true },
      { cluster: "domain-c21", name: "w01-cl02-gpu", ha_enabled: true, drs_enabled: false },
    ],
    hosts: [
      ...[1, 2, 3, 4].map((n) => ({ host: `host-${20 + n}`, name: `w01-esx0${n}.vcf.lab`, connection_state: "CONNECTED", power_state: "POWERED_ON", cluster: "domain-c20" })),
      ...[5, 6, 7].map((n) => ({ host: `host-${20 + n}`, name: `w01-esx0${n}.vcf.lab`, connection_state: n === 7 ? "NOT_RESPONDING" : "CONNECTED", power_state: "POWERED_ON", cluster: "domain-c21" })),
    ],
    datastores: [
      { datastore: "datastore-40", name: "w01-cl01-ds-vsan01", type: "VSAN", free_space: 18.4 * TiB, capacity: 57.6 * TiB },
      { datastore: "datastore-41", name: "w01-cl02-ds-vsan01", type: "VSAN", free_space: 29.9 * TiB, capacity: 43.2 * TiB },
      { datastore: "datastore-42", name: "w01-nfs-iso", type: "NFS", free_space: 1.3 * TiB, capacity: 2 * TiB },
      { datastore: "datastore-43", name: "w01-vvol-tier1", type: "VVOL", free_space: 7.8 * TiB, capacity: 10 * TiB },
      // Fibre Channel LUNs mounted on every w01 host (datastore clusters take VMFS and NFS only).
      { datastore: "datastore-44", name: "w01-fc-lun01", type: "VMFS", free_space: 3.1 * TiB, capacity: 8 * TiB },
      { datastore: "datastore-45", name: "w01-fc-lun02", type: "VMFS", free_space: 5.6 * TiB, capacity: 8 * TiB },
    ],
    networks: [
      { network: "dvportgroup-50", name: "w01-cl01-vds01-pg-vm-mgmt", type: "DISTRIBUTED_PORTGROUP" },
      { network: "dvportgroup-51", name: "w01-cl01-vds01-pg-vmotion", type: "DISTRIBUTED_PORTGROUP" },
      { network: "dvportgroup-52", name: "w01-cl01-vds01-pg-vsan", type: "DISTRIBUTED_PORTGROUP" },
      { network: "dvportgroup-53", name: "app-vlan-210", type: "DISTRIBUTED_PORTGROUP" },
      { network: "dvportgroup-54", name: "db-vlan-220", type: "DISTRIBUTED_PORTGROUP" },
      { network: "network-60", name: "VM Network", type: "STANDARD_PORTGROUP" },
      { network: "seg-web", name: "seg-web-tier", type: "OPAQUE_NETWORK" },
      { network: "seg-app", name: "seg-app-tier", type: "OPAQUE_NETWORK" },
    ],
    vms: [
      vm("vm-201", "web-01", "POWERED_ON", 2, 4, { guest_OS: "UBUNTU_64", host: "host-21", folder: "group-v301" }),
      vm("vm-202", "web-02", "POWERED_ON", 2, 4, { guest_OS: "UBUNTU_64", host: "host-22", folder: "group-v301" }),
      vm("vm-203", "app-01", "POWERED_ON", 4, 8, { guest_OS: "RHEL_9_64", host: "host-23", folder: "group-v302" }),
      vm("vm-204", "app-02", "POWERED_ON", 4, 8, { guest_OS: "RHEL_9_64", host: "host-24", folder: "group-v302" }),
      vm("vm-205", "db-01", "POWERED_ON", 8, 32, { guest_OS: "RHEL_9_64", host: "host-21", folder: "group-v303" }),
      vm("vm-206", "db-02", "POWERED_OFF", 8, 32, { guest_OS: "RHEL_9_64", host: "host-22", folder: "group-v303" }),
      vm("vm-207", "win-jump-01", "POWERED_ON", 4, 8, { guest_OS: "WINDOWS_2019_SRV_NEXT", host: "host-23", folder: "group-v304" }),
      vm("vm-208", "build-agent-01", "SUSPENDED", 4, 16, { guest_OS: "UBUNTU_64", host: "host-24", folder: "group-v304" }),
      vm("vm-209", "ml-train-01", "POWERED_ON", 16, 128, { guest_OS: "UBUNTU_64", host: "host-25", folder: "group-v305" }),
      vm("vm-210", "ml-train-02", "POWERED_ON", 16, 128, { guest_OS: "UBUNTU_64", host: "host-26", folder: "group-v305" }),
      vm("vm-211", "monitoring-01", "POWERED_ON", 4, 16, { guest_OS: "DEBIAN_12_64", host: "host-22", folder: "group-v304" }),
      vm("vm-212", "old-test-vm", "POWERED_OFF", 1, 2, { guest_OS: "OTHER_5X_LINUX_64", host: "host-24", folder: "group-v304" }),
    ],
  },
};

export const findVm = (vc, id) => inv[vc]?.vms.find((v) => v.vm === id);
