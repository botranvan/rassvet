import {
  type Column,
  DataTable,
  ErrorNotice,
  type ExtensionUi,
  PageHeader,
  type Status,
  StatusDot,
  api,
  tr,
  useQuery,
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
    refetchInterval: 60_000,
  });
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
      <PageHeader title={tr("Supervisors")} description={tr("vSphere clusters with Workload Management enabled (vSphere Kubernetes Service). Read-only.")} />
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

function Namespaces() {
  const q = useMerged<Namespace>("namespaces");
  const columns: Column<Namespace & { vc: string }>[] = [
    { key: "name", header: tr("Namespace"), cell: (n) => <span className="truncate font-medium">{n.namespace}</span>, value: (n) => n.namespace },
    { key: "status", header: tr("Status"), width: "10rem", cell: (n) => <StatusDot status={tone(n.config_status)} label={word(n.config_status)} />, value: (n) => n.config_status },
    { key: "cluster", header: tr("Supervisor"), width: "10rem", hideBelow: "md", mono: true, cell: (n) => n.cluster ?? "—", value: (n) => n.cluster },
    { key: "desc", header: tr("Description"), hideBelow: "lg", cell: (n) => n.description || "—", value: (n) => n.description },
  ];
  return (
    <>
      <PageHeader title={tr("vSphere Namespaces")} description={tr("Namespaces of the Supervisors: where VKS clusters and vSphere Pods run. Read-only.")} />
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
      />
    </>
  );
}

const ui: ExtensionUi = {
  routes: [
    { path: "supervisors", component: Supervisors },
    { path: "namespaces", component: Namespaces },
  ],
};

export default ui;
