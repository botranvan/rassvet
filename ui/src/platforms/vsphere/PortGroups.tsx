/**
 * Distributed port groups (vim25, `/api/platform/vim/<vc>/port-groups`): VLAN settings shown on
 * the VM networks page, and create / edit / delete of the port groups VMs connect to.
 */
import { useQueries } from "@tanstack/react-query";
import { useState } from "react";
import { Picker } from "@/components/Picker";
import { Field, Input } from "@/components/ui";
import { tr } from "@/lib/i18n";
import { PlatformAction } from "../vcf/common";
import { useVcenters, vim, waitTask } from "./api";

const enc = encodeURIComponent;

export type Vlan = { mode: "none" } | { mode: "vlan"; id: number } | { mode: "trunk"; ranges: { start: number; end: number }[] } | { mode: "private"; id: number };
export type PortGroup = { id: string; name: string; switch: { id: string; name: string }; uplink: boolean; vlan: Vlan | null; ports: number; binding: string; description: string; vms: number };
type Switches = { switches: { id: string; name: string }[]; port_groups: PortGroup[] };

export function vlanLabel(v: Vlan | null | undefined) {
  if (!v) return "—";
  switch (v.mode) {
    case "none":
      return tr("None");
    case "vlan":
      return tr("VLAN {id}", { id: v.id });
    case "trunk":
      return tr("Trunk {ranges}", { ranges: v.ranges.map((r) => (r.start === r.end ? r.start : `${r.start}–${r.end}`)).join(", ") });
    case "private":
      return tr("Private VLAN {id}", { id: v.id });
  }
}

/** Distributed switches and port groups of every connected vCenter, by vCenter. */
export function usePortGroups() {
  const vcs = useVcenters();
  const connected = (vcs.data ?? []).filter((v) => v.connected);
  const results = useQueries({
    queries: connected.map((v) => ({ queryKey: ["vsphere", v.id, "vim:port-groups"], queryFn: () => vim.get<Switches>(v.id, "port-groups"), retry: false })),
  });
  const byVc: Record<string, Switches | undefined> = {};
  connected.forEach((v, i) => (byVc[v.id] = results[i]?.data));
  return { byVc, connected, error: results.find((r) => r.error)?.error };
}

/** "100-199, 300" → ranges; null when unreadable. */
function parseRanges(s: string) {
  const out: { start: number; end: number }[] = [];
  for (const part of s.split(",").map((p) => p.trim()).filter(Boolean)) {
    const m = part.match(/^(\d{1,4})(?:\s*[-–]\s*(\d{1,4}))?$/);
    if (!m) return null;
    const start = Number(m[1]);
    const end = m[2] ? Number(m[2]) : start;
    if (start > end || end > 4094) return null;
    out.push({ start, end });
  }
  return out.length && out.length <= 64 ? out : null;
}

const MODES = [
  { value: "none", label: "None", description: "Untagged traffic." },
  { value: "vlan", label: "VLAN", description: "Traffic tagged with one VLAN id by the switch." },
  { value: "trunk", label: "VLAN trunking", description: "The guest tags its own traffic within the allowed ranges." },
];

export function PortGroupDialog({ vc: vcIn, pg, sw, onClose }: { vc?: string; pg?: PortGroup; sw?: Switches; onClose: () => void }) {
  const { byVc, connected } = usePortGroups();
  const [vcPick, setVc] = useState(vcIn ?? "");
  const withSwitches = connected.filter((v) => (byVc[v.id]?.switches.length ?? 0) > 0);
  const vc = vcPick || withSwitches[0]?.id || connected[0]?.id || "";
  const switches = (sw ?? byVc[vc])?.switches ?? [];
  const [swPick, setSw] = useState(pg?.switch.id ?? "");
  const swId = swPick || switches[0]?.id || "";
  const [name, setName] = useState(pg?.name ?? "");
  const [mode, setMode] = useState<string>(pg?.vlan?.mode === "private" ? "none" : (pg?.vlan?.mode ?? "vlan"));
  const [vlanId, setVlanId] = useState(pg?.vlan?.mode === "vlan" ? String(pg.vlan.id) : "");
  const [ranges, setRanges] = useState(pg?.vlan?.mode === "trunk" ? pg.vlan.ranges.map((r) => (r.start === r.end ? r.start : `${r.start}-${r.end}`)).join(", ") : "0-4094");
  const [ports, setPorts] = useState(String(pg?.ports ?? 8));
  const [description, setDescription] = useState(pg?.description ?? "");
  const id = Number(vlanId);
  const parsed = parseRanges(ranges);
  const vlan: Vlan | null = mode === "none" ? { mode: "none" } : mode === "vlan" ? (Number.isInteger(id) && id >= 1 && id <= 4094 ? { mode: "vlan", id } : null) : parsed ? { mode: "trunk", ranges: parsed } : null;
  const n = Number(ports);
  const valid = !!vc && !!swId && name.trim().length > 0 && name.trim().length <= 80 && !!vlan && Number.isInteger(n) && n >= 1 && n <= 8192;
  const body = { name: name.trim(), vlan, ports: n, description };
  return (
    <PlatformAction
      scope="vsphere"
      onClose={onClose}
      title={pg ? tr("Edit port group {name}", { name: pg.name }) : tr("Create port group")}
      description={pg ? (pg.vms ? tr("{n} VMs are connected: a VLAN change applies to them at once.", { n: pg.vms }) : undefined) : tr("A distributed port group: a network on every host of the distributed switch, that VMs connect to.")}
      danger={!!pg && pg.vms > 0 && JSON.stringify(vlan) !== JSON.stringify(pg.vlan)}
      submitLabel={pg ? tr("Save") : tr("Create port group")}
      canSubmit={valid}
      done={(r: "done" | "running") => {
        const t = pg ? tr("{name} updated", { name: name.trim() }) : tr("{name} created", { name: name.trim() });
        return r === "done" ? t : tr("Still running in vCenter: {what}", { what: t });
      }}
      run={async () => waitTask(vc, await (pg ? vim.post<{ task: string }>(vc, `port-groups/${enc(pg.id)}`, body) : vim.post<{ task: string }>(vc, `switches/${enc(swId)}/port-groups`, body)))}
    >
      <div className="space-y-4">
        {!pg && connected.length > 1 && (
          <Field label={tr("Workload domain")}>
            {(i) => (
              <Picker
                id={i}
                value={vc}
                onChange={(v) => {
                  setVc(v);
                  setSw("");
                }}
                options={connected.map((v) => ({ value: v.id, label: v.label, disabled: !(byVc[v.id]?.switches.length ?? 0) }))}
              />
            )}
          </Field>
        )}
        {!pg && (
          <Field label={tr("Distributed switch")} hint={byVc[vc] && !switches.length ? tr("This vCenter has no distributed switch.") : undefined}>
            {(i) => <Picker id={i} value={swId} onChange={setSw} loading={!byVc[vc]} options={switches.map((s) => ({ value: s.id, label: s.name, icon: "network" }))} />}
          </Field>
        )}
        <Field label={tr("Name")}>{(i) => <Input id={i} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoFocus />}</Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label={tr("VLAN type")}>{(i) => <Picker id={i} value={mode} onChange={setMode} options={MODES.map((m) => ({ ...m, label: tr(m.label), description: tr(m.description) }))} />}</Field>
          {mode === "vlan" && <Field label={tr("VLAN ID")}>{(i) => <Input id={i} type="number" min={1} max={4094} value={vlanId} onChange={(e) => setVlanId(e.target.value)} placeholder="1–4094" />}</Field>}
          {mode === "trunk" && (
            <Field label={tr("VLAN ranges")} hint={!parsed ? tr("Ranges like 100-199, 300 within 0 to 4094.") : undefined}>
              {(i) => <Input id={i} value={ranges} onChange={(e) => setRanges(e.target.value)} placeholder="100-199, 300" />}
            </Field>
          )}
        </div>
        {pg?.vlan?.mode === "private" && <p className="text-xs text-muted">{tr("This port group uses a private VLAN; saving here replaces it.")}</p>}
        <Field label={tr("Number of ports")} hint={tr("Grows by itself when more VMs connect.")}>
          {(i) => <Input id={i} type="number" min={1} max={8192} value={ports} onChange={(e) => setPorts(e.target.value)} />}
        </Field>
        <Field label={tr("Description")}>{(i) => <Input id={i} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={255} />}</Field>
      </div>
    </PlatformAction>
  );
}
