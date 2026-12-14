/**
 * vCenter inventory (read-only): clusters, ESXi hosts and resource pools of every vCenter the
 * cloud reaches (vSphere Automation REST `vcenter/cluster`, `vcenter/host`,
 * `vcenter/resource-pool`).
 */
import { useState } from "react";
import { type Column, DataTable } from "@/components/DataTable";
import { Picker } from "@/components/Picker";
import { Badge, ErrorNotice, PageHeader, type Status, StatusDot } from "@/components/ui";
import { tr } from "@/lib/i18n";
import { type At, type Cluster, type Host, useAcross } from "./api";

export interface ResourcePool {
  resource_pool: string;
  name: string;
}

function useLabel(vcenters?: { id: string; label: string }[]) {
  return (vc: string) => vcenters?.find((v) => v.id === vc)?.label ?? vc;
}

function domainColumn<T extends { vc: string }>(many: boolean, label: (vc: string) => string): Column<T>[] {
  return many ? [{ key: "domain", header: tr("Workload domain"), hideBelow: "md", cell: (r: T) => label(r.vc), value: (r: T) => label(r.vc) }] : [];
}

const on = (b?: boolean) => <Badge tone={b ? "accent" : "neutral"}>{b ? tr("On") : tr("Off")}</Badge>;

export function Clusters() {
  const list = useAcross<Cluster>("vcenter/cluster");
  const label = useLabel(list.vcenters);
  const columns: Column<At<Cluster>>[] = [
    { key: "name", header: tr("Name"), cell: (c) => <span className="truncate font-medium">{c.name}</span>, value: (c) => c.name },
    ...domainColumn<At<Cluster>>(list.many, label),
    { key: "ha", header: tr("vSphere HA"), width: "8rem", cell: (c) => on(c.ha_enabled), value: (c) => (c.ha_enabled ? 1 : 0) },
    { key: "drs", header: tr("DRS"), width: "7rem", cell: (c) => on(c.drs_enabled), value: (c) => (c.drs_enabled ? 1 : 0) },
    { key: "id", header: tr("ID"), width: "10rem", hideBelow: "lg", mono: true, cell: (c) => c.cluster, value: (c) => c.cluster },
  ];
  return (
    <>
      <PageHeader title={tr("Clusters")} description={tr("vSphere clusters of the vCenter Servers, with their high availability and load balancing settings.")} />
      <ErrorNotice error={list.error} className="mb-4" />
      <DataTable rows={list.rows} columns={columns} rowKey={(c) => `${c.vc}/${c.cluster}`} loading={list.loading} tableId="vs-clusters" noun={tr("clusters")} rowLabel={(c) => c.name} empty={tr("No clusters.")} onRefresh={list.refetch} refreshing={list.fetching} />
    </>
  );
}

const CONNECTION: Record<string, { label: string; status: Status }> = {
  CONNECTED: { label: "Connected", status: "ok" },
  DISCONNECTED: { label: "Disconnected", status: "error" },
  NOT_RESPONDING: { label: "Not responding", status: "error" },
};

const STATES = [
  { value: "", label: tr("All states") },
  { value: "CONNECTED", label: tr("Connected") },
  { value: "DISCONNECTED", label: tr("Disconnected") },
  { value: "NOT_RESPONDING", label: tr("Not responding") },
];

export function Hosts() {
  const list = useAcross<Host>("vcenter/host", { refetchInterval: 30_000 });
  const label = useLabel(list.vcenters);
  const [state, setState] = useState("");
  const rows = list.rows?.filter((h) => !state || h.connection_state === state);
  const columns: Column<At<Host>>[] = [
    { key: "name", header: tr("Host"), cell: (h) => <span className="truncate font-medium">{h.name}</span>, value: (h) => h.name },
    {
      key: "state",
      header: tr("Connection"),
      width: "10rem",
      cell: (h) => {
        const c = CONNECTION[h.connection_state ?? ""];
        return <StatusDot status={c?.status ?? "off"} label={c?.label ?? h.connection_state ?? "—"} />;
      },
      value: (h) => h.connection_state,
    },
    { key: "power", header: tr("Power"), width: "9rem", hideBelow: "sm", cell: (h) => (h.power_state ? tr(h.power_state === "POWERED_ON" ? "Powered on" : h.power_state === "STANDBY" ? "Standby" : "Powered off") : "—"), value: (h) => h.power_state },
    ...domainColumn<At<Host>>(list.many, label),
    { key: "id", header: tr("ID"), width: "8rem", hideBelow: "lg", mono: true, cell: (h) => h.host, value: (h) => h.host },
  ];
  return (
    <>
      <PageHeader title={tr("ESXi hosts")} description={tr("ESXi hosts as their vCenter Server sees them. Hosts are added and removed in vCenter (or through the SDDC Manager on VCF), not in rassvet.toml.")} />
      <ErrorNotice error={list.error} className="mb-4" />
      <DataTable
        rows={rows}
        columns={columns}
        rowKey={(h) => `${h.vc}/${h.host}`}
        loading={list.loading}
        tableId="vs-hosts"
        noun={tr("hosts")}
        rowLabel={(h) => h.name}
        empty={tr("No hosts.")}
        onRefresh={list.refetch}
        refreshing={list.fetching}
        toolbar={<Picker value={state} onChange={setState} options={STATES} size="sm" aria-label={tr("Connection")} className="w-44" />}
      />
    </>
  );
}

export function ResourcePools() {
  const list = useAcross<ResourcePool>("vcenter/resource-pool");
  const label = useLabel(list.vcenters);
  const columns: Column<At<ResourcePool>>[] = [
    { key: "name", header: tr("Name"), cell: (r) => <span className="truncate font-medium">{r.name}</span>, value: (r) => r.name },
    ...domainColumn<At<ResourcePool>>(list.many, label),
    { key: "id", header: tr("ID"), width: "12rem", mono: true, cell: (r) => r.resource_pool, value: (r) => r.resource_pool },
  ];
  return (
    <>
      <PageHeader title={tr("Resource pools")} description={tr("Resource pools of the vCenter Servers (each cluster has a root pool named Resources).")} />
      <ErrorNotice error={list.error} className="mb-4" />
      <DataTable rows={list.rows} columns={columns} rowKey={(r) => `${r.vc}/${r.resource_pool}`} loading={list.loading} tableId="vs-resource-pools" noun={tr("resource pools")} rowLabel={(r) => r.name} empty={tr("No resource pools.")} onRefresh={list.refetch} refreshing={list.fetching} />
    </>
  );
}
