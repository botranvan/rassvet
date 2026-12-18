/**
 * Before draining or evacuating a compute host: will the other hosts have room for its
 * instances? An estimate from Placement (free = (total − reserved) × ratio − used per host)
 * and the instances' flavors, placing the largest instances first on the host with the most
 * free memory. The scheduler applies more filters (aggregates, affinity, traits, NUMA…), so
 * "fits" means "probably fits", while "doesn't fit" is a reliable warning.
 */
import { useMemo } from "react";
import { StatusDot } from "@/components/ui";
import { gib, type Server } from "@/lib/os";
import { tr } from "@/lib/i18n";
import { type Provider, cap, useCapacity } from "./Capacity";
import type { ComputeService } from "./ComputeAdmin";

export const RCS = ["VCPU", "MEMORY_MB", "DISK_GB"] as const;
export type Rc = (typeof RCS)[number];
export type Need = Record<Rc, number>;

/** What an instance takes on a host. Boot-from-volume roots don't use the host's disk. */
export function demand(s: Server): Need {
  const f = s.flavor ?? {};
  const bfv = s.image === "" || s.image == null;
  return {
    VCPU: f.vcpus ?? 0,
    MEMORY_MB: f.ram ?? 0,
    DISK_GB: (bfv ? 0 : (f.disk ?? 0)) + (f.ephemeral ?? 0) + Math.ceil((f.swap ?? 0) / 1024),
  };
}

/** The Placement provider of a compute host: same name, or the host's FQDN. */
export function providerOf(host: string, providers: Provider[]) {
  return providers.find((p) => p.name === host) ?? providers.find((p) => p.name.startsWith(`${host}.`) || host.startsWith(`${p.name}.`));
}

export function free(p: Provider): Need {
  const out = { VCPU: 0, MEMORY_MB: 0, DISK_GB: 0 };
  for (const rc of RCS) out[rc] = Math.max(0, cap(p.inventories?.[rc]) - (p.usages?.[rc] ?? 0));
  return out;
}

export interface Dest {
  host: string;
  zone?: string;
  free: Need;
}

export interface Fit {
  need: Need;
  room: Need;
  /** Instances no destination has room for, with the resource that is short. */
  homeless: { s: Server; short: Rc }[];
  /** Destinations without Placement data (not counted). */
  unknown: string[];
}

/**
 * Place the instances, largest memory first, each on the destination with the most free
 * memory that has room for all its resources (and is in its pinned zone, if any).
 */
export function simulate(servers: Server[], dests: Dest[]): Omit<Fit, "unknown"> {
  const left = dests.map((d) => ({ ...d, free: { ...d.free } }));
  const need = { VCPU: 0, MEMORY_MB: 0, DISK_GB: 0 };
  const room = { VCPU: 0, MEMORY_MB: 0, DISK_GB: 0 };
  for (const d of dests) for (const rc of RCS) room[rc] += d.free[rc];
  const homeless: Fit["homeless"] = [];
  const sorted = servers.map((s) => ({ s, d: demand(s) })).sort((a, b) => b.d.MEMORY_MB - a.d.MEMORY_MB || b.d.VCPU - a.d.VCPU);
  for (const { s, d } of sorted) {
    for (const rc of RCS) need[rc] += d[rc];
    const zone = s.pinned_availability_zone;
    const ok = left.filter((x) => (!zone || x.zone === zone) && RCS.every((rc) => x.free[rc] >= d[rc])).sort((a, b) => b.free.MEMORY_MB - a.free.MEMORY_MB);
    const at = ok[0];
    if (at) {
      for (const rc of RCS) at.free[rc] -= d[rc];
    } else {
      const pool = left.filter((x) => !zone || x.zone === zone);
      const short = RCS.find((rc) => !pool.some((x) => x.free[rc] >= d[rc])) ?? "MEMORY_MB";
      homeless.push({ s, short });
    }
  }
  return { need, room, homeless };
}

const RC_LABEL: Record<Rc, string> = { VCPU: "vCPU", MEMORY_MB: "RAM", DISK_GB: tr("Local disk") };
const amount = (rc: Rc, n: number) => (rc === "MEMORY_MB" ? gib(n) : rc === "DISK_GB" ? `${n} GB` : String(n));

/** The capacity check shown in the drain / evacuate dialog. */
export function DrainImpact({
  svc,
  servers,
  computes,
  target,
}: {
  svc: ComputeService;
  /** The instances that will move. */
  servers: Server[];
  computes: ComputeService[];
  /** A destination chosen by the admin; empty: any usable host. */
  target: string;
}) {
  const capacity = useCapacity();
  const fit = useMemo<Fit | null>(() => {
    if (!capacity.data) return null;
    const usable = computes.filter((c) => c.host !== svc.host && c.status === "enabled" && c.state === "up" && !c.forced_down && (!target || c.host === target));
    const dests: Dest[] = [];
    const unknown: string[] = [];
    for (const c of usable) {
      const p = providerOf(c.host, capacity.data);
      if (p) dests.push({ host: c.host, zone: c.zone, free: free(p) });
      else unknown.push(c.host);
    }
    return { ...simulate(servers, dests), unknown };
  }, [capacity.data, computes, svc.host, servers, target]);

  if (servers.length === 0) return null;
  if (capacity.isPending) return <p className="text-sm text-muted">{tr("Checking room on the other hosts…")}</p>;
  if (capacity.error || !fit) return <p className="text-sm text-muted">{tr("Placement couldn't be read: no capacity check.")}</p>;
  const ok = fit.homeless.length === 0;
  return (
    <div className="rounded-md border border-line p-3">
      <div className="mb-2 flex items-center gap-2 text-sm font-medium">
        <StatusDot status={ok ? "ok" : "warn"} label="" />
        {ok
          ? target
            ? tr("{host} probably has room for them", { host: target })
            : tr("The other hosts probably have room for them")
          : tr("{n} instance(s) may find no room", { n: fit.homeless.length })}
      </div>
      <table className="w-full text-sm">
        <thead className="text-left text-xs text-muted">
          <tr>
            <th className="py-1 font-medium" />
            <th className="py-1 text-right font-medium">{tr("Needed")}</th>
            <th className="py-1 text-right font-medium">{target ? tr("Free on {host}", { host: target }) : tr("Free on other hosts")}</th>
          </tr>
        </thead>
        <tbody className="tabular-nums">
          {RCS.map((rc) => (
            <tr key={rc} className="border-t border-line">
              <td className="py-1">{RC_LABEL[rc]}</td>
              <td className="py-1 text-right">{amount(rc, fit.need[rc])}</td>
              <td className={`py-1 text-right ${fit.need[rc] > fit.room[rc] ? "text-led-red" : ""}`}>{amount(rc, fit.room[rc])}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {fit.homeless.length > 0 && (
        <ul className="mt-2 max-h-32 space-y-0.5 overflow-auto text-xs">
          {fit.homeless.map(({ s, short }) => (
            <li key={s.id}>
              <span className="font-medium">{s.name}</span> — {tr("no host with enough {what}", { what: RC_LABEL[short] })}
              {s.pinned_availability_zone ? ` (${tr("zone {zone}", { zone: s.pinned_availability_zone })})` : ""}
            </li>
          ))}
        </ul>
      )}
      <p className="mt-2 text-xs text-muted">
        {tr("Estimate from Placement. The scheduler also applies aggregates, affinity, traits and NUMA, so an instance may still fail to move.")}
        {fit.unknown.length > 0 && ` ${tr("Not counted (no Placement data): {hosts}.", { hosts: fit.unknown.join(", ") })}`}
      </p>
    </div>
  );
}
