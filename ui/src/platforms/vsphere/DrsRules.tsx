/**
 * DRS rules and groups of a cluster (vim25 `configurationEx.rule` / `.group`,
 * `/api/platform/vim/<vc>/clusters/<c>/rules|groups`): VM-VM rules that keep VMs together
 * (affinity) or apart (anti-affinity), like OpenStack server groups; VM-host rules that tie a
 * VM group to a host group; and those groups. Dependency rules are listed and can be deleted.
 */
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Dialog } from "@/components/Dialog";
import { MultiPicker, Picker } from "@/components/Picker";
import { Badge, Button, ErrorNotice, Field, Icon, Input, StatusDot, Switch, Tabs } from "@/components/ui";
import { ActionMenu } from "@/components/Menu";
import { tr } from "@/lib/i18n";
import { PlatformAction } from "../vcf/common";
import { type Host, type VmSummary, useVs, vim, waitTask } from "./api";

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
  vm_group: string | null;
  host_group: string | null;
  relation: string | null;
};
export type DrsGroup = { name: string; kind: "vm" | "host"; members: { id: string; name: string }[] };
type Spec = { name: string; kind: string; enabled: boolean; vms: string[]; vm_group: string; host_group: string; relation: string };

const KINDS = [
  { value: "anti-affinity", label: "Keep apart", description: "Run these VMs on different hosts (anti-affinity)." },
  { value: "affinity", label: "Keep together", description: "Run these VMs on the same host (affinity)." },
  { value: "vm-host", label: "VMs on hosts", description: "Tie a VM group to a host group." },
];
const RELATIONS = [
  { value: "must", label: "Must run on hosts in group" },
  { value: "should", label: "Should run on hosts in group" },
  { value: "must-not", label: "Must not run on hosts in group" },
  { value: "should-not", label: "Should not run on hosts in group" },
];
const KIND_LABEL: Record<string, string> = { "anti-affinity": "Keep apart", affinity: "Keep together", "vm-host": "VMs on hosts", dependency: "VM dependency" };
const editable = (r: DrsRule) => r.kind === "affinity" || r.kind === "anti-affinity" || (r.kind === "vm-host" && !!r.vm_group && !!r.host_group && !!r.relation);
const specOf = (r: DrsRule): Spec => ({ name: r.name, kind: r.kind, enabled: r.enabled, vms: r.kind === "vm-host" ? [] : r.vms.map((x) => x.id), vm_group: r.vm_group ?? "", host_group: r.host_group ?? "", relation: r.relation ?? "" });

const done = (text: string) => (r: "done" | "running") => (r === "done" ? text : tr("Still running in vCenter: {what}", { what: text }));

function useGroups(vc: string, cluster: string) {
  return useQuery({ queryKey: ["vsphere", vc, "vim:drs-groups", cluster], queryFn: () => vim.get<DrsGroup[]>(vc, `clusters/${enc(cluster)}/groups`), retry: false });
}

function RuleForm({ vc, cluster, rule, onClose }: { vc: string; cluster: string; rule?: DrsRule; onClose: () => void }) {
  const vms = useVs<VmSummary[]>(vc, `vcenter/vm?clusters=${enc(cluster)}`);
  const groups = useGroups(vc, cluster);
  const [v, setV] = useState<Spec>(rule ? specOf(rule) : { name: "", kind: "anti-affinity", enabled: true, vms: [], vm_group: "", host_group: "", relation: "should" });
  const set = (p: Partial<Spec>) => setV({ ...v, ...p });
  const name = v.name.trim();
  const vmHost = v.kind === "vm-host";
  const vmGroups = (groups.data ?? []).filter((g) => g.kind === "vm");
  const hostGroups = (groups.data ?? []).filter((g) => g.kind === "host");
  const ok = name.length > 0 && name.length <= 80 && (vmHost ? !!v.vm_group && !!v.host_group && !!v.relation : v.vms.length >= 2 && v.vms.length <= 100);
  const options = [
    ...(vms.data ?? []).map((m) => ({ value: m.vm, label: m.name, icon: "monitor" })),
    // VMs of the rule vCenter no longer lists in the cluster (moved away) stay choosable to remove.
    ...(rule?.vms ?? []).filter((x) => !(vms.data ?? []).some((m) => m.vm === x.id)).map((x) => ({ value: x.id, label: x.name, icon: "monitor" })),
  ];
  const body = vmHost ? { ...v, vms: [] } : { ...v, vm_group: "", host_group: "", relation: "" };
  const groupOpts = (gs: DrsGroup[]) => gs.map((g) => ({ value: g.name, label: g.name, description: g.members.map((m) => m.name).join(", ") || tr("Empty") }));
  return (
    <PlatformAction
      scope="vsphere"
      onClose={onClose}
      title={rule ? tr("Edit rule {name}", { name: rule.name }) : tr("Add DRS rule")}
      description={tr("DRS places and moves the VMs to follow the rule. A rule that can't be met (for example more VMs to keep apart than hosts) is reported as not in compliance.")}
      submitLabel={rule ? tr("Save") : tr("Add rule")}
      canSubmit={ok}
      done={done(rule ? tr("Rule {name} updated", { name }) : tr("Rule {name} added", { name }))}
      run={async () => waitTask(vc, await (rule ? vim.post<{ task: string }>(vc, `clusters/${enc(cluster)}/rules/${rule.key}`, body) : vim.post<{ task: string }>(vc, `clusters/${enc(cluster)}/rules`, body)), 120_000)}
    >
      <div className="space-y-4">
        <Field label={tr("Name")}>{(id) => <Input id={id} value={v.name} onChange={(e) => set({ name: e.target.value })} maxLength={80} autoFocus />}</Field>
        <Field label={tr("Rule")}>{(id) => <Picker id={id} value={v.kind} onChange={(k) => set({ kind: k })} disabled={!!rule} options={KINDS.map((k) => ({ ...k, label: tr(k.label), description: tr(k.description) }))} />}</Field>
        {vmHost ? (
          <>
            <Field label={tr("VM group")} hint={groups.data && !vmGroups.length ? tr("Create a VM group on the Groups tab first.") : undefined}>
              {(id) => <Picker id={id} value={v.vm_group} onChange={(g) => set({ vm_group: g })} loading={groups.isPending} options={groupOpts(vmGroups)} />}
            </Field>
            <Field label={tr("Relation")} hint={tr("A must rule is never broken, even by HA; a should rule lets DRS break it when it has to.")}>
              {(id) => <Picker id={id} value={v.relation} onChange={(r) => set({ relation: r })} options={RELATIONS.map((r) => ({ value: r.value, label: tr(r.label) }))} />}
            </Field>
            <Field label={tr("Host group")} hint={groups.data && !hostGroups.length ? tr("Create a host group on the Groups tab first.") : undefined}>
              {(id) => <Picker id={id} value={v.host_group} onChange={(g) => set({ host_group: g })} loading={groups.isPending} options={groupOpts(hostGroups)} />}
            </Field>
            <ErrorNotice error={groups.error} />
          </>
        ) : (
          <>
            <Field label={tr("Virtual machines")} hint={tr("At least two VMs of this cluster.")}>
              {(id) => <MultiPicker id={id} values={v.vms} onChange={(x) => set({ vms: x })} options={options} loading={vms.isPending} searchable />}
            </Field>
            <ErrorNotice error={vms.error} />
          </>
        )}
        <Switch checked={v.enabled} onChange={(b) => set({ enabled: b })} label={tr("Enabled")} hint={tr("A disabled rule is kept but DRS ignores it.")} />
      </div>
    </PlatformAction>
  );
}

function GroupForm({ vc, cluster, group, onClose }: { vc: string; cluster: string; group?: DrsGroup; onClose: () => void }) {
  const [name, setName] = useState(group?.name ?? "");
  const [kind, setKind] = useState<string>(group?.kind ?? "vm");
  const [members, setMembers] = useState<string[]>(group?.members.map((m) => m.id) ?? []);
  const vms = useVs<VmSummary[]>(kind === "vm" ? vc : undefined, `vcenter/vm?clusters=${enc(cluster)}`);
  const hosts = useVs<Host[]>(kind === "host" ? vc : undefined, `vcenter/host?clusters=${enc(cluster)}`);
  const listed = kind === "vm" ? (vms.data ?? []).map((m) => ({ value: m.vm, label: m.name, icon: "monitor" })) : (hosts.data ?? []).map((h) => ({ value: h.host, label: h.name, icon: "server" }));
  const options = [...listed, ...(group?.members ?? []).filter((m) => !listed.some((o) => o.value === m.id)).map((m) => ({ value: m.id, label: m.name, icon: kind === "vm" ? "monitor" : "server" }))];
  const n = name.trim();
  const ok = n.length > 0 && n.length <= 80 && members.length <= 500 && (!group || JSON.stringify(members) !== JSON.stringify(group.members.map((m) => m.id)));
  const body = { name: n, kind, members };
  return (
    <PlatformAction
      scope="vsphere"
      onClose={onClose}
      title={group ? tr("Edit group {name}", { name: group.name }) : tr("Add DRS group")}
      description={tr("VM-host rules name a VM group and a host group. A VM or host can be in several groups.")}
      submitLabel={group ? tr("Save") : tr("Add group")}
      canSubmit={ok}
      done={done(group ? tr("Group {name} updated", { name: n }) : tr("Group {name} added", { name: n }))}
      run={async () => waitTask(vc, await (group ? vim.post<{ task: string }>(vc, `clusters/${enc(cluster)}/groups/${enc(group.name)}`, body) : vim.post<{ task: string }>(vc, `clusters/${enc(cluster)}/groups`, body)))}
    >
      <div className="space-y-4">
        <Field label={tr("Name")} hint={group ? tr("Groups can't be renamed.") : undefined}>{(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} disabled={!!group} autoFocus />}</Field>
        <Field label={tr("Type")}>
          {(id) => (
            <Picker
              id={id}
              value={kind}
              disabled={!!group}
              onChange={(k) => {
                setKind(k);
                setMembers([]);
              }}
              options={[
                { value: "vm", label: tr("VM group"), icon: "monitor" },
                { value: "host", label: tr("Host group"), icon: "server" },
              ]}
            />
          )}
        </Field>
        <Field label={kind === "vm" ? tr("Virtual machines") : tr("Hosts")}>
          {(id) => <MultiPicker id={id} values={members} onChange={setMembers} options={options} loading={(kind === "vm" ? vms : hosts).isPending} searchable />}
        </Field>
        <ErrorNotice error={(kind === "vm" ? vms : hosts).error} />
      </div>
    </PlatformAction>
  );
}

type Sub =
  | { t: "add-rule" }
  | { t: "edit-rule"; r: DrsRule }
  | { t: "toggle"; r: DrsRule }
  | { t: "del-rule"; r: DrsRule }
  | { t: "add-group" }
  | { t: "edit-group"; g: DrsGroup }
  | { t: "del-group"; g: DrsGroup };

export function DrsRulesDialog({ vc, cluster, name, onClose }: { vc: string; cluster: string; name: string; onClose: () => void }) {
  const q = useQuery({
    queryKey: ["vsphere", vc, "vim:drs-rules", cluster],
    queryFn: () => vim.get<DrsRule[]>(vc, `clusters/${enc(cluster)}/rules`),
    retry: false,
  });
  const groups = useGroups(vc, cluster);
  const [tab, setTab] = useState("rules");
  const [sub, setSub] = useState<Sub | null>(null);
  const close = () => setSub(null);
  const usedBy = (g: DrsGroup) => (q.data ?? []).filter((r) => r.vm_group === g.name || r.host_group === g.name).map((r) => r.name);
  return (
    <>
      <Dialog
        open={!sub}
        // Hiding the list for a sub-dialog fires its close event: only a real close ends the flow.
        onClose={() => !sub && onClose()}
        size="xl"
        title={tr("DRS rules of {name}", { name })}
        description={tr("Keep VMs on the same host (affinity) or on different hosts (anti-affinity), like server groups, or tie VM groups to host groups. vSphere DRS must be on for rules to apply.")}
        footer={
          <>
            <Button onClick={onClose}>{tr("Close")}</Button>
            <Button variant="primary" onClick={() => setSub(tab === "rules" ? { t: "add-rule" } : { t: "add-group" })}>
              <Icon name="plus" />
              {tab === "rules" ? tr("Add rule") : tr("Add group")}
            </Button>
          </>
        }
      >
        <Tabs
          value={tab}
          onChange={setTab}
          className="mb-4"
          tabs={[
            { id: "rules", label: tr("Rules ({n})", { n: q.data?.length ?? 0 }) },
            { id: "groups", label: tr("Groups ({n})", { n: groups.data?.length ?? 0 }) },
          ]}
        />
        {tab === "rules" && (
          <>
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
                        editable(r) && { label: tr("Edit"), icon: "pencil", onSelect: () => setSub({ t: "edit-rule", r }) },
                        editable(r) && { label: r.enabled ? tr("Disable") : tr("Enable"), icon: r.enabled ? "pause" : "play", onSelect: () => setSub({ t: "toggle", r }) },
                        editable(r) && "-",
                        { label: tr("Delete"), icon: "trash", danger: true, onSelect: () => setSub({ t: "del-rule", r }) },
                      ]}
                    />
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
        {tab === "groups" && (
          <>
            <ErrorNotice error={groups.error} />
            {groups.isPending && <p className="text-sm text-muted">{tr("Loading…")}</p>}
            {groups.data && groups.data.length === 0 && <p className="text-sm text-muted">{tr("No DRS groups in this cluster.")}</p>}
            {groups.data && groups.data.length > 0 && (
              <ul className="divide-y divide-line rounded-lg border border-line">
                {groups.data.map((g) => {
                  const used = usedBy(g);
                  return (
                    <li key={`${g.kind}/${g.name}`} className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-4 px-4 py-3 text-sm">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <Icon name={g.kind === "vm" ? "monitor" : "server"} className="text-muted" />
                          <span className="truncate font-medium">{g.name}</span>
                          <Badge tone="neutral">{g.kind === "vm" ? tr("VM group") : tr("Host group")}</Badge>
                          {used.length > 0 && <span className="text-xs text-muted">{tr("Used by {rules}", { rules: used.join(", ") })}</span>}
                        </div>
                        <p className="mt-1 text-xs text-muted">{g.members.map((m) => m.name).join(", ") || tr("Empty")}</p>
                      </div>
                      <ActionMenu
                        label={tr("Actions for {name}", { name: g.name })}
                        items={[
                          { label: tr("Edit members"), icon: "pencil", onSelect: () => setSub({ t: "edit-group", g }) },
                          "-",
                          { label: tr("Delete"), icon: "trash", danger: true, disabled: used.length ? tr("Delete the rules that use it first") : undefined, onSelect: () => setSub({ t: "del-group", g }) },
                        ]}
                      />
                    </li>
                  );
                })}
              </ul>
            )}
          </>
        )}
      </Dialog>
      {sub?.t === "add-rule" && <RuleForm vc={vc} cluster={cluster} onClose={close} />}
      {sub?.t === "edit-rule" && <RuleForm vc={vc} cluster={cluster} rule={sub.r} onClose={close} />}
      {sub?.t === "add-group" && <GroupForm vc={vc} cluster={cluster} onClose={close} />}
      {sub?.t === "edit-group" && <GroupForm vc={vc} cluster={cluster} group={sub.g} onClose={close} />}
      {sub?.t === "toggle" && (
        <PlatformAction
          scope="vsphere"
          danger={sub.r.enabled}
          onClose={close}
          title={sub.r.enabled ? tr("Disable rule {name}?", { name: sub.r.name }) : tr("Enable rule {name}?", { name: sub.r.name })}
          submitLabel={sub.r.enabled ? tr("Disable") : tr("Enable")}
          done={done(tr("Rule {name} updated", { name: sub.r.name }))}
          run={async () => waitTask(vc, await vim.post<{ task: string }>(vc, `clusters/${enc(cluster)}/rules/${sub.r.key}`, { ...specOf(sub.r), enabled: !sub.r.enabled }))}
        >
          <p className="text-sm">{sub.r.enabled ? tr("DRS stops following the rule until it is enabled again.") : tr("DRS may move VMs to follow the rule.")}</p>
        </PlatformAction>
      )}
      {sub?.t === "del-rule" && (
        <PlatformAction
          scope="vsphere"
          danger
          onClose={close}
          title={tr("Delete rule {name}?", { name: sub.r.name })}
          submitLabel={tr("Delete")}
          done={done(tr("Rule {name} deleted", { name: sub.r.name }))}
          run={async () => waitTask(vc, await vim.del<{ task: string }>(vc, `clusters/${enc(cluster)}/rules/${sub.r.key}`))}
        >
          <p className="text-sm">{tr("The VMs stay where they are; DRS no longer follows the rule.")}</p>
        </PlatformAction>
      )}
      {sub?.t === "del-group" && (
        <PlatformAction
          scope="vsphere"
          danger
          onClose={close}
          title={tr("Delete group {name}?", { name: sub.g.name })}
          submitLabel={tr("Delete")}
          done={done(tr("Group {name} deleted", { name: sub.g.name }))}
          run={async () => waitTask(vc, await vim.del<{ task: string }>(vc, `clusters/${enc(cluster)}/groups/${enc(sub.g.name)}`))}
        >
          <p className="text-sm">{tr("Only the group goes; its VMs and hosts are not changed.")}</p>
        </PlatformAction>
      )}
    </>
  );
}
