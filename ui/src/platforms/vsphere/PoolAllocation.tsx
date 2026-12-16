/** CPU / memory allocation of a resource pool (vCenter REST `vcenter/resource-pool/{id}`). */
import { useState } from "react";
import { ErrorNotice, Switch } from "@/components/ui";
import { tr } from "@/lib/i18n";
import { PlatformAction } from "../vcf/common";
import { useVs, vs } from "./api";
import { type Allocation, AllocationFields, allocOk } from "./VmSettings";

type RestAlloc = { reservation: number; expandable_reservation: boolean; limit: number; shares: { level: string; shares?: number } };
type PoolInfo = { name: string; cpu_allocation?: RestAlloc; memory_allocation?: RestAlloc };

const fromRest = (a: RestAlloc): Allocation => ({ reservation: a.reservation, limit: a.limit, shares_level: a.shares.level.toLowerCase(), shares: a.shares.shares ?? 0 });
const toRest = (a: Allocation, expandable: boolean): RestAlloc => ({
  reservation: a.reservation,
  expandable_reservation: expandable,
  limit: a.limit,
  shares: a.shares_level === "custom" ? { level: "CUSTOM", shares: a.shares } : { level: a.shares_level.toUpperCase() },
});

export function PoolAllocationDialog({ vc, pool, onClose }: { vc: string; pool: string; onClose: () => void }) {
  const q = useVs<PoolInfo>(vc, `vcenter/resource-pool/${encodeURIComponent(pool)}`);
  const d = q.data;
  return d?.cpu_allocation && d.memory_allocation ? (
    <Form vc={vc} pool={pool} info={d as Required<PoolInfo>} onClose={onClose} />
  ) : (
    <PlatformAction scope="vsphere" onClose={onClose} title={tr("Resource allocation")} submitLabel={tr("Save")} canSubmit={false} done="" run={async () => null}>
      <ErrorNotice error={q.error} />
      <p className="text-sm text-muted">{q.isPending ? tr("Loading…") : tr("This vCenter doesn't report the pool's allocation (vSphere 7.0 Update 1 or later needed).")}</p>
    </PlatformAction>
  );
}

function Form({ vc, pool, info, onClose }: { vc: string; pool: string; info: Required<PoolInfo>; onClose: () => void }) {
  const [cpu, setCpu] = useState(fromRest(info.cpu_allocation));
  const [mem, setMem] = useState(fromRest(info.memory_allocation));
  const [cpuX, setCpuX] = useState(info.cpu_allocation.expandable_reservation);
  const [memX, setMemX] = useState(info.memory_allocation.expandable_reservation);
  const body = { cpu_allocation: toRest(cpu, cpuX), memory_allocation: toRest(mem, memX) };
  const before = { cpu_allocation: toRest(fromRest(info.cpu_allocation), info.cpu_allocation.expandable_reservation), memory_allocation: toRest(fromRest(info.memory_allocation), info.memory_allocation.expandable_reservation) };
  return (
    <PlatformAction
      scope="vsphere"
      onClose={onClose}
      title={tr("Resource allocation of {name}", { name: info.name })}
      description={tr("What the pool guarantees, caps and shares among its VMs and child pools. An expandable reservation may borrow unreserved capacity from the parent pool.")}
      submitLabel={tr("Save")}
      canSubmit={JSON.stringify(body) !== JSON.stringify(before) && allocOk(cpu) && allocOk(mem)}
      done={tr("{name} updated", { name: info.name })}
      run={() => vs.patch(vc, `vcenter/resource-pool/${encodeURIComponent(pool)}`, body)}
    >
      <div className="space-y-4">
        <AllocationFields label={tr("CPU")} unit="MHz" a={cpu} set={setCpu} />
        <Switch size="sm" checked={cpuX} onChange={setCpuX} label={tr("Expandable CPU reservation")} />
        <AllocationFields label={tr("Memory")} unit="MB" a={mem} set={setMem} />
        <Switch size="sm" checked={memX} onChange={setMemX} label={tr("Expandable memory reservation")} />
      </div>
    </PlatformAction>
  );
}
