/**
 * Scheduled tasks of a VM (vCenter's ScheduledTaskManager, server routes
 * `/api/platform/vim/<vc>/vms/<vm>/scheduled-tasks`): power on, power off, guest shutdown,
 * reboot, suspend or a snapshot, once or every few days or weeks. vCenter keeps the times in
 * UTC: this page shows and takes them in the browser's time zone.
 */
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { type Column, DataTable } from "@/components/DataTable";
import { Picker } from "@/components/Picker";
import { Button, ErrorNotice, Field, Icon, Input, type Status, StatusDot, Switch } from "@/components/ui";
import { fmtDate } from "@/lib/format";
import { tr } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { PlatformAction } from "../vcf/common";
import { vim } from "./api";
import type { VmRef } from "./vmActions";

const enc = encodeURIComponent;

type Schedule =
  | { kind: "once"; run_at: string }
  | { kind: "daily"; hour: number; minute: number; interval: number }
  | { kind: "weekly"; hour: number; minute: number; interval: number; days: string[] }
  | { kind: "other"; description: string };

type SnapshotArgs = { name: string; description: string; memory: boolean; quiesce: boolean };

export type ScheduledTask = {
  task: string;
  name: string;
  description: string;
  enabled: boolean;
  action: string;
  snapshot: SnapshotArgs | null;
  schedule: Schedule;
  state: string;
  error: string | null;
  next_run: string | null;
  prev_run: string | null;
  modified_by: string | null;
};

type Spec = Omit<ScheduledTask, "task" | "state" | "error" | "next_run" | "prev_run" | "modified_by">;

const ACTIONS: { value: string; label: string; description: string }[] = [
  { value: "power_on", label: "Power on", description: "Start the virtual machine." },
  { value: "shutdown", label: "Shut down guest OS", description: "Ask the guest to shut down (needs VMware Tools)." },
  { value: "reboot", label: "Restart guest OS", description: "Ask the guest to restart (needs VMware Tools)." },
  { value: "power_off", label: "Power off", description: "Cut the power, like pulling the plug." },
  { value: "suspend", label: "Suspend", description: "Pause it, keeping the memory on disk." },
  { value: "snapshot", label: "Take a snapshot", description: "A restore point of the disks, and optionally the memory." },
];
const actionLabel = (a: string) => tr(ACTIONS.find((x) => x.value === a)?.label ?? a);

const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const DAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** Minutes the browser's time zone is ahead of UTC now. */
const zoneOffset = () => -new Date().getTimezoneOffset();

/**
 * Moves a time of day (and its weekdays) by `offset` minutes: local → UTC with `-zoneOffset()`,
 * UTC → local with `zoneOffset()`. Crossing midnight moves each weekday along.
 */
function shiftTime(hour: number, minute: number, days: string[], offset: number) {
  const t = hour * 60 + minute + offset;
  const dayShift = Math.floor(t / 1440);
  const m = ((t % 1440) + 1440) % 1440;
  return {
    hour: Math.floor(m / 60),
    minute: m % 60,
    days: days.map((d) => DAYS[(((DAYS.indexOf(d) + dayShift) % 7) + 7) % 7]).sort((a, b) => DAYS.indexOf(a) - DAYS.indexOf(b)),
  };
}

const pad = (n: number) => String(n).padStart(2, "0");

function describe(s: Schedule) {
  if (s.kind === "once") return tr("Once, {at}", { at: fmtDate(s.run_at) });
  if (s.kind === "other") return s.description;
  const l = shiftTime(s.hour, s.minute, s.kind === "weekly" ? s.days : [], zoneOffset());
  const at = `${pad(l.hour)}:${pad(l.minute)}`;
  if (s.kind === "daily") return s.interval === 1 ? tr("Every day at {at}", { at }) : tr("Every {n} days at {at}", { n: s.interval, at });
  const days = l.days.map((d) => tr(DAY_SHORT[DAYS.indexOf(d)])).join(", ");
  return s.interval === 1 ? tr("Every week on {days} at {at}", { days, at }) : tr("Every {n} weeks on {days} at {at}", { n: s.interval, days, at });
}

const editable = (t: ScheduledTask) => t.schedule.kind !== "other" && ACTIONS.some((a) => a.value === t.action);
const specOf = (t: ScheduledTask): Spec => ({ name: t.name, description: t.description, enabled: t.enabled, action: t.action, snapshot: t.snapshot, schedule: t.schedule });

/** Running now, disabled, last run failed, or waiting for its next run. */
function statusOf(t: ScheduledTask): { status: Status; label: string } {
  if (t.state === "running") return { status: "ok", label: "Running" };
  if (!t.enabled) return { status: "off", label: "Disabled" };
  if (t.state === "error") return { status: "error", label: "Last run failed" };
  return { status: "ok", label: "Enabled" };
}

type Op = { kind: "new" } | { kind: "edit" | "run" | "delete" | "toggle"; t: ScheduledTask };

export function ScheduledTasksPanel({ vm }: { vm: VmRef }) {
  const base = `vms/${enc(vm.vm)}/scheduled-tasks`;
  const q = useQuery({
    queryKey: ["vsphere", vm.vc, "vim:scheduled-tasks", vm.vm],
    queryFn: () => vim.get<ScheduledTask[]>(vm.vc, base),
    retry: false,
    refetchInterval: 30_000,
  });
  const [op, setOp] = useState<Op | null>(null);
  const close = () => setOp(null);
  const notHere = tr("Change it in the vSphere Client");
  const columns: Column<ScheduledTask>[] = [
    {
      key: "name",
      header: tr("Name"),
      cell: (t) => (
        <span className="flex min-w-0 items-center gap-2">
          <Icon name="clock" className={cn("size-4 shrink-0", t.enabled ? "text-cable" : "text-muted")} />
          <span className="min-w-0">
            <span className="block truncate font-medium" title={t.description ? `${t.name}\n${t.description}` : t.name}>
              {t.name}
            </span>
            {t.state === "error" && t.error && (
              <span className="block truncate text-xs text-led-red" title={t.error}>
                {t.error}
              </span>
            )}
          </span>
        </span>
      ),
      value: (t) => t.name,
    },
    { key: "action", header: tr("Action"), width: "10.5rem", hideBelow: "sm", cell: (t) => actionLabel(t.action), value: (t) => actionLabel(t.action) },
    { key: "schedule", header: tr("Schedule"), cell: (t) => describe(t.schedule), value: (t) => describe(t.schedule) },
    {
      key: "next",
      header: tr("Next run"),
      width: "11.5rem",
      hideBelow: "md",
      cell: (t) => (t.enabled && t.next_run ? fmtDate(t.next_run) : <span className="text-muted">—</span>),
      value: (t) => (t.enabled ? t.next_run : null),
    },
    {
      key: "last",
      header: tr("Last run"),
      width: "11.5rem",
      hideBelow: "lg",
      cell: (t) => (t.prev_run ? fmtDate(t.prev_run) : <span className="text-muted">{tr("Not run yet")}</span>),
      value: (t) => t.prev_run,
    },
    {
      key: "status",
      header: tr("Status"),
      width: "10rem",
      cell: (t) => <StatusDot {...statusOf(t)} />,
      value: (t) => tr(statusOf(t).label),
      csv: (t) => (t.state === "error" && t.error ? `${tr(statusOf(t).label)}: ${t.error}` : tr(statusOf(t).label)),
    },
    { key: "modified", header: tr("Modified by"), width: "13rem", hideBelow: "xl", cell: (t) => t.modified_by ?? <span className="text-muted">—</span>, value: (t) => t.modified_by ?? "" },
  ];
  return (
    <>
      <ErrorNotice error={q.error} className="mb-4" />
      {!q.error && (
        <DataTable
          rows={q.data}
          columns={columns}
          rowKey={(t) => t.task}
          loading={q.isPending}
          tableId="vs-vm-scheduled-tasks"
          noun={tr("scheduled tasks")}
          rowLabel={(t) => t.name}
          empty={tr("No scheduled tasks. vCenter can power this virtual machine on or off, restart it or take a snapshot at set times.")}
          onRefresh={() => q.refetch()}
          refreshing={q.isFetching}
          toolbar={
            <Button className="h-9" onClick={() => setOp({ kind: "new" })}>
              <Icon name="clock" />
              {tr("New scheduled task")}
            </Button>
          }
          rowActions={(t) => [
            { label: tr("Run now"), icon: "play", disabled: t.state === "running", onSelect: () => setOp({ kind: "run", t }) },
            { label: tr("Edit"), icon: "pencil", disabled: !editable(t) && notHere, onSelect: () => setOp({ kind: "edit", t }) },
            { label: t.enabled ? tr("Disable") : tr("Enable"), icon: t.enabled ? "pause" : "power", disabled: !editable(t) && notHere, onSelect: () => setOp({ kind: "toggle", t }) },
            "-",
            { label: tr("Delete"), icon: "trash", danger: true, onSelect: () => setOp({ kind: "delete", t }) },
          ]}
        />
      )}
      {(op?.kind === "new" || op?.kind === "edit") && <TaskDialog vm={vm} task={op.kind === "edit" ? op.t : undefined} onClose={close} />}
      {op?.kind === "run" && (
        <PlatformAction
          scope="vsphere"
          onClose={close}
          title={tr("Run {name} now?", { name: op.t.name })}
          submitLabel={tr("Run now")}
          done={tr("{name} started", { name: op.t.name })}
          run={() => vim.post(vm.vc, `${base}/${enc(op.t.task)}/run`)}
        >
          <p className="text-sm">{tr("{action} on {vm} now, outside its schedule. The schedule itself stays as it is.", { action: actionLabel(op.t.action), vm: vm.name })}</p>
        </PlatformAction>
      )}
      {op?.kind === "toggle" && (
        <PlatformAction
          scope="vsphere"
          onClose={close}
          title={op.t.enabled ? tr("Disable {name}?", { name: op.t.name }) : tr("Enable {name}?", { name: op.t.name })}
          submitLabel={op.t.enabled ? tr("Disable") : tr("Enable")}
          done={op.t.enabled ? tr("{name} disabled", { name: op.t.name }) : tr("{name} enabled", { name: op.t.name })}
          run={() => vim.post(vm.vc, `${base}/${enc(op.t.task)}`, { ...specOf(op.t), enabled: !op.t.enabled })}
        >
          <p className="text-sm">{op.t.enabled ? tr("It stops running on its schedule until it is enabled again.") : tr("It runs on its schedule again: {when}.", { when: describe(op.t.schedule) })}</p>
        </PlatformAction>
      )}
      {op?.kind === "delete" && (
        <PlatformAction
          scope="vsphere"
          danger
          onClose={close}
          title={tr("Delete {name}?", { name: op.t.name })}
          submitLabel={tr("Delete scheduled task")}
          done={tr("{name} deleted", { name: op.t.name })}
          run={() => vim.del(vm.vc, `${base}/${enc(op.t.task)}`)}
        >
          <p className="text-sm">{tr("The task no longer runs. The virtual machine itself is not changed.")}</p>
        </PlatformAction>
      )}
    </>
  );
}

/** `YYYY-MM-DDTHH:MM` in local time, for a datetime-local input. */
function localInput(d: Date) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function TaskDialog({ vm, task, onClose }: { vm: VmRef; task?: ScheduledTask; onClose: () => void }) {
  const s = task?.schedule;
  const local = s && s.kind !== "once" && s.kind !== "other" ? shiftTime(s.hour, s.minute, s.kind === "weekly" ? s.days : [], zoneOffset()) : null;
  const [name, setName] = useState(task?.name ?? "");
  const [description, setDescription] = useState(task?.description ?? "");
  const [enabled, setEnabled] = useState(task?.enabled ?? true);
  const [action, setAction] = useState(task?.action ?? "power_on");
  const [snapName, setSnapName] = useState(task?.snapshot?.name ?? `${vm.name} scheduled`);
  const [snapMemory, setSnapMemory] = useState(task?.snapshot?.memory ?? false);
  const [snapQuiesce, setSnapQuiesce] = useState(task?.snapshot?.quiesce ?? false);
  const [kind, setKind] = useState<"once" | "daily" | "weekly">(s && s.kind !== "other" ? s.kind : "once");
  const [runAt, setRunAt] = useState(s?.kind === "once" ? localInput(new Date(s.run_at)) : localInput(new Date(Date.now() + 3600_000)));
  const [time, setTime] = useState(local ? `${pad(local.hour)}:${pad(local.minute)}` : "02:00");
  const [every, setEvery] = useState(String(s && (s.kind === "daily" || s.kind === "weekly") ? s.interval : 1));
  const [days, setDays] = useState<string[]>(local && s?.kind === "weekly" ? local.days : ["saturday"]);
  const [h, m] = time.split(":").map(Number);
  const n = Number(every);
  const runAtDate = new Date(runAt);
  const valid =
    name.trim().length > 0 &&
    name.trim().length <= 80 &&
    (action !== "snapshot" || (snapName.trim().length > 0 && snapName.trim().length <= 80)) &&
    (kind === "once"
      ? !Number.isNaN(runAtDate.getTime()) && runAtDate.getTime() > Date.now()
      : Number.isInteger(h) && Number.isInteger(m) && Number.isInteger(n) && n >= 1 && n <= 365 && (kind === "daily" || days.length > 0));
  const schedule = (): Schedule => {
    if (kind === "once") return { kind, run_at: runAtDate.toISOString() };
    const u = shiftTime(h, m, kind === "weekly" ? days : [], -zoneOffset());
    return kind === "daily" ? { kind, hour: u.hour, minute: u.minute, interval: n } : { kind, hour: u.hour, minute: u.minute, interval: n, days: u.days };
  };
  const spec = (): Spec => ({
    name: name.trim(),
    description,
    enabled,
    action,
    snapshot: action === "snapshot" ? { name: snapName.trim(), description: "", memory: snapMemory, quiesce: !snapMemory && snapQuiesce } : null,
    schedule: schedule(),
  });
  const base = `vms/${enc(vm.vm)}/scheduled-tasks`;
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return (
    <PlatformAction
      scope="vsphere"
      size="lg"
      onClose={onClose}
      title={task ? tr("Edit {name}", { name: task.name }) : tr("New scheduled task for {name}", { name: vm.name })}
      description={tr("Times are in your time zone ({zone}); vCenter runs the task even when nobody is signed in.", { zone })}
      submitLabel={task ? tr("Save") : tr("Create")}
      done={task ? tr("{name} saved", { name: name.trim() }) : tr("{name} created", { name: name.trim() })}
      canSubmit={valid}
      run={() => (task ? vim.post(vm.vc, `${base}/${enc(task.task)}`, spec()) : vim.post(vm.vc, base, spec()))}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={tr("Name")}>{(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoFocus placeholder={tr("Nightly shutdown")} />}</Field>
        <Field label={tr("Action")}>
          {(id) => <Picker id={id} value={action} onChange={setAction} options={ACTIONS.map((a) => ({ value: a.value, label: tr(a.label), description: tr(a.description) }))} />}
        </Field>
        <div className="sm:col-span-2">
          <Field label={tr("Description")}>{(id) => <Input id={id} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={1024} />}</Field>
        </div>
        {action === "snapshot" && (
          <>
            <Field label={tr("Snapshot name")} hint={tr("Each run adds a snapshot with this name: delete old ones, as they grow and slow the disks.")}>
              {(id) => <Input id={id} value={snapName} onChange={(e) => setSnapName(e.target.value)} maxLength={80} />}
            </Field>
            <div className="grid content-start gap-3 pt-1">
              <Switch checked={snapMemory} onChange={setSnapMemory} label={tr("Include the memory")} hint={tr("Only if the VM is running when the task runs.")} />
              <Switch checked={snapQuiesce && !snapMemory} onChange={setSnapQuiesce} disabled={snapMemory} label={tr("Quiesce the guest file systems")} hint={tr("Needs VMware Tools.")} />
            </div>
          </>
        )}
        <div className="sm:col-span-2">
          <span className="mb-1.5 block text-sm font-medium">{tr("Runs")}</span>
          <div className="inline-flex rounded-md border border-line p-0.5" role="radiogroup">
            {(["once", "daily", "weekly"] as const).map((k) => (
              <button
                key={k}
                type="button"
                role="radio"
                aria-checked={kind === k}
                onClick={() => setKind(k)}
                className={cn("rounded px-3 py-1 text-sm", kind === k ? "bg-cable text-white" : "text-muted hover:text-ink")}
              >
                {k === "once" ? tr("Once") : k === "daily" ? tr("Every few days") : tr("Every few weeks")}
              </button>
            ))}
          </div>
        </div>
        {kind === "once" ? (
          <Field label={tr("Date and time")} hint={valid || runAtDate.getTime() > Date.now() ? undefined : tr("Pick a time in the future.")}>
            {(id) => <Input id={id} type="datetime-local" value={runAt} onChange={(e) => setRunAt(e.target.value)} />}
          </Field>
        ) : (
          <>
            <Field label={tr("Time")}>{(id) => <Input id={id} type="time" value={time} onChange={(e) => setTime(e.target.value)} />}</Field>
            <Field label={kind === "daily" ? tr("Every … days") : tr("Every … weeks")}>
              {(id) => <Input id={id} type="number" min={1} max={365} value={every} onChange={(e) => setEvery(e.target.value)} />}
            </Field>
            {kind === "weekly" && (
              <div className="sm:col-span-2">
                <span className="mb-1.5 block text-sm font-medium">{tr("On")}</span>
                <div className="flex flex-wrap gap-1.5">
                  {DAYS.map((d, i) => {
                    const on = days.includes(d);
                    return (
                      <button
                        key={d}
                        type="button"
                        aria-pressed={on}
                        onClick={() => setDays(on ? days.filter((x) => x !== d) : [...days, d])}
                        className={cn("w-12 rounded-md border py-1 text-sm", on ? "border-cable bg-cable/10 text-ink" : "border-line text-muted hover:text-ink")}
                      >
                        {tr(DAY_SHORT[i])}
                      </button>
                    );
                  })}
                </div>
                {days.length === 0 && <p className="mt-1 text-xs text-led-red">{tr("Pick at least one day.")}</p>}
              </div>
            )}
          </>
        )}
        <div className="sm:col-span-2">
          <Switch checked={enabled} onChange={setEnabled} label={tr("Enabled")} hint={tr("A disabled task is kept but doesn't run.")} />
        </div>
      </div>
    </PlatformAction>
  );
}
