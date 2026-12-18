/**
 * vCenter inventory: clusters, ESXi hosts (connect / disconnect, maintenance mode through
 * vim25) and resource pools (create,
 * rename, delete) of every vCenter the cloud reaches (vSphere Automation REST
 * `vcenter/cluster`, `vcenter/host`, `vcenter/resource-pool`).
 */
import { useState } from "react";
import { Link } from "react-router";
import { type Column, DataTable } from "@/components/DataTable";
import { Picker } from "@/components/Picker";
import { Badge, Button, ErrorNotice, Field, Icon, Input, PageHeader, type Status, StatusDot, Switch } from "@/components/ui";
import { tr } from "@/lib/i18n";
import { PlatformAction } from "../vcf/common";
import { DrsRulesDialog } from "./DrsRules";
import { DatacentersDialog, DeleteEntityDialog, NewClusterDialog } from "./HostConfig";
import { clusterPath } from "./ClusterDetail";
import { hostPath } from "./HostDetail";
import { MaintenanceImpact } from "./maintenanceImpact";
import { PoolAllocationDialog } from "./PoolAllocation";
import { ClusterSettingsDialog, HostPerformanceDialog } from "./vimInventory";
import { type At, type Cluster, type Host, type HostMaintenance, useAcross, useVcenters, useVs, vim, vs, waitTask } from "./api";
import { RenameEntityDialog } from "./VmTemplates";
import { PermissionsDialog, type PermissionTarget } from "./Permissions";

const enc = encodeURIComponent;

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
  const [rules, setRules] = useState<At<Cluster> | null>(null);
  const [editing, setEditing] = useState<At<Cluster> | null>(null);
  const [perm, setPerm] = useState<PermissionTarget | null>(null);
  const [renaming, setRenaming] = useState<At<Cluster> | null>(null);
  const [admin, setAdmin] = useState<"cluster" | "datacenters" | At<Cluster> | null>(null);
  const columns: Column<At<Cluster>>[] = [
    {
      key: "name",
      header: tr("Name"),
      cell: (c) => (
        <Link to={clusterPath(c.vc, c.cluster)} className="truncate font-medium text-cable hover:underline">
          {c.name}
        </Link>
      ),
      value: (c) => c.name,
    },
    ...domainColumn<At<Cluster>>(list.many, label),
    { key: "ha", header: tr("vSphere HA"), width: "8rem", cell: (c) => on(c.ha_enabled), value: (c) => (c.ha_enabled ? 1 : 0) },
    { key: "drs", header: tr("DRS"), width: "7rem", cell: (c) => on(c.drs_enabled), value: (c) => (c.drs_enabled ? 1 : 0) },
    { key: "id", header: tr("ID"), width: "10rem", hideBelow: "lg", mono: true, cell: (c) => c.cluster, value: (c) => c.cluster },
  ];
  return (
    <>
      <PageHeader
        title={tr("Clusters")}
        description={tr("vSphere clusters of the vCenter Servers, with their high availability and load balancing settings.")}
        actions={
          <>
            <Button onClick={() => setAdmin("datacenters")}>{tr("Datacenters")}</Button>
            <Button variant="primary" onClick={() => setAdmin("cluster")}>
              <Icon name="plus" />
              {tr("New cluster")}
            </Button>
          </>
        }
      />
      <ErrorNotice error={list.error} className="mb-4" />
      <DataTable
        rows={list.rows}
        columns={columns}
        rowKey={(c) => `${c.vc}/${c.cluster}`}
        loading={list.loading}
        tableId="vs-clusters"
        noun={tr("clusters")}
        rowLabel={(c) => c.name}
        empty={tr("No clusters.")}
        onRefresh={list.refetch}
        refreshing={list.fetching}
        rowActions={(c) => [{ label: tr("Edit HA and DRS"), icon: "settings", onSelect: () => setEditing(c) }, { label: tr("DRS rules"), icon: "layers", onSelect: () => setRules(c) }, { label: tr("Rename"), icon: "pencil", onSelect: () => setRenaming(c) }, "-", { label: tr("Permissions"), icon: "shield", onSelect: () => setPerm({ vc: c.vc, type: "ClusterComputeResource", id: c.cluster, name: c.name }) }, { label: tr("Delete"), icon: "trash", danger: true, onSelect: () => setAdmin(c) }]}
      />
      {admin === "cluster" && <NewClusterDialog onClose={() => setAdmin(null)} />}
      {admin === "datacenters" && <DatacentersDialog onClose={() => setAdmin(null)} />}
      {admin && typeof admin === "object" && <DeleteEntityDialog vc={admin.vc} kind="cluster" id={admin.cluster} name={admin.name} onClose={() => setAdmin(null)} />}
      {renaming && <RenameEntityDialog vc={renaming.vc} type="ClusterComputeResource" id={renaming.cluster} name={renaming.name} onClose={() => setRenaming(null)} />}
      {editing && <ClusterSettingsDialog vc={editing.vc} cluster={editing.cluster} name={editing.name} onClose={() => setEditing(null)} />}
      {rules && <DrsRulesDialog vc={rules.vc} cluster={rules.cluster} name={rules.name} onClose={() => setRules(null)} />}
      {perm && <PermissionsDialog target={perm} onClose={() => setPerm(null)} />}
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
  const [op, setOp] = useState<{ host: At<Host>; action: "connect" | "disconnect" } | null>(null);
  const [mm, setMm] = useState<{ host: At<Host>; enter: boolean } | null>(null);
  const [evacuate, setEvacuate] = useState(false);
  const [perf, setPerf] = useState<At<Host> | null>(null);
  const [power, setPower] = useState<{ host: At<Host>; reboot: boolean } | null>(null);
  const maint = useAcross<HostMaintenance>("hosts/maintenance", { vim: true, refetchInterval: 30_000 });
  // undefined: not known (no vim25 session, or not read yet).
  const inMaintenance = (h: At<Host>) => maint.rows?.find((m) => m.vc === h.vc && m.host === h.host)?.maintenance;
  const rows = list.rows?.filter((h) => !state || h.connection_state === state);
  const columns: Column<At<Host>>[] = [
    {
      key: "name",
      header: tr("Host"),
      cell: (h) => (
        <Link to={hostPath(h.vc, h.host)} className="truncate font-medium text-cable hover:underline">
          {h.name}
        </Link>
      ),
      value: (h) => h.name,
    },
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
    {
      key: "maintenance",
      header: tr("Maintenance"),
      width: "10rem",
      hideBelow: "sm",
      cell: (h) => {
        const m = inMaintenance(h);
        return m === undefined ? "—" : m ? <Badge tone="warn">{tr("In maintenance")}</Badge> : <span className="text-muted">{tr("No")}</span>;
      },
      value: (h) => (inMaintenance(h) ? 1 : 0),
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
        rowActions={(h) => [
          h.connection_state === "CONNECTED"
            ? { label: tr("Disconnect host"), icon: "unplug", danger: true, onSelect: () => setOp({ host: h, action: "disconnect" }) }
            : { label: tr("Connect host"), icon: "plug", onSelect: () => setOp({ host: h, action: "connect" }) },
          ...(h.connection_state === "CONNECTED" && inMaintenance(h) !== undefined
            ? [
                inMaintenance(h)
                  ? { label: tr("Exit maintenance mode"), icon: "log-out", onSelect: () => setMm({ host: h, enter: false }) }
                  : {
                      label: tr("Enter maintenance mode"),
                      icon: "wrench",
                      onSelect: () => {
                        setEvacuate(false);
                        setMm({ host: h, enter: true });
                      },
                    },
              ]
            : []),
          ...(h.connection_state === "CONNECTED" ? [{ label: tr("Performance"), icon: "activity", onSelect: () => setPerf(h) }] : []),
          ...(h.connection_state === "CONNECTED" && inMaintenance(h) !== undefined
            ? [
                "-" as const,
                {
                  label: tr("Reboot host"),
                  icon: "rotate-ccw",
                  danger: true,
                  disabled: !inMaintenance(h) && tr("Put the host in maintenance mode first"),
                  onSelect: () => setPower({ host: h, reboot: true }),
                },
                {
                  label: tr("Shut down host"),
                  icon: "power",
                  danger: true,
                  disabled: !inMaintenance(h) && tr("Put the host in maintenance mode first"),
                  onSelect: () => setPower({ host: h, reboot: false }),
                },
              ]
            : []),
        ]}
      />
      {op && (
        <PlatformAction
          scope="vsphere"
          danger={op.action === "disconnect"}
          onClose={() => setOp(null)}
          title={op.action === "connect" ? tr("Connect {name}?", { name: op.host.name }) : tr("Disconnect {name}?", { name: op.host.name })}
          submitLabel={op.action === "connect" ? tr("Connect host") : tr("Disconnect host")}
          done={op.action === "connect" ? tr("{name} connected", { name: op.host.name }) : tr("{name} disconnected", { name: op.host.name })}
          run={() => vs.post(op.host.vc, `vcenter/host/${enc(op.host.host)}?action=${op.action}`)}
        >
          <p className="text-sm">
            {op.action === "connect"
              ? tr("vCenter connects to the host again with the credentials it already has.")
              : tr("vCenter stops managing the host: its virtual machines keep running but can't be managed, and vSphere HA no longer protects them.")}
          </p>
        </PlatformAction>
      )}
      {perf && <HostPerformanceDialog vc={perf.vc} host={perf.host} name={perf.name} onClose={() => setPerf(null)} />}
      {power && (
        <PlatformAction
          scope="vsphere"
          danger
          onClose={() => setPower(null)}
          title={power.reboot ? tr("Reboot {name}?", { name: power.host.name }) : tr("Shut down {name}?", { name: power.host.name })}
          submitLabel={power.reboot ? tr("Reboot host") : tr("Shut down host")}
          done={power.reboot ? tr("{name} is rebooting", { name: power.host.name }) : tr("{name} is shutting down", { name: power.host.name })}
          run={async () => waitTask(power.host.vc, await vim.post<{ task: string }>(power.host.vc, `hosts/${enc(power.host.host)}/power`, { action: power.reboot ? "reboot" : "shutdown" }))}
        >
          <p className="text-sm">
            {power.reboot
              ? tr("The host restarts and stays in maintenance mode; it shows as not responding until it is back.")
              : tr("The host powers off. Starting it again needs its out-of-band console (iLO, iDRAC…) or someone at the server.")}
          </p>
        </PlatformAction>
      )}
      {mm && (
        <PlatformAction
          scope="vsphere"
          danger={mm.enter}
          onClose={() => setMm(null)}
          title={mm.enter ? tr("Put {name} in maintenance mode?", { name: mm.host.name }) : tr("Take {name} out of maintenance mode?", { name: mm.host.name })}
          submitLabel={mm.enter ? tr("Enter maintenance mode") : tr("Exit maintenance mode")}
          done={(r: "done" | "running") => {
            const d = mm.enter ? tr("{name} is in maintenance mode", { name: mm.host.name }) : tr("{name} left maintenance mode", { name: mm.host.name });
            return r === "done" ? d : tr("Still running in vCenter: {what}", { what: d });
          }}
          run={async () =>
            waitTask(mm.host.vc, await vim.post<{ task: string }>(mm.host.vc, `hosts/${enc(mm.host.host)}/maintenance`, { enter: mm.enter, evacuate_powered_off: mm.enter && evacuate }), 300_000)
          }
        >
          {mm.enter ? (
            <>
              <p className="text-sm">
                {tr("Running virtual machines must move to other hosts first: in a DRS cluster in fully automated mode vCenter migrates them, otherwise migrate or power them off yourself. The task waits until the host is empty.")}
              </p>
              <Switch checked={evacuate} onChange={setEvacuate} label={tr("Also move powered-off virtual machines")} className="mt-4" />
              <div className="mt-4">
                <MaintenanceImpact vc={mm.host.vc} host={mm.host.host} movePoweredOff={evacuate} />
              </div>
            </>
          ) : (
            <p className="text-sm">{tr("The host can run virtual machines again, and DRS may move some back to it.")}</p>
          )}
        </PlatformAction>
      )}
    </>
  );
}

export function ResourcePools() {
  const list = useAcross<ResourcePool>("vcenter/resource-pool");
  const label = useLabel(list.vcenters);
  const [creating, setCreating] = useState<{ under?: At<ResourcePool> } | null>(null);
  const [renaming, setRenaming] = useState<At<ResourcePool> | null>(null);
  const [deleting, setDeleting] = useState<At<ResourcePool> | null>(null);
  const [allocating, setAllocating] = useState<At<ResourcePool> | null>(null);
  const columns: Column<At<ResourcePool>>[] = [
    { key: "name", header: tr("Name"), cell: (r) => <span className="truncate font-medium">{r.name}</span>, value: (r) => r.name },
    ...domainColumn<At<ResourcePool>>(list.many, label),
    { key: "id", header: tr("ID"), width: "12rem", mono: true, cell: (r) => r.resource_pool, value: (r) => r.resource_pool },
  ];
  // A cluster's root pool ("Resources") can't be renamed or deleted.
  const root = (r: ResourcePool) => r.name === "Resources";
  return (
    <>
      <PageHeader
        title={tr("Resource pools")}
        description={tr("Resource pools of the vCenter Servers (each cluster has a root pool named Resources).")}
        actions={
          <Button variant="primary" onClick={() => setCreating({})}>
            <Icon name="plus" />
            {tr("Create resource pool")}
          </Button>
        }
      />
      <ErrorNotice error={list.error} className="mb-4" />
      <DataTable
        rows={list.rows}
        columns={columns}
        rowKey={(r) => `${r.vc}/${r.resource_pool}`}
        loading={list.loading}
        tableId="vs-resource-pools"
        noun={tr("resource pools")}
        rowLabel={(r) => r.name}
        empty={tr("No resource pools.")}
        onRefresh={list.refetch}
        refreshing={list.fetching}
        rowActions={(r) => [
          { label: tr("Create child pool"), icon: "plus", onSelect: () => setCreating({ under: r }) },
          !root(r) && { label: tr("Rename"), icon: "pencil", onSelect: () => setRenaming(r) },
          !root(r) && { label: tr("Edit resource allocation"), icon: "settings", onSelect: () => setAllocating(r) },
          !root(r) && "-",
          !root(r) && { label: tr("Delete resource pool"), icon: "trash", danger: true, onSelect: () => setDeleting(r) },
        ]}
      />
      {creating && <CreatePool under={creating.under} onClose={() => setCreating(null)} />}
      {renaming && <RenamePool pool={renaming} onClose={() => setRenaming(null)} />}
      {allocating && <PoolAllocationDialog vc={allocating.vc} pool={allocating.resource_pool} onClose={() => setAllocating(null)} />}
      {deleting && (
        <PlatformAction
          scope="vsphere"
          danger
          onClose={() => setDeleting(null)}
          title={tr("Delete {name}?", { name: deleting.name })}
          submitLabel={tr("Delete resource pool")}
          done={tr("{name} deleted", { name: deleting.name })}
          run={() => vs.del(deleting.vc, `vcenter/resource-pool/${enc(deleting.resource_pool)}`)}
        >
          <p className="text-sm">{tr("Its virtual machines and child pools move to the parent pool.")}</p>
        </PlatformAction>
      )}
    </>
  );
}

function CreatePool({ under, onClose }: { under?: At<ResourcePool>; onClose: () => void }) {
  const vcs = useVcenters();
  const connected = (vcs.data ?? []).filter((v) => v.connected);
  const [vcPick, setVc] = useState(under?.vc ?? "");
  const vc = vcPick || connected[0]?.id || "";
  const pools = useVs<ResourcePool[]>(vc || undefined, "vcenter/resource-pool");
  const clusters = useVs<Cluster[]>(vc || undefined, "vcenter/cluster");
  const [parentPick, setParent] = useState(under?.resource_pool ?? "");
  const parent = parentPick || pools.data?.find((p) => p.name === "Resources")?.resource_pool || pools.data?.[0]?.resource_pool || "";
  const [name, setName] = useState("");
  const valid = !!vc && !!parent && name.trim().length > 0 && name.trim().length <= 80;
  const n = clusters.data?.length ?? 0;
  return (
    <PlatformAction
      scope="vsphere"
      onClose={onClose}
      title={tr("Create resource pool")}
      description={tr("A pool shares the CPU and memory of its parent between the virtual machines in it.")}
      submitLabel={tr("Create resource pool")}
      done={tr("{name} created", { name: name.trim() })}
      canSubmit={valid}
      run={() => vs.post<string>(vc, "vcenter/resource-pool", { name: name.trim(), parent })}
    >
      <div className="space-y-4">
        {connected.length > 1 && (
          <Field label={tr("Workload domain")}>
            {(id) => <Picker id={id} value={vc} onChange={(v) => (setVc(v), setParent(""))} options={connected.map((v) => ({ value: v.id, label: v.label }))} />}
          </Field>
        )}
        <Field label={tr("Parent pool")} hint={n > 1 ? tr("Each cluster has a root pool named Resources; the ID tells them apart.") : undefined}>
          {(id) => (
            <Picker
              id={id}
              value={parent}
              onChange={setParent}
              loading={pools.isPending}
              options={(pools.data ?? []).map((p) => ({ value: p.resource_pool, label: p.name, description: p.resource_pool, icon: "layers" }))}
            />
          )}
        </Field>
        <Field label={tr("Name")}>{(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoFocus />}</Field>
      </div>
    </PlatformAction>
  );
}

function RenamePool({ pool, onClose }: { pool: At<ResourcePool>; onClose: () => void }) {
  const [name, setName] = useState(pool.name);
  const valid = name.trim().length > 0 && name.trim().length <= 80 && name.trim() !== pool.name;
  return (
    <PlatformAction
      scope="vsphere"
      onClose={onClose}
      title={tr("Rename {name}", { name: pool.name })}
      submitLabel={tr("Rename")}
      done={tr("{name} renamed", { name: pool.name })}
      canSubmit={valid}
      run={() => vs.patch(pool.vc, `vcenter/resource-pool/${enc(pool.resource_pool)}`, { name: name.trim() })}
    >
      <Field label={tr("Name")}>{(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoFocus />}</Field>
    </PlatformAction>
  );
}
