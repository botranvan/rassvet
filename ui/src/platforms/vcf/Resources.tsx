import { useState } from "react";
import { type Column, DataTable } from "@/components/DataTable";
import { Dialog } from "@/components/Dialog";
import { Picker } from "@/components/Picker";
import { Badge, Button, Detail, ErrorNotice, Field, Icon, Input, Mono, PageHeader } from "@/components/ui";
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
  useVcfList,
  vcf,
  words,
} from "./api";
import { VcfAction, VcfStatus } from "./common";
import { CreateEdgeClusterDialog } from "./Lifecycle";

function useDomainName() {
  const d = useVcfList<Domain>("domains");
  return (id?: string) => (id ? (d.data?.find((x) => x.id === id)?.name ?? id) : "—");
}

// ------------------------------------------------------------------ Network pools

export function NetworkPools() {
  const pools = useVcfList<NetworkPool>("network-pools");
  const [creating, setCreating] = useState(false);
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
      <DataTable rows={list.data} columns={columns} rowKey={(e) => e.id} loading={list.isPending} tableId="vcf-edge-clusters" noun={tr("edge clusters")} empty={tr("No edge clusters.")} onRefresh={() => list.refetch()} refreshing={list.isFetching} />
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
    { key: "domain", header: tr("Workload domain"), cell: (v) => domain(v.domain?.id), value: (v) => domain(v.domain?.id) },
    { key: "version", header: tr("Version"), hideBelow: "md", cell: (v) => v.version ?? "—", value: (v) => v.version },
  ];
  return (
    <>
      <PageHeader title={tr("vCenter Servers")} description={tr("One vCenter Server per workload domain.")} />
      <ErrorNotice error={list.error} className="mb-4" />
      <DataTable rows={list.data} columns={columns} rowKey={(v) => v.id} loading={list.isPending} tableId="vcf-vcenters" noun={tr("vCenter Servers")} empty={tr("No vCenter Servers.")} onRefresh={() => list.refetch()} refreshing={list.isFetching} />
    </>
  );
}

export function NsxManagers() {
  const list = useVcfList<NsxCluster>("nsxt-clusters");
  const columns: Column<NsxCluster>[] = [
    { key: "vip", header: tr("Cluster FQDN"), cell: (n) => <span className="truncate font-medium">{n.vipFqdn}</span>, value: (n) => n.vipFqdn },
    { key: "status", header: tr("Status"), width: "9rem", cell: (n) => <VcfStatus status={n.status} />, value: (n) => n.status },
    { key: "domains", header: tr("Workload domains"), cell: (n) => n.domains?.map((d) => d.name).join(", ") || "—", value: (n) => n.domains?.map((d) => d.name).join(", ") },
    { key: "nodes", header: tr("Managers"), hideBelow: "lg", cell: (n) => n.nodes?.map((x) => x.fqdn).join(", ") || "—", value: (n) => n.nodes?.map((x) => x.fqdn).join(", ") },
    { key: "version", header: tr("Version"), hideBelow: "md", cell: (n) => n.version ?? "—", value: (n) => n.version },
  ];
  return (
    <>
      <PageHeader title={tr("NSX Managers")} description={tr("NSX Manager clusters; one can serve several workload domains.")} />
      <ErrorNotice error={list.error} className="mb-4" />
      <DataTable rows={list.data} columns={columns} rowKey={(n) => n.id} loading={list.isPending} tableId="vcf-nsx" noun={tr("NSX Managers")} empty={tr("No NSX Managers.")} onRefresh={() => list.refetch()} refreshing={list.isFetching} />
    </>
  );
}

// ------------------------------------------------------------------ Bundles

export function Bundles() {
  const list = useVcfList<Bundle>("bundles");
  const [viewing, setViewing] = useState<Bundle | null>(null);
  const [downloading, setDownloading] = useState<Bundle | null>(null);
  const columns: Column<Bundle>[] = [
    {
      key: "desc",
      header: tr("Bundle"),
      cell: (b) => (
        <button onClick={() => setViewing(b)} className="truncate font-medium text-cable hover:underline">
          {b.description || b.id}
        </button>
      ),
      value: (b) => b.description,
    },
    { key: "type", header: tr("Type"), width: "7rem", cell: (b) => <Badge tone={b.type === "SDDC_MANAGER" ? "accent" : "neutral"}>{words(b.type)}</Badge>, value: (b) => b.type },
    { key: "version", header: tr("Version"), width: "9rem", cell: (b) => b.version ?? "—", value: (b) => b.version },
    { key: "released", header: tr("Released"), width: "8rem", hideBelow: "md", cell: (b) => fmtDate(b.releasedDate, false), value: (b) => b.releasedDate },
    { key: "size", header: tr("Size"), width: "7rem", hideBelow: "lg", cell: (b) => (b.sizeMB ? `${(b.sizeMB / 1024).toFixed(1)} GiB` : "—"), value: (b) => b.sizeMB },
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
        rowActions={(b) => [
          { label: tr("View details"), icon: "eye", onSelect: () => setViewing(b) },
          b.downloadStatus !== "SUCCESSFUL" && b.downloadStatus !== "IN_PROGRESS" && { label: tr("Download now"), icon: "download", onSelect: () => setDownloading(b) },
        ]}
      />
      {viewing && (
        <Dialog open onClose={() => setViewing(null)} size="lg" title={viewing.description ?? viewing.id} description={<Mono>{viewing.id}</Mono>}>
          <dl>
            <Detail label={tr("Type")}>{words(viewing.type)}</Detail>
            <Detail label={tr("Version")}>{viewing.version ?? "—"}</Detail>
            <Detail label={tr("Released")}>{fmtDate(viewing.releasedDate, false)}</Detail>
            <Detail label={tr("Download")}><VcfStatus status={viewing.downloadStatus} /></Detail>
            <Detail label={tr("Cumulative")}>{viewing.isCumulative ? tr("Yes") : tr("No")}</Detail>
          </dl>
          {!!viewing.components?.length && (
            <ul className="divide-y divide-line rounded-md border border-line text-sm">
              {viewing.components.map((c, i) => (
                <li key={i} className="flex gap-3 px-4 py-2">
                  <span className="w-32 shrink-0 font-medium">{words(c.type)}</span>
                  <span className="min-w-0 flex-1 truncate text-muted">{c.description}</span>
                  <span className="shrink-0 font-mono text-[12.5px]">{c.fromVersion ? `${c.fromVersion} → ` : ""}{c.toVersion}</span>
                </li>
              ))}
            </ul>
          )}
        </Dialog>
      )}
      {downloading && (
        <VcfAction
          onClose={() => setDownloading(null)}
          title={tr("Download {name}?", { name: downloading.description ?? downloading.id })}
          submitLabel={tr("Download now")}
          done={tr("Download started")}
          run={() => vcf.patch(`bundles/${downloading.id}`, { bundleDownloadSpec: { downloadNow: true } })}
        >
          <p className="text-sm">{tr("The SDDC Manager downloads the bundle from the depot to its own storage.")}</p>
        </VcfAction>
      )}
    </>
  );
}

// ------------------------------------------------------------------ Tasks

const TASK_FILTERS = [
  { value: "", label: tr("All tasks") },
  { value: "IN_PROGRESS", label: tr("In progress") },
  { value: "FAILED", label: tr("Failed") },
  { value: "SUCCESSFUL", label: tr("Successful") },
];

export function Tasks() {
  const tasks = useVcfList<Task>("tasks", { refetchInterval: 15000 });
  const [filter, setFilter] = useState("");
  const [viewing, setViewing] = useState<Task | null>(null);
  const [retrying, setRetrying] = useState<Task | null>(null);
  const [cancelling, setCancelling] = useState<Task | null>(null);
  const rows = (filter ? tasks.data?.filter((t) => t.status === filter) : tasks.data)?.slice().sort((a, b) => (b.creationTimestamp ?? "").localeCompare(a.creationTimestamp ?? ""));
  const columns: Column<Task>[] = [
    {
      key: "name",
      header: tr("Task"),
      cell: (t) => (
        <button onClick={() => setViewing(t)} className="truncate font-medium text-cable hover:underline">
          {t.name ?? t.id}
        </button>
      ),
      value: (t) => t.name,
    },
    { key: "status", header: tr("Status"), width: "9rem", cell: (t) => <VcfStatus status={t.status} />, value: (t) => t.status },
    { key: "type", header: tr("Type"), hideBelow: "lg", cell: (t) => words(t.type), value: (t) => t.type },
    { key: "created", header: tr("Started"), width: "11rem", hideBelow: "md", cell: (t) => fmtDate(t.creationTimestamp), value: (t) => t.creationTimestamp },
    { key: "completed", header: tr("Finished"), width: "11rem", hideBelow: "xl", cell: (t) => fmtDate(t.completionTimestamp) || "—", value: (t) => t.completionTimestamp },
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
          { label: tr("View details"), icon: "eye", onSelect: () => setViewing(t) },
          (t.isRetryable || t.status === "FAILED") && { label: tr("Retry task"), icon: "refresh", onSelect: () => setRetrying(t) },
          t.isCancellable && "-",
          t.isCancellable && { label: tr("Cancel task"), icon: "x", danger: true, onSelect: () => setCancelling(t) },
        ]}
      />
      {viewing && <TaskDialog task={viewing} onClose={() => setViewing(null)} />}
      {retrying && (
        <VcfAction onClose={() => setRetrying(null)} title={tr("Retry {name}?", { name: retrying.name ?? retrying.id })} submitLabel={tr("Retry task")} done={tr("Task restarted")} run={() => vcf.patch(`tasks/${retrying.id}`)}>
          <p className="text-sm">{tr("The task starts again from the step that failed.")}</p>
        </VcfAction>
      )}
      {cancelling && (
        <VcfAction onClose={() => setCancelling(null)} danger title={tr("Cancel {name}?", { name: cancelling.name ?? cancelling.id })} submitLabel={tr("Cancel task")} done={tr("Task cancelled")} run={() => vcf.del(`tasks/${cancelling.id}`)} />
      )}
    </>
  );
}

function TaskDialog({ task, onClose }: { task: Task; onClose: () => void }) {
  return (
    <Dialog open onClose={onClose} size="lg" title={task.name ?? task.id} description={<Mono>{task.id}</Mono>}>
      <dl>
        <Detail label={tr("Status")}><VcfStatus status={task.status} /></Detail>
        <Detail label={tr("Type")}>{words(task.type)}</Detail>
        <Detail label={tr("Started")}>{fmtDate(task.creationTimestamp)}</Detail>
        <Detail label={tr("Finished")}>{fmtDate(task.completionTimestamp) || "—"}</Detail>
        <Detail label={tr("Resources")}>{task.resources?.map((r) => r.name ?? r.resourceId).join(", ") || "—"}</Detail>
      </dl>
      {task.errors?.map((e, i) => <ErrorNotice key={i} error={e.message ?? e.errorCode} />)}
      {!!task.subTasks?.length && (
        <ol className="divide-y divide-line rounded-md border border-line text-sm">
          {task.subTasks.map((s, i) => (
            <li key={i} className="flex items-center gap-3 px-4 py-2">
              <span className="w-6 shrink-0 text-right text-muted tabular-nums">{i + 1}</span>
              <span className="min-w-0 flex-1 truncate">{s.description ?? s.name}</span>
              <span className="w-32 shrink-0">
                <VcfStatus status={s.status} />
              </span>
            </li>
          ))}
        </ol>
      )}
    </Dialog>
  );
}
