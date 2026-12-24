import { useState } from "react";
import { useNavigate } from "react-router";
import type { MenuEntry } from "@/components/Menu";
import { useToast } from "@/components/Toast";
import { Picker } from "@/components/Picker";
import { Field, Input, Switch } from "@/components/ui";
import { tr } from "@/lib/i18n";
import { PlatformAction } from "../vcf/common";
import { type PowerState, type VmInfo, mib, useVs, vim, vs } from "./api";
import { VmrcMissingDialog, openVmrc } from "./RemoteConsole";
import { ApplySpecDialog } from "./Specs";
import { MakeTemplateDialog } from "./VmTemplates";
import { CloneDialog, MigrateDialog, TemplateDialog } from "./vmManage";

/** A VM as the actions need it. */
export interface VmRef {
  vc: string;
  vm: string;
  name: string;
  power_state: PowerState;
  cpu_count?: number;
  memory_size_MiB?: number;
}

/** Power actions that only confirm (power off and reset also warn about lost data). */
type PowerAction = "start" | "shutdown" | "reboot" | "suspend";

type Dialog =
  | { kind: "resize" | "delete" | "stop" | "reset" | "clone" | "migrate" | "template" | "customize" | "unregister" | "make-template" | "vmrc-missing"; vm: VmRef }
  | { kind: "power"; vm: VmRef; action: PowerAction; refresh: () => void }
  | null;

const enc = encodeURIComponent;

/**
 * Power, resize, clone, migrate, template, console and delete actions of a VM: `menu(vm)` for a ⋮ menu, `dialogs` to
 * render once on the page.
 */
export function useVmActions(onDeleted?: () => void) {
  const toast = useToast();
  const [dialog, setDialog] = useState<Dialog>(null);
  const busy = false;
  const navigate = useNavigate();
  const webConsole = (vm: VmRef) => navigate(`/vsphere/vms/${enc(vm.vc)}/${enc(vm.vm)}?tab=console`);
  const power = (vm: VmRef, action: string) => vs.post(vm.vc, `vcenter/vm/${enc(vm.vm)}/power?action=${action}`);
  const guest = (vm: VmRef, action: string) => vs.post(vm.vc, `vcenter/vm/${enc(vm.vm)}/guest/power?action=${action}`);

  async function vmrc(vm: VmRef) {
    try {
      const t = await vs.post<{ ticket: string }>(vm.vc, `vcenter/vm/${enc(vm.vm)}/console/tickets`, { type: "VMRC" });
      // Only a VMware Remote Console link: never navigate to whatever else an answer holds.
      if (!/^vmrc:\/\//i.test(t.ticket)) throw new Error(tr("vCenter answered an unexpected console link"));
      if (!(await openVmrc(t.ticket))) setDialog((d) => d ?? { kind: "vmrc-missing", vm });
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), "error");
    }
  }

  const menu = (vm: VmRef, refresh: () => void): MenuEntry[] => {
    const on = vm.power_state === "POWERED_ON";
    const ask = (action: PowerAction) => () => setDialog({ kind: "power", vm, action, refresh });
    return [
      vm.power_state !== "POWERED_ON" && { label: tr("Power on"), icon: "play", onSelect: ask("start") },
      on && { label: tr("Shut down guest OS"), icon: "power", onSelect: ask("shutdown") },
      on && { label: tr("Restart guest OS"), icon: "rotate-ccw", onSelect: ask("reboot") },
      on && { label: tr("Suspend"), icon: "pause", onSelect: ask("suspend") },
      on && "-",
      on && { label: tr("Power off"), icon: "ban", danger: true, onSelect: () => setDialog({ kind: "stop", vm }) },
      on && { label: tr("Reset"), icon: "refresh", danger: true, onSelect: () => setDialog({ kind: "reset", vm }) },
      "-",
      { label: tr("Open web console"), icon: "monitor", disabled: !on && tr("Power on the virtual machine first"), onSelect: () => webConsole(vm) },
      { label: tr("Open in VMware Remote Console"), icon: "external-link", disabled: !on && tr("Power on the virtual machine first"), onSelect: () => vmrc(vm) },
      { label: tr("Change CPU and memory"), icon: "scaling", onSelect: () => setDialog({ kind: "resize", vm }) },
      { label: tr("Clone"), icon: "copy-plus", onSelect: () => setDialog({ kind: "clone", vm }) },
      { label: tr("Migrate"), icon: "arrow-right-left", onSelect: () => setDialog({ kind: "migrate", vm }) },
      { label: tr("Save as template"), icon: "archive", onSelect: () => setDialog({ kind: "template", vm }) },
      {
        label: tr("Convert to template"),
        icon: "archive-restore",
        disabled: vm.power_state !== "POWERED_OFF" && tr("Power the virtual machine off first"),
        onSelect: () => setDialog({ kind: "make-template", vm }),
      },
      {
        label: tr("Customize guest OS"),
        icon: "settings",
        disabled: vm.power_state !== "POWERED_OFF" && tr("Power the virtual machine off first"),
        onSelect: () => setDialog({ kind: "customize", vm }),
      },
      "-",
      {
        label: tr("Remove from inventory"),
        icon: "unlink",
        danger: true,
        disabled: vm.power_state !== "POWERED_OFF" && tr("Power the virtual machine off first"),
        onSelect: () => setDialog({ kind: "unregister", vm }),
      },
      { label: tr("Delete virtual machine"), icon: "trash", danger: true, onSelect: () => setDialog({ kind: "delete", vm }) },
    ];
  };

  const close = () => setDialog(null);
  const dialogs = dialog && (
    <>
      {dialog.kind === "resize" && <ResizeDialog vm={dialog.vm} onClose={close} />}
      {dialog.kind === "clone" && <CloneDialog vm={dialog.vm} onClose={close} />}
      {dialog.kind === "migrate" && <MigrateDialog vm={dialog.vm} onClose={close} />}
      {dialog.kind === "template" && <TemplateDialog vm={dialog.vm} onClose={close} />}
      {dialog.kind === "customize" && <ApplySpecDialog vm={dialog.vm} onClose={close} />}
      {dialog.kind === "make-template" && <MakeTemplateDialog vm={dialog.vm} onClose={close} onDone={() => onDeleted?.()} />}
      {dialog.kind === "vmrc-missing" && (
        <VmrcMissingDialog
          vm={dialog.vm}
          onClose={close}
          onWebConsole={() => {
            close();
            webConsole(dialog.vm);
          }}
          onRetry={() => {
            close();
            void vmrc(dialog.vm);
          }}
        />
      )}
      {dialog.kind === "unregister" && (
        <PlatformAction
          scope="vsphere"
          danger
          onClose={close}
          title={tr("Remove {name} from the inventory?", { name: dialog.vm.name })}
          submitLabel={tr("Remove from inventory")}
          done={tr("{name} removed from the inventory", { name: dialog.vm.name })}
          onDone={() => onDeleted?.()}
          run={() => vim.post(dialog.vm.vc, `vms/${enc(dialog.vm.vm)}/unregister`)}
        >
          <p className="text-sm">
            {tr("vCenter forgets the virtual machine but its files stay on the datastore: register its .vmx file again from the datastore browser to bring it back. Its snapshots stay, its tags, permissions and scheduled tasks are lost.")}
          </p>
        </PlatformAction>
      )}
      {dialog.kind === "power" && <PowerDialog vm={dialog.vm} action={dialog.action} onDone={dialog.refresh} onClose={close} run={() => (dialog.action === "shutdown" || dialog.action === "reboot" ? guest : power)(dialog.vm, dialog.action)} />}
      {(dialog.kind === "stop" || dialog.kind === "reset") && (
        <PlatformAction
          scope="vsphere"
          danger
          onClose={close}
          title={dialog.kind === "stop" ? tr("Power off {name}?", { name: dialog.vm.name }) : tr("Reset {name}?", { name: dialog.vm.name })}
          submitLabel={dialog.kind === "stop" ? tr("Power off") : tr("Reset")}
          done={dialog.kind === "stop" ? tr("{name} powered off", { name: dialog.vm.name }) : tr("{name} reset", { name: dialog.vm.name })}
          run={() => power(dialog.vm, dialog.kind === "stop" ? "stop" : "reset")}
        >
          <p className="text-sm">{tr("Like pulling the power cord: the guest OS doesn't shut down cleanly and unsaved data is lost. Prefer shutting down the guest OS.")}</p>
        </PlatformAction>
      )}
      {dialog.kind === "delete" && (
        <DeleteVmDialog
          vm={dialog.vm}
          onClose={close}
          onDone={() => onDeleted?.()}
          run={async () => {
            if (dialog.vm.power_state !== "POWERED_OFF") await power(dialog.vm, "stop");
            return vs.del(dialog.vm.vc, `vcenter/vm/${enc(dialog.vm.vm)}`);
          }}
        />
      )}
    </>
  );
  return { menu, dialogs, busy };
}

const POWER_TEXT: Record<PowerAction, { title: string; submit: string; done: string; body: string }> = {
  start: { title: "Power on {name}?", submit: "Power on", done: "{name} powering on", body: "The virtual machine starts and its guest OS boots." },
  shutdown: { title: "Shut down the guest OS of {name}?", submit: "Shut down", done: "{name} shutting down", body: "VMware Tools asks the guest OS to shut down cleanly; running applications stop." },
  reboot: { title: "Restart the guest OS of {name}?", submit: "Restart", done: "{name} restarting", body: "VMware Tools asks the guest OS to restart; it is unavailable until it boots again." },
  suspend: { title: "Suspend {name}?", submit: "Suspend", done: "{name} suspending", body: "The virtual machine's memory is saved to its datastore and it stops running until powered on again." },
};

/** Confirms a power or guest power action of a VM. */
function PowerDialog({ vm, action, run, onDone, onClose }: { vm: VmRef; action: PowerAction; run: () => Promise<unknown>; onDone: () => void; onClose: () => void }) {
  const t = POWER_TEXT[action];
  return (
    <PlatformAction
      scope="vsphere"
      danger={action !== "start"}
      onClose={onClose}
      title={tr(t.title, { name: vm.name })}
      submitLabel={tr(t.submit)}
      done={tr(t.done, { name: vm.name })}
      onDone={onDone}
      run={run}
    >
      <p className="text-sm">{tr(t.body)}</p>
    </PlatformAction>
  );
}

/** Deletes a VM and its disks once its name is typed. */
function DeleteVmDialog({ vm, run, onDone, onClose }: { vm: VmRef; run: () => Promise<unknown>; onDone: () => void; onClose: () => void }) {
  const [typed, setTyped] = useState("");
  return (
    <PlatformAction
      scope="vsphere"
      danger
      onClose={onClose}
      title={tr("Delete {name}?", { name: vm.name })}
      submitLabel={tr("Delete virtual machine")}
      canSubmit={typed === vm.name}
      done={tr("{name} deleted", { name: vm.name })}
      onDone={onDone}
      run={run}
    >
      <p className="text-sm">
        {vm.power_state !== "POWERED_OFF" ? tr("The virtual machine is powered off first. Its disks are deleted with it.") : tr("Its disks are deleted with it.")}
      </p>
      <Field label={tr("Type {name} to confirm", { name: vm.name })}>{(fid) => <Input id={fid} value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />}</Field>
    </PlatformAction>
  );
}

function ResizeDialog({ vm, onClose }: { vm: VmRef; onClose: () => void }) {
  const info = useVs<VmInfo>(vm.vc, `vcenter/vm/${encodeURIComponent(vm.vm)}`);
  const [cpu, setCpu] = useState(String(vm.cpu_count ?? 1));
  const [mem, setMem] = useState(String((vm.memory_size_MiB ?? 1024) / 1024));
  const [cores, setCores] = useState<string>();
  const [cpuHot, setCpuHot] = useState<boolean>();
  const [memHot, setMemHot] = useState<boolean>();
  const off = vm.power_state === "POWERED_OFF";
  const now = info.data;
  const cpuN = Number(cpu);
  const memMiB = Math.round(Number(mem) * 1024);
  const nowCores = now?.cpu?.cores_per_socket ?? 1;
  const coresN = Number(cores ?? nowCores);
  // Cores per socket must divide the vCPU count; the list follows the count being typed.
  const coreOptions = Number.isInteger(cpuN) && cpuN >= 1 && cpuN <= 768 ? Array.from({ length: cpuN }, (_, i) => i + 1).filter((n) => cpuN % n === 0) : [];
  const coresChanged = !!now && coresN !== nowCores;
  const cpuHotChanged = !!now && cpuHot !== undefined && cpuHot !== !!now.cpu?.hot_add_enabled;
  const memHotChanged = !!now && memHot !== undefined && memHot !== !!now.memory?.hot_add_enabled;
  const cpuChanged = cpuN !== vm.cpu_count;
  const memChanged = memMiB !== vm.memory_size_MiB;
  const valid =
    Number.isInteger(cpuN) &&
    cpuN >= 1 &&
    cpuN <= 768 &&
    memMiB >= 4 &&
    cpuN % coresN === 0 &&
    (cpuChanged || memChanged || coresChanged || cpuHotChanged || memHotChanged);
  return (
    <PlatformAction
      scope="vsphere"
      onClose={onClose}
      size="lg"
      title={tr("Change CPU and memory of {name}", { name: vm.name })}
      description={
        off
          ? undefined
          : tr("The virtual machine is running: only increases allowed by CPU / memory hot add work. Cores per socket and the hot add switches change only while it is powered off.")
      }
      submitLabel={tr("Apply")}
      done={tr("{name} changed", { name: vm.name })}
      canSubmit={valid}
      run={async () => {
        const id = encodeURIComponent(vm.vm);
        const c: Record<string, unknown> = {};
        if (cpuChanged) c.count = cpuN;
        if (coresChanged || (cpuChanged && cpuN % nowCores !== 0)) c.cores_per_socket = coresN;
        if (cpuHotChanged) c.hot_add_enabled = cpuHot;
        if (Object.keys(c).length) await vs.patch(vm.vc, `vcenter/vm/${id}/hardware/cpu`, c);
        const m: Record<string, unknown> = {};
        if (memChanged) m.size_MiB = memMiB;
        if (memHotChanged) m.hot_add_enabled = memHot;
        if (Object.keys(m).length) await vs.patch(vm.vc, `vcenter/vm/${id}/hardware/memory`, m);
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={tr("vCPUs")} hint={tr("Now {n}", { n: vm.cpu_count ?? "—" })}>
          {(id) => (
            <Input
              id={id}
              type="number"
              min={1}
              max={768}
              value={cpu}
              onChange={(e) => {
                setCpu(e.target.value);
                const n = Number(e.target.value);
                if (n >= 1 && n % coresN !== 0) setCores(off ? "1" : String(nowCores));
              }}
            />
          )}
        </Field>
        <Field label={tr("Memory (GiB)")} hint={tr("Now {n}", { n: mib(vm.memory_size_MiB) })}>
          {(id) => <Input id={id} type="number" min={0.25} step={0.25} value={mem} onChange={(e) => setMem(e.target.value)} />}
        </Field>
        <Field
          label={tr("Cores per socket")}
          hint={
            now
              ? cpuN % coresN === 0
                ? tr("{s} socket(s) · now {n} per socket", { n: nowCores, s: coresN ? cpuN / coresN : "—" })
                : tr("Must divide the vCPU count.")
              : tr("Loading…")
          }
        >
          {(id) => (
            <Picker
              id={id}
              value={String(coresN)}
              onChange={setCores}
              disabled={!off || !now}
              loading={info.isLoading}
              options={coreOptions.map((n) => ({ value: String(n), label: String(n), description: tr("{s} socket(s)", { s: cpuN / n }) }))}
            />
          )}
        </Field>
        <div className="grid content-start gap-3 pt-1">
          <Switch
            checked={cpuHot ?? !!now?.cpu?.hot_add_enabled}
            onChange={setCpuHot}
            disabled={!off || !now}
            label={tr("CPU hot add")}
            hint={tr("Add vCPUs while the virtual machine runs.")}
          />
          <Switch
            checked={memHot ?? !!now?.memory?.hot_add_enabled}
            onChange={setMemHot}
            disabled={!off || !now}
            label={tr("Memory hot add")}
            hint={tr("Add memory while the virtual machine runs.")}
          />
        </div>
      </div>
      {info.error && <p className="mt-3 text-sm text-led-red">{tr("Could not read the current settings: {e}", { e: String((info.error as Error).message) })}</p>}
    </PlatformAction>
  );
}
