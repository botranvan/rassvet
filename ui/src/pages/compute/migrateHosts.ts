/**
 * Which compute hosts an instance can be migrated to, judged the way the Nova scheduler's
 * aggregate filters would: the instance's availability zone, the flavor's
 * `aggregate_instance_extra_specs:*` (AggregateInstanceExtraSpecsFilter) and project
 * isolation (`filter_tenant_id`, AggregateMultiTenancyIsolation). Capacity, affinity,
 * traits and NUMA are left to the scheduler.
 */
import type { Server } from "@/lib/os";
import { tr } from "@/lib/i18n";

export interface AggregateLite {
  id: number;
  name: string;
  availability_zone: string | null;
  hosts: string[];
  metadata: Record<string, string>;
}

export interface HostLite {
  host: string;
  /** Nova service zone of the host (os-services). */
  zone?: string;
  up: boolean;
  enabled: boolean;
  label?: string;
}

export interface HostFit {
  host: HostLite;
  aggregates: AggregateLite[];
  /** Effective zone: of its aggregate with a zone, else the service's. */
  zone?: string;
  /** Why the host does not fit; empty when it does. */
  reasons: string[];
}

const SCOPE = "aggregate_instance_extra_specs:";

/** Does an aggregate value satisfy the flavor's value? Plain values match one of a comma list; operators are left to Nova. */
function matches(want: string, have: string[]) {
  const w = want.trim();
  if (/^(<in>|<or>|<all-in>|s==|s!=|s>=|s>|s<=|s<|==|!=|>=|<=|=)\s/.test(w)) return have.length > 0;
  return have.some((v) => v.split(",").map((x) => x.trim()).includes(w));
}

const tenantsOf = (a: AggregateLite) =>
  Object.entries(a.metadata ?? {})
    .filter(([k]) => k === "filter_tenant_id" || k.startsWith("filter_tenant_id_"))
    .flatMap(([, v]) => v.split(",").map((x) => x.trim()).filter(Boolean));

export function fitHosts(server: Server, hosts: HostLite[], aggregates: AggregateLite[], extraSpecs: Record<string, string>) {
  const here = server["OS-EXT-SRV-ATTR:host"] ?? "";
  const aggsOf = (h: string) => aggregates.filter((a) => a.hosts.includes(h));
  const current = aggsOf(here);
  // The zone the instance must stay in: pinned (2.96+), or the zone of the aggregate it runs in now.
  const zone = server.pinned_availability_zone || current.find((a) => a.availability_zone && a.availability_zone === server["OS-EXT-AZ:availability_zone"])?.availability_zone || null;
  const specs = Object.entries(extraSpecs)
    .filter(([k]) => k.startsWith(SCOPE))
    .map(([k, v]) => [k.slice(SCOPE.length), v] as const);

  const fits: HostFit[] = hosts
    .filter((h) => h.host !== here)
    .map((h) => {
      const aggs = aggsOf(h.host);
      const reasons: string[] = [];
      if (!h.up) reasons.push(tr("down"));
      else if (!h.enabled) reasons.push(tr("disabled"));
      const hz = aggs.find((a) => a.availability_zone)?.availability_zone ?? h.zone;
      if (zone) {
        if (hz !== zone) reasons.push(tr("in zone {z}, not {zone}", { z: hz ?? "—", zone }));
      }
      for (const [k, v] of specs) {
        const have = aggs.filter((a) => k in (a.metadata ?? {})).map((a) => a.metadata[k]);
        if (!matches(v, have)) reasons.push(tr("no aggregate with {k}={v}", { k, v }));
      }
      const isolating = aggs.filter((a) => tenantsOf(a).length);
      if (isolating.length && !isolating.some((a) => tenantsOf(a).includes(server.tenant_id))) {
        reasons.push(tr("{name} is reserved for other projects", { name: isolating.map((a) => a.name).join(", ") }));
      }
      return { host: h, aggregates: aggs, zone: hz, reasons };
    });
  return {
    zone,
    /** Aggregates that steer this instance: those of its zone and those its flavor asks for. */
    using: current.filter((a) => (zone && a.availability_zone === zone) || specs.some(([k]) => k in (a.metadata ?? {})) || tenantsOf(a).includes(server.tenant_id)),
    fit: fits.filter((f) => !f.reasons.length),
    unfit: fits.filter((f) => f.reasons.length),
  };
}
