import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { type Column, DataTable } from "@/components/DataTable";
import type { MenuEntry } from "@/components/Menu";
import { Picker } from "@/components/Picker";
import { Badge, Button, Card, Detail, ErrorNotice, Field, Icon, Input, Mono, PageHeader, Tabs } from "@/components/ui";
import { ApiError } from "@/lib/api";
import { tr } from "@/lib/i18n";
import { useTab, useNewParam } from "@/lib/useTab";
import { cn } from "@/lib/utils";
import { type Cluster, type Domain, type Host, type NetworkPool, pct, useVcfList, vcf, words } from "./api";
import { Usage, VcfAction, VcfStatus, mbOf, mbText } from "./common";
import { AddHostsDialog, CreateClusterDialog, CreateDomainDialog, DeleteClusterDialog, RemoveHostsDialog, RenameClusterDialog } from "./Lifecycle";

const enc = encodeURIComponent;

/** A workload domain's page (an admin screen, like every VCF screen). */
export const domainPath = (id: string) => `/admin/vcf/domains/${enc(id)}`;

/** id → name lookups for references (`{"id": …}`) in other lists. */
function useNames() {
  const domains = useVcfList<Domain>("domains");
  const clusters = useVcfList<Cluster>("clusters");
  return useMemo(() => {
    const d = new Map((domains.data ?? []).map((x) => [x.id, x.name]));
    const c = new Map((clusters.data ?? []).map((x) => [x.id, x.name]));
    return { domain: (id?: string) => (id ? (d.get(id) ?? id) : "—"), cluster: (id?: string) => (id ? (c.get(id) ?? id) : "—") };
  }, [domains.data, clusters.data]);
}

// ------------------------------------------------------------------ Workload domains

export function Domains() {
  const navigate = useNavigate();
  const domains = useVcfList<Domain>("domains");
  const [deleting, setDeleting] = useState<Domain | null>(null);
  const [creating, setCreating] = useState(false);
  useNewParam(() => setCreating(true));

  const columns: Column<Domain>[] = [
    {
      key: "name",
      header: tr("Name"),
      cell: (d) => (
        <Link to={domainPath(d.id)} className="truncate font-medium text-cable hover:underline">
          {d.name}
        </Link>
      ),
      value: (d) => d.name,
    },
    { key: "type", header: tr("Type"), width: "9rem", cell: (d) => <Badge tone={d.type === "MANAGEMENT" ? "accent" : "neutral"}>{words(d.type)}</Badge>, value: (d) => d.type },
    { key: "status", header: tr("Status"), width: "9rem", cell: (d) => <VcfStatus status={d.status} />, value: (d) => d.status },
    { key: "clusters", header: tr("Clusters"), width: "6rem", cell: (d) => d.clusters?.length ?? 0, value: (d) => d.clusters?.length ?? 0 },
    { key: "vcenter", header: tr("vCenter Server"), hideBelow: "md", mono: true, cell: (d) => d.vcenters?.[0]?.fqdn ?? "—", value: (d) => d.vcenters?.[0]?.fqdn },
    { key: "nsx", header: tr("NSX Manager"), hideBelow: "lg", mono: true, cell: (d) => d.nsxtCluster?.vipFqdn ?? "—", value: (d) => d.nsxtCluster?.vipFqdn },
    { key: "sso", header: tr("SSO domain"), hideBelow: "xl", cell: (d) => d.ssoName ?? "—", value: (d) => d.ssoName },
  ];

  return (
    <>
      <PageHeader
        title={tr("Workload domains")}
        description={tr("The management domain runs the SDDC Manager, its vCenter Server and NSX; VI workload domains run your workloads, each with its own vCenter Server.")}
        actions={
          <Button variant="primary" onClick={() => setCreating(true)}>
            <Icon name="plus" />
            {tr("Create workload domain")}
          </Button>
        }
      />
      <ErrorNotice error={domains.error} className="mb-4" />
      <DataTable
        rows={domains.data}
        columns={columns}
        rowKey={(d) => d.id}
        loading={domains.isPending}
        tableId="vcf-domains"
        noun={tr("workload domains")}
        rowLabel={(d) => d.name}
        empty={tr("No workload domains.")}
        onRefresh={() => domains.refetch()}
        refreshing={domains.isFetching}
        rowActions={(d) => [
          { label: tr("View details"), icon: "eye", onSelect: () => navigate(domainPath(d.id)) },
          d.type !== "MANAGEMENT" && "-",
          d.type !== "MANAGEMENT" && { label: tr("Delete workload domain"), icon: "trash", danger: true, onSelect: () => setDeleting(d) },
        ]}
      />
      {deleting && <DeleteDomain domain={deleting} onClose={() => setDeleting(null)} />}
      {creating && <CreateDomainDialog onClose={() => setCreating(false)} />}
    </>
  );
}

const DOMAIN_TABS = ["overview", "clusters"] as const;

const sum = (hosts: Host[], f: (h: Host) => number | undefined) => hosts.reduce((a, h) => a + (f(h) ?? 0), 0);

/** A workload domain's page: its details, the capacity of its hosts, its clusters. */
export function DomainDetail() {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const domain = useQuery({ queryKey: ["vcf", `domains/${id}`], queryFn: async () => (await vcf.get<Domain>(`domains/${enc(id)}`)) ?? null });
  const clusters = useVcfList<Cluster>("clusters");
  const hosts = useVcfList<Host>("hosts");
  const actions = useClusterActions();
  const [tab, setTab] = useTab(DOMAIN_TABS, "overview");
  const [deleting, setDeleting] = useState(false);
  const d = domain.data;
  // SDDC Manager answers 404 (or nothing) for a domain it doesn't have.
  const gone = domain.data === null || (domain.error instanceof ApiError && domain.error.status === 404);
  const mine = clusters.data?.filter((c) => c.domain?.id === id || d?.clusters?.some((r) => r.id === c.id));
  const own = (hosts.data ?? []).filter((h) => h.domain?.id === id);
  const cpu = { total: sum(own, (h) => h.cpu?.frequencyMHz), used: sum(own, (h) => h.cpu?.usedFrequencyMHz), cores: sum(own, (h) => h.cpu?.cores) };
  const memory = { totalCapacityMB: sum(own, (h) => h.memory?.totalCapacityMB), usedCapacityMB: sum(own, (h) => h.memory?.usedCapacityMB) };
  const storage = { totalCapacityMB: sum(own, (h) => h.storage?.totalCapacityMB), usedCapacityMB: sum(own, (h) => h.storage?.usedCapacityMB) };
  const kind = (t?: string) => (t === "MANAGEMENT" ? tr("Management domain") : t === "VI" ? tr("VI workload domain") : words(t));
  return (
    <>
      <Link to="/admin/vcf/domains" className="mb-3 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink">
        <Icon name="arrow-left" className="size-3.5" />
        {tr("Workload domains")}
      </Link>
      <PageHeader
        title={d?.name ?? tr("Workload domain")}
        description={
          d && (
            <span className="inline-flex flex-wrap items-center gap-2">
              <VcfStatus status={d.status} />
              <span>· {kind(d.type)}</span>
            </span>
          )
        }
        actions={
          d &&
          d.type !== "MANAGEMENT" && (
            <Button variant="danger" onClick={() => setDeleting(true)}>
              <Icon name="trash" />
              {tr("Delete")}
            </Button>
          )
        }
      />
      <ErrorNotice error={gone ? null : domain.error} className="mb-4" />
      {domain.isPending && <p className="text-sm text-muted">{tr("Loading…")}</p>}
      {gone && <p className="text-sm text-muted">{tr("This workload domain is not in SDDC Manager any more.")}</p>}
      {d && (
        <>
          <Tabs
            value={tab}
            onChange={setTab}
            className="mb-5"
            tabs={[
              { id: "overview", label: tr("Overview") },
              { id: "clusters", label: tr("Clusters ({n})", { n: mine?.length ?? d.clusters?.length ?? 0 }) },
            ]}
          />
          {tab === "overview" && (
            <section className="grid items-start gap-6 lg:grid-cols-2">
              <Card title={tr("Details")}>
                <dl>
                  <Detail label={tr("Name")}>{d.name}</Detail>
                  <Detail label={tr("Type")}>{kind(d.type)}</Detail>
                  <Detail label={tr("Status")}>
                    <VcfStatus status={d.status} />
                  </Detail>
                  <Detail label={tr("vCenter Server")}>{d.vcenters?.map((v) => v.fqdn ?? v.id).join(", ") || "—"}</Detail>
                  <Detail label={tr("NSX Manager")}>{d.nsxtCluster?.vipFqdn ?? "—"}</Detail>
                  <Detail label={tr("SSO domain")}>{d.ssoName ?? "—"}</Detail>
                  <Detail label={tr("ID")}>
                    <Mono>{d.id}</Mono>
                  </Detail>
                </dl>
              </Card>
              <Card title={tr("Capacity")}>
                <ErrorNotice error={hosts.error} className="mb-3" />
                {hosts.isPending ? (
                  <p className="text-sm text-muted">{tr("Loading…")}</p>
                ) : (
                  <dl>
                    <Detail label={tr("Hosts")}>{own.length}</Detail>
                    <Detail label={tr("CPU")}>
                      <Usage pct={cpu.total ? Math.round((cpu.used / cpu.total) * 100) : null} text={tr("{n} cores", { n: cpu.cores })} />
                    </Detail>
                    <Detail label={tr("Memory")}>
                      <Usage pct={pct(memory)} text={mbText(memory.usedCapacityMB, memory.totalCapacityMB)} />
                    </Detail>
                    <Detail label={tr("Storage")}>
                      <Usage pct={pct(storage)} text={mbText(storage.usedCapacityMB, storage.totalCapacityMB)} />
                    </Detail>
                  </dl>
                )}
              </Card>
            </section>
          )}
          {tab === "clusters" && (
            <>
              <ErrorNotice error={clusters.error} className="mb-4" />
              <DataTable
                rows={mine}
                columns={clusterColumns()}
                rowKey={(c) => c.id}
                loading={clusters.isPending}
                tableId="vcf-domain-clusters"
                noun={tr("clusters")}
                rowLabel={(c) => c.name}
                empty={tr("No clusters.")}
                onRefresh={() => clusters.refetch()}
                refreshing={clusters.isFetching}
                rowActions={actions.menu}
              />
            </>
          )}
        </>
      )}
      {actions.dialogs}
      {deleting && d && <DeleteDomain domain={d} onClose={() => setDeleting(false)} onDone={() => navigate("/admin/vcf/domains")} />}
    </>
  );
}

function DeleteDomain({ domain, onClose, onDone }: { domain: Domain; onClose: () => void; onDone?: () => void }) {
  const [confirm, setConfirm] = useState("");
  return (
    <VcfAction
      onClose={onClose}
      onDone={onDone}
      danger
      title={tr("Delete workload domain {name}?", { name: domain.name })}
      submitLabel={tr("Delete workload domain")}
      done={tr("Deleting workload domain {name}: follow it in Tasks", { name: domain.name })}
      canSubmit={confirm === domain.name}
      run={async () => {
        await vcf.patch(`domains/${domain.id}`, { markForDeletion: true });
        return vcf.del(`domains/${domain.id}`);
      }}
    >
      <p className="text-sm">
        {tr("Its clusters, vCenter Server and virtual machines are removed and its hosts go back to the free pool, where they must be decommissioned and re-imaged before reuse.")}
      </p>
      <Field label={tr("Type {name} to confirm", { name: domain.name })}>
        {(id) => <Input id={id} value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="off" />}
      </Field>
    </VcfAction>
  );
}

// ------------------------------------------------------------------ Clusters

/** Columns of a list of clusters; `domain` adds the workload domain's (the Clusters page). */
function clusterColumns(domain?: Column<Cluster>): Column<Cluster>[] {
  return [
    { key: "name", header: tr("Name"), cell: (c) => <span className="truncate font-medium">{c.name}</span>, value: (c) => c.name },
    ...(domain ? [domain] : []),
    { key: "status", header: tr("Status"), width: "9rem", cell: (c) => <VcfStatus status={c.status} />, value: (c) => c.status },
    { key: "hosts", header: tr("Hosts"), width: "6rem", cell: (c) => c.hosts?.length ?? 0, value: (c) => c.hosts?.length ?? 0 },
    { key: "datastore", header: tr("Primary datastore"), hideBelow: "md", cell: (c) => c.primaryDatastoreName ?? "—", value: (c) => c.primaryDatastoreName },
    { key: "storage", header: tr("Storage type"), width: "10rem", hideBelow: "lg", cell: (c) => storageLabel(c.primaryDatastoreType), value: (c) => storageLabel(c.primaryDatastoreType) },
    { key: "stretched", header: tr("Stretched"), width: "7rem", hideBelow: "lg", cell: (c) => (c.isStretched ? tr("Yes") : tr("No")), value: (c) => (c.isStretched ? 1 : 0) },
  ];
}

type ClusterOp = { kind: "add" | "remove" | "rename" | "delete"; c: Cluster };

/** A cluster's ⋮ actions and their dialogs (the Clusters page, a workload domain's Clusters tab). */
function useClusterActions() {
  const [op, setOp] = useState<ClusterOp | null>(null);
  const close = () => setOp(null);
  const menu = (c: Cluster): MenuEntry[] => [
    { label: tr("Add hosts"), icon: "plus", onSelect: () => setOp({ kind: "add", c }) },
    { label: tr("Remove hosts"), icon: "minus", onSelect: () => setOp({ kind: "remove", c }) },
    { label: tr("Rename"), icon: "pencil", onSelect: () => setOp({ kind: "rename", c }) },
    "-",
    { label: tr("Delete cluster"), icon: "trash", danger: true, onSelect: () => setOp({ kind: "delete", c }) },
  ];
  const dialogs = (
    <>
      {op?.kind === "add" && <AddHostsDialog cluster={op.c} onClose={close} />}
      {op?.kind === "remove" && <RemoveHostsDialog cluster={op.c} onClose={close} />}
      {op?.kind === "rename" && <RenameClusterDialog cluster={op.c} onClose={close} />}
      {op?.kind === "delete" && <DeleteClusterDialog cluster={op.c} onClose={close} />}
    </>
  );
  return { menu, dialogs };
}

export function Clusters() {
  const clusters = useVcfList<Cluster>("clusters");
  const names = useNames();
  const actions = useClusterActions();
  const [creating, setCreating] = useState(false);
  useNewParam(() => setCreating(true));
  const columns = clusterColumns({
    key: "domain",
    header: tr("Workload domain"),
    cell: (c) =>
      c.domain?.id ? (
        <Link to={domainPath(c.domain.id)} className="text-cable hover:underline">
          {names.domain(c.domain.id)}
        </Link>
      ) : (
        "—"
      ),
    value: (c) => names.domain(c.domain?.id),
  });
  return (
    <>
      <PageHeader
        title={tr("Clusters")}
        description={tr("vSphere clusters of every workload domain, with the hosts and the primary datastore each one has.")}
        actions={
          <Button variant="primary" onClick={() => setCreating(true)}>
            <Icon name="plus" />
            {tr("Create cluster")}
          </Button>
        }
      />
      <ErrorNotice error={clusters.error} className="mb-4" />
      <DataTable
        rows={clusters.data}
        columns={columns}
        rowKey={(c) => c.id}
        loading={clusters.isPending}
        tableId="vcf-clusters"
        noun={tr("clusters")}
        rowLabel={(c) => c.name}
        empty={tr("No clusters.")}
        onRefresh={() => clusters.refetch()}
        refreshing={clusters.isFetching}
        rowActions={actions.menu}
      />
      {creating && <CreateClusterDialog onClose={() => setCreating(false)} />}
      {actions.dialogs}
    </>
  );
}

// ------------------------------------------------------------------ Hosts

const HOST_FILTERS = [
  { value: "", label: tr("All hosts") },
  { value: "ASSIGNED", label: tr("Assigned") },
  { value: "UNASSIGNED_USEABLE", label: tr("Free (commissioned)") },
  { value: "UNASSIGNED_UNUSEABLE", label: tr("Unusable") },
];

export function Hosts() {
  const hosts = useVcfList<Host>("hosts");
  const names = useNames();
  const [filter, setFilter] = useState("");
  const [commissioning, setCommissioning] = useState(false);
  useNewParam(() => setCommissioning(true));
  const [decommissioning, setDecommissioning] = useState<Host[] | null>(null);
  const rows = filter ? hosts.data?.filter((h) => h.status === filter) : hosts.data;
  const where = (h: Host) => (h.domain ? `${names.domain(h.domain.id)} / ${names.cluster(h.cluster?.id)}` : undefined);

  const columns: Column<Host>[] = [
    { key: "fqdn", header: tr("Host"), cell: (h) => <span className="truncate font-medium">{h.fqdn ?? h.id}</span>, value: (h) => h.fqdn },
    { key: "status", header: tr("Status"), width: "10rem", cell: (h) => <VcfStatus status={h.status} />, value: (h) => h.status },
    {
      key: "domain",
      header: tr("Domain / cluster"),
      hideBelow: "md",
      cell: (h) =>
        h.domain ? (
          <>
            <Link to={domainPath(h.domain.id)} className="text-cable hover:underline">
              {names.domain(h.domain.id)}
            </Link>
            {` / ${names.cluster(h.cluster?.id)}`}
          </>
        ) : (
          "—"
        ),
      value: where,
    },
    { key: "ip", header: tr("IP address"), width: "9rem", hideBelow: "lg", mono: true, cell: (h) => h.ipAddresses?.[0]?.ipAddress ?? "—", value: (h) => h.ipAddresses?.[0]?.ipAddress },
    { key: "version", header: tr("ESXi"), width: "7rem", hideBelow: "xl", cell: (h) => h.esxiVersion ?? "—", value: (h) => h.esxiVersion },
    {
      key: "cpu",
      header: tr("CPU"),
      width: "9rem",
      hideBelow: "lg",
      cell: (h) => <Usage pct={h.cpu?.frequencyMHz ? Math.round(((h.cpu.usedFrequencyMHz ?? 0) / h.cpu.frequencyMHz) * 100) : null} text={h.cpu?.cores ? tr("{n} cores", { n: h.cpu.cores }) : ""} />,
      wrap: true,
    },
    { key: "memory", header: tr("Memory"), width: "10rem", hideBelow: "md", cell: (h) => <Usage pct={pct(h.memory)} text={mbOf(h.memory?.totalCapacityMB)} title={mbText(h.memory?.usedCapacityMB, h.memory?.totalCapacityMB)} />, wrap: true },
    { key: "storage", header: tr("Storage"), width: "10rem", hideBelow: "2xl", cell: (h) => <Usage pct={pct(h.storage)} text={mbOf(h.storage?.totalCapacityMB)} title={mbText(h.storage?.usedCapacityMB, h.storage?.totalCapacityMB)} />, wrap: true },
    { key: "pool", header: tr("Network pool"), hideBelow: "2xl", cell: (h) => h.networkPool?.name ?? "—", value: (h) => h.networkPool?.name },
  ];

  return (
    <>
      <PageHeader
        title={tr("Hosts")}
        description={tr("ESXi hosts known to the SDDC Manager. Commission a host to add it to the free pool; decommission free hosts to remove them.")}
        actions={
          <Button variant="primary" onClick={() => setCommissioning(true)}>
            <Icon name="plus" />
            {tr("Commission hosts")}
          </Button>
        }
      />
      <ErrorNotice error={hosts.error} className="mb-4" />
      <DataTable
        rows={rows}
        columns={columns}
        rowKey={(h) => h.id}
        loading={hosts.isPending}
        tableId="vcf-hosts"
        noun={tr("hosts")}
        rowLabel={(h) => h.fqdn ?? h.id}
        empty={tr("No hosts.")}
        onRefresh={() => hosts.refetch()}
        refreshing={hosts.isFetching}
        toolbar={<Picker value={filter} onChange={setFilter} options={HOST_FILTERS} size="sm" aria-label={tr("Status")} className="w-48" />}
        rowActions={(h) => [
          h.status !== "ASSIGNED" && { label: tr("Decommission host"), icon: "trash", danger: true, onSelect: () => setDecommissioning([h]) },
        ]}
      />
      {commissioning && <CommissionHosts onClose={() => setCommissioning(false)} />}
      {decommissioning && <DecommissionHosts hosts={decommissioning} onClose={() => setDecommissioning(null)} />}
    </>
  );
}

const STORAGE_TYPES = [
  { value: "VSAN", label: "vSAN" },
  { value: "VSAN_ESA", label: tr("vSAN ESA") },
  { value: "NFS", label: "NFS" },
  { value: "VMFS_FC", label: tr("VMFS on Fibre Channel") },
  { value: "VVOL", label: "vVols" },
];

/** A storage type (of a host, or of a cluster's primary datastore) as people call it. */
function storageLabel(t?: string) {
  return STORAGE_TYPES.find((s) => s.value === t)?.label ?? t ?? "—";
}

interface HostRow {
  fqdn: string;
  username: string;
  password: string;
}

/** Columns of the host rows: FQDN, user name, password, remove button (headings and inputs line up, and shrink together on a narrow screen). */
const HOST_GRID = "grid grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)_2.25rem] gap-2";

function CommissionHosts({ onClose }: { onClose: () => void }) {
  const pools = useVcfList<NetworkPool>("network-pools");
  const [rows, setRows] = useState<HostRow[]>([{ fqdn: "", username: "root", password: "" }]);
  const [poolId, setPoolId] = useState("");
  const [storage, setStorage] = useState("VSAN");
  const pool = pools.data?.find((p) => p.id === poolId);
  const set = (i: number, patch: Partial<HostRow>) => setRows((r) => r.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const valid = poolId && rows.every((r) => r.fqdn.trim() && r.username.trim() && r.password);
  return (
    <VcfAction
      onClose={onClose}
      size="lg"
      title={tr("Commission hosts")}
      description={tr("The SDDC Manager checks each host (reachable, ESXi version, network pool, storage) and adds it to the free pool for new clusters and domains.")}
      submitLabel={rows.length === 1 ? tr("Commission host") : tr("Commission {n} hosts", { n: rows.length })}
      done={tr("Commissioning {n} hosts: follow it in Tasks", { n: rows.length })}
      canSubmit={!!valid}
      run={() =>
        vcf.post(
          "hosts",
          rows.map((r) => ({ fqdn: r.fqdn.trim(), username: r.username.trim(), password: r.password, networkPoolId: poolId, networkPoolName: pool?.name, storageType: storage })),
        )
      }
    >
      <ErrorNotice error={pools.error} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={tr("Network pool")}>
          {(id) => <Picker id={id} value={poolId} onChange={setPoolId} loading={pools.isPending} placeholder={tr("Choose a network pool")} options={(pools.data ?? []).map((p) => ({ value: p.id, label: p.name, description: p.networks?.map((n) => n.type).join(", ") }))} />}
        </Field>
        <Field label={tr("Storage type")}>{(id) => <Picker id={id} value={storage} onChange={setStorage} options={STORAGE_TYPES} />}</Field>
      </div>
      <div className="space-y-2">
        <p className="text-sm font-medium">{tr("Hosts")}</p>
        <div className={cn(HOST_GRID, "text-xs font-medium text-muted")}>
          <span className="truncate">{tr("Host FQDN")}</span>
          <span className="truncate">{tr("User name")}</span>
          <span className="truncate">{tr("Password")}</span>
          <span />
        </div>
        {rows.map((r, i) => (
          <div key={i} className={HOST_GRID}>
            <Input aria-label={tr("Host FQDN")} placeholder="esxi-05.example.com" value={r.fqdn} onChange={(e) => set(i, { fqdn: e.target.value })} />
            <Input aria-label={tr("User name")} value={r.username} onChange={(e) => set(i, { username: e.target.value })} />
            <Input aria-label={tr("Password")} type="password" value={r.password} onChange={(e) => set(i, { password: e.target.value })} autoComplete="new-password" />
            <Button type="button" variant="ghost" className="h-10 px-2.5" aria-label={tr("Remove")} disabled={rows.length === 1} onClick={() => setRows((x) => x.filter((_, j) => j !== i))}>
              <Icon name="x" />
            </Button>
          </div>
        ))}
        <Button type="button" variant="ghost" onClick={() => setRows((x) => [...x, { fqdn: "", username: x[x.length - 1]?.username ?? "root", password: x[x.length - 1]?.password ?? "" }])} disabled={rows.length >= 50}>
          <Icon name="plus" />
          {tr("Add a host")}
        </Button>
      </div>
    </VcfAction>
  );
}

function DecommissionHosts({ hosts, onClose }: { hosts: Host[]; onClose: () => void }) {
  return (
    <VcfAction
      onClose={onClose}
      danger
      title={hosts.length === 1 ? tr("Decommission {name}?", { name: hosts[0].fqdn ?? hosts[0].id }) : tr("Decommission {n} hosts?", { n: hosts.length })}
      submitLabel={tr("Decommission")}
      done={tr("Decommissioning: follow it in Tasks")}
      run={() => vcf.del("hosts", hosts.map((h) => ({ fqdn: h.fqdn })))}
    >
      <p className="text-sm">{tr("The host leaves the SDDC Manager inventory. To use it again, re-image it and commission it anew.")}</p>
    </VcfAction>
  );
}
