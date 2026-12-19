/**
 * DRS rules and groups of a cluster, the "DRS rules" tab of its page (vim25
 * `configurationEx.rule` / `.group`, `/api/platform/vim/<vc>/clusters/<c>/rules|groups`): VM-VM
 * rules that keep VMs together (affinity) or apart (anti-affinity), like OpenStack server groups;
 * VM-host rules that tie a VM group to a host group; and those groups. Dependency rules are
 * listed and can be deleted.
 */
import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { Link } from "react-router";
import { type Column, DataTable } from "@/components/DataTable";
import { MultiPicker, Picker } from "@/components/Picker";
import { Badge, Button, ErrorNotice, Field, Icon, Input, type Status, StatusDot, Switch } from "@/components/ui";
import { tr } from "@/lib/i18n";
import { PlatformAction } from "../vcf/common";
import { type Host, type VmSummary, useVs, vim, waitTask } from "./api";
import { hostPath } from "./HostDetail";
import { vmPath } from "./VirtualMachines";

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
            <Field label={tr("VM group")} hint={groups.data && !vmGroups.length ? tr("Add a VM group first, in Groups below the rules.") : undefined}>
              {(id) => <Picker id={id} value={v.vm_group} onChange={(g) => set({ vm_group: g })} loading={groups.isPending} options={groupOpts(vmGroups)} />}
            </Field>
            <Field label={tr("Relation")} hint={tr("A must rule is never broken, even by HA; a should rule lets DRS break it when it has to.")}>
              {(id) => <Picker id={id} value={v.relation} onChange={(r) => set({ relation: r })} options={RELATIONS.map((r) => ({ value: r.value, label: tr(r.label) }))} />}
            </Field>
            <Field label={tr("Host group")} hint={groups.data && !hostGroups.length ? tr("Add a host group first, in Groups below the rules.") : undefined}>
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

const ruleState = (r: DrsRule): { status: Status; label: string } =>
  !r.enabled ? { status: "off", label: tr("Disabled") } : r.in_compliance === false ? { status: "warn", label: tr("Not in compliance") } : { status: "ok", label: tr("Enabled") };
const nameOf = (m: { id: string; name: string }) => m.name || m.id;
const groupKind = (g: DrsGroup) => (g.kind === "vm" ? tr("VM group") : tr("Host group"));

/** "3 · web-01, web-02, web-03": the count first, so it still shows when the names are cut. */
function Listed({ names }: { names: string[] }) {
  if (!names.length) return <span className="text-muted">{tr("Empty")}</span>;
  return (
    <>
      <span className="text-muted tabular-nums">{names.length} ·</span> {names.join(", ")}
    </>
  );
}

/** The VMs or hosts of a rule or group, each a link to its page. */
function MemberLinks({ vc, kind, members }: { vc: string; kind: "vm" | "host"; members: { id: string; name: string }[] }) {
  if (!members.length) return <span className="text-muted">{tr("Empty")}</span>;
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1">
      {members.map((m) => (
        <li key={m.id} className="max-w-full min-w-0">
          <Link to={kind === "vm" ? vmPath(vc, m.id) : hostPath(vc, m.id)} title={nameOf(m)} className="flex min-w-0 items-center gap-1.5 text-cable hover:underline">
            <Icon name={kind === "vm" ? "monitor" : "server"} className="size-3.5 text-muted" />
            <span className="truncate">{nameOf(m)}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** A label and its value in a row's sub-row. */
function Line({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-x-4 gap-y-1 py-1.5 text-sm sm:grid-cols-[8.5rem_minmax(0,1fr)]">
      <dt className="truncate text-muted" title={label}>
        {label}
      </dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </div>
  );
}

/** The "DRS rules" tab of a cluster's page: its rules, its VM and host groups, and their forms. */
export function DrsRulesPanel({ vc, cluster, drsOn }: { vc: string; cluster: string; drsOn?: boolean }) {
  const rules = useQuery({
    queryKey: ["vsphere", vc, "vim:drs-rules", cluster],
    queryFn: () => vim.get<DrsRule[]>(vc, `clusters/${enc(cluster)}/rules`),
    retry: false,
  });
  const groups = useGroups(vc, cluster);
  const [sub, setSub] = useState<Sub | null>(null);
  const close = () => setSub(null);
  const usedBy = (g: DrsGroup) => (rules.data ?? []).filter((r) => r.vm_group === g.name || r.host_group === g.name).map((r) => r.name);
  const group = (kind: "vm" | "host", name: string | null) => groups.data?.find((g) => g.kind === kind && g.name === name);
  const ruleColumns: Column<DrsRule>[] = [
    { key: "name", header: tr("Name"), cell: (r) => <span className="font-medium">{r.name}</span>, value: (r) => r.name },
    {
      key: "kind",
      header: tr("Type"),
      width: "12rem",
      // Wraps rather than cuts: the "Must" badge goes under the type when both don't fit.
      wrap: true,
      cell: (r) => (
        <span className="flex flex-wrap items-center gap-1.5">
          <Badge tone={r.kind === "anti-affinity" ? "accent" : "neutral"}>{tr(KIND_LABEL[r.kind] ?? r.kind)}</Badge>
          {r.mandatory && <Badge tone="warn">{tr("Must")}</Badge>}
        </span>
      ),
      value: (r) => (r.mandatory ? `${tr(KIND_LABEL[r.kind] ?? r.kind)} · ${tr("Must")}` : tr(KIND_LABEL[r.kind] ?? r.kind)),
    },
    { key: "applies", header: tr("Applies to"), hideBelow: "sm", cell: (r) => r.detail ?? <Listed names={r.vms.map(nameOf)} />, value: (r) => r.detail ?? r.vms.map(nameOf).join(", ") },
    { key: "state", header: tr("Status"), width: "11.5rem", cell: (r) => <StatusDot {...ruleState(r)} />, value: (r) => ruleState(r).label },
  ];
  const groupColumns: Column<DrsGroup>[] = [
    {
      key: "name",
      header: tr("Name"),
      cell: (g) => (
        <span className="flex min-w-0 items-center gap-2">
          <Icon name={g.kind === "vm" ? "monitor" : "server"} className="text-muted" />
          <span className="truncate font-medium">{g.name}</span>
        </span>
      ),
      value: (g) => g.name,
    },
    { key: "kind", header: tr("Type"), width: "9rem", cell: (g) => <Badge>{groupKind(g)}</Badge>, value: groupKind },
    { key: "members", header: tr("Members"), hideBelow: "sm", cell: (g) => <Listed names={g.members.map(nameOf)} />, value: (g) => g.members.map(nameOf).join(", ") },
    { key: "used", header: tr("Used by"), width: "12rem", hideBelow: "md", cell: (g) => usedBy(g).join(", ") || <span className="text-muted">—</span>, value: (g) => usedBy(g).join(", ") },
  ];
  const groupLine = (label: string, kind: "vm" | "host", name: string | null) => {
    const g = group(kind, name);
    return (
      <Line label={label}>
        <p className="truncate font-medium" title={name ?? undefined}>
          {name ?? "—"}
        </p>
        {g && <MemberLinks vc={vc} kind={kind} members={g.members} />}
      </Line>
    );
  };
  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <p className="max-w-[100ch] text-sm text-muted">{tr("Keep VMs on the same host (affinity) or on different hosts (anti-affinity), like server groups, or tie VM groups to host groups. vSphere DRS must be on for rules to apply.")}</p>
        {drsOn === false && <p className="text-sm text-[#9a6412] dark:text-led-amber">{tr("DRS is off in this cluster: the rules apply once it is turned on.")}</p>}
      </div>
      <section>
        <h2 className="mb-2 text-sm font-semibold">{rules.data ? tr("Rules ({n})", { n: rules.data.length }) : tr("Rules")}</h2>
        <ErrorNotice error={rules.error} className="mb-2" />
        <DataTable
          rows={rules.data}
          columns={ruleColumns}
          rowKey={(r) => String(r.key)}
          loading={rules.isPending}
          tableId="vs-drs-rules"
          noun={tr("rules")}
          rowLabel={(r) => r.name}
          empty={tr("No DRS rules in this cluster.")}
          onRefresh={() => rules.refetch()}
          refreshing={rules.isFetching}
          toolbar={
            <Button className="h-9" onClick={() => setSub({ t: "add-rule" })}>
              <Icon name="plus" />
              {tr("Add rule")}
            </Button>
          }
          expand={(r) => (
            <dl>
              {r.kind === "vm-host" ? (
                <>
                  {groupLine(tr("VM group"), "vm", r.vm_group)}
                  <Line label={tr("Relation")}>{tr(RELATIONS.find((x) => x.value === r.relation)?.label ?? r.relation ?? "—")}</Line>
                  {groupLine(tr("Host group"), "host", r.host_group)}
                </>
              ) : r.kind === "dependency" ? (
                <Line label={tr("Rule")}>{r.detail ?? "—"}</Line>
              ) : (
                <Line label={tr("Virtual machines")}>
                  <MemberLinks vc={vc} kind="vm" members={r.vms} />
                </Line>
              )}
            </dl>
          )}
          rowActions={(r) => [
            editable(r) && { label: tr("Edit"), icon: "pencil", onSelect: () => setSub({ t: "edit-rule", r }) },
            editable(r) && { label: r.enabled ? tr("Disable") : tr("Enable"), icon: r.enabled ? "pause" : "play", onSelect: () => setSub({ t: "toggle", r }) },
            "-",
            { label: tr("Delete"), icon: "trash", danger: true, onSelect: () => setSub({ t: "del-rule", r }) },
          ]}
        />
      </section>
      <section>
        <h2 className="mb-2 text-sm font-semibold">{groups.data ? tr("Groups ({n})", { n: groups.data.length }) : tr("Groups")}</h2>
        <ErrorNotice error={groups.error} className="mb-2" />
        <DataTable
          rows={groups.data}
          columns={groupColumns}
          rowKey={(g) => `${g.kind}/${g.name}`}
          loading={groups.isPending}
          tableId="vs-drs-groups"
          noun={tr("groups")}
          rowLabel={(g) => g.name}
          empty={tr("No DRS groups in this cluster.")}
          onRefresh={() => groups.refetch()}
          refreshing={groups.isFetching}
          toolbar={
            <Button className="h-9" onClick={() => setSub({ t: "add-group" })}>
              <Icon name="plus" />
              {tr("Add group")}
            </Button>
          }
          expand={(g) => (
            <dl>
              <Line label={g.kind === "vm" ? tr("Virtual machines") : tr("Hosts")}>
                <MemberLinks vc={vc} kind={g.kind} members={g.members} />
              </Line>
              <Line label={tr("Used by")}>{usedBy(g).join(", ") || "—"}</Line>
            </dl>
          )}
          rowActions={(g) => [
            { label: tr("Edit members"), icon: "pencil", onSelect: () => setSub({ t: "edit-group", g }) },
            "-",
            { label: tr("Delete"), icon: "trash", danger: true, disabled: usedBy(g).length ? tr("Delete the rules that use it first") : undefined, onSelect: () => setSub({ t: "del-group", g }) },
          ]}
        />
      </section>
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
    </div>
  );
}
