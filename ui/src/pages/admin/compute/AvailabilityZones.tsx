/** Admin: availability zones of Nova (with hosts and services), Cinder and Neutron. */
import { useMemo, useState } from "react";
import { Link } from "@/components/Link";
import { type Column, DataTable, Pagination } from "@/components/DataTable";
import { Picker } from "@/components/Picker";
import { Badge, Card, ErrorNotice, Icon, Input, PageHeader, StatusDot, Tabs } from "@/components/ui";
import { fmtDate } from "@/lib/format";
import { useOsGet } from "@/lib/os";
import { useSession } from "@/lib/session";
import { usePaged } from "@/lib/usePaged";
import { useTab } from "@/lib/useTab";
import { tr } from "@/lib/i18n";

type ServiceState = { available: boolean; active: boolean; updated_at?: string | null };
interface ComputeZone {
  zoneName: string;
  zoneState: { available: boolean };
  hosts: Record<string, Record<string, ServiceState>> | null;
}
interface SimpleZone {
  zoneName: string;
  zoneState: { available: boolean };
}
interface NetZone {
  name: string;
  resource: string;
  state: string;
}

const TABS = ["compute", "volume", "network"] as const;

export default function AvailabilityZones() {
  const session = useSession().data!;
  const [tab, setTab] = useTab(TABS, "compute");
  const has = (t: string[]) => t.some((x) => session.services.includes(x));
  return (
    <>
      <PageHeader
        title={tr("Availability zones")}
        description={tr("Failure domains users pick when they launch instances or create volumes. Nova zones come from host aggregates with an availability_zone; hosts outside them are in the default zone.")}
      />
      <Tabs
        value={tab}
        onChange={setTab}
        className="mb-5"
        tabs={[
          { id: "compute", label: tr("Compute") },
          ...(has(["block-storage", "volumev3", "volume"]) ? [{ id: "volume" as const, label: tr("Block storage") }] : []),
          ...(has(["network"]) ? [{ id: "network" as const, label: tr("Network") }] : []),
        ]}
      />
      {tab === "compute" && <ComputeZones />}
      {tab === "volume" && <VolumeZones />}
      {tab === "network" && <NetworkZones />}
    </>
  );
}

type HostRow = [host: string, services: Record<string, ServiceState>];

const hostDown = (svcs: Record<string, ServiceState>) => Object.values(svcs).some((s) => s.active && !s.available);
const hostDisabled = (svcs: Record<string, ServiceState>) => Object.values(svcs).some((s) => !s.active);

/**
 * Compute zones as a grid of cards. Clouds can have many zones and zones many hosts, so
 * the grid is paged, each card pages its own hosts, and a filter narrows both (a zone name
 * shows the whole zone, a host name only the matching hosts).
 */
function ComputeZones() {
  const zones = useOsGet<ComputeZone[]>("compute", "os-availability-zone/detail", (r: { availabilityZoneInfo: ComputeZone[] }) => r.availabilityZoneInfo);
  const [q, setQ] = useState("");
  const [show, setShow] = useState<"all" | "problems">("all");
  const needle = q.trim().toLowerCase();
  // The "internal" zone holds control-plane services (scheduler, conductor); show it last.
  const all = useMemo(
    () =>
      (zones.data ?? [])
        .map((z) => {
          const hosts: HostRow[] = Object.entries(z.hosts ?? {}).sort(([a], [b]) => a.localeCompare(b));
          const down = hosts.filter(([, s]) => hostDown(s)).length;
          const disabled = hosts.filter(([, s]) => hostDisabled(s)).length;
          return { z, hosts, down, disabled, bad: !z.zoneState.available || down > 0 };
        })
        .sort((a, b) => (a.z.zoneName === "internal" ? 1 : b.z.zoneName === "internal" ? -1 : a.z.zoneName.localeCompare(b.z.zoneName))),
    [zones.data],
  );
  const list = all
    .map((e) => {
      let hosts = e.hosts;
      if (show === "problems") hosts = hosts.filter(([, s]) => hostDown(s) || hostDisabled(s));
      if (needle && !e.z.zoneName.toLowerCase().includes(needle)) hosts = hosts.filter(([h]) => h.toLowerCase().includes(needle));
      return { ...e, shown: hosts };
    })
    .filter((e) => (show === "problems" ? e.bad || e.disabled > 0 : true) && (!needle || e.z.zoneName.toLowerCase().includes(needle) || e.shown.length > 0));
  const paged = usePaged(list, "admin-compute-azs", [6, 12, 24, 48], `${needle}|${show}`);
  const hostTotal = all.reduce((n, e) => n + e.hosts.length, 0);
  const downTotal = all.reduce((n, e) => n + e.down, 0);
  const badZones = all.filter((e) => e.bad).length;
  return (
    <>
      <ErrorNotice error={zones.error} className="mb-4" />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div className="relative min-w-0 flex-1 sm:max-w-80">
          <Icon name="search" className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted" />
          <Input aria-label={tr("Filter by zone or host")} value={q} onChange={(e) => setQ(e.target.value)} placeholder={tr("Filter by zone or host")} className="h-9 pl-9" />
        </div>
        <Picker
          aria-label={tr("Show")}
          size="sm"
          className="h-9 w-48"
          value={show}
          onChange={(v) => setShow(v as "all" | "problems")}
          options={[
            { value: "all", label: tr("All zones and hosts") },
            { value: "problems", label: tr("Only problems"), description: tr("Hosts down or disabled") },
          ]}
        />
        {zones.data && (
          <span className="ml-auto flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted">
            <span>{tr("{z} zone(s) · {h} host(s)", { z: all.length, h: hostTotal })}</span>
            <StatusDot status={badZones ? "warn" : "ok"} label={downTotal ? tr("{n} host(s) down in {z} zone(s)", { n: downTotal, z: badZones }) : tr("All hosts up")} />
          </span>
        )}
      </div>
      {zones.isPending && (
        <div className="grid items-start gap-6 xl:grid-cols-2">
          {[0, 1].map((i) => (
            <div key={i} className="h-48 animate-pulse rounded-lg border border-line bg-panel" />
          ))}
        </div>
      )}
      {zones.data && list.length === 0 && (
        <p className="rounded-lg border border-line bg-panel px-5 py-8 text-center text-sm text-muted">{all.length ? tr("No zones or hosts match these filters.") : tr("No availability zones.")}</p>
      )}
      <div className="grid items-start gap-6 xl:grid-cols-2">
        {paged.rows.map((e) => (
          <ZoneCard key={e.z.zoneName} zone={e.z} hosts={e.shown} total={e.hosts.length} down={e.down} filtered={e.shown.length !== e.hosts.length} />
        ))}
      </div>
      {list.length > paged.sizes[0] && (
        <Pagination
          className="mt-4 rounded-lg border bg-panel"
          total={paged.total}
          allRows={all.length}
          page={paged.page}
          pages={paged.pages}
          pageSize={paged.pageSize}
          sizes={paged.sizes}
          sizeLabel={tr("Zones per page")}
          onPage={paged.onPage}
          onPageSize={paged.onPageSize}
        />
      )}
      <p className="mt-4 text-xs text-muted">
        {tr("Move hosts between zones from")}{" "}
        <Link to="/admin/compute/aggregates" className="text-cable hover:underline">
          {tr("Host aggregates")}
        </Link>
        .
      </p>
    </>
  );
}

function ZoneCard({ zone: z, hosts, total, down, filtered }: { zone: ComputeZone; hosts: HostRow[]; total: number; down: number; filtered: boolean }) {
  const paged = usePaged(hosts, "admin-compute-az-hosts", [5, 10, 20, 50], hosts.length);
  const internal = z.zoneName === "internal";
  return (
    <Card
      flush
      title={
        <span className="flex items-center gap-2">
          {z.zoneName}
          {internal && <Badge>{tr("control plane")}</Badge>}
        </span>
      }
      actions={
        <span className="flex items-center gap-3 text-xs text-muted">
          {filtered ? tr("{n} of {total} host(s)", { n: hosts.length, total }) : tr("{n} host(s)", { n: total })}
          <StatusDot status={!z.zoneState.available ? "error" : down ? "warn" : "ok"} label={!z.zoneState.available ? tr("unavailable") : down ? tr("{n} host(s) down", { n: down }) : tr("available")} />
        </span>
      }
    >
      <ul className="text-sm">
        {paged.rows.map(([host, svcs]) => (
          <li key={host} className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-line px-5 py-2.5 last:border-0">
            <span className="w-48 min-w-0 truncate font-medium" title={host}>
              {internal ? (
                host
              ) : (
                <Link to={`/admin/compute/hypervisors/${encodeURIComponent(host)}`} className="hover:text-cable hover:underline">
                  {host}
                </Link>
              )}
            </span>
            <span className="flex flex-1 flex-wrap gap-x-4 gap-y-1">
              {Object.entries(svcs).map(([name, st]) => (
                <span key={name} title={st.updated_at ? tr("Last report {date}", { date: fmtDate(st.updated_at) ?? "" }) : undefined}>
                  <StatusDot status={!st.active ? "off" : st.available ? "ok" : "error"} label={`${name}${!st.active ? ` (${tr("disabled")})` : !st.available ? ` (${tr("down")})` : ""}`} />
                </span>
              ))}
            </span>
          </li>
        ))}
        {hosts.length === 0 && <li className="px-5 py-4 text-muted">{total ? tr("No hosts match these filters.") : tr("No hosts in this zone.")}</li>}
      </ul>
      {hosts.length > paged.sizes[0] && (
        <Pagination
          total={paged.total}
          page={paged.page}
          pages={paged.pages}
          pageSize={paged.pageSize}
          sizes={paged.sizes}
          sizeLabel={tr("Hosts per page")}
          onPage={paged.onPage}
          onPageSize={paged.onPageSize}
        />
      )}
    </Card>
  );
}

function VolumeZones() {
  const zones = useOsGet<SimpleZone[]>("volume", "os-availability-zone", (r: { availabilityZoneInfo: SimpleZone[] }) => r.availabilityZoneInfo);
  const cols: Column<SimpleZone>[] = [
    { key: "name", header: tr("Zone"), cell: (z) => <span className="font-medium">{z.zoneName}</span>, value: (z) => z.zoneName },
    { key: "state", header: tr("State"), width: "10rem", cell: (z) => <StatusDot status={z.zoneState.available ? "ok" : "error"} label={z.zoneState.available ? tr("available") : tr("unavailable")} />, value: (z) => (z.zoneState.available ? 1 : 0) },
  ];
  return (
    <>
      <ErrorNotice error={zones.error} className="mb-4" />
      <DataTable rows={zones.data} columns={cols} rowKey={(z) => z.zoneName} loading={zones.isPending} tableId="admin-volume-azs" noun={tr("zones")} rowLabel={(z) => z.zoneName} onRefresh={() => zones.refetch()} refreshing={zones.isFetching} />
      <p className="mt-3 text-xs text-muted">{tr("Cinder zones come from storage_availability_zone of each cinder-volume service (see Storage backends).")}</p>
    </>
  );
}

function NetworkZones() {
  const zones = useOsGet<NetZone[]>("network", "availability_zones", (r: { availability_zones: NetZone[] }) => r.availability_zones);
  const cols: Column<NetZone>[] = [
    { key: "name", header: tr("Zone"), cell: (z) => <span className="font-medium">{z.name}</span>, value: (z) => z.name },
    { key: "resource", header: tr("Resource"), width: "10rem", cell: (z) => z.resource, value: (z) => z.resource },
    { key: "state", header: tr("State"), width: "10rem", cell: (z) => <StatusDot status={z.state === "available" ? "ok" : "error"} label={z.state} />, value: (z) => z.state },
  ];
  return (
    <>
      <ErrorNotice error={zones.error} className="mb-4" />
      <DataTable
        rows={zones.data}
        columns={cols}
        rowKey={(z) => `${z.name}|${z.resource}`}
        loading={zones.isPending}
        tableId="admin-network-azs"
        noun={tr("zones")}
        rowLabel={(z) => z.name}
        empty={tr("No network zones (the agents report none, or the extension is off).")}
        onRefresh={() => zones.refetch()}
        refreshing={zones.isFetching}
      />
    </>
  );
}
