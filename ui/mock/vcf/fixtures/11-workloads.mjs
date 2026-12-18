// Workloads 05–11: content libraries and templates, customization specs, VM folders, tags and
// custom attributes, datastores and storage policies, VM networks (port groups), snapshots and
// scheduled tasks, alarms, alarm definitions and recent vCenter tasks.
//
// Shapes follow crates/clients/vsphere (vim.rs …) for /platform/vim/<vc>/… and the vSphere
// Automation REST API for /platform/vsphere/<vc>/….
import { findVm, inv, iso } from "../data.mjs";

const vcs = ["m01-vc01", "w01-vc01"];
const vmName = (vc, id) => findVm(vc, id)?.name ?? id;
let seq = 9000;
const nextId = (p) => `${p}-${++seq}`;

// ---------------------------------------------------------------- vim tasks
// Every change answers {task}; /tasks/<id> reports it finished.
const tasks = new Map();
export const startTask = (vc, description = null) => {
  const task = nextId("task");
  tasks.set(`${vc}/${task}`, { task, state: "success", progress: 100, error: null, description });
  return { __status: 202, body: { task } };
};

// ---------------------------------------------------------------- alarms (AlarmState)
const alarm = (key, alarm, alarm_name, entity_type, entity, entity_name, status, minutesAgo, acknowledged_by = null) => ({
  key, alarm, alarm_name, entity_type, entity, entity_name, status, time: iso(minutesAgo), acknowledged: !!acknowledged_by, acknowledged_by,
});
export const alarms = {
  "m01-vc01": [
    alarm("alarm-11.host-13", "alarm-11", "Host memory usage", "HostSystem", "host-13", "m01-esx03.vcf.lab", "yellow", 95),
    alarm("alarm-120.vm-107", "alarm-120", "Virtual machine memory usage", "VirtualMachine", "vm-107", "vcf-ops01", "yellow", 60 * 7, "VSPHERE.LOCAL\\Administrator"),
    alarm("alarm-310.domain-c10", "alarm-310", "vSAN health alarm 'Network latency check'", "ClusterComputeResource", "domain-c10", "m01-cl01", "yellow", 60 * 30),
  ],
  "w01-vc01": [
    alarm("alarm-3.host-27", "alarm-3", "Host connection and power state", "HostSystem", "host-27", "w01-esx07.vcf.lab", "red", 60 * 5 + 12),
    alarm("alarm-8.datastore-42", "alarm-8", "Datastore usage on disk", "Datastore", "datastore-42", "w01-nfs-iso", "yellow", 60 * 26),
    alarm("alarm-120.vm-205", "alarm-120", "Virtual machine memory usage", "VirtualMachine", "vm-205", "db-01", "red", 18),
    alarm("alarm-121.vm-209", "alarm-121", "Virtual machine CPU usage", "VirtualMachine", "vm-209", "ml-train-01", "yellow", 42),
    alarm("alarm-14.domain-c21", "alarm-14", "Insufficient vSphere HA failover resources", "ClusterComputeResource", "domain-c21", "w01-cl02-gpu", "red", 60 * 5),
    alarm("alarm-1001.vm-212", "alarm-1001", "Snapshot older than 7 days", "VirtualMachine", "vm-212", "old-test-vm", "yellow", 60 * 24 * 3, "VSPHERE.LOCAL\\ops-oncall"),
    alarm("alarm-62.dvportgroup-53", "alarm-62", "vSphere Distributed Switch VLAN trunked status", "DistributedVirtualPortgroup", "dvportgroup-53", "app-vlan-210", "gray", 60 * 52),
  ],
};

// ---------------------------------------------------------------- recent tasks (RecentTask)
const rt = (vc, n, name, description_id, entity_type, entity, entity_name, state, minutesAgo, durMin, user, extra = {}) => ({
  task: `task-${n}`, name, description_id, entity_type, entity, entity_name, state,
  progress: state === "running" ? extra.progress ?? 40 : null,
  error: extra.error ?? null, user,
  queue_time: iso(minutesAgo), start_time: iso(minutesAgo - 0.05),
  complete_time: state === "success" || state === "error" ? iso(minutesAgo - durMin) : null,
});
const ADMIN = "VSPHERE.LOCAL\\Administrator";
export const recentTasks = {
  "m01-vc01": [
    rt("m01-vc01", 801, "CreateSnapshot_Task", "VirtualMachine.createSnapshot", "VirtualMachine", "vm-102", "sddc-manager", "success", 34, 0.4, "VSPHERE.LOCAL\\svc-sddc-manager"),
    rt("m01-vc01", 802, "RemoveSnapshot_Task", "VirtualMachine.removeSnapshot", "VirtualMachine", "vm-102", "sddc-manager", "success", 12, 1.1, "VSPHERE.LOCAL\\svc-sddc-manager"),
    rt("m01-vc01", 803, "RefreshDatastoreStorageInfo", "Datastore.refreshStorageInfo", "Datastore", "datastore-20", "m01-cl01-ds-vsan01", "success", 6, 0.1, "com.vmware.vsan.health"),
  ],
  "w01-vc01": [
    rt("w01-vc01", 1201, "CloneVM_Task", "VirtualMachine.clone", "VirtualMachine", "vm-901", "tmpl-ubuntu-2404-golden", "running", 3, 0, ADMIN, { progress: 62 }),
    rt("w01-vc01", 1202, "RelocateVM_Task", "VirtualMachine.relocate", "VirtualMachine", "vm-204", "app-02", "running", 1.5, 0, "VSPHERE.LOCAL\\ops-oncall", { progress: 18 }),
    rt("w01-vc01", 1203, "PowerOnVM_Task", "VirtualMachine.powerOn", "VirtualMachine", "vm-211", "monitoring-01", "success", 9, 0.05, ADMIN),
    rt("w01-vc01", 1204, "ReconfigVM_Task", "VirtualMachine.reconfigure", "VirtualMachine", "vm-203", "app-01", "success", 14, 0.2, ADMIN),
    rt("w01-vc01", 1205, "PowerOnVM_Task", "VirtualMachine.powerOn", "VirtualMachine", "vm-206", "db-02", "error", 21, 0.1, "VSPHERE.LOCAL\\ops-oncall", { error: "The operation is not allowed in the current state of the host." }),
    rt("w01-vc01", 1206, "CreateSnapshot_Task", "VirtualMachine.createSnapshot", "VirtualMachine", "vm-205", "db-01", "success", 26, 0.9, "VSPHERE.LOCAL\\svc-backup"),
    rt("w01-vc01", 1207, "RemoveSnapshot_Task", "VirtualMachine.removeSnapshot", "VirtualMachine", "vm-205", "db-01", "success", 18, 2.3, "VSPHERE.LOCAL\\svc-backup"),
    rt("w01-vc01", 1208, "ReconnectHost_Task", "HostSystem.reconnect", "HostSystem", "host-27", "w01-esx07.vcf.lab", "error", 40, 1.0, ADMIN, { error: "Cannot contact the specified host (w01-esx07.vcf.lab). The host may not be available on the network, a network configuration problem may exist, or the management services on this host may not be responding." }),
    rt("w01-vc01", 1209, "MarkAsTemplate", "VirtualMachine.markAsTemplate", "VirtualMachine", "vm-902", "tmpl-rhel-94-golden", "success", 48, 0.02, ADMIN),
  ],
};

// ---------------------------------------------------------------- alarm definitions (AlarmDefinition)
const def = (id, name, description, kind, targets, extra = {}) => ({
  id, name, description, enabled: extra.enabled ?? true, system: extra.system ?? true, kind, targets,
  email: extra.email ?? [], modified: extra.modified ?? iso(60 * 24 * 210), modified_by: extra.modified_by ?? null,
});
const builtInDefs = () => [
  def("alarm-3", "Host connection and power state", "Default alarm to monitor host connection and power state", "state", ["HostSystem"]),
  def("alarm-8", "Datastore usage on disk", "Default alarm to monitor datastore disk usage", "metric", ["Datastore"], { email: ["storage-team@vcf.lab"], system: true, modified: iso(60 * 24 * 40), modified_by: "VSPHERE.LOCAL\\Administrator" }),
  def("alarm-11", "Host memory usage", "Default alarm to monitor host memory usage", "metric", ["HostSystem"]),
  def("alarm-14", "Insufficient vSphere HA failover resources", "Default alarm to alert when there are insufficient cluster resources for vSphere HA to guarantee failover", "event", ["ClusterComputeResource"]),
  def("alarm-62", "vSphere Distributed Switch VLAN trunked status", "Default alarm to monitor changes in vSphere Distributed Switch VLAN trunked status", "event", ["DistributedVirtualSwitch"], { enabled: false, modified: iso(60 * 24 * 95), modified_by: "VSPHERE.LOCAL\\Administrator" }),
  def("alarm-120", "Virtual machine memory usage", "Default alarm to monitor virtual machine memory usage", "metric", ["VirtualMachine"]),
  def("alarm-121", "Virtual machine CPU usage", "Default alarm to monitor virtual machine CPU usage", "metric", ["VirtualMachine"]),
  def("alarm-130", "Virtual machine error", "Default alarm to monitor virtual machine error and warning events", "event", ["VirtualMachine"]),
  def("alarm-310", "vSAN health alarm 'Network latency check'", "vSAN health alarm for network latency check", "event", ["ClusterComputeResource"]),
  def("alarm-401", "Host hardware sensor status", "Default alarm to monitor changes to hardware sensor status of a host", "mixed", ["HostSystem"]),
];
export const alarmDefs = {
  "m01-vc01": builtInDefs(),
  "w01-vc01": [
    ...builtInDefs(),
    def("alarm-1001", "Snapshot older than 7 days", "Snapshots kept longer than a week grow and slow the VM down", "event", ["VirtualMachine"], { system: false, email: ["vm-ops@vcf.lab"], modified: iso(60 * 24 * 12), modified_by: "VSPHERE.LOCAL\\ops-oncall" }),
    def("alarm-1002", "GPU hosts memory above 85 %", "Usage alarm for the w01-cl02-gpu hosts", "metric", ["HostSystem"], { system: false, email: ["ml-platform@vcf.lab", "vm-ops@vcf.lab"], modified: iso(60 * 24 * 3), modified_by: "VSPHERE.LOCAL\\Administrator" }),
  ],
};

// ---------------------------------------------------------------- content libraries (vCenter REST)
const LIB = {
  w01: "9a3f6b1e-4d2c-4f7a-9b8e-1c2d3e4f5a61",
  w01iso: "6c1d2e3f-7a8b-4c9d-8e0f-2a3b4c5d6e72",
  w01sub: "3e4f5a6b-1c2d-4e3f-9a0b-5c6d7e8f9a83",
  m01: "1b2c3d4e-5f6a-4b7c-8d9e-0f1a2b3c4d94",
};
export const libraries = {
  "w01-vc01": [
    { id: LIB.w01, name: "w01-content-library", description: "Golden VM templates and appliances for the w01 workload domain", type: "LOCAL", creation_time: iso(60 * 24 * 300), last_modified_time: iso(60 * 24 * 2), storage_backings: [{ type: "DATASTORE", datastore_id: "datastore-40" }] },
    { id: LIB.w01iso, name: "iso-library", description: "Installer ISO images", type: "LOCAL", creation_time: iso(60 * 24 * 280), storage_backings: [{ type: "DATASTORE", datastore_id: "datastore-42" }] },
    { id: LIB.w01sub, name: "vendor-appliances", description: "Subscribed from the central publishing library", type: "SUBSCRIBED", creation_time: iso(60 * 24 * 120), last_sync_time: iso(60 * 6), storage_backings: [{ type: "DATASTORE", datastore_id: "datastore-41" }], subscription_info: { subscription_url: "https://content.vcf.lab/cls/vcsp/lib/4f1c9a2e/lib.json", automatic_sync_enabled: true, on_demand: true } },
  ],
  "m01-vc01": [
    { id: LIB.m01, name: "m01-content-library", description: "Management domain appliances", type: "LOCAL", creation_time: iso(60 * 24 * 320), storage_backings: [{ type: "DATASTORE", datastore_id: "datastore-20" }] },
  ],
};
const GB = 1e9;
const item = (id, library_id, name, type, sizeGB, description, daysAgo) => ({
  id, library_id, name, type, size: Math.round(sizeGB * GB), description, creation_time: iso(60 * 24 * (daysAgo + 30)), last_modified_time: iso(60 * 24 * daysAgo),
  content_version: "2", metadata_version: "1", cached: true,
});
export const libraryItems = {
  "w01-vc01": [
    item("0c1a7e52-6b2d-4c3e-8f4a-11aa22bb3301", LIB.w01, "ubuntu-24.04-golden", "vm-template", 6.8, "Ubuntu 24.04 LTS, VMware Tools, cloud-init, CIS level 1", 2),
    item("0c1a7e52-6b2d-4c3e-8f4a-11aa22bb3302", LIB.w01, "rhel-9.4-golden", "vm-template", 8.2, "RHEL 9.4 with the Red Hat Insights client disabled", 9),
    item("0c1a7e52-6b2d-4c3e-8f4a-11aa22bb3303", LIB.w01, "win2022-std-golden", "vm-template", 21.4, "Windows Server 2022 Standard, sysprep-ready, patched monthly", 16),
    item("0c1a7e52-6b2d-4c3e-8f4a-11aa22bb3304", LIB.w01, "haproxy-2.9-appliance", "ovf", 1.6, "Load balancer appliance", 44),
    item("0c1a7e52-6b2d-4c3e-8f4a-11aa22bb3305", LIB.w01iso, "ubuntu-24.04.1-live-server-amd64", "iso", 2.7, "", 60),
    item("0c1a7e52-6b2d-4c3e-8f4a-11aa22bb3306", LIB.w01iso, "rhel-9.4-x86_64-dvd", "iso", 10.4, "", 75),
    item("0c1a7e52-6b2d-4c3e-8f4a-11aa22bb3307", LIB.w01iso, "windows-server-2022-eval", "iso", 5.3, "Evaluation media", 90),
    item("0c1a7e52-6b2d-4c3e-8f4a-11aa22bb3308", LIB.w01sub, "photon-5.0-hw15", "ovf", 0.9, "Photon OS 5.0 minimal", 6),
  ],
  "m01-vc01": [
    item("0c1a7e52-6b2d-4c3e-8f4a-11aa22bb3401", LIB.m01, "vcf-ops-cloud-proxy", "ovf", 3.1, "VCF Operations cloud proxy appliance", 30),
  ],
};
const imports = new Map();

// ---------------------------------------------------------------- vCenter VM templates (VmTemplate)
export const vmTemplates = {
  "w01-vc01": [
    { vm: "vm-901", name: "tmpl-ubuntu-2404-golden", guest: "Ubuntu Linux (64-bit)", cpu: 2, memory_mb: 4096, notes: "Built by Packer 2026-12-14", folder: "group-v306" },
    { vm: "vm-902", name: "tmpl-rhel-94-golden", guest: "Red Hat Enterprise Linux 9 (64-bit)", cpu: 2, memory_mb: 4096, notes: "Built by Packer 2026-12-09", folder: "group-v306" },
    { vm: "vm-903", name: "tmpl-win2022-std", guest: "Microsoft Windows Server 2022 (64-bit)", cpu: 4, memory_mb: 8192, notes: "Sysprep-ready, December patches", folder: "group-v306" },
  ],
  "m01-vc01": [
    { vm: "vm-950", name: "tmpl-photon-5-mgmt", guest: "VMware Photon OS (64-bit)", cpu: 2, memory_mb: 2048, notes: "", folder: "group-v3" },
  ],
};

// ---------------------------------------------------------------- customization specs (vCenter REST)
const linuxSpec = (hostname, domain, tz, dns, suffixes, nics) => ({
  configuration_spec: { linux_config: { hostname, domain, time_zone: tz, script_text: null } },
  global_DNS_settings: { dns_servers: dns, dns_suffix_list: suffixes },
  interfaces: nics,
});
const DHCP = { adapter: { ipv4: { type: "DHCP" } } };
export const specs = {
  "w01-vc01": [
    { name: "linux-web-dhcp", description: "Web tier VMs: DHCP, name from the VM", os_type: "LINUX", last_modified: iso(60 * 24 * 21),
      spec: linuxSpec({ type: "VIRTUAL_MACHINE" }, "apps.vcf.lab", "Europe/Amsterdam", ["172.16.11.4", "172.16.11.5"], ["apps.vcf.lab", "vcf.lab"], [DHCP]) },
    { name: "linux-app-static", description: "App tier VMs on app-vlan-210 with a fixed address", os_type: "LINUX", last_modified: iso(60 * 24 * 8),
      spec: linuxSpec({ type: "PREFIX", prefix: "app-" }, "apps.vcf.lab", "UTC", ["172.16.11.4", "172.16.11.5"], ["apps.vcf.lab"], [{ adapter: { ipv4: { type: "STATIC", ip_address: "10.21.0.50", prefix: 24, gateways: ["10.21.0.1"] } } }]) },
    { name: "win2022-domain-join", description: "Windows Server 2022: join vcf.lab, sysprep", os_type: "WINDOWS", last_modified: iso(60 * 24 * 33),
      spec: { configuration_spec: { windows_config: { reboot: "REBOOT", sysprep: { user_data: { computer_name: { type: "VIRTUAL_MACHINE" }, full_name: "IT", organization: "VCF Lab", product_key: "(hidden)" }, domain: { type: "DOMAIN", domain: "corp.vcf.lab", domain_username: "svc-domainjoin@corp.vcf.lab", domain_password: "(hidden)" }, gui_unattended: { auto_logon: false, auto_logon_count: 1, password: "(hidden)", time_zone: 110 } } } }, global_DNS_settings: { dns_servers: ["172.16.11.4"], dns_suffix_list: ["corp.vcf.lab"] }, interfaces: [DHCP] } },
    { name: "linux-db-static", description: "Database VMs on db-vlan-220", os_type: "LINUX", last_modified: iso(60 * 24 * 64),
      spec: linuxSpec({ type: "FIXED", fixed_name: "db-03" }, "data.vcf.lab", "UTC", ["172.16.11.4"], ["data.vcf.lab"], [{ adapter: { ipv4: { type: "STATIC", ip_address: "10.22.0.13", prefix: 24, gateways: ["10.22.0.1"] } } }]) },
  ],
  "m01-vc01": [
    { name: "mgmt-linux-default", description: "Management helper VMs", os_type: "LINUX", last_modified: iso(60 * 24 * 150),
      spec: linuxSpec({ type: "VIRTUAL_MACHINE" }, "vcf.lab", "UTC", ["172.16.11.4", "172.16.11.5"], ["vcf.lab"], [DHCP]) },
  ],
};

// ---------------------------------------------------------------- VM folders (FolderInfo)
const fld = (folder, name, parent, vms, folders, other = 0) => ({ folder, name, parent, vms, folders, other });
export const folders = {
  "w01-vc01": [
    fld("group-v4", "vm", null, 0, 4),
    fld("group-v310", "Production", "group-v4", 0, 3),
    fld("group-v301", "web", "group-v310", 2, 0),
    fld("group-v302", "app", "group-v310", 2, 0),
    fld("group-v303", "databases", "group-v310", 2, 0),
    fld("group-v304", "Shared services", "group-v4", 4, 0),
    fld("group-v305", "ML platform", "group-v4", 2, 0),
    fld("group-v306", "Templates", "group-v4", 3, 0),
    fld("group-v307", "Archive", "group-v4", 0, 0),
  ],
  "m01-vc01": [
    fld("group-v3", "vm", null, 1, 2),
    fld("group-v101", "Management VMs", "group-v3", 7, 0),
    fld("group-v102", "vCLS", "group-v3", 3, 0),
  ],
};

// ---------------------------------------------------------------- tags (cis/tagging)
const CAT = (n) => `urn:vmomi:InventoryServiceCategory:7d1e${n}a2c-5b3f-4e8d-9c1a-2b3c4d5e6f70:GLOBAL`;
const TAG = (n) => `urn:vmomi:InventoryServiceTag:4a2b${n}c3d-6e7f-4a8b-9c0d-1e2f3a4b5c6d:GLOBAL`;
const tagSet = (vcPrefix) => ({
  categories: [
    { id: CAT(vcPrefix + "01"), name: "Environment", description: "Where the VM is in its life cycle", cardinality: "SINGLE", associable_types: ["VirtualMachine"], used_by: [] },
    { id: CAT(vcPrefix + "02"), name: "Owner", description: "Team responsible for the VM", cardinality: "MULTIPLE", associable_types: ["VirtualMachine"], used_by: [] },
    { id: CAT(vcPrefix + "03"), name: "Backup policy", description: "Read by the backup tool to select VMs", cardinality: "SINGLE", associable_types: ["VirtualMachine"], used_by: [] },
    { id: CAT(vcPrefix + "04"), name: "Application", description: "", cardinality: "MULTIPLE", associable_types: [], used_by: [] },
  ],
  tags: [
    ["01", "Production", "01", "Customer-facing workloads"],
    ["02", "Staging", "01", ""],
    ["03", "Test", "01", "May be powered off at night"],
    ["04", "team-web", "02", "Web platform team"],
    ["05", "team-data", "02", "Data team"],
    ["06", "team-ml", "02", "ML platform team"],
    ["07", "backup-daily", "03", "Daily at 01:00, kept 14 days"],
    ["08", "backup-weekly", "03", "Sundays, kept 8 weeks"],
    ["09", "no-backup", "03", "Rebuilt from templates, not backed up"],
    ["10", "web-shop", "04", ""],
    ["11", "analytics", "04", ""],
  ].map(([n, name, c, description]) => ({ id: TAG(vcPrefix + n), name, category_id: CAT(vcPrefix + c), description, used_by: [] })),
});
export const tagging = { "w01-vc01": tagSet("1"), "m01-vc01": tagSet("2") };
// Keep m01 small: environment / backup only.
tagging["m01-vc01"].tags = tagging["m01-vc01"].tags.filter((t) => ["Production", "backup-daily", "backup-weekly"].includes(t.name));
tagging["m01-vc01"].categories = tagging["m01-vc01"].categories.filter((c) => ["Environment", "Backup policy"].includes(c.name));
const tagByName = (vc, n) => tagging[vc].tags.find((t) => t.name === n)?.id;
export const attached = new Map(); // `${vc}/${vm}` -> [tag ids]
for (const [vm, names] of Object.entries({
  "vm-201": ["Production", "team-web", "backup-daily", "web-shop"],
  "vm-202": ["Production", "team-web", "backup-daily", "web-shop"],
  "vm-203": ["Production", "team-web", "backup-daily", "web-shop"],
  "vm-204": ["Production", "team-web", "backup-daily", "web-shop"],
  "vm-205": ["Production", "team-data", "backup-daily", "analytics"],
  "vm-206": ["Staging", "team-data", "backup-weekly"],
  "vm-209": ["Production", "team-ml", "no-backup"],
  "vm-210": ["Production", "team-ml", "no-backup"],
  "vm-212": ["Test"],
})) attached.set(`w01-vc01/${vm}`, names.map((n) => tagByName("w01-vc01", n)));

// ---------------------------------------------------------------- custom attributes
export const customFields = {
  "w01-vc01": [
    { key: 101, name: "Owner", object_type: "VirtualMachine" },
    { key: 102, name: "Cost center", object_type: "VirtualMachine" },
    { key: 103, name: "Change ticket", object_type: "" },
    { key: 104, name: "Rack location", object_type: "HostSystem" },
  ],
  "m01-vc01": [
    { key: 101, name: "Owner", object_type: "VirtualMachine" },
  ],
};
export const customValues = new Map([
  ["w01-vc01/vm-201", [{ key: 101, value: "web-platform@vcf.lab" }, { key: 102, value: "CC-4410" }]],
  ["w01-vc01/vm-205", [{ key: 101, value: "data-team@vcf.lab" }, { key: 102, value: "CC-4720" }, { key: 103, value: "CHG-20871" }]],
  ["w01-vc01/vm-206", [{ key: 101, value: "data-team@vcf.lab" }, { key: 102, value: "CC-4720" }]],
]);

// ---------------------------------------------------------------- storage policies
const VSAN_DEFAULT = "aa6d5a82-1c88-45da-85d3-3d74b91a5bad";
const vsanRules = (ftt, raid, stripes = 1, osr = 0, force = false) => [
  { namespace: "VSAN", id: "hostFailuresToTolerate", value: String(ftt) },
  { namespace: "VSAN", id: "replicaPreference", value: raid === "erasure" ? "RAID-5/6 (Erasure Coding) - Capacity" : "RAID-1 (Mirroring) - Performance" },
  { namespace: "VSAN", id: "stripeWidth", value: String(stripes) },
  { namespace: "VSAN", id: "proportionalCapacity", value: String(osr) },
  { namespace: "VSAN", id: "forceProvisioning", value: String(force) },
];
const pol = (id, name, description, system, rule_sets, vsan = null) => ({ id, name, description, system, category: "REQUIREMENT", rule_sets, vsan });
const basePolicies = (dsName) => [
  pol(VSAN_DEFAULT, "vSAN Default Storage Policy", "Storage policy used as default for vSAN datastores", true, [{ name: "VSAN", rules: vsanRules(1, "mirroring") }], { failures_to_tolerate: 1, raid: "mirroring", stripe_width: 1, space_reservation: 0, force_provisioning: false }),
  pol("4d5f673c-536f-11e6-beb8-9e71128cae77", "VM Encryption Policy", "Sample storage policy for VMware's VM and virtual disk encryption", true, [{ name: "Host based services", rules: [{ namespace: "com.vmware.storageprofile.dataservice", id: "ad5a249d-cbc2-43af-9366-694d7664fa52", value: "ad5a249d-cbc2-43af-9366-694d7664fa52" }] }]),
  pol("f4e5bade-15a2-4805-bf8e-52318c4ce443", "VVol No Requirements Policy", "Allow Virtual Volumes datastores to use their default placement for the VMs", true, []),
  pol("c4a7a3f1-1a7e-4b0c-9b3e-6f7e8d9c0a11", `${dsName} Storage Policy`, `Management Storage policy used for VMC and VCF on ${dsName}`, true, [{ name: "VSAN", rules: vsanRules(1, "mirroring", 1, 0, false) }], { failures_to_tolerate: 1, raid: "mirroring", stripe_width: 1, space_reservation: 0, force_provisioning: false }),
];
export const policies = {
  "w01-vc01": [
    ...basePolicies("w01-cl01-ds-vsan01"),
    pol("8b1e2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d41", "vSAN ESA RAID-5", "General workloads: 1 failure, erasure coding", false, [{ name: "VSAN", rules: vsanRules(1, "erasure") }], { failures_to_tolerate: 1, raid: "erasure", stripe_width: 1, space_reservation: 0, force_provisioning: false }),
    pol("8b1e2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d42", "Gold - FTT2 RAID-6", "Databases: survives 2 host failures", false, [{ name: "VSAN", rules: vsanRules(2, "erasure", 1, 100) }], { failures_to_tolerate: 2, raid: "erasure", stripe_width: 1, space_reservation: 100, force_provisioning: false }),
    pol("8b1e2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d43", "Scratch - no redundancy", "Build agents and ML scratch disks only", false, [{ name: "VSAN", rules: vsanRules(0, "mirroring", 2) }], { failures_to_tolerate: 0, raid: "mirroring", stripe_width: 2, space_reservation: 0, force_provisioning: true }),
  ],
  "m01-vc01": basePolicies("m01-cl01-ds-vsan01"),
};

// ---------------------------------------------------------------- distributed switches and port groups
const pg = (id, name, sw, vlan, vms, ports = 8, extra = {}) => ({ id, name, switch: sw, uplink: false, vlan, ports, binding: "earlyBinding", description: "", vms, ...extra });
const SW_W = { id: "dvs-45", name: "w01-cl01-vds01" };
const SW_M = { id: "dvs-25", name: "m01-cl01-vds01" };
export const portGroups = {
  "w01-vc01": {
    switches: [SW_W],
    port_groups: [
      pg("dvportgroup-50", "w01-cl01-vds01-pg-vm-mgmt", SW_W, { mode: "vlan", id: 1611 }, 1, 32),
      pg("dvportgroup-51", "w01-cl01-vds01-pg-vmotion", SW_W, { mode: "vlan", id: 1612 }, 0, 32),
      pg("dvportgroup-52", "w01-cl01-vds01-pg-vsan", SW_W, { mode: "vlan", id: 1613 }, 0, 32),
      pg("dvportgroup-53", "app-vlan-210", SW_W, { mode: "vlan", id: 210 }, 4, 16, { description: "Application tier" }),
      pg("dvportgroup-54", "db-vlan-220", SW_W, { mode: "vlan", id: 220 }, 2, 8, { description: "Database tier" }),
      pg("dvportgroup-46", "w01-cl01-vds01-DVUplinks-46", SW_W, { mode: "trunk", ranges: [{ start: 0, end: 4094 }] }, 0, 14, { uplink: true }),
    ],
  },
  "m01-vc01": {
    switches: [SW_M],
    port_groups: [
      pg("dvportgroup-30", "m01-cl01-vds01-pg-vm-mgmt", SW_M, { mode: "vlan", id: 1611 }, 7, 32),
      pg("dvportgroup-31", "m01-cl01-vds01-pg-esx-mgmt", SW_M, { mode: "vlan", id: 1610 }, 0, 32),
      pg("dvportgroup-32", "m01-cl01-vds01-pg-vmotion", SW_M, { mode: "vlan", id: 1612 }, 0, 32),
      pg("dvportgroup-33", "m01-cl01-vds01-pg-vsan", SW_M, { mode: "vlan", id: 1613 }, 0, 32),
      pg("dvportgroup-26", "m01-cl01-vds01-DVUplinks-26", SW_M, { mode: "trunk", ranges: [{ start: 0, end: 4094 }] }, 0, 8, { uplink: true }),
    ],
  },
};

// ---------------------------------------------------------------- snapshot report (VmSnapshotSummary)
const days = (d) => iso(60 * 24 * d);
export const snapshotReport = {
  "w01-vc01": [
    { vm: "vm-212", name: "old-test-vm", count: 1, oldest: days(96), newest: days(96) },
    { vm: "vm-205", name: "db-01", count: 2, oldest: days(41), newest: days(12) },
    { vm: "vm-203", name: "app-01", count: 3, oldest: days(9), newest: days(1.2) },
    { vm: "vm-208", name: "build-agent-01", count: 1, oldest: days(4.6), newest: days(4.6) },
    { vm: "vm-209", name: "ml-train-01", count: 1, oldest: days(0.4), newest: days(0.4) },
  ],
  "m01-vc01": [
    { vm: "vm-102", name: "sddc-manager", count: 1, oldest: days(14), newest: days(14) },
  ],
};

// ---------------------------------------------------------------- scheduled tasks (ScheduledTask)
const st = (task, name, action, schedule, extra = {}) => ({
  task, name, description: extra.description ?? "", enabled: extra.enabled ?? true, action, snapshot: extra.snapshot ?? null, schedule,
  state: extra.state ?? "success", error: extra.error ?? null, next_run: extra.next_run ?? null, prev_run: extra.prev_run ?? null,
  modified_by: extra.modified_by ?? "VSPHERE.LOCAL\\Administrator",
});
const ahead = (h) => iso(-60 * h);
const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
/** Next and previous run of a daily / weekly / monthly schedule (UTC), as vCenter reports them. */
function runs(s) {
  const now = Date.now();
  const at = (d, h, m) => Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), h, m);
  const hits = [];
  for (let i = -21; i <= 21; i++) {
    const d = new Date(now + i * 86_400_000);
    if (s.kind === "daily" || (s.kind === "weekly" && s.days.includes(DAYS[d.getUTCDay()]))) hits.push(at(d, s.hour, s.minute));
  }
  const next = hits.find((t) => t > now);
  const prev = hits.filter((t) => t <= now).pop();
  return { next_run: new Date(next).toISOString(), prev_run: prev ? new Date(prev).toISOString() : null };
}
const monthly = () => {
  const d = new Date();
  return { next_run: new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1, 3, 0)).toISOString(), prev_run: new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1, 3, 0)).toISOString() };
};
export const scheduled = new Map([
  ["w01-vc01/vm-208", [
    st("schedule-301", "Morning power on", "power_on", { kind: "weekly", hour: 5, minute: 30, interval: 1, days: ["monday", "tuesday", "wednesday", "thursday", "friday"] }, runs({ kind: "weekly", hour: 5, minute: 30, days: ["monday", "tuesday", "wednesday", "thursday", "friday"] })),
    st("schedule-302", "Nightly shutdown", "shutdown", { kind: "daily", hour: 19, minute: 0, interval: 1 }, { description: "Build agents are not needed at night", ...runs({ kind: "daily", hour: 19, minute: 0 }), state: "error", error: "Cannot complete operation because VMware Tools is not running in this virtual machine." }),
    st("schedule-303", "Weekly snapshot", "snapshot", { kind: "weekly", hour: 1, minute: 0, interval: 1, days: ["sunday"] }, { snapshot: { name: "build-agent-01 weekly", description: "", memory: false, quiesce: true }, ...runs({ kind: "weekly", hour: 1, minute: 0, days: ["sunday"] }) }),
    st("schedule-304", "Monthly restart", "reboot", { kind: "other", description: "Monthly, day 1 at 03:00" }, { ...monthly(), modified_by: "VSPHERE.LOCAL\\ops-oncall" }),
    st("schedule-305", "Power off before migration", "power_off", { kind: "once", run_at: new Date(Math.ceil((Date.now() + 3 * 86_400_000) / 86_400_000) * 86_400_000 + 7 * 3_600_000).toISOString() }, { enabled: false, state: "scheduled" }),
  ]],
  ["w01-vc01/vm-205", [
    st("schedule-311", "Snapshot before patch day", "snapshot", { kind: "weekly", hour: 20, minute: 0, interval: 2, days: ["saturday"] }, { snapshot: { name: "db-01 pre-patch", description: "Taken by schedule", memory: false, quiesce: true }, ...runs({ kind: "weekly", hour: 20, minute: 0, days: ["saturday"] }) }),
  ]],
]);

// ---------------------------------------------------------------- datastore browser
const f = (name, kind, size, daysAgo) => ({ name, kind, size, modified: daysAgo == null ? null : days(daysAgo) });
const vmFiles = (vm, diskGB) => [
  f(`${vm}.vmx`, "config", 4210, 1), f(`${vm}.nvram`, "nvram", 270840, 1), f(`${vm}.vmdk`, "disk", Math.round(diskGB * GB), 0.1),
  f(`${vm}-000001.vmdk`, "snapshot", Math.round(3.2 * GB), 9), f("vmware.log", "log", 412330, 0.1), f("vmware-1.log", "log", 1048210, 12),
];
const dsRoot = {
  "datastore-42": [f("iso", "folder", null, 60), f("isos-archive", "folder", null, 400), f("old-test-vm", "folder", null, 96), f("README.txt", "file", 812, 300)],
  "datastore-42/iso": [f("ubuntu-24.04.1-live-server-amd64.iso", "iso", 2.7 * GB, 60), f("rhel-9.4-x86_64-dvd.iso", "iso", 10.4 * GB, 75), f("SW_DVD9_Win_Server_STD_CORE_2022.iso", "iso", 5.3 * GB, 90), f("VMware-tools-windows-12.5.0.iso", "iso", 0.12 * GB, 30), f("virtio-win-0.1.262.iso", "iso", 0.71 * GB, 14)],
  "datastore-42/old-test-vm": vmFiles("old-test-vm", 16).map((x) => ({ ...x, modified: days(96) })),
};
const browse = (vc, ds, path) => {
  const key = path ? `${ds}/${path}` : ds;
  if (dsRoot[key]) return dsRoot[key];
  if (!path) {
    const vms = (inv[vc]?.vms ?? []).filter((v) => (ds === "datastore-41" ? v.name.startsWith("ml-") : ds === "datastore-40" ? !v.name.startsWith("ml-") : ds === "datastore-20"));
    return [f(".sdd.sf", "folder", null, 400), ...vms.map((v) => f(v.name, "folder", null, 30)), f("vsan-iscsi", "folder", null, 400)];
  }
  const vm = path.split("/")[0];
  return vmFiles(vm, 40);
};

export default (r, { fail }) => {
  const known = (vc) => vcs.includes(vc);
  const vcOr404 = (vc, v) => (known(vc) ? v : fail(404, "unknown vCenter"));

  // ---- tasks, alarms, recent tasks
  r.get("/platform/vim/:vc/tasks/:task", ({ params }) =>
    tasks.get(`${params.vc}/${params.task}`) ?? { task: params.task, state: "success", progress: 100, error: null, description: null });
  r.get("/platform/vim/:vc/alarms", ({ params }) => vcOr404(params.vc, alarms[params.vc]));
  r.post("/platform/vim/:vc/alarms/acknowledge", ({ params, body }) => {
    const a = alarms[params.vc]?.find((x) => x.alarm === body?.alarm && x.entity === body?.entity);
    if (!a) return fail(404, "alarm not found");
    a.acknowledged = true;
    a.acknowledged_by = "VSPHERE.LOCAL\\Administrator";
    return undefined;
  });
  r.get("/platform/vim/:vc/recent-tasks", ({ params }) => vcOr404(params.vc, recentTasks[params.vc]));

  // ---- alarm definitions
  r.get("/platform/vim/:vc/alarm-definitions", ({ params }) => vcOr404(params.vc, alarmDefs[params.vc]));
  r.post("/platform/vim/:vc/alarm-definitions", ({ params, body }) => {
    const id = nextId("alarm");
    alarmDefs[params.vc].push(def(id, body.name, body.description ?? "", "metric", [body.target], { system: false, email: body.email ?? [], modified: iso(0), modified_by: "VSPHERE.LOCAL\\Administrator" }));
    return { __status: 201, body: { id } };
  });
  r.put("/platform/vim/:vc/alarm-definitions/:id", ({ params, body }) => {
    const a = alarmDefs[params.vc]?.find((x) => x.id === params.id);
    if (!a) return fail(404, "alarm definition not found");
    Object.assign(a, { name: body.name, description: body.description, enabled: body.enabled, modified: iso(0), modified_by: "VSPHERE.LOCAL\\Administrator" });
    return undefined;
  });
  r.del("/platform/vim/:vc/alarm-definitions/:id", ({ params }) => {
    const l = alarmDefs[params.vc];
    const i = l?.findIndex((x) => x.id === params.id) ?? -1;
    if (i < 0) return fail(404, "alarm definition not found");
    if (l[i].system) return fail(400, "built-in alarms can be turned off, not removed");
    l.splice(i, 1);
    return undefined;
  });

  // ---- content libraries
  r.get("/platform/vsphere/:vc/content/library", ({ params }) => vcOr404(params.vc, libraries[params.vc].map((l) => l.id)));
  r.get("/platform/vsphere/:vc/content/library/item", ({ params, query }) => {
    const lib = query.get("library_id");
    return (libraryItems[params.vc] ?? []).filter((i) => !lib || i.library_id === lib).map((i) => i.id);
  });
  r.get("/platform/vsphere/:vc/content/library/item/:id", ({ params }) => libraryItems[params.vc]?.find((i) => i.id === params.id) ?? fail(404, "item not found"));
  r.patch("/platform/vsphere/:vc/content/library/item/:id", ({ params, body }) => {
    const i = libraryItems[params.vc]?.find((x) => x.id === params.id);
    if (!i) return fail(404, "item not found");
    Object.assign(i, body, { last_modified_time: iso(0) });
    return undefined;
  });
  r.del("/platform/vsphere/:vc/content/library/item/:id", ({ params }) => {
    libraryItems[params.vc] = (libraryItems[params.vc] ?? []).filter((x) => x.id !== params.id);
    return undefined;
  });
  r.get("/platform/vsphere/:vc/content/library/:id", ({ params }) => libraries[params.vc]?.find((l) => l.id === params.id) ?? fail(404, "library not found"));
  r.post("/platform/vsphere/:vc/content/local-library", ({ params, body }) => {
    const id = crypto.randomUUID();
    libraries[params.vc].push({ id, name: body.name, description: body.description, type: "LOCAL", creation_time: iso(0), storage_backings: body.storage_backings });
    return { __status: 201, body: id };
  });
  r.patch("/platform/vsphere/:vc/content/local-library/:id", ({ params, body }) => {
    const l = libraries[params.vc]?.find((x) => x.id === params.id);
    if (!l) return fail(404, "library not found");
    Object.assign(l, body);
    return undefined;
  });
  r.del("/platform/vsphere/:vc/content/local-library/:id", ({ params }) => {
    libraries[params.vc] = libraries[params.vc].filter((x) => x.id !== params.id);
    libraryItems[params.vc] = (libraryItems[params.vc] ?? []).filter((x) => x.library_id !== params.id);
    return undefined;
  });
  r.post("/platform/vsphere/:vc/content/subscribed-library/:id", ({ params }) => {
    const l = libraries[params.vc]?.find((x) => x.id === params.id);
    if (l) l.last_sync_time = iso(0);
    return undefined;
  });

  // ---- library imports and uploads (ImportStarted / ImportStatus)
  const startImport = (vc, body, upload) => {
    const item = crypto.randomUUID();
    const session = crypto.randomUUID();
    const type = /\.iso$/i.test(body.url ?? body.file ?? "") ? "iso" : "ovf";
    imports.set(session, { vc, item, session, upload, polls: 0, type, name: body.name, library: body.library, description: body.description ?? "", url: body.url ?? "" });
    return { __status: 201, body: { item, session } };
  };
  r.post("/platform/vim/:vc/library/imports", ({ params, body }) => startImport(params.vc, body, false));
  r.put("/platform/vim/:vc/library/uploads", ({ params, query }) =>
    startImport(params.vc, { library: query.get("library"), name: query.get("name"), file: query.get("file"), description: query.get("description") }, true));
  r.get("/platform/vim/:vc/library/imports/:session", ({ params }) => {
    const i = imports.get(params.session);
    if (!i) return fail(404, "import session not found");
    // A link containing "broken" fails; the others download slowly (the screenshot catches them half-way).
    if (/broken/.test(i.url)) return { session: i.session, item: i.item, state: "ERROR", progress: null, error: "Failed to transfer the file: HTTP 404 Not Found from repo.vcf.lab" };
    i.polls++;
    const progress = Math.min(100, 23 + i.polls * 4);
    if (progress >= 100 || i.upload) {
      if (!libraryItems[i.vc].some((x) => x.id === i.item)) libraryItems[i.vc].push(item(i.item, i.library, i.name, i.type, 1.2, i.description, 0));
      return { session: i.session, item: i.item, state: i.upload && i.polls < 3 ? "ACTIVE" : "DONE", progress: 100, error: null };
    }
    return { session: i.session, item: i.item, state: "ACTIVE", progress, error: null };
  });
  r.del("/platform/vim/:vc/library/imports/:session", ({ params }) => {
    imports.delete(params.session);
    return undefined;
  });

  // ---- vCenter VM templates
  r.get("/platform/vim/:vc/templates", ({ params }) => vcOr404(params.vc, vmTemplates[params.vc]));
  r.del("/platform/vim/:vc/templates/:vm", ({ params }) => {
    vmTemplates[params.vc] = vmTemplates[params.vc].filter((t) => t.vm !== params.vm);
    return startTask(params.vc, "Delete template");
  });
  r.post("/platform/vim/:vc/templates/:vm/deploy", ({ params }) => startTask(params.vc, "Deploy template"));
  r.post("/platform/vim/:vc/templates/:vm/convert", ({ params }) => {
    vmTemplates[params.vc] = vmTemplates[params.vc].filter((t) => t.vm !== params.vm);
    return undefined;
  });

  // ---- customization specs
  r.get("/platform/vsphere/:vc/vcenter/guest/customization-specs", ({ params }) =>
    vcOr404(params.vc, specs[params.vc].map(({ name, description, os_type, last_modified }) => ({ name, description, os_type, last_modified }))));
  r.get("/platform/vsphere/:vc/vcenter/guest/customization-specs/:name", ({ params }) => {
    const s = specs[params.vc]?.find((x) => x.name === params.name);
    return s ? { name: s.name, description: s.description, last_modified: s.last_modified, spec: s.spec } : fail(404, `customization spec ${params.name} not found`);
  });
  r.del("/platform/vsphere/:vc/vcenter/guest/customization-specs/:name", ({ params }) => {
    specs[params.vc] = specs[params.vc].filter((x) => x.name !== params.name);
    return undefined;
  });
  r.post("/platform/vim/:vc/customization-specs/:name/:op", ({ params, body }) => {
    const s = specs[params.vc]?.find((x) => x.name === params.name);
    if (!s) return fail(404, "spec not found");
    if (params.op === "duplicate") specs[params.vc].push({ ...structuredClone(s), name: body.new_name, last_modified: iso(0) });
    else s.name = body.new_name;
    return undefined;
  });
  r.post("/platform/vsphere-spec-import/:vc", ({ params, body }) => {
    const m = /<name>([^<]+)<\/name>/.exec(body?.item ?? "") ?? /"name"\s*:\s*"([^"]+)"/.exec(body?.item ?? "");
    const name = body?.name ?? m?.[1] ?? "imported-spec";
    const spec = { name, description: "Imported from file", os_type: "LINUX", last_modified: iso(0), spec: linuxSpec({ type: "VIRTUAL_MACHINE" }, "vcf.lab", "UTC", ["172.16.11.4"], ["vcf.lab"], [DHCP]) };
    if (body?.name) {
      specs[params.vc].push(spec);
      return { __status: 201, body: { name } };
    }
    return { name, description: spec.description, spec: spec.spec };
  });

  // ---- VM folders
  r.get("/platform/vim/:vc/folders", ({ params }) => vcOr404(params.vc, folders[params.vc]));
  r.post("/platform/vim/:vc/folders", ({ params, body }) => {
    const folder = nextId("group-v");
    folders[params.vc].push(fld(folder, body.name, body.parent, 0, 0));
    const p = folders[params.vc].find((x) => x.folder === body.parent);
    if (p) p.folders++;
    return { __status: 201, body: { folder } };
  });
  r.post("/platform/vim/:vc/folders/:folder/rename", ({ params, body }) => {
    const x = folders[params.vc]?.find((y) => y.folder === params.folder);
    if (x) x.name = body.name;
    return startTask(params.vc, "Rename folder");
  });
  r.post("/platform/vim/:vc/folders/:folder/move", ({ params }) => startTask(params.vc, "Move into folder"));
  r.del("/platform/vim/:vc/folders/:folder", ({ params }) => {
    const x = folders[params.vc]?.find((y) => y.folder === params.folder);
    folders[params.vc] = folders[params.vc].filter((y) => y !== x);
    const p = x && folders[params.vc].find((y) => y.folder === x.parent);
    if (p) p.folders--;
    return startTask(params.vc, "Delete folder");
  });
  // REST folder list (placement pickers); a fixture loaded earlier may already answer it.
  r.get("/platform/vsphere/:vc/vcenter/folder", ({ params, query }) => {
    const t = query.get("type") ?? query.get("filter.type");
    if (t && t !== "VIRTUAL_MACHINE") return [];
    return (folders[params.vc] ?? []).map((x) => ({ folder: x.folder, name: x.name, type: "VIRTUAL_MACHINE" }));
  });

  // ---- tags
  const tg = (vc) => tagging[vc];
  r.get("/platform/vsphere/:vc/cis/tagging/category", ({ params }) => vcOr404(params.vc, tg(params.vc).categories.map((c) => c.id)));
  r.get("/platform/vsphere/:vc/cis/tagging/tag", ({ params }) => vcOr404(params.vc, tg(params.vc).tags.map((t) => t.id)));
  r.get("/platform/vsphere/:vc/cis/tagging/category/:id", ({ params }) => tg(params.vc).categories.find((c) => c.id === params.id) ?? fail(404, "category not found"));
  r.get("/platform/vsphere/:vc/cis/tagging/tag/:id", ({ params }) => tg(params.vc).tags.find((t) => t.id === params.id) ?? fail(404, "tag not found"));
  r.post("/platform/vsphere/:vc/cis/tagging/category", ({ params, body }) => {
    const id = `urn:vmomi:InventoryServiceCategory:${crypto.randomUUID()}:GLOBAL`;
    tg(params.vc).categories.push({ id, name: body.name, description: body.description ?? "", cardinality: body.cardinality, associable_types: body.associable_types ?? [], used_by: [] });
    return { __status: 201, body: id };
  });
  r.post("/platform/vsphere/:vc/cis/tagging/tag", ({ params, body }) => {
    const id = `urn:vmomi:InventoryServiceTag:${crypto.randomUUID()}:GLOBAL`;
    tg(params.vc).tags.push({ id, name: body.name, description: body.description ?? "", category_id: body.category_id, used_by: [] });
    return { __status: 201, body: id };
  });
  r.patch("/platform/vsphere/:vc/cis/tagging/:kind/:id", ({ params, body }) => {
    const l = params.kind === "tag" ? tg(params.vc).tags : tg(params.vc).categories;
    const x = l.find((y) => y.id === params.id);
    if (!x) return fail(404, "not found");
    Object.assign(x, body);
    return undefined;
  });
  r.del("/platform/vsphere/:vc/cis/tagging/:kind/:id", ({ params }) => {
    const t = tg(params.vc);
    if (params.kind === "tag") t.tags = t.tags.filter((x) => x.id !== params.id);
    else {
      t.categories = t.categories.filter((x) => x.id !== params.id);
      t.tags = t.tags.filter((x) => x.category_id !== params.id);
    }
    return undefined;
  });
  r.post("/platform/vsphere/:vc/cis/tagging/tag-association", ({ params, query, body }) => {
    if (query.get("action") !== "list-attached-tags") return fail(400, "unsupported action");
    return attached.get(`${params.vc}/${body?.object_id?.id}`) ?? [];
  });
  r.post("/platform/vsphere/:vc/cis/tagging/tag-association/:tag", ({ params, query, body }) => {
    const key = `${params.vc}/${body?.object_id?.id}`;
    let l = attached.get(key) ?? [];
    if (query.get("action") === "attach") {
      const t = tg(params.vc).tags.find((x) => x.id === params.tag);
      const cat = tg(params.vc).categories.find((c) => c.id === t?.category_id);
      if (cat?.cardinality === "SINGLE") l = l.filter((id) => tg(params.vc).tags.find((x) => x.id === id)?.category_id !== cat.id);
      l = [...new Set([...l, params.tag])];
    } else if (query.get("action") === "detach") l = l.filter((id) => id !== params.tag);
    attached.set(key, l);
    return undefined;
  });

  // ---- custom attributes (VM values: a VM-detail fixture loaded earlier may answer them first)
  r.get("/platform/vim/:vc/custom-fields", ({ params }) => vcOr404(params.vc, customFields[params.vc]));
  r.post("/platform/vim/:vc/custom-fields", ({ params, body }) => {
    const l = customFields[params.vc];
    const field = { key: Math.max(100, ...l.map((x) => x.key)) + 1, name: body.name, object_type: body.object_type ?? "" };
    l.push(field);
    return { __status: 201, body: field };
  });
  r.post("/platform/vim/:vc/custom-fields/:key", ({ params, body }) => {
    const x = customFields[params.vc]?.find((y) => String(y.key) === params.key);
    if (x) x.name = body.name;
    return undefined;
  });
  r.del("/platform/vim/:vc/custom-fields/:key", ({ params }) => {
    customFields[params.vc] = customFields[params.vc].filter((y) => String(y.key) !== params.key);
    return undefined;
  });
  r.get("/platform/vim/:vc/vms/:vm/custom-values", ({ params }) => customValues.get(`${params.vc}/${params.vm}`) ?? []);
  r.post("/platform/vim/:vc/vms/:vm/custom-values/:key", ({ params, body }) => {
    const k = `${params.vc}/${params.vm}`;
    const l = (customValues.get(k) ?? []).filter((v) => String(v.key) !== params.key);
    if (body?.value) l.push({ key: Number(params.key), value: body.value });
    customValues.set(k, l);
    return undefined;
  });

  // ---- datastores: browse, folders, delete, rename
  r.get("/platform/vim/:vc/datastores/:ds/files", ({ params, query }) => {
    const d = inv[params.vc]?.datastores.find((x) => x.datastore === params.ds);
    if (!d) return fail(404, "datastore not found");
    const path = query.get("path") ?? "";
    return { datastore_name: d.name, path, files: browse(params.vc, params.ds, path) };
  });
  r.del("/platform/vim/:vc/datastores/:ds/files", ({ params }) => startTask(params.vc, "Delete datastore file"));
  r.post("/platform/vim/:vc/datastores/:ds/folders", ({ params, body }) => {
    const parts = String(body?.path ?? "").split("/");
    const name = parts.pop();
    const parent = parts.length ? `${params.ds}/${parts.join("/")}` : params.ds;
    if (dsRoot[parent]) dsRoot[parent].push(f(name, "folder", null, 0));
    return undefined;
  });
  r.post("/platform/vim/:vc/rename/:ty/:id", ({ params, body }) => {
    if (params.ty === "Datastore") {
      const d = inv[params.vc]?.datastores.find((x) => x.datastore === params.id);
      if (d) d.name = body.name;
    }
    return startTask(params.vc, `Rename ${params.ty}`);
  });

  // ---- storage policies: REST list, SPBM admin
  r.get("/platform/vsphere/:vc/vcenter/storage/policies", ({ params }) =>
    vcOr404(params.vc, policies[params.vc].map((p) => ({ policy: p.id, name: p.name, description: p.description }))));
  r.get("/platform/vim/:vc/storage-policies/:id", ({ params }) => policies[params.vc]?.find((p) => p.id === params.id) ?? fail(404, "policy not found"));
  const vsanToRules = (v) => (v ? [{ name: "VSAN", rules: vsanRules(v.failures_to_tolerate, v.raid, v.stripe_width, v.space_reservation, v.force_provisioning) }] : []);
  r.post("/platform/vim/:vc/storage-policies", ({ params, body }) => {
    const id = crypto.randomUUID();
    policies[params.vc].push(pol(id, body.name, body.description ?? "", false, vsanToRules(body.vsan), body.vsan));
    return { __status: 201, body: { id } };
  });
  r.put("/platform/vim/:vc/storage-policies/:id", ({ params, body }) => {
    const p = policies[params.vc]?.find((x) => x.id === params.id);
    if (!p) return fail(404, "policy not found");
    Object.assign(p, { name: body.name, description: body.description });
    if (body.vsan) Object.assign(p, { vsan: body.vsan, rule_sets: vsanToRules(body.vsan) });
    return undefined;
  });
  r.del("/platform/vim/:vc/storage-policies/:id", ({ params }) => {
    const p = policies[params.vc]?.find((x) => x.id === params.id);
    if (!p) return fail(404, "policy not found");
    if (p.system) return fail(400, "The default storage policy cannot be deleted.");
    policies[params.vc] = policies[params.vc].filter((x) => x !== p);
    return undefined;
  });

  // ---- port groups
  r.get("/platform/vim/:vc/port-groups", ({ params }) => vcOr404(params.vc, portGroups[params.vc]));
  r.post("/platform/vim/:vc/switches/:sw/port-groups", ({ params, body }) => {
    const s = portGroups[params.vc]?.switches.find((x) => x.id === params.sw);
    if (!s) return fail(404, "switch not found");
    const id = nextId("dvportgroup");
    portGroups[params.vc].port_groups.push(pg(id, body.name, s, body.vlan, 0, body.ports, { description: body.description ?? "" }));
    inv[params.vc].networks.push({ network: id, name: body.name, type: "DISTRIBUTED_PORTGROUP" });
    return startTask(params.vc, "Create port group");
  });
  r.post("/platform/vim/:vc/port-groups/:pg", ({ params, body }) => {
    const p = portGroups[params.vc]?.port_groups.find((x) => x.id === params.pg);
    if (!p) return fail(404, "port group not found");
    Object.assign(p, { name: body.name, vlan: body.vlan, ports: body.ports, description: body.description ?? "" });
    const n = inv[params.vc].networks.find((x) => x.network === params.pg);
    if (n) n.name = body.name;
    return startTask(params.vc, "Reconfigure port group");
  });
  r.del("/platform/vim/:vc/port-groups/:pg", ({ params }) => {
    portGroups[params.vc].port_groups = portGroups[params.vc].port_groups.filter((x) => x.id !== params.pg);
    inv[params.vc].networks = inv[params.vc].networks.filter((x) => x.network !== params.pg);
    return startTask(params.vc, "Delete port group");
  });

  // ---- snapshot report
  r.get("/platform/vim/:vc/snapshots", ({ params }) => vcOr404(params.vc, snapshotReport[params.vc]));

  // ---- scheduled tasks of a VM (a VM-detail fixture loaded earlier may answer them first)
  const sched = (vc, vm) => {
    const k = `${vc}/${vm}`;
    if (!scheduled.has(k)) scheduled.set(k, []);
    return scheduled.get(k);
  };
  r.get("/platform/vim/:vc/vms/:vm/scheduled-tasks", ({ params }) => sched(params.vc, params.vm));
  r.post("/platform/vim/:vc/vms/:vm/scheduled-tasks", ({ params, body }) => {
    const t = st(nextId("schedule"), body.name, body.action, body.schedule, { ...body, state: "scheduled", next_run: body.schedule?.run_at ?? ahead(12) });
    sched(params.vc, params.vm).push(t);
    return { __status: 201, body: { task: t.task } };
  });
  r.post("/platform/vim/:vc/vms/:vm/scheduled-tasks/:task/run", ({ params }) => {
    const t = sched(params.vc, params.vm).find((x) => x.task === params.task);
    if (t) Object.assign(t, { state: "success", error: null, prev_run: iso(0) });
    return undefined;
  });
  r.post("/platform/vim/:vc/vms/:vm/scheduled-tasks/:task", ({ params, body }) => {
    const t = sched(params.vc, params.vm).find((x) => x.task === params.task);
    if (!t) return fail(404, "scheduled task not found");
    Object.assign(t, body);
    return undefined;
  });
  r.del("/platform/vim/:vc/vms/:vm/scheduled-tasks/:task", ({ params }) => {
    scheduled.set(`${params.vc}/${params.vm}`, sched(params.vc, params.vm).filter((x) => x.task !== params.task));
    return undefined;
  });
};
