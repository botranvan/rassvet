/**
 * DRS rules of a cluster (vim25 `configurationEx.rule`, `/api/platform/vim/<vc>/clusters/<c>/rules`):
 * VM-VM rules that keep VMs together (affinity) or apart (anti-affinity), like OpenStack
 * server groups. VM-host and dependency rules made in vSphere are listed and can be deleted.
 */
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Dialog } from "@/components/Dialog";
import { MultiPicker, Picker } from "@/components/Picker";
import { Badge, Button, ErrorNotice, Field, Icon, Input, StatusDot, Switch } from "@/components/ui";
import { ActionMenu } from "@/components/Menu";
import { tr } from "@/lib/i18n";
import { PlatformAction } from "../vcf/common";
import { type VmSummary, useVs, vim, waitTask } from "./api";

const enc = encodeURIComponent;

export type DrsRule = {
  key: number;
  name: string;
  kind: string;
  enabled: boolean;
  mandatory: boolean;
  in_compliance: boolean | null;
  vms: { id: string; name: string }[];
  detail: string | null;
};
type Spec = { name: string; kind: string; enabled: boolean; vms: string[] };

const KINDS = [
  { value: "anti-affinity", label: "Keep apart", description: "Run these VMs on different hosts (anti-affinity)." },
  { value: "affinity", label: "Keep together", description: "Run these VMs on the same host (affinity)." },
];
const KIND_LABEL: Record<string, string> = { "anti-affinity": "Keep apart", affinity: "Keep together", "vm-host": "VM-host", dependency: "VM dependency" };
const editable = (r: DrsRule) => r.kind === "affinity" || r.kind === "anti-affinity";

const done = (text: string) => (r: "done" | "running") => (r === "done" ? text : tr("Still running in vCenter: {what}", { what: text }));

function RuleForm({ vc, cluster, rule, onClose }: { vc: string; cluster: string; rule?: DrsRule; onClose: () => void }) {
  const vms = useVs<VmSummary[]>(vc, `vcenter/vm?clusters=${enc(cluster)}`);
  const [v, setV] = useState<Spec>(
    rule ? { name: rule.name, kind: rule.kind, enabled: rule.enabled, vms: rule.vms.map((x) => x.id) } : { name: "", kind: "anti-affinity", enabled: true, vms: [] },
  );
  const set = (p: Partial<Spec>) => setV({ ...v, ...p });
  const name = v.name.trim();
  const ok = name.length > 0 && name.length <= 80 && v.vms.length >= 2 && v.vms.length <= 100;
  const options = [
    ...(vms.data ?? []).map((m) => ({ value: m.vm, label: m.name, icon: "monitor" })),
    // VMs of the rule vCenter no longer lists in the cluster (moved away) stay choosable to remove.
    ...(rule?.vms ?? []).filter((x) => !(vms.data ?? []).some((m) => m.vm === x.id)).map((x) => ({ value: x.id, label: x.name, icon: "monitor" })),
  ];
  return (
    <PlatformAction
      scope="vsphere"
      onClose={onClose}
      title={rule ? tr("Edit rule {name}", { name: rule.name }) : tr("Add DRS rule")}
      description={tr("DRS places and moves the VMs to follow the rule. A rule that can't be met (for example more VMs to keep apart than hosts) is reported as not in compliance.")}
      submitLabel={rule ? tr("Save") : tr("Add rule")}
      canSubmit={ok}
      done={done(rule ? tr("Rule {name} updated", { name }) : tr("Rule {name} added", { name }))}
      run={async () => waitTask(vc, await (rule ? vim.post<{ task: string }>(vc, `clusters/${enc(cluster)}/rules/${rule.key}`, v) : vim.post<{ task: string }>(vc, `clusters/${enc(cluster)}/rules`, v)), 120_000)}
    >
      <div className="space-y-4">
        <Field label={tr("Name")}>{(id) => <Input id={id} value={v.name} onChange={(e) => set({ name: e.target.value })} maxLength={80} autoFocus />}</Field>
        <Field label={tr("Rule")}>{(id) => <Picker id={id} value={v.kind} onChange={(k) => set({ kind: k })} options={KINDS.map((k) => ({ ...k, label: tr(k.label), description: tr(k.description) }))} />}</Field>
        <Field label={tr("Virtual machines")} hint={tr("At least two VMs of this cluster.")}>
          {(id) => <MultiPicker id={id} values={v.vms} onChange={(x) => set({ vms: x })} options={options} loading={vms.isPending} searchable />}
        </Field>
        <ErrorNotice error={vms.error} />
        <Switch checked={v.enabled} onChange={(b) => set({ enabled: b })} label={tr("Enabled")} hint={tr("A disabled rule is kept but DRS ignores it.")} />
      </div>
    </PlatformAction>
  );
}

export function DrsRulesDialog({ vc, cluster, name, onClose }: { vc: string; cluster: string; name: string; onClose: () => void }) {
  const q = useQuery({
    queryKey: ["vsphere", vc, "vim:drs-rules", cluster],
    queryFn: () => vim.get<DrsRule[]>(vc, `clusters/${enc(cluster)}/rules`),
    retry: false,
  });
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<DrsRule | null>(null);
  const [toggling, setToggling] = useState<DrsRule | null>(null);
  const [deleting, setDeleting] = useState<DrsRule | null>(null);
  const sub = adding || !!editing || !!toggling || !!deleting;
  return (
    <>
      <Dialog
        open={!sub}
        // Hiding the list for a sub-dialog fires its close event: only a real close ends the flow.
        onClose={() => !sub && onClose()}
        size="xl"
        title={tr("DRS rules of {name}", { name })}
        description={tr("Keep VMs on the same host (affinity) or on different hosts (anti-affinity), like server groups. vSphere DRS must be on for rules to apply.")}
        footer={
          <>
            <Button onClick={onClose}>{tr("Close")}</Button>
            <Button variant="primary" onClick={() => setAdding(true)}>
              <Icon name="plus" />
              {tr("Add rule")}
            </Button>
          </>
        }
      >
        <ErrorNotice error={q.error} />
        {q.isPending && <p className="text-sm text-muted">{tr("Loading…")}</p>}
        {q.data && q.data.length === 0 && <p className="text-sm text-muted">{tr("No DRS rules in this cluster.")}</p>}
        {q.data && q.data.length > 0 && (
          <ul className="divide-y divide-line rounded-lg border border-line">
            {q.data.map((r) => (
              <li key={r.key} className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-start gap-x-4 px-4 py-3 text-sm">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="truncate font-medium">{r.name}</span>
                    <Badge tone={r.kind === "anti-affinity" ? "accent" : "neutral"}>{tr(KIND_LABEL[r.kind] ?? r.kind)}</Badge>
                    {r.mandatory && <Badge tone="warn">{tr("Must")}</Badge>}
                  </div>
                  <p className="mt-1 text-xs text-muted">{r.detail ?? (r.vms.map((v) => v.name).join(", ") || "—")}</p>
                </div>
                <StatusDot
                  status={!r.enabled ? "off" : r.in_compliance === false ? "warn" : "ok"}
                  label={!r.enabled ? tr("Disabled") : r.in_compliance === false ? tr("Not in compliance") : tr("Enabled")}
                />
                <ActionMenu
                  label={tr("Actions for {name}", { name: r.name })}
                  items={[
                    editable(r) && { label: tr("Edit"), icon: "pencil", onSelect: () => setEditing(r) },
                    editable(r) && { label: r.enabled ? tr("Disable") : tr("Enable"), icon: r.enabled ? "pause" : "play", onSelect: () => setToggling(r) },
                    editable(r) && "-",
                    { label: tr("Delete"), icon: "trash", danger: true, onSelect: () => setDeleting(r) },
                  ]}
                />
              </li>
            ))}
          </ul>
        )}
      </Dialog>
      {(adding || editing) && (
        <RuleForm
          vc={vc}
          cluster={cluster}
          rule={editing ?? undefined}
          onClose={() => {
            setAdding(false);
            setEditing(null);
          }}
        />
      )}
      {toggling && (
        <PlatformAction
          scope="vsphere"
          danger={toggling.enabled}
          onClose={() => setToggling(null)}
          title={toggling.enabled ? tr("Disable rule {name}?", { name: toggling.name }) : tr("Enable rule {name}?", { name: toggling.name })}
          submitLabel={toggling.enabled ? tr("Disable") : tr("Enable")}
          done={done(tr("Rule {name} updated", { name: toggling.name }))}
          run={async () =>
            waitTask(vc, await vim.post<{ task: string }>(vc, `clusters/${enc(cluster)}/rules/${toggling.key}`, { name: toggling.name, kind: toggling.kind, enabled: !toggling.enabled, vms: toggling.vms.map((v) => v.id) }))
          }
        >
          <p className="text-sm">{toggling.enabled ? tr("DRS stops following the rule until it is enabled again.") : tr("DRS may move VMs to follow the rule.")}</p>
        </PlatformAction>
      )}
      {deleting && (
        <PlatformAction
          scope="vsphere"
          danger
          onClose={() => setDeleting(null)}
          title={tr("Delete rule {name}?", { name: deleting.name })}
          submitLabel={tr("Delete")}
          done={done(tr("Rule {name} deleted", { name: deleting.name }))}
          run={async () => waitTask(vc, await vim.del<{ task: string }>(vc, `clusters/${enc(cluster)}/rules/${deleting.key}`))}
        >
          <p className="text-sm">{tr("The VMs stay where they are; DRS no longer keeps them together or apart.")}</p>
        </PlatformAction>
      )}
    </>
  );
}
