/**
 * NSX Managers of a VCF instance through the server's gateway at `/api/platform/nsx/<id>/...`
 * (NSX Policy API `/policy/api/v1/...`): segments, tier-1 gateways (tier-0 gateways, edge
 * clusters and transport zones listed), distributed firewall policies (each with its page of
 * rules), groups. The NSX Manager in use is kept in the URL (`?manager=`).
 *
 * Edits read the object, apply the change and send it back whole: a PATCH of a security policy
 * or rule replaces it entirely in NSX, so nothing the form doesn't show is lost.
 */
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { type Column, DataTable } from "@/components/DataTable";
import { MultiPicker, Picker } from "@/components/Picker";
import { Badge, Button, ErrorNotice, Field, Icon, Input, PageHeader, Switch, Tabs, Textarea } from "@/components/ui";
import { ApiError, api } from "@/lib/api";
import { tr } from "@/lib/i18n";
import { useTab, useNewParam } from "@/lib/useTab";
import { words } from "./api";
import { PlatformAction } from "./common";

type Json = Parameters<typeof api.post>[1];
type Obj = Record<string, unknown> & { id: string; display_name?: string; description?: string; path?: string };

const base = (m: string, path: string) => `/platform/nsx/${encodeURIComponent(m)}/${path}`;
const enc = encodeURIComponent;
export const nsx = {
  get: <T,>(m: string, path: string) => api.get<T>(base(m, path)),
  patch: <T,>(m: string, path: string, body: Json) => api.patch<T>(base(m, path), body),
  del: <T,>(m: string, path: string) => api.del<T>(base(m, path)),
};

export interface NsxManager {
  id: string;
  fqdn: string;
  version: string | null;
  domains: string[];
  connected: boolean;
  error: string | null;
  auth: "user" | "service";
}

const SITE = "infra/sites/default/enforcement-points/default";
const DOMAIN = "infra/domains/default";

/** Every page of a Policy API list (`results`, `cursor`), at most 20 pages of 1000. */
async function listAll<T>(m: string, path: string): Promise<T[]> {
  const out: T[] = [];
  let cursor: string | undefined;
  for (let i = 0; i < 20; i++) {
    const q = cursor ? `?cursor=${enc(cursor)}` : "";
    const r = await nsx.get<{ results?: T[]; cursor?: string }>(m, path + q);
    out.push(...(r.results ?? []));
    if (!r.cursor) break;
    cursor = r.cursor;
  }
  return out;
}

function useList<T>(m: string, path: string, enabled = true) {
  return useQuery({ queryKey: ["nsx", m, path], queryFn: () => listAll<T>(m, path), enabled: !!m && enabled, retry: false });
}

/** Fields NSX computes: never sent back. */
const READ_ONLY = new Set(["path", "parent_path", "relative_path", "realization_id", "unique_id", "marked_for_delete", "overridden", "rule_id", "children", "type", "is_default", "internal_sequence_number", "remote_path", "origin_site_id", "owner_id"]);
function strip(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(strip);
  if (v && typeof v === "object") {
    return Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([k]) => !k.startsWith("_") && !READ_ONLY.has(k)).map(([k, x]) => [k, strip(x)]));
  }
  return v;
}

/** Reads the object (when it exists), applies `changes` and sends the whole object back. */
async function save(m: string, path: string, changes: Record<string, unknown>, opts?: { withRules?: string }) {
  let cur: Record<string, unknown> = {};
  try {
    cur = await nsx.get<Record<string, unknown>>(m, path);
  } catch (e) {
    if (!(e instanceof ApiError && e.status === 404)) throw e;
  }
  const next: Record<string, unknown> = { ...cur, ...changes };
  // A security policy PATCH replaces its rules too: send the current ones back.
  if (opts?.withRules && Object.keys(cur).length) next.rules = await listAll<Obj>(m, opts.withRules);
  return nsx.patch(m, path, strip(next) as Json);
}

/** An NSX id from a display name: letters, digits, `-` and `_`. */
export function idFrom(name: string, taken: string[]) {
  const b = name.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "item";
  let id = b;
  for (let i = 2; taken.includes(id); i++) id = `${b}-${i}`;
  return id;
}

const NAME = /^[^<>&"']{1,255}$/;
const CIDR4 = /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\/(?:3[0-2]|[12]?\d)$/;
const CIDR6 = /^[0-9A-Fa-f:]{2,39}\/(?:12[0-8]|1[01]\d|\d?\d)$/;
const IP4 = /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$/;
const cidrOk = (s: string) => CIDR4.test(s) || CIDR6.test(s);
const split = (s: string) => s.split(/[\s,]+/).filter(Boolean);
/** `10.0.0.10-10.0.0.50`, a CIDR, or one address. */
const rangeOk = (s: string) => {
  const [a, b, ...rest] = s.split("-");
  if (rest.length) return false;
  return b === undefined ? IP4.test(a) || cidrOk(a) : IP4.test(a) && IP4.test(b);
};
const vlanOk = (s: string) => {
  const [a, b, ...rest] = s.split("-").map(Number);
  const one = (n: number) => Number.isInteger(n) && n >= 0 && n <= 4094;
  return !rest.length && one(a) && (b === undefined || (one(b) && b > a));
};
const last = (p?: unknown) => (typeof p === "string" ? p.split("/").pop() ?? p : "");

/** Readable names of NSX enum values: rule actions and directions, transport zone types, gateway and edge cluster modes. */
const ENUM_LABEL: Record<string, string> = {
  ALLOW: "Allow",
  DROP: "Drop",
  REJECT: "Reject",
  JUMP_TO_APPLICATION: "Jump to application",
  IN_OUT: "In and out",
  IN: "In",
  OUT: "Out",
  OVERLAY_BACKED: "Overlay",
  OVERLAY_STANDARD: "Overlay",
  OVERLAY_ENS: "Overlay (enhanced datapath)",
  VLAN_BACKED: "VLAN",
  ACTIVE_ACTIVE: "Active-active",
  ACTIVE_STANDBY: "Active-standby",
  PREEMPTIVE: "Preemptive",
  NON_PREEMPTIVE: "Non-preemptive",
  EDGE_NODE: "Edge node",
  PUBLIC_CLOUD_GATEWAY_NODE: "Public cloud gateway",
};
const labelOf = (v?: string) => (v ? (ENUM_LABEL[v] ? tr(ENUM_LABEL[v]) : words(v)) : undefined);

/** The NSX Manager picker (the choice is kept in the URL as `?manager=`) and the managers list. */
function useManager() {
  const q = useQuery({ queryKey: ["nsx", "managers"], queryFn: () => api.get<NsxManager[]>("/platform/nsx-managers"), retry: false });
  const [params, setParams] = useSearchParams();
  const picked = params.get("manager") ?? "";
  const pick = (v: string) =>
    setParams(
      (p) => {
        const next = new URLSearchParams(p);
        next.set("manager", v);
        return next;
      },
      { replace: true },
    );
  const ok = q.data?.filter((m) => m.connected) ?? [];
  // The manager a link names wins, even when it is down (its error shows); else the first one signed in.
  const id = (q.data?.some((m) => m.id === picked) ? picked : "") || ok[0]?.id || "";
  const many = (q.data?.length ?? 0) > 1;
  const picker = many ? (
    <div className="flex items-center gap-2">
      <label htmlFor="nsx-manager" className="shrink-0 text-sm text-muted">
        {tr("NSX Manager")}
      </label>
      <Picker
        id="nsx-manager"
        className="w-72"
        value={id}
        onChange={pick}
        options={(q.data ?? []).map((m) => ({ value: m.id, label: m.fqdn, description: [m.domains.join(", "), m.connected ? m.version : m.error].filter(Boolean).join(" · "), disabled: m.connected ? false : m.error || tr("Not signed in") }))}
      />
    </div>
  ) : null;
  const down = (q.data ?? []).filter((m) => !m.connected);
  const notice = (
    <>
      <ErrorNotice error={q.error} className="mb-4" />
      {q.data && q.data.length === 0 && <p className="mb-4 text-sm text-muted">{tr("The SDDC Manager lists no NSX Manager.")}</p>}
      {down.map((m) => (
        <p key={m.id} className="mb-4 rounded-md border border-line bg-surface px-3 py-2 text-xs text-muted">
          {tr("Not signed in to NSX Manager {fqdn}: {error}", { fqdn: m.fqdn, error: m.error ?? "" })}
        </p>
      ))}
    </>
  );
  return { id, picker, notice, many, loading: q.isPending, manager: q.data?.find((m) => m.id === id) };
}

/* ------------------------------------------------------------------ segments */

interface Segment extends Obj {
  connectivity_path?: string;
  transport_zone_path?: string;
  vlan_ids?: string[];
  subnets?: { gateway_address?: string; dhcp_ranges?: string[]; network?: string }[];
  admin_state?: string;
}
interface TransportZone extends Obj {
  tz_type?: string;
}

export function NsxSegments() {
  const m = useManager();
  const segs = useList<Segment>(m.id, "infra/segments");
  const t1 = useList<Obj>(m.id, "infra/tier-1s");
  const t0 = useList<Obj>(m.id, "infra/tier-0s");
  const tzs = useList<TransportZone>(m.id, `${SITE}/transport-zones`);
  const [op, setOp] = useState<"new" | { edit: Segment } | { del: Segment } | null>(null);
  useNewParam(() => setOp("new"));
  const gwName = (p?: string) => [...(t1.data ?? []), ...(t0.data ?? [])].find((g) => g.path === p)?.display_name ?? last(p);
  const tzName = (p?: string) => tzs.data?.find((t) => t.path === p)?.display_name ?? last(p);
  const addresses = (x: Segment) => x.subnets?.map((s) => s.gateway_address).filter(Boolean).join(", ");
  const cols: Column<Segment>[] = [
    { key: "name", header: tr("Name"), cell: (x) => <span className="font-medium">{x.display_name || x.id}</span>, value: (x) => x.display_name || x.id },
    { key: "gw", header: tr("Connected gateway"), cell: (x) => (x.connectivity_path ? gwName(x.connectivity_path) : <span className="text-muted">{tr("None")}</span>), value: (x) => (x.connectivity_path ? gwName(x.connectivity_path) : tr("None")) },
    { key: "subnet", header: tr("Gateway address"), mono: true, cell: (x) => addresses(x) || "—", value: addresses },
    { key: "vlan", header: tr("VLAN"), width: "8rem", cell: (x) => x.vlan_ids?.join(", ") || "—", value: (x) => x.vlan_ids?.join(", ") },
    { key: "tz", header: tr("Transport zone"), cell: (x) => tzName(x.transport_zone_path) || "—", value: (x) => tzName(x.transport_zone_path) },
    { key: "id", header: tr("ID"), mono: true, cell: (x) => x.id, value: (x) => x.id },
  ];
  return (
    <>
      <PageHeader title={tr("Segments")} description={tr("NSX segments of the workload domains: the networks virtual machines connect to. A segment connected to a tier-1 gateway is routed; one without a gateway is isolated.")}
        actions={
          <>
            {m.picker}
            <Button variant="primary" disabled={!m.id} onClick={() => setOp("new")}>
              <Icon name="plus" />
              {tr("New segment")}
            </Button>
          </>
        }
      />
      {m.notice}
      <ErrorNotice error={segs.error} className="mb-4" />
      <DataTable
        rows={m.id ? segs.data : []}
        columns={cols}
        rowKey={(x) => x.id}
        loading={!!m.id && segs.isPending}
        tableId="nsx-segments" empty={tr("No segments.")}
        noun={tr("segments")}
        rowLabel={(x) => x.display_name ?? x.id}
        onRefresh={() => segs.refetch()}
        refreshing={segs.isFetching}
        rowActions={(x) => [
          { label: tr("Edit"), icon: "pencil", onSelect: () => setOp({ edit: x }) },
          { label: tr("Delete"), icon: "trash", danger: true, onSelect: () => setOp({ del: x }) },
        ]}
      />
      {(op === "new" || (op && "edit" in op)) && (
        <SegmentDialog m={m.id} cur={op === "new" ? undefined : op.edit} taken={(segs.data ?? []).map((s) => s.id)} gateways={t1.data ?? []} tzs={tzs.data ?? []} onClose={() => setOp(null)} />
      )}
      {op && typeof op === "object" && "del" in op && (
        <PlatformAction scope="nsx" danger onClose={() => setOp(null)} title={tr("Delete segment {name}", { name: op.del.display_name ?? op.del.id })} submitLabel={tr("Delete")} done={tr("Segment deleted")} run={() => nsx.del(m.id, `infra/segments/${enc(op.del.id)}`)}>
          <p className="text-sm">{tr("NSX refuses while virtual machines or other objects are connected to it.")}</p>
        </PlatformAction>
      )}
    </>
  );
}

function SegmentDialog({ m, cur, taken, gateways, tzs, onClose }: { m: string; cur?: Segment; taken: string[]; gateways: Obj[]; tzs: TransportZone[]; onClose: () => void }) {
  const [name, setName] = useState(cur?.display_name ?? "");
  const [desc, setDesc] = useState(cur?.description ?? "");
  const [gw, setGw] = useState(cur?.connectivity_path ?? "");
  const [tz, setTz] = useState(cur?.transport_zone_path ?? tzs.find((t) => t.tz_type?.startsWith("OVERLAY"))?.path ?? "");
  const [cidr, setCidr] = useState(cur?.subnets?.[0]?.gateway_address ?? "");
  const [dhcp, setDhcp] = useState((cur?.subnets?.[0]?.dhcp_ranges ?? []).join(", "));
  const [vlans, setVlans] = useState((cur?.vlan_ids ?? []).join(", "));
  const vlanTz = tzs.find((t) => t.path === tz)?.tz_type?.startsWith("VLAN") ?? false;
  const ranges = split(dhcp);
  const vl = split(vlans);
  const errs = {
    name: !NAME.test(name.trim()),
    cidr: !!cidr && !cidrOk(cidr.trim()),
    dhcp: ranges.length > 99 || ranges.some((r) => !rangeOk(r)) || (ranges.length > 0 && !cidr),
    vlan: vlanTz ? vl.length === 0 || vl.some((v) => !vlanOk(v)) : vl.length > 0,
  };
  const id = cur?.id ?? idFrom(name, taken);
  return (
    <PlatformAction
      scope="nsx"
      size="md"
      onClose={onClose}
      title={cur ? tr("Edit segment {name}", { name: cur.display_name ?? cur.id }) : tr("New segment")}
      submitLabel={cur ? tr("Save") : tr("Create")}
      canSubmit={!Object.values(errs).some(Boolean) && (!!tz || !!cur)}
      done={cur ? tr("Segment saved") : tr("Segment created")}
      run={() =>
        save(m, `infra/segments/${enc(id)}`, {
          resource_type: "Segment",
          display_name: name.trim(),
          description: desc.trim(),
          ...(vlanTz ? {} : { connectivity_path: gw || undefined }),
          ...(cur ? {} : { transport_zone_path: tz || undefined }),
          vlan_ids: vlanTz ? vl : undefined,
          subnets: cidr ? [{ gateway_address: cidr.trim(), ...(ranges.length ? { dhcp_ranges: ranges } : {}) }] : [],
        })
      }
    >
      <div className="space-y-4">
        <Field label={tr("Name")} hint={cur ? undefined : tr("ID: {id}", { id })}>{(fid) => <Input id={fid} value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />}</Field>
        <Field label={tr("Transport zone")} hint={cur ? tr("Fixed once the segment exists") : undefined}>
          {(fid) => <Picker id={fid} value={tz} onChange={setTz} disabled={!!cur} options={tzs.map((t) => ({ value: t.path ?? t.id, label: t.display_name ?? t.id, description: labelOf(t.tz_type) }))} />}
        </Field>
        {vlanTz ? (
          <Field label={tr("VLAN IDs")} hint={errs.vlan ? tr("VLAN IDs 0 to 4094 or ranges such as 100-110, separated by commas") : undefined}>
            {(fid) => <Input id={fid} value={vlans} onChange={(e) => setVlans(e.target.value)} placeholder="120" autoComplete="off" />}
          </Field>
        ) : (
          <Field label={tr("Connected gateway")}>
            {(fid) => <Picker id={fid} value={gw} onChange={setGw} clearable placeholder={tr("None (isolated)")} options={gateways.map((g) => ({ value: g.path ?? g.id, label: g.display_name ?? g.id, description: tr("Tier-1 gateway") }))} />}
          </Field>
        )}
        <Field label={tr("Gateway address")} hint={errs.cidr ? tr("An address with its prefix length, such as 10.10.10.1/24") : tr("The gateway's address and prefix length on this segment")}>
          {(fid) => <Input id={fid} value={cidr} onChange={(e) => setCidr(e.target.value)} placeholder="10.10.10.1/24" autoComplete="off" />}
        </Field>
        <Field label={tr("DHCP ranges")} hint={errs.dhcp ? tr("Ranges such as 10.10.10.100-10.10.10.200 (needs a gateway address)") : tr("Optional; needs a DHCP profile on the gateway or segment in NSX")}>
          {(fid) => <Input id={fid} value={dhcp} onChange={(e) => setDhcp(e.target.value)} placeholder="10.10.10.100-10.10.10.200" autoComplete="off" />}
        </Field>
        <Field label={tr("Description")}>{(fid) => <Textarea id={fid} rows={2} value={desc} onChange={(e) => setDesc(e.target.value)} />}</Field>
      </div>
    </PlatformAction>
  );
}

/* ------------------------------------------------------------------ gateways */

interface Tier1 extends Obj {
  tier0_path?: string;
  route_advertisement_types?: string[];
  failover_mode?: string;
}
const ADV = ["TIER1_CONNECTED", "TIER1_STATIC_ROUTES", "TIER1_NAT", "TIER1_LB_VIP", "TIER1_LB_SNAT", "TIER1_DNS_FORWARDER_IP", "TIER1_IPSEC_LOCAL_ENDPOINT"];
const ADV_LABEL: Record<string, string> = {
  TIER1_CONNECTED: "Connected segments and service ports",
  TIER1_STATIC_ROUTES: "Static routes",
  TIER1_NAT: "NAT IPs",
  TIER1_LB_VIP: "Load balancer VIPs",
  TIER1_LB_SNAT: "Load balancer SNAT IPs",
  TIER1_DNS_FORWARDER_IP: "DNS forwarder IPs",
  TIER1_IPSEC_LOCAL_ENDPOINT: "IPsec local endpoints",
};

interface Tier0 extends Obj {
  ha_mode?: string;
  failover_mode?: string;
}
interface EdgeCluster extends Obj {
  member_node_type?: string;
  nsx_id?: string;
}

const GW_TABS = ["t1", "t0", "edges", "tz"] as const;

export function NsxGateways() {
  const m = useManager();
  const [tab, setTab] = useTab(GW_TABS, "t1");
  const t1 = useList<Tier1>(m.id, "infra/tier-1s");
  const t0 = useList<Tier0>(m.id, "infra/tier-0s");
  const edges = useList<EdgeCluster>(m.id, `${SITE}/edge-clusters`);
  const tzs = useList<TransportZone>(m.id, `${SITE}/transport-zones`);
  const [op, setOp] = useState<"new" | { edit: Tier1 } | { del: Tier1 } | null>(null);
  useNewParam(() => tab === "t1" && setOp("new"));
  const t0Name = (p?: string) => t0.data?.find((g) => g.path === p)?.display_name ?? last(p);
  const advertised = (x: Tier1) => (x.route_advertisement_types ?? []).map((a) => tr(ADV_LABEL[a] ?? a)).join(", ");
  const t1cols: Column<Tier1>[] = [
    { key: "name", header: tr("Name"), cell: (x) => <span className="font-medium">{x.display_name || x.id}</span>, value: (x) => x.display_name || x.id },
    { key: "t0", header: tr("Tier-0 gateway"), cell: (x) => (x.tier0_path ? t0Name(x.tier0_path) : <span className="text-muted">{tr("None")}</span>), value: (x) => (x.tier0_path ? t0Name(x.tier0_path) : tr("None")) },
    { key: "adv", header: tr("Advertised"), wrap: true, cell: (x) => <span className="text-xs">{advertised(x) || "—"}</span>, value: advertised },
    { key: "id", header: tr("ID"), mono: true, width: "12rem", cell: (x) => x.id, value: (x) => x.id },
  ];
  const simple = <T extends Obj>(extra: Column<T>[]): Column<T>[] => [
    { key: "name", header: tr("Name"), cell: (x) => <span className="font-medium">{x.display_name || x.id}</span>, value: (x) => x.display_name || x.id },
    ...extra,
    { key: "id", header: tr("ID"), mono: true, cell: (x) => x.id, value: (x) => x.id },
  ];
  return (
    <>
      <PageHeader title={tr("Gateways")} description={tr("Tier-1 gateways route the segments of a workload domain and connect them to a tier-0 gateway, which reaches the physical network through the NSX Edge clusters.")}
        actions={
          <>
            {m.picker}
            {tab === "t1" && (
              <Button variant="primary" disabled={!m.id} onClick={() => setOp("new")}>
                <Icon name="plus" />
                {tr("New tier-1 gateway")}
              </Button>
            )}
          </>
        }
      />
      {m.notice}
      <Tabs className="mb-5" value={tab} onChange={setTab} tabs={[{ id: "t1", label: tr("Tier-1 gateways") }, { id: "t0", label: tr("Tier-0 gateways") }, { id: "edges", label: tr("Edge clusters") }, { id: "tz", label: tr("Transport zones") }]} />
      {tab === "t1" && (
        <>
          <ErrorNotice error={t1.error} className="mb-4" />
          <DataTable
            rows={m.id ? t1.data : []}
            columns={t1cols}
            rowKey={(x) => x.id}
            loading={!!m.id && t1.isPending}
            tableId="nsx-tier1" empty={tr("No tier-1 gateways.")}
            noun={tr("tier-1 gateways")}
            rowLabel={(x) => x.display_name ?? x.id}
            onRefresh={() => t1.refetch()}
            refreshing={t1.isFetching}
            rowActions={(x) => [
              { label: tr("Edit"), icon: "pencil", onSelect: () => setOp({ edit: x }) },
              { label: tr("Delete"), icon: "trash", danger: true, onSelect: () => setOp({ del: x }) },
            ]}
          />
        </>
      )}
      {tab === "t0" && (
        <>
          <ErrorNotice error={t0.error} className="mb-4" />
          <DataTable rows={m.id ? t0.data : []} rowKey={(x) => x.id} loading={!!m.id && t0.isPending} tableId="nsx-tier0" empty={tr("No tier-0 gateways.")} noun={tr("tier-0 gateways")} rowLabel={(x) => x.display_name ?? x.id} onRefresh={() => t0.refetch()} refreshing={t0.isFetching} columns={simple<Tier0>([
            { key: "ha", header: tr("HA mode"), width: "10rem", cell: (x) => labelOf(x.ha_mode) ?? "—", value: (x) => labelOf(x.ha_mode) },
            { key: "fo", header: tr("Failover"), width: "10rem", cell: (x) => labelOf(x.failover_mode) ?? "—", value: (x) => labelOf(x.failover_mode) },
          ])} />
        </>
      )}
      {tab === "edges" && (
        <>
          <ErrorNotice error={edges.error} className="mb-4" />
          <DataTable rows={m.id ? edges.data : []} rowKey={(x) => x.id} loading={!!m.id && edges.isPending} tableId="nsx-edge-clusters" empty={tr("No edge clusters.")} noun={tr("edge clusters")} rowLabel={(x) => x.display_name ?? x.id} onRefresh={() => edges.refetch()} refreshing={edges.isFetching} columns={simple<EdgeCluster>([
            { key: "type", header: tr("Member type"), width: "12rem", cell: (x) => labelOf(x.member_node_type) ?? "—", value: (x) => labelOf(x.member_node_type) },
            { key: "nsx", header: tr("NSX ID"), mono: true, cell: (x) => x.nsx_id ?? "—", value: (x) => x.nsx_id },
          ])} />
        </>
      )}
      {tab === "tz" && (
        <>
          <ErrorNotice error={tzs.error} className="mb-4" />
          <DataTable rows={m.id ? tzs.data : []} rowKey={(x) => x.id} loading={!!m.id && tzs.isPending} tableId="nsx-tz" empty={tr("No transport zones.")} noun={tr("transport zones")} rowLabel={(x) => x.display_name ?? x.id} onRefresh={() => tzs.refetch()} refreshing={tzs.isFetching} columns={simple<TransportZone>([{ key: "type", header: tr("Type"), width: "12rem", cell: (x) => labelOf(x.tz_type) ?? "—", value: (x) => labelOf(x.tz_type) }])} />
        </>
      )}
      {(op === "new" || (op && "edit" in op)) && <Tier1Dialog m={m.id} cur={op === "new" ? undefined : op.edit} taken={(t1.data ?? []).map((g) => g.id)} t0s={t0.data ?? []} edges={edges.data ?? []} onClose={() => setOp(null)} />}
      {op && typeof op === "object" && "del" in op && (
        <PlatformAction scope="nsx" danger onClose={() => setOp(null)} title={tr("Delete tier-1 gateway {name}", { name: op.del.display_name ?? op.del.id })} submitLabel={tr("Delete")} done={tr("Tier-1 gateway deleted")} run={() => nsx.del(m.id, `infra/tier-1s/${enc(op.del.id)}`)}>
          <p className="text-sm">{tr("NSX refuses while segments are connected to it. Its locale services go with it.")}</p>
        </PlatformAction>
      )}
    </>
  );
}

function Tier1Dialog({ m, cur, taken, t0s, edges, onClose }: { m: string; cur?: Tier1; taken: string[]; t0s: Obj[]; edges: Obj[]; onClose: () => void }) {
  const [name, setName] = useState(cur?.display_name ?? "");
  const [desc, setDesc] = useState(cur?.description ?? "");
  const [t0, setT0] = useState(cur?.tier0_path ?? t0s[0]?.path ?? "");
  const [adv, setAdv] = useState<string[]>(cur?.route_advertisement_types ?? ["TIER1_CONNECTED"]);
  const id = cur?.id ?? idFrom(name, taken);
  // The edge cluster lives on the gateway's locale services.
  const ls = useQuery({ queryKey: ["nsx", m, `infra/tier-1s/${id}/locale-services`], queryFn: () => listAll<Obj & { edge_cluster_path?: string }>(m, `infra/tier-1s/${enc(id)}/locale-services`), enabled: !!cur, retry: false });
  const curEdge = ls.data?.[0]?.edge_cluster_path ?? "";
  const [edge, setEdge] = useState<string | null>(null);
  const edgeV = edge ?? curEdge;
  return (
    <PlatformAction
      scope="nsx"
      size="md"
      onClose={onClose}
      title={cur ? tr("Edit tier-1 gateway {name}", { name: cur.display_name ?? cur.id }) : tr("New tier-1 gateway")}
      submitLabel={cur ? tr("Save") : tr("Create")}
      canSubmit={NAME.test(name.trim()) && (!cur || !ls.isPending)}
      done={cur ? tr("Tier-1 gateway saved") : tr("Tier-1 gateway created")}
      run={async () => {
        await save(m, `infra/tier-1s/${enc(id)}`, { resource_type: "Tier1", display_name: name.trim(), description: desc.trim(), tier0_path: t0 || undefined, route_advertisement_types: adv });
        if (edgeV !== curEdge) {
          const lsId = ls.data?.[0]?.id ?? "default";
          await save(m, `infra/tier-1s/${enc(id)}/locale-services/${enc(lsId)}`, { resource_type: "LocaleServices", edge_cluster_path: edgeV || undefined });
        }
        return null;
      }}
    >
      <ErrorNotice error={ls.error} />
      <div className="space-y-4">
        <Field label={tr("Name")} hint={cur ? undefined : tr("ID: {id}", { id })}>{(fid) => <Input id={fid} value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />}</Field>
        <Field label={tr("Tier-0 gateway")}>{(fid) => <Picker id={fid} value={t0} onChange={setT0} clearable placeholder={tr("None")} options={t0s.map((g) => ({ value: g.path ?? g.id, label: g.display_name ?? g.id }))} />}</Field>
        <Field label={tr("Edge cluster")} hint={tr("Needed for services such as NAT, load balancing or the gateway firewall; plain routing doesn't need one")}>
          {(fid) => <Picker id={fid} value={edgeV} onChange={setEdge} clearable placeholder={tr("None (distributed routing only)")} options={edges.map((e) => ({ value: e.path ?? e.id, label: e.display_name ?? e.id }))} />}
        </Field>
        <Field label={tr("Route advertisement")}>{(fid) => <MultiPicker id={fid} values={adv} onChange={setAdv} options={ADV.map((a) => ({ value: a, label: tr(ADV_LABEL[a]) }))} />}</Field>
        <Field label={tr("Description")}>{(fid) => <Textarea id={fid} rows={2} value={desc} onChange={(e) => setDesc(e.target.value)} />}</Field>
      </div>
    </PlatformAction>
  );
}

/* ------------------------------------------------------------------ firewall */

interface Policy extends Obj {
  category?: string;
  sequence_number?: number;
  stateful?: boolean;
  scope?: string[];
}
interface Rule extends Obj {
  action?: string;
  source_groups?: string[];
  destination_groups?: string[];
  services?: string[];
  direction?: string;
  sequence_number?: number;
  disabled?: boolean;
  logged?: boolean;
  scope?: string[];
}
interface Group extends Obj {
  expression?: { resource_type?: string; ip_addresses?: string[] }[];
}
const CATEGORIES = ["Ethernet", "Emergency", "Infrastructure", "Environment", "Application"];
const ACTIONS = ["ALLOW", "DROP", "REJECT", "JUMP_TO_APPLICATION"];
/** After the highest sequence number in use, leaving the default sections (999999) last. */
const nextSeq = (used: number[]) => Math.min(999990, Math.max(0, ...used.filter((n) => n < 999000)) + 10);
const actionTone = (a?: string) => (a === "ALLOW" ? "accent" : a === "JUMP_TO_APPLICATION" ? "neutral" : "warn");

/** The page of one distributed firewall policy (its rules) on an NSX Manager. */
export const firewallPolicyPath = (manager: string, policy: string) => `/admin/vcf/nsx/firewall/${enc(policy)}?manager=${enc(manager)}`;
const firewallPath = (manager: string) => `/admin/vcf/nsx/firewall${manager ? `?manager=${enc(manager)}` : ""}`;

const FW_TABS = ["policies", "groups"] as const;
const statefulText = (p: Policy) => (p.stateful === false ? tr("No") : tr("Yes"));

export function NsxFirewall() {
  const navigate = useNavigate();
  const m = useManager();
  const [tab, setTab] = useTab(FW_TABS, "policies");
  const pols = useList<Policy>(m.id, `${DOMAIN}/security-policies`, tab === "policies");
  const groups = useList<Group>(m.id, `${DOMAIN}/groups`, tab === "groups");
  const [op, setOp] = useState<"policy" | { policy: Policy } | { delPolicy: Policy } | "group" | { group: Group } | { delGroup: Group } | null>(null);
  useNewParam(() => setOp(tab === "groups" ? "group" : "policy"));
  const sorted = [...(pols.data ?? [])].sort((a, b) => CATEGORIES.indexOf(a.category ?? "") - CATEGORIES.indexOf(b.category ?? "") || (a.sequence_number ?? 0) - (b.sequence_number ?? 0));
  const polCols: Column<Policy>[] = [
    {
      key: "name",
      header: tr("Policy"),
      cell: (x) => (
        <Link to={firewallPolicyPath(m.id, x.id)} className="truncate font-medium text-cable hover:underline">
          {x.display_name || x.id}
        </Link>
      ),
      value: (x) => x.display_name || x.id,
    },
    { key: "cat", header: tr("Category"), width: "10rem", cell: (x) => x.category ?? "—", value: (x) => x.category },
    { key: "seq", header: tr("Sequence"), width: "7rem", cell: (x) => x.sequence_number ?? "—", value: (x) => x.sequence_number },
    { key: "state", header: tr("Stateful"), width: "7rem", cell: statefulText, value: statefulText },
    { key: "id", header: tr("ID"), mono: true, width: "12rem", cell: (x) => x.id, value: (x) => x.id },
  ];
  const groupCols: Column<Group>[] = [
    { key: "name", header: tr("Group"), cell: (x) => <span className="font-medium">{x.display_name || x.id}</span>, value: (x) => x.display_name || x.id },
    { key: "members", header: tr("Members"), cell: (x) => ipsOf(x)?.join(", ") ?? <span className="text-muted">{tr("Criteria set in NSX")}</span>, value: (x) => ipsOf(x)?.join(", ") ?? tr("Criteria set in NSX") },
    { key: "id", header: tr("ID"), mono: true, width: "14rem", cell: (x) => x.id, value: (x) => x.id },
  ];
  return (
    <>
      <PageHeader title={tr("Distributed firewall")} description={tr("East-west firewall policies applied at every VM's network adapter. Policies run by category (Ethernet, Emergency, Infrastructure, Environment, Application), then by sequence number; the first matching rule wins.")}
        actions={
          <>
            {m.picker}
            {tab === "policies" ? (
              <Button variant="primary" disabled={!m.id} onClick={() => setOp("policy")}>
                <Icon name="plus" />
                {tr("New policy")}
              </Button>
            ) : (
              <Button variant="primary" disabled={!m.id} onClick={() => setOp("group")}>
                <Icon name="plus" />
                {tr("New IP address group")}
              </Button>
            )}
          </>
        }
      />
      {m.notice}
      <Tabs className="mb-5" value={tab} onChange={setTab} tabs={[{ id: "policies", label: tr("Policies") }, { id: "groups", label: tr("Groups") }]} />
      {tab === "policies" && (
        <>
          <ErrorNotice error={pols.error} className="mb-4" />
          <DataTable
            rows={m.id ? sorted : []}
            columns={polCols}
            rowKey={(x) => x.id}
            loading={!!m.id && pols.isPending}
            tableId="nsx-dfw-policies" empty={tr("No policies.")}
            noun={tr("policies")}
            rowLabel={(x) => x.display_name ?? x.id}
            onRefresh={() => pols.refetch()}
            refreshing={pols.isFetching}
            rowActions={(x) => [
              { label: tr("View details"), icon: "eye", onSelect: () => navigate(firewallPolicyPath(m.id, x.id)) },
              "-",
              { label: tr("Edit"), icon: "pencil", onSelect: () => setOp({ policy: x }) },
              { label: tr("Delete"), icon: "trash", danger: true, onSelect: () => setOp({ delPolicy: x }) },
            ]}
          />
        </>
      )}
      {tab === "groups" && (
        <>
          <ErrorNotice error={groups.error} className="mb-4" />
          <DataTable
            rows={m.id ? groups.data : []}
            columns={groupCols}
            rowKey={(x) => x.id}
            loading={!!m.id && groups.isPending}
            tableId="nsx-groups" empty={tr("No groups.")}
            noun={tr("groups")}
            rowLabel={(x) => x.display_name ?? x.id}
            onRefresh={() => groups.refetch()}
            refreshing={groups.isFetching}
            rowActions={(x) => [
              { label: tr("Edit"), icon: "pencil", disabled: ipsOf(x) ? undefined : tr("Its membership criteria are edited in NSX"), onSelect: () => setOp({ group: x }) },
              { label: tr("Delete"), icon: "trash", danger: true, onSelect: () => setOp({ delGroup: x }) },
            ]}
          />
        </>
      )}
      {(op === "policy" || (op && typeof op === "object" && "policy" in op)) && (
        <PolicyDialog m={m.id} cur={op === "policy" ? undefined : op.policy} all={pols.data ?? []} onClose={() => setOp(null)} />
      )}
      {(op === "group" || (op && typeof op === "object" && "group" in op)) && <GroupDialog m={m.id} cur={op === "group" ? undefined : op.group} taken={(groups.data ?? []).map((g) => g.id)} onClose={() => setOp(null)} />}
      {op && typeof op === "object" && "delPolicy" in op && <DeletePolicy m={m.id} policy={op.delPolicy} onClose={() => setOp(null)} />}
      {op && typeof op === "object" && "delGroup" in op && (
        <PlatformAction scope="nsx" danger onClose={() => setOp(null)} title={tr("Delete group {name}", { name: op.delGroup.display_name ?? op.delGroup.id })} submitLabel={tr("Delete")} done={tr("Group deleted")} run={() => nsx.del(m.id, `${DOMAIN}/groups/${enc(op.delGroup.id)}`)}>
          <p className="text-sm">{tr("NSX refuses while rules or policies use it.")}</p>
        </PlatformAction>
      )}
    </>
  );
}

function DeletePolicy({ m, policy, onClose, onDone }: { m: string; policy: Policy; onClose: () => void; onDone?: () => void }) {
  return (
    <PlatformAction scope="nsx" danger onClose={onClose} onDone={onDone} title={tr("Delete policy {name}", { name: policy.display_name ?? policy.id })} submitLabel={tr("Delete")} done={tr("Policy deleted")} run={() => nsx.del(m, `${DOMAIN}/security-policies/${enc(policy.id)}`)}>
      <p className="text-sm">{tr("Its rules go with it; traffic they allowed or blocked falls to the next policies.")}</p>
    </PlatformAction>
  );
}

/** One distributed firewall policy (NSX `security-policies/<id>`): what it is, and its rules in sequence order. */
export function NsxFirewallPolicy() {
  const { policy = "" } = useParams();
  const navigate = useNavigate();
  const m = useManager();
  const path = `${DOMAIN}/security-policies/${enc(policy)}`;
  const pol = useQuery({ queryKey: ["nsx", m.id, path], queryFn: () => nsx.get<Policy>(m.id, path), enabled: !!m.id, retry: false });
  const gone = pol.error instanceof ApiError && pol.error.status === 404;
  const p = gone ? undefined : pol.data;
  const rules = useList<Rule>(m.id, `${path}/rules`, !!p);
  const groups = useList<Group>(m.id, `${DOMAIN}/groups`, !!p);
  const services = useList<Obj>(m.id, "infra/services", !!p);
  const [op, setOp] = useState<"edit" | "delete" | "rule" | { rule: Rule } | { delRule: Rule } | null>(null);
  const sorted = [...(rules.data ?? [])].sort((a, b) => (a.sequence_number ?? 0) - (b.sequence_number ?? 0));
  const gName = (x: string) => (x === "ANY" ? tr("Any") : groups.data?.find((g) => g.path === x)?.display_name ?? last(x));
  const sName = (x: string) => (x === "ANY" ? tr("Any") : services.data?.find((s) => s.path === x)?.display_name ?? last(x));
  const sources = (r: Rule) => (r.source_groups ?? []).map(gName).join(", ");
  const destinations = (r: Rule) => (r.destination_groups ?? []).map(gName).join(", ");
  const servicesOf = (r: Rule) => (r.services ?? []).map(sName).join(", ");
  const cols: Column<Rule>[] = [
    { key: "seq", header: tr("Sequence"), width: "7rem", cell: (x) => x.sequence_number ?? "—", value: (x) => x.sequence_number },
    {
      key: "name",
      header: tr("Rule"),
      cell: (x) => <span className={x.disabled ? "text-muted line-through" : "font-medium"}>{x.display_name || x.id}</span>,
      value: (x) => x.display_name || x.id,
    },
    { key: "src", header: tr("Sources"), cell: (x) => sources(x) || "—", value: sources },
    { key: "dst", header: tr("Destinations"), cell: (x) => destinations(x) || "—", value: destinations },
    { key: "svc", header: tr("Services"), cell: (x) => servicesOf(x) || "—", value: servicesOf },
    { key: "dir", header: tr("Direction"), width: "8rem", hideBelow: "lg", cell: (x) => labelOf(x.direction) ?? "—", value: (x) => labelOf(x.direction) },
    {
      key: "act",
      header: tr("Action"),
      width: "10rem",
      wrap: true,
      // The badge shrinks to the column: a label too long for it ends with "…" (full text on hover).
      cell: (x) => (
        <div className="flex items-center gap-2 [&>span]:min-w-0">
          <Badge tone={actionTone(x.action)}>{labelOf(x.action) ?? "—"}</Badge>
          {x.disabled && <span className="shrink-0 text-xs text-muted">{tr("Disabled")}</span>}
        </div>
      ),
      value: (x) => [labelOf(x.action), x.disabled && tr("Disabled")].filter(Boolean).join(" · "),
    },
    { key: "id", header: tr("ID"), mono: true, width: "12rem", hideBelow: "xl", cell: (x) => x.id, value: (x) => x.id },
  ];
  return (
    <>
      <Link to={firewallPath(m.id)} className="mb-3 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink">
        <Icon name="arrow-left" className="size-3.5" />
        {tr("Distributed firewall")}
      </Link>
      <PageHeader
        title={p?.display_name || policy}
        description={
          p && (
            <>
              <span className="block">{[p.category, tr("Sequence {n}", { n: p.sequence_number ?? "—" }), p.stateful === false ? tr("Stateless") : tr("Stateful"), m.many && m.manager?.fqdn].filter(Boolean).join(" · ")}</span>
              {p.description && <span className="block">{p.description}</span>}
            </>
          )
        }
        actions={
          p && (
            <>
              <Button onClick={() => setOp("edit")}>
                <Icon name="pencil" />
                {tr("Edit policy")}
              </Button>
              <Button variant="danger" onClick={() => setOp("delete")}>
                <Icon name="trash" />
                {tr("Delete policy")}
              </Button>
            </>
          )
        }
      />
      {m.notice}
      {gone ? <p className="text-sm text-muted">{tr("This policy is not in NSX any more: it was deleted.")}</p> : <ErrorNotice error={pol.error} className="mb-4" />}
      {(m.loading || (!!m.id && pol.isPending)) && <p className="text-sm text-muted">{tr("Loading…")}</p>}
      {p && (
        <>
          <ErrorNotice error={rules.error} className="mb-4" />
          <DataTable
            rows={sorted}
            columns={cols}
            rowKey={(x) => x.id}
            loading={rules.isPending}
            tableId="nsx-dfw-rules"
            noun={tr("rules")}
            rowLabel={(x) => x.display_name ?? x.id}
            empty={tr("No rules in this policy.")}
            onRefresh={() => rules.refetch()}
            refreshing={rules.isFetching}
            toolbar={
              // The new rule's sequence number and id come after the rules in use: wait for them.
              <Button disabled={rules.isPending} onClick={() => setOp("rule")}>
                <Icon name="plus" />
                {tr("New rule")}
              </Button>
            }
            rowActions={(x) => [
              { label: tr("Edit"), icon: "pencil", onSelect: () => setOp({ rule: x }) },
              { label: tr("Delete"), icon: "trash", danger: true, onSelect: () => setOp({ delRule: x }) },
            ]}
          />
        </>
      )}
      {op === "edit" && p && <PolicyDialog m={m.id} cur={p} all={[p]} onClose={() => setOp(null)} />}
      {op === "delete" && p && <DeletePolicy m={m.id} policy={p} onClose={() => setOp(null)} onDone={() => navigate(firewallPath(m.id))} />}
      {(op === "rule" || (op && typeof op === "object" && "rule" in op)) && p && (
        <RuleDialog m={m.id} policy={p} cur={op === "rule" ? undefined : op.rule} all={rules.data ?? []} groups={groups.data ?? []} services={services.data ?? []} onClose={() => setOp(null)} />
      )}
      {op && typeof op === "object" && "delRule" in op && (
        <PlatformAction scope="nsx" danger onClose={() => setOp(null)} title={tr("Delete rule {name}", { name: op.delRule.display_name ?? op.delRule.id })} submitLabel={tr("Delete")} done={tr("Rule deleted")} run={() => nsx.del(m.id, `${path}/rules/${enc(op.delRule.id)}`)}>
          <p className="text-sm">{tr("Traffic it matched falls to the next rules.")}</p>
        </PlatformAction>
      )}
    </>
  );
}

/** The addresses of a group made of one IP address expression, else null. */
function ipsOf(g: Group): string[] | null {
  const e = g.expression ?? [];
  return e.length === 1 && e[0].resource_type === "IPAddressExpression" ? (e[0].ip_addresses ?? []) : null;
}

function PolicyDialog({ m, cur, all, onClose }: { m: string; cur?: Policy; all: Policy[]; onClose: () => void }) {
  const [name, setName] = useState(cur?.display_name ?? "");
  const [desc, setDesc] = useState(cur?.description ?? "");
  const [cat, setCat] = useState(cur?.category ?? "Application");
  const [seq, setSeq] = useState(String(cur?.sequence_number ?? nextSeq(all.map((p) => p.sequence_number ?? 0))));
  const [stateful, setStateful] = useState(cur?.stateful ?? true);
  const n = Number(seq);
  const seqOk = Number.isInteger(n) && n >= 0 && n <= 999999;
  const id = cur?.id ?? idFrom(name, all.map((p) => p.id));
  const path = `${DOMAIN}/security-policies/${enc(id)}`;
  return (
    <PlatformAction
      scope="nsx"
      size="md"
      onClose={onClose}
      title={cur ? tr("Edit policy {name}", { name: cur.display_name ?? cur.id }) : tr("New firewall policy")}
      submitLabel={cur ? tr("Save") : tr("Create")}
      canSubmit={NAME.test(name.trim()) && seqOk}
      done={cur ? tr("Policy saved") : tr("Policy created")}
      run={() => save(m, path, { resource_type: "SecurityPolicy", display_name: name.trim(), description: desc.trim(), category: cat, sequence_number: n, ...(cur ? {} : { stateful }) }, { withRules: `${path}/rules` })}
    >
      <div className="space-y-4">
        <Field label={tr("Name")} hint={cur ? undefined : tr("ID: {id}", { id })}>{(fid) => <Input id={fid} value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />}</Field>
        <Field label={tr("Category")}>{(fid) => <Picker id={fid} value={cat} onChange={setCat} options={CATEGORIES.map((c) => ({ value: c, label: c }))} />}</Field>
        <Field label={tr("Sequence number")} hint={seqOk ? tr("Lower numbers run first within the category") : tr("A whole number from 0 to 999999")}>{(fid) => <Input id={fid} inputMode="numeric" value={seq} onChange={(e) => setSeq(e.target.value)} />}</Field>
        {!cur && <Switch checked={stateful} onChange={setStateful} label={tr("Stateful")} hint={tr("Fixed once the policy exists")} />}
        <Field label={tr("Description")}>{(fid) => <Textarea id={fid} rows={2} value={desc} onChange={(e) => setDesc(e.target.value)} />}</Field>
      </div>
    </PlatformAction>
  );
}

function RuleDialog({ m, policy, cur, all, groups, services, onClose }: { m: string; policy: Policy; cur?: Rule; all: Rule[]; groups: Group[]; services: Obj[]; onClose: () => void }) {
  const [name, setName] = useState(cur?.display_name ?? "");
  const [src, setSrc] = useState<string[]>((cur?.source_groups ?? []).filter((x) => x !== "ANY"));
  const [dst, setDst] = useState<string[]>((cur?.destination_groups ?? []).filter((x) => x !== "ANY"));
  const [svc, setSvc] = useState<string[]>((cur?.services ?? []).filter((x) => x !== "ANY"));
  const [action, setAction] = useState(cur?.action ?? "ALLOW");
  const [dir, setDir] = useState(cur?.direction ?? "IN_OUT");
  const [logged, setLogged] = useState(cur?.logged ?? false);
  const [disabled, setDisabled] = useState(cur?.disabled ?? false);
  const [seq, setSeq] = useState(String(cur?.sequence_number ?? nextSeq(all.map((r) => r.sequence_number ?? 0))));
  const n = Number(seq);
  const seqOk = Number.isInteger(n) && n >= 0 && n <= 999999;
  const id = cur?.id ?? idFrom(name, all.map((r) => r.id));
  const gOpts = groups.map((g) => ({ value: g.path ?? g.id, label: g.display_name ?? g.id, description: ipsOf(g)?.join(", ") }));
  const sOpts = services.map((s) => ({ value: s.path ?? s.id, label: s.display_name ?? s.id }));
  const any = (v: string[]) => (v.length ? v : ["ANY"]);
  return (
    <PlatformAction
      scope="nsx"
      size="lg"
      onClose={onClose}
      title={cur ? tr("Edit rule {name}", { name: cur.display_name ?? cur.id }) : tr("New rule in {name}", { name: policy.display_name ?? policy.id })}
      submitLabel={cur ? tr("Save") : tr("Create")}
      canSubmit={NAME.test(name.trim()) && seqOk}
      done={cur ? tr("Rule saved") : tr("Rule created")}
      run={() =>
        save(m, `${DOMAIN}/security-policies/${enc(policy.id)}/rules/${enc(id)}`, {
          resource_type: "Rule",
          display_name: name.trim(),
          source_groups: any(src),
          destination_groups: any(dst),
          services: any(svc),
          action,
          direction: dir,
          logged,
          disabled,
          sequence_number: n,
          ...(cur ? {} : { scope: ["ANY"] }),
        })
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={tr("Name")} hint={cur ? undefined : tr("ID: {id}", { id })}>{(fid) => <Input id={fid} value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />}</Field>
        <Field label={tr("Sequence number")} hint={seqOk ? tr("Lower numbers match first") : tr("A whole number from 0 to 999999")}>{(fid) => <Input id={fid} inputMode="numeric" value={seq} onChange={(e) => setSeq(e.target.value)} />}</Field>
        <Field label={tr("Sources")} hint={tr("None chosen: any")}>{(fid) => <MultiPicker id={fid} values={src} onChange={setSrc} options={gOpts} placeholder={tr("Any")} />}</Field>
        <Field label={tr("Destinations")} hint={tr("None chosen: any")}>{(fid) => <MultiPicker id={fid} values={dst} onChange={setDst} options={gOpts} placeholder={tr("Any")} />}</Field>
        <Field label={tr("Services")} hint={tr("None chosen: any")}>{(fid) => <MultiPicker id={fid} values={svc} onChange={setSvc} options={sOpts} placeholder={tr("Any")} />}</Field>
        <Field label={tr("Action")}>{(fid) => <Picker id={fid} value={action} onChange={setAction} options={ACTIONS.map((a) => ({ value: a, label: labelOf(a) ?? a }))} />}</Field>
        <Field label={tr("Direction")}>{(fid) => <Picker id={fid} value={dir} onChange={setDir} options={[{ value: "IN_OUT", label: tr("In and out") }, { value: "IN", label: tr("In") }, { value: "OUT", label: tr("Out") }]} />}</Field>
        <div className="space-y-3 pt-6">
          <Switch checked={logged} onChange={setLogged} label={tr("Log matches")} />
          <Switch checked={disabled} onChange={setDisabled} label={tr("Disabled")} />
        </div>
      </div>
    </PlatformAction>
  );
}

function GroupDialog({ m, cur, taken, onClose }: { m: string; cur?: Group; taken: string[]; onClose: () => void }) {
  const [name, setName] = useState(cur?.display_name ?? "");
  const [desc, setDesc] = useState(cur?.description ?? "");
  const [ips, setIps] = useState((cur ? ipsOf(cur) ?? [] : []).join(", "));
  const list = split(ips);
  const bad = list.length === 0 || list.length > 4000 || list.some((x) => !rangeOk(x) && !IP4.test(x) && !/^[0-9A-Fa-f:]{2,39}(\/\d{1,3})?$/.test(x));
  const id = cur?.id ?? idFrom(name, taken);
  return (
    <PlatformAction
      scope="nsx"
      size="md"
      onClose={onClose}
      title={cur ? tr("Edit group {name}", { name: cur.display_name ?? cur.id }) : tr("New IP address group")}
      submitLabel={cur ? tr("Save") : tr("Create")}
      canSubmit={NAME.test(name.trim()) && !bad}
      done={cur ? tr("Group saved") : tr("Group created")}
      run={() => save(m, `${DOMAIN}/groups/${enc(id)}`, { resource_type: "Group", display_name: name.trim(), description: desc.trim(), expression: [{ resource_type: "IPAddressExpression", ip_addresses: list }] })}
    >
      <div className="space-y-4">
        <Field label={tr("Name")} hint={cur ? undefined : tr("ID: {id}", { id })}>{(fid) => <Input id={fid} value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />}</Field>
        <Field label={tr("IP addresses")} hint={bad ? tr("Addresses, CIDRs or ranges such as 10.0.0.10-10.0.0.20, separated by commas") : tr("{n} entries", { n: list.length })}>
          {(fid) => <Textarea id={fid} rows={3} value={ips} onChange={(e) => setIps(e.target.value)} placeholder="10.10.10.0/24, 10.20.0.5" />}
        </Field>
        <Field label={tr("Description")}>{(fid) => <Textarea id={fid} rows={2} value={desc} onChange={(e) => setDesc(e.target.value)} />}</Field>
      </div>
    </PlatformAction>
  );
}

