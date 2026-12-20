import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { type Column, DataTable } from "@/components/DataTable";
import { Picker } from "@/components/Picker";
import { Badge, Button, Card, Detail, ErrorNotice, Field, Icon, Input, Mono, PageHeader } from "@/components/ui";
import { ApiError } from "@/lib/api";
import { fmtDate } from "@/lib/format";
import { tr } from "@/lib/i18n";
import {
  type Bundle,
  type Domain,
  type EdgeCluster,
  type NetworkPool,
  type NsxCluster,
  type PoolNetwork,
  type Task,
  type Vcenter,
  inProgress,
  statusTone,
  useVcfList,
  vcf,
  words,
} from "./api";
import { VcfAction, VcfStatus } from "./common";
import { domainPath } from "./Inventory";
import { CreateEdgeClusterDialog } from "./Lifecycle";
import { useNewParam } from "@/lib/useTab";

const enc = encodeURIComponent;

function useDomainName() {
  const d = useVcfList<Domain>("domains");
  return (id?: string) => (id ? (d.data?.find((x) => x.id === id)?.name ?? id) : "—");
}

/** A workload domain's name, linked to its page. */
function DomainLink({ id, name }: { id: string; name: string }) {
  return (
    <Link to={domainPath(id)} className="text-cable hover:underline">
      {name}
    </Link>
  );
}

// ------------------------------------------------------------------ Network pools

export function NetworkPools() {
  const pools = useVcfList<NetworkPool>("network-pools");
  const [creating, setCreating] = useState(false);
  useNewParam(() => setCreating(true));
  const [deleting, setDeleting] = useState<NetworkPool | null>(null);
  const net = (p: NetworkPool, t: string) => p.networks?.find((n) => n.type === t);
  const netCell = (n?: PoolNetwork) =>
    n ? (
      <span className="truncate font-mono text-[12.5px]" title={n.ipPools?.map((r) => `${r.start} – ${r.end}`).join(", ")}>
        {n.subnet}/{maskBits(n.mask)} <span className="text-muted">VLAN {n.vlanId ?? "—"}</span>
      </span>
    ) : (
      <span className="text-muted">—</span>
    );
  const columns: Column<NetworkPool>[] = [
    { key: "name", header: tr("Name"), cell: (p) => <span className="truncate font-medium">{p.name}</span>, value: (p) => p.name },
    { key: "types", header: tr("Networks"), width: "14rem", wrap: true, cell: (p) => <span className="flex gap-1">{p.networks?.map((n) => <Badge key={n.type}>{n.type}</Badge>)}</span>, value: (p) => p.networks?.map((n) => n.type).join(" ") },
    { key: "vmotion", header: "vMotion", hideBelow: "md", cell: (p) => netCell(net(p, "VMOTION")), value: (p) => net(p, "VMOTION")?.subnet },
    { key: "vsan", header: "vSAN", hideBelow: "md", cell: (p) => netCell(net(p, "VSAN")), value: (p) => net(p, "VSAN")?.subnet },
    {
      key: "free",
      header: tr("Free IPs"),
      width: "7rem",
      hideBelow: "lg",
      cell: (p) => p.networks?.reduce((a, n) => a + (n.freeIps?.length ?? 0), 0) ?? 0,
      value: (p) => p.networks?.reduce((a, n) => a + (n.freeIps?.length ?? 0), 0) ?? 0,
    },
  ];
  return (
    <>
      <PageHeader
        title={tr("Network pools")}
        description={tr("IP ranges and VLANs for the vMotion, vSAN, NFS and iSCSI networks of hosts. Each host is commissioned into a network pool.")}
        actions={
          <Button variant="primary" onClick={() => setCreating(true)}>
            <Icon name="plus" />
            {tr("Create network pool")}
          </Button>
        }
      />
      <ErrorNotice error={pools.error} className="mb-4" />
      <DataTable
        rows={pools.data}
        columns={columns}
        rowKey={(p) => p.id}
        loading={pools.isPending}
        tableId="vcf-network-pools"
        noun={tr("network pools")}
        rowLabel={(p) => p.name}
        empty={tr("No network pools yet.")}
        onRefresh={() => pools.refetch()}
        refreshing={pools.isFetching}
        rowActions={(p) => [{ label: tr("Delete network pool"), icon: "trash", danger: true, onSelect: () => setDeleting(p) }]}
      />
      {creating && <CreatePool onClose={() => setCreating(false)} />}
      {deleting && (
        <VcfAction
          onClose={() => setDeleting(null)}
          danger
          title={tr("Delete network pool {name}?", { name: deleting.name })}
          submitLabel={tr("Delete network pool")}
          done={tr("Network pool {name} deleted", { name: deleting.name })}
          run={() => vcf.del(`network-pools/${deleting.id}`)}
        >
          <p className="text-sm">{tr("Only a pool that no host uses can be deleted.")}</p>
        </VcfAction>
      )}
    </>
  );
}

function maskBits(mask?: string) {
  if (!mask) return "?";
  return mask.split(".").reduce((a, o) => a + (Number(o) >>> 0).toString(2).replace(/0/g, "").length, 0);
}

interface NetForm {
  type: string;
  vlanId: string;
  mtu: string;
  subnet: string;
  mask: string;
  gateway: string;
  start: string;
  end: string;
}

const NET_TYPES = [
  { value: "VMOTION", label: "vMotion" },
  { value: "VSAN", label: "vSAN" },
  { value: "NFS", label: "NFS" },
  { value: "ISCSI", label: "iSCSI" },
];

function CreatePool({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState("");
  const blank = (type: string): NetForm => ({ type, vlanId: "", mtu: "9000", subnet: "", mask: "255.255.255.0", gateway: "", start: "", end: "" });
  const [nets, setNets] = useState<NetForm[]>([blank("VMOTION"), blank("VSAN")]);
  const set = (i: number, p: Partial<NetForm>) => setNets((n) => n.map((x, j) => (j === i ? { ...x, ...p } : x)));
  const valid = name.trim() && nets.length > 0 && nets.every((n) => n.vlanId && n.subnet && n.mask && n.gateway && n.start && n.end);
  return (
    <VcfAction
      onClose={onClose}
      size="xl"
      title={tr("Create network pool")}
      submitLabel={tr("Create network pool")}
      done={tr("Network pool {name} created", { name: name.trim() })}
      canSubmit={!!valid}
      run={() =>
        vcf.post("network-pools", {
          name: name.trim(),
          networks: nets.map((n) => ({
            type: n.type,
            vlanId: Number(n.vlanId),
            mtu: Number(n.mtu),
            subnet: n.subnet.trim(),
            mask: n.mask.trim(),
            gateway: n.gateway.trim(),
            ipPools: [{ start: n.start.trim(), end: n.end.trim() }],
          })),
        })
      }
    >
      <Field label={tr("Name")}>{(id) => <Input id={id} autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="np-wld01" />}</Field>
      {nets.map((n, i) => (
        <fieldset key={i} className="space-y-3 rounded-md border border-line p-4">
          <div className="flex items-center gap-2">
            <Picker value={n.type} onChange={(type) => set(i, { type })} options={NET_TYPES.map((t) => ({ ...t, disabled: t.value !== n.type && nets.some((x) => x.type === t.value) }))} size="sm" className="w-40" aria-label={tr("Network type")} />
            <Button type="button" variant="ghost" className="ml-auto" aria-label={tr("Remove")} onClick={() => setNets((x) => x.filter((_, j) => j !== i))}>
              <Icon name="x" />
            </Button>
          </div>
          <div className="grid gap-3 sm:grid-cols-4">
            <Field label={tr("VLAN ID")}>{(id) => <Input id={id} inputMode="numeric" value={n.vlanId} onChange={(e) => set(i, { vlanId: e.target.value.replace(/\D/g, "") })} />}</Field>
            <Field label="MTU">{(id) => <Input id={id} inputMode="numeric" value={n.mtu} onChange={(e) => set(i, { mtu: e.target.value.replace(/\D/g, "") })} />}</Field>
            <Field label={tr("Subnet")}>{(id) => <Input id={id} className="font-mono" placeholder="10.0.10.0" value={n.subnet} onChange={(e) => set(i, { subnet: e.target.value })} />}</Field>
            <Field label={tr("Mask")}>{(id) => <Input id={id} className="font-mono" value={n.mask} onChange={(e) => set(i, { mask: e.target.value })} />}</Field>
            <Field label={tr("Gateway")}>{(id) => <Input id={id} className="font-mono" placeholder="10.0.10.1" value={n.gateway} onChange={(e) => set(i, { gateway: e.target.value })} />}</Field>
            <Field label={tr("Range start")}>{(id) => <Input id={id} className="font-mono" placeholder="10.0.10.10" value={n.start} onChange={(e) => set(i, { start: e.target.value })} />}</Field>
            <Field label={tr("Range end")}>{(id) => <Input id={id} className="font-mono" placeholder="10.0.10.50" value={n.end} onChange={(e) => set(i, { end: e.target.value })} />}</Field>
          </div>
        </fieldset>
      ))}
      {nets.length < NET_TYPES.length && (
        <Button type="button" variant="ghost" onClick={() => setNets((x) => [...x, blank(NET_TYPES.find((t) => !x.some((n) => n.type === t.value))!.value)])}>
          <Icon name="plus" />
          {tr("Add a network")}
        </Button>
      )}
    </VcfAction>
  );
}

// ------------------------------------------------------------------ Edge clusters

export function EdgeClusters() {
  const list = useVcfList<EdgeCluster>("edge-clusters");
  const [creating, setCreating] = useState(false);
  useNewParam(() => setCreating(true));
  const columns: Column<EdgeCluster>[] = [
    { key: "name", header: tr("Name"), cell: (e) => <span className="truncate font-medium">{e.name}</span>, value: (e) => e.name },
    { key: "nsx", header: tr("NSX Manager"), mono: true, cell: (e) => e.nsxtCluster?.vipFqdn ?? "—", value: (e) => e.nsxtCluster?.vipFqdn },
    { key: "nodes", header: tr("Edge nodes"), hideBelow: "md", cell: (e) => e.edgeNodes?.map((n) => n.hostName).join(", ") || "—", value: (e) => e.edgeNodes?.map((n) => n.hostName).join(", ") },
  ];
  return (
    <>
      <PageHeader
        title={tr("Edge clusters")}
        description={tr("NSX Edge clusters: north-south routing and network services for workload domains.")}
        actions={
          <Button variant="primary" onClick={() => setCreating(true)}>
            <Icon name="plus" />
            {tr("Create edge cluster")}
          </Button>
        }
      />
      <ErrorNotice error={list.error} className="mb-4" />
      <DataTable rows={list.data} columns={columns} rowKey={(e) => e.id} loading={list.isPending} tableId="vcf-edge-clusters" noun={tr("edge clusters")} rowLabel={(e) => e.name ?? e.id} empty={tr("No edge clusters.")} onRefresh={() => list.refetch()} refreshing={list.isFetching} />
      {creating && <CreateEdgeClusterDialog onClose={() => setCreating(false)} />}
    </>
  );
}

// ------------------------------------------------------------------ vCenter Servers, NSX Managers

export function Vcenters() {
  const list = useVcfList<Vcenter>("vcenters");
  const domain = useDomainName();
  const columns: Column<Vcenter>[] = [
    { key: "fqdn", header: tr("FQDN"), cell: (v) => <span className="truncate font-medium">{v.fqdn}</span>, value: (v) => v.fqdn },
    { key: "ip", header: tr("IP address"), width: "10rem", mono: true, cell: (v) => v.ipAddress ?? "—", value: (v) => v.ipAddress },
    { key: "domain", header: tr("Workload domain"), cell: (v) => (v.domain?.id ? <DomainLink id={v.domain.id} name={domain(v.domain.id)} /> : "—"), value: (v) => domain(v.domain?.id) },
    { key: "version", header: tr("Version"), hideBelow: "md", cell: (v) => v.version ?? "—", value: (v) => v.version },
  ];
  return (
    <>
      <PageHeader title={tr("vCenter Servers")} description={tr("One vCenter Server per workload domain.")} />
      <ErrorNotice error={list.error} className="mb-4" />
      <DataTable rows={list.data} columns={columns} rowKey={(v) => v.id} loading={list.isPending} tableId="vcf-vcenters" noun={tr("vCenter Servers")} rowLabel={(v) => v.fqdn ?? v.id} empty={tr("No vCenter Servers.")} onRefresh={() => list.refetch()} refreshing={list.isFetching} />
    </>
  );
}

export function NsxManagers() {
  const list = useVcfList<NsxCluster>("nsxt-clusters");
  const columns: Column<NsxCluster>[] = [
    { key: "vip", header: tr("Cluster FQDN"), cell: (n) => <span className="truncate font-medium">{n.vipFqdn}</span>, value: (n) => n.vipFqdn },
    { key: "status", header: tr("Status"), width: "9rem", cell: (n) => <VcfStatus status={n.status} />, value: (n) => n.status },
    {
      key: "domains",
      header: tr("Workload domains"),
      cell: (n) =>
        n.domains?.length
          ? n.domains.map((d, i) => (
              <span key={d.id}>
                {i > 0 && ", "}
                <DomainLink id={d.id} name={d.name ?? d.id} />
              </span>
            ))
          : "—",
      value: (n) => n.domains?.map((d) => d.name ?? d.id).join(", "),
    },
    { key: "nodes", header: tr("Managers"), hideBelow: "lg", cell: (n) => n.nodes?.map((x) => x.fqdn).join(", ") || "—", value: (n) => n.nodes?.map((x) => x.fqdn).join(", ") },
    { key: "version", header: tr("Version"), hideBelow: "md", cell: (n) => n.version ?? "—", value: (n) => n.version },
  ];
  return (
    <>
      <PageHeader title={tr("NSX Managers")} description={tr("NSX Manager clusters; one can serve several workload domains.")} />
      <ErrorNotice error={list.error} className="mb-4" />
      <DataTable rows={list.data} columns={columns} rowKey={(n) => n.id} loading={list.isPending} tableId="vcf-nsx" noun={tr("NSX Managers")} rowLabel={(n) => n.vipFqdn ?? n.id} empty={tr("No NSX Managers.")} onRefresh={() => list.refetch()} refreshing={list.isFetching} />
    </>
  );
}

// ------------------------------------------------------------------ Bundles

/** A bundle's page (an admin screen). */
export const bundlePath = (id: string) => `/admin/vcf/bundles/${enc(id)}`;

/** Not in SDDC Manager's storage yet, nor on its way there. */
const canDownload = (b: Bundle) => b.downloadStatus !== "SUCCESSFUL" && b.downloadStatus !== "IN_PROGRESS";

const bundleSize = (b: Bundle) => (b.sizeMB ? `${(b.sizeMB / 1024).toFixed(1)} GiB` : "—");

function DownloadBundle({ bundle, onClose }: { bundle: Bundle; onClose: () => void }) {
  return (
    <VcfAction
      onClose={onClose}
      title={tr("Download {name}?", { name: bundle.description ?? bundle.id })}
      submitLabel={tr("Download now")}
      done={tr("Download started")}
      run={() => vcf.patch(`bundles/${enc(bundle.id)}`, { bundleDownloadSpec: { downloadNow: true } })}
    >
      <p className="text-sm">{tr("The SDDC Manager downloads the bundle from the depot to its own storage.")}</p>
    </VcfAction>
  );
}

export function Bundles() {
  const navigate = useNavigate();
  const list = useVcfList<Bundle>("bundles");
  const [downloading, setDownloading] = useState<Bundle | null>(null);
  const columns: Column<Bundle>[] = [
    {
      key: "desc",
      header: tr("Bundle"),
      cell: (b) => (
        <Link to={bundlePath(b.id)} className="truncate font-medium text-cable hover:underline">
          {b.description || b.id}
        </Link>
      ),
      value: (b) => b.description || b.id,
    },
    { key: "type", header: tr("Type"), width: "10rem", cell: (b) => <Badge tone={b.type === "SDDC_MANAGER" ? "accent" : "neutral"}>{words(b.type)}</Badge>, value: (b) => b.type },
    { key: "version", header: tr("Version"), width: "11rem", cell: (b) => b.version ?? "—", value: (b) => b.version },
    { key: "released", header: tr("Released"), width: "8rem", hideBelow: "md", cell: (b) => fmtDate(b.releasedDate, false), value: (b) => b.releasedDate },
    { key: "size", header: tr("Size"), width: "7rem", hideBelow: "lg", cell: bundleSize, value: (b) => b.sizeMB },
    { key: "download", header: tr("Download"), width: "10rem", cell: (b) => <VcfStatus status={b.downloadStatus} />, value: (b) => b.downloadStatus },
  ];
  return (
    <>
      <PageHeader title={tr("Bundles")} description={tr("Upgrade and install bundles for the SDDC Manager, vCenter Server, NSX and ESXi. Download a bundle before you upgrade a domain with it.")} />
      <ErrorNotice error={list.error} className="mb-4" />
      <DataTable
        rows={list.data}
        columns={columns}
        rowKey={(b) => b.id}
        loading={list.isPending}
        tableId="vcf-bundles"
        noun={tr("bundles")}
        rowLabel={(b) => b.description ?? b.id}
        empty={tr("No bundles. Connect the SDDC Manager to the online depot, or upload bundles offline.")}
        onRefresh={() => list.refetch()}
        refreshing={list.isFetching}
        rowActions={(b) => [{ label: tr("View details"), icon: "eye", onSelect: () => navigate(bundlePath(b.id)) }, "-", canDownload(b) && { label: tr("Download now"), icon: "download", onSelect: () => setDownloading(b) }]}
      />
      {downloading && <DownloadBundle bundle={downloading} onClose={() => setDownloading(null)} />}
    </>
  );
}

type BundleComponent = NonNullable<Bundle["components"]>[number] & { n: number };

/** A bundle's page: what it is, whether SDDC Manager has it, the versions each component goes to. */
export function BundleDetail() {
  const { id = "" } = useParams();
  const bundle = useQuery({
    queryKey: ["vcf", `bundles/${id}`],
    queryFn: async () => (await vcf.get<Bundle>(`bundles/${enc(id)}`)) ?? null,
    // A download on its way: follow it.
    refetchInterval: (q) => (q.state.data?.downloadStatus === "IN_PROGRESS" ? 10_000 : false),
  });
  const [downloading, setDownloading] = useState(false);
  const b = bundle.data;
  // SDDC Manager answers 404 (or nothing) for a bundle it doesn't have.
  const gone = bundle.data === null || (bundle.error instanceof ApiError && bundle.error.status === 404);
  const components: BundleComponent[] = (b?.components ?? []).map((c, n) => ({ ...c, n }));
  const columns: Column<BundleComponent>[] = [
    { key: "type", header: tr("Type"), width: "11rem", cell: (c) => <span className="font-medium">{words(c.type)}</span>, value: (c) => words(c.type) },
    { key: "desc", header: tr("Description"), cell: (c) => c.description || "—", value: (c) => c.description },
    { key: "from", header: tr("From version"), width: "13rem", mono: true, hideBelow: "md", cell: (c) => c.fromVersion ?? "—", value: (c) => c.fromVersion },
    { key: "to", header: tr("To version"), width: "13rem", mono: true, cell: (c) => c.toVersion ?? "—", value: (c) => c.toVersion },
  ];
  return (
    <>
      <Link to="/admin/vcf/bundles" className="mb-3 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink">
        <Icon name="arrow-left" className="size-3.5" />
        {tr("Bundles")}
      </Link>
      <PageHeader
        title={b ? b.description || b.id : tr("Bundle")}
        description={
          b && (
            <span className="inline-flex flex-wrap items-center gap-2">
              <span>{words(b.type)}</span>
              {b.version && <span>· {b.version}</span>}
              <span className="inline-flex items-center gap-2">
                · {tr("Download")}
                <VcfStatus status={b.downloadStatus} />
              </span>
            </span>
          )
        }
        actions={
          b &&
          canDownload(b) && (
            <Button onClick={() => setDownloading(true)}>
              <Icon name="download" />
              {tr("Download now")}
            </Button>
          )
        }
      />
      <ErrorNotice error={gone ? null : bundle.error} className="mb-4" />
      {bundle.isPending && <p className="text-sm text-muted">{tr("Loading…")}</p>}
      {gone && <p className="text-sm text-muted">{tr("This bundle is not in SDDC Manager any more.")}</p>}
      {b && (
        <div className="space-y-6">
          <section className="grid items-start gap-6 lg:grid-cols-2">
            <Card title={tr("Details")}>
              <dl>
                <Detail label={tr("Type")}>{words(b.type)}</Detail>
                <Detail label={tr("Version")}>{b.version ?? "—"}</Detail>
                <Detail label={tr("Released")}>{fmtDate(b.releasedDate, false) ?? "—"}</Detail>
                <Detail label={tr("Size")}>{bundleSize(b)}</Detail>
                <Detail label={tr("Download")}>
                  <VcfStatus status={b.downloadStatus} />
                </Detail>
                <Detail label={tr("Cumulative")}>{b.isCumulative ? tr("Yes") : tr("No")}</Detail>
                <Detail label={tr("ID")}>
                  <Mono>{b.id}</Mono>
                </Detail>
              </dl>
            </Card>
          </section>
          <section>
            <h2 className="mb-2 text-sm font-semibold">{tr("Components ({n})", { n: components.length })}</h2>
            <DataTable
              rows={components}
              columns={columns}
              rowKey={(c) => String(c.n)}
              tableId="vcf-bundle-components"
              noun={tr("components")}
              rowLabel={(c) => words(c.type)}
              empty={tr("No components.")}
              onRefresh={() => bundle.refetch()}
              refreshing={bundle.isFetching}
            />
          </section>
        </div>
      )}
      {downloading && b && <DownloadBundle bundle={b} onClose={() => setDownloading(false)} />}
    </>
  );
}

// ------------------------------------------------------------------ Tasks

/** A task's page (an admin screen). */
export const taskPath = (id: string) => `/admin/vcf/tasks/${enc(id)}`;

/** Neither done nor failed yet (in progress, pending…). */
const running = (status?: string) => statusTone(status) === "warn";
const canRetry = (t: Task) => !!t.isRetryable || t.status === "FAILED";

/** Retry or cancel a task (the Tasks list and the task's page). */
function TaskAction({ op, task, onClose }: { op: "retry" | "cancel"; task: Task; onClose: () => void }) {
  const name = task.name ?? task.id;
  if (op === "cancel")
    return <VcfAction onClose={onClose} danger title={tr("Cancel {name}?", { name })} submitLabel={tr("Cancel task")} done={tr("Task cancelled")} run={() => vcf.del(`tasks/${enc(task.id)}`)} />;
  return (
    <VcfAction onClose={onClose} title={tr("Retry {name}?", { name })} submitLabel={tr("Retry task")} done={tr("Task restarted")} run={() => vcf.patch(`tasks/${enc(task.id)}`)}>
      <p className="text-sm">{tr("The task starts again from the step that failed.")}</p>
    </VcfAction>
  );
}

const TASK_FILTERS = [
  { value: "", label: tr("All tasks") },
  { value: "IN_PROGRESS", label: tr("In progress") },
  { value: "FAILED", label: tr("Failed") },
  { value: "SUCCESSFUL", label: tr("Successful") },
];

export function Tasks() {
  const navigate = useNavigate();
  const tasks = useVcfList<Task>("tasks", { poll: (ts) => ts.some((t) => inProgress(t.status)) });
  const [filter, setFilter] = useState("");
  const [op, setOp] = useState<{ op: "retry" | "cancel"; task: Task } | null>(null);
  const rows = (filter ? tasks.data?.filter((t) => t.status === filter) : tasks.data)?.slice().sort((a, b) => (b.creationTimestamp ?? "").localeCompare(a.creationTimestamp ?? ""));
  const columns: Column<Task>[] = [
    {
      key: "name",
      header: tr("Task"),
      cell: (t) => (
        <Link to={taskPath(t.id)} className="truncate font-medium text-cable hover:underline">
          {t.name ?? t.id}
        </Link>
      ),
      value: (t) => t.name ?? t.id,
    },
    { key: "status", header: tr("Status"), width: "9rem", cell: (t) => <VcfStatus status={t.status} />, value: (t) => t.status },
    { key: "type", header: tr("Type"), hideBelow: "lg", cell: (t) => words(t.type), value: (t) => t.type },
    { key: "created", header: tr("Started"), width: "13rem", hideBelow: "md", cell: (t) => fmtDate(t.creationTimestamp), value: (t) => t.creationTimestamp },
    { key: "completed", header: tr("Finished"), width: "13rem", hideBelow: "xl", cell: (t) => fmtDate(t.completionTimestamp) || "—", value: (t) => t.completionTimestamp },
  ];
  return (
    <>
      <PageHeader title={tr("Tasks")} description={tr("Long operations of the SDDC Manager: commissioning, domain and cluster changes, upgrades. Failed tasks can often be retried once the cause is fixed.")} />
      <ErrorNotice error={tasks.error} className="mb-4" />
      <DataTable
        rows={rows}
        columns={columns}
        rowKey={(t) => t.id}
        loading={tasks.isPending}
        tableId="vcf-tasks"
        noun={tr("tasks")}
        rowLabel={(t) => t.name ?? t.id}
        empty={tr("No tasks.")}
        onRefresh={() => tasks.refetch()}
        refreshing={tasks.isFetching}
        toolbar={<Picker value={filter} onChange={setFilter} options={TASK_FILTERS} size="sm" aria-label={tr("Status")} className="w-40" />}
        rowActions={(t) => [
          { label: tr("View details"), icon: "eye", onSelect: () => navigate(taskPath(t.id)) },
          "-",
          canRetry(t) && { label: tr("Retry task"), icon: "refresh", onSelect: () => setOp({ op: "retry", task: t }) },
          t.isCancellable && "-",
          t.isCancellable && { label: tr("Cancel task"), icon: "x", danger: true, onSelect: () => setOp({ op: "cancel", task: t }) },
        ]}
      />
      {op && <TaskAction op={op.op} task={op.task} onClose={() => setOp(null)} />}
    </>
  );
}

type SubTask = NonNullable<Task["subTasks"]>[number] & { n: number };

/** A task's page: its details and errors, and its subtasks, followed while the task runs. */
export function TaskDetail() {
  const { id = "" } = useParams();
  const task = useQuery({
    queryKey: ["vcf", `tasks/${id}`],
    queryFn: async () => (await vcf.get<Task>(`tasks/${enc(id)}`)) ?? null,
    refetchInterval: (q) => (running(q.state.data?.status) ? 5000 : false),
  });
  const domains = useVcfList<Domain>("domains");
  const [op, setOp] = useState<"retry" | "cancel" | null>(null);
  const t = task.data;
  // SDDC Manager answers 404 (or nothing) for a task it doesn't have.
  const gone = task.data === null || (task.error instanceof ApiError && task.error.status === 404);
  const subtasks: SubTask[] = (t?.subTasks ?? []).map((s, i) => ({ ...s, n: i + 1 }));
  const isDomain = (id?: string) => !!id && !!domains.data?.some((d) => d.id === id);
  const columns: Column<SubTask>[] = [
    { key: "n", header: "#", width: "4rem", className: "tabular-nums", cell: (s) => s.n, value: (s) => s.n },
    { key: "name", header: tr("Name"), cell: (s) => <span className="font-medium">{s.name ?? "—"}</span>, value: (s) => s.name },
    { key: "desc", header: tr("Description"), hideBelow: "md", cell: (s) => s.description || "—", value: (s) => s.description },
    { key: "status", header: tr("Status"), width: "9rem", cell: (s) => <VcfStatus status={s.status} />, value: (s) => s.status },
  ];
  return (
    <>
      <Link to="/admin/vcf/tasks" className="mb-3 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink">
        <Icon name="arrow-left" className="size-3.5" />
        {tr("Tasks")}
      </Link>
      <PageHeader
        title={t ? (t.name ?? t.id) : tr("Task")}
        description={
          t && (
            <span className="inline-flex flex-wrap items-center gap-2">
              <VcfStatus status={t.status} />
              {t.type && <span>· {words(t.type)}</span>}
            </span>
          )
        }
        actions={
          t &&
          (canRetry(t) || t.isCancellable) && (
            <>
              {canRetry(t) && (
                <Button onClick={() => setOp("retry")}>
                  <Icon name="refresh" />
                  {tr("Retry task")}
                </Button>
              )}
              {t.isCancellable && (
                <Button onClick={() => setOp("cancel")} className="text-led-red">
                  <Icon name="x" />
                  {tr("Cancel task")}
                </Button>
              )}
            </>
          )
        }
      />
      <ErrorNotice error={gone ? null : task.error} className="mb-4" />
      {task.isPending && <p className="text-sm text-muted">{tr("Loading…")}</p>}
      {gone && <p className="text-sm text-muted">{tr("This task is not in SDDC Manager any more.")}</p>}
      {t && (
        <div className="space-y-6">
          <section className="grid items-start gap-6 lg:grid-cols-2">
            <Card title={tr("Details")}>
              <dl>
                <Detail label={tr("Status")}>
                  <VcfStatus status={t.status} />
                </Detail>
                <Detail label={tr("Type")}>{words(t.type)}</Detail>
                <Detail label={tr("Started")}>{fmtDate(t.creationTimestamp) ?? "—"}</Detail>
                <Detail label={tr("Finished")}>{fmtDate(t.completionTimestamp) ?? "—"}</Detail>
                <Detail label={tr("Resources")} wrap>
                  {t.resources?.length
                    ? t.resources.map((r, i) => (
                        <span key={i}>
                          {i > 0 && ", "}
                          {r.resourceId && isDomain(r.resourceId) ? <DomainLink id={r.resourceId} name={r.name ?? r.resourceId} /> : (r.name ?? r.resourceId)}
                        </span>
                      ))
                    : "—"}
                </Detail>
                <Detail label={tr("ID")}>
                  <Mono>{t.id}</Mono>
                </Detail>
              </dl>
            </Card>
            {!!t.errors?.length && (
              <Card title={tr("Errors ({n})", { n: t.errors.length })}>
                {/* Error codes are long words: let them wrap. */}
                <div className="space-y-2 wrap-anywhere">
                  {t.errors.map((e, i) => (
                    <ErrorNotice key={i} error={e.message && e.errorCode ? `${e.message} (${e.errorCode})` : (e.message ?? e.errorCode)} />
                  ))}
                </div>
              </Card>
            )}
          </section>
          <section>
            <h2 className="mb-2 text-sm font-semibold">{tr("Subtasks ({n})", { n: subtasks.length })}</h2>
            <DataTable
              rows={subtasks}
              columns={columns}
              rowKey={(s) => String(s.n)}
              tableId="vcf-task-subtasks"
              noun={tr("subtasks")}
              rowLabel={(s) => s.name ?? String(s.n)}
              empty={tr("No subtasks.")}
              onRefresh={() => task.refetch()}
              refreshing={task.isFetching}
            />
          </section>
        </div>
      )}
      {op && t && <TaskAction op={op} task={t} onClose={() => setOp(null)} />}
    </>
  );
}
