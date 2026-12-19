/**
 * Unified VMware overview: capacity, health, triggered vCenter alarms, recent tasks and the topology the SDDC Manager
 * reports. Everything comes from the platform gateways (SDDC Manager `/v1`, vCenter `/api`);
 * nothing is estimated, and a part that can't be read says so.
 */
import { useMemo } from "react";
import { Link } from "react-router";
import { Card, ErrorNotice, Icon, Mono, type Status, StatusDot } from "@/components/ui";
import { fmtDate } from "@/lib/format";
import { tr } from "@/lib/i18n";
import type { SessionInfo } from "@/lib/session";
import { type Cluster as VcfCluster, type Domain, type Host as VcfHost, type NsxCluster, type Task, type Vcenter as VcfVcenter, inProgress, useVcfList } from "./vcf/api";
import { Usage, VcfStatus } from "./vcf/common";
import { AlarmsCard } from "./vsphere/Monitoring";
import { type Datastore, type Host, type PowerState, type VmSummary, bytes, useAcross } from "./vsphere/api";

/** Health words of the overview (one vocabulary for every component). */
type Health = "healthy" | "warning" | "critical" | "disconnected" | "unknown";

const HEALTH: Record<Health, { label: string; status: Status }> = {
  healthy: { label: "Healthy", status: "ok" },
  warning: { label: "Warning", status: "warn" },
  critical: { label: "Critical", status: "error" },
  disconnected: { label: "Disconnected", status: "error" },
  unknown: { label: "Unknown", status: "off" },
};

/** vCenter host `connection_state` → health. */
function hostHealth(state?: string): Health {
  switch (state) {
    case "CONNECTED":
      return "healthy";
    case "DISCONNECTED":
      return "disconnected";
    case "NOT_RESPONDING":
      return "critical";
    default:
      return "unknown";
  }
}

/** SDDC Manager domain status → health. */
function domainHealth(status?: string): Health {
  const s = (status ?? "").toUpperCase();
  if (s === "ACTIVE") return "healthy";
  if (s === "ERROR" || s === "FAILED") return "critical";
  return s ? "warning" : "unknown";
}

function count<T>(rows: T[] | undefined, key: (r: T) => string) {
  const m = new Map<string, number>();
  for (const r of rows ?? []) m.set(key(r), (m.get(key(r)) ?? 0) + 1);
  return m;
}

function pctOf(used: number, total: number) {
  return total > 0 ? Math.round((used / total) * 100) : null;
}

const GHz = (mhz: number) => `${(mhz / 1000).toFixed(1)} GHz`;
const MB = (mb: number) => bytes(mb * 1024 * 1024);

function Meter({ label, used, total, fmt }: { label: string; used: number; total: number; fmt: (n: number) => string }) {
  return (
    <div>
      <p className="mb-1 text-sm font-medium">{label}</p>
      <Usage pct={pctOf(used, total)} text={tr("{used} of {total}", { used: fmt(used), total: fmt(total) })} />
    </div>
  );
}

function CapacityCard({ vcf }: { vcf: boolean }) {
  const hosts = useVcfList<VcfHost>("hosts", { enabled: vcf });
  const ds = useAcross<Datastore>("vcenter/datastore");
  const sum = useMemo(() => {
    const h = vcf ? (hosts.data ?? []) : [];
    const s = { cpu: 0, cpuUsed: 0, mem: 0, memUsed: 0, disk: 0, diskUsed: 0, ds: 0, dsFree: 0 };
    for (const x of h) {
      s.cpu += (x.cpu?.frequencyMHz ?? 0);
      s.cpuUsed += x.cpu?.usedFrequencyMHz ?? 0;
      s.mem += x.memory?.totalCapacityMB ?? 0;
      s.memUsed += x.memory?.usedCapacityMB ?? 0;
      s.disk += x.storage?.totalCapacityMB ?? 0;
      s.diskUsed += x.storage?.usedCapacityMB ?? 0;
    }
    for (const d of ds.rows ?? []) {
      s.ds += d.capacity ?? 0;
      s.dsFree += d.free_space ?? 0;
    }
    return s;
  }, [vcf, hosts.data, ds.rows]);
  return (
    <Card title={tr("Capacity")}>
      <div className="space-y-4">
        {vcf && <ErrorNotice error={hosts.error} />}
        {vcf && sum.cpu > 0 && <Meter label={tr("CPU (hosts)")} used={sum.cpuUsed} total={sum.cpu} fmt={GHz} />}
        {vcf && sum.mem > 0 && <Meter label={tr("Memory (hosts)")} used={sum.memUsed} total={sum.mem} fmt={MB} />}
        {vcf && sum.disk > 0 && <Meter label={tr("Storage (hosts)")} used={sum.diskUsed} total={sum.disk} fmt={MB} />}
        {sum.ds > 0 && <Meter label={tr("Datastores")} used={sum.ds - sum.dsFree} total={sum.ds} fmt={bytes} />}
        {ds.error && <ErrorNotice error={ds.error} />}
        {!vcf && <p className="text-xs text-muted">{tr("vCenter's REST API reports datastore capacity; host CPU and memory usage are not available from it.")}</p>}
        {(vcf && hosts.isPending) || ds.loading ? <p className="text-sm text-muted">{tr("Loading…")}</p> : null}
      </div>
    </Card>
  );
}

function Breakdown({ title, to, total, parts }: { title: string; to?: string; total?: number; parts: { label: string; status: Status; n: number }[] }) {
  return (
    <div className="py-2.5">
      <div className="mb-1 flex items-baseline justify-between gap-3">
        {to ? (
          <Link to={to} className="text-sm font-medium hover:text-cable">
            {title}
          </Link>
        ) : (
          <span className="text-sm font-medium">{title}</span>
        )}
        <span className="text-sm text-muted tabular-nums">{total ?? "—"}</span>
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
        {parts.filter((p) => p.n > 0).map((p) => (
          <span key={p.label} className="inline-flex items-center gap-1.5">
            <StatusDot status={p.status} label={p.label} />
            <span className="tabular-nums text-muted">{p.n}</span>
          </span>
        ))}
      </div>
    </div>
  );
}

function healthParts<T>(rows: T[] | undefined, health: (r: T) => Health) {
  const c = count(rows, (r) => health(r));
  return (Object.keys(HEALTH) as Health[]).map((h) => ({ label: HEALTH[h].label, status: HEALTH[h].status, n: c.get(h) ?? 0 }));
}

function HealthCard({ vcf }: { vcf: boolean }) {
  const hosts = useAcross<Host>("vcenter/host");
  const vms = useAcross<VmSummary>("vcenter/vm");
  const domains = useVcfList<Domain>("domains", { enabled: vcf });
  const power = count(vms.rows, (v) => v.power_state);
  const p = (s: PowerState) => power.get(s) ?? 0;
  return (
    <Card title={tr("Health")}>
      <ErrorNotice error={hosts.error ?? vms.error} />
      <div className="divide-y divide-line">
        {vcf && <Breakdown title={tr("Workload domains")} to="/admin/vcf/domains" total={domains.data?.length} parts={healthParts(domains.data, (d) => domainHealth(d.status))} />}
        <Breakdown title={tr("vCenter hosts")} to="/admin/vsphere/hosts" total={hosts.rows?.length} parts={healthParts(hosts.rows, (h) => hostHealth(h.connection_state))} />
        <Breakdown
          title={tr("Virtual machines")}
          to="/vsphere/vms"
          total={vms.rows?.length}
          parts={[
            { label: tr("Powered on"), status: "ok", n: p("POWERED_ON") },
            { label: tr("Suspended"), status: "warn", n: p("SUSPENDED") },
            { label: tr("Powered off"), status: "off", n: p("POWERED_OFF") },
          ]}
        />
      </div>
    </Card>
  );
}

function TasksCard() {
  const tasks = useVcfList<Task>("tasks", { poll: (ts) => ts.some((t) => inProgress(t.status)) });
  const recent = useMemo(
    () => [...(tasks.data ?? [])].sort((a, b) => (b.creationTimestamp ?? "").localeCompare(a.creationTimestamp ?? "")).slice(0, 8),
    [tasks.data],
  );
  const failed = (tasks.data ?? []).filter((t) => (t.status ?? "").toUpperCase() === "FAILED").length;
  return (
    <Card
      title={tr("Recent tasks")}
      actions={
        <Link to="/admin/vcf/tasks" className="text-sm text-cable hover:underline">
          {tr("All tasks")}
        </Link>
      }
    >
      <ErrorNotice error={tasks.error} />
      {failed > 0 && <p className="mb-2 text-sm text-[#9a6412] dark:text-led-amber">{tr("Failed tasks: {n}", { n: failed })}</p>}
      {tasks.data && recent.length === 0 && <p className="text-sm text-muted">{tr("No tasks.")}</p>}
      <ul className="divide-y divide-line">
        {recent.map((t) => (
          <li key={t.id} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 py-2 text-sm">
            <span className="truncate" title={t.name ?? t.type}>
              {t.name ?? t.type ?? t.id}
            </span>
            <VcfStatus status={t.status} />
            <span className="col-span-2 text-xs text-muted">{fmtDate(t.creationTimestamp)}</span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** Domain → vCenter, NSX Manager cluster, clusters (hosts), as the SDDC Manager links them. */
function TopologyCard() {
  const domains = useVcfList<Domain>("domains");
  const clusters = useVcfList<VcfCluster>("clusters");
  const vcenters = useVcfList<VcfVcenter>("vcenters");
  const nsx = useVcfList<NsxCluster>("nsxt-clusters");
  const error = domains.error ?? clusters.error ?? vcenters.error ?? nsx.error;
  return (
    <Card title={tr("Topology")}>
      <p className="mb-3 text-xs text-muted">{tr("Only the relationships the SDDC Manager reports.")}</p>
      <ErrorNotice error={error} />
      <ul className="space-y-3">
        {(domains.data ?? []).map((d) => {
          const vc = (vcenters.data ?? []).filter((v) => v.domain?.id === d.id);
          const nx = (nsx.data ?? []).find((n) => n.id === d.nsxtCluster?.id);
          const cl = (clusters.data ?? []).filter((c) => c.domain?.id === d.id || d.clusters?.some((r) => r.id === c.id));
          return (
            <li key={d.id} className="rounded-md border border-line px-4 py-3">
              <div className="flex items-center gap-2">
                <Icon name="boxes" className="size-4 text-muted" />
                <span className="font-medium">{d.name}</span>
                <span className="text-xs text-muted">{d.type === "MANAGEMENT" ? tr("Management domain") : tr("VI workload domain")}</span>
                <span className="ml-auto">
                  <VcfStatus status={d.status} />
                </span>
              </div>
              <ul className="mt-2 space-y-1 border-l border-line pl-4 text-sm">
                {vc.map((v) => (
                  <li key={v.id} className="flex items-center gap-2">
                    <Icon name="server-cog" className="size-3.5 text-muted" />
                    <span className="text-muted">{tr("vCenter Server")}</span>
                    <Mono className="truncate">{v.fqdn}</Mono>
                  </li>
                ))}
                {nx && (
                  <li className="flex items-center gap-2">
                    <Icon name="shield" className="size-3.5 text-muted" />
                    <span className="text-muted">{tr("NSX Manager")}</span>
                    <Mono className="truncate">{nx.vipFqdn ?? nx.id}</Mono>
                  </li>
                )}
                {cl.map((c) => (
                  <li key={c.id} className="flex items-center gap-2">
                    <Icon name="layers" className="size-3.5 text-muted" />
                    <span className="text-muted">{tr("Cluster")}</span>
                    <span className="truncate">{c.name}</span>
                    <span className="text-xs text-muted">
                      {tr("{n} hosts", { n: c.hosts?.length ?? 0 })}
                      {c.primaryDatastoreType ? ` · ${c.primaryDatastoreType}` : ""}
                    </span>
                  </li>
                ))}
              </ul>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

/** The overview's dashboard part for vCenter and VCF clouds (ESXi has no REST API for it). */
export function VmwareDashboard({ session }: { session: SessionInfo }) {
  if (session.platform !== "vcf" && session.platform !== "vcenter") return null;
  const vcf = session.platform === "vcf";
  return (
    <div className="mb-6 grid items-start gap-6 lg:grid-cols-2">
      <CapacityCard vcf={vcf} />
      <HealthCard vcf={vcf} />
      <AlarmsCard />
      {vcf && <TopologyCard />}
      {vcf && <TasksCard />}
    </div>
  );
}
