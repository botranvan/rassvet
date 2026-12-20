import { useState } from "react";
import {
  ActionDialog,
  Button,
  type Column,
  DataTable,
  ErrorNotice,
  type ExtensionUi,
  Field,
  Icon,
  Input,
  PageHeader,
  Picker,
  type Status,
  StatusDot,
  api,
  tr,
  useQuery,
  useNewParam,
  useQueryClient,
} from "@rassvet/sdk";

/** Answers of `/api/ext/vks/*`: every vCenter's list merged, `vc` added to each item. */
interface Merged<T> {
  items: (T & { vc: string })[];
  errors: string[];
}

/** `GET /api/vcenter/namespace-management/clusters` item (vSphere Automation REST). */
interface Supervisor {
  cluster: string;
  cluster_name?: string;
  config_status?: string;
  kubernetes_status?: string;
}

/** `GET /api/vcenter/namespaces/instances` item. */
interface Namespace {
  namespace: string;
  cluster?: string;
  config_status?: string;
  description?: string;
}

function useMerged<T>(what: "supervisors" | "namespaces") {
  return useQuery({
    queryKey: ["ext", "vks", what],
    queryFn: () => api.get<Merged<T>>(`/ext/vks/${what}`),
    // Refreshed while a supervisor or namespace is being configured or removed.
    refetchInterval: (q) => (q.state.data?.items.some((x) => busy((x as { config_status?: string }).config_status)) ? 4000 : false),
  });
}

function busy(s?: string) {
  return ["CONFIGURING", "REMOVING"].includes((s ?? "").toUpperCase());
}

function tone(s?: string): Status {
  switch (s) {
    case "RUNNING":
    case "READY":
      return "ok";
    case "ERROR":
      return "error";
    case undefined:
    case "":
      return "off";
    default:
      return "warn";
  }
}

const word = (s?: string) => (s ? s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, " ") : "—");

function Supervisors() {
  const q = useMerged<Supervisor>("supervisors");
  const columns: Column<Supervisor & { vc: string }>[] = [
    { key: "name", header: tr("Cluster"), cell: (s) => <span className="truncate font-medium">{s.cluster_name ?? s.cluster}</span>, value: (s) => s.cluster_name ?? s.cluster },
    { key: "config", header: tr("Configuration"), width: "11rem", cell: (s) => <StatusDot status={tone(s.config_status)} label={word(s.config_status)} />, value: (s) => s.config_status },
    { key: "k8s", header: tr("Kubernetes"), width: "10rem", cell: (s) => <StatusDot status={tone(s.kubernetes_status)} label={word(s.kubernetes_status)} />, value: (s) => s.kubernetes_status },
    { key: "id", header: tr("ID"), width: "10rem", hideBelow: "lg", mono: true, cell: (s) => s.cluster, value: (s) => s.cluster },
  ];
  return (
    <>
      <PageHeader title={tr("Supervisors")} description={tr("vSphere clusters with Workload Management enabled (vSphere Kubernetes Service).")} />
      <ErrorNotice error={q.error ?? (q.data?.errors.length ? q.data.errors.join(" · ") : null)} className="mb-4" />
      <DataTable
        rows={q.data?.items}
        columns={columns}
        rowKey={(s) => `${s.vc}/${s.cluster}`}
        loading={q.isPending}
        tableId="vks-supervisors"
        noun={tr("supervisors")}
        rowLabel={(s) => s.cluster_name ?? s.cluster}
        empty={tr("No Supervisor: Workload Management is not enabled on these vCenter Servers.")}
        onRefresh={() => q.refetch()}
        refreshing={q.isFetching}
      />
    </>
  );
}

type Ns = Namespace & { vc: string };

const NAME = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

function Namespaces() {
  const q = useMerged<Namespace>("namespaces");
  const sups = useMerged<Supervisor>("supervisors");
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: ["ext", "vks"] });
  const [creating, setCreating] = useState(false);
  useNewParam(() => setCreating(true));
  const [deleting, setDeleting] = useState<Ns | null>(null);
  const columns: Column<Ns>[] = [
    { key: "name", header: tr("Namespace"), cell: (n) => <span className="truncate font-medium">{n.namespace}</span>, value: (n) => n.namespace },
    { key: "status", header: tr("Status"), width: "10rem", cell: (n) => <StatusDot status={tone(n.config_status)} label={word(n.config_status)} />, value: (n) => n.config_status },
    { key: "cluster", header: tr("Supervisor"), width: "10rem", hideBelow: "md", mono: true, cell: (n) => n.cluster ?? "—", value: (n) => n.cluster },
    { key: "desc", header: tr("Description"), hideBelow: "lg", cell: (n) => n.description || "—", value: (n) => n.description },
  ];
  return (
    <>
      <PageHeader
        title={tr("vSphere Namespaces")}
        description={tr("Namespaces of the Supervisors: where VKS clusters and vSphere Pods run.")}
        actions={
          <Button variant="primary" onClick={() => setCreating(true)} disabled={!sups.data?.items.length}>
            <Icon name="plus" />
            {tr("Create namespace")}
          </Button>
        }
      />
      <ErrorNotice error={q.error ?? (q.data?.errors.length ? q.data.errors.join(" · ") : null)} className="mb-4" />
      <DataTable
        rows={q.data?.items}
        columns={columns}
        rowKey={(n) => `${n.vc}/${n.namespace}`}
        loading={q.isPending}
        tableId="vks-namespaces"
        noun={tr("namespaces")}
        rowLabel={(n) => n.namespace}
        empty={tr("No vSphere Namespaces.")}
        onRefresh={() => q.refetch()}
        refreshing={q.isFetching}
        rowActions={(n) => [{ label: tr("Delete namespace"), icon: "trash", danger: true, onSelect: () => setDeleting(n) }]}
      />
      {creating && <CreateNamespace supervisors={sups.data?.items ?? []} onClose={() => setCreating(false)} onDone={refresh} />}
      {deleting && (
        <ActionDialog
          danger
          onClose={() => setDeleting(null)}
          title={tr("Delete {name}?", { name: deleting.namespace })}
          submitLabel={tr("Delete namespace")}
          done={tr("{name} deleted", { name: deleting.namespace })}
          onDone={refresh}
          run={() => api.del(`/ext/vks/namespaces/${encodeURIComponent(deleting.vc)}/${encodeURIComponent(deleting.namespace)}`)}
        >
          <p className="text-sm">{tr("Everything in the namespace is deleted with it: VKS clusters, vSphere Pods, VMs and volumes.")}</p>
        </ActionDialog>
      )}
    </>
  );
}

function CreateNamespace({ supervisors, onClose, onDone }: { supervisors: (Supervisor & { vc: string })[]; onClose: () => void; onDone: () => void }) {
  const key = (s: Supervisor & { vc: string }) => `${s.vc}|${s.cluster}`;
  const [sup, setSup] = useState(supervisors[0] ? key(supervisors[0]) : "");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const picked = supervisors.find((s) => key(s) === sup);
  const valid = !!picked && NAME.test(name);
  return (
    <ActionDialog
      onClose={onClose}
      title={tr("Create vSphere Namespace")}
      submitLabel={tr("Create namespace")}
      done={tr("{name} created", { name })}
      canSubmit={valid}
      onDone={onDone}
      run={() => api.post("/ext/vks/namespaces", { vc: picked!.vc, cluster: picked!.cluster, namespace: name, description })}
    >
      <div className="space-y-4">
        <Field label={tr("Supervisor")}>
          {(id) => (
            <Picker
              id={id}
              value={sup}
              onChange={setSup}
              options={supervisors.map((s) => ({ value: key(s), label: s.cluster_name ?? s.cluster }))}
              aria-label={tr("Supervisor")}
            />
          )}
        </Field>
        <Field label={tr("Name")} hint={tr("Lowercase letters, digits and hyphens; at most 63.")}>
          {(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value.trim())} placeholder="team-a" autoFocus />}
        </Field>
        <Field label={tr("Description")}>
          {(id) => <Input id={id} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={1024} />}
        </Field>
      </div>
    </ActionDialog>
  );
}

const ui: ExtensionUi = {
  routes: [
    { path: "supervisors", component: Supervisors },
    { path: "namespaces", component: Namespaces },
  ],
  palette: {
    keywords: "kubernetes tanzu supervisor namespace k8s",
    actions: [{ id: "new-namespace", label: tr("Create namespace"), icon: "plus", path: "namespaces?new=1", keywords: "kubernetes supervisor vks" }],
    resources: [
      {
        kind: tr("Namespace"),
        aliases: ["namespace", "ns"],
        icon: "box",
        list: async () => (await api.get<Merged<Namespace>>("/ext/vks/namespaces")).items,
        id: (n: Namespace & { vc: string }) => `${n.vc}/${n.namespace}`,
        name: (n: Namespace & { vc: string }) => n.namespace,
        path: (n: Namespace & { vc: string }, c) => `${c.base}/namespaces?find=${encodeURIComponent(n.namespace)}`,
      },
    ],
  },
};

export default ui;
