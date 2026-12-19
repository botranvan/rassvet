/**
 * VMware Cloud Foundation: the SDDC Manager public API (`/v1`), reached through the server's
 * gateway at `/api/platform/vcf/…` (the access token stays on the server).
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import type { Status } from "@/components/ui";

type Json = Parameters<typeof api.post>[1];

export const vcf = {
  get: <T>(path: string) => api.get<T>(`/platform/vcf/${path}`),
  post: <T>(path: string, body?: Json) => api.post<T>(`/platform/vcf/${path}`, body),
  put: <T>(path: string, body?: Json) => api.put<T>(`/platform/vcf/${path}`, body),
  patch: <T>(path: string, body?: Json) => api.patch<T>(`/platform/vcf/${path}`, body),
  del: <T>(path: string, body?: Json) => api.del<T>(`/platform/vcf/${path}`, body),
};

interface Page<T> {
  elements?: T[];
}

/** A list resource (`{"elements": [...]}`), cached under `["vcf", path]`. `poll`: refreshed every 4 s while it is true (something in progress). */
export function useVcfList<T>(path: string, opts?: { poll?: (rows: T[]) => boolean; enabled?: boolean }) {
  return useQuery({
    queryKey: ["vcf", path],
    queryFn: async () => (await vcf.get<Page<T>>(path)).elements ?? [],
    refetchInterval: (q) => (opts?.poll && q.state.data && opts.poll(q.state.data) ? POLL_MS : false),
    enabled: opts?.enabled ?? true,
  });
}

export function useVcfInvalidate() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: ["vcf"] });
}

export interface Ref {
  id: string;
  name?: string;
  fqdn?: string;
}

export interface Domain {
  id: string;
  name: string;
  type?: "MANAGEMENT" | "VI" | string;
  status?: string;
  ssoName?: string;
  vcenters?: Ref[];
  clusters?: Ref[];
  nsxtCluster?: { id: string; vipFqdn?: string };
}

export interface Cluster {
  id: string;
  name: string;
  domain?: Ref;
  hosts?: Ref[];
  status?: string;
  primaryDatastoreName?: string;
  primaryDatastoreType?: string;
  isStretched?: boolean;
  isDefault?: boolean;
}

export interface Capacity {
  totalCapacityMB?: number;
  usedCapacityMB?: number;
}

export interface Host {
  id: string;
  fqdn?: string;
  status?: string;
  esxiVersion?: string;
  hardwareVendor?: string;
  hardwareModel?: string;
  storageType?: string;
  ipAddresses?: { ipAddress: string; type?: string }[];
  domain?: Ref;
  cluster?: Ref;
  networkPool?: Ref;
  cpu?: { cores?: number; frequencyMHz?: number; usedFrequencyMHz?: number };
  memory?: Capacity;
  storage?: Capacity;
}

export interface PoolNetwork {
  id?: string;
  type: string;
  vlanId?: number;
  mtu?: number;
  subnet?: string;
  mask?: string;
  gateway?: string;
  ipPools?: { start: string; end: string }[];
  freeIps?: string[];
  usedIps?: string[];
}

export interface NetworkPool {
  id: string;
  name: string;
  networks?: PoolNetwork[];
}

export interface EdgeCluster {
  id: string;
  name: string;
  nsxtCluster?: { id: string; vipFqdn?: string };
  edgeNodes?: { id?: string; hostName?: string }[];
}

export interface Vcenter {
  id: string;
  fqdn?: string;
  ipAddress?: string;
  version?: string;
  domain?: Ref;
}

export interface NsxCluster {
  id: string;
  vipFqdn?: string;
  vip?: string;
  version?: string;
  status?: string;
  domains?: Ref[];
  nodes?: { fqdn?: string; ipAddress?: string }[];
}

export interface Bundle {
  id: string;
  type?: string;
  version?: string;
  description?: string;
  releasedDate?: string;
  sizeMB?: number;
  downloadStatus?: string;
  isCumulative?: boolean;
  components?: { type?: string; fromVersion?: string; toVersion?: string; description?: string }[];
}

export interface Task {
  id: string;
  name?: string;
  type?: string;
  status?: string;
  creationTimestamp?: string;
  completionTimestamp?: string;
  isCancellable?: boolean;
  isRetryable?: boolean;
  errors?: { message?: string; errorCode?: string }[];
  subTasks?: { name?: string; description?: string; status?: string }[];
  resources?: { resourceId?: string; type?: string; name?: string }[];
}

/** How often a list is refreshed while something in it is in progress (as OpenStack lists). */
export const POLL_MS = 4000;

/** An SDDC Manager / vCenter status word of work still running (tasks, upgrades, checks). */
export function inProgress(s: string | undefined) {
  return ["IN_PROGRESS", "RUNNING", "PROCESSING", "CANCELLING", "QUEUED"].includes((s ?? "").toUpperCase());
}

/** LED of an SDDC Manager status word. */
export function statusTone(s: string | undefined): Status {
  const v = (s ?? "").toUpperCase();
  if (["ACTIVE", "ASSIGNED", "SUCCESSFUL", "SUCCESS", "STABLE", "SUCCEEDED", "COMPLETED", "COMPLETED_WITH_SUCCESS", "NEVER_EXPIRES", "DEPOT_CONNECTION_SUCCESSFUL"].includes(v)) return "ok";
  if (["FAILED", "ERROR", "UNASSIGNED_UNUSEABLE", "CANCELLED", "COMPLETED_WITH_FAILURE", "EXPIRED", "DEPOT_CONNECTION_FAILURE"].includes(v)) return "error";
  if (!v) return "off";
  return "warn";
}

/** `IN_PROGRESS` → `In progress`. */
const LABELS: Record<string, string> = {
  VI: "VI",
  MANAGEMENT: "Management",
  UNASSIGNED_USEABLE: "Free",
  UNASSIGNED_UNUSEABLE: "Unusable",
  SDDC_MANAGER: "SDDC Manager",
  VMWARE_SOFTWARE: "VMware software",
  VCENTER: "vCenter Server",
  PSC: "vCenter SSO",
  NSXT_MANAGER: "NSX Manager",
  NSXT_EDGE: "NSX Edge",
  ESXI: "ESXi",
  VRSLCM: "Aria Suite Lifecycle",
  SSO: "SSO",
  SSH: "SSH",
  API: "API",
  SFTP: "SFTP",
  VSAN: "vSAN",
  WCP: "vSphere Supervisor",
  NSXT: "NSX",
  VCENTER_SERVER: "vCenter Server",
  NEVER_EXPIRES: "Never expires",
  COMPLETED_WITH_SUCCESS: "Completed",
  COMPLETED_WITH_FAILURE: "Failed",
  DEPOT_CONNECTION_SUCCESSFUL: "Connected",
  DEPOT_CONNECTION_FAILURE: "Connection failed",
};

export function words(s: string | undefined): string {
  if (!s) return "—";
  if (LABELS[s]) return LABELS[s];
  const t = s.replace(/_/g, " ").toLowerCase();
  return t.charAt(0).toUpperCase() + t.slice(1);
}

export function pct(c: Capacity | undefined): number | null {
  if (!c?.totalCapacityMB) return null;
  return Math.round(((c.usedCapacityMB ?? 0) / c.totalCapacityMB) * 100);
}
