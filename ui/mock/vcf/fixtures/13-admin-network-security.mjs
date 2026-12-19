// Admin pages 06–09: network pools and edge clusters (SDDC Manager), NSX Policy API
// (segments, gateways, distributed firewall), vCenter roles / privileges / permissions,
// key providers (native + KMIP), SDDC Manager and vCenter certificates, passwords, backups.
import { domains, inv, iso, nsxClusters } from "../data.mjs";
import { folders } from "./11-workloads.mjs";

const list = (rows) => ({ elements: rows, pageMetadata: { pageNumber: 0, pageSize: rows.length, totalElements: rows.length, totalPages: 1 } });
const days = (n) => new Date(Date.now() + n * 86_400_000).toISOString();
const ips = (prefix, from, to) => Array.from({ length: to - from + 1 }, (_, i) => `${prefix}.${from + i}`);

// ---------------------------------------------------------------- SDDC Manager: network pools

/** A pool network: `used` addresses taken by the commissioned hosts, the rest free. */
function poolNet(id, type, vlanId, subnet, from, to, used) {
  const all = ips(subnet.split(".").slice(0, 3).join("."), from, to);
  return {
    id, type, vlanId, mtu: 9000, subnet, mask: "255.255.255.0", gateway: subnet.replace(/\.0$/, ".1"),
    ipPools: [{ start: all[0], end: all[all.length - 1] }],
    usedIps: all.slice(0, used), freeIps: all.slice(used),
  };
}

// Ids and names match data.mjs (hosts' networkPool: np-m01 / m01-np01, np-w01 / w01-np01).
export const networkPools = [
  { id: "np-m01", name: "m01-np01", networks: [poolNet("npn-m01-vmo", "VMOTION", 1612, "172.16.12.0", 101, 112, 4), poolNet("npn-m01-vsan", "VSAN", 1613, "172.16.13.0", 101, 112, 4)] },
  { id: "np-w01", name: "w01-np01", networks: [poolNet("npn-w01-vmo", "VMOTION", 2212, "172.16.22.0", 101, 124, 9), poolNet("npn-w01-vsan", "VSAN", 2213, "172.16.23.0", 101, 124, 9), poolNet("npn-w01-nfs", "NFS", 2214, "172.16.24.0", 101, 124, 9)] },
  { id: "np-w02", name: "w02-np01", networks: [poolNet("npn-w02-vmo", "VMOTION", 2312, "172.16.32.0", 101, 132, 0), poolNet("npn-w02-vsan", "VSAN", 2313, "172.16.33.0", 101, 132, 0)] },
];

// ---------------------------------------------------------------- SDDC Manager: edge clusters

const edgeClusters = [
  { id: "ec-m01", name: "m01-ec01", nsxtCluster: { id: "nsx-m01", vipFqdn: "m01-nsx.vcf.lab" }, edgeNodes: [{ id: "en-m01-1", hostName: "m01-en01.vcf.lab" }, { id: "en-m01-2", hostName: "m01-en02.vcf.lab" }], skipTepRoutabilityCheck: false },
  { id: "ec-w01", name: "w01-ec01", nsxtCluster: { id: "nsx-w01", vipFqdn: "w01-nsx.vcf.lab" }, edgeNodes: [{ id: "en-w01-1", hostName: "w01-en01.vcf.lab" }, { id: "en-w01-2", hostName: "w01-en02.vcf.lab" }], skipTepRoutabilityCheck: false },
];

// ---------------------------------------------------------------- NSX Policy API

const SITE = "/infra/sites/default/enforcement-points/default";
const DOM = "/infra/domains/default";
const meta = (path, extra = {}) => {
  const id = path.split("/").pop();
  return { id, display_name: id, path, relative_path: id, parent_path: path.slice(0, path.lastIndexOf("/")), unique_id: `${id}-0a1b2c3d`, marked_for_delete: false, overridden: false, _create_user: "admin", _last_modified_user: "admin", _create_time: Date.now() - 86_400_000 * 40, _last_modified_time: Date.now() - 86_400_000 * 3, _system_owned: false, _protection: "NOT_PROTECTED", _revision: 2, ...extra };
};

function nsxStore(dom) {
  const s = new Map();
  const put = (path, extra) => s.set(path, meta(path, extra));
  const tzOverlay = `${SITE}/transport-zones/${dom}-tz-overlay01`;
  const tzVlan = `${SITE}/transport-zones/${dom}-tz-vlan01`;
  const t0 = `/infra/tier-0s/${dom}-t0-gw01`;
  put(tzOverlay, { resource_type: "PolicyTransportZone", display_name: `${dom}-tz-overlay01`, tz_type: "OVERLAY_BACKED", is_default: true });
  put(tzVlan, { resource_type: "PolicyTransportZone", display_name: `${dom}-tz-vlan01`, tz_type: "VLAN_BACKED" });
  put(`${SITE}/transport-zones/${dom}-tz-edge-uplink`, { resource_type: "PolicyTransportZone", display_name: `${dom}-tz-edge-uplink`, tz_type: "VLAN_BACKED" });
  put(`${SITE}/edge-clusters/${dom}-ec01`, { resource_type: "PolicyEdgeCluster", display_name: `${dom}-ec01`, member_node_type: "EDGE_NODE", nsx_id: dom === "w01" ? "5e2a7c14-8d1f-4b3a-9f61-2c0d9e7a4b11" : "b8c3f2d0-1a4e-4c7b-8e92-6f5a3d1c0e27" });
  put(t0, { resource_type: "Tier0", display_name: `${dom}-t0-gw01`, ha_mode: "ACTIVE_ACTIVE", failover_mode: "NON_PREEMPTIVE" });
  const t1 = (id, adv, edge) => {
    put(`/infra/tier-1s/${id}`, { resource_type: "Tier1", display_name: id, tier0_path: t0, route_advertisement_types: adv, failover_mode: "NON_PREEMPTIVE", pool_allocation: "ROUTING" });
    put(`/infra/tier-1s/${id}/locale-services/default`, { resource_type: "LocaleServices", ...(edge ? { edge_cluster_path: `${SITE}/edge-clusters/${dom}-ec01` } : {}) });
  };
  const seg = (id, extra) => put(`/infra/segments/${id}`, { resource_type: "Segment", admin_state: "UP", replication_mode: "MTEP", ...extra });
  if (dom === "w01") {
    t1("w01-t1-apps", ["TIER1_CONNECTED", "TIER1_LB_VIP", "TIER1_NAT"], true);
    t1("w01-t1-db", ["TIER1_CONNECTED"], false);
    t1("w01-t1-lab", ["TIER1_CONNECTED", "TIER1_STATIC_ROUTES"], false);
    seg("seg-web", { display_name: "seg-web-tier", connectivity_path: "/infra/tier-1s/w01-t1-apps", transport_zone_path: tzOverlay, subnets: [{ gateway_address: "10.10.10.1/24", network: "10.10.10.0/24", dhcp_ranges: ["10.10.10.100-10.10.10.200"] }], description: "Web servers" });
    seg("seg-app", { display_name: "seg-app-tier", connectivity_path: "/infra/tier-1s/w01-t1-apps", transport_zone_path: tzOverlay, subnets: [{ gateway_address: "10.10.20.1/24", network: "10.10.20.0/24" }], description: "Application servers" });
    seg("seg-db", { display_name: "seg-db-tier", connectivity_path: "/infra/tier-1s/w01-t1-db", transport_zone_path: tzOverlay, subnets: [{ gateway_address: "10.10.30.1/24", network: "10.10.30.0/24" }] });
    seg("seg-ml", { display_name: "seg-ml-training", connectivity_path: "/infra/tier-1s/w01-t1-lab", transport_zone_path: tzOverlay, subnets: [{ gateway_address: "10.10.40.1/23", network: "10.10.40.0/23" }] });
    seg("seg-isolated-test", { display_name: "seg-isolated-test", transport_zone_path: tzOverlay, subnets: [{ gateway_address: "192.168.100.1/24", network: "192.168.100.0/24" }], description: "No routing: test only" });
    seg("seg-backup-vlan", { display_name: "seg-backup-vlan120", transport_zone_path: tzVlan, vlan_ids: ["120"] });
    seg("seg-storage-vlan", { display_name: "seg-iscsi-vlan130-131", transport_zone_path: tzVlan, vlan_ids: ["130-131"] });
  } else {
    t1("m01-t1-gw01", ["TIER1_CONNECTED", "TIER1_STATIC_ROUTES"], false);
    seg("seg-mgmt-svc", { display_name: "seg-mgmt-services", connectivity_path: "/infra/tier-1s/m01-t1-gw01", transport_zone_path: tzOverlay, subnets: [{ gateway_address: "10.0.50.1/24", network: "10.0.50.0/24" }] });
    seg("seg-ops", { display_name: "seg-vcf-operations", connectivity_path: "/infra/tier-1s/m01-t1-gw01", transport_zone_path: tzOverlay, subnets: [{ gateway_address: "10.0.60.1/24", network: "10.0.60.0/24" }] });
  }

  // Services (a few of NSX's predefined ones).
  for (const [id, name] of [["HTTP", "HTTP"], ["HTTPS", "HTTPS"], ["SSH", "SSH"], ["MySQL", "MySQL"], ["Microsoft_SQL_Server", "Microsoft SQL Server"], ["DNS", "DNS"], ["DNS-UDP", "DNS-UDP"], ["NTP", "NTP"], ["ICMP-ALL", "ICMP ALL"], ["RDP", "RDP"], ["PostgreSQL", "PostgreSQL"], ["Prometheus", "Prometheus"], ["redis-6379", "Redis (TCP 6379)"]])
    put(`/infra/services/${id}`, { resource_type: "Service", display_name: name, _system_owned: true, is_default: true });

  // Groups.
  const grp = (id, name, expression, description) => put(`${DOM}/groups/${id}`, { resource_type: "Group", display_name: name, expression, ...(description ? { description } : {}) });
  const ipx = (a) => [{ resource_type: "IPAddressExpression", id: "ipx", ip_addresses: a }];
  const tagx = (t) => [{ resource_type: "Condition", id: "c1", member_type: "VirtualMachine", key: "Tag", operator: "EQUALS", value: t }];
  if (dom === "w01") {
    grp("grp-web", "web-servers", ipx(["10.10.10.0/24"]));
    grp("grp-app", "app-servers", ipx(["10.10.20.0/24"]));
    grp("grp-db", "db-servers", ipx(["10.10.30.11", "10.10.30.12"]));
    grp("grp-cache", "cache-servers", ipx(["10.10.20.80-10.10.20.82"]));
    grp("grp-admins", "admin-jump-hosts", ipx(["10.10.20.50", "172.16.11.0/24"]), "Jump hosts and the management network");
    grp("grp-monitoring", "monitoring", tagx("monitoring"));
    grp("grp-ml", "ml-training", tagx("scope|ml"));
  } else {
    grp("grp-mgmt", "management-appliances", ipx(["172.16.11.60-172.16.11.80"]));
  }

  // Distributed firewall: policies and rules.
  const pol = (id, name, category, seq, extra = {}) => put(`${DOM}/security-policies/${id}`, { resource_type: "SecurityPolicy", display_name: name, category, sequence_number: seq, stateful: true, scope: ["ANY"], tcp_strict: true, ...extra });
  const rule = (p, id, name, seq, src, dst, svc, action, extra = {}) =>
    put(`${DOM}/security-policies/${p}/rules/${id}`, { resource_type: "Rule", display_name: name, sequence_number: seq, source_groups: src, destination_groups: dst, services: svc, action, direction: "IN_OUT", ip_protocol: "IPV4_IPV6", logged: false, disabled: false, scope: ["ANY"], ...extra });
  const g = (id) => `${DOM}/groups/${id}`;
  const sv = (id) => `/infra/services/${id}`;
  if (dom === "w01") {
    pol("emergency-quarantine", "Emergency quarantine", "Emergency", 10);
    pol("infra-services", "Infrastructure services", "Infrastructure", 10);
    rule("infra-services", "dns-ntp", "Allow DNS and NTP", 10, ["ANY"], ["ANY"], [sv("DNS"), sv("DNS-UDP"), sv("NTP")], "ALLOW");
    rule("infra-services", "monitoring-scrape", "Monitoring scrapes", 20, [g("grp-monitoring")], ["ANY"], [sv("Prometheus")], "ALLOW");
    pol("admin-access", "Admin access", "Environment", 10);
    rule("admin-access", "ssh-from-jump", "SSH from jump hosts", 10, [g("grp-admins")], ["ANY"], [sv("SSH"), sv("RDP")], "ALLOW", { logged: true });
    pol("three-tier-app", "Three-tier app", "Application", 10, { description: "Web → app → database" });
    rule("three-tier-app", "any-to-web", "Any to web", 10, ["ANY"], [g("grp-web")], [sv("HTTP"), sv("HTTPS")], "ALLOW");
    rule("three-tier-app", "web-to-app", "Web to app", 20, [g("grp-web")], [g("grp-app")], [sv("HTTPS")], "ALLOW");
    rule("three-tier-app", "app-to-db", "App to database", 30, [g("grp-app")], [g("grp-db")], [sv("MySQL"), sv("PostgreSQL")], "ALLOW", { logged: true });
    rule("three-tier-app", "old-db-access", "Legacy DB access", 40, [g("grp-web")], [g("grp-db")], [sv("MySQL")], "ALLOW", { disabled: true });
    rule("three-tier-app", "drop-rest", "Drop the rest", 100, ["ANY"], [g("grp-web"), g("grp-app"), g("grp-db")], ["ANY"], "DROP", { logged: true });
    pol("ml-lab", "ML lab", "Application", 20);
    rule("ml-lab", "ml-isolate", "Isolate ML training", 10, [g("grp-ml")], [g("grp-db")], ["ANY"], "REJECT");
  } else {
    pol("mgmt-infra", "Management infrastructure", "Infrastructure", 10);
    rule("mgmt-infra", "mgmt-https", "HTTPS to appliances", 10, ["ANY"], [g("grp-mgmt")], [sv("HTTPS")], "ALLOW");
  }
  pol("default-layer3-section", "Default Layer3 Section", "Application", 999999, { _system_owned: true, is_default: true });
  rule("default-layer3-section", "default-layer3-rule", "Default Layer3 Rule", 2147483647, ["ANY"], ["ANY"], ["ANY"], "ALLOW");
  return s;
}

const nsx = { "nsx-m01": nsxStore("m01"), "nsx-w01": nsxStore("w01") };

// ---------------------------------------------------------------- vCenter roles and privileges

const PRIV_GROUPS = [
  ["Alarm", "Alarms"], ["Cryptographer", "Cryptographic operations"], ["Datastore", "Datastore"], ["Folder", "Folder"], ["Global", "Global"],
  ["Host", "Host"], ["Host.Config", "Configuration"], ["Host.Inventory", "Inventory"], ["Network", "Network"], ["Resource", "Resource"],
  ["ScheduledTask", "Scheduled task"], ["Sessions", "Sessions"], ["System", "System"], ["Task", "Task"],
  ["VirtualMachine", "Virtual machine"], ["VirtualMachine.Config", "Change Configuration"], ["VirtualMachine.Interact", "Interaction"],
  ["VirtualMachine.Inventory", "Edit Inventory"], ["VirtualMachine.Provisioning", "Provisioning"], ["VirtualMachine.State", "Snapshot management"],
];
const P = (id, label, summary = label) => ({ id, group: id.slice(0, id.lastIndexOf(".")), label, summary });
const PRIVILEGES = [
  P("Alarm.Acknowledge", "Acknowledge alarm"), P("Alarm.Create", "Create alarm"), P("Alarm.Delete", "Remove alarm"), P("Alarm.Edit", "Modify alarm"), P("Alarm.SetStatus", "Set alarm status"),
  P("Cryptographer.Access", "Direct access"), P("Cryptographer.AddDisk", "Add disk"), P("Cryptographer.Clone", "Clone"), P("Cryptographer.Decrypt", "Decrypt"), P("Cryptographer.Encrypt", "Encrypt"), P("Cryptographer.EncryptNew", "Encrypt new"), P("Cryptographer.ManageKeyServers", "Manage KMS"), P("Cryptographer.ManageKeys", "Manage keys"), P("Cryptographer.Migrate", "Migrate"), P("Cryptographer.Recrypt", "Recrypt"),
  P("Datastore.AllocateSpace", "Allocate space"), P("Datastore.Browse", "Browse datastore"), P("Datastore.Config", "Configure datastore"), P("Datastore.Delete", "Remove datastore"), P("Datastore.DeleteFile", "Remove file"), P("Datastore.FileManagement", "Low level file operations"), P("Datastore.Move", "Move datastore"), P("Datastore.Rename", "Rename datastore"), P("Datastore.UpdateVirtualMachineFiles", "Update virtual machine files"),
  P("Folder.Create", "Create folder"), P("Folder.Delete", "Delete folder"), P("Folder.Move", "Move folder"), P("Folder.Rename", "Rename folder"),
  P("Global.CancelTask", "Cancel task"), P("Global.Diagnostics", "Diagnostics"), P("Global.Licenses", "Licenses"), P("Global.LogEvent", "Log event"), P("Global.ManageCustomFields", "Manage custom attributes"), P("Global.SetCustomField", "Set custom attribute"), P("Global.Settings", "Settings"),
  P("Host.Config.AdvancedConfig", "Advanced settings"), P("Host.Config.Maintenance", "Maintenance"), P("Host.Config.Network", "Network configuration"), P("Host.Config.Power", "Power"), P("Host.Config.Storage", "Storage partition configuration"), P("Host.Config.Settings", "Change settings"),
  P("Host.Inventory.AddHostToCluster", "Add host to cluster"), P("Host.Inventory.EditCluster", "Modify cluster"), P("Host.Inventory.MoveHost", "Move host"), P("Host.Inventory.RemoveHostFromCluster", "Remove host"),
  P("Network.Assign", "Assign network"), P("Network.Config", "Configure"), P("Network.Delete", "Remove"), P("Network.Move", "Move network"),
  P("Resource.AssignVMToPool", "Assign virtual machine to resource pool"), P("Resource.ColdMigrate", "Migrate powered off virtual machine"), P("Resource.CreatePool", "Create resource pool"), P("Resource.DeletePool", "Remove resource pool"), P("Resource.EditPool", "Modify resource pool"), P("Resource.HotMigrate", "Migrate powered on virtual machine"), P("Resource.QueryVMotion", "Query vMotion"),
  P("ScheduledTask.Create", "Create tasks"), P("ScheduledTask.Delete", "Remove task"), P("ScheduledTask.Edit", "Modify task"), P("ScheduledTask.Run", "Run task"),
  P("Sessions.TerminateSession", "View and stop sessions"), P("Sessions.ValidateSession", "Validate session"),
  P("System.Anonymous", "Anonymous"), P("System.Read", "Read"), P("System.View", "View"),
  P("Task.Create", "Create task"), P("Task.Update", "Update task"),
  P("VirtualMachine.Config.AddExistingDisk", "Add existing disk"), P("VirtualMachine.Config.AddNewDisk", "Add new disk"), P("VirtualMachine.Config.AddRemoveDevice", "Add or remove device"), P("VirtualMachine.Config.AdvancedConfig", "Advanced configuration"), P("VirtualMachine.Config.Annotation", "Set annotation"), P("VirtualMachine.Config.CPUCount", "Change CPU count"), P("VirtualMachine.Config.DiskExtend", "Extend virtual disk"), P("VirtualMachine.Config.EditDevice", "Modify device settings"), P("VirtualMachine.Config.Memory", "Change Memory"), P("VirtualMachine.Config.RemoveDisk", "Remove disk"), P("VirtualMachine.Config.Rename", "Rename"), P("VirtualMachine.Config.Resource", "Change resource"), P("VirtualMachine.Config.Settings", "Change Settings"), P("VirtualMachine.Config.UpgradeVirtualHardware", "Upgrade virtual machine compatibility"),
  P("VirtualMachine.Interact.AnswerQuestion", "Answer question"), P("VirtualMachine.Interact.ConsoleInteract", "Console interaction"), P("VirtualMachine.Interact.DeviceConnection", "Connect devices"), P("VirtualMachine.Interact.GuestControl", "Guest operating system management by VIX API"), P("VirtualMachine.Interact.PowerOff", "Power off"), P("VirtualMachine.Interact.PowerOn", "Power on"), P("VirtualMachine.Interact.Reset", "Reset"), P("VirtualMachine.Interact.SetCDMedia", "Configure CD media"), P("VirtualMachine.Interact.Suspend", "Suspend"), P("VirtualMachine.Interact.ToolsInstall", "VMware Tools install"),
  P("VirtualMachine.Inventory.Create", "Create new"), P("VirtualMachine.Inventory.CreateFromExisting", "Create from existing"), P("VirtualMachine.Inventory.Delete", "Remove"), P("VirtualMachine.Inventory.Move", "Move"), P("VirtualMachine.Inventory.Register", "Register"), P("VirtualMachine.Inventory.Unregister", "Unregister"),
  P("VirtualMachine.Provisioning.Clone", "Clone virtual machine"), P("VirtualMachine.Provisioning.CloneTemplate", "Clone template"), P("VirtualMachine.Provisioning.Customize", "Customize guest"), P("VirtualMachine.Provisioning.DeployTemplate", "Deploy template"), P("VirtualMachine.Provisioning.DiskRandomRead", "Allow read-only disk access"), P("VirtualMachine.Provisioning.MarkAsTemplate", "Mark as template"), P("VirtualMachine.Provisioning.ReadCustSpecs", "Read customization specifications"),
  P("VirtualMachine.State.CreateSnapshot", "Create snapshot"), P("VirtualMachine.State.RemoveSnapshot", "Remove snapshot"), P("VirtualMachine.State.RenameSnapshot", "Rename snapshot"), P("VirtualMachine.State.RevertToSnapshot", "Revert to snapshot"),
].sort((a, b) => a.id.localeCompare(b.id));
const ALL = PRIVILEGES.map((p) => p.id);
const BASE = ["System.Anonymous", "System.Read", "System.View"];
const pick = (...prefixes) => [...BASE, ...ALL.filter((id) => prefixes.some((p) => id === p || id.startsWith(p + ".")))];

const sysRole = (id, name, label, summary, privs) => ({ id, name, label, summary, system: true, privileges: privs.length, privilege_ids: privs });
const custom = (id, name, privs) => ({ id, name, label: name, summary: name, system: false, privileges: privs.length, privilege_ids: [...new Set(privs)] });

function rolesFor(vc) {
  const r = [
    sysRole(-1, "Admin", "Administrator", "Full access rights", ALL),
    sysRole(-6, "NoCryptoAdmin", "No cryptography administrator", "Full access without Cryptographic operations privileges", ALL.filter((p) => !p.startsWith("Cryptographer."))),
    sysRole(-5, "NoAccess", "No access", "Used for restricting granted access", []),
    sysRole(-7, "NoTrustedAdmin", "No Trusted Infrastructure administrator", "Full access without Trusted Infrastructure Administration privileges", ALL),
    sysRole(-2, "ReadOnly", "Read-only", "See details of objects, but not make changes", BASE),
    sysRole(-3, "View", "View", "Visibility access (cannot be granted)", ["System.Anonymous", "System.View"]),
    sysRole(-4, "Anonymous", "Anonymous", "Not logged-in user (cannot be granted)", ["System.Anonymous"]),
    sysRole(2, "VirtualMachinePowerUser", "Virtual machine power user (sample)", "Provides virtual machine interaction and configuration permissions", pick("VirtualMachine.Interact", "VirtualMachine.Config", "VirtualMachine.State", "Datastore.Browse", "Alarm.Acknowledge", "ScheduledTask")),
    sysRole(3, "VirtualMachineUser", "Virtual machine user (sample)", "Provides virtual machine interaction permissions", pick("VirtualMachine.Interact", "ScheduledTask")),
    sysRole(4, "ResourcePoolAdministrator", "Resource pool administrator (sample)", "Supports delegated resource management", pick("Resource", "Folder", "VirtualMachine", "Alarm", "ScheduledTask", "Datastore.Browse")),
    sysRole(6, "DatastoreConsumer", "Datastore consumer (sample)", "Assigned to datastores to allow creation of new virtual machines", pick("Datastore.AllocateSpace", "Datastore.Browse")),
    sysRole(7, "NetworkConsumer", "Network administrator (sample)", "Assigned to networks to allow association of virtual machines with network", pick("Network.Assign")),
  ];
  if (vc === "w01-vc01") {
    r.push(
      custom(1001, "VM Operator", pick("VirtualMachine.Interact.PowerOn", "VirtualMachine.Interact.PowerOff", "VirtualMachine.Interact.Reset", "VirtualMachine.Interact.Suspend", "VirtualMachine.Interact.ConsoleInteract", "VirtualMachine.Interact.AnswerQuestion", "VirtualMachine.State", "Alarm.Acknowledge")),
      custom(1002, "App team - VM admin", pick("VirtualMachine", "Datastore.AllocateSpace", "Datastore.Browse", "Network.Assign", "Resource.AssignVMToPool", "Folder.Create", "Folder.Rename")),
      custom(1003, "Backup service", pick("VirtualMachine.State", "VirtualMachine.Provisioning.DiskRandomRead", "VirtualMachine.Config.Settings", "Datastore.Browse", "Datastore.FileManagement", "Global.LogEvent", "Cryptographer.Access")),
      custom(1004, "Auditor", pick("Global.Diagnostics", "Sessions.ValidateSession")),
    );
  } else {
    r.push(custom(1001, "Ops monitoring", pick("Alarm.Acknowledge", "Alarm.SetStatus", "Global.Diagnostics")));
  }
  return r.sort((a, b) => Number(b.system) - Number(a.system) || a.name.localeCompare(b.name));
}
const roles = { "m01-vc01": rolesFor("m01-vc01"), "w01-vc01": rolesFor("w01-vc01") };
let nextRole = 1100;

// Permissions: set on objects, inherited by their children (root folder → datacenter → cluster/folder/datastore).
const perm = (principal, group, role, propagate, entity, entity_type, entity_name) => ({ principal, group, role, propagate, entity, entity_type, entity_name });
const permsSet = {
  "w01-vc01": [
    perm("VSPHERE.LOCAL\\Administrators", true, -1, true, "group-d1", "Folder", "Datacenters"),
    perm("VSPHERE.LOCAL\\vpxd-extension-6c1f7a52", false, -1, true, "group-d1", "Folder", "Datacenters"),
    perm("VSPHERE.LOCAL\\certificateauthority-9b2e4d71-3a5c-4f86-b0d9-7e1c2a6f8d43", false, -2, true, "group-d1", "Folder", "Datacenters"),
    perm("VCF.LAB\\vcf-auditors", true, 1004, true, "group-d1", "Folder", "Datacenters"),
    perm("VCF.LAB\\vm-operators", true, 1001, true, "datacenter-2", "Datacenter", "w01-dc01"),
    perm("VCF.LAB\\prod-app-owners", true, 1002, true, "group-v310", "Folder", "Production"),
    perm("svc-deploy-pipeline@vcf.lab", false, 2, false, "group-v310", "Folder", "Production"),
    perm("VCF.LAB\\app-team", true, 1002, true, "domain-c20", "ClusterComputeResource", "w01-cl01"),
    perm("svc-backup@vcf.lab", false, 1003, true, "domain-c20", "ClusterComputeResource", "w01-cl01"),
    perm("VCF.LAB\\ml-engineers", true, 2, true, "domain-c21", "ClusterComputeResource", "w01-cl02-gpu"),
    perm("VCF.LAB\\gpu-admins", true, -1, false, "domain-c21", "ClusterComputeResource", "w01-cl02-gpu"),
  ],
  "m01-vc01": [
    perm("VSPHERE.LOCAL\\Administrators", true, -1, true, "group-d1", "Folder", "Datacenters"),
    perm("VCF.LAB\\vcf-auditors", true, -2, true, "group-d1", "Folder", "Datacenters"),
  ],
};
/** The parents of an object (closest last) as vCenter's inherited permissions name them. */
function parentsOf(vc, type, id) {
  const dc = vc === "w01-vc01" ? "datacenter-2" : "datacenter-1";
  const tree = folders[vc] ?? [];
  /** A VM folder and the folders above it, the datacenter's VM folder first. */
  const up = (f) => {
    const out = [];
    for (let x = tree.find((y) => y.folder === f); x && out.length < 64; x = tree.find((y) => y.folder === x.parent)) out.unshift(x.folder);
    return out;
  };
  const chain = ["group-d1", dc];
  if (type === "Folder") chain.push(...up(id));
  if (type === "VirtualMachine") {
    // VMs inherit through their folders and their cluster (hosts' cluster in this mock).
    const vm = inv[vc]?.vms.find((v) => v.vm === id);
    if (vm?.folder) chain.push(...up(vm.folder));
    chain.push(vc === "w01-vc01" ? "domain-c20" : "domain-c10");
  }
  return chain.filter((x) => x !== id);
}

// ---------------------------------------------------------------- Key providers

const keyProviders = {
  "w01-vc01": [
    { id: "w01-nkp01", kind: "nativeProvider", default: true, has_backup: true, tpm_required: false, servers: [] },
    { id: "kmip-hsm01", kind: "vCenter", default: false, has_backup: null, tpm_required: null, servers: ["kms-a", "kms-b"] },
    { id: "w01-nkp-tpm", kind: "nativeProvider", default: false, has_backup: false, tpm_required: true, servers: [] },
  ],
  "m01-vc01": [{ id: "m01-nkp01", kind: "nativeProvider", default: true, has_backup: true, tpm_required: false, servers: [] }],
};
const kmsHealth = { "w01-nkp01": "OK", "kmip-hsm01": "WARNING", "w01-nkp-tpm": "OK", "m01-nkp01": "OK" };
const certInfo = (subject, issuer, serial, from, to, fp) => ({ subject, issuer, serial, not_before: from, not_after: to, fingerprint: fp });
const kmipStatus = {
  provider: "kmip-hsm01",
  overall: "yellow",
  client_cert: certInfo("CN=w01-vc01.vcf.lab, O=VCF Lab, C=US", "CN=VCF Lab Issuing CA 01, DC=vcf, DC=lab", "1a:2b:00:00:00:00:00:3f", days(-210), days(520), "7C:41:9E:02:B5:3A:11:D8:6F:20:4C:9B:E1:03:77:5A:C2:88:19:4D:E0:6B:3F:91:5D:2A:0C:BE:64:F7:13:A9"),
  servers: [
    { name: "kms-a", address: "kms-a.vcf.lab", port: "5696", status: "green", connection: "connected", cert: certInfo("CN=kms-a.vcf.lab", "CN=VCF Lab Issuing CA 01, DC=vcf, DC=lab", "4e:11:00:00:00:00:01:02", days(-300), days(430), "A3:5F:0E:91:2C:7B:D4:66:08:E2:5A:19:B3:C7:40:FE:21:9D:83:6A:57:0C:EE:12:B9:4D:38:A1:F0:7E:65:2B"), vcenter_trusts_server: true, server_trusts_vcenter: true },
    { name: "kms-b", address: "kms-b.vcf.lab", port: "5696", status: "yellow", connection: "connected", cert: certInfo("CN=kms-b.vcf.lab", "CN=kms-b.vcf.lab", "01", days(-20), days(345), "5D:E8:13:7A:C0:94:2F:B6:61:0D:E3:48:9C:72:15:AB:F4:06:3E:D9:82:57:1B:C4:6F:A0:39:E2:7D:14:C8:90"), vcenter_trusts_server: false, server_trusts_vcenter: true },
  ],
};

// ---------------------------------------------------------------- Certificates

const PEM_SAMPLE = "-----BEGIN CERTIFICATE-----\nMIIGNzCCBR+gAwIBAgITXQAAAEeTvq1qmVHtXgAAAAAARzANBgkqhkiG9w0BAQsF\nADBRMRMwEQYKCZImiZPyLGQBGRYDbGFiMRMwEQYKCZImiZPyLGQBGRYDdmNmMSUw\nIwYDVQQDExxWQ0YgTGFiIElzc3VpbmcgQ0EgMDEwHhcNMjYwMzE0MDkxMjQ1WhcN\nMjgwMzEzMDkxMjQ1WjBrMQswCQYDVQQGEwJVUzELMAkGA1UECBMCQ0ExEjAQBgNV\n...\n-----END CERTIFICATE-----";
const ISSUING = "CN=VCF Lab Issuing CA 01, DC=vcf, DC=lab";
function resCert(fqdn, type, notBefore, daysLeft, by = ISSUING, serial = "5d:00:00:00:47:93:be:ad") {
  return {
    issuedTo: fqdn, issuedBy: by, subject: `CN=${fqdn}, OU=Platform, O=VCF Lab, L=Springfield, ST=CA, C=US`,
    notBefore: days(-notBefore), notAfter: days(daysLeft), numberOfDaysToExpire: daysLeft,
    expirationStatus: daysLeft < 30 ? "EXPIRING" : "ACTIVE", isInstalled: true, serialNumber: serial,
    thumbprint: `SHA256:${fqdn.length.toString(16)}4C:9A:1E:77:B2:0D:F3:58:6A:C1:2E:94:3B:D0:7F:65:A8:13:CE:49:02:B7:5D:E6:81:3A:F0:2C:9D:44:B1`,
    keySize: "2048", subjectAlternativeName: [fqdn, fqdn.split(".")[0]], pemEncoded: PEM_SAMPLE,
    resource: { fqdn, type, resourceId: fqdn },
  };
}
const resourceCerts = {
  "dom-m01": [
    resCert("sddc-manager.vcf.lab", "SDDC_MANAGER", 340, 390, ISSUING, "5d:00:00:00:31:aa:10:7e"),
    resCert("m01-vc01.vcf.lab", "VCENTER", 340, 390, ISSUING, "5d:00:00:00:32:1c:9f:02"),
    resCert("m01-nsx.vcf.lab", "NSXT_MANAGER", 340, 390, ISSUING, "5d:00:00:00:33:d4:5a:61"),
  ],
  "dom-w01": [
    resCert("w01-vc01.vcf.lab", "VCENTER", 705, 24, "CN=CA, DC=vsphere, DC=local, C=US, ST=California, O=w01-vc01.vcf.lab, OU=VMware Engineering", "00:c4:7b:1e:92:5a:3d:08"),
    resCert("w01-nsx.vcf.lab", "NSXT_MANAGER", 120, 610, ISSUING, "5d:00:00:00:51:0e:b2:c9"),
  ],
};
const certificateAuthorities = [{ id: "Microsoft", serverUrl: "https://ca01.vcf.lab/certsrv", templateName: "VMware", username: "svc-vcf-ca@vcf.lab" }];
const csrs = {
  "dom-w01": [
    { csrEncodedContent: "-----BEGIN CERTIFICATE REQUEST-----\nMIIDBjCCAe4CAQAwgYMxCzAJBgNVBAYTAlVTMQswCQYDVQQIDAJDQTEUMBIGA1UE\nBwwLU3ByaW5nZmllbGQxDzANBgNVBAoMBlZDRiBMYWIxETAPBgNVBAsMCFBsYXRm\n...\n-----END CERTIFICATE REQUEST-----", resource: { fqdn: "w01-vc01.vcf.lab", type: "VCENTER" } },
  ],
};

const vcTls = {
  "w01-vc01": { subject_dn: "CN=w01-vc01.vcf.lab, C=US, ST=California, L=Palo Alto, O=VCF Lab, OU=Platform", issuer_dn: "CN=CA, DC=vsphere, DC=local, C=US, ST=California, O=w01-vc01.vcf.lab, OU=VMware Engineering", valid_from: days(-705), valid_to: days(24.05), thumbprint: "3B:9C:71:0E:D2:4A:88:F1:05:6D:C3:2E:B7:49:1A:FE:60:D5:87:2C", serial_number: "c47b1e925a3d08", signature_algorithm: "SHA256withRSA", subject_alternative_name: ["w01-vc01.vcf.lab", "172.16.11.63"], is_CA: false },
  "m01-vc01": { subject_dn: "CN=m01-vc01.vcf.lab, OU=Platform, O=VCF Lab, L=Springfield, ST=CA, C=US", issuer_dn: ISSUING, valid_from: days(-340), valid_to: days(390), thumbprint: "A1:07:5E:93:C4:2B:DF:68:10:7A:E5:39:B2:C6:0F:84:D1:5C:22:9E", serial_number: "5d000000321c9f02", signature_algorithm: "SHA256withRSA", subject_alternative_name: ["m01-vc01.vcf.lab", "m01-vc01"], is_CA: false },
};
const rootChains = {
  "w01-vc01": ["5A19C3E7D04B8F2261A0C7E93D5B14F8820AE6C1", "VCF-Lab-Root-CA", "VCF-Lab-Issuing-CA-01", "1F0E87B2C9D45A3E6B7108F2D3C4A9E5B60D71F2"],
  "m01-vc01": ["8D62E0B4A1F37C59E2041BD8C6A3F7E90B5D2C18", "VCF-Lab-Root-CA", "VCF-Lab-Issuing-CA-01"],
};

// ---------------------------------------------------------------- Passwords

let credN = 0;
const cred = (resourceName, resourceType, domainName, username, credentialType, accountType, changedDaysAgo, auto) => ({
  id: `cred-${++credN}`, credentialType, accountType, username,
  creationTimestamp: iso(60 * 24 * 400), modificationTimestamp: iso(60 * 24 * changedDaysAgo),
  autoRotatePolicy: auto ? { enableAutoRotatePolicy: true, frequencyInDays: auto, nextSchedule: days(auto - (changedDaysAgo % auto)) } : undefined,
  resource: { resourceId: `res-${credN}`, resourceName, resourceIp: undefined, resourceType, domainName },
});
const credentials = [
  cred("sddc-manager.vcf.lab", "SDDC_MANAGER", "m01", "root", "SSH", "USER", 41, 90),
  cred("sddc-manager.vcf.lab", "SDDC_MANAGER", "m01", "vcf", "SSH", "USER", 41, 90),
  cred("sddc-manager.vcf.lab", "BACKUP", "m01", "backup-svc", "SFTP", "SYSTEM", 120, null),
  cred("m01-vc01.vcf.lab", "VCENTER", "m01", "root", "SSH", "USER", 41, 90),
  cred("m01-vc01.vcf.lab", "PSC", "m01", "administrator@vsphere.local", "SSO", "USER", 41, 90),
  cred("m01-vc01.vcf.lab", "VCENTER", "m01", "svc-sddc-manager-m01-vc01@vsphere.local", "SSO", "SERVICE", 12, null),
  cred("w01-vc01.vcf.lab", "VCENTER", "w01", "root", "SSH", "USER", 41, 90),
  cred("w01-vc01.vcf.lab", "VCENTER", "w01", "svc-sddc-manager-w01-vc01@vsphere.local", "SSO", "SERVICE", 12, null),
  cred("m01-nsx.vcf.lab", "NSXT_MANAGER", "m01", "admin", "API", "USER", 41, 90),
  cred("m01-nsx.vcf.lab", "NSXT_MANAGER", "m01", "audit", "API", "USER", 41, 90),
  cred("m01-nsx.vcf.lab", "NSXT_MANAGER", "m01", "root", "SSH", "USER", 41, 90),
  cred("w01-nsx.vcf.lab", "NSXT_MANAGER", "w01", "admin", "API", "USER", 75, null),
  cred("w01-nsx.vcf.lab", "NSXT_MANAGER", "w01", "root", "SSH", "USER", 75, null),
  cred("w01-en01.vcf.lab", "NSXT_EDGE", "w01", "admin", "API", "USER", 75, null),
  cred("w01-en01.vcf.lab", "NSXT_EDGE", "w01", "root", "SSH", "USER", 75, null),
  cred("w01-en02.vcf.lab", "NSXT_EDGE", "w01", "root", "SSH", "USER", 75, null),
  ...[1, 2, 3, 4].map((n) => cred(`m01-esx0${n}.vcf.lab`, "ESXI", "m01", "root", "SSH", "USER", 41, 90)),
  ...[1, 2, 3, 4, 5, 6, 7].map((n) => cred(`w01-esx0${n}.vcf.lab`, "ESXI", "w01", "root", "SSH", "USER", n === 7 ? 190 : 5, null)),
  ...[1, 2, 3, 4, 5, 6, 7].map((n) => cred(`w01-esx0${n}.vcf.lab`, "ESXI", "w01", "svc-vcf-w01-esx0" + n, "SSH", "SERVICE", 30, null)),
];
const credTasks = [
  { id: "ct-3", name: "Rotate passwords", type: "ROTATE", status: "FAILED", creationTimestamp: iso(60 * 5), subTasks: [{ resourceName: "w01-esx07.vcf.lab", username: "root", credentialType: "SSH", status: "FAILED" }, { resourceName: "w01-esx06.vcf.lab", username: "root", credentialType: "SSH", status: "SUCCESSFUL" }] },
  { id: "ct-2", name: "Rotate passwords", type: "ROTATE", status: "SUCCESSFUL", creationTimestamp: iso(60 * 24 * 5), subTasks: [1, 2, 3, 4, 5, 6].map((n) => ({ resourceName: `w01-esx0${n}.vcf.lab`, username: "root", credentialType: "SSH", status: "SUCCESSFUL" })) },
  { id: "ct-1", name: "Update auto-rotate policy", type: "UPDATE_AUTO_ROTATE_POLICY", status: "SUCCESSFUL", creationTimestamp: iso(60 * 24 * 41), subTasks: Array.from({ length: 12 }, () => ({ status: "SUCCESSFUL" })) },
];

// ---------------------------------------------------------------- Backups

const backup = {
  backupLocations: [{ server: "backup01.vcf.lab", port: 22, protocol: "SFTP", username: "svc-vcf-backup", directoryPath: "/backups/vcf-lab", sshFingerprint: "SHA256:qT3lY0m8hR2kJx7vWbN5cF1eZ9aG4uD6sP0oL8iK3yE" }],
  backupSchedules: [{ resourceType: "SDDC_MANAGER", takeScheduledBackups: true, frequency: "WEEKLY", daysOfWeek: ["MONDAY", "WEDNESDAY", "FRIDAY", "SUNDAY"], hourOfDay: 2, minuteOfHour: 30, takeBackupOnStateChange: true, retentionPolicy: { numberOfMostRecentBackups: 10, numberOfDaysOfHourlyBackups: 2, numberOfDaysOfDailyBackups: 15 } }],
  encryption: { passphrase: undefined },
  isConfigured: true,
};

const sddcTask = (name, type) => ({ id: `task-${Math.random().toString(16).slice(2, 10)}`, name, type, status: "IN_PROGRESS", creationTimestamp: new Date().toISOString() });

export default (r, { fail }) => {
  // ---- network pools
  r.get("/platform/vcf/network-pools", () => list(networkPools));
  r.get("/platform/vcf/network-pools/:id", ({ params }) => networkPools.find((p) => p.id === params.id) ?? fail(404, "Network pool not found", "NETWORK_POOL_NOT_FOUND"));
  r.get("/platform/vcf/network-pools/:id/networks", ({ params }) => list(networkPools.find((p) => p.id === params.id)?.networks ?? []));
  r.post("/platform/vcf/network-pools", ({ body }) => {
    const p = { id: `np-${Math.random().toString(16).slice(2, 8)}`, name: body?.name, networks: (body?.networks ?? []).map((n, i) => ({ id: `npn-${i}`, ...n, usedIps: [], freeIps: [] })) };
    networkPools.push(p);
    return { __status: 201, body: p };
  });
  r.del("/platform/vcf/network-pools/:id", ({ params }) => {
    if (["np-m01", "np-w01"].includes(params.id)) return fail(400, "Network pool is in use by one or more hosts", "NETWORK_POOL_IN_USE");
    const i = networkPools.findIndex((p) => p.id === params.id);
    if (i >= 0) networkPools.splice(i, 1);
    return undefined;
  });

  // ---- edge clusters (SDDC Manager)
  r.get("/platform/vcf/edge-clusters", () => list(edgeClusters));
  r.get("/platform/vcf/edge-clusters/:id", ({ params }) => edgeClusters.find((e) => e.id === params.id) ?? fail(404, "Edge cluster not found"));
  r.post("/platform/vcf-ops/edge-clusters/validations", () => ({ __status: 202, body: { id: "val-ec-1", executionStatus: "IN_PROGRESS", resultStatus: "UNKNOWN", validationChecks: [] } }));
  r.get("/platform/vcf/edge-clusters/validations/:id", ({ params }) => ({ id: params.id, executionStatus: "COMPLETED", resultStatus: "SUCCEEDED", validationChecks: [{ description: "Edge cluster spec", resultStatus: "SUCCEEDED" }] }));
  r.post("/platform/vcf-ops/edge-clusters", ({ body }) => ({ __status: 202, body: sddcTask(`Creating NSX Edge cluster ${body?.edgeClusterName ?? ""}`, "EDGE_CLUSTER_CREATE") }));

  // ---- NSX Managers (Rassvet's own list)
  r.get("/platform/nsx-managers", () =>
    nsxClusters.map((n) => ({ id: n.id, fqdn: n.vipFqdn, version: n.version, domains: (n.domains ?? []).map((d) => d.name), connected: true, error: null, auth: "user" })),
  );

  // ---- NSX Policy API passthrough: /platform/nsx/<manager>/<policy path…>
  // (the server's "*" wildcard isn't usable here, so every depth is listed)
  const nsxPath = (params) => "/" + Object.keys(params).filter((k) => /^p\d+$/.test(k)).sort((a, b) => a.slice(1) - b.slice(1)).map((k) => params[k]).join("/");
  const nsxHandler = (method) => ({ params, body }) => {
    const store = nsx[params.m];
    if (!store) return fail(404, "unknown NSX Manager");
    const path = nsxPath(params);
    if (method === "GET") {
      if (store.has(path)) return store.get(path);
      const kids = [...store.values()].filter((o) => o.parent_path === path);
      // A list is a collection name (plural); anything else that isn't stored is a 404.
      if (!kids.length && !/(s|services|rules|zones|clusters)$/.test(path)) return { __status: 404, body: { httpStatus: "NOT_FOUND", error_code: 500090, module_name: "common-services", error_message: `The path=[${path}] is invalid` } };
      return { results: kids, result_count: kids.length, sort_by: "display_name", sort_ascending: true };
    }
    if (method === "PATCH") {
      const cur = store.get(path) ?? meta(path);
      const next = { ...cur, ...body, _revision: (cur._revision ?? 0) + 1, _last_modified_time: Date.now() };
      if (Array.isArray(body?.rules)) {
        delete next.rules;
        for (const rl of body.rules) store.set(`${path}/rules/${rl.id}`, { ...meta(`${path}/rules/${rl.id}`), ...rl });
      }
      store.set(path, next);
      return undefined;
    }
    if (method === "DELETE") {
      if (path.startsWith("/infra/segments/") || path.startsWith("/infra/tier-1s/")) {
        // NSX refuses while something is connected.
        const used = [...store.values()].some((o) => o.connectivity_path === path) || (path.startsWith("/infra/segments/") && ["/infra/segments/seg-web", "/infra/segments/seg-app", "/infra/segments/seg-db"].includes(path));
        if (used) return { __status: 400, body: { httpStatus: "BAD_REQUEST", error_code: 503040, module_name: "Policy", error_message: `Cannot delete ${path.split("/").pop()}: it still has connected objects.` } };
      }
      for (const k of [...store.keys()]) if (k === path || k.startsWith(path + "/")) store.delete(k);
      return undefined;
    }
  };
  for (let depth = 1; depth <= 10; depth++) {
    const pat = "/platform/nsx/:m/" + Array.from({ length: depth }, (_, i) => `:p${i + 1}`).join("/");
    r.get(pat, nsxHandler("GET"));
    r.patch(pat, nsxHandler("PATCH"));
    r.del(pat, nsxHandler("DELETE"));
  }

  // ---- vCenter roles, privileges, permissions (vim)
  r.get("/platform/vim/:vc/roles", ({ params }) => roles[params.vc] ?? fail(404, "unknown vCenter"));
  r.get("/platform/vim/:vc/privileges", () => ({ groups: PRIV_GROUPS.map(([id, label]) => ({ id, label })).sort((a, b) => a.id.localeCompare(b.id)), privileges: PRIVILEGES }));
  r.post("/platform/vim/:vc/roles", ({ params, body }) => {
    const id = ++nextRole;
    roles[params.vc].push(custom(id, body.name.trim(), [...BASE, ...(body.privileges ?? [])]));
    return { __status: 201, body: { id } };
  });
  r.post("/platform/vim/:vc/roles/:id", ({ params, body }) => {
    const x = roles[params.vc].find((y) => y.id === Number(params.id));
    if (!x || x.system) return fail(400, "this role can't be changed");
    Object.assign(x, custom(x.id, body.name.trim(), [...BASE, ...(body.privileges ?? [])]));
    return undefined;
  });
  r.del("/platform/vim/:vc/roles/:id", ({ params }) => {
    const id = Number(params.id);
    if ((permsSet[params.vc] ?? []).some((p) => p.role === id)) return fail(400, "vCenter refused: The role is in use by one or more permissions.");
    roles[params.vc] = roles[params.vc].filter((y) => y.id !== id);
    return undefined;
  });
  r.get("/platform/vim/:vc/permissions/:type/:id", ({ params }) => {
    const all = permsSet[params.vc] ?? [];
    const here = all.filter((p) => p.entity === params.id).map((p) => ({ ...p, inherited: false }));
    const up = parentsOf(params.vc, params.type, params.id)
      .flatMap((e) => all.filter((p) => p.entity === e && p.propagate))
      .map((p) => ({ ...p, inherited: true }));
    return [...here, ...up];
  });
  r.post("/platform/vim/:vc/permissions/:type/:id", ({ params, body }) => {
    const all = (permsSet[params.vc] ??= []);
    const i = all.findIndex((p) => p.entity === params.id && p.principal === body.principal && p.group === !!body.group);
    const p = perm(body.principal.trim(), !!body.group, body.role, body.propagate ?? true, params.id, params.type, "");
    if (i >= 0) all[i] = { ...p, entity_name: all[i].entity_name };
    else all.push(p);
    return undefined;
  });
  r.del("/platform/vim/:vc/permissions/:type/:id", ({ params, query }) => {
    permsSet[params.vc] = (permsSet[params.vc] ?? []).filter((p) => !(p.entity === params.id && p.principal === query.get("principal") && String(p.group) === query.get("group")));
    return undefined;
  });

  // ---- key providers (vim + REST health)
  r.get("/platform/vim/:vc/key-providers", ({ params }) => keyProviders[params.vc] ?? []);
  r.get("/platform/vsphere/:vc/vcenter/crypto-manager/kms/providers", ({ params }) =>
    (keyProviders[params.vc] ?? []).map((p) => ({ provider: p.id, type: p.kind === "nativeProvider" ? "NATIVE" : "KMIP", health: kmsHealth[p.id] ?? "NONE" })),
  );
  r.post("/platform/vim/:vc/key-providers/:p/default", ({ params }) => {
    for (const p of keyProviders[params.vc] ?? []) p.default = p.id === params.p;
    return undefined;
  });
  r.get("/platform/vim/:vc/key-providers/:p/status", ({ params }) => (params.p === "kmip-hsm01" ? kmipStatus : { provider: params.p, overall: "gray", client_cert: null, servers: [] }));
  r.get("/platform/vim/:vc/key-providers/:p/servers/:s/certificate", ({ params }) => {
    const s = kmipStatus.servers.find((x) => x.name === params.s);
    return { certificate: PEM_SAMPLE, info: s?.cert ?? null, trusted: s?.vcenter_trusts_server ?? false };
  });
  r.post("/platform/vsphere/:vc/vcenter/crypto-manager/kms/providers", ({ params, body }) => {
    (keyProviders[params.vc] ??= []).push({ id: body?.provider, kind: "nativeProvider", default: false, has_backup: false, tpm_required: !!body?.constraints?.tpm_required, servers: [] });
    kmsHealth[body?.provider] = "OK";
    return undefined;
  });

  // ---- SDDC Manager certificates
  r.get("/platform/vcf/domains/:id/resource-certificates", ({ params }) => list(resourceCerts[params.id] ?? []));
  r.get("/platform/vcf/certificate-authorities", () => list(certificateAuthorities));
  r.get("/platform/vcf/domains/:id/csrs", ({ params }) => list(csrs[params.id] ?? []));
  r.put("/platform/vcf/domains/:id/csrs", ({ params }) => ({ __status: 202, body: sddcTask(`Generate CSRs for ${domains.find((d) => d.id === params.id)?.name}`, "CSR_GENERATION") }));
  r.put("/platform/vcf/domains/:id/certificates", () => ({ __status: 202, body: sddcTask("Generate certificates", "CERTIFICATE_GENERATION") }));
  r.patch("/platform/vcf/domains/:id/certificates", () => ({ __status: 202, body: sddcTask("Install certificates", "CERTIFICATE_INSTALLATION") }));

  // ---- vCenter certificates (REST)
  r.get("/platform/vsphere/:vc/vcenter/certificate-management/vcenter/tls", ({ params }) => vcTls[params.vc] ?? fail(404, "unknown vCenter"));
  r.get("/platform/vsphere/:vc/vcenter/certificate-management/vcenter/trusted-root-chains", ({ params }) => (rootChains[params.vc] ?? []).map((chain) => ({ chain })));
  r.get("/platform/vsphere/:vc/vcenter/certificate-management/vcenter/trusted-root-chains/:chain", () => ({ cert_chain: { cert_chain: [PEM_SAMPLE] } }));

  // ---- passwords
  r.get("/platform/vcf-ops/credentials", ({ query }) => {
    const t = query.get("resourceType");
    return list(t ? credentials.filter((c) => c.resource.resourceType === t) : credentials);
  });
  r.get("/platform/vcf-ops/credentials/tasks", () => list(credTasks));
  r.get("/platform/vcf-ops/credentials/tasks/:id", ({ params }) => credTasks.find((t) => t.id === params.id) ?? fail(404, "not found"));
  r.post("/platform/vcf-ops/credentials/rotate", ({ body }) => {
    const t = { id: `ct-${credTasks.length + 1}`, name: "Rotate passwords", type: "ROTATE", status: "IN_PROGRESS", creationTimestamp: new Date().toISOString(), subTasks: (body?.elements ?? []).map((e) => ({ resourceName: e.resourceName, status: "IN_PROGRESS" })) };
    credTasks.unshift(t);
    return { __status: 202, body: t };
  });
  r.post("/platform/vcf-ops/credentials/auto-rotate", ({ body }) => {
    for (const e of body?.elements ?? [])
      for (const c of credentials)
        if (c.resource.resourceName === e.resourceName && e.credentials?.some((x) => x.username === c.username))
          c.autoRotatePolicy = body.enabled ? { enableAutoRotatePolicy: true, frequencyInDays: body.frequencyInDays, nextSchedule: days(body.frequencyInDays) } : undefined;
    return { __status: 202, body: { id: `ct-${credTasks.length + 1}`, status: "IN_PROGRESS" } };
  });
  r.del("/platform/vcf/credentials/tasks/:id", ({ params }) => {
    const t = credTasks.find((x) => x.id === params.id);
    if (t) t.status = "CANCELLED";
    return undefined;
  });

  // ---- backups
  r.get("/platform/vcf/system/backup-configuration", () => ({ backupLocations: backup.backupLocations, backupSchedules: backup.backupSchedules, isConfigured: backup.isConfigured }));
  r.put("/platform/vcf/system/backup-configuration", ({ body }) => {
    if (body?.backupLocations) backup.backupLocations = body.backupLocations.map(({ password, ...l }) => l);
    if (body?.backupSchedules) backup.backupSchedules = body.backupSchedules;
    backup.isConfigured = true;
    return { __status: 202, body: sddcTask("Configure backup settings", "BACKUP_CONFIG") };
  });
  r.patch("/platform/vcf/system/backup-configuration", ({ body }) => {
    if (body?.backupSchedules) backup.backupSchedules = body.backupSchedules;
    return { __status: 202, body: sddcTask("Update backup schedule", "BACKUP_CONFIG") };
  });
  r.post("/platform/vcf/backups/tasks", () => ({ __status: 202, body: sddcTask("Back up SDDC Manager", "SDDC_MANAGER_BACKUP") }));
};
