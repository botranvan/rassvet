/**
 * Custom attributes (vim25 `CustomFieldsManager` through `/api/platform/vim/<vc>/custom-fields`
 * and `/vms/<vm>/custom-values`): a VM's values, editing one, and managing the definitions.
 * Also the "disks need consolidation" notice of a VM (`/vms/<vm>/consolidation`).
 */
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Dialog } from "@/components/Dialog";
import { ActionMenu } from "@/components/Menu";
import { Picker } from "@/components/Picker";
import { Badge, Button, Card, ErrorNotice, Field, Icon, Input } from "@/components/ui";
import { tr } from "@/lib/i18n";
import { PlatformAction } from "../vcf/common";
import { vim, waitTask } from "./api";
import type { VmRef } from "./vmActions";

const enc = encodeURIComponent;

type Field_ = { key: number; name: string; object_type: string };
type Value = { key: number; value: string };

const nameOk = (n: string) => n.trim().length > 0 && n.trim().length <= 80 && !/[\x00-\x1f]/.test(n);
const TYPE_LABEL: Record<string, string> = { "": "All objects", VirtualMachine: "Virtual machines", HostSystem: "Hosts" };

function useFields(vc: string) {
  return useQuery({ queryKey: ["vsphere", vc, "vim:custom-fields"], queryFn: () => vim.get<Field_[]>(vc, "custom-fields"), retry: false });
}

export function CustomAttributesCard({ vm }: { vm: VmRef }) {
  const fields = useFields(vm.vc);
  const values = useQuery({ queryKey: ["vsphere", vm.vc, "vim:custom-values", vm.vm], queryFn: () => vim.get<Value[]>(vm.vc, `vms/${enc(vm.vm)}/custom-values`), retry: false });
  const [editing, setEditing] = useState<Field_ | null>(null);
  const [managing, setManaging] = useState(false);
  const vmFields = (fields.data ?? []).filter((f) => f.object_type === "" || f.object_type === "VirtualMachine");
  const valueOf = (k: number) => values.data?.find((v) => v.key === k)?.value ?? "";
  return (
    <Card
      title={tr("Custom attributes")}
      actions={
        <Button onClick={() => setManaging(true)} disabled={!fields.data}>
          {tr("Manage")}
        </Button>
      }
    >
      <ErrorNotice error={fields.error ?? values.error} />
      {(fields.isPending || values.isPending) && !fields.error && <p className="text-sm text-muted">{tr("Loading…")}</p>}
      {fields.data && values.data && vmFields.length === 0 && <p className="text-sm text-muted">{tr("No custom attributes are defined for virtual machines.")}</p>}
      {fields.data && values.data && vmFields.length > 0 && (
        <dl className="divide-y divide-line text-sm">
          {vmFields.map((f) => (
            <div key={f.key} className="flex items-center gap-3 py-1.5">
              <dt className="w-40 shrink-0 truncate text-muted" title={f.name}>
                {f.name}
              </dt>
              <dd className="min-w-0 flex-1 break-words whitespace-pre-wrap">{valueOf(f.key) || <span className="text-muted">—</span>}</dd>
              <button type="button" className="rounded-md p-1 text-muted hover:bg-ink/5 hover:text-ink" aria-label={tr("Edit {name}", { name: f.name })} onClick={() => setEditing(f)}>
                <Icon name="pencil" className="size-4" />
              </button>
            </div>
          ))}
        </dl>
      )}
      {editing && <EditValue vm={vm} field={editing} current={valueOf(editing.key)} onClose={() => setEditing(null)} />}
      {managing && <FieldsDialog vc={vm.vc} onClose={() => setManaging(false)} />}
    </Card>
  );
}

function EditValue({ vm, field, current, onClose }: { vm: VmRef; field: Field_; current: string; onClose: () => void }) {
  const [value, setValue] = useState(current);
  return (
    <PlatformAction
      scope="vsphere"
      onClose={onClose}
      title={tr("{field} of {name}", { field: field.name, name: vm.name })}
      submitLabel={tr("Save")}
      done={tr("{name} updated", { name: vm.name })}
      canSubmit={value !== current && value.length <= 1024}
      run={() => vim.post(vm.vc, `vms/${enc(vm.vm)}/custom-values/${field.key}`, { value })}
    >
      <Field label={tr("Value")} hint={tr("Empty clears it.")}>{(id) => <Input id={id} value={value} onChange={(e) => setValue(e.target.value)} maxLength={1024} autoFocus />}</Field>
    </PlatformAction>
  );
}

type Op = { kind: "add" } | { kind: "rename" | "remove"; f: Field_ };

/** The vCenter's custom attribute definitions: add, rename, remove. */
export function FieldsDialog({ vc, onClose }: { vc: string; onClose: () => void }) {
  const fields = useFields(vc);
  const [op, setOp] = useState<Op | null>(null);
  return (
    <>
      <Dialog
        open={!op}
        onClose={() => !op && onClose()}
        size="md"
        title={tr("Custom attributes")}
        description={tr("Attributes every object of a type can carry a value for (owner, cost center, backup policy…). They are vCenter-wide.")}
        footer={
          <>
            <Button onClick={() => setOp({ kind: "add" })}>
              <Icon name="plus" />
              {tr("Add attribute")}
            </Button>
            <Button onClick={onClose}>{tr("Close")}</Button>
          </>
        }
      >
        <ErrorNotice error={fields.error} />
        {fields.data && fields.data.length === 0 && <p className="text-sm text-muted">{tr("No custom attributes.")}</p>}
        {fields.data && fields.data.length > 0 && (
          <ul className="divide-y divide-line rounded-md border border-line text-sm">
            {fields.data.map((f) => (
              <li key={f.key} className="flex items-center gap-3 px-4 py-2">
                <span className="min-w-0 flex-1 truncate font-medium">{f.name}</span>
                <Badge>{tr(TYPE_LABEL[f.object_type] ?? f.object_type)}</Badge>
                <ActionMenu
                  items={() => [
                    { label: tr("Rename"), icon: "pencil", onSelect: () => setOp({ kind: "rename", f }) },
                    "-",
                    { label: tr("Remove attribute"), icon: "trash", danger: true, onSelect: () => setOp({ kind: "remove", f }) },
                  ]}
                />
              </li>
            ))}
          </ul>
        )}
      </Dialog>
      {op?.kind === "add" && <AddField vc={vc} onClose={() => setOp(null)} />}
      {op?.kind === "rename" && <RenameField vc={vc} f={op.f} onClose={() => setOp(null)} />}
      {op?.kind === "remove" && (
        <PlatformAction
          scope="vsphere"
          danger
          onClose={() => setOp(null)}
          title={tr("Remove {name}?", { name: op.f.name })}
          submitLabel={tr("Remove attribute")}
          done={tr("{name} removed", { name: op.f.name })}
          run={() => vim.del(vc, `custom-fields/${op.f.key}`)}
        >
          <p className="text-sm">{tr("Its values are removed from every object, in this vCenter, that has one.")}</p>
        </PlatformAction>
      )}
    </>
  );
}

function AddField({ vc, onClose }: { vc: string; onClose: () => void }) {
  const [name, setName] = useState("");
  const [type, setType] = useState("VirtualMachine");
  return (
    <PlatformAction
      scope="vsphere"
      onClose={onClose}
      title={tr("Add custom attribute")}
      submitLabel={tr("Add attribute")}
      done={tr("{name} added", { name: name.trim() })}
      canSubmit={nameOk(name)}
      run={() => vim.post(vc, "custom-fields", { name: name.trim(), object_type: type })}
    >
      <div className="space-y-4">
        <Field label={tr("Name")}>{(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoFocus placeholder={tr("Owner")} />}</Field>
        <Field label={tr("For")}>{(id) => <Picker id={id} value={type} onChange={setType} options={Object.entries(TYPE_LABEL).map(([value, label]) => ({ value, label: tr(label) }))} />}</Field>
      </div>
    </PlatformAction>
  );
}

function RenameField({ vc, f, onClose }: { vc: string; f: Field_; onClose: () => void }) {
  const [name, setName] = useState(f.name);
  return (
    <PlatformAction
      scope="vsphere"
      onClose={onClose}
      title={tr("Rename {name}", { name: f.name })}
      submitLabel={tr("Rename")}
      done={tr("Renamed to {name}", { name: name.trim() })}
      canSubmit={nameOk(name) && name.trim() !== f.name}
      run={() => vim.post(vc, `custom-fields/${f.key}`, { name: name.trim() })}
    >
      <Field label={tr("Name")}>{(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoFocus />}</Field>
    </PlatformAction>
  );
}

/** "Disks need consolidation" with a button, when vCenter says so (shown only then). */
export function ConsolidationNotice({ vm }: { vm: VmRef }) {
  const q = useQuery({
    queryKey: ["vsphere", vm.vc, "vim:consolidation", vm.vm],
    queryFn: () => vim.get<{ needed: boolean }>(vm.vc, `vms/${enc(vm.vm)}/consolidation`),
    retry: false,
  });
  const [open, setOpen] = useState(false);
  if (!q.data?.needed) return null;
  return (
    <div className="mb-5 flex items-center gap-3 rounded-md border border-led-amber/40 bg-led-amber/10 px-4 py-3 text-sm">
      <Icon name="warning" className="shrink-0 text-led-amber" />
      <span className="flex-1">{tr("Disk consolidation is needed: snapshot files were left behind (after a failed snapshot delete or a backup). They grow and slow the disks.")}</span>
      <Button onClick={() => setOpen(true)}>{tr("Consolidate disks")}</Button>
      {open && (
        <PlatformAction
          scope="vsphere"
          onClose={() => setOpen(false)}
          title={tr("Consolidate the disks of {name}?", { name: vm.name })}
          submitLabel={tr("Consolidate")}
          done={(r: "done" | "running") => (r === "done" ? tr("{name}: disks consolidated", { name: vm.name }) : tr("Still running in vCenter: {what}", { what: tr("{name}: disks consolidated", { name: vm.name }) }))}
          run={async () => waitTask(vm.vc, await vim.post<{ task: string }>(vm.vc, `vms/${enc(vm.vm)}/consolidate`), 600_000)}
        >
          <p className="text-sm">{tr("vCenter merges the leftover delta disks into the base disks. The virtual machine can keep running; disk performance drops while it works.")}</p>
        </PlatformAction>
      )}
    </div>
  );
}
