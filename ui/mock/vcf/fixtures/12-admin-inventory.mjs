// Admin inventory (docs/vcf/admin 01-05): SDDC Manager network pools, host commissioning,
// cluster and domain validations; vCenter cluster settings, DRS rules and groups, vSAN, vLCM
// images; ESXi host details, services, networking, storage, PCI devices, performance and events;
// resource pools; datastore clusters (Storage DRS).
import { GiB, TiB, inv, iso, sddcHosts } from "../data.mjs";

const MiB = 1024 * 1024;
let seq = 9000;
const nextId = (p) => `${p}-${++seq}`;
const task = () => ({ task: `task-${++seq}` });

// ------------------------------------------------------------------ SDDC Manager

const validations = new Map();
/**
 * A SDDC Manager validation: IN_PROGRESS when started, COMPLETED on the next GET. Specs that
 * name w01-esx09 fail the network check (its vmnic1 has no link), so the failure view can be shown.
 */
function startValidation(kind, body) {
  const id = `val-${++seq}`;
  const txt = JSON.stringify(body ?? {});
  const bad = txt.includes("host-w01-9");
  const v = {
    id,
    description: kind === "domain" ? "Validating domain creation spec" : kind === "cluster" ? "Validating cluster creation spec" : "Validating cluster update spec",
    executionStatus: "IN_PROGRESS",
    resultStatus: "UNKNOWN",
    validationChecks: [
      { description: "Validating input specification", severity: "INFO", resultStatus: "SUCCEEDED" },
      { description: "Validating hosts are available and reachable", severity: "INFO", resultStatus: "SUCCEEDED" },
      bad
        ? { description: "Validating host physical NICs", severity: "ERROR", resultStatus: "FAILED", errorResponse: { errorCode: "HOST_VMNIC_LINK_DOWN", message: "vmnic1 of host w01-esx09.vcf.lab has no link", remediationMessage: "Check the cabling and the switch port of vmnic1, or give other physical NICs." } }
        : { description: "Validating host physical NICs", severity: "INFO", resultStatus: "SUCCEEDED" },
      { description: "Validating network pool IP availability", severity: "INFO", resultStatus: "SUCCEEDED" },
    ],
    _done: bad ? "FAILED" : "SUCCEEDED",
  };
  validations.set(id, v);
  const { _done, ...out } = v;
  return out;
}
function getValidation(id) {
  const v = validations.get(id);
  if (!v) return null;
  v.executionStatus = "COMPLETED";
  v.resultStatus = v._done;
  const { _done, ...out } = v;
  return out;
}
const sddcTask = (name, type) => ({ id: `task-${++seq}`, name, type, status: "IN_PROGRESS", creationTimestamp: iso(0), isCancellable: false, isRetryable: false });

// ------------------------------------------------------------------ hosts (vim)

const vcs = ["m01-vc01", "w01-vc01"];
const hostRow = (vc, id) => inv[vc]?.hosts.find((h) => h.host === id);
const sddcOf = (name) => sddcHosts.find((h) => h.fqdn === name);
const hostVms = (vc, id) => (inv[vc]?.vms ?? []).filter((v) => v.host === id);

// Maintenance state of the hosts (vim25), changed by POST …/maintenance.
const maintenance = new Map();

const mac = (n, i) => `00:62:0b:${(0x40 + n).toString(16)}:${(0x10 + i).toString(16)}:${(0xa0 + n * 2 + i).toString(16)}`.slice(0, 17);
function hostNum(id) {
  return Number(id.replace("host-", ""));
}

const SERVICES = [
  ["DCUI", "Direct Console UI", true, "on", false],
  ["TSM", "ESXi Shell", false, "off", false],
  ["TSM-SSH", "SSH", false, "off", false],
  ["attestd", "attestd", true, "on", false],
  ["dpd", "dpd", false, "off", false],
  ["entropyd", "entropyd", true, "on", false],
  ["kmxd", "kmxd", true, "on", false],
  ["lbtd", "Load-Based Teaming Daemon", true, "on", false],
  ["lwsmd", "Active Directory Service", false, "off", false],
  ["ntpd", "NTP Daemon", true, "on", false],
  ["ptpd", "PTP Daemon", false, "off", false],
  ["sfcbd-watchdog", "CIM Server", true, "on", false],
  ["slpd", "slpd", false, "off", false],
  ["snmpd", "SNMP Server", true, "on", false],
  ["vltd", "vltd", true, "on", false],
  ["vmsyslogd", "Syslog Server", true, "on", true],
  ["vpxa", "VMware vCenter Agent", true, "on", true],
  ["xorg", "X.Org Server", false, "off", false],
];
const services = new Map(); // `${vc}/${host}` → list
const servicesOf = (vc, id) => {
  const k = `${vc}/${id}`;
  if (!services.has(k)) services.set(k, SERVICES.map(([key, label, running, policy, required]) => ({ key, label, running: key === "TSM-SSH" && id === "host-27" ? true : running, policy, required })));
  return services.get(k);
};

function details(vc, id) {
  const h = hostRow(vc, id);
  if (!h) return null;
  const s = sddcOf(h.name);
  const n = hostNum(id);
  const responding = h.connection_state === "CONNECTED";
  const bootDays = [41, 41, 39, 38, 22, 22, 21, 63, 12, 12, 3][[11, 12, 13, 14, 21, 22, 23, 24, 25, 26, 27].indexOf(n)] ?? 30;
  return {
    name: h.name,
    vendor: "Dell Inc.",
    model: "PowerEdge R760",
    cpu_model: "Intel(R) Xeon(R) Gold 6448H",
    cpu_mhz: 2600,
    cpu_packages: 2,
    cpu_cores: 64,
    cpu_threads: 128,
    memory_bytes: 1024 * GiB,
    product: "VMware ESXi 9.0.1 build-24957456",
    version: "9.0.1",
    build: "24957456",
    connection_state: responding ? "connected" : "notResponding",
    power_state: "poweredOn",
    maintenance: maintenance.get(`${vc}/${id}`) ?? false,
    boot_time: iso(60 * 24 * bootDays + n * 7),
    uptime_seconds: responding ? (60 * 24 * bootDays + n * 7) * 60 : null,
    cpu_usage_mhz: responding ? (s?.cpu.usedFrequencyMHz ?? 40000) : null,
    memory_usage_mb: responding ? (s?.memory.usedCapacityMB ?? 400000) : null,
    nics: [
      { device: "vmnic0", mac: mac(n, 0), driver: "bnxtnet", speed_mb: 25000, full_duplex: true },
      { device: "vmnic1", mac: mac(n, 1), driver: "bnxtnet", speed_mb: 25000, full_duplex: true },
      { device: "vmnic2", mac: mac(n, 2), driver: "icen", speed_mb: n === 24 ? null : 100000, full_duplex: n === 24 ? null : true },
      { device: "vmnic3", mac: mac(n, 3), driver: "icen", speed_mb: 100000, full_duplex: true },
    ],
    services: servicesOf(vc, id),
  };
}

function networking(vc, id) {
  const n = hostNum(id);
  const dom = vc.slice(0, 3);
  const cl = n >= 25 ? "w01-cl02" : `${dom}-cl01`;
  const third = dom === "m01" ? [11, 12, 13] : [21, 22, 23];
  const last = 100 + (n % 10);
  return {
    vswitches: [{ name: "vSwitch0", ports: 128, mtu: 1500, nics: ["vmnic3"], portgroups: ["VM Network", "backup-vlan-230"] }],
    portgroups: [
      { name: "VM Network", vswitch: "vSwitch0", vlan: 0, used_ports: 0 },
      { name: "backup-vlan-230", vswitch: "vSwitch0", vlan: 230, used_ports: 1 },
    ],
    vmknics: [
      { device: "vmk0", portgroup: "", distributed: true, dhcp: false, ip: `172.16.${third[0]}.${last}`, mask: "255.255.255.0", mac: mac(n, 0), mtu: 1500, services: ["management"] },
      { device: "vmk1", portgroup: "", distributed: true, dhcp: false, ip: `172.16.${third[0] + 1}.${last}`, mask: "255.255.255.0", mac: `00:50:56:6${n % 10}:a1:0${n % 10}`, mtu: 9000, services: ["vmotion"] },
      { device: "vmk2", portgroup: "", distributed: true, dhcp: false, ip: `172.16.${third[0] + 2}.${last}`, mask: "255.255.255.0", mac: `00:50:56:6${n % 10}:a2:0${n % 10}`, mtu: 9000, services: ["vsan"] },
      { device: "vmk3", portgroup: "backup-vlan-230", distributed: false, dhcp: false, ip: `10.230.0.${last}`, mask: "255.255.255.0", mac: `00:50:56:6${n % 10}:a3:0${n % 10}`, mtu: 1500, services: ["vSphereBackupNFC"] },
    ],
    free_nics: ["vmnic2"],
    services: ["management", "vmotion", "vSphereProvisioning", "faultToleranceLogging", "vSphereReplication", "vSphereReplicationNFC", "vsan", "vsanWitness", "vSphereBackupNFC", "ptp", "nvmeTcp", "nvmeRdma"],
    _cl: cl,
  };
}

function storage(vc, id) {
  const h = hostRow(vc, id);
  const dss = inv[vc].datastores.filter((d) => {
    if (d.type !== "VSAN") return true; // NFS / vVol: every host mounts them
    const own = d.name.startsWith("w01-cl02") ? "domain-c21" : d.name.startsWith("w01-cl01") ? "domain-c20" : "domain-c10";
    return own === h?.cluster;
  });
  const vmsOn = (d) => (inv[vc].vms ?? []).filter((v) => v.host === id).length * (d.type === "VSAN" ? 1 : 0);
  return {
    datastores: dss.map((d) => ({ id: d.datastore, name: d.name, kind: d.type === "VSAN" ? "vsan" : d.type === "VVOL" ? "VVOL" : d.type, capacity: Math.round(d.capacity), free: Math.round(d.free_space), accessible: h?.connection_state === "CONNECTED", vms: vmsOn(d) })),
    adapters: [
      { device: "vmhba0", model: "Dell HBA355i Front", kind: "ParallelScsi", status: "online" },
      { device: "vmhba1", model: "Dell Ent NVMe P5600 MU U.2 3.2TB", kind: "BlockAdapter", status: "online" },
      { device: "vmhba2", model: "Dell Ent NVMe P5600 MU U.2 3.2TB", kind: "BlockAdapter", status: "online" },
      { device: "vmhba64", model: "iSCSI Software Adapter", kind: "InternetScsi", status: "online" },
    ],
  };
}

const freeDisks = [
  { name: "Local NVMe Disk (t10.NVMe____Dell_Ent_NVMe_P5600_MU_U.2_3.2TB_______0100A2C3)", canonical_name: "t10.NVMe____Dell_Ent_NVMe_P5600_MU_U.2_3.2TB_______0100A2C3", device_path: "/vmfs/devices/disks/t10.NVMe____Dell_Ent_NVMe_P5600_MU_U.2_3.2TB_______0100A2C3", capacity: 3200631791616, ssd: true },
];

// PCI devices: GPUs in the GPU cluster, SR-IOV NICs everywhere.
const pciState = new Map();
function pci(vc, id) {
  const k = `${vc}/${id}`;
  if (pciState.has(k)) return pciState.get(k);
  const gpu = ["host-25", "host-26", "host-27"].includes(id);
  const list = [
    { id: "0000:00:14.0", name: "Sapphire Rapids USB 3.2 Gen 2x1 xHCI Host Controller", vendor: "Intel Corporation", ids: "8086:1b8b", capable: true, enabled: false, active: false, dependent: "", sriov: null },
    { id: "0000:31:00.0", name: "BCM57414 NetXtreme-E 10Gb/25Gb RDMA Ethernet Controller", vendor: "Broadcom Inc. and subsidiaries", ids: "14e4:16d7", capable: false, enabled: false, active: false, dependent: "", sriov: { capable: true, enabled: false, active: false, virtual_functions: 0, requested: 0, max: 64 } },
    { id: "0000:31:00.1", name: "BCM57414 NetXtreme-E 10Gb/25Gb RDMA Ethernet Controller", vendor: "Broadcom Inc. and subsidiaries", ids: "14e4:16d7", capable: false, enabled: false, active: false, dependent: "", sriov: { capable: true, enabled: false, active: false, virtual_functions: 0, requested: 0, max: 64 } },
    { id: "0000:4b:00.0", name: "Ethernet Controller E810-C for QSFP", vendor: "Intel Corporation", ids: "8086:1592", capable: true, enabled: false, active: false, dependent: "", sriov: { capable: true, enabled: true, active: true, virtual_functions: 8, requested: 8, max: 128 } },
    { id: "0000:4b:00.1", name: "Ethernet Controller E810-C for QSFP", vendor: "Intel Corporation", ids: "8086:1592", capable: true, enabled: false, active: false, dependent: "", sriov: { capable: true, enabled: id === "host-21", active: false, virtual_functions: 0, requested: id === "host-21" ? 16 : 0, max: 128 } },
    { id: "0000:65:00.0", name: "HBA355i Front", vendor: "Broadcom / LSI", ids: "1000:10e2", capable: true, enabled: false, active: false, dependent: "", sriov: null },
    { id: "0000:ca:00.0", name: "NVMe DC SSD [3DNAND, Sentinel Rock Controller]", vendor: "Intel Corporation", ids: "8086:0b60", capable: true, enabled: false, active: false, dependent: "", sriov: null },
    ...(gpu
      ? [
          { id: "0000:17:00.0", name: "AD102GL [L40S]", vendor: "NVIDIA Corporation", ids: "10de:26b9", capable: true, enabled: true, active: true, dependent: "", sriov: null },
          { id: "0000:ca:00.0", name: "AD102GL [L40S]", vendor: "NVIDIA Corporation", ids: "10de:26b9", capable: true, enabled: true, active: true, dependent: "", sriov: null },
        ].slice(0, 2)
      : [{ id: "0000:17:00.0", name: "GA107GL [A2 / A16]", vendor: "NVIDIA Corporation", ids: "10de:25b6", capable: true, enabled: id === "host-21", active: false, dependent: "", sriov: null }]),
  ];
  // The two GPU entries above must not share an address with the NVMe drive.
  if (gpu) list.splice(list.findIndex((d) => d.name.startsWith("NVMe")), 1);
  list.sort((a, b) => a.id.localeCompare(b.id));
  pciState.set(k, list);
  return list;
}

// Deterministic pseudo-random numbers for the charts.
function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}
function perf(vc, type, id) {
  const n = type === "HostSystem" ? hostNum(id) : Number(String(id).replace(/\D/g, "")) || 7;
  const r = rng(n * 7919);
  const now = Math.floor(Date.now() / 20000) * 20000;
  const times = Array.from({ length: 180 }, (_, i) => new Date(now - (179 - i) * 20000).toISOString());
  const walk = (base, spread, lo, hi) => {
    let v = base;
    return times.map((_, i) => {
      v += (r() - 0.5) * spread + (base - v) * 0.08;
      if (i > 120 && i < 140) v += spread * 0.15; // a short burst
      return Math.max(lo, Math.min(hi, +v.toFixed(2)));
    });
  };
  const s = type === "HostSystem" ? sddcOf(hostRow(vc, id)?.name ?? "") : null;
  const cpu = s ? (s.cpu.usedFrequencyMHz / s.cpu.frequencyMHz) * 100 : 30;
  const mem = s ? (s.memory.usedCapacityMB / s.memory.totalCapacityMB) * 100 : 50;
  return {
    times,
    series: [
      { metric: "cpu.usage.average", unit: "percent", values: walk(cpu, 6, 1, 100) },
      { metric: "mem.usage.average", unit: "percent", values: walk(mem, 0.6, 1, 100) },
      { metric: "net.usage.average", unit: "kiloBytesPerSecond", values: walk(38000, 9000, 200, 1e7) },
      { metric: "disk.usage.average", unit: "kiloBytesPerSecond", values: walk(52000, 14000, 100, 1e7) },
    ],
  };
}

function hostEvents(vc, id) {
  const h = hostRow(vc, id);
  const name = h?.name ?? id;
  const n = hostNum(id);
  const ev = (k, kind, min, user, message) => ({ key: 50000 + n * 100 + k, kind, time: iso(min), user, message });
  const base = [
    ev(1, "UserLoginSessionEvent", 12, "VSPHERE.LOCAL\\vpxd-extension-3f2a1b7c", `User VSPHERE.LOCAL\\vpxd-extension-3f2a1b7c@172.16.11.63 logged in as VMware-client/6.5.0`),
    ev(2, "com.vmware.vc.vsan.HostVendorProviderRegistrationEvent", 60 * 3, null, `vSAN storage provider for ${name} registered`),
    ev(3, "VmMigratedEvent", 60 * 5, "VSPHERE.LOCAL\\svc-vcf-w01", `Migration of virtual machine monitoring-01 from ${name} to w01-esx02.vcf.lab completed`),
    ev(4, "DrsVmPoweredOnEvent", 60 * 9, null, `DRS powered on build-agent-01 on ${name} in w01-dc01`),
    ev(5, "com.vmware.vc.HA.HostStateChangedEvent", 60 * 24, null, `The vSphere HA availability state of ${name} in cluster in w01-dc01 has changed to Connected (Secondary)`),
    ev(6, "ExitMaintenanceModeEvent", 60 * 24 * 21, "VSPHERE.LOCAL\\Administrator", `Host ${name} in w01-dc01 has exited maintenance mode`),
    ev(7, "HostConnectedEvent", 60 * 24 * 21 + 8, null, `Connected to ${name} in w01-dc01`),
    ev(8, "EnteredMaintenanceModeEvent", 60 * 24 * 21 + 45, "VSPHERE.LOCAL\\Administrator", `Host ${name} in w01-dc01 has entered maintenance mode`),
    ev(9, "EnteringMaintenanceModeEvent", 60 * 24 * 21 + 52, "VSPHERE.LOCAL\\Administrator", `Host ${name} in w01-dc01 is entering maintenance mode`),
    ev(10, "AlarmStatusChangedEvent", 60 * 24 * 22, null, `Alarm 'Host memory usage' on ${name} changed from Yellow to Green`),
    ev(11, "AlarmStatusChangedEvent", 60 * 24 * 22 + 30, null, `Alarm 'Host memory usage' on ${name} changed from Green to Yellow`),
  ];
  if (h?.connection_state !== "CONNECTED") base.unshift(ev(0, "HostCnxFailedNoConnectionEvent", 40, null, `Cannot contact host ${name}: the host is not responding`));
  if (vc === "m01-vc01") return base.map((e) => ({ ...e, message: e.message.replace(/w01-dc01/g, "m01-dc01").replace(/w01-esx02/g, "m01-esx02") }));
  return base;
}

// ------------------------------------------------------------------ clusters (vim)

const clusterSettings = new Map(); // `${vc}/${cluster}`
const settingsOf = (vc, c) => {
  const k = `${vc}/${c}`;
  if (!clusterSettings.has(k)) {
    const row = inv[vc]?.clusters.find((x) => x.cluster === c);
    clusterSettings.set(k, { ha_enabled: !!row?.ha_enabled, drs_enabled: !!row?.drs_enabled, drs_behavior: c === "domain-c21" ? "partiallyAutomated" : "fullyAutomated" });
  }
  return clusterSettings.get(k);
};

const vmRef = (vc, id) => ({ id, name: inv[vc].vms.find((v) => v.vm === id)?.name ?? id });
const hostRef = (vc, id) => ({ id, name: hostRow(vc, id)?.name ?? id });
const drs = {
  "w01-vc01/domain-c20": {
    rules: [
      { key: 1, name: "web-keep-apart", kind: "anti-affinity", enabled: true, mandatory: false, in_compliance: true, vms: ["vm-201", "vm-202"], detail: null, vm_group: null, host_group: null, relation: null },
      { key: 2, name: "db-keep-apart", kind: "anti-affinity", enabled: true, mandatory: false, in_compliance: true, vms: ["vm-205", "vm-206"], detail: null, vm_group: null, host_group: null, relation: null },
      { key: 3, name: "app-tier-together", kind: "affinity", enabled: true, mandatory: false, in_compliance: false, vms: ["vm-203", "vm-204"], detail: null, vm_group: null, host_group: null, relation: null },
      { key: 4, name: "windows-on-licensed-hosts", kind: "vm-host", enabled: true, mandatory: true, in_compliance: true, vms: ["vm-207"], detail: "windows-vms must run on licensed-hosts", vm_group: "windows-vms", host_group: "licensed-hosts", relation: "must" },
      { key: 5, name: "build-agents-off-db-hosts", kind: "vm-host", enabled: false, mandatory: false, in_compliance: null, vms: ["vm-208"], detail: "build-agents should not run on db-hosts", vm_group: "build-agents", host_group: "db-hosts", relation: "should-not" },
    ],
    groups: [
      { name: "windows-vms", kind: "vm", members: ["vm-207"] },
      { name: "build-agents", kind: "vm", members: ["vm-208"] },
      { name: "licensed-hosts", kind: "host", members: ["host-23", "host-24"] },
      { name: "db-hosts", kind: "host", members: ["host-21", "host-22"] },
    ],
  },
  "w01-vc01/domain-c21": {
    rules: [{ key: 1, name: "ml-train-apart", kind: "anti-affinity", enabled: true, mandatory: false, in_compliance: true, vms: ["vm-209", "vm-210"], detail: null, vm_group: null, host_group: null, relation: null }],
    groups: [],
  },
};
const drsOf = (vc, c) => (drs[`${vc}/${c}`] ??= { rules: [], groups: [] });
const ruleOut = (vc, r) => ({ ...r, vms: r.vms.map((v) => vmRef(vc, v)) });
const groupOut = (vc, g) => ({ ...g, members: g.members.map((m) => (g.kind === "vm" ? vmRef(vc, m) : hostRef(vc, m))) });

// vSAN of each cluster.
const vsan = {
  "m01-vc01/domain-c10": { settings: { enabled: true, dedup: false, compression: true, encryption: false, performance_service: true, unmap: true }, ds: "datastore-20", uncommitted: 4.1 * TiB, warn: false },
  "w01-vc01/domain-c20": { settings: { enabled: true, dedup: false, compression: true, encryption: true, performance_service: true, unmap: false }, ds: "datastore-40", uncommitted: 9.6 * TiB, warn: true },
  "w01-vc01/domain-c21": { settings: { enabled: true, dedup: false, compression: true, encryption: false, performance_service: false, unmap: false }, ds: "datastore-41", uncommitted: 2.2 * TiB, warn: false },
};
function vsanHealth(vc, c) {
  const v = vsan[`${vc}/${c}`];
  const gpu = c === "domain-c21";
  const t = (id, name, health, description) => ({ id, name, health, description });
  const groups = [
    { id: "network", name: "Network", tests: [t("clusterpartition", "vSAN cluster partition", "green", "Checks whether the vSAN cluster is partitioned."), t("vsanvmknic", "All hosts have a vSAN vmknic configured", "green", ""), t("smallping", "vSAN: Basic (unicast) connectivity check", "green", ""), t("largeping", "vSAN: MTU check (ping with large packet size)", "green", ""), t("hostdisconnected", "Hosts disconnected from VC", gpu ? "red" : "green", gpu ? "w01-esx07.vcf.lab is not responding." : "")] },
    { id: "data", name: "Data", tests: [t("objecthealth", "vSAN object health", gpu ? "yellow" : "green", gpu ? "Some objects have reduced availability (absent components on w01-esx07)." : "")] },
    { id: "cluster", name: "Cluster", tests: [t("timedrift", "Time is synchronized across hosts and VC", "green", ""), t("advcfgsync", "Advanced vSAN configuration in sync", "green", ""), t("clomdliveness", "CLOMD liveness", "green", ""), t("upgradelowerhosts", "Disk format version", "green", "")] },
    { id: "capacity", name: "Capacity utilization", tests: [t("diskspace", "Storage space", v?.warn ? "yellow" : "green", v?.warn ? "Disk space usage is above 65 %." : ""), t("limits", "Cluster and host component utilization", "green", "")] },
    { id: "physicaldisks", name: "Physical disk", tests: [t("physdiskoverall", "Operation health", "green", ""), t("physdiskcapacity", "Disk capacity", "green", "")] },
    { id: "hcl", name: "Hardware compatibility", tests: [t("controllerdriver", "vSAN HCL DB up-to-date", "yellow", "The vSAN HCL database is older than 90 days."), t("controllerfirmware", "Controller firmware is VMware certified", "green", "")] },
  ].map((g) => ({ ...g, health: g.tests.some((x) => x.health === "red") ? "red" : g.tests.some((x) => x.health === "yellow") ? "yellow" : "green" }));
  // vSAN lists the groups with problems first.
  const rank = { red: 0, yellow: 1, green: 2 };
  groups.sort((a, b) => rank[a.health] - rank[b.health]);
  for (const g of groups) g.tests.sort((a, b) => rank[a.health] - rank[b.health]);
  const overall = groups.some((g) => g.health === "red") ? "red" : groups.some((g) => g.health === "yellow") ? "yellow" : "green";
  return { overall, description: overall === "red" ? "Some health checks report errors" : overall === "yellow" ? "Some health checks report warnings" : "All health checks passed", groups };
}

// vSphere Lifecycle Manager images (vSphere Automation `esx/settings/...`).
const BASE_IMAGES = [
  { display_name: "ESXi", display_version: "9.0.0.0", version: "9.0.0.0.24755229", release_date: "2025-06-17T00:00:00.000Z", kb: "https://knowledge.broadcom.com/", summary: "ESXi 9.0 GA" },
  { display_name: "ESXi", display_version: "9.0.1.0", version: "9.0.1.0.24957456", release_date: "2025-09-29T00:00:00.000Z", kb: "https://knowledge.broadcom.com/", summary: "ESXi 9.0.1" },
  { display_name: "ESXi", display_version: "9.0.2.0", version: "9.0.2.0.25148076", release_date: "2026-02-24T00:00:00.000Z", kb: "https://knowledge.broadcom.com/", summary: "ESXi 9.0.2" },
];
const comps = (gpu) => ({
  "bnxtnet": { version: "232.0.155.0-1OEM.900.0.0.24755229", details: { display_name: "Broadcom NetXtreme-E Network and ROCE/RDMA Drivers", vendor: "Broadcom" } },
  "Intel-icen": { version: "1.15.1.0-1OEM.900.0.0.24755229", details: { display_name: "Intel(R) ICE Network Driver", vendor: "Intel" } },
  "Dell-iSM": { version: "5.4.0.0-ESXi900.4512", details: { display_name: "Dell iDRAC Service Module", vendor: "Dell" } },
  "lsi-mr3": { version: "7.730.01.00-1OEM.900.0.0.24755229", details: { display_name: "Broadcom Native MegaRAID SAS driver", vendor: "Broadcom" } },
  ...(gpu ? { "nvd-gpu-mgmt-daemon": { version: "580.65.05-1OEM.900.0.0.24755229", details: { display_name: "NVIDIA AI Enterprise vGPU Manager", vendor: "NVIDIA" } } } : {}),
});
const drafts = {
  "m01-vc01/domain-c10": { 48: { metadata: { owner: "VSPHERE.LOCAL\\svc-lcm-automation", status: "VALID", creation_time: iso(60 * 24 * 3) } } },
};
const images = {
  "m01-vc01/domain-c10": { base: "9.0.1.0.24957456", gpu: false, compliance: "COMPLIANT" },
  "w01-vc01/domain-c20": { base: "9.0.1.0.24957456", gpu: false, compliance: "NON_COMPLIANT" },
  "w01-vc01/domain-c21": { base: "9.0.1.0.24957456", gpu: true, compliance: "UNAVAILABLE" },
};
function software(vc, c) {
  const im = images[`${vc}/${c}`];
  if (!im) return null;
  const b = BASE_IMAGES.find((x) => x.version === im.base);
  return {
    base_image: { version: b.version, details: { display_name: b.display_name, display_version: b.display_version, release_date: b.release_date } },
    add_on: { name: "DEL-ESXi", version: "900.A01", details: { display_name: "Dell Add-on for VMware ESXi 9.0", display_version: "900.A01", vendor: "Dell Inc." } },
    components: comps(im.gpu),
  };
}
function compliance(vc, c) {
  const im = images[`${vc}/${c}`];
  const hosts = inv[vc].hosts.filter((h) => h.cluster === c).map((h) => h.host);
  if (im.compliance === "COMPLIANT") return { status: "COMPLIANT", impact: "NO_IMPACT", scan_time: iso(60 * 7), compliant_hosts: hosts, non_compliant_hosts: [], incompatible_hosts: [], unavailable_hosts: [], notifications: {} };
  if (im.compliance === "NON_COMPLIANT")
    return {
      status: "NON_COMPLIANT",
      impact: "MAINTENANCE_MODE_REQUIRED",
      scan_time: iso(60 * 3 + 12),
      compliant_hosts: hosts.filter((h) => h !== "host-24"),
      non_compliant_hosts: ["host-24"],
      incompatible_hosts: [],
      unavailable_hosts: [],
      notifications: {
        warnings: [{ message: { default_message: "Host w01-esx04.vcf.lab has component Broadcom NetXtreme-E Network and ROCE/RDMA Drivers 230.0.170.0 installed; the image has 232.0.155.0." }, resolution: { default_message: "Remediate the host." } }],
      },
    };
  return {
    status: "NON_COMPLIANT",
    impact: "MAINTENANCE_MODE_REQUIRED",
    scan_time: iso(60 * 26),
    compliant_hosts: ["host-25", "host-26"],
    non_compliant_hosts: [],
    incompatible_hosts: [],
    unavailable_hosts: ["host-27"],
    notifications: { errors: [{ message: { default_message: "Host w01-esx07.vcf.lab is not responding: its compliance could not be checked." } }] },
  };
}

// ------------------------------------------------------------------ resource pools (REST)

const alloc = (reservation, limit, level, shares, expandable = true) => ({ reservation, expandable_reservation: expandable, limit, shares: level === "CUSTOM" ? { level, shares } : { level, ...(shares ? { shares } : {}) } });
export const resourcePools = {
  "m01-vc01": [{ resource_pool: "resgroup-8", name: "Resources", cluster: "domain-c10", parent: null }],
  "w01-vc01": [
    { resource_pool: "resgroup-9", name: "Resources", cluster: "domain-c20", parent: null },
    { resource_pool: "resgroup-301", name: "rp-production", cluster: "domain-c20", parent: "resgroup-9", cpu: alloc(40000, -1, "HIGH", 8000), mem: alloc(262144, -1, "HIGH", 327680) },
    { resource_pool: "resgroup-302", name: "rp-databases", cluster: "domain-c20", parent: "resgroup-301", cpu: alloc(20000, -1, "CUSTOM", 12000), mem: alloc(131072, -1, "NORMAL", 163840, false) },
    { resource_pool: "resgroup-303", name: "rp-test", cluster: "domain-c20", parent: "resgroup-9", cpu: alloc(0, 20000, "LOW", 2000), mem: alloc(0, 65536, "LOW", 81920) },
    { resource_pool: "resgroup-304", name: "rp-build", cluster: "domain-c20", parent: "resgroup-9", cpu: alloc(0, -1, "NORMAL", 4000), mem: alloc(0, -1, "NORMAL", 163840) },
    { resource_pool: "resgroup-10", name: "Resources", cluster: "domain-c21", parent: null },
    { resource_pool: "resgroup-311", name: "rp-ml-training", cluster: "domain-c21", parent: "resgroup-10", cpu: alloc(60000, -1, "HIGH", 8000), mem: alloc(524288, -1, "HIGH", 327680) },
  ],
};
function poolInfo(vc, p) {
  const children = resourcePools[vc].filter((x) => x.parent === p.resource_pool).map((x) => x.resource_pool);
  const hosts = inv[vc].hosts.filter((h) => h.cluster === p.cluster && h.connection_state === "CONNECTED").length;
  const cpu = p.cpu ?? alloc(hosts * 64 * 2600, hosts * 64 * 2600, "NORMAL", 4000, false);
  const mem = p.mem ?? alloc(hosts * 1000000, hosts * 1000000, "NORMAL", 163840, false);
  return { name: p.name, resource_pools: children, cpu_allocation: cpu, memory_allocation: mem };
}

// ------------------------------------------------------------------ datastore clusters (vim)

export const pods = {
  "m01-vc01": [],
  "w01-vc01": [{ id: "group-p401", name: "w01-dsc-nfs01", datacenter: "datacenter-2", datastores: ["datastore-42"], sdrs: { enabled: true, automation: "manual", space_threshold: 80, interval_minutes: 480 } }],
};
const podOut = (vc, p) => {
  const ds = inv[vc].datastores.filter((d) => p.datastores.includes(d.datastore));
  return { ...p, capacity: Math.round(ds.reduce((a, d) => a + d.capacity, 0)), free: Math.round(ds.reduce((a, d) => a + d.free_space, 0)) };
};

// ------------------------------------------------------------------ routes

export default (r, { fail }) => {
  const known = (vc) => vcs.includes(vc);

  // Network pools (/platform/vcf/network-pools) come from 13-admin-network-security.mjs.

  // Commission / decommission hosts: SDDC Manager answers a task.
  r.post("/platform/vcf/hosts", () => ({ __status: 202, body: sddcTask("Commissioning host(s) to VMware Cloud Foundation", "HOST_COMMISSION") }));
  r.del("/platform/vcf/hosts", () => ({ __status: 202, body: sddcTask("Decommissioning host(s) from VMware Cloud Foundation", "HOST_DECOMMISSION") }));

  // Validations.
  r.post("/platform/vcf/clusters/validations", ({ body }) => ({ __status: 202, body: startValidation("cluster", body) }));
  r.get("/platform/vcf/clusters/validations/:id", ({ params }) => getValidation(params.id) ?? fail(404, "Validation not found"));
  r.post("/platform/vcf/clusters/:id/validations", ({ body }) => ({ __status: 202, body: startValidation("update", body) }));
  r.get("/platform/vcf/clusters/:id/validations/:vid", ({ params }) => getValidation(params.vid) ?? fail(404, "Validation not found"));
  r.post("/platform/vcf-ops/domains/validations", ({ body }) => ({ __status: 202, body: startValidation("domain", body) }));
  r.get("/platform/vcf/domains/validations/:id", ({ params }) => getValidation(params.id) ?? fail(404, "Validation not found"));
  r.post("/platform/vcf-ops/domains", () => ({ __status: 202, body: sddcTask("Creating workload domain", "DOMAIN_CREATE") }));
  r.post("/platform/vcf/clusters", () => ({ __status: 202, body: sddcTask("Adding cluster to domain", "CLUSTER_CREATE") }));
  r.patch("/platform/vcf/clusters/:id", ({ body }) => (body?.markForDeletion ? { __status: 200, body: {} } : { __status: 202, body: sddcTask("Updating cluster", "CLUSTER_UPDATE") }));
  r.del("/platform/vcf/clusters/:id", () => ({ __status: 202, body: sddcTask("Deleting cluster", "CLUSTER_DELETE") }));
  r.patch("/platform/vcf/domains/:id", () => ({ __status: 200, body: {} }));
  r.del("/platform/vcf/domains/:id", () => ({ __status: 202, body: sddcTask("Deleting workload domain", "DOMAIN_DELETE") }));

  // vim: hosts.
  r.get("/platform/vim/:vc/hosts/maintenance", ({ params }) =>
    known(params.vc) ? inv[params.vc].hosts.filter((h) => h.connection_state === "CONNECTED").map((h) => ({ host: h.host, maintenance: maintenance.get(`${params.vc}/${h.host}`) ?? false })).sort((a, b) => a.host.localeCompare(b.host)) : fail(404, "unknown vCenter"),
  );
  r.post("/platform/vim/:vc/hosts/:host/maintenance", ({ params, body }) => {
    maintenance.set(`${params.vc}/${params.host}`, !!body?.enter);
    return task();
  });
  r.post("/platform/vim/:vc/hosts/:host/power", () => task());
  r.get("/platform/vim/:vc/hosts/:host/details", ({ params }) => details(params.vc, params.host) ?? fail(404, "host not found"));
  r.post("/platform/vim/:vc/hosts/:host/services/:key", ({ params, body }) => {
    const s = servicesOf(params.vc, params.host).find((x) => x.key === params.key);
    if (!s) return fail(404, "service not found");
    if (body?.action === "start" || body?.action === "restart") s.running = true;
    if (body?.action === "stop") s.running = false;
    if (body?.policy) s.policy = body.policy;
    return undefined;
  });
  r.get("/platform/vim/:vc/hosts/:host/networking", ({ params }) => {
    const { _cl, ...n } = networking(params.vc, params.host);
    return n;
  });
  for (const m of ["post", "put", "del"]) {
    r[m]("/platform/vim/:vc/hosts/:host/vswitches", () => undefined);
    r[m]("/platform/vim/:vc/hosts/:host/vswitches/:name", () => undefined);
    r[m]("/platform/vim/:vc/hosts/:host/portgroups", () => undefined);
    r[m]("/platform/vim/:vc/hosts/:host/portgroups/:name", () => undefined);
    r[m]("/platform/vim/:vc/hosts/:host/vmknics", () => undefined);
    r[m]("/platform/vim/:vc/hosts/:host/vmknics/:dev", () => undefined);
    r[m]("/platform/vim/:vc/hosts/:host/vmknics/:dev/services", () => undefined);
  }
  r.get("/platform/vim/:vc/hosts/:host/storage", ({ params }) => storage(params.vc, params.host));
  r.post("/platform/vim/:vc/hosts/:host/storage/rescan", () => undefined);
  r.get("/platform/vim/:vc/hosts/:host/storage/free-disks", () => freeDisks);
  r.post("/platform/vim/:vc/hosts/:host/datastores/vmfs", () => ({ id: nextId("datastore") }));
  r.post("/platform/vim/:vc/hosts/:host/datastores/nfs", () => ({ id: nextId("datastore") }));
  r.del("/platform/vim/:vc/hosts/:host/datastores/:id", () => undefined);
  r.get("/platform/vim/:vc/hosts/:host/pci-devices", ({ params }) => pci(params.vc, params.host));
  r.put("/platform/vim/:vc/hosts/:host/pci-devices/:id/passthrough", ({ params, body }) => {
    const d = pci(params.vc, params.host).find((x) => x.id === params.id);
    if (!d) return fail(404, "device not found");
    if (typeof body?.enabled === "boolean") d.enabled = body.enabled;
    if (d.sriov && typeof body?.virtual_functions === "number") Object.assign(d.sriov, { requested: body.virtual_functions, enabled: body.virtual_functions > 0 });
    return undefined;
  });
  r.get("/platform/vim/:vc/perf/HostSystem/:id", ({ params }) => perf(params.vc, "HostSystem", params.id));
  r.get("/platform/vim/:vc/events/HostSystem/:id", ({ params }) => hostEvents(params.vc, params.id));
  // REST: connect / disconnect a host.
  r.post("/platform/vsphere/:vc/vcenter/host/:host", () => undefined);

  // vim: clusters.
  r.get("/platform/vim/:vc/clusters/:c/settings", ({ params }) => settingsOf(params.vc, params.c));
  r.post("/platform/vim/:vc/clusters/:c/settings", ({ params, body }) => {
    Object.assign(settingsOf(params.vc, params.c), body);
    const row = inv[params.vc]?.clusters.find((x) => x.cluster === params.c);
    if (row) Object.assign(row, { ha_enabled: !!body?.ha_enabled, drs_enabled: !!body?.drs_enabled });
    return task();
  });
  r.get("/platform/vim/:vc/clusters/:c/rules", ({ params }) => drsOf(params.vc, params.c).rules.map((x) => ruleOut(params.vc, x)));
  r.get("/platform/vim/:vc/clusters/:c/groups", ({ params }) => drsOf(params.vc, params.c).groups.map((x) => groupOut(params.vc, x)));
  r.post("/platform/vim/:vc/clusters/:c/rules", ({ params, body }) => {
    const d = drsOf(params.vc, params.c);
    const key = Math.max(0, ...d.rules.map((x) => x.key)) + 1;
    const vmh = body?.kind === "vm-host";
    d.rules.push({ key, name: body?.name, kind: body?.kind, enabled: body?.enabled ?? true, mandatory: vmh && body?.relation?.startsWith("must"), in_compliance: true, vms: vmh ? (d.groups.find((g) => g.name === body.vm_group)?.members ?? []) : (body?.vms ?? []), detail: vmh ? `${body.vm_group} ${body.relation.replace("-", " ")} run on ${body.host_group}` : null, vm_group: vmh ? body.vm_group : null, host_group: vmh ? body.host_group : null, relation: vmh ? body.relation : null });
    return task();
  });
  r.post("/platform/vim/:vc/clusters/:c/rules/:key", ({ params, body }) => {
    const x = drsOf(params.vc, params.c).rules.find((y) => y.key === +params.key);
    if (x) Object.assign(x, { name: body?.name ?? x.name, enabled: body?.enabled ?? x.enabled, ...(body?.vms?.length ? { vms: body.vms } : {}) });
    return task();
  });
  r.del("/platform/vim/:vc/clusters/:c/rules/:key", ({ params }) => {
    const d = drsOf(params.vc, params.c);
    d.rules = d.rules.filter((y) => y.key !== +params.key);
    return task();
  });
  r.post("/platform/vim/:vc/clusters/:c/groups", ({ params, body }) => {
    drsOf(params.vc, params.c).groups.push({ name: body?.name, kind: body?.kind, members: body?.members ?? [] });
    return task();
  });
  r.post("/platform/vim/:vc/clusters/:c/groups/:name", ({ params, body }) => {
    const g = drsOf(params.vc, params.c).groups.find((y) => y.name === params.name);
    if (g && body?.members) g.members = body.members;
    return task();
  });
  r.del("/platform/vim/:vc/clusters/:c/groups/:name", ({ params }) => {
    const d = drsOf(params.vc, params.c);
    d.groups = d.groups.filter((y) => y.name !== params.name);
    return task();
  });
  r.get("/platform/vim/:vc/clusters/:c/vsan/settings", ({ params }) => vsan[`${params.vc}/${params.c}`]?.settings ?? { enabled: false, dedup: false, compression: false, encryption: false, performance_service: false, unmap: false });
  r.put("/platform/vim/:vc/clusters/:c/vsan/settings", ({ params, body }) => {
    const v = vsan[`${params.vc}/${params.c}`];
    if (v) Object.assign(v.settings, body);
    return task();
  });
  r.get("/platform/vim/:vc/clusters/:c/vsan/space", ({ params }) => {
    const v = vsan[`${params.vc}/${params.c}`];
    const d = inv[params.vc].datastores.find((x) => x.datastore === v?.ds);
    return d ? { total: Math.round(d.capacity), free: Math.round(d.free_space), uncommitted: Math.round(v.uncommitted) } : fail(404, "vSAN is not on");
  });
  r.get("/platform/vim/:vc/clusters/:c/vsan/health", ({ params }) => vsanHealth(params.vc, params.c));
  r.post("/platform/vim/:vc/datacenters", () => ({ id: nextId("datacenter") }));
  r.del("/platform/vim/:vc/datacenters/:dc", () => task());
  r.post("/platform/vim/:vc/datacenters/:dc/clusters", () => ({ id: nextId("domain-c") }));
  r.del("/platform/vim/:vc/clusters/:c", () => task());

  // vSphere Lifecycle Manager (REST).
  r.get("/platform/vsphere/:vc/esx/settings/clusters/:c/enablement/software", ({ params }) => ({ enabled: !!images[`${params.vc}/${params.c}`] }));
  r.put("/platform/vsphere/:vc/esx/settings/clusters/:c/enablement/software", () => `${++seq}:com.vmware.esx.settings.clusters.enablement.software`);
  r.get("/platform/vsphere/:vc/esx/settings/clusters/:c/software", ({ params }) => software(params.vc, params.c) ?? fail(404, "The cluster is not managed with an image"));
  r.post("/platform/vsphere/:vc/esx/settings/clusters/:c/software", () => `${++seq}:com.vmware.esx.settings.clusters.software`);
  r.get("/platform/vsphere/:vc/esx/settings/clusters/:c/software/compliance", ({ params }) => compliance(params.vc, params.c));
  // A draft another tool left behind on the management cluster (the list nests its details in `metadata`).
  r.get("/platform/vsphere/:vc/esx/settings/clusters/:c/software/drafts", ({ params }) => drafts[`${params.vc}/${params.c}`] ?? {});
  r.post("/platform/vsphere/:vc/esx/settings/clusters/:c/software/drafts", () => String(++seq));
  r.post("/platform/vsphere/:vc/esx/settings/clusters/:c/software/drafts/:d", () => `${++seq}:com.vmware.esx.settings.clusters.software.drafts`);
  r.del("/platform/vsphere/:vc/esx/settings/clusters/:c/software/drafts/:d", ({ params }) => void delete drafts[`${params.vc}/${params.c}`]?.[params.d]);
  r.put("/platform/vsphere/:vc/esx/settings/clusters/:c/software/drafts/:d/software/base-image", () => undefined);
  r.del("/platform/vsphere/:vc/esx/settings/clusters/:c/software/drafts/:d/software/components/:name", () => undefined);
  r.get("/platform/vsphere/:vc/esx/settings/depot-content/base-images", () => BASE_IMAGES);
  r.get("/platform/vsphere/:vc/cis/tasks/:id", ({ params }) => ({ status: "SUCCEEDED", description: { default_message: params.id }, progress: { total: 100, completed: 100 } }));

  // Resource pools (REST).
  r.get("/platform/vsphere/:vc/vcenter/resource-pool", ({ params, query }) => {
    if (!known(params.vc)) return fail(404, "unknown vCenter");
    let rows = resourcePools[params.vc];
    const cl = query.getAll("clusters").flatMap((v) => v.split(","));
    if (cl.length) rows = rows.filter((p) => cl.includes(p.cluster));
    const names = query.getAll("names");
    if (names.length) rows = rows.filter((p) => names.includes(p.name));
    const parents = query.getAll("parent_resource_pools");
    if (parents.length) rows = rows.filter((p) => parents.includes(p.parent));
    return rows.map((p) => ({ resource_pool: p.resource_pool, name: p.name }));
  });
  r.get("/platform/vsphere/:vc/vcenter/resource-pool/:id", ({ params }) => {
    const p = resourcePools[params.vc]?.find((x) => x.resource_pool === params.id);
    return p ? poolInfo(params.vc, p) : fail(404, "resource pool not found");
  });
  r.post("/platform/vsphere/:vc/vcenter/resource-pool", ({ params, body }) => {
    const parent = resourcePools[params.vc]?.find((x) => x.resource_pool === body?.parent);
    if (!parent) return fail(400, "parent not found");
    const id = nextId("resgroup");
    resourcePools[params.vc].push({ resource_pool: id, name: body.name, cluster: parent.cluster, parent: parent.resource_pool, cpu: alloc(0, -1, "NORMAL", 4000), mem: alloc(0, -1, "NORMAL", 163840) });
    return id;
  });
  r.patch("/platform/vsphere/:vc/vcenter/resource-pool/:id", ({ params, body }) => {
    const p = resourcePools[params.vc]?.find((x) => x.resource_pool === params.id);
    if (!p) return fail(404, "resource pool not found");
    if (body?.name) p.name = body.name;
    if (body?.cpu_allocation) p.cpu = body.cpu_allocation;
    if (body?.memory_allocation) p.mem = body.memory_allocation;
    return undefined;
  });
  r.del("/platform/vsphere/:vc/vcenter/resource-pool/:id", ({ params }) => {
    const list = resourcePools[params.vc];
    const p = list?.find((x) => x.resource_pool === params.id);
    if (!p) return fail(404, "resource pool not found");
    for (const c of list.filter((x) => x.parent === p.resource_pool)) c.parent = p.parent;
    list.splice(list.indexOf(p), 1);
    return undefined;
  });

  // Datastore clusters (vim).
  r.get("/platform/vim/:vc/datastore-clusters", ({ params }) => (known(params.vc) ? pods[params.vc].map((p) => podOut(params.vc, p)) : fail(404, "unknown vCenter")));
  r.post("/platform/vim/:vc/datastore-clusters", ({ params, body }) => {
    const id = nextId("group-p");
    pods[params.vc].push({ id, name: body?.name, datacenter: body?.datacenter, datastores: body?.datastores ?? [], sdrs: body?.sdrs ?? { enabled: true, automation: "manual", space_threshold: 80, interval_minutes: 480 } });
    return { id, tasks: [task().task] };
  });
  r.put("/platform/vim/:vc/datastore-clusters/:id/sdrs", ({ params, body }) => {
    const p = pods[params.vc]?.find((x) => x.id === params.id);
    if (p) p.sdrs = { ...p.sdrs, ...body };
    return task();
  });
  r.post("/platform/vim/:vc/datastore-clusters/:id/datastores", ({ params, body }) => {
    const p = pods[params.vc]?.find((x) => x.id === params.id);
    if (p) p.datastores.push(...(body?.datastores ?? []));
    return task();
  });
  r.del("/platform/vim/:vc/datastore-clusters/:id/datastores/:ds", ({ params }) => {
    const p = pods[params.vc]?.find((x) => x.id === params.id);
    if (p) p.datastores = p.datastores.filter((d) => d !== params.ds);
    return task();
  });
  r.del("/platform/vim/:vc/datastore-clusters/:id", ({ params }) => {
    pods[params.vc] = pods[params.vc].filter((x) => x.id !== params.id);
    return task();
  });
};
