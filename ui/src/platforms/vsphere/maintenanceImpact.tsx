/**
 * Before an ESXi host enters maintenance mode: which virtual machines it runs, and whether the
 * other hosts of its cluster have room for the running ones. Memory needed is the configured
 * memory of the powered-on VMs (an upper bound); CPU needed is what the host uses now. Free
 * room is capacity minus current usage on the cluster's other connected hosts that aren't in
 * maintenance. DRS / HA admission control decide in the end: this is an estimate.
 */
import { useQueries, useQuery } from "@tanstack/react-query";
import { StatusDot } from "@/components/ui";
import { tr } from "@/lib/i18n";
import { type Cluster, type Host, type VmSummary, useVs, vim, vs } from "./api";

const enc = encodeURIComponent;

type HostLoad = {
  cpu_mhz: number;
  cpu_cores: number;
  memory_bytes: number;
  cpu_usage_mhz: number | null;
  memory_usage_mb: number | null;
  maintenance: boolean;
};

const MiB = 1024 * 1024;
const fmtMem = (mib: number) => (mib >= 1024 ? `${(mib / 1024).toFixed(mib >= 10240 ? 0 : 1)} GiB` : `${Math.round(mib)} MiB`);
const fmtCpu = (mhz: number) => (mhz >= 1000 ? `${(mhz / 1000).toFixed(1)} GHz` : `${Math.round(mhz)} MHz`);

/** Free memory (MiB) and CPU (MHz) of a host, from its current usage. */
export function room(h: HostLoad) {
  return {
    mem: Math.max(0, h.memory_bytes / MiB - (h.memory_usage_mb ?? 0)),
    cpu: Math.max(0, h.cpu_mhz * h.cpu_cores - (h.cpu_usage_mhz ?? 0)),
  };
}

export function MaintenanceImpact({ vc, host, movePoweredOff }: { vc: string; host: string; movePoweredOff: boolean }) {
  const vms = useVs<VmSummary[]>(vc, `vcenter/vm?hosts=${enc(host)}`);
  const clusters = useVs<Cluster[]>(vc, "vcenter/cluster");
  // The REST API has no "cluster of a host": look in each cluster's host list.
  const member = useQuery({
    queryKey: ["vsphere", vc, "cluster-of-host", host],
    enabled: !!clusters.data,
    staleTime: 60_000,
    queryFn: async () => {
      for (const c of clusters.data ?? []) {
        const hosts = await vs.get<Host[]>(vc, `vcenter/host?clusters=${enc(c.cluster)}`);
        if (hosts.some((h) => h.host === host)) return { cluster: c, hosts };
      }
      return null;
    },
  });
  const peers = (member.data?.hosts ?? []).filter((h) => h.host !== host && h.connection_state === "CONNECTED");
  const loads = useQueries({
    queries: [host, ...peers.map((p) => p.host)].map((h) => ({
      queryKey: ["vsphere", vc, "vim:host", h],
      queryFn: () => vim.get<HostLoad>(vc, `hosts/${enc(h)}/details`),
      retry: false,
      staleTime: 30_000,
    })),
  });

  if (vms.isPending || clusters.isPending || member.isPending) return <p className="text-sm text-muted">{tr("Looking at the host's virtual machines…")}</p>;
  if (vms.error) return null;
  const list = vms.data ?? [];
  const on = list.filter((v) => v.power_state === "POWERED_ON");
  const off = list.length - on.length;
  const head = (
    <p className="text-sm">
      {tr("{on} running and {off} powered-off virtual machines on this host.", { on: on.length, off })}{" "}
      {off > 0 && !movePoweredOff && <span className="text-muted">{tr("Powered-off ones stay registered on it.")}</span>}
    </p>
  );
  if (on.length === 0)
    return (
      <div className="space-y-1 rounded-md border border-line p-3">
        {head}
        <p className="flex items-center gap-2 text-sm">
          <StatusDot status="ok" label="" />
          {tr("Nothing running needs to move.")}
        </p>
      </div>
    );
  if (!member.data)
    return (
      <div className="space-y-1 rounded-md border border-line p-3">
        {head}
        <p className="flex items-center gap-2 text-sm">
          <StatusDot status="warn" label="" />
          {tr("The host isn't in a cluster: power off or migrate its running virtual machines yourself, or the task waits.")}
        </p>
      </div>
    );

  const peerLoads = loads.slice(1).map((q) => q.data).filter((d): d is HostLoad => !!d && !d.maintenance);
  const unread = loads.slice(1).filter((q) => q.error).length;
  const self = loads[0]?.data;
  const memNeed = on.reduce((n, v) => n + (v.memory_size_MiB ?? 0), 0);
  const cpuNeed = self?.cpu_usage_mhz ?? null;
  const rooms = peerLoads.map(room);
  const memFree = rooms.reduce((n, r) => n + r.mem, 0);
  const cpuFree = rooms.reduce((n, r) => n + r.cpu, 0);
  const biggest = Math.max(0, ...on.map((v) => v.memory_size_MiB ?? 0));
  const bestHost = Math.max(0, ...rooms.map((r) => r.mem));
  const loading = loads.some((q) => q.isPending);
  const drs = member.data.cluster.drs_enabled;
  const problems = [
    peerLoads.length === 0 && !loading && tr("No other host of {cluster} can take them.", { cluster: member.data.cluster.name }),
    memNeed > memFree && tr("Not enough free memory on the other hosts."),
    cpuNeed != null && cpuNeed > cpuFree && tr("Not enough free CPU on the other hosts."),
    biggest > bestHost && peerLoads.length > 0 && tr("The largest virtual machine ({mem}) fits on no single host.", { mem: fmtMem(biggest) }),
  ].filter(Boolean) as string[];

  return (
    <div className="space-y-2 rounded-md border border-line p-3">
      {head}
      {loading ? (
        <p className="text-sm text-muted">{tr("Checking room on the other hosts…")}</p>
      ) : (
        <>
          <p className="flex items-center gap-2 text-sm font-medium">
            <StatusDot status={problems.length ? "warn" : "ok"} label="" />
            {problems.length
              ? problems[0]
              : tr("The other {n} host(s) of {cluster} probably have room for them.", { n: peerLoads.length, cluster: member.data.cluster.name })}
          </p>
          {problems.slice(1).map((p) => (
            <p key={p} className="pl-4 text-sm text-led-amber">
              {p}
            </p>
          ))}
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-muted">
              <tr>
                <th className="py-1 font-medium" />
                <th className="py-1 text-right font-medium">{tr("Needed")}</th>
                <th className="py-1 text-right font-medium">{tr("Free on other hosts")}</th>
              </tr>
            </thead>
            <tbody className="tabular-nums">
              <tr className="border-t border-line">
                <td className="py-1">{tr("Memory")}</td>
                <td className="py-1 text-right">{fmtMem(memNeed)}</td>
                <td className={`py-1 text-right ${memNeed > memFree ? "text-led-red" : ""}`}>{fmtMem(memFree)}</td>
              </tr>
              <tr className="border-t border-line">
                <td className="py-1">CPU</td>
                <td className="py-1 text-right">{cpuNeed == null ? "—" : fmtCpu(cpuNeed)}</td>
                <td className={`py-1 text-right ${cpuNeed != null && cpuNeed > cpuFree ? "text-led-red" : ""}`}>{fmtCpu(cpuFree)}</td>
              </tr>
            </tbody>
          </table>
          <p className="text-xs text-muted">
            {drs
              ? tr("DRS is on in this cluster: in fully automated mode vCenter moves them itself.")
              : tr("DRS is off in this cluster: migrate the running virtual machines yourself, or the task waits.")}{" "}
            {tr("Estimate: memory counts what the virtual machines are configured with, CPU what the host uses now. HA admission control may reserve part of the free room.")}
            {unread > 0 && ` ${tr("{n} host(s) couldn't be read and aren't counted.", { n: unread })}`}
          </p>
        </>
      )}
    </div>
  );
}
