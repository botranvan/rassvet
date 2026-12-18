// Admin pages 10–14: vCenter appliance DNS / time, lifecycle (bundles, upgradables, upgrades,
// check-set prechecks, cluster images), SDDC Manager administration (license keys, users,
// DNS / NTP / depot settings, health checks, task retry / cancel), and the VKS and
// VCF Operations extensions. SDDC Manager 9.0.1 (data.mjs) answers as 9.0 does.
import { domains, iso, sddcClusters } from "../data.mjs";
import { sddcTasks } from "./01-platform.mjs";

const page = (rows) => ({ elements: rows, pageMetadata: { pageNumber: 0, pageSize: rows.length, totalElements: rows.length, totalPages: 1 } });
const day = 60 * 24;
let seq = 900;
const uuid = (p) => `${p}${String(++seq).padStart(4, "0")}-6c1e-4b8e-9a51-2f0d7c3e${String(seq).padStart(4, "0")}`;

// The cluster's vCenter id (MoRef) is what the image import needs. The shared cluster list
// (01-platform) doesn't carry it, so it is added here.
const MOREF = { "cl-m01": "domain-c10", "cl-w01": "domain-c20", "cl-w01b": "domain-c21" };
for (const c of sddcClusters) if (!c.managedObjectReferenceId) c.managedObjectReferenceId = MOREF[c.id];

// ---------------------------------------------------------------- vCenter appliance

const appliance = {
  "m01-vc01": { dns: { mode: "is_static", servers: ["172.16.11.4", "172.16.11.5"] }, ntp: ["ntp1.vcf.lab", "ntp2.vcf.lab"], sync: "NTP" },
  "w01-vc01": { dns: { mode: "is_static", servers: ["172.16.11.4", "172.16.11.5"] }, ntp: ["ntp1.vcf.lab", "ntp2.vcf.lab"], sync: "NTP" },
};

// ---------------------------------------------------------------- bundles and upgrades

const V = { sddc: "9.0.2.0-25120345", vc: "9.0.2.0-25118722", nsx: "9.0.2.0.25109931", esx: "9.0.2-25117604" };
const bundles = [
  {
    id: "b7d3a5e1-1f0c-4d0c-8a33-90f2c0a10001", type: "SDDC_MANAGER", version: V.sddc, description: "VMware Cloud Foundation (SDDC Manager) 9.0.2.0 upgrade",
    releasedDate: iso(day * 12), sizeMB: 2610, downloadStatus: "SUCCESSFUL", isCumulative: false,
    components: [{ type: "SDDC_MANAGER", fromVersion: "9.0.1.0-24962180", toVersion: V.sddc, description: "SDDC Manager appliance" }],
  },
  {
    id: "b7d3a5e1-1f0c-4d0c-8a33-90f2c0a10002", type: "VMWARE_SOFTWARE", version: V.nsx, description: "NSX 9.0.2.0 upgrade bundle",
    releasedDate: iso(day * 12), sizeMB: 11240, downloadStatus: "SUCCESSFUL", isCumulative: false,
    components: [{ type: "NSXT_MANAGER", fromVersion: "9.0.1.0.24952111", toVersion: V.nsx, description: "NSX Manager, Edge and host components" }],
  },
  {
    id: "b7d3a5e1-1f0c-4d0c-8a33-90f2c0a10003", type: "VMWARE_SOFTWARE", version: V.vc, description: "vCenter Server 9.0.2.0 upgrade bundle",
    releasedDate: iso(day * 12), sizeMB: 12870, downloadStatus: "IN_PROGRESS", isCumulative: false,
    components: [{ type: "VCENTER", fromVersion: "9.0.1.0-24957454", toVersion: V.vc, description: "vCenter Server appliance" }],
  },
  {
    id: "b7d3a5e1-1f0c-4d0c-8a33-90f2c0a10004", type: "VMWARE_SOFTWARE", version: V.esx, description: "ESXi 9.0.2 upgrade bundle",
    releasedDate: iso(day * 12), sizeMB: 640, downloadStatus: "FAILED", isCumulative: false,
    components: [{ type: "ESXI", fromVersion: "9.0.1-24957456", toVersion: V.esx, description: "ESXi host software" }],
  },
  {
    id: "b7d3a5e1-1f0c-4d0c-8a33-90f2c0a10005", type: "VMWARE_SOFTWARE", version: "9.0.1.0-24957454", description: "vCenter Server 9.0.1.0 install bundle",
    releasedDate: iso(day * 70), sizeMB: 12410, downloadStatus: "SUCCESSFUL", isCumulative: true,
    components: [{ type: "VCENTER", toVersion: "9.0.1.0-24957454", description: "vCenter Server appliance (new domains)" }],
  },
  {
    id: "b7d3a5e1-1f0c-4d0c-8a33-90f2c0a10006", type: "VMWARE_SOFTWARE", version: "9.0.1.0.24952111", description: "NSX 9.0.1.0 install bundle",
    releasedDate: iso(day * 70), sizeMB: 10980, downloadStatus: "SUCCESSFUL", isCumulative: true,
    components: [{ type: "NSXT_MANAGER", toVersion: "9.0.1.0.24952111", description: "NSX Manager (new domains)" }],
  },
  {
    id: "b7d3a5e1-1f0c-4d0c-8a33-90f2c0a10007", type: "VMWARE_SOFTWARE", version: "9.0.2.0", description: "VCF Operations 9.0.2.0 upgrade bundle",
    releasedDate: iso(day * 12), sizeMB: 3650, downloadStatus: "PENDING", isCumulative: false,
    components: [{ type: "VROPS", fromVersion: "9.0.1.0", toVersion: "9.0.2.0", description: "VCF Operations cluster" }],
  },
  {
    id: "b7d3a5e1-1f0c-4d0c-8a33-90f2c0a10008", type: "SDDC_MANAGER", version: "9.0.1.0-24962180", description: "VMware Cloud Foundation (SDDC Manager) 9.0.1.0 upgrade",
    releasedDate: iso(day * 70), sizeMB: 2540, downloadStatus: "SUCCESSFUL", isCumulative: false,
    components: [{ type: "SDDC_MANAGER", fromVersion: "9.0.0.0-24703748", toVersion: "9.0.1.0-24962180", description: "SDDC Manager appliance" }],
  },
  {
    id: "b7d3a5e1-1f0c-4d0c-8a33-90f2c0a10009", type: "VMWARE_SOFTWARE", version: "9.0.1-24957456", description: "ESXi 9.0.1 upgrade bundle",
    releasedDate: iso(day * 70), sizeMB: 620, downloadStatus: "SUCCESSFUL", isCumulative: false,
    components: [{ type: "ESXI", fromVersion: "9.0.0-24755229", toVersion: "9.0.1-24957456", description: "ESXi host software" }],
  },
];
const B = (n) => bundles[n - 1].id;

const upgradables = [
  { bundleId: B(1), bundleType: "SDDC_MANAGER", status: "AVAILABLE", resource: { resourceId: "dom-m01", type: "DOMAIN" }, softwareComponents: [{ type: "SDDC_MANAGER", fromVersion: "9.0.1.0-24962180", toVersion: V.sddc }] },
  { bundleId: B(2), bundleType: "VMWARE_SOFTWARE", status: "PENDING", resource: { resourceId: "dom-m01", type: "DOMAIN" }, softwareComponents: [{ type: "NSXT_MANAGER", fromVersion: "9.0.1.0.24952111", toVersion: V.nsx }] },
  { bundleId: B(2), bundleType: "VMWARE_SOFTWARE", status: "AVAILABLE", resource: { resourceId: "dom-w01", type: "DOMAIN" }, softwareComponents: [{ type: "NSXT_MANAGER", fromVersion: "9.0.1.0.24952111", toVersion: V.nsx }] },
  { bundleId: B(4), bundleType: "VMWARE_SOFTWARE", status: "PENDING", resource: { resourceId: "cl-w01b", type: "CLUSTER" }, softwareComponents: [{ type: "ESXI", fromVersion: "9.0.1-24957456", toVersion: V.esx }] },
];

const upgrades = [
  { id: "upg-0001", bundleId: B(8), resourceType: "DOMAIN", status: "COMPLETED_WITH_SUCCESS", taskId: "task-u1", resourceUpgradeSpecs: [{ resourceId: "dom-m01", upgradeNow: true }] },
  { id: "upg-0002", bundleId: B(9), resourceType: "CLUSTER", status: "COMPLETED_WITH_SUCCESS", taskId: "task-u2", resourceUpgradeSpecs: [{ resourceId: "cl-w01", upgradeNow: false, scheduledTimestamp: iso(day * 40) }] },
  { id: "upg-0003", bundleId: B(2), resourceType: "DOMAIN", status: "SCHEDULED", resourceUpgradeSpecs: [{ resourceId: "dom-w01", upgradeNow: false, scheduledTimestamp: iso(-(day * 3 + 60 * 5)) }] },
];

/** UPGRADE check sets SDDC Manager offers for the resources of a domain (POST system/check-sets/queries). */
function checkResources(domainId) {
  const d = domains.find((x) => x.id === domainId);
  if (!d) return [];
  const domain = { domainId: d.id, domainName: d.name, domainType: d.type };
  const cs = (id, name) => ({ checkSetId: id, checkSetName: name, checkSetType: "UPGRADE" });
  const out = [];
  if (d.type === "MANAGEMENT")
    out.push({ resourceName: "sddc-manager.vcf.lab", resourceId: "sddc-1", resourceType: "SDDC_MANAGER", resourceVersion: "9.0.1.0-24962180", domain, checkSets: [cs("sddc-upgrade-readiness", "SDDC Manager upgrade readiness"), cs("sddc-disk-space", "SDDC Manager disk space")] });
  out.push({ resourceName: d.nsxtCluster.vipFqdn, resourceId: d.nsxtCluster.id, resourceType: "NSXT_MANAGER", resourceVersion: "9.0.1.0.24952111", domain, checkSets: [cs("nsx-upgrade-pre", "NSX upgrade prechecks"), cs("nsx-backup", "NSX backup configuration")] });
  out.push({ resourceName: d.vcenters[0].fqdn, resourceId: d.vcenters[0].id, resourceType: "VCENTER", resourceVersion: "9.0.1.0-24957454", domain, checkSets: [cs("vc-upgrade-pre", "vCenter Server upgrade prechecks"), cs("vc-backup", "vCenter Server file-based backup")] });
  for (const c of d.clusters)
    out.push({ resourceName: c.name, resourceId: c.id, resourceType: "CLUSTER", resourceVersion: "9.0.1-24957456", domain, checkSets: [cs("esx-upgrade-pre", "ESXi upgrade prechecks"), cs("vsan-health", "vSAN health"), cs("vlcm-compliance", "Image compliance")] });
  return out;
}

const checkRuns = new Map();

// ---------------------------------------------------------------- cluster images

const personalities = [
  { personalityId: "8f2c3b1a-9d4e-4c61-b8a7-3e5f0d2c1a01", personalityName: "esxi-9.0.1-dell-r760", displayName: "esxi-9.0.1-dell-r760", version: "9.0.1-24957456", createdBy: "administrator@vsphere.local", importTimestamp: iso(day * 60), softwareInfo: { baseImage: { version: "9.0.1.0.24957456" } } },
  { personalityId: "8f2c3b1a-9d4e-4c61-b8a7-3e5f0d2c1a02", personalityName: "esxi-9.0.1-dell-r760-gpu", displayName: "esxi-9.0.1-dell-r760-gpu", version: "9.0.1-24957456", createdBy: "administrator@vsphere.local", importTimestamp: iso(day * 51), softwareInfo: { baseImage: { version: "9.0.1.0.24957456" } } },
  { personalityId: "8f2c3b1a-9d4e-4c61-b8a7-3e5f0d2c1a03", personalityName: "esxi-9.0.0-dell-r760", displayName: "esxi-9.0.0-dell-r760", version: "9.0.0-24755229", createdBy: "admin@vcf.lab", importTimestamp: iso(day * 140), softwareInfo: { baseImage: { version: "9.0.0.0.24755229" } } },
];

// ---------------------------------------------------------------- licenses, users, settings

const licenses = [
  { id: "lk-1", key: "4N0AH-L7KX2-H8M1Q-0R9WE-2CP5T", productType: "VCENTER", description: "vCenter Server Standard – lab", isUnlimited: false, licenseKeyUsage: { total: 4, used: 2, remaining: 2, licenseUnit: "INSTANCE" }, licenseKeyValidity: { licenseKeyStatus: "NEVER_EXPIRES" } },
  { id: "lk-2", key: "1H4JK-0Q2D5-X8L9W-3TC7R-5MN0A", productType: "ESXI", description: "VCF cores – management and VI domains", isUnlimited: false, licenseKeyUsage: { total: 1024, used: 704, remaining: 320, licenseUnit: "CORE" }, licenseKeyValidity: { licenseKeyStatus: "ACTIVE", expiryDate: iso(-day * 280) } },
  { id: "lk-3", key: "5V2SN-8K1PR-Q0L4J-7HD3M-9WX6E", productType: "VSAN", description: "vSAN capacity (TiB)", isUnlimited: false, licenseKeyUsage: { total: 200, used: 158, remaining: 42, licenseUnit: "TIB" }, licenseKeyValidity: { licenseKeyStatus: "ACTIVE", expiryDate: iso(-day * 280) } },
  { id: "lk-4", key: "0M8RH-3Q7KL-2D9WX-4JN1C-6TP5A", productType: "NSXT", description: "NSX Networking for VCF", isUnlimited: true, licenseKeyUsage: { total: 0, used: 2, remaining: 0, licenseUnit: "INSTANCE" }, licenseKeyValidity: { licenseKeyStatus: "NEVER_EXPIRES" } },
  { id: "lk-5", key: "7C3DK-4L0XH-9M2QR-1W5NP-8JT6E", productType: "WCP", description: "vSphere Supervisor – w01-cl01", isUnlimited: false, licenseKeyUsage: { total: 64, used: 64, remaining: 0, licenseUnit: "CORE" }, licenseKeyValidity: { licenseKeyStatus: "ACTIVE", expiryDate: iso(-day * 280) } },
  { id: "lk-6", key: "2P9WT-6H1KQ-0N4LR-8D3XC-5MJ7A", productType: "ESXI", description: "Evaluation – GPU hosts", isUnlimited: false, licenseKeyUsage: { total: 192, used: 0, remaining: 192, licenseUnit: "CORE" }, licenseKeyValidity: { licenseKeyStatus: "EXPIRED", expiryDate: iso(day * 9) } },
];

const roles = [
  { id: "role-admin", name: "ADMIN", description: "Full access to SDDC Manager" },
  { id: "role-operator", name: "OPERATOR", description: "Day-to-day operations; no user or password management" },
  { id: "role-viewer", name: "VIEWER", description: "Read-only access" },
];
const R = (n) => ({ id: `role-${n}`, name: n.toUpperCase() });
const users = [
  { id: "u-1", name: "administrator@vsphere.local", domain: "vsphere.local", type: "USER", role: R("admin"), creationTimestamp: iso(day * 180) },
  { id: "u-2", name: "vcf-admins@vcf.lab", domain: "vcf.lab", type: "GROUP", role: R("admin"), creationTimestamp: iso(day * 175) },
  { id: "u-3", name: "vcf-operators@vcf.lab", domain: "vcf.lab", type: "GROUP", role: R("operator"), creationTimestamp: iso(day * 175) },
  { id: "u-4", name: "noc-viewers@vcf.lab", domain: "vcf.lab", type: "GROUP", role: R("viewer"), creationTimestamp: iso(day * 120) },
  { id: "u-5", name: "svc-rassvet", type: "SERVICE", role: R("operator"), creationTimestamp: iso(day * 30) },
  { id: "u-6", name: "svc-backup", type: "SERVICE", role: R("viewer"), creationTimestamp: iso(day * 90) },
];

const settings = {
  dns: { dnsServers: [{ ipAddress: "172.16.11.4", isPrimary: true }, { ipAddress: "172.16.11.5", isPrimary: false }] },
  ntp: { ntpServers: [{ ipAddress: "ntp1.vcf.lab" }, { ipAddress: "ntp2.vcf.lab" }] },
  // DepotSettings: the connection status is on the account (DepotAccount.status / message).
  depot: { vmwareAccount: { username: "vcf-depot@vcf.lab", status: "DEPOT_CONNECTION_SUCCESSFUL", message: "Depot connection is successful" } },
};
const validations = new Map();

const health = [
  { id: "hs-0004", status: "IN_PROGRESS", description: "Health check of all domains", creationTimestamp: iso(2), bundleAvailable: false },
  { id: "hs-0003", status: "SUCCESSFUL", description: "Health check of all domains", creationTimestamp: iso(60 * 6), completionTimestamp: iso(60 * 6 - 14), bundleAvailable: true, bundleName: "health-report-2026-12-18.tar.gz" },
  { id: "hs-0002", status: "FAILED", description: "Health check of domain w01", creationTimestamp: iso(day * 2), completionTimestamp: iso(day * 2 - 9), bundleAvailable: true, bundleName: "health-report-w01.tar.gz" },
  { id: "hs-0001", status: "SUCCESSFUL", description: "Health check of all domains", creationTimestamp: iso(day * 7), completionTimestamp: iso(day * 7 - 16), bundleAvailable: true, bundleName: "health-report-weekly.tar.gz" },
];

const task = (name, type) => {
  const t = { id: uuid("t"), name, type, status: "IN_PROGRESS", creationTimestamp: iso(0), isCancellable: false, isRetryable: false };
  sddcTasks.push(t);
  return t;
};

// ---------------------------------------------------------------- VKS

const supervisors = {
  "w01-vc01": [{ cluster: "domain-c20", cluster_name: "w01-cl01", config_status: "RUNNING", kubernetes_status: "READY" }],
};
const namespaces = {
  "w01-vc01": [
    { namespace: "team-web", cluster: "domain-c20", config_status: "RUNNING", description: "Web front ends", self_service_namespace: false },
    { namespace: "team-data", cluster: "domain-c20", config_status: "RUNNING", description: "Data platform (VKS clusters)", self_service_namespace: false },
    { namespace: "ml-platform", cluster: "domain-c20", config_status: "RUNNING", description: "ML training jobs", self_service_namespace: false },
    { namespace: "ci-runners", cluster: "domain-c20", config_status: "RUNNING", description: "", self_service_namespace: true },
    { namespace: "sandbox-01", cluster: "domain-c20", config_status: "CONFIGURING", description: "Short-lived test namespace", self_service_namespace: false },
  ],
};

// ---------------------------------------------------------------- VCF Operations

const opsRes = [
  ["r-vc-w01", "w01-vc01.vcf.lab", "VMwareAdapter Instance", "GREEN", 100, 0, 100],
  ["r-cl-w01", "w01-cl01", "ClusterComputeResource", "YELLOW", 75, 25, 62],
  ["r-cl-w01b", "w01-cl02-gpu", "ClusterComputeResource", "ORANGE", 50, 25, 100],
  ["r-esx07", "w01-esx07.vcf.lab", "HostSystem", "RED", 0, 0, 100],
  ["r-esx04", "w01-esx04.vcf.lab", "HostSystem", "YELLOW", 75, 25, 50],
  ["r-esx01", "w01-esx01.vcf.lab", "HostSystem", "GREEN", 100, 0, 75],
  ["r-ds-w01", "w01-cl01-ds-vsan01", "Datastore", "ORANGE", 50, 75, 25],
  ["r-ds-iso", "w01-nfs-iso", "Datastore", "YELLOW", 75, 50, 100],
  ["r-db-01", "db-01", "VirtualMachine", "YELLOW", 75, 25, 25],
  ["r-ml-01", "ml-train-01", "VirtualMachine", "GREEN", 100, 0, 50],
  ["r-web-01", "web-01", "VirtualMachine", "GREEN", 100, 0, 25],
  ["r-old", "old-test-vm", "VirtualMachine", "GREY", -1, -1, -1],
  ["r-nsx-w01", "w01-nsx.vcf.lab", "ManagementCluster", "GREEN", 100, 0, 100],
].map(([identifier, name, kind, h, hv, risk, eff]) => ({
  identifier,
  resourceKey: { name, adapterKindKey: kind === "ManagementCluster" ? "NSXTAdapter" : "VMWARE", resourceKindKey: kind, resourceIdentifiers: [] },
  resourceHealth: h,
  resourceHealthValue: hv,
  dtEnabled: true,
  badges: [
    { type: "HEALTH", color: h, score: hv },
    { type: "RISK", color: risk >= 75 ? "RED" : risk >= 50 ? "ORANGE" : risk >= 25 ? "YELLOW" : "GREEN", score: risk },
    { type: "EFFICIENCY", color: "GREEN", score: eff },
  ],
}));

const ms = (min) => Date.now() - min * 60_000;
const alertDefs = {
  "AlertDefinition-VMWARE-HostNotResponding": {
    description: "The ESXi host has stopped responding to vCenter Server. Its VMs may still run but can't be managed, and HA may restart them elsewhere.",
    symptoms: [{ condition: { faultKey: "fault|host|connectivity", operator: "", value: "" }, severity: "CRITICAL" }, { condition: { message: "Host w01-esx07.vcf.lab is not responding" }, severity: "CRITICAL" }],
    recs: ["Check the host's management network and power status (out-of-band console).", "Restart the management agents on the host, then reconnect it in vCenter.", "If the host failed, put it in maintenance mode and open a hardware case."],
  },
  "AlertDefinition-VMWARE-DatastoreSpace": {
    description: "The datastore is running out of space. VMs with thin disks and snapshots may stop when it fills.",
    symptoms: [{ condition: { key: "capacity|usedSpacePct", operator: "GT", value: "85" }, severity: "IMMEDIATE" }],
    recs: ["Delete or consolidate old snapshots on VMs of this datastore.", "Move VMs to another datastore with Storage vMotion.", "Add capacity disks to the vSAN cluster."],
  },
  "AlertDefinition-VMWARE-ClusterHAFailover": {
    description: "The cluster doesn't have enough resources to restart all VMs if a host fails.",
    symptoms: [{ condition: { key: "summary|ha_failover_resources_pct", operator: "LT", value: "25" }, severity: "IMMEDIATE" }],
    recs: ["Bring the not-responding host back, or add a host to the cluster.", "Review HA admission control settings."],
  },
  "AlertDefinition-VMWARE-VMCpuContention": {
    description: "The virtual machine is waiting for CPU: its workload runs slower than it should.",
    symptoms: [{ condition: { key: "cpu|capacity_contentionPct", operator: "GT", value: "10" }, severity: "WARNING" }],
    recs: ["Check for CPU limits or reservations on the VM or its resource pool.", "Let DRS move the VM to a less loaded host."],
  },
  "AlertDefinition-VMWARE-HostNtp": {
    description: "The host's clock isn't synchronized with an NTP server.",
    symptoms: [{ condition: { key: "config|ntp|running", operator: "EQ", value: "false" }, severity: "WARNING" }],
    recs: ["Start the NTP service on the host and check the configured servers."],
  },
  "AlertDefinition-VMWARE-VMSnapshotOld": {
    description: "The virtual machine has a snapshot older than 7 days.",
    symptoms: [{ condition: { key: "diskspace|snapshot|age", operator: "GT", value: "7" }, severity: "INFORMATION" }],
    recs: ["Delete the snapshot once it is no longer needed."],
  },
  "AlertDefinition-NSXT-EdgeCpu": {
    description: "An NSX Edge node's data plane CPU usage is high.",
    symptoms: [{ condition: { key: "cpu|dpdk_usage", operator: "GT", value: "90" }, severity: "WARNING" }],
    recs: ["Check the traffic through the Edge cluster and consider a larger Edge form factor."],
  },
};
const defName = {
  "AlertDefinition-VMWARE-HostNotResponding": "Host has lost connection to vCenter Server",
  "AlertDefinition-VMWARE-DatastoreSpace": "Datastore is running out of disk space",
  "AlertDefinition-VMWARE-ClusterHAFailover": "vSphere HA failover resources are insufficient",
  "AlertDefinition-VMWARE-VMCpuContention": "Virtual machine has CPU contention",
  "AlertDefinition-VMWARE-HostNtp": "NTP service is not running on the host",
  "AlertDefinition-VMWARE-VMSnapshotOld": "Virtual machine has old snapshots",
  "AlertDefinition-NSXT-EdgeCpu": "Edge node data plane CPU usage is high",
};
const opsAlerts = [
  ["a-1001", "r-esx07", "CRITICAL", "AlertDefinition-VMWARE-HostNotResponding", "HEALTH", "ACTIVE", "ASSIGNED", "ops-oncall", 290],
  ["a-1002", "r-ds-w01", "IMMEDIATE", "AlertDefinition-VMWARE-DatastoreSpace", "RISK", "ACTIVE", "OPEN", "", 60 * 30],
  ["a-1003", "r-cl-w01b", "IMMEDIATE", "AlertDefinition-VMWARE-ClusterHAFailover", "RISK", "ACTIVE", "OPEN", "", 285],
  ["a-1004", "r-db-01", "WARNING", "AlertDefinition-VMWARE-VMCpuContention", "HEALTH", "ACTIVE", "OPEN", "", 95],
  ["a-1005", "r-esx04", "WARNING", "AlertDefinition-VMWARE-HostNtp", "HEALTH", "ACTIVE", "SUSPENDED", "", 60 * 20, 60 * 3],
  ["a-1006", "r-nsx-w01", "WARNING", "AlertDefinition-NSXT-EdgeCpu", "HEALTH", "ACTIVE", "OPEN", "", 40],
  ["a-1007", "r-old", "INFORMATION", "AlertDefinition-VMWARE-VMSnapshotOld", "EFFICIENCY", "ACTIVE", "OPEN", "", day * 4],
  ["a-0990", "r-ml-01", "WARNING", "AlertDefinition-VMWARE-VMCpuContention", "HEALTH", "CANCELED", "OPEN", "", day * 2],
].map(([alertId, resourceId, alertLevel, alertDefinitionId, alertImpact, status, controlState, ownerName, ago, suspendFor]) => ({
  alertId, resourceId, alertLevel, type: 16, subType: 19, status, controlState, ownerName,
  alertDefinitionId, alertDefinitionName: defName[alertDefinitionId], alertImpact,
  startTimeUTC: ms(ago), updateTimeUTC: ms(Math.max(ago - 10, 1)), cancelTimeUTC: status === "CANCELED" ? ms(ago - 30) : 0,
  suspendUntilTimeUTC: suspendFor ? ms(-suspendFor) : 0,
}));
const opsNotes = {
  "a-1001": [
    { id: "n-1", creationTimeUTC: ms(285), type: "SYSTEM", userName: "System", note: "Alert assigned to ops-oncall by notification rule \"Critical hosts\"." },
    { id: "n-2", creationTimeUTC: ms(240), type: "USER", userName: "ops-oncall", note: "Host doesn't answer on the management network. BMC shows it powered on; opened a remote console." },
    { id: "n-3", creationTimeUTC: ms(200), type: "USER", userName: "ops-oncall", note: "PSOD on the console (NIC driver). Rebooting; GPU jobs moved by HA." },
  ],
};

export default (r, { fail }) => {
  // ---------------------------------------------------------- vCenter appliance (vSphere Automation)
  const app = (vc) => appliance[vc];
  r.get("/platform/vsphere/:vc/appliance/networking/dns/servers", ({ params }) => app(params.vc)?.dns ?? fail(404, "not found"));
  r.put("/platform/vsphere/:vc/appliance/networking/dns/servers", ({ params, body }) => {
    app(params.vc).dns = { mode: body.mode, servers: body.servers ?? [] };
  });
  r.get("/platform/vsphere/:vc/appliance/ntp", ({ params }) => app(params.vc)?.ntp ?? fail(404, "not found"));
  r.put("/platform/vsphere/:vc/appliance/ntp", ({ params, body }) => {
    app(params.vc).ntp = body.servers;
  });
  r.get("/platform/vsphere/:vc/appliance/timesync", ({ params }) => app(params.vc)?.sync ?? fail(404, "not found"));
  r.put("/platform/vsphere/:vc/appliance/timesync", ({ params, body }) => {
    app(params.vc).sync = body.mode;
  });

  // ---------------------------------------------------------- bundles
  r.get("/platform/vcf/bundles", () => page(bundles));
  r.get("/platform/vcf/bundles/:id", ({ params }) => bundles.find((b) => b.id === params.id) ?? fail(404, "Bundle not found"));
  r.patch("/platform/vcf/bundles/:id", ({ params }) => {
    const b = bundles.find((x) => x.id === params.id);
    if (!b) return fail(404, "Bundle not found");
    b.downloadStatus = "IN_PROGRESS";
    return { __status: 202, body: task(`Download bundle ${b.description}`, "BUNDLE_DOWNLOAD") };
  });

  // ---------------------------------------------------------- upgrades and prechecks
  r.get("/platform/vcf/system/upgradables", () => page(upgradables));
  r.get("/platform/vcf/upgrades", () => page(upgrades));
  r.post("/platform/vcf/upgrades", ({ body }) => {
    const u = { id: uuid("upg-"), bundleId: body.bundleId, resourceType: body.resourceType, status: body.resourceUpgradeSpecs?.[0]?.upgradeNow ? "INPROGRESS" : "SCHEDULED", resourceUpgradeSpecs: body.resourceUpgradeSpecs };
    upgrades.push(u);
    const t = task("Upgrade", "UPGRADE");
    u.taskId = t.id;
    return { __status: 202, body: t };
  });
  r.patch("/platform/vcf/upgrades/:id", ({ params, body }) => {
    const u = upgrades.find((x) => x.id === params.id);
    if (!u) return fail(404, "Upgrade not found");
    u.resourceUpgradeSpecs = u.resourceUpgradeSpecs.map((s) => ({ ...s, ...body }));
    return { __status: 202, body: task("Reschedule upgrade", "UPGRADE") };
  });
  r.post("/platform/vcf/system/check-sets/queries", ({ body }) => {
    const domainId = body?.domains?.[0]?.domainId;
    return { queryId: uuid("q"), resources: checkResources(domainId) };
  });
  r.post("/platform/vcf/system/check-sets", ({ body }) => {
    const id = uuid("run");
    const res = body?.resources ?? [];
    const hasCluster = res.some((x) => x.resourceType === "CLUSTER" && x.checkSets.some((c) => c.checkSetId === "esx-upgrade-pre"));
    checkRuns.set(id, {
      status: hasCluster ? "COMPLETED_WITH_FAILURE" : "COMPLETED_WITH_SUCCESS",
      completionTimestamp: iso(0),
      validationResult: hasCluster
        ? {
            errorType: "ERROR",
            message: "2 of 14 checks need attention.",
            nestedErrors: [
              {
                label: "w01-cl02-gpu",
                notifications: [
                  { severity: "ERROR", message: "Host w01-esx07.vcf.lab is not responding.", impactMessage: "The cluster can't be upgraded while a host is disconnected.", remediations: [{ message: "Reconnect the host in vCenter, or decommission it, then run the precheck again." }] },
                  { severity: "WARNING", message: "DRS is not fully automated on the cluster.", impactMessage: "VMs won't move off hosts by themselves during the upgrade.", remediations: [{ message: "Set DRS to fully automated for the upgrade window." }] },
                ],
              },
            ],
          }
        : { errorType: "INFO", message: "All checks passed.", nestedErrors: [] },
    });
    return { __status: 202, body: { id, name: "Upgrade precheck", status: "IN_PROGRESS" } };
  });
  r.get("/platform/vcf/system/check-sets/:id", ({ params }) => checkRuns.get(params.id) ?? fail(404, "Check run not found"));

  // ---------------------------------------------------------- cluster images (vLCM personalities)
  r.get("/platform/vcf/personalities", () => page(personalities));
  r.post("/platform/vcf/personalities", ({ body }) => ({ __status: 202, body: task(`Import cluster image ${body?.name}`, "PERSONALITY_IMPORT") }));
  r.del("/platform/vcf/personalities", ({ query }) => {
    const i = personalities.findIndex((p) => p.personalityId === query.get("personalityId"));
    if (i < 0) return fail(404, "Personality not found");
    personalities.splice(i, 1);
  });

  // ---------------------------------------------------------- license keys
  r.get("/platform/vcf/license-keys", () => page(licenses));
  r.post("/platform/vcf/license-keys", ({ body }) => {
    licenses.push({ id: uuid("lk"), key: body.key, productType: body.productType, description: body.description, isUnlimited: false, licenseKeyUsage: { total: 0, used: 0, remaining: 0, licenseUnit: "CORE" }, licenseKeyValidity: { licenseKeyStatus: "ACTIVE" } });
  });
  r.del("/platform/vcf/license-keys/:key", ({ params }) => {
    const i = licenses.findIndex((l) => l.key === params.key);
    if (i < 0) return fail(404, "License key not found");
    if (licenses[i].licenseKeyUsage?.used) return fail(400, "The license key is in use and can't be removed.", "LICENSE_KEY_IN_USE");
    licenses.splice(i, 1);
  });

  // ---------------------------------------------------------- users and roles
  r.get("/platform/vcf/users", () => page(users));
  r.get("/platform/vcf/roles", () => page(roles));
  r.get("/platform/vcf/sso-domains", () => ["vsphere.local", "vcf.lab"]);
  r.post("/platform/vcf/users", ({ body }) => {
    const added = (body ?? []).map((u) => ({ id: uuid("u"), name: u.name, domain: u.domain, type: u.type, role: roles.find((x) => x.id === u.role?.id) ?? u.role, creationTimestamp: iso(0) }));
    users.push(...added);
    return { __status: 201, body: page(added) };
  });
  r.del("/platform/vcf/users/:id", ({ params }) => {
    const i = users.findIndex((u) => u.id === params.id);
    if (i < 0) return fail(404, "User not found");
    users.splice(i, 1);
  });

  // ---------------------------------------------------------- settings (DNS, NTP, depot)
  for (const kind of ["dns", "ntp"]) {
    const path = `/platform/vcf/system/${kind}-configuration`;
    r.get(path, () => settings[kind]);
    r.post(`${path}/validations`, () => {
      const v = { id: uuid("val"), description: `Validate ${kind.toUpperCase()} configuration`, executionStatus: "IN_PROGRESS", resultStatus: "UNKNOWN", validationChecks: [] };
      validations.set(v.id, v);
      return { __status: 202, body: v };
    });
    r.get(`${path}/validations/:id`, ({ params }) => {
      const v = validations.get(params.id);
      if (!v) return fail(404, "Validation not found");
      return { ...v, executionStatus: "COMPLETED", resultStatus: "SUCCEEDED", validationChecks: [{ description: `${kind.toUpperCase()} servers are reachable`, severity: "INFO", resultStatus: "SUCCEEDED" }] };
    });
    r.put(path, ({ body }) => {
      settings[kind] = body;
      return { __status: 202, body: task(`Configure ${kind.toUpperCase()} servers`, `${kind.toUpperCase()}_CONFIGURATION`) };
    });
  }
  r.get("/platform/vcf/system/settings/depot", () => settings.depot);
  r.put("/platform/vcf/system/settings/depot", ({ body }) => {
    settings.depot = { vmwareAccount: { username: body?.vmwareAccount?.username, status: "DEPOT_CONNECTION_SUCCESSFUL", message: "Depot connection is successful" } };
    return settings.depot;
  });
  r.del("/platform/vcf/system/settings/depot", () => {
    settings.depot = {};
  });

  // ---------------------------------------------------------- health checks
  r.get("/platform/vcf/system/health-summary", () => page(health));
  r.post("/platform/vcf/system/health-summary", () => {
    const h = { id: uuid("hs-"), status: "IN_PROGRESS", description: "Health check", creationTimestamp: iso(0), bundleAvailable: false };
    health.unshift(h);
    return { __status: 202, body: h };
  });
  r.get("/platform/vcf-ops/health-summary/:id/data", () => ({ __status: 200, body: "" }));

  // ---------------------------------------------------------- SDDC Manager task retry / cancel
  r.patch("/platform/vcf/tasks/:id", ({ params }) => {
    const t = sddcTasks.find((x) => x.id === params.id);
    if (!t) return fail(404, "Task not found");
    Object.assign(t, { status: "IN_PROGRESS", isRetryable: false, completionTimestamp: undefined });
    return { __status: 202, body: undefined };
  });
  r.del("/platform/vcf/tasks/:id", ({ params }) => {
    const t = sddcTasks.find((x) => x.id === params.id);
    if (!t) return fail(404, "Task not found");
    Object.assign(t, { status: "CANCELLED", isCancellable: false, completionTimestamp: iso(0) });
  });

  // ---------------------------------------------------------- VKS extension
  const merged = (src) => ({ items: Object.entries(src).flatMap(([vc, l]) => l.map((x) => ({ ...x, vc }))), errors: [] });
  r.get("/ext/vks/supervisors", () => merged(supervisors));
  r.get("/ext/vks/namespaces", () => merged(namespaces));
  r.post("/ext/vks/namespaces", ({ body }) => {
    (namespaces[body.vc] ??= []).push({ namespace: body.namespace, cluster: body.cluster, config_status: "CONFIGURING", description: body.description ?? "", self_service_namespace: false });
    return { __status: 204, body: undefined };
  });
  r.del("/ext/vks/namespaces/:vc/:ns", ({ params }) => {
    const l = namespaces[params.vc] ?? [];
    const i = l.findIndex((n) => n.namespace === params.ns);
    if (i >= 0) l.splice(i, 1);
  });

  // ---------------------------------------------------------- VCF Operations extension
  const OPS = "/ext/vcf-operations";
  r.get(`${OPS}/info`, () => ({ present: true, fqdn: "vcf-ops01.vcf.lab", connected: true, error: null, auth: "user" }));
  r.get(`${OPS}/alerts`, ({ query }) => {
    const active = query.get("active") !== "false";
    const lvl = query.get("level");
    const list = opsAlerts.filter((a) => (!active || a.status === "ACTIVE") && (!lvl || a.alertLevel === lvl));
    const names = Object.fromEntries(opsRes.filter((x) => list.some((a) => a.resourceId === x.identifier)).map((x) => [x.identifier, x.resourceKey.name]));
    return { alerts: list, names, total: list.length };
  });
  r.get(`${OPS}/alerts/:id/detail`, ({ params, query }) => {
    const a = opsAlerts.find((x) => x.alertId === params.id);
    const d = alertDefs[query.get("definition") ?? a?.alertDefinitionId];
    if (!d) return { description: null, conditions: [], recommendations: [] };
    const text = (c) => c.condition.message ?? [c.condition.key ?? c.condition.faultKey, c.condition.operator, c.condition.value].filter(Boolean).join(" ");
    return {
      description: d.description,
      conditions: d.symptoms.map((c) => ({ text: text(c), severity: c.severity })),
      recommendations: d.recs.map((description, i) => ({ id: `rec-${params.id}-${i}`, description })),
    };
  });
  r.post(`${OPS}/alerts/:id/actions`, ({ params, body }) => {
    const a = opsAlerts.find((x) => x.alertId === params.id);
    if (!a) return fail(404, "alert not found");
    if (body.action === "takeownership") Object.assign(a, { ownerName: "administrator", controlState: "ASSIGNED" });
    else if (body.action === "releaseownership") Object.assign(a, { ownerName: "", controlState: "OPEN" });
    else if (body.action === "suspend") Object.assign(a, { controlState: "SUSPENDED", suspendUntilTimeUTC: Date.now() + body.minutes * 60_000 });
    else if (body.action === "cancel") Object.assign(a, { status: "CANCELED", cancelTimeUTC: Date.now() });
    else return fail(400, "unknown alert action");
    return {};
  });
  r.get(`${OPS}/alerts/:id/notes`, ({ params }) => ({ notes: opsNotes[params.id] ?? [] }));
  r.post(`${OPS}/alerts/:id/notes`, ({ params, body }) => {
    const n = { id: uuid("n"), creationTimeUTC: Date.now(), type: "USER", userName: "administrator", note: body.content };
    (opsNotes[params.id] ??= []).push(n);
    return n;
  });
  r.del(`${OPS}/alerts/:id/notes/:note`, ({ params }) => {
    opsNotes[params.id] = (opsNotes[params.id] ?? []).filter((n) => n.id !== params.note);
    return {};
  });
  r.get(`${OPS}/resources`, ({ query }) => {
    const h = query.get("health") ?? "attention";
    const want = h === "attention" ? ["RED", "ORANGE", "YELLOW"] : h === "all" ? null : [h];
    const list = want ? opsRes.filter((x) => want.includes(x.resourceHealth)) : opsRes;
    return { resources: list, total: list.length };
  });
};
