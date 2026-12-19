/**
 * VM settings on its overview: resource allocation and notes through vim25
 * (`/api/platform/vim/<vc>/vms/<vm>/resources|notes`), boot options through the vCenter REST
 * API (`vcenter/vm/<vm>/hardware/boot` and `…/boot/device`).
 */
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Picker } from "@/components/Picker";
import { Button, Card, Detail, ErrorNotice, Field, Icon, Input, Switch, Textarea } from "@/components/ui";
import { tr } from "@/lib/i18n";
import { PlatformAction } from "../vcf/common";
import { type VmInfo, useVs, vim, vs, waitTask } from "./api";
import type { VmRef } from "./vmActions";

const enc = encodeURIComponent;
const done = (text: string) => (r: "done" | "running") => (r === "done" ? text : tr("Still running in vCenter: {what}", { what: text }));

// ------------------------------------------------------------------ Resource allocation

export type Allocation = { reservation: number; limit: number; shares_level: string; shares: number };
type Resources = { cpu: Allocation; memory: Allocation };

const LEVELS = ["low", "normal", "high", "custom"];
const LEVEL_LABEL: Record<string, string> = { low: "Low", normal: "Normal", high: "High", custom: "Custom" };

function useResources(vm: VmRef) {
  return useQuery({
    queryKey: ["vsphere", vm.vc, "vim:resources", vm.vm],
    queryFn: () => vim.get<Resources>(vm.vc, `vms/${enc(vm.vm)}/resources`),
    retry: false,
  });
}

function shown(a: Allocation, unit: string) {
  const res = a.reservation > 0 ? `${a.reservation.toLocaleString()} ${unit}` : tr("None");
  const lim = a.limit < 0 ? tr("Unlimited") : `${a.limit.toLocaleString()} ${unit}`;
  const sh = a.shares_level === "custom" ? `${tr("Custom")} (${a.shares.toLocaleString()})` : tr(LEVEL_LABEL[a.shares_level] ?? a.shares_level);
  return { res, lim, sh };
}

export function ResourcesCard({ vm }: { vm: VmRef }) {
  const q = useResources(vm);
  const [editing, setEditing] = useState(false);
  const row = (label: string, a: Allocation, unit: string) => {
    const s = shown(a, unit);
    return (
      <Detail label={label}>
        <span className="tabular-nums">
          {s.res} <span className="text-muted">{tr("reserved")}</span> · {s.lim} · {s.sh} <span className="text-muted">{tr("shares")}</span>
        </span>
      </Detail>
    );
  };
  return (
    <Card title={tr("Resource allocation")} actions={q.data && <Button onClick={() => setEditing(true)}>{tr("Edit")}</Button>}>
      <ErrorNotice error={q.error} />
      {q.data ? (
        <dl>
          {row(tr("CPU"), q.data.cpu, "MHz")}
          {row(tr("Memory"), q.data.memory, "MB")}
        </dl>
      ) : (
        !q.error && <p className="text-sm text-muted">{tr("Loading…")}</p>
      )}
      {editing && q.data && <ResourcesDialog vm={vm} current={q.data} onClose={() => setEditing(false)} />}
    </Card>
  );
}

export function AllocationFields({ label, unit, a, set, max }: { label: string; unit: string; a: Allocation; set: (a: Allocation) => void; max?: number }) {
  const unlimited = a.limit < 0;
  return (
    <fieldset className="space-y-3 rounded-lg border border-line p-4">
      <legend className="px-1 text-sm font-medium">{label}</legend>
      <div className="grid grid-cols-2 gap-3">
        <Field label={tr("Reservation ({unit})", { unit })} hint={max ? tr("At most {n} {unit} (the VM's memory).", { n: max.toLocaleString(), unit }) : undefined}>
          {(id) => <Input id={id} type="number" min={0} max={max} value={a.reservation} onChange={(e) => set({ ...a, reservation: Math.max(0, Math.floor(Number(e.target.value) || 0)) })} />}
        </Field>
        <Field label={tr("Limit ({unit})", { unit })}>
          {(id) => <Input id={id} type="number" min={1} disabled={unlimited} value={unlimited ? "" : a.limit} placeholder={tr("Unlimited")} onChange={(e) => set({ ...a, limit: Math.max(1, Math.floor(Number(e.target.value) || 1)) })} />}
        </Field>
      </div>
      <Switch size="sm" checked={unlimited} onChange={(b) => set({ ...a, limit: b ? -1 : Math.max(a.reservation, 1) })} label={tr("Unlimited")} />
      <div className="grid grid-cols-2 gap-3">
        <Field label={tr("Shares")}>
          {(id) => <Picker id={id} value={a.shares_level} onChange={(l) => set({ ...a, shares_level: l })} options={LEVELS.map((l) => ({ value: l, label: tr(LEVEL_LABEL[l]) }))} />}
        </Field>
        {a.shares_level === "custom" && (
          <Field label={tr("Custom shares")}>{(id) => <Input id={id} type="number" min={1} max={1000000} value={a.shares} onChange={(e) => set({ ...a, shares: Math.floor(Number(e.target.value) || 0) })} />}</Field>
        )}
      </div>
    </fieldset>
  );
}

export const allocOk = (a: Allocation, max?: number) =>
  a.reservation >= 0 && (max === undefined || a.reservation <= max) && (a.limit === -1 || a.limit >= Math.max(a.reservation, 1)) && (a.shares_level !== "custom" || (a.shares >= 1 && a.shares <= 1_000_000));

function ResourcesDialog({ vm, current, onClose }: { vm: VmRef; current: Resources; onClose: () => void }) {
  const info = useVs<VmInfo>(vm.vc, `vcenter/vm/${enc(vm.vm)}`);
  const memMax = info.data?.memory?.size_MiB;
  const [v, setV] = useState<Resources>(current);
  const changed = JSON.stringify(v) !== JSON.stringify(current);
  return (
    <PlatformAction
      scope="vsphere"
      onClose={onClose}
      title={tr("Resource allocation of {name}", { name: vm.name })}
      description={tr("A reservation is guaranteed to the VM; a limit caps it even when the host has more; shares decide who gets more when VMs compete. A reservation the host can't give stops the VM from powering on.")}
      submitLabel={tr("Save")}
      canSubmit={changed && allocOk(v.cpu) && allocOk(v.memory, memMax)}
      done={done(tr("{name} updated", { name: vm.name }))}
      run={async () => waitTask(vm.vc, await vim.post<{ task: string }>(vm.vc, `vms/${enc(vm.vm)}/resources`, v))}
    >
      <ErrorNotice error={info.error} />
      <div className="space-y-4">
        <AllocationFields label={tr("CPU")} unit="MHz" a={v.cpu} set={(cpu) => setV({ ...v, cpu })} />
        <AllocationFields label={tr("Memory")} unit="MB" a={v.memory} set={(memory) => setV({ ...v, memory })} max={memMax} />
      </div>
    </PlatformAction>
  );
}

// ------------------------------------------------------------------ Notes

export function NotesCard({ vm }: { vm: VmRef }) {
  const q = useQuery({
    queryKey: ["vsphere", vm.vc, "vim:notes", vm.vm],
    queryFn: () => vim.get<{ notes: string }>(vm.vc, `vms/${enc(vm.vm)}/notes`),
    retry: false,
  });
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState("");
  return (
    <Card
      title={tr("Notes")}
      actions={
        q.data && (
          <Button
            onClick={() => {
              setText(q.data.notes);
              setEditing(true);
            }}
          >
            {tr("Edit")}
          </Button>
        )
      }
    >
      <ErrorNotice error={q.error} />
      {q.data ? (
        q.data.notes ? <p className="text-sm break-words whitespace-pre-wrap">{q.data.notes}</p> : <p className="text-sm text-muted">{tr("No notes.")}</p>
      ) : (
        !q.error && <p className="text-sm text-muted">{tr("Loading…")}</p>
      )}
      {editing && q.data && (
        <PlatformAction
          scope="vsphere"
          onClose={() => setEditing(false)}
          title={tr("Notes of {name}", { name: vm.name })}
          submitLabel={tr("Save")}
          canSubmit={text !== q.data.notes && text.length <= 4096}
          done={done(tr("{name} updated", { name: vm.name }))}
          run={async () => waitTask(vm.vc, await vim.post<{ task: string }>(vm.vc, `vms/${enc(vm.vm)}/notes`, { notes: text }))}
        >
          <Field label={tr("Notes")} hint={tr("{n} of 4096 characters. Shown in vSphere as the VM's notes.", { n: text.length })}>
            {(id) => <Textarea id={id} rows={6} value={text} maxLength={4096} onChange={(e) => setText(e.target.value)} autoFocus />}
          </Field>
        </PlatformAction>
      )}
    </Card>
  );
}

// ------------------------------------------------------------------ Boot options

type Boot = { type: "BIOS" | "EFI"; efi_legacy_boot?: boolean; network_protocol?: string; delay: number; retry: boolean; retry_delay: number; enter_setup_mode: boolean };
type BootEntry = { type: "CDROM" | "DISK" | "ETHERNET" | "FLOPPY"; nic?: string; disks?: string[] };
type Candidate = { key: string; label: string; icon: string; entry: BootEntry };

const entryKey = (e: BootEntry) => (e.type === "ETHERNET" ? `ETHERNET:${e.nic ?? ""}` : e.type);

function candidates(v: VmInfo): Candidate[] {
  const out: Candidate[] = [];
  const disks = Object.keys(v.disks ?? {});
  if (disks.length) out.push({ key: "DISK", label: tr("Hard disks"), icon: "hard-drive", entry: { type: "DISK", disks } });
  if (Object.keys(v.cdroms ?? {}).length) out.push({ key: "CDROM", label: tr("CD/DVD drive"), icon: "disc-3", entry: { type: "CDROM" } });
  for (const [id, n] of Object.entries(v.nics ?? {})) out.push({ key: `ETHERNET:${id}`, label: tr("{nic} (network boot)", { nic: n.label ?? id }), icon: "network", entry: { type: "ETHERNET", nic: id } });
  return out;
}

export function BootCard({ vm, info, on }: { vm: VmRef; info: VmInfo; on: boolean }) {
  const boot = useVs<Boot>(vm.vc, `vcenter/vm/${enc(vm.vm)}/hardware/boot`, { retry: false });
  const order = useVs<BootEntry[]>(vm.vc, `vcenter/vm/${enc(vm.vm)}/hardware/boot/device`, { retry: false });
  const [editing, setEditing] = useState(false);
  const cands = candidates(info);
  const label = (e: BootEntry) => cands.find((c) => c.key === entryKey(e))?.label ?? e.type;
  return (
    <Card title={tr("Boot options")} actions={boot.data && order.data && <Button onClick={() => setEditing(true)}>{tr("Edit")}</Button>}>
      <ErrorNotice error={boot.error ?? order.error} />
      {boot.data ? (
        <dl>
          <Detail label={tr("Firmware")}>{boot.data.type}</Detail>
          <Detail label={tr("Boot delay")}>{tr("{n} s", { n: (boot.data.delay / 1000).toLocaleString() })}</Detail>
          <Detail label={tr("Boot order")}>{order.data?.length ? order.data.map(label).join(" → ") : tr("Firmware default")}</Detail>
          <Detail label={tr("Enter setup")}>{boot.data.enter_setup_mode ? tr("At the next boot") : tr("No")}</Detail>
        </dl>
      ) : (
        !boot.error && <p className="text-sm text-muted">{tr("Loading…")}</p>
      )}
      {editing && boot.data && order.data && <BootDialog vm={vm} on={on} boot={boot.data} order={order.data} cands={cands} onClose={() => setEditing(false)} />}
    </Card>
  );
}

function BootDialog({ vm, on, boot, order, cands, onClose }: { vm: VmRef; on: boolean; boot: Boot; order: BootEntry[]; cands: Candidate[]; onClose: () => void }) {
  const [type, setType] = useState(boot.type);
  const [delay, setDelay] = useState(boot.delay / 1000);
  const [setup, setSetup] = useState(boot.enter_setup_mode);
  const startKeys = order.map(entryKey).filter((k) => cands.some((c) => c.key === k));
  const [list, setList] = useState<{ key: string; on: boolean }[]>([
    ...startKeys.map((key) => ({ key, on: true })),
    ...cands.filter((c) => !startKeys.includes(c.key)).map((c) => ({ key: c.key, on: false })),
  ]);
  const chosen = list.filter((x) => x.on).map((x) => x.key);
  const orderChanged = JSON.stringify(chosen) !== JSON.stringify(startKeys);
  const delayMs = Math.round(delay * 1000);
  const bootChanged = type !== boot.type || delayMs !== boot.delay || setup !== boot.enter_setup_mode;
  const move = (i: number, d: number) => {
    const j = i + d;
    if (j < 0 || j >= list.length) return;
    const l = [...list];
    [l[i], l[j]] = [l[j], l[i]];
    setList(l);
  };
  return (
    <PlatformAction
      scope="vsphere"
      danger={type !== boot.type}
      onClose={onClose}
      title={tr("Boot options of {name}", { name: vm.name })}
      submitLabel={tr("Save")}
      canSubmit={(orderChanged || bootChanged) && delay >= 0 && delay <= 600}
      done={tr("{name} updated", { name: vm.name })}
      run={async () => {
        if (bootChanged) {
          const spec: Partial<Boot> = {};
          if (type !== boot.type) spec.type = type;
          if (delayMs !== boot.delay) spec.delay = delayMs;
          if (setup !== boot.enter_setup_mode) spec.enter_setup_mode = setup;
          await vs.patch(vm.vc, `vcenter/vm/${enc(vm.vm)}/hardware/boot`, spec);
        }
        if (orderChanged) await vs.put(vm.vc, `vcenter/vm/${enc(vm.vm)}/hardware/boot/device`, { devices: chosen.map((k) => cands.find((c) => c.key === k)!.entry) });
        return "ok";
      }}
    >
      <div className="space-y-4">
        <Field
          label={tr("Firmware")}
          hint={on ? tr("Power the VM off to change the firmware.") : type !== boot.type ? tr("An installed guest OS usually won't boot after the firmware changes.") : undefined}
        >
          {(id) => (
            <Picker
              id={id}
              value={type}
              onChange={(t) => setType(t as Boot["type"])}
              disabled={on}
              options={[
                { value: "EFI", label: "EFI" },
                { value: "BIOS", label: "BIOS" },
              ]}
            />
          )}
        </Field>
        <Field label={tr("Boot delay (seconds)")} hint={tr("Time to press a key for the boot menu, 0 to 600.")}>
          {(id) => <Input id={id} type="number" min={0} max={600} step={0.5} value={delay} onChange={(e) => setDelay(Number(e.target.value) || 0)} />}
        </Field>
        <Switch checked={setup} onChange={setSetup} label={tr("Enter firmware setup at the next boot")} hint={tr("vCenter clears this after that boot.")} />
        <div>
          <p className="mb-1.5 text-sm font-medium">{tr("Boot order")}</p>
          <p className="mb-2 text-xs text-muted">{tr("Ticked devices are tried from top to bottom. Tick none to use the firmware's default order.")}</p>
          <ul className="divide-y divide-line rounded-lg border border-line">
            {list.map((x, i) => {
              const c = cands.find((c) => c.key === x.key)!;
              return (
                <li key={x.key} className="flex items-center gap-3 px-3 py-2 text-sm">
                  <input type="checkbox" aria-label={c.label} checked={x.on} onChange={(e) => setList(list.map((y) => (y.key === x.key ? { ...y, on: e.target.checked } : y)))} className="size-4 accent-cable" />
                  <Icon name={c.icon} className="text-muted" />
                  <span className={x.on ? "flex-1" : "flex-1 text-muted"}>{c.label}</span>
                  <button type="button" aria-label={tr("Move {name} up", { name: c.label })} disabled={i === 0} onClick={() => move(i, -1)} className="rounded p-1 text-muted hover:bg-ink/5 disabled:opacity-30">
                    <Icon name="arrow-up" />
                  </button>
                  <button type="button" aria-label={tr("Move {name} down", { name: c.label })} disabled={i === list.length - 1} onClick={() => move(i, 1)} className="rounded p-1 text-muted hover:bg-ink/5 disabled:opacity-30">
                    <Icon name="arrow-down" />
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      </div>
    </PlatformAction>
  );
}
