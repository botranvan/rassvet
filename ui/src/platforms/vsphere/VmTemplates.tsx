/**
 * vCenter VM templates (inventory templates, not content library items; vim25 through
 * `/api/platform/vim/<vc>/templates`): deploy a VM from one, convert one back to a VM, delete
 * one; and converting a powered-off VM to a template from the VM menu.
 */
import { useState } from "react";
import { useNavigate } from "react-router";
import { type Column, DataTable } from "@/components/DataTable";
import { ErrorNotice, Field, Input, Switch } from "@/components/ui";
import { tr } from "@/lib/i18n";
import { PlatformAction } from "../vcf/common";
import { type At, mib, useAcross, vim, waitTask } from "./api";
import { usePlacement } from "./Placement";
import type { VmRef } from "./vmActions";

const enc = encodeURIComponent;

export type VmTemplate = { vm: string; name: string; guest: string; cpu: number; memory_mb: number; notes: string; folder: string | null };

const nameOk = (n: string) => n.length > 0 && n.length <= 80 && n.trim() === n && !/[\x00-\x1f]/.test(n);
const finished = (done: string) => (r: "done" | "running") => (r === "done" ? done : tr("Still running in vCenter: {what}", { what: done }));

type Op = { kind: "deploy" | "convert" | "delete"; t: At<VmTemplate> };

export function VmTemplatesTable() {
  const list = useAcross<VmTemplate>("templates", { vim: true });
  const label = (vc: string) => list.vcenters?.find((v) => v.id === vc)?.label ?? vc;
  const [op, setOp] = useState<Op | null>(null);
  const columns: Column<At<VmTemplate>>[] = [
    { key: "name", header: tr("Name"), cell: (t) => <span className="truncate font-medium">{t.name}</span>, value: (t) => t.name },
    { key: "guest", header: tr("Guest OS"), hideBelow: "md", cell: (t) => t.guest || "—", value: (t) => t.guest },
    { key: "size", header: tr("vCPUs / memory"), width: "10rem", cell: (t) => `${t.cpu} · ${mib(t.memory_mb)}`, value: (t) => t.cpu },
    ...(list.many ? [{ key: "domain", header: tr("Workload domain"), hideBelow: "md" as const, cell: (t: At<VmTemplate>) => label(t.vc), value: (t: At<VmTemplate>) => label(t.vc) }] : []),
    { key: "notes", header: tr("Notes"), hideBelow: "lg", cell: (t) => t.notes || "—", value: (t) => t.notes },
  ];
  return (
    <>
      <ErrorNotice error={list.error} className="mb-4" />
      <DataTable
        rows={list.rows}
        columns={columns}
        rowKey={(t) => `${t.vc}/${t.vm}`}
        loading={list.loading}
        tableId="vs-vm-templates"
        noun={tr("templates")}
        rowLabel={(t) => t.name}
        empty={tr("No VM templates. Convert a powered-off virtual machine to a template from its menu.")}
        onRefresh={list.refetch}
        refreshing={list.fetching}
        rowActions={(t) => [
          { label: tr("Deploy a virtual machine"), icon: "plus", onSelect: () => setOp({ kind: "deploy", t }) },
          { label: tr("Convert to virtual machine"), icon: "monitor", onSelect: () => setOp({ kind: "convert", t }) },
          "-",
          { label: tr("Delete template"), icon: "trash", danger: true, onSelect: () => setOp({ kind: "delete", t }) },
        ]}
      />
      {op?.kind === "deploy" && <DeployDialog t={op.t} onClose={() => setOp(null)} />}
      {op?.kind === "convert" && <ConvertDialog t={op.t} onClose={() => setOp(null)} />}
      {op?.kind === "delete" && (
        <PlatformAction
          scope="vsphere"
          danger
          onClose={() => setOp(null)}
          title={tr("Delete {name}?", { name: op.t.name })}
          submitLabel={tr("Delete template")}
          done={finished(tr("{name} deleted", { name: op.t.name }))}
          run={async () => waitTask(op.t.vc, await vim.del<{ task: string }>(op.t.vc, `templates/${enc(op.t.vm)}`))}
        >
          <p className="text-sm">{tr("The template and its disks are deleted from the datastore. Virtual machines deployed from it are not affected.")}</p>
        </PlatformAction>
      )}
    </>
  );
}

function DeployDialog({ t, onClose }: { t: At<VmTemplate>; onClose: () => void }) {
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [powerOn, setPowerOn] = useState(false);
  const where = usePlacement(t.vc, { datastore: true, initialFolder: t.folder ?? undefined });
  return (
    <PlatformAction
      scope="vsphere"
      onClose={onClose}
      size="md"
      title={tr("Deploy from {name}", { name: t.name })}
      description={tr("A full copy of the template's disks: takes a few minutes for large templates. Apply a customization spec to the new virtual machine from its menu before powering it on.")}
      submitLabel={tr("Deploy")}
      done={finished(tr("{name} deployed", { name }))}
      canSubmit={nameOk(name) && where.ready}
      onDone={(r) => r === "done" && navigate("/vsphere/vms")}
      run={async () =>
        waitTask(
          t.vc,
          await vim.post<{ task: string }>(t.vc, `templates/${enc(t.vm)}/deploy`, { name, folder: where.folder, pool: await where.pool(), datastore: where.datastore || null, power_on: powerOn }),
          600_000,
        )
      }
    >
      <div className="space-y-4">
        <Field label={tr("Name")}>{(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoFocus placeholder={tr("web-03")} />}</Field>
        {where.fields}
        <Switch checked={powerOn} onChange={setPowerOn} label={tr("Power on when ready")} />
      </div>
    </PlatformAction>
  );
}

function ConvertDialog({ t, onClose }: { t: At<VmTemplate>; onClose: () => void }) {
  const where = usePlacement(t.vc, { folder: false });
  return (
    <PlatformAction
      scope="vsphere"
      onClose={onClose}
      title={tr("Convert {name} to a virtual machine?", { name: t.name })}
      description={tr("It stays in its folder, powered off, and no longer appears among the templates.")}
      submitLabel={tr("Convert")}
      done={tr("{name} is a virtual machine again", { name: t.name })}
      canSubmit={where.ready}
      run={async () => vim.post(t.vc, `templates/${enc(t.vm)}/convert`, { pool: await where.pool() })}
    >
      <div className="space-y-4">{where.fields}</div>
    </PlatformAction>
  );
}

/** VM menu: a powered-off VM becomes a vCenter template. */
export function MakeTemplateDialog({ vm, onClose, onDone }: { vm: VmRef; onClose: () => void; onDone?: () => void }) {
  return (
    <PlatformAction
      scope="vsphere"
      onClose={onClose}
      title={tr("Convert {name} to a template?", { name: vm.name })}
      description={tr("The virtual machine becomes a vCenter template: it can't be powered on, only deployed from or converted back. To keep a copy in a content library instead, use Save as template.")}
      submitLabel={tr("Convert to template")}
      done={tr("{name} is now a template", { name: vm.name })}
      canSubmit={vm.power_state === "POWERED_OFF"}
      onDone={() => onDone?.()}
      run={() => vim.post(vm.vc, `vms/${enc(vm.vm)}/make-template`)}
    >
      {vm.power_state !== "POWERED_OFF" && <p className="text-sm text-led-red">{tr("Power the virtual machine off first.")}</p>}
    </PlatformAction>
  );
}

/** Renames a datastore (at most 42 characters) or a cluster (80) through `Rename_Task`. */
export function RenameEntityDialog({ vc, type, id, name, onClose }: { vc: string; type: "Datastore" | "ClusterComputeResource"; id: string; name: string; onClose: () => void }) {
  const max = type === "Datastore" ? 42 : 80;
  const [value, setValue] = useState(name);
  const v = value.trim();
  const ok = v.length > 0 && v.length <= max && !/[\x00-\x1f/\\%]/.test(v);
  return (
    <PlatformAction
      scope="vsphere"
      onClose={onClose}
      title={tr("Rename {name}", { name })}
      description={type === "Datastore" ? tr("Virtual machines keep working: vCenter updates their paths to the new datastore name.") : undefined}
      submitLabel={tr("Rename")}
      done={finished(tr("Renamed to {name}", { name: v }))}
      canSubmit={ok && v !== name}
      run={async () => waitTask(vc, await vim.post<{ task: string }>(vc, `rename/${type}/${enc(id)}`, { name: v }))}
    >
      <Field label={tr("New name")} hint={v && !ok ? tr("1 to {max} characters, without / \\ or %", { max }) : undefined}>
        {(fid) => <Input id={fid} value={value} onChange={(e) => setValue(e.target.value)} maxLength={max} autoFocus />}
      </Field>
    </PlatformAction>
  );
}
