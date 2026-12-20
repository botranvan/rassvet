/**
 * Alarm definitions (`/api/platform/vim/<vc>/alarm-definitions`), datastore clusters with Storage
 * DRS (`…/datastore-clusters`: the list and a datastore cluster's page) and a storage policy's
 * page with its rules, new vSAN policies, edits and deletes (`…/storage-policies`, through the
 * Storage Policy API).
 */
import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { type Column, DataTable } from "@/components/DataTable";
import { Picker } from "@/components/Picker";
import { type SimpleColumn, SimpleTable } from "@/components/SimpleTable";
import { Badge, Button, Card, Detail, ErrorNotice, Field, Icon, Input, Mono, PageHeader, Switch, Tabs } from "@/components/ui";
import { ApiError } from "@/lib/api";
import { fmtDate } from "@/lib/format";
import { tr } from "@/lib/i18n";
import { useTab, useNewParam } from "@/lib/useTab";
import { PlatformAction, Usage } from "../vcf/common";
import { type At, type Datastore, type StoragePolicy, bytes, useAcross, useVcenters, useVs, vim, waitTask } from "./api";
import { datastorePath } from "./DatastoreDetail";

const enc = encodeURIComponent;

export const datastoreClusterPath = (vc: string, pod: string) => `/admin/vsphere/datastore-clusters/${enc(vc)}/${enc(pod)}`;
export const storagePolicyPath = (vc: string, policy: string) => `/vsphere/storage-policies/${enc(vc)}/${enc(policy)}`;
const NAME = /^[^<>&%\u0000-\u001f]{1,80}$/;
const ALARM_NAME = /^[^<>&\u0000-\u001f]{1,80}$/;
const EMAIL = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;

type Vcs = { id: string; label: string; connected?: boolean }[] | undefined;
const labelOf = (vcs: Vcs) => (vc: string) => vcs?.find((v) => v.id === vc)?.label ?? vc;
const connected = (vcs: Vcs) => (vcs ?? []).filter((v) => v.connected);

function VcPicker({ vcs, value, onChange }: { vcs: { id: string; label: string }[]; value: string; onChange: (v: string) => void }) {
  if (vcs.length < 2) return null;
  return <Field label={tr("vCenter Server")}>{(id) => <Picker id={id} value={value} onChange={onChange} options={vcs.map((v) => ({ value: v.id, label: v.label }))} />}</Field>;
}

// ------------------------------------------------------------------ alarm definitions

type AlarmDef = {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  system: boolean;
  kind: string;
  targets: string[];
  email: string[];
  modified?: string;
  modified_by?: string;
};

const TARGETS: Record<string, string> = {
  VirtualMachine: "Virtual machines",
  HostSystem: "Hosts",
  ClusterComputeResource: "Clusters",
  Datastore: "Datastores",
  StoragePod: "Datastore clusters",
  Datacenter: "Datacenters",
  Network: "Networks",
  DistributedVirtualSwitch: "Distributed switches",
  DistributedVirtualPortgroup: "Distributed port groups",
  ResourcePool: "Resource pools",
  VirtualApp: "vApps",
  Folder: "Folders",
};
const KINDS: Record<string, string> = { metric: "Usage", state: "State", event: "Event", mixed: "Mixed", other: "Other" };
const targetWords = (t: string[]) => (t.length ? t.map((x) => tr(TARGETS[x] ?? x)).join(", ") : "—");

export function AlarmDefinitions() {
  const list = useAcross<AlarmDef>("alarm-definitions", { vim: true });
  const label = labelOf(list.vcenters);
  const [op, setOp] = useState<{ kind: "new" } | { kind: "edit" | "toggle" | "remove"; a: At<AlarmDef> } | null>(null);
  useNewParam(() => setOp({ kind: "new" }));
  const close = () => setOp(null);
  const columns: Column<At<AlarmDef>>[] = [
    {
      key: "name",
      header: tr("Name"),
      // Long built-in names ("Host connection and power state") wrap instead of being cut.
      wrap: true,
      cell: (a) => (
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <span className="font-medium">{a.name}</span>
          {a.system && <Badge>{tr("Built in")}</Badge>}
        </span>
      ),
      value: (a) => a.name,
    },
    ...(list.many ? [{ key: "vc", header: tr("vCenter Server"), width: "8rem", hideBelow: "md" as const, cell: (a: At<AlarmDef>) => label(a.vc), value: (a: At<AlarmDef>) => label(a.vc) }] : []),
    { key: "targets", header: tr("Watches"), width: "12rem", hideBelow: "md", cell: (a) => targetWords(a.targets), value: (a) => targetWords(a.targets) },
    { key: "kind", header: tr("Trigger"), width: "7rem", hideBelow: "lg", cell: (a) => tr(KINDS[a.kind] ?? a.kind), value: (a) => a.kind },
    { key: "email", header: tr("Email"), width: "14rem", hideBelow: "xl", cell: (a) => (a.email.length ? <span className="truncate">{a.email.join(", ")}</span> : "—"), value: (a) => a.email.join(", ") },
    { key: "enabled", header: tr("State"), width: "7rem", cell: (a) => (a.enabled ? <Badge tone="accent">{tr("On")}</Badge> : <Badge tone="neutral">{tr("Off")}</Badge>), value: (a) => (a.enabled ? 1 : 0) },
    { key: "modified", header: tr("Changed"), width: "11rem", hideBelow: "xl", cell: (a) => (a.modified ? fmtDate(a.modified) : "—"), value: (a) => a.modified },
  ];
  return (
    <>
      <PageHeader
        title={tr("Alarm definitions")}
        description={tr("The alarms defined for the whole vCenter Server: what they watch, when they turn yellow or red, and who is emailed. Built-in alarms can be turned off, not removed.")}
        actions={
          <Button variant="primary" onClick={() => setOp({ kind: "new" })}>
            <Icon name="plus" />
            {tr("New usage alarm")}
          </Button>
        }
      />
      <ErrorNotice error={list.error} className="mb-4" />
      <DataTable
        rows={list.rows}
        columns={columns}
        rowKey={(a) => `${a.vc}/${a.id}`}
        loading={list.loading}
        tableId="vs-alarm-definitions"
        noun={tr("alarm definitions")}
        rowLabel={(a) => a.name}
        empty={tr("No alarm definitions.")}
        onRefresh={list.refetch}
        refreshing={list.fetching}
        rowActions={(a) => [
          { label: a.enabled ? tr("Turn off") : tr("Turn on"), icon: "power", onSelect: () => setOp({ kind: "toggle", a }) },
          { label: tr("Rename / describe"), icon: "pencil", onSelect: () => setOp({ kind: "edit", a }) },
          !a.system && "-",
          !a.system && { label: tr("Remove"), icon: "trash", danger: true, onSelect: () => setOp({ kind: "remove", a }) },
        ]}
      />
      {op?.kind === "new" && <NewAlarmDialog vcs={connected(list.vcenters)} onClose={close} />}
      {op?.kind === "edit" && <EditAlarmDialog a={op.a} onClose={close} />}
      {op?.kind === "toggle" && (
        <PlatformAction
          scope="vsphere"
          danger={op.a.enabled}
          onClose={close}
          title={op.a.enabled ? tr("Turn off {name}?", { name: op.a.name }) : tr("Turn on {name}?", { name: op.a.name })}
          submitLabel={op.a.enabled ? tr("Turn off") : tr("Turn on")}
          done={op.a.enabled ? tr("{name} turned off", { name: op.a.name }) : tr("{name} turned on", { name: op.a.name })}
          run={() => vim.put(op.a.vc, `alarm-definitions/${enc(op.a.id)}`, { name: op.a.name, description: op.a.description, enabled: !op.a.enabled })}
        >
          <p className="text-sm">{op.a.enabled ? tr("vCenter stops checking it until it is turned on again; alarms it has already triggered clear.") : tr("vCenter starts checking it again.")}</p>
        </PlatformAction>
      )}
      {op?.kind === "remove" && (
        <PlatformAction
          scope="vsphere"
          danger
          onClose={close}
          title={tr("Remove {name}?", { name: op.a.name })}
          submitLabel={tr("Remove")}
          done={tr("{name} removed", { name: op.a.name })}
          run={() => vim.del(op.a.vc, `alarm-definitions/${enc(op.a.id)}`)}
        >
          <p className="text-sm">{tr("Alarms it has triggered clear, and its email actions stop.")}</p>
        </PlatformAction>
      )}
    </>
  );
}

function EditAlarmDialog({ a, onClose }: { a: At<AlarmDef>; onClose: () => void }) {
  const [name, setName] = useState(a.name);
  const [desc, setDesc] = useState(a.description);
  return (
    <PlatformAction scope="vsphere" onClose={onClose} title={tr("Rename {name}", { name: a.name })} submitLabel={tr("Save")} canSubmit={ALARM_NAME.test(name.trim()) && desc.length <= 256} done={tr("Saved")} run={() => vim.put(a.vc, `alarm-definitions/${enc(a.id)}`, { name: name.trim(), description: desc, enabled: a.enabled })}>
      <Field label={tr("Name")}>{(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} />}</Field>
      <Field label={tr("Description")}>{(id) => <Input id={id} value={desc} onChange={(e) => setDesc(e.target.value)} />}</Field>
      <p className="text-xs text-muted">{tr("What triggers it and its actions are kept.")}</p>
    </PlatformAction>
  );
}

const DURATIONS = [
  { value: "0", label: "At once" },
  { value: "300", label: "5 minutes" },
  { value: "600", label: "10 minutes" },
  { value: "1800", label: "30 minutes" },
  { value: "3600", label: "1 hour" },
];

function NewAlarmDialog({ vcs, onClose }: { vcs: { id: string; label: string }[]; onClose: () => void }) {
  const [vc, setVc] = useState(vcs[0]?.id ?? "");
  const [name, setName] = useState("");
  const [desc, setDesc] = useState("");
  const [target, setTarget] = useState("VirtualMachine");
  const [metric, setMetric] = useState("cpu");
  const [warning, setWarning] = useState("75");
  const [alert, setAlert] = useState("90");
  const [dur, setDur] = useState("300");
  const [email, setEmail] = useState("");
  const w = Number(warning), r = Number(alert);
  const mails = email.split(/[,;\s]+/).filter(Boolean);
  const levelsOk = Number.isInteger(w) && Number.isInteger(r) && w >= 1 && r <= 100 && w < r;
  const ok = !!vc && ALARM_NAME.test(name.trim()) && levelsOk && mails.every((m) => EMAIL.test(m)) && mails.length <= 10;
  return (
    <PlatformAction
      scope="vsphere"
      size="md"
      onClose={onClose}
      title={tr("New usage alarm")}
      description={tr("Turns yellow, then red, when CPU or memory usage stays above a level. Defined for the whole vCenter Server.")}
      submitLabel={tr("Create")}
      canSubmit={ok}
      done={tr("Alarm created")}
      run={() => vim.post(vc, "alarm-definitions", { name: name.trim(), description: desc, target, metric, warning: w, alert: r, for_seconds: Number(dur), email: mails })}
    >
      <VcPicker vcs={vcs} value={vc} onChange={setVc} />
      <Field label={tr("Name")}>{(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} placeholder="VM memory above 90 %" />}</Field>
      <Field label={tr("Description")}>{(id) => <Input id={id} value={desc} onChange={(e) => setDesc(e.target.value)} />}</Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label={tr("Watch")}>{(id) => <Picker id={id} value={target} onChange={setTarget} options={[{ value: "VirtualMachine", label: tr("Virtual machines") }, { value: "HostSystem", label: tr("Hosts") }]} />}</Field>
        <Field label={tr("Usage")}>{(id) => <Picker id={id} value={metric} onChange={setMetric} options={[{ value: "cpu", label: tr("CPU") }, { value: "memory", label: tr("Memory") }]} />}</Field>
        <Field label={tr("Warning (%)")}>{(id) => <Input id={id} value={warning} onChange={(e) => setWarning(e.target.value)} inputMode="numeric" />}</Field>
        <Field label={tr("Alert (%)")}>{(id) => <Input id={id} value={alert} onChange={(e) => setAlert(e.target.value)} inputMode="numeric" />}</Field>
      </div>
      {!levelsOk && <p className="text-xs text-led-red">{tr("Levels are 1–100 %, the warning below the alert.")}</p>}
      <Field label={tr("For at least")}>{(id) => <Picker id={id} value={dur} onChange={setDur} options={DURATIONS.map((d) => ({ value: d.value, label: tr(d.label) }))} />}</Field>
      <Field label={tr("Email when it turns red")} hint={tr("Optional; separate addresses with commas. vCenter Server must have a mail server set.")}>{(id) => <Input id={id} value={email} onChange={(e) => setEmail(e.target.value)} placeholder="ops@rainpole.io" />}</Field>
    </PlatformAction>
  );
}

// ------------------------------------------------------------------ datastore clusters

type Sdrs = { enabled: boolean; automation: string; space_threshold: number; interval_minutes: number };
type Pod = { id: string; name: string; datacenter?: string; capacity: number; free: number; datastores: string[]; sdrs: Sdrs };
const DEFAULT_SDRS: Sdrs = { enabled: true, automation: "manual", space_threshold: 80, interval_minutes: 480 };

/** Only VMFS and NFS datastores can join a datastore cluster (vCenter refuses vSAN and vVols). */
const POD_TYPES = new Set(["VMFS", "NFS", "NFS41"]);

/** The datastores of one vCenter that can join a datastore cluster: VMFS or NFS, not in one yet. */
const freeDatastores = (dss: Datastore[], pods: Pod[]) => dss.filter((d) => POD_TYPES.has(d.type ?? "") && !pods.some((p) => p.datastores.includes(d.datastore)));

const sdrsBadge = (s: Sdrs) => (s.enabled ? <Badge tone="accent">{s.automation === "automated" ? tr("Fully automated") : tr("Manual")}</Badge> : <Badge tone="neutral">{tr("Off")}</Badge>);
const podUsed = (p: Pod) => (p.capacity ? ((p.capacity - p.free) / p.capacity) * 100 : null);

export function DatastoreClusters() {
  const navigate = useNavigate();
  const list = useAcross<Pod>("datastore-clusters", { vim: true });
  const dss = useAcross<Datastore>("vcenter/datastore");
  const dcs = useAcross<{ datacenter: string; name: string }>("vcenter/datacenter");
  const label = labelOf(list.vcenters);
  const dcName = (vc: string, id?: string) => (id ? (dcs.rows?.find((d) => d.vc === vc && d.datacenter === id)?.name ?? id) : "—");
  const [op, setOp] = useState<{ kind: "new" } | { kind: "sdrs" | "add" | "delete"; p: At<Pod> } | null>(null);
  useNewParam(() => setOp({ kind: "new" }));
  const close = () => setOp(null);
  // Datastores not in any datastore cluster, per vCenter.
  const free = (vc: string) =>
    freeDatastores(
      (dss.rows ?? []).filter((d) => d.vc === vc),
      (list.rows ?? []).filter((p) => p.vc === vc),
    );
  const columns: Column<At<Pod>>[] = [
    {
      key: "name",
      header: tr("Name"),
      cell: (p) => (
        <Link to={datastoreClusterPath(p.vc, p.id)} className="truncate font-medium text-cable hover:underline">
          {p.name}
        </Link>
      ),
      value: (p) => p.name,
    },
    ...(list.many ? [{ key: "vc", header: tr("vCenter Server"), hideBelow: "md" as const, cell: (p: At<Pod>) => label(p.vc), value: (p: At<Pod>) => label(p.vc) }] : []),
    { key: "dc", header: tr("Datacenter"), width: "10rem", hideBelow: "lg", cell: (p) => dcName(p.vc, p.datacenter), value: (p) => dcName(p.vc, p.datacenter) },
    {
      key: "ds",
      header: tr("Datastores"),
      width: "8rem",
      hideBelow: "md",
      cell: (p) => (
        <Link to={`${datastoreClusterPath(p.vc, p.id)}?tab=datastores`} className="text-cable tabular-nums hover:underline">
          {p.datastores.length}
        </Link>
      ),
      value: (p) => p.datastores.length,
    },
    { key: "used", header: tr("Used"), width: "14rem", cell: (p) => <Usage pct={podUsed(p)} text={`${bytes(p.capacity - p.free)} / ${bytes(p.capacity)}`} />, value: (p) => podUsed(p) ?? 0 },
    { key: "sdrs", header: tr("Storage DRS"), width: "11rem", cell: (p) => sdrsBadge(p.sdrs), value: (p) => (p.sdrs.enabled ? p.sdrs.automation : "off") },
    { key: "threshold", header: tr("Space threshold"), width: "9rem", hideBelow: "xl", cell: (p) => `${p.sdrs.space_threshold} %`, value: (p) => p.sdrs.space_threshold },
  ];
  return (
    <>
      <PageHeader
        title={tr("Datastore clusters")}
        description={tr("Groups of datastores that Storage DRS balances: it places new disks and moves them when a datastore fills past the space threshold.")}
        actions={
          <Button variant="primary" onClick={() => setOp({ kind: "new" })}>
            <Icon name="plus" />
            {tr("New datastore cluster")}
          </Button>
        }
      />
      <ErrorNotice error={list.error} className="mb-4" />
      <DataTable
        rows={list.rows}
        columns={columns}
        rowKey={(p) => `${p.vc}/${p.id}`}
        loading={list.loading}
        tableId="vs-datastore-clusters"
        noun={tr("datastore clusters")}
        rowLabel={(p) => p.name}
        empty={tr("No datastore clusters.")}
        onRefresh={list.refetch}
        refreshing={list.fetching}
        rowActions={(p) => [
          { label: tr("View details"), icon: "eye", onSelect: () => navigate(datastoreClusterPath(p.vc, p.id)) },
          "-",
          { label: tr("Storage DRS settings"), icon: "sliders-horizontal", onSelect: () => setOp({ kind: "sdrs", p }) },
          { label: tr("Add datastores"), icon: "plus", onSelect: () => setOp({ kind: "add", p }) },
          "-",
          { label: tr("Delete"), icon: "trash", danger: true, onSelect: () => setOp({ kind: "delete", p }) },
        ]}
      />
      {op?.kind === "new" && <NewPodDialog vcs={connected(list.vcenters)} dcs={dcs.rows ?? []} free={free} onClose={close} />}
      {op?.kind === "sdrs" && <SdrsDialog p={op.p} onClose={close} />}
      {op?.kind === "add" && <AddDatastoresDialog p={op.p} free={free(op.p.vc)} onClose={close} />}
      {op?.kind === "delete" && <DeletePodDialog p={op.p} onClose={close} />}
    </>
  );
}

const POD_TABS = ["overview", "datastores"] as const;

/** A datastore cluster's page: its Storage DRS settings and capacity, and its datastores. */
export function DatastoreClusterDetail() {
  const { vc = "", pod = "" } = useParams();
  const navigate = useNavigate();
  const vcs = useVcenters();
  const where = vcs.data?.find((v) => v.id === vc);
  // The same lists as the Datastore clusters page (vim25 has no single-cluster read).
  const pods = useQuery({ queryKey: ["vsphere", vc, "vim:datastore-clusters"], queryFn: () => vim.get<Pod[]>(vc, "datastore-clusters"), enabled: !!vc });
  const dss = useVs<Datastore[]>(vc, "vcenter/datastore");
  const dcs = useVs<{ datacenter: string; name: string }[]>(vc, "vcenter/datacenter");
  const [tab, setTab] = useTab(POD_TABS, "overview");
  const [op, setOp] = useState<"sdrs" | "add" | "delete" | { remove: Datastore } | null>(null);
  const me = pods.data?.find((x) => x.id === pod);
  const p: At<Pod> | undefined = me && { ...me, vc };
  const dc = p?.datacenter ? (dcs.data?.find((d) => d.datacenter === p.datacenter)?.name ?? p.datacenter) : "—";
  const members: Datastore[] = (p?.datastores ?? []).map((id) => dss.data?.find((d) => d.datastore === id) ?? { datastore: id, name: id });
  const used = p ? podUsed(p) : null;
  const dsUsed = (d: Datastore) => (d.capacity ? Math.round(((d.capacity - (d.free_space ?? 0)) / d.capacity) * 100) : null);
  const columns: Column<Datastore>[] = [
    {
      key: "name",
      header: tr("Name"),
      cell: (d) => (
        <Link to={datastorePath(vc, d.datastore)} className="truncate font-medium text-cable hover:underline">
          {d.name}
        </Link>
      ),
      value: (d) => d.name,
    },
    { key: "type", header: tr("Type"), width: "7rem", cell: (d) => <Badge>{d.type ?? "—"}</Badge>, value: (d) => d.type },
    { key: "usage", header: tr("Used"), width: "14rem", wrap: true, cell: (d) => <Usage pct={dsUsed(d)} text={tr("{free} free of {total}", { free: bytes(d.free_space), total: bytes(d.capacity) })} />, value: (d) => dsUsed(d) },
    { key: "capacity", header: tr("Capacity"), width: "8rem", hideBelow: "lg", cell: (d) => bytes(d.capacity), value: (d) => d.capacity },
    { key: "id", header: tr("ID"), width: "9rem", hideBelow: "xl", mono: true, cell: (d) => d.datastore, value: (d) => d.datastore },
  ];
  return (
    <>
      <Link to="/admin/vsphere/datastore-clusters" className="mb-3 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink">
        <Icon name="arrow-left" className="size-3.5" />
        {tr("Datastore clusters")}
      </Link>
      <PageHeader
        title={p?.name ?? tr("Datastore cluster")}
        description={
          p && (
            <span className="inline-flex flex-wrap items-center gap-2">
              {sdrsBadge(p.sdrs)}
              {p.capacity ? <span>{tr("{free} free of {total}", { free: bytes(p.free), total: bytes(p.capacity) })}</span> : null}
              {p.datacenter && <span>· {dc}</span>}
              {where && vcs.many && <span>· {where.label}</span>}
            </span>
          )
        }
        actions={
          p && (
            <>
              <Button onClick={() => setOp("sdrs")}>
                <Icon name="sliders-horizontal" />
                {tr("Storage DRS settings")}
              </Button>
              <Button variant="danger" onClick={() => setOp("delete")}>
                <Icon name="trash" />
                {tr("Delete")}
              </Button>
            </>
          )
        }
      />
      <ErrorNotice error={pods.error} className="mb-4" />
      {pods.isPending && <p className="text-sm text-muted">{tr("Loading…")}</p>}
      {pods.data && !p && <p className="text-sm text-muted">{tr("This datastore cluster is not in the vCenter any more: it was deleted.")}</p>}
      {p && (
        <>
          <Tabs
            value={tab}
            onChange={setTab}
            className="mb-5"
            tabs={[
              { id: "overview", label: tr("Overview") },
              { id: "datastores", label: tr("Datastores ({n})", { n: p.datastores.length }) },
            ]}
          />
          {tab === "overview" && (
            <section className="grid items-start gap-6 lg:grid-cols-2">
              <div className="space-y-6">
                <Card title={tr("Details")}>
                  <dl>
                    <Detail label={tr("Name")}>{p.name}</Detail>
                    <Detail label={tr("Datacenter")}>{dc}</Detail>
                    <Detail label={tr("Datastores")}>{p.datastores.length}</Detail>
                    {where && <Detail label={tr("vCenter Server")}>{where.label}</Detail>}
                    <Detail label={tr("ID")}>
                      <Mono>{p.id}</Mono>
                    </Detail>
                  </dl>
                </Card>
                <Card
                  title={tr("Storage DRS")}
                  actions={
                    <Button className="h-8 px-2.5" onClick={() => setOp("sdrs")}>
                      <Icon name="pencil" />
                      {tr("Edit")}
                    </Button>
                  }
                >
                  <dl>
                    <Detail label={tr("State")}>{p.sdrs.enabled ? tr("On") : tr("Off")}</Detail>
                    {p.sdrs.enabled && (
                      <>
                        <Detail label={tr("Automation")}>{p.sdrs.automation === "automated" ? tr("Fully automated") : tr("Manual (recommendations)")}</Detail>
                        <Detail label={tr("Space threshold")}>{`${p.sdrs.space_threshold} %`}</Detail>
                        <Detail label={tr("Check every")}>{tr("{n} minutes", { n: p.sdrs.interval_minutes })}</Detail>
                      </>
                    )}
                  </dl>
                </Card>
              </div>
              <Card title={tr("Capacity")}>
                <div className="mb-4">
                  <Usage pct={used} text={p.capacity ? tr("{free} free of {total}", { free: bytes(p.free), total: bytes(p.capacity) }) : undefined} />
                </div>
                <dl>
                  <Detail label={tr("Capacity")}>{bytes(p.capacity)}</Detail>
                  <Detail label={tr("Used")}>{p.capacity ? bytes(p.capacity - p.free) : "—"}</Detail>
                  <Detail label={tr("Free")}>{bytes(p.free)}</Detail>
                </dl>
              </Card>
            </section>
          )}
          {tab === "datastores" && (
            <>
              <ErrorNotice error={dss.error} className="mb-4" />
              <DataTable
                rows={dss.isPending ? undefined : members}
                columns={columns}
                rowKey={(d) => d.datastore}
                loading={dss.isPending}
                tableId="vs-pod-datastores"
                noun={tr("datastores")}
                rowLabel={(d) => d.name}
                empty={tr("No datastores.")}
                onRefresh={() => {
                  pods.refetch();
                  dss.refetch();
                }}
                refreshing={pods.isFetching || dss.isFetching}
                toolbar={
                  <Button className="h-9" onClick={() => setOp("add")}>
                    <Icon name="plus" />
                    {tr("Add datastores")}
                  </Button>
                }
                rowActions={(d) => [{ label: tr("View details"), icon: "eye", onSelect: () => navigate(datastorePath(vc, d.datastore)) }, "-", { label: tr("Take out of the cluster"), icon: "minus", danger: true, onSelect: () => setOp({ remove: d }) }]}
              />
            </>
          )}
        </>
      )}
      {op === "sdrs" && p && <SdrsDialog p={p} onClose={() => setOp(null)} />}
      {op === "add" && p && <AddDatastoresDialog p={p} free={freeDatastores(dss.data ?? [], pods.data ?? [])} onClose={() => setOp(null)} />}
      {op === "delete" && p && <DeletePodDialog p={p} onClose={() => setOp(null)} onDone={() => navigate("/admin/vsphere/datastore-clusters")} />}
      {op && typeof op === "object" && p && <RemoveDatastoreDialog p={p} ds={op.remove} onClose={() => setOp(null)} />}
    </>
  );
}

/** Datastores to tick, with their type and capacity. */
function DatastoreChecks({ options, value, onChange }: { options: Datastore[]; value: string[]; onChange: (v: string[]) => void }) {
  const uid = useId();
  if (!options.length) return <p className="text-sm text-muted">{tr("No VMFS or NFS datastore is free: the others are already in a datastore cluster.")}</p>;
  const all = options.every((d) => value.includes(d.datastore));
  const some = options.some((d) => value.includes(d.datastore));
  return (
    <div className="max-h-64 overflow-auto rounded-md border border-line">
      <table className="w-full table-fixed text-sm">
        <thead className="sticky top-0 z-10 bg-panel">
          <tr className="border-b border-line text-left text-muted">
            <th className="w-10 py-2 pl-3">
              <input
                type="checkbox"
                aria-label={tr("Select all")}
                checked={all}
                ref={(el) => {
                  if (el) el.indeterminate = some && !all;
                }}
                onChange={() => onChange(all ? [] : options.map((d) => d.datastore))}
                className="size-4 accent-cable"
              />
            </th>
            <th className="px-3 py-2 font-medium">{tr("Name")}</th>
            <th className="w-24 px-3 py-2 font-medium">{tr("Type")}</th>
            <th className="w-28 py-2 pr-3 pl-3 text-right font-medium">{tr("Capacity")}</th>
          </tr>
        </thead>
        <tbody>
          {options.map((d, i) => (
            <tr key={d.datastore} className="border-b border-line last:border-0 hover:bg-surface/60">
              <td className="py-2 pl-3">
                <input
                  id={`${uid}-${i}`}
                  type="checkbox"
                  checked={value.includes(d.datastore)}
                  onChange={(e) => onChange(e.target.checked ? [...value, d.datastore] : value.filter((x) => x !== d.datastore))}
                  className="size-4 accent-cable"
                />
              </td>
              <td className="px-3 py-2">
                <label htmlFor={`${uid}-${i}`} className="block cursor-pointer truncate" title={d.name}>
                  {d.name}
                </label>
              </td>
              <td className="truncate px-3 py-2 text-muted">{d.type ?? "—"}</td>
              <td className="py-2 pr-3 pl-3 text-right text-muted tabular-nums">{d.capacity ? bytes(d.capacity) : "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function SdrsFields({ s, onChange }: { s: Sdrs; onChange: (s: Sdrs) => void }) {
  return (
    <>
      <Switch checked={s.enabled} onChange={(enabled) => onChange({ ...s, enabled })} label={tr("Turn on Storage DRS")} />
      {s.enabled && (
        <div className="grid grid-cols-2 gap-3">
          <div className="col-span-2">
            <Field label={tr("Automation")}>{(id) => <Picker id={id} value={s.automation} onChange={(automation) => onChange({ ...s, automation })} options={[{ value: "manual", label: tr("Manual (recommendations)") }, { value: "automated", label: tr("Fully automated") }]} />}</Field>
          </div>
          <Field label={tr("Space threshold (%)")} hint={tr("50–100")}>{(id) => <Input id={id} value={String(s.space_threshold)} onChange={(e) => onChange({ ...s, space_threshold: Number(e.target.value) || 0 })} inputMode="numeric" />}</Field>
          <Field label={tr("Check every (minutes)")} hint={tr("60–43200")}>{(id) => <Input id={id} value={String(s.interval_minutes)} onChange={(e) => onChange({ ...s, interval_minutes: Number(e.target.value) || 0 })} inputMode="numeric" />}</Field>
        </div>
      )}
    </>
  );
}

const sdrsOk = (s: Sdrs) => s.space_threshold >= 50 && s.space_threshold <= 100 && s.interval_minutes >= 60 && s.interval_minutes <= 43200;

function NewPodDialog({ vcs, dcs, free, onClose }: { vcs: { id: string; label: string }[]; dcs: At<{ datacenter: string; name: string }>[]; free: (vc: string) => Datastore[]; onClose: () => void }) {
  const [vc, setVc] = useState(vcs[0]?.id ?? "");
  const mine = dcs.filter((d) => d.vc === vc);
  const [dc, setDc] = useState(mine[0]?.datacenter ?? "");
  const [name, setName] = useState("");
  const [ds, setDs] = useState<string[]>([]);
  const [sdrs, setSdrs] = useState<Sdrs>(DEFAULT_SDRS);
  const dcNow = mine.some((d) => d.datacenter === dc) ? dc : (mine[0]?.datacenter ?? "");
  return (
    <PlatformAction
      scope="vsphere"
      size="md"
      onClose={onClose}
      title={tr("New datastore cluster")}
      submitLabel={tr("Create")}
      canSubmit={!!vc && !!dcNow && NAME.test(name.trim()) && sdrsOk(sdrs)}
      done={tr("Datastore cluster created")}
      run={async () => {
        const r = await vim.post<{ id: string; tasks: string[] }>(vc, "datastore-clusters", { datacenter: dcNow, name: name.trim(), datastores: ds, sdrs });
        for (const task of r.tasks) await waitTask(vc, { task }, 300_000);
        return r;
      }}
    >
      <VcPicker vcs={vcs} value={vc} onChange={(v) => { setVc(v); setDs([]); }} />
      <div className="grid grid-cols-2 gap-3">
        <Field label={tr("Datacenter")}>{(id) => <Picker id={id} value={dcNow} onChange={setDc} options={mine.map((d) => ({ value: d.datacenter, label: d.name }))} />}</Field>
        <Field label={tr("Name")}>{(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} placeholder="sfo-w01-dsc01" />}</Field>
      </div>
      <Field label={tr("Datastores")} hint={tr("Datastores of the same datacenter, seen by the same hosts. They can be added later too.")}>{() => <DatastoreChecks options={free(vc)} value={ds} onChange={setDs} />}</Field>
      <SdrsFields s={sdrs} onChange={setSdrs} />
    </PlatformAction>
  );
}

function SdrsDialog({ p, onClose }: { p: At<Pod>; onClose: () => void }) {
  const [s, setS] = useState<Sdrs>(p.sdrs);
  return (
    <PlatformAction
      scope="vsphere"
      onClose={onClose}
      title={tr("Storage DRS of {name}", { name: p.name })}
      submitLabel={tr("Save")}
      canSubmit={sdrsOk(s)}
      done={tr("Storage DRS settings saved")}
      run={async () => {
        const r = await vim.put<{ task: string }>(p.vc, `datastore-clusters/${enc(p.id)}/sdrs`, s);
        await waitTask(p.vc, r);
        return r;
      }}
    >
      <SdrsFields s={s} onChange={setS} />
    </PlatformAction>
  );
}

function AddDatastoresDialog({ p, free, onClose }: { p: At<Pod>; free: Datastore[]; onClose: () => void }) {
  const [ds, setDs] = useState<string[]>([]);
  return (
    <PlatformAction
      scope="vsphere"
      size="md"
      onClose={onClose}
      title={tr("Add datastores to {name}", { name: p.name })}
      submitLabel={ds.length ? tr("Add {n}", { n: ds.length }) : tr("Add")}
      canSubmit={ds.length > 0}
      done={tr("Datastores added")}
      run={async () => {
        const r = await vim.post<{ task: string }>(p.vc, `datastore-clusters/${enc(p.id)}/datastores`, { datastores: ds });
        await waitTask(p.vc, r, 300_000);
        return r;
      }}
    >
      <DatastoreChecks options={free} value={ds} onChange={setDs} />
      <p className="text-xs text-muted">{tr("Virtual machines keep running; their disks stay where they are until Storage DRS moves them.")}</p>
    </PlatformAction>
  );
}

function RemoveDatastoreDialog({ p, ds, onClose }: { p: At<Pod>; ds: Datastore; onClose: () => void }) {
  return (
    <PlatformAction
      scope="vsphere"
      danger
      onClose={onClose}
      title={tr("Take {ds} out of {name}?", { ds: ds.name, name: p.name })}
      submitLabel={tr("Take out")}
      done={tr("Datastore taken out")}
      run={async () => {
        const r = await vim.del<{ task: string }>(p.vc, `datastore-clusters/${enc(p.id)}/datastores/${enc(ds.datastore)}`);
        await waitTask(p.vc, r);
        return r;
      }}
    >
      <p className="text-sm">{tr("It goes back to the datacenter's datastores; disks on it stay, and Storage DRS no longer balances them.")}</p>
    </PlatformAction>
  );
}

function DeletePodDialog({ p, onClose, onDone }: { p: At<Pod>; onClose: () => void; onDone?: () => void }) {
  const [typed, setTyped] = useState("");
  return (
    <PlatformAction
      scope="vsphere"
      danger
      onClose={onClose}
      onDone={onDone}
      title={tr("Delete {name}?", { name: p.name })}
      submitLabel={tr("Delete")}
      canSubmit={typed === p.name}
      done={tr("{name} deleted", { name: p.name })}
      run={async () => {
        const r = await vim.del<{ task: string }>(p.vc, `datastore-clusters/${enc(p.id)}`);
        await waitTask(p.vc, r);
        return r;
      }}
    >
      <p className="text-sm">{tr("Only an empty datastore cluster can be deleted: take its datastores out first.")}</p>
      <Field label={tr("Type {name} to confirm", { name: p.name })}>{(id) => <Input id={id} value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />}</Field>
    </PlatformAction>
  );
}

// ------------------------------------------------------------------ storage policies

type Vsan = { failures_to_tolerate: number; raid: string; stripe_width: number; space_reservation: number; force_provisioning: boolean };
type Rules = { id: string; name: string; description: string; system: boolean; category: string; rule_sets: { name: string; rules: { namespace: string; id: string; value: string }[] }[]; vsan: Vsan | null };
const DEFAULT_VSAN: Vsan = { failures_to_tolerate: 1, raid: "mirroring", stripe_width: 1, space_reservation: 0, force_provisioning: false };

const RULE_LABELS: Record<string, string> = {
  hostFailuresToTolerate: "Failures to tolerate",
  replicaPreference: "Failure tolerance method",
  stripeWidth: "Disk stripes per object",
  proportionalCapacity: "Object space reservation (%)",
  forceProvisioning: "Force provisioning",
  cacheReservation: "Flash read cache reservation",
  iopsLimit: "IOPS limit",
  checksumDisabled: "Checksum disabled",
};

const failures = (n: number) => (n === 1 ? tr("1 failure") : tr("{n} failures", { n }));

function vsanWords(v: Vsan) {
  const method = v.raid === "erasure" ? (v.failures_to_tolerate === 2 ? "RAID-6" : "RAID-5") : "RAID-1";
  return `${failures(v.failures_to_tolerate)} · ${method}`;
}

type Rule = Rules["rule_sets"][number]["rules"][number];

const RULE_COLUMNS: SimpleColumn<Rule>[] = [
  {
    key: "rule",
    header: tr("Rule"),
    wrap: true,
    cell: (x) => (
      <span className="break-words">
        {tr(RULE_LABELS[x.id] ?? x.id)}
        {x.namespace !== "VSAN" && <span className="ml-1 text-xs text-muted">({x.namespace})</span>}
      </span>
    ),
  },
  { key: "value", header: tr("Value"), mono: true, wrap: true, className: "wrap-anywhere", cell: (x) => x.value },
];

/** A storage policy's page: its description and rules; custom policies are edited and deleted from it. */
export function StoragePolicyDetail() {
  const { vc = "", policy = "" } = useParams();
  const navigate = useNavigate();
  const vcs = useVcenters();
  const where = vcs.data?.find((v) => v.id === vc);
  const q = useQuery({ queryKey: ["vsphere", vc, "vim:policy", policy], queryFn: () => vim.get<Rules>(vc, `storage-policies/${enc(policy)}`), enabled: !!vc, retry: false });
  const r = q.data;
  const gone = q.error instanceof ApiError && q.error.status === 404;
  const p: At<StoragePolicy> | undefined = r && { vc, policy, name: r.name, description: r.description };
  const [op, setOp] = useState<"edit" | "delete" | null>(null);
  return (
    <>
      <Link to="/vsphere/storage-policies" className="mb-3 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink">
        <Icon name="arrow-left" className="size-3.5" />
        {tr("Storage policies")}
      </Link>
      <PageHeader
        title={r?.name ?? tr("Storage policy")}
        description={
          r && (
            <span className="inline-flex flex-wrap items-center gap-2">
              {r.system ? <Badge>{tr("Built in")}</Badge> : <Badge tone="accent">{tr("Custom")}</Badge>}
              {r.vsan && <span>{vsanWords(r.vsan)}</span>}
              {where && vcs.many && <span>· {where.label}</span>}
            </span>
          )
        }
        actions={
          r &&
          !r.system && (
            <>
              <Button onClick={() => setOp("edit")}>
                <Icon name="pencil" />
                {tr("Edit")}
              </Button>
              <Button variant="danger" onClick={() => setOp("delete")}>
                <Icon name="trash" />
                {tr("Delete")}
              </Button>
            </>
          )
        }
      />
      {!gone && <ErrorNotice error={q.error} className="mb-4" />}
      {q.isPending && <p className="text-sm text-muted">{tr("Loading…")}</p>}
      {gone && <p className="text-sm text-muted">{tr("This storage policy is not in the vCenter any more: it was deleted.")}</p>}
      {r && (
        <section className="grid items-start gap-6 lg:grid-cols-2">
          <Card title={tr("Details")}>
            <dl>
              <Detail label={tr("Name")}>{r.name}</Detail>
              <Detail label={tr("Description")} wrap>
                {r.description || "—"}
              </Detail>
              {where && <Detail label={tr("vCenter Server")}>{where.label}</Detail>}
              <Detail label={tr("ID")}>
                <Mono>{policy}</Mono>
              </Detail>
            </dl>
            {r.system && <p className="mt-3 text-xs text-muted">{tr("Created by vCenter Server: duplicate it in vCenter to change it.")}</p>}
          </Card>
          <div className="min-w-0 space-y-6">
            {r.rule_sets.length === 0 && (
              <Card title={tr("Rules")}>
                <p className="text-sm text-muted">{tr("No rules: VMs with this policy go on any datastore.")}</p>
              </Card>
            )}
            {r.rule_sets.map((set, i) => (
              <Card key={i} flush title={r.rule_sets.length > 1 ? tr("Rule set {n}: {name}", { n: i + 1, name: set.name }) : set.name}>
                <SimpleTable rows={set.rules} columns={RULE_COLUMNS} rowKey={(x) => `${x.namespace}/${x.id}`} />
              </Card>
            ))}
            {r.rule_sets.length > 1 && <p className="text-xs text-muted">{tr("A datastore is compatible when it meets any one rule set.")}</p>}
          </div>
        </section>
      )}
      {op === "edit" && p && <PolicyFormDialog vcs={[]} p={p} onClose={() => setOp(null)} />}
      {op === "delete" && p && <DeletePolicyDialog p={p} onClose={() => setOp(null)} onDone={() => navigate("/vsphere/storage-policies")} />}
    </>
  );
}

export function PolicyFormDialog({ vcs, p, onClose }: { vcs: { id: string; label: string }[]; p?: At<StoragePolicy>; onClose: () => void }) {
  const editing = !!p;
  const q = useQuery({ queryKey: ["vsphere", p?.vc, "vim:policy", p?.policy], queryFn: () => vim.get<Rules>(p!.vc, `storage-policies/${enc(p!.policy)}`), enabled: editing });
  const [vc, setVc] = useState(p?.vc ?? vcs[0]?.id ?? "");
  const [name, setName] = useState(p?.name ?? "");
  const [desc, setDesc] = useState(p?.description ?? "");
  const [v, setV] = useState<Vsan | null>(null);
  const cur = v ?? q.data?.vsan ?? DEFAULT_VSAN;
  const vsanEditable = !editing || !!q.data?.vsan;
  const set = (x: Partial<Vsan>) => setV({ ...cur, ...x });
  const ftt = cur.failures_to_tolerate;
  const vsanOk = ftt >= 0 && ftt <= 3 && (cur.raid !== "erasure" || ftt === 1 || ftt === 2) && cur.stripe_width >= 1 && cur.stripe_width <= 12 && cur.space_reservation >= 0 && cur.space_reservation <= 100;
  const ok = !!vc && NAME.test(name.trim()) && (!vsanEditable || vsanOk) && (!editing || !!q.data);
  return (
    <PlatformAction
      scope="vsphere"
      size="md"
      onClose={onClose}
      title={editing ? tr("Edit {name}", { name: p!.name }) : tr("New vSAN storage policy")}
      description={editing ? undefined : tr("A policy for VMs on vSAN datastores: how many host or disk failures their objects survive, and how.")}
      submitLabel={editing ? tr("Save") : tr("Create")}
      canSubmit={ok}
      done={editing ? tr("Policy saved") : tr("Policy created")}
      run={() => {
        const body = { name: name.trim(), description: desc, vsan: vsanEditable ? cur : null };
        return editing ? vim.put(vc, `storage-policies/${enc(p!.policy)}`, body) : vim.post(vc, "storage-policies", body);
      }}
    >
      {!editing && <VcPicker vcs={vcs} value={vc} onChange={setVc} />}
      <ErrorNotice error={q.error} />
      <Field label={tr("Name")}>{(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} placeholder="vSAN RAID-5" />}</Field>
      <Field label={tr("Description")}>{(id) => <Input id={id} value={desc} onChange={(e) => setDesc(e.target.value)} />}</Field>
      {editing && q.data && !q.data.vsan && <p className="text-xs text-muted">{tr("This policy has rules other than vSAN ones; only its name and description can be changed here.")}</p>}
      {vsanEditable && (!editing || q.data) && (
        <>
          <div className="grid grid-cols-2 gap-3">
            <Field label={tr("Failures to tolerate")}>{(id) => <Picker id={id} value={String(ftt)} onChange={(x) => set({ failures_to_tolerate: Number(x) })} options={[0, 1, 2, 3].map((n) => ({ value: String(n), label: n === 0 ? tr("None (no data redundancy)") : failures(n) }))} />}</Field>
            <Field label={tr("Method")}>{(id) => <Picker id={id} value={cur.raid} onChange={(raid) => set({ raid })} options={[{ value: "mirroring", label: tr("RAID-1 (mirroring)") }, { value: "erasure", label: tr("RAID-5/6 (erasure coding)") }]} />}</Field>
            <Field label={tr("Disk stripes per object")} hint={tr("1–12")}>{(id) => <Input id={id} value={String(cur.stripe_width)} onChange={(e) => set({ stripe_width: Number(e.target.value) || 0 })} inputMode="numeric" />}</Field>
            <Field label={tr("Object space reservation (%)")} hint={tr("0 = thin")}>{(id) => <Input id={id} value={String(cur.space_reservation)} onChange={(e) => set({ space_reservation: Number(e.target.value) })} inputMode="numeric" />}</Field>
          </div>
          {cur.raid === "erasure" && ftt !== 1 && ftt !== 2 && <p className="text-xs text-led-red">{tr("Erasure coding tolerates 1 failure (RAID-5, 4+ hosts) or 2 (RAID-6, 6+ hosts).")}</p>}
          <Switch checked={cur.force_provisioning} onChange={(force_provisioning) => set({ force_provisioning })} label={tr("Force provisioning (create VMs even when the policy can't be met)")} />
          <p className="text-xs text-muted">{vsanWords(cur)}{editing ? ` · ${tr("VMs using it are brought into line by vSAN, which can move data.")}` : ""}</p>
        </>
      )}
    </PlatformAction>
  );
}

export function DeletePolicyDialog({ p, onClose, onDone }: { p: At<StoragePolicy>; onClose: () => void; onDone?: () => void }) {
  return (
    <PlatformAction scope="vsphere" danger onClose={onClose} onDone={onDone} title={tr("Delete {name}?", { name: p.name })} submitLabel={tr("Delete")} done={tr("{name} deleted", { name: p.name })} run={() => vim.del(p.vc, `storage-policies/${enc(p.policy)}`)}>
      <p className="text-sm">{tr("vCenter Server refuses while a VM or disk uses it.")}</p>
    </PlatformAction>
  );
}
