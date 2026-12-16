/**
 * VM upkeep through vim25 (`/api/platform/vim/<vc>/vms/<vm>/…`): the question a VM waits on
 * (`question`, answered with `AnswerVM`) and its compatibility (hardware version): upgrade now
 * when powered off, or schedule it for the next power cycle (`compatibility/…`).
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Picker } from "@/components/Picker";
import { Badge, Button, Field, Icon } from "@/components/ui";
import { tr } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { PlatformAction } from "../vcf/common";
import { vim, waitTask } from "./api";
import type { VmRef } from "./vmActions";

const enc = encodeURIComponent;

type Question = { id: string; text: string; choices: { key: string; label: string }[]; default: number | null };
type HwVersion = { key: string; label: string; default: boolean };
type Compatibility = {
  version: string;
  label: string | null;
  upgrades: HwVersion[];
  scheduled: { policy: string; version: string | null; status: string | null } | null;
  power_state: string;
};

const num = (k: string) => k.replace("vmx-", "");

/** The question the VM waits on (it doesn't run on until it is answered). Shown only then. */
export function QuestionNotice({ vm }: { vm: VmRef }) {
  const q = useQuery({
    queryKey: ["vsphere", vm.vc, "vim:question", vm.vm],
    queryFn: () => vim.get<Question | null>(vm.vc, `vms/${enc(vm.vm)}/question`),
    retry: false,
    refetchInterval: 15_000,
  });
  const [open, setOpen] = useState(false);
  if (!q.data) return null;
  return (
    <div className="mb-5 flex items-center gap-3 rounded-md border border-led-amber/40 bg-led-amber/10 px-4 py-3 text-sm">
      <Icon name="warning" className="shrink-0 text-led-amber" />
      <span className="min-w-0 flex-1">
        <span className="font-medium">{tr("The virtual machine waits for an answer:")}</span> <span className="whitespace-pre-line">{q.data.text}</span>
      </span>
      <Button onClick={() => setOpen(true)}>{tr("Answer")}</Button>
      {open && <AnswerDialog vm={vm} q={q.data} onClose={() => setOpen(false)} />}
    </div>
  );
}

function AnswerDialog({ vm, q, onClose }: { vm: VmRef; q: Question; onClose: () => void }) {
  const qc = useQueryClient();
  const [choice, setChoice] = useState(q.choices[q.default ?? -1]?.key ?? "");
  const label = q.choices.find((c) => c.key === choice)?.label ?? "";
  return (
    <PlatformAction
      scope="vsphere"
      onClose={onClose}
      title={tr("Answer the question of {name}", { name: vm.name })}
      submitLabel={tr("Answer")}
      canSubmit={!!choice}
      done={tr("{name}: answered “{answer}”", { name: vm.name, answer: label })}
      onDone={() => qc.invalidateQueries({ queryKey: ["vsphere", vm.vc] })}
      run={() => vim.post(vm.vc, `vms/${enc(vm.vm)}/question`, { id: q.id, choice })}
    >
      <p className="whitespace-pre-line text-sm">{q.text}</p>
      <fieldset className="space-y-2" aria-label={tr("Answers")}>
        {q.choices.map((c, i) => (
          <label key={c.key} className={cn("flex cursor-pointer items-center gap-2.5 rounded-md border px-3 py-2 text-sm", choice === c.key ? "border-cable bg-cable/5" : "border-line")}>
            <input type="radio" name="answer" checked={choice === c.key} onChange={() => setChoice(c.key)} className="accent-[var(--color-cable)]" />
            <span className="flex-1">{c.label}</span>
            {i === q.default && <Badge>{tr("Default")}</Badge>}
          </label>
        ))}
      </fieldset>
    </PlatformAction>
  );
}

const SCHEDULE_LABEL: Record<string, string> = {
  onSoftPowerOff: "At the next guest OS shutdown",
  always: "At the next power off or guest shutdown",
};

/** The hardware version, with an upgrade button when a newer one is possible. */
export function CompatibilityValue({ vm, fallback }: { vm: VmRef; fallback: string }) {
  const q = useQuery({
    queryKey: ["vsphere", vm.vc, "vim:compatibility", vm.vm],
    queryFn: () => vim.get<Compatibility>(vm.vc, `vms/${enc(vm.vm)}/compatibility`),
    retry: false,
  });
  const [open, setOpen] = useState(false);
  const c = q.data;
  if (!c) return <>{fallback}</>;
  return (
    <span className="flex items-center gap-2">
      <span className="truncate" title={c.label ?? undefined}>
        {num(c.version)}
        {c.label && <span className="text-muted"> · {c.label}</span>}
      </span>
      {c.scheduled && <Badge tone="accent">{tr("Upgrade to {v} scheduled", { v: num(c.scheduled.version ?? "") })}</Badge>}
      {(c.upgrades.length > 0 || c.scheduled) && (
        <button type="button" className="shrink-0 text-cable hover:underline" onClick={() => setOpen(true)}>
          {c.scheduled ? tr("Change") : tr("Upgrade")}
        </button>
      )}
      {open && <UpgradeDialog vm={vm} c={c} onClose={() => setOpen(false)} />}
    </span>
  );
}

function UpgradeDialog({ vm, c, onClose }: { vm: VmRef; c: Compatibility; onClose: () => void }) {
  const qc = useQueryClient();
  const off = c.power_state === "poweredOff";
  const [version, setVersion] = useState(c.scheduled?.version ?? (c.upgrades.find((u) => u.default) ?? c.upgrades[0])?.key ?? "");
  const [when, setWhen] = useState<string>(c.scheduled ? "cancel" : off ? "now" : "onSoftPowerOff");
  const whenOptions = [
    ...(c.upgrades.length ? [{ value: "now", label: tr("Now"), description: off ? undefined : tr("The virtual machine must be powered off"), disabled: !off }] : []),
    ...(c.upgrades.length ? Object.entries(SCHEDULE_LABEL).map(([value, label]) => ({ value, label: tr(label) })) : []),
    ...(c.scheduled ? [{ value: "cancel", label: tr("Cancel the scheduled upgrade") }] : []),
  ];
  const what = when === "cancel" ? tr("{name}: scheduled upgrade cancelled", { name: vm.name }) : when === "now" ? tr("{name}: upgraded to {v}", { name: vm.name, v: num(version) }) : tr("{name}: upgrade to {v} scheduled", { name: vm.name, v: num(version) });
  return (
    <PlatformAction
      scope="vsphere"
      danger={when === "now"}
      onClose={onClose}
      title={tr("Upgrade the compatibility of {name}", { name: vm.name })}
      submitLabel={when === "cancel" ? tr("Cancel upgrade") : when === "now" ? tr("Upgrade") : tr("Schedule")}
      canSubmit={when === "cancel" || (!!version && (when !== "now" || off))}
      done={(r: "done" | "running") => (r === "done" ? what : tr("Still running in vCenter: {what}", { what }))}
      onDone={() => qc.invalidateQueries({ queryKey: ["vsphere", vm.vc] })}
      run={async () => {
        const path = `vms/${enc(vm.vm)}/compatibility/${when === "now" ? "upgrade" : "schedule"}`;
        const body = when === "now" ? { version } : when === "cancel" ? { policy: "never" } : { policy: when, version };
        return waitTask(vm.vc, await vim.post<{ task: string }>(vm.vc, path, body), 300_000);
      }}
    >
      <p className="text-sm">
        {tr("Now {v}.", { v: `${num(c.version)}${c.label ? ` (${c.label})` : ""}` })} {tr("A newer version gives the virtual machine newer virtual devices and limits. It can't be undone, and hosts older than the version can't run the virtual machine any more.")}
      </p>
      {when !== "cancel" && c.upgrades.length > 0 && (
        <Field label={tr("Version")}>{(id) => <Picker id={id} value={version} onChange={setVersion} options={c.upgrades.map((u) => ({ value: u.key, label: num(u.key), description: u.label + (u.default ? tr(" (default of the host)") : "") }))} />}</Field>
      )}
      <Field label={tr("When")}>{(id) => <Picker id={id} value={when} onChange={setWhen} options={whenOptions} />}</Field>
      {when === "now" && <p className="text-sm text-muted">{tr("Take a snapshot or a backup first: the guest OS sees new hardware at its next start.")}</p>}
    </PlatformAction>
  );
}
