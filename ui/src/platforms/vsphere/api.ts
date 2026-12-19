/**
 * vCenter Server (vSphere Automation REST API, `/api/...`) through the server's gateway at
 * `/api/platform/vsphere/<vc>/...`. A `vcenter` cloud has one vCenter (`vc`); a `vcf` cloud
 * has one per workload domain, and the pages show them all together.
 */
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import { api } from "@/lib/api";
import { useSession } from "@/lib/session";
import type { Status } from "@/components/ui";
import { POLL_MS } from "../vcf/api";

type Json = Parameters<typeof api.post>[1];

const base = (vc: string, path: string) => `/platform/vsphere/${encodeURIComponent(vc)}/${path}`;

export const vs = {
  get: <T>(vc: string, path: string) => api.get<T>(base(vc, path)),
  post: <T>(vc: string, path: string, body?: Json) => api.post<T>(base(vc, path), body),
  patch: <T>(vc: string, path: string, body?: Json) => api.patch<T>(base(vc, path), body),
  put: <T>(vc: string, path: string, body?: Json) => api.put<T>(base(vc, path), body),
  del: <T>(vc: string, path: string) => api.del<T>(base(vc, path)),
};

/**
 * vim25 operations through the server (`/api/platform/vim/<vc>/...`): snapshots, rename,
 * disk extend. Changes answer a task, which [`waitTask`] follows.
 */
const vimBase = (vc: string, path: string) => `/platform/vim/${encodeURIComponent(vc)}/${path}`;
export const vim = {
  get: <T>(vc: string, path: string) => api.get<T>(vimBase(vc, path)),
  post: <T>(vc: string, path: string, body?: Json) => api.post<T>(vimBase(vc, path), body),
  put: <T>(vc: string, path: string, body?: Json) => api.put<T>(vimBase(vc, path), body),
  del: <T>(vc: string, path: string) => api.del<T>(vimBase(vc, path)),
};

export interface VimTask {
  task: string;
  state: "queued" | "running" | "success" | "error" | string;
  progress?: number | null;
  error?: string | null;
}

/**
 * Follows a vCenter task until it ends (or `timeoutMs`): throws its error, or answers
 * `"running"` when it is still going at the timeout (it keeps running in vCenter).
 */
export async function waitTask(vc: string, started: { task: string }, timeoutMs = 120_000): Promise<"done" | "running"> {
  const until = Date.now() + timeoutMs;
  for (let wait = 800; Date.now() < until; wait = Math.min(wait * 1.5, 4000)) {
    const t = await vim.get<VimTask>(vc, `tasks/${encodeURIComponent(started.task)}`);
    if (t.state === "success") return "done";
    if (t.state === "error") throw new Error(t.error || "The vCenter task failed.");
    await new Promise((r) => setTimeout(r, wait));
  }
  return "running";
}

/** A vSphere Automation task (`cis/tasks/<id>`), started with `vmw-task=true`. */
export interface CisTask {
  status: "PENDING" | "RUNNING" | "BLOCKED" | "SUCCEEDED" | "FAILED" | string;
  description?: { default_message?: string };
  progress?: { total?: number; completed?: number; message?: { default_message?: string } };
  error?: { messages?: { default_message?: string }[] } | null;
}

/** Follows a vSphere Automation task like [`waitTask`] does a vim25 one. */
export async function waitCisTask(vc: string, task: string, timeoutMs = 300_000): Promise<"done" | "running"> {
  const until = Date.now() + timeoutMs;
  for (let wait = 1000; Date.now() < until; wait = Math.min(wait * 1.5, 5000)) {
    const t = await vs.get<CisTask>(vc, `cis/tasks/${encodeURIComponent(task)}`);
    if (t.status === "SUCCEEDED") return "done";
    if (t.status === "FAILED") throw new Error(t.error?.messages?.map((m) => m.default_message).filter(Boolean).join(" ") || "The vCenter task failed.");
    await new Promise((r) => setTimeout(r, wait));
  }
  return "running";
}

export interface Snapshot {
  snapshot: string;
  name: string;
  description: string;
  create_time: string;
  state: string;
  quiesced: boolean;
  children: Snapshot[];
}

export interface VcenterInfo {
  id: string;
  fqdn: string;
  domain_id: string | null;
  connected: boolean;
  error: string | null;
}

export interface Vcenter extends VcenterInfo {
  /** What the pages call it: the workload domain's name (VCF), else the vCenter's FQDN. */
  label: string;
  /** VCF: the management domain's vCenter (its VMs run VCF itself). */
  management: boolean;
}

/** The cloud's vCenter Servers, named after their workload domains on VCF. */
export function useVcenters() {
  const session = useSession().data;
  const vcf = session?.platform === "vcf";
  const list = useQuery({ queryKey: ["vsphere", "vcenters"], queryFn: () => api.get<VcenterInfo[]>("/platform/vcenters"), staleTime: 60_000 });
  const domains = useQuery({
    queryKey: ["vcf", "domains"],
    queryFn: async () => (await api.get<{ elements?: { id: string; name: string; type?: string }[] }>("/platform/vcf/domains")).elements ?? [],
    enabled: vcf,
  });
  const data = useMemo<Vcenter[] | undefined>(
    () =>
      list.data?.map((v) => {
        const d = vcf ? domains.data?.find((x) => x.id === v.domain_id) : undefined;
        return { ...v, label: d?.name || v.fqdn, management: d?.type === "MANAGEMENT" };
      }),
    [list.data, domains.data, vcf],
  );
  // Names and domain types known (on VCF they come with the domains list).
  const ready = !!list.data && (!vcf || !!domains.data || !!domains.error);
  return { ...list, data, ready, many: (list.data?.length ?? 0) > 1 };
}

/** A row of a list read from one of the vCenters. */
export type At<T> = T & { vc: string };

/**
 * The same list from every connected vCenter, merged. `errors` names the vCenters that
 * failed, so one unreachable domain doesn't hide the others.
 */
export function useAcross<T>(path: string, opts?: { poll?: (rows: T[]) => boolean; enabled?: boolean; vim?: boolean }) {
  const vcs = useVcenters();
  const connected = (vcs.data ?? []).filter((v) => v.connected);
  const results = useQueries({
    queries: connected.map((v) => ({
      queryKey: ["vsphere", v.id, opts?.vim ? `vim:${path}` : path],
      queryFn: () => (opts?.vim ? vim.get<T[]>(v.id, path) : vs.get<T[]>(v.id, path)),
      // Each vCenter's list is refreshed while something in it is in progress.
      refetchInterval: (q: { state: { data?: T[] } }) => (opts?.poll && q.state.data && opts.poll(q.state.data) ? POLL_MS : false),
      enabled: opts?.enabled ?? true,
    })),
  });
  const pending = !vcs.data || results.some((r) => r.isPending && r.fetchStatus !== "idle");
  // Recomputed when any vCenter's answer changes (not on every render: tables keep their state).
  const stamp = `${pending}|${connected.map((v) => v.id).join()}|${results.map((r) => r.dataUpdatedAt).join()}`;
  const rows = useMemo<At<T>[] | undefined>(
    () => (pending ? undefined : results.flatMap((r, i) => (r.data ?? []).map((x) => ({ ...x, vc: connected[i].id })))),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [stamp],
  );
  const errors = results
    .map((r, i) => (r.error ? `${connected[i].label}: ${r.error instanceof Error ? r.error.message : String(r.error)}` : null))
    .filter((x): x is string => !!x);
  const notSignedIn = (vcs.data ?? []).filter((v) => !v.connected).map((v) => `${v.label}: ${v.error ?? "not signed in"}`);
  return {
    rows,
    vcenters: vcs.data,
    many: vcs.many,
    loading: vcs.isPending || rows === undefined,
    fetching: vcs.isFetching || results.some((r) => r.isFetching),
    error: vcs.error ?? (errors.length || notSignedIn.length ? [...notSignedIn, ...errors].join(" · ") : null),
    refetch: () => {
      vcs.refetch();
      results.forEach((r) => r.refetch());
    },
  };
}

/** One resource of one vCenter. */
export function useVs<T>(vc: string | undefined, path: string | null, opts?: { poll?: (data: T | undefined) => boolean; retry?: boolean }) {
  return useQuery({
    queryKey: ["vsphere", vc, path],
    queryFn: () => vs.get<T>(vc!, path!),
    enabled: !!vc && !!path,
    refetchInterval: (q) => (opts?.poll && opts.poll(q.state.data) ? POLL_MS : false),
    retry: opts?.retry,
  });
}

export function useVsInvalidate() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: ["vsphere"] });
}

// ------------------------------------------------------------------ Types (vSphere REST)

export type PowerState = "POWERED_ON" | "POWERED_OFF" | "SUSPENDED";

export interface VmSummary {
  vm: string;
  name: string;
  power_state: PowerState;
  cpu_count?: number;
  memory_size_MiB?: number;
}

/** Where a disk or CD/DVD drive is plugged (vcenter.vm.hardware Disk.Info / Cdrom.Info): one of these, by its type. */
export interface DeviceAddress {
  ide?: { primary?: boolean; master?: boolean };
  scsi?: { bus?: number; unit?: number };
  sata?: { bus?: number; unit?: number };
  nvme?: { bus?: number; unit?: number };
}

/** "SCSI 0:1", "SATA 0:0", "IDE 1:0": the controller and the slot on it. */
export function deviceSlot(d: { type?: string } & DeviceAddress) {
  const a = d.scsi ?? d.sata ?? d.nvme;
  const at = a ? `${a.bus ?? 0}:${a.unit ?? 0}` : d.ide ? `${d.ide.primary === false ? 1 : 0}:${d.ide.master === false ? 1 : 0}` : "";
  return [d.type, at].filter(Boolean).join(" ");
}

/** "[DS-04] vm/vm.vmdk" → the datastore's name and the path on it. */
export function dsPath(file: string | undefined) {
  const m = /^\[([^\]]+)\]\s*(.*)$/.exec(file ?? "");
  return m ? { datastore: m[1], path: m[2] } : { datastore: "", path: file ?? "" };
}

export interface VmInfo {
  name: string;
  guest_OS?: string;
  power_state: PowerState;
  hardware?: { version?: string; upgrade_policy?: string };
  boot?: { type?: "BIOS" | "EFI" };
  cpu?: { count: number; cores_per_socket?: number; hot_add_enabled?: boolean };
  memory?: { size_MiB: number; hot_add_enabled?: boolean };
  disks?: Record<string, { label?: string; type?: string; capacity?: number; backing?: { vmdk_file?: string } } & DeviceAddress>;
  nics?: Record<string, { label?: string; mac_address?: string; mac_type?: string; state?: string; start_connected?: boolean; type?: string; backing?: { network?: string; network_name?: string; type?: string } }>;
  cdroms?: Record<string, { label?: string; type?: string; state?: string; start_connected?: boolean; backing?: { type?: string; iso_file?: string; host_device?: string; device_access_type?: string } } & DeviceAddress>;
  identity?: { instance_uuid?: string; bios_uuid?: string };
}

export interface GuestIdentity {
  name?: string;
  host_name?: string;
  ip_address?: string;
  family?: string;
  full_name?: { default_message?: string };
}

export interface Cluster {
  cluster: string;
  name: string;
  ha_enabled?: boolean;
  drs_enabled?: boolean;
}

export interface Host {
  host: string;
  name: string;
  connection_state?: string;
  power_state?: string;
}

export interface Datastore {
  datastore: string;
  name: string;
  type?: string;
  free_space?: number;
  capacity?: number;
}

export interface Network {
  network: string;
  name: string;
  type: "STANDARD_PORTGROUP" | "DISTRIBUTED_PORTGROUP" | "OPAQUE_NETWORK" | string;
}

export interface Folder {
  folder: string;
  name: string;
  type?: string;
}

export interface LibraryItem {
  id: string;
  name: string;
  type?: "ovf" | "vm-template" | "iso" | string;
  description?: string;
  size?: number;
  library_id?: string;
  creation_time?: string;
  last_modified_time?: string;
}

/** Content library items of every library of one vCenter (libraries → item ids → items). */
async function libraryItems(vc: string): Promise<LibraryItem[]> {
  const libs = await vs.get<string[]>(vc, "content/library");
  const ids = (await Promise.all(libs.map((l) => vs.get<string[]>(vc, `content/library/item?library_id=${encodeURIComponent(l)}`)))).flat();
  return Promise.all(ids.map((id) => vs.get<LibraryItem>(vc, `content/library/item/${encodeURIComponent(id)}`)));
}

export function useLibraryItems(vc?: string) {
  return useQuery({ queryKey: ["vsphere", vc, "library-items"], queryFn: () => libraryItems(vc!), enabled: !!vc });
}

/** Library items of every connected vCenter. */
export function useAllLibraryItems() {
  const vcs = useVcenters();
  const connected = (vcs.data ?? []).filter((v) => v.connected);
  const results = useQueries({ queries: connected.map((v) => ({ queryKey: ["vsphere", v.id, "library-items"], queryFn: () => libraryItems(v.id) })) });
  return {
    rows: vcs.data && results.every((r) => !r.isPending) ? results.flatMap((r, i) => (r.data ?? []).map((x) => ({ ...x, vc: connected[i].id }))) : undefined,
    error: results.find((r) => r.error)?.error ?? vcs.error,
    fetching: results.some((r) => r.isFetching),
    refetch: () => results.forEach((r) => r.refetch()),
    vcenters: vcs.data,
    many: vcs.many,
  };
}

/** `GET vcenter/vm/{vm}/tools`. */
export interface ToolsInfo {
  run_state?: "NOT_RUNNING" | "RUNNING" | "EXECUTING_SCRIPTS" | string;
  version_status?: "NOT_INSTALLED" | "CURRENT" | "UNMANAGED" | "TOO_OLD_UNSUPPORTED" | "SUPPORTED_OLD" | "SUPPORTED_NEW" | "TOO_NEW" | "BLACKLISTED" | string;
  version?: string;
  install_type?: string;
  upgrade_policy?: string;
}

/** `GET vcenter/storage/policies` item. */
export interface StoragePolicy {
  policy: string;
  name: string;
  description?: string;
}

/** `GET vcenter/vm/{vm}/storage/policy`. */
export interface VmStoragePolicy {
  vm_home?: string;
  disks?: Record<string, string>;
}

/** `GET vcenter/guest/customization-specs` item. */
export interface CustomizationSpec {
  name: string;
  description?: string;
  os_type?: "WINDOWS" | "LINUX" | string;
  last_modified?: string;
}

export interface TagCategory {
  id: string;
  name: string;
  description?: string;
  cardinality?: "SINGLE" | "MULTIPLE";
  associable_types?: string[];
}

export interface Tag {
  id: string;
  name: string;
  category_id: string;
  description?: string;
}

/** Tag categories and tags of one vCenter (`cis/tagging`: ids, then each item). */
async function tagging(vc: string): Promise<{ categories: TagCategory[]; tags: Tag[] }> {
  const [cids, tids] = await Promise.all([vs.get<string[]>(vc, "cis/tagging/category"), vs.get<string[]>(vc, "cis/tagging/tag")]);
  const [categories, tags] = await Promise.all([
    Promise.all(cids.map((id) => vs.get<TagCategory>(vc, `cis/tagging/category/${encodeURIComponent(id)}`))),
    Promise.all(tids.map((id) => vs.get<Tag>(vc, `cis/tagging/tag/${encodeURIComponent(id)}`))),
  ]);
  return { categories, tags };
}

export function useTagging(vc?: string) {
  return useQuery({ queryKey: ["vsphere", vc, "tagging"], queryFn: () => tagging(vc!), enabled: !!vc });
}

/** Tags and categories of every connected vCenter. */
export function useAllTagging() {
  const vcs = useVcenters();
  const connected = (vcs.data ?? []).filter((v) => v.connected);
  const results = useQueries({ queries: connected.map((v) => ({ queryKey: ["vsphere", v.id, "tagging"], queryFn: () => tagging(v.id) })) });
  const done = !!vcs.data && results.every((r) => !r.isPending);
  return {
    categories: done ? results.flatMap((r, i) => (r.data?.categories ?? []).map((x) => ({ ...x, vc: connected[i].id }))) : undefined,
    tags: done ? results.flatMap((r, i) => (r.data?.tags ?? []).map((x) => ({ ...x, vc: connected[i].id }))) : undefined,
    error: results.find((r) => r.error)?.error ?? vcs.error,
    fetching: results.some((r) => r.isFetching),
    refetch: () => results.forEach((r) => r.refetch()),
    vcenters: vcs.data,
    connected,
    many: vcs.many,
  };
}

// ------------------------------------------------------------------ Helpers

export function powerTone(p: PowerState | undefined): Status {
  return p === "POWERED_ON" ? "ok" : p === "SUSPENDED" ? "warn" : "off";
}

export function powerLabel(p: PowerState | undefined) {
  return p === "POWERED_ON" ? "Powered on" : p === "SUSPENDED" ? "Suspended" : p === "POWERED_OFF" ? "Powered off" : "—";
}

export function mib(n: number | undefined) {
  if (n === undefined) return "—";
  return n >= 1024 ? `${+(n / 1024).toFixed(1)} GiB` : `${n} MiB`;
}

export function bytes(n: number | undefined) {
  if (n === undefined || n === null) return "—";
  const u = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < u.length - 1) {
    v /= 1024;
    i++;
  }
  return i === 0 ? `${n} B` : `${v.toFixed(1)} ${u[i]}`;
}

export const NETWORK_TYPES: Record<string, string> = {
  STANDARD_PORTGROUP: "Standard port group",
  DISTRIBUTED_PORTGROUP: "Distributed port group",
  OPAQUE_NETWORK: "NSX segment",
};

/** Guest OS identifiers vCenter accepts, the common ones first. */
export const GUEST_OS: { value: string; label: string; group: string }[] = [
  { value: "UBUNTU_64", label: "Ubuntu Linux (64-bit)", group: "Linux" },
  { value: "RHEL_9_64", label: "Red Hat Enterprise Linux 9 (64-bit)", group: "Linux" },
  { value: "RHEL_8_64", label: "Red Hat Enterprise Linux 8 (64-bit)", group: "Linux" },
  { value: "ROCKYLINUX_64", label: "Rocky Linux (64-bit)", group: "Linux" },
  { value: "ALMALINUX_64", label: "AlmaLinux (64-bit)", group: "Linux" },
  { value: "DEBIAN_12_64", label: "Debian GNU/Linux 12 (64-bit)", group: "Linux" },
  { value: "SLES_15_64", label: "SUSE Linux Enterprise 15 (64-bit)", group: "Linux" },
  { value: "OTHER_5X_LINUX_64", label: "Other 5.x or later Linux (64-bit)", group: "Linux" },
  { value: "WINDOWS_2022_SRV_NEXT", label: "Microsoft Windows Server 2025 (64-bit)", group: "Windows" },
  { value: "WINDOWS_2019_SRV_NEXT", label: "Microsoft Windows Server 2022 (64-bit)", group: "Windows" },
  { value: "WINDOWS_9_SERVER_64", label: "Microsoft Windows Server 2016/2019 (64-bit)", group: "Windows" },
  { value: "WINDOWS_11_64", label: "Microsoft Windows 11 (64-bit)", group: "Windows" },
  { value: "WINDOWS_9_64", label: "Microsoft Windows 10 (64-bit)", group: "Windows" },
  { value: "FREEBSD_13_64", label: "FreeBSD 13 (64-bit)", group: "Other" },
  { value: "OTHER_64", label: "Other (64-bit)", group: "Other" },
];

export function guestLabel(id?: string) {
  if (!id) return "—";
  return GUEST_OS.find((g) => g.value === id)?.label ?? id.replace(/_/g, " ").toLowerCase().replace(/^\w/, (c) => c.toUpperCase());
}

/** A triggered vCenter alarm (vim25 `AlarmState`), names resolved by the server. */
export type AlarmState = {
  key: string;
  alarm: string;
  alarm_name: string;
  entity_type: string;
  entity: string;
  entity_name: string;
  /** `red`, `yellow`, `green` or `gray`. */
  status: string;
  time: string;
  acknowledged: boolean;
  acknowledged_by: string | null;
};

export type HostMaintenance = { host: string; maintenance: boolean };

/** A VM that has snapshots: how many, and the oldest and newest creation times. */
export type VmSnapshotSummary = { vm: string; name: string; count: number; oldest: string; newest: string };

/** A VM folder (vim25): parent (none for a datacenter's root VM folder) and contents. */
export type FolderInfo = { folder: string; name: string; parent: string | null; vms: number; folders: number; other: number };

/** Folders in tree order, each with its depth and path ("Production / Web"). */
export function folderTree<T extends FolderInfo>(list: T[]): { f: T; depth: number; path: string }[] {
  const ids = new Set(list.map((f) => f.folder));
  const kids = (p: string | null) => list.filter((f) => (p === null ? !f.parent || !ids.has(f.parent) : f.parent === p)).sort((a, b) => a.name.localeCompare(b.name));
  const out: { f: T; depth: number; path: string }[] = [];
  const walk = (p: string | null, depth: number, path: string) => {
    if (depth > 64) return;
    for (const f of kids(p)) {
      const here = path ? `${path} / ${f.name}` : f.name;
      out.push({ f, depth, path: here });
      walk(f.folder, depth + 1, here);
    }
  };
  walk(null, 0, "");
  return out;
}

/** A recent vCenter task (vim25 `TaskInfo`). */
export type RecentTask = {
  task: string;
  name: string;
  description_id: string;
  entity_type: string | null;
  entity: string | null;
  entity_name: string | null;
  /** `queued`, `running`, `success` or `error`. */
  state: string;
  progress: number | null;
  error: string | null;
  user: string | null;
  queue_time: string | null;
  start_time: string | null;
  complete_time: string | null;
};

/** One vCenter event (`kind` is the event class, e.g. `VmPoweredOnEvent`). */
export type VcEvent = { key: number; kind: string; time: string; user: string | null; message: string };

/** `PowerOnVM_Task` → "Power On VM". */
export function taskLabel(name: string) {
  return name
    .replace(/_Task$/, "")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2");
}

/** `GET vcenter/vm/{vm}/guest/networking/interfaces` (VMware Tools). */
export interface GuestInterface {
  mac_address?: string;
  nic?: string;
  ip?: { ip_addresses?: { ip_address: string; prefix_length: number; state?: string }[] };
}

/** `GET vcenter/vm/{vm}/guest/local-filesystem` (VMware Tools): keyed by mount point. */
export type GuestFilesystems = Record<string, { capacity: number; free_space: number; filesystem?: string }>;
