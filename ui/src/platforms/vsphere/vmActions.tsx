import { useState } from "react";
import type { MenuEntry } from "@/components/Menu";
import { useToast } from "@/components/Toast";
import { Field, Input } from "@/components/ui";
import { tr } from "@/lib/i18n";
import { PlatformAction } from "../vcf/common";
import { type PowerState, mib, vs } from "./api";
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

type Dialog = { kind: "resize" | "delete" | "stop" | "reset" | "clone" | "migrate" | "template"; vm: VmRef } | null;

const enc = encodeURIComponent;

/**
 * Power, resize, clone, migrate, template, console and delete actions of a VM: `menu(vm)` for a ⋮ menu, `dialogs` to
 * render once on the page.
 */
export function useVmActions(onDeleted?: () => void) {
  const toast = useToast();
  const [dialog, setDialog] = useState<Dialog>(null);
  const [busy, setBusy] = useState(false);

  async function quick(vm: VmRef, label: string, run: () => Promise<unknown>) {
    setBusy(true);
    try {
      await run();
      toast(tr("{action}: {name}", { action: label, name: vm.name }));
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), "error");
    } finally {
      setBusy(false);
    }
  }
  const power = (vm: VmRef, action: string) => vs.post(vm.vc, `vcenter/vm/${enc(vm.vm)}/power?action=${action}`);
  const guest = (vm: VmRef, action: string) => vs.post(vm.vc, `vcenter/vm/${enc(vm.vm)}/guest/power?action=${action}`);

  async function console(vm: VmRef) {
    try {
      const t = await vs.post<{ ticket: string }>(vm.vc, `vcenter/vm/${enc(vm.vm)}/console/tickets`, { type: "VMRC" });
      window.location.href = t.ticket;
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), "error");
    }
  }

  const menu = (vm: VmRef, refresh: () => void): MenuEntry[] => {
    const on = vm.power_state === "POWERED_ON";
    const run = (label: string, f: () => Promise<unknown>) => () => quick(vm, label, f).then(refresh);
    return [
      vm.power_state !== "POWERED_ON" && { label: tr("Power on"), icon: "play", onSelect: run(tr("Powering on"), () => power(vm, "start")) },
      on && { label: tr("Shut down guest OS"), icon: "power", onSelect: run(tr("Shutting down"), () => guest(vm, "shutdown")) },
      on && { label: tr("Restart guest OS"), icon: "rotate-ccw", onSelect: run(tr("Restarting"), () => guest(vm, "reboot")) },
      on && { label: tr("Suspend"), icon: "pause", onSelect: run(tr("Suspending"), () => power(vm, "suspend")) },
      on && "-",
      on && { label: tr("Power off"), icon: "ban", danger: true, onSelect: () => setDialog({ kind: "stop", vm }) },
      on && { label: tr("Reset"), icon: "refresh", danger: true, onSelect: () => setDialog({ kind: "reset", vm }) },
      "-",
      { label: tr("Open remote console"), icon: "monitor", onSelect: () => console(vm) },
      { label: tr("Change CPU and memory"), icon: "scaling", onSelect: () => setDialog({ kind: "resize", vm }) },
      { label: tr("Clone"), icon: "copy-plus", onSelect: () => setDialog({ kind: "clone", vm }) },
      { label: tr("Migrate"), icon: "arrow-right-left", onSelect: () => setDialog({ kind: "migrate", vm }) },
      { label: tr("Save as template"), icon: "archive", onSelect: () => setDialog({ kind: "template", vm }) },
      "-",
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
        <PlatformAction
          scope="vsphere"
          danger
          onClose={close}
          title={tr("Delete {name}?", { name: dialog.vm.name })}
          submitLabel={tr("Delete virtual machine")}
          done={tr("{name} deleted", { name: dialog.vm.name })}
          onDone={() => onDeleted?.()}
          run={async () => {
            if (dialog.vm.power_state !== "POWERED_OFF") await power(dialog.vm, "stop");
            return vs.del(dialog.vm.vc, `vcenter/vm/${enc(dialog.vm.vm)}`);
          }}
        >
          <p className="text-sm">
            {dialog.vm.power_state !== "POWERED_OFF"
              ? tr("The virtual machine is powered off first. Its disks are deleted with it.")
              : tr("Its disks are deleted with it.")}
          </p>
        </PlatformAction>
      )}
    </>
  );
  return { menu, dialogs, busy, console };
}

function ResizeDialog({ vm, onClose }: { vm: VmRef; onClose: () => void }) {
  const [cpu, setCpu] = useState(String(vm.cpu_count ?? 1));
  const [mem, setMem] = useState(String((vm.memory_size_MiB ?? 1024) / 1024));
  const cpuN = Number(cpu);
  const memMiB = Math.round(Number(mem) * 1024);
  const valid = cpuN >= 1 && cpuN <= 768 && memMiB >= 4 && (cpuN !== vm.cpu_count || memMiB !== vm.memory_size_MiB);
  return (
    <PlatformAction
      scope="vsphere"
      onClose={onClose}
      title={tr("Change CPU and memory of {name}", { name: vm.name })}
      description={
        vm.power_state === "POWERED_ON"
          ? tr("The virtual machine is running: only increases allowed by CPU / memory hot add work without powering it off.")
          : undefined
      }
      submitLabel={tr("Apply")}
      done={tr("{name} changed", { name: vm.name })}
      canSubmit={valid}
      run={async () => {
        const id = encodeURIComponent(vm.vm);
        if (cpuN !== vm.cpu_count) await vs.patch(vm.vc, `vcenter/vm/${id}/hardware/cpu`, { count: cpuN });
        if (memMiB !== vm.memory_size_MiB) await vs.patch(vm.vc, `vcenter/vm/${id}/hardware/memory`, { size_MiB: memMiB });
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={tr("vCPUs")} hint={tr("Now {n}", { n: vm.cpu_count ?? "—" })}>
          {(id) => <Input id={id} type="number" min={1} max={768} value={cpu} onChange={(e) => setCpu(e.target.value)} />}
        </Field>
        <Field label={tr("Memory (GiB)")} hint={tr("Now {n}", { n: mib(vm.memory_size_MiB) })}>
          {(id) => <Input id={id} type="number" min={0.25} step={0.25} value={mem} onChange={(e) => setMem(e.target.value)} />}
        </Field>
      </div>
    </PlatformAction>
  );
}
