/**
 * What the command palette offers on vCenter, ESXi and VCF clouds (layout.md §4): the main
 * create action of each page, and the kinds of resources it can find. A create entry is shown
 * only when its page is in the session's menu (so it follows the platform and the admin role);
 * it opens `<page>?tab=<tab>&new=1`, which the page turns into its own create dialog
 * (`useNewParam`).
 */
import { api } from "@/lib/api";
import { tr } from "@/lib/i18n";
import type { ResourceKind } from "@/lib/palette";
import { clusterPath } from "./vsphere/ClusterDetail";
import { datastorePath } from "./vsphere/DatastoreDetail";
import { folderPath } from "./vsphere/Folders";
import { hostPath } from "./vsphere/HostDetail";
import { libraries, libraryPath } from "./vsphere/Libraries";
import { vmPath } from "./vsphere/VirtualMachines";
import { domainPath } from "./vcf/Inventory";
import { vcf } from "./vcf/api";
import { type FolderInfo, type VcenterInfo, vim, vs } from "./vsphere/api";

export interface PlatformCreate {
  id: string;
  /** English; translated when shown. The button's own words. */
  label: string;
  icon: string;
  /** The menu path of the page that holds the button. */
  page: string;
  /** Tab of the page whose button it is. */
  tab?: string;
  /** Instead of `?new=1`: a page of its own (a wizard). */
  to?: string;
  keywords?: string;
}

export const PLATFORM_CREATES: PlatformCreate[] = [
  // User screens.
  { id: "vs-new-vm", label: "Create virtual machine", icon: "rocket", page: "/vsphere/vms", to: "/vsphere/vms/new", keywords: "vm server deploy" },
  { id: "vs-upload", label: "Upload file", icon: "upload", page: "/vsphere/templates", tab: "items", keywords: "template iso ovf ova content library" },
  { id: "vs-new-library", label: "Create content library", icon: "plus", page: "/vsphere/templates", tab: "libraries", keywords: "template" },
  { id: "vs-import-spec", label: "Import spec", icon: "upload", page: "/vsphere/customization-specs", keywords: "customization guest sysprep cloud-init" },
  { id: "vs-new-folder", label: "Create folder", icon: "folder-plus", page: "/vsphere/folders", keywords: "vm folder" },
  { id: "vs-new-tag", label: "Create tag", icon: "plus", page: "/vsphere/tags", tab: "tags", keywords: "label" },
  { id: "vs-new-category", label: "Create category", icon: "plus", page: "/vsphere/tags", tab: "categories", keywords: "tag" },
  { id: "vs-new-attribute", label: "Add attribute", icon: "plus", page: "/vsphere/tags", tab: "attributes", keywords: "custom attribute field" },
  { id: "vs-new-policy", label: "New vSAN policy", icon: "plus", page: "/vsphere/storage-policies", keywords: "storage policy spbm" },
  { id: "vs-new-portgroup", label: "Create port group", icon: "plus", page: "/vsphere/networks", keywords: "network vlan distributed switch" },
  // vCenter administration.
  { id: "vs-new-cluster", label: "New cluster", icon: "plus", page: "/admin/vsphere/clusters", tab: "clusters", keywords: "vsphere ha drs" },
  { id: "vs-new-datacenter", label: "New datacenter", icon: "plus", page: "/admin/vsphere/clusters", tab: "datacenters" },
  { id: "vs-new-pool", label: "Create resource pool", icon: "plus", page: "/admin/vsphere/resource-pools", keywords: "cpu memory reservation" },
  { id: "vs-new-pod", label: "New datastore cluster", icon: "plus", page: "/admin/vsphere/datastore-clusters", keywords: "storage drs pod" },
  { id: "vs-new-alarm", label: "New usage alarm", icon: "plus", page: "/admin/vsphere/alarm-definitions", keywords: "alarm definition alert" },
  { id: "vs-new-role", label: "Create role", icon: "plus", page: "/admin/vsphere/roles", keywords: "privileges permissions" },
  { id: "vs-new-kms", label: "Add native key provider", icon: "plus", page: "/admin/vsphere/key-providers", keywords: "kms encryption nkp" },
  // SDDC Manager.
  { id: "vcf-new-domain", label: "Create workload domain", icon: "plus", page: "/admin/vcf/domains", keywords: "vi domain" },
  { id: "vcf-new-cluster", label: "Create cluster", icon: "plus", page: "/admin/vcf/clusters", keywords: "vcf cluster" },
  { id: "vcf-commission", label: "Commission hosts", icon: "plus", page: "/admin/vcf/hosts", keywords: "add esxi host" },
  { id: "vcf-new-pool", label: "Create network pool", icon: "plus", page: "/admin/vcf/network-pools", keywords: "vmotion vsan nfs ip" },
  { id: "vcf-new-edge", label: "Create edge cluster", icon: "plus", page: "/admin/vcf/edge-clusters", keywords: "nsx edge" },
  { id: "vcf-health", label: "Run health check", icon: "activity", page: "/admin/vcf/health", keywords: "sos health" },
  { id: "vcf-backup", label: "Back up now", icon: "archive", page: "/admin/vcf/backups", keywords: "backup sddc manager" },
  { id: "vcf-license", label: "Add license key", icon: "plus", page: "/admin/vcf/licenses", keywords: "license" },
  { id: "vcf-user", label: "Add user or group", icon: "plus", page: "/admin/vcf/users", keywords: "sso role" },
  { id: "vcf-image", label: "Import from cluster", icon: "plus", page: "/admin/vcf/cluster-images", keywords: "cluster image personality vlcm" },
  // NSX.
  { id: "nsx-new-segment", label: "New segment", icon: "plus", page: "/admin/vcf/nsx/segments", keywords: "nsx network logical switch" },
  { id: "nsx-new-t1", label: "New tier-1 gateway", icon: "plus", page: "/admin/vcf/nsx/gateways", tab: "t1", keywords: "nsx router t1" },
  { id: "nsx-new-policy", label: "New policy", icon: "plus", page: "/admin/vcf/nsx/firewall", tab: "policies", keywords: "nsx distributed firewall dfw" },
  { id: "nsx-new-group", label: "New IP address group", icon: "plus", page: "/admin/vcf/nsx/firewall", tab: "groups", keywords: "nsx distributed firewall dfw ip set" },
];

/** Where a create entry goes. */
export const createPath = (c: PlatformCreate) => c.to ?? `${c.page}?${c.tab ? `tab=${encodeURIComponent(c.tab)}&` : ""}new=1`;

// ------------------------------------------------------------------ resources

const enc = encodeURIComponent;
type Row = { vc: string; id: string; name: string };

/** Signed-in vCenters (cached by the palette for a minute, like the lists). */
async function vcenters(): Promise<VcenterInfo[]> {
  return (await api.get<VcenterInfo[]>("/platform/vcenters")).filter((v) => v.connected);
}

/** The same vCenter list from every signed-in vCenter; one that fails is skipped. */
async function across<T>(path: string, id: (r: T) => string, name: (r: T) => string, api: typeof vs | typeof vim = vs): Promise<Row[]> {
  const vcs = await vcenters();
  const all = await Promise.allSettled(vcs.map(async (v) => (await api.get<T[]>(v.id, path)).map((r) => ({ vc: v.id, id: id(r), name: name(r) }))));
  return all.flatMap((r) => (r.status === "fulfilled" ? r.value : []));
}

/** A list page row found by its ID (`?find=`). */
const findOn = (page: string, id: string) => `${page}?find=${enc(id)}`;

const VSPHERE: ResourceKind<Row>[] = [
  {
    kind: tr("Virtual machine"),
    aliases: ["vm", "virtual machine", "server"],
    icon: "server",
    list: () => across<{ vm: string; name: string }>("vcenter/vm", (r) => r.vm, (r) => r.name),
    path: (r) => vmPath(r.vc, r.id),
  },
  {
    kind: tr("Datastore"),
    aliases: ["datastore", "ds"],
    icon: "hard-drive",
    list: () => across<{ datastore: string; name: string }>("vcenter/datastore", (r) => r.datastore, (r) => r.name),
    path: (r) => datastorePath(r.vc, r.id),
  },
  {
    kind: tr("Network"),
    aliases: ["network", "port group", "pg"],
    icon: "network",
    list: () => across<{ network: string; name: string }>("vcenter/network", (r) => r.network, (r) => r.name),
    path: (r) => findOn("/vsphere/networks", r.name),
  },
  {
    kind: tr("Folder"),
    aliases: ["folder"],
    icon: "folder",
    list: () => across<FolderInfo>("folders", (r) => r.folder, (r) => r.name, vim),
    path: (r) => folderPath(r.vc, r.id),
  },
  {
    kind: tr("Content library"),
    aliases: ["library", "content library"],
    icon: "library",
    list: async () => {
      const all = await Promise.allSettled((await vcenters()).map(async (v) => (await libraries(v.id)).map((l) => ({ vc: v.id, id: l.id, name: l.name }))));
      return all.flatMap((r) => (r.status === "fulfilled" ? r.value : []));
    },
    path: (r) => libraryPath(r.vc, r.id),
  },
];

/** Admin screens: only for the platform's admins. */
const VSPHERE_ADMIN: ResourceKind<Row>[] = [
  {
    kind: tr("ESXi host"),
    aliases: ["host", "esxi"],
    icon: "server",
    list: () => across<{ host: string; name: string }>("vcenter/host", (r) => r.host, (r) => r.name),
    path: (r) => hostPath(r.vc, r.id),
  },
  {
    kind: tr("Cluster"),
    aliases: ["cluster"],
    icon: "boxes",
    list: () => across<{ cluster: string; name: string }>("vcenter/cluster", (r) => r.cluster, (r) => r.name),
    path: (r) => clusterPath(r.vc, r.id),
  },
  {
    kind: tr("Resource pool"),
    aliases: ["resource pool", "pool", "rp"],
    icon: "layers",
    list: () => across<{ resource_pool: string; name: string }>("vcenter/resource-pool", (r) => r.resource_pool, (r) => r.name),
    path: (r) => findOn("/admin/vsphere/resource-pools", r.name),
  },
];

type VcfRow = { id: string; name?: string; fqdn?: string };
const vcfList = async (path: string) => (await vcf.get<{ elements?: VcfRow[] }>(path)).elements ?? [];

/** SDDC Manager (VCF admins). */
const VCF_ADMIN: ResourceKind<VcfRow>[] = [
  {
    kind: tr("Workload domain"),
    aliases: ["domain", "workload domain", "wld"],
    icon: "layers",
    get: (id) => vcf.get<VcfRow>(`domains/${enc(id)}`),
    list: () => vcfList("domains"),
    path: (r) => domainPath(r.id),
  },
  {
    kind: tr("VCF host"),
    aliases: ["vcf host", "commissioned host"],
    icon: "server",
    get: (id) => vcf.get<VcfRow>(`hosts/${enc(id)}`),
    list: () => vcfList("hosts"),
    name: (r) => r.fqdn ?? r.name,
    path: (r) => findOn("/admin/vcf/hosts", r.id),
  },
  {
    kind: tr("VCF cluster"),
    aliases: ["vcf cluster"],
    icon: "boxes",
    get: (id) => vcf.get<VcfRow>(`clusters/${enc(id)}`),
    list: () => vcfList("clusters"),
    path: (r) => findOn("/admin/vcf/clusters", r.id),
  },
];

/** The kinds the palette searches on this platform (the admin ones only for its admins). */
export function platformResources(platform: string, admin: boolean): ResourceKind[] {
  if (platform === "openstack" || platform === "esxi") return [];
  return [...VSPHERE, ...(admin ? VSPHERE_ADMIN : []), ...(admin && platform === "vcf" ? VCF_ADMIN : [])] as ResourceKind[];
}
