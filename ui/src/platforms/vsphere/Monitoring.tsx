/**
 * vCenter monitoring through vim25 (server routes `/api/platform/vim/<vc>/...`): triggered
 * alarms across the vCenters (acknowledge), recent vCenter tasks, and a report of the VMs that
 * have snapshots, with the age of the oldest (old snapshots grow and slow the VM down).
 */
import { useState } from "react";
import { Link } from "react-router";
import { type Column, DataTable } from "@/components/DataTable";
import { Picker } from "@/components/Picker";
import {
  Badge,
  Card,
  ErrorNotice,
  PageHeader,
  type Status,
  StatusDot,
} from "@/components/ui";
import { fmtDate } from "@/lib/format";
import { age } from "@/lib/os";
import { tr } from "@/lib/i18n";
import { useSession } from "@/lib/session";
import { PlatformAction } from "../vcf/common";
import {
  type AlarmState,
  type At,
  type RecentTask,
  type VmSnapshotSummary,
  taskLabel,
  useAcross,
  vim,
  waitTask,
} from "./api";
import { clusterPath } from "./ClusterDetail";
import { datastorePath } from "./DatastoreDetail";
import { folderPath } from "./Folders";
import { hostPath } from "./HostDetail";

const enc = encodeURIComponent;
const DAY = 86_400_000;

export const ALARM_STATUS: Record<string, { label: string; status: Status }> = {
  red: { label: "Critical", status: "error" },
  yellow: { label: "Warning", status: "warn" },
  green: { label: "Normal", status: "ok" },
  gray: { label: "Unknown", status: "off" },
};

const ENTITY: Record<string, string> = {
  VirtualMachine: "Virtual machine",
  HostSystem: "Host",
  ClusterComputeResource: "Cluster",
  ComputeResource: "Host",
  Datacenter: "Datacenter",
  Datastore: "Datastore",
  StoragePod: "Datastore cluster",
  Folder: "Folder",
  ResourcePool: "Resource pool",
  VirtualApp: "vApp",
  Network: "Network",
  DistributedVirtualPortgroup: "Distributed port group",
  VmwareDistributedVirtualSwitch: "Distributed switch",
};

/** Where an object (of an alarm or a task) is shown in Rassvet, if anywhere. */
function entityLink(a: { vc: string; entity_type?: string | null; entity?: string | null }, admin: boolean) {
  if (!a.entity) return null;
  switch (a.entity_type) {
    case "VirtualMachine":
      return `/vsphere/vms/${enc(a.vc)}/${enc(a.entity)}`;
    case "HostSystem":
      return admin ? hostPath(a.vc, a.entity) : null;
    case "ClusterComputeResource":
      return admin ? clusterPath(a.vc, a.entity) : null;
    case "Datastore":
      return datastorePath(a.vc, a.entity);
    case "Folder":
      return folderPath(a.vc, a.entity);
    case "ResourcePool":
      return admin ? "/admin/vsphere/resource-pools" : null;
    default:
      return null;
  }
}

function Entity({ a }: { a: At<AlarmState> }) {
  const to = entityLink(a, !!useSession().data?.is_admin);
  return (
    <span className="min-w-0 truncate">
      {to ? (
        <Link to={to} className="text-cable hover:underline">
          {a.entity_name}
        </Link>
      ) : (
        a.entity_name
      )}
      <span className="ml-2 text-xs text-muted">
        {tr(ENTITY[a.entity_type] ?? a.entity_type)}
      </span>
    </span>
  );
}

const RANK: Record<string, number> = { red: 0, yellow: 1 };
/** Worst first, then newest (rows of several vCenters are merged). */
const bySeverity = (a: AlarmState, b: AlarmState) =>
  (RANK[a.status] ?? 2) - (RANK[b.status] ?? 2) || b.time.localeCompare(a.time);

export function useAlarms() {
  return useAcross<AlarmState>("alarms", { vim: true });
}

const SHOW = [
  { value: "open", label: tr("Not acknowledged") },
  { value: "", label: tr("All alarms") },
  { value: "red", label: tr("Critical") },
  { value: "yellow", label: tr("Warning") },
];

export function Alarms() {
  const list = useAlarms();
  const [show, setShow] = useState("open");
  const [ack, setAck] = useState<At<AlarmState> | null>(null);
  const label = (vc: string) =>
    list.vcenters?.find((v) => v.id === vc)?.label ?? vc;
  const rows = list.rows
    ?.filter((a) =>
      show === "open" ? !a.acknowledged : !show || a.status === show,
    )
    .sort(bySeverity);
  const columns: Column<At<AlarmState>>[] = [
    {
      key: "status",
      header: tr("Severity"),
      width: "9rem",
      cell: (a) => {
        const s = ALARM_STATUS[a.status];
        return (
          <StatusDot
            status={s?.status ?? "off"}
            label={tr(s?.label ?? a.status)}
          />
        );
      },
      value: (a) => RANK[a.status] ?? 2,
    },
    {
      key: "alarm",
      header: tr("Alarm"),
      cell: (a) => <span className="truncate font-medium">{a.alarm_name}</span>,
      value: (a) => a.alarm_name,
    },
    {
      key: "entity",
      header: tr("Object"),
      cell: (a) => <Entity a={a} />,
      value: (a) => a.entity_name,
    },
    ...(list.many
      ? [
          {
            key: "domain",
            header: tr("Workload domain"),
            hideBelow: "md" as const,
            cell: (a: At<AlarmState>) => label(a.vc),
            value: (a: At<AlarmState>) => label(a.vc),
          },
        ]
      : []),
    {
      key: "time",
      header: tr("Triggered"),
      width: "12.5rem",
      hideBelow: "sm",
      cell: (a) => fmtDate(a.time),
      value: (a) => a.time,
    },
    {
      key: "ack",
      header: tr("Acknowledged"),
      width: "11rem",
      hideBelow: "lg",
      cell: (a) =>
        a.acknowledged ? (
          <span className="truncate text-muted">
            {a.acknowledged_by ?? tr("Yes")}
          </span>
        ) : (
          "—"
        ),
      value: (a) => (a.acknowledged ? 1 : 0),
    },
  ];
  return (
    <>
      <PageHeader
        title={tr("Alarms")}
        description={tr(
          "Alarms vCenter Server has triggered on virtual machines, hosts, clusters and datastores. Acknowledging an alarm marks it as seen; it clears when its condition does.",
        )}
      />
      <ErrorNotice error={list.error} className="mb-4" />
      <DataTable
        rows={rows}
        columns={columns}
        rowKey={(a) => `${a.vc}/${a.key}`}
        loading={list.loading}
        tableId="vs-alarms"
        noun={tr("alarms")}
        rowLabel={(a) => `${a.alarm_name} · ${a.entity_name}`}
        empty={
          show === "open" ? tr("No unacknowledged alarms.") : tr("No alarms.")
        }
        onRefresh={list.refetch}
        refreshing={list.fetching}
        toolbar={
          <Picker
            value={show}
            onChange={setShow}
            options={SHOW}
            size="sm"
            aria-label={tr("Show")}
            className="w-48"
          />
        }
        rowActions={(a) =>
          a.acknowledged
            ? []
            : [
                {
                  label: tr("Acknowledge"),
                  icon: "check",
                  onSelect: () => setAck(a),
                },
              ]
        }
      />
      {ack && (
        <PlatformAction
          scope="vsphere"
          onClose={() => setAck(null)}
          title={tr("Acknowledge {name}?", { name: ack.alarm_name })}
          submitLabel={tr("Acknowledge")}
          done={tr("{name} acknowledged", { name: ack.alarm_name })}
          run={() =>
            vim.post(ack.vc, "alarms/acknowledge", {
              alarm: ack.alarm,
              entity_type: ack.entity_type,
              entity: ack.entity,
            })
          }
        >
          <p className="text-sm">
            {tr(
              "The alarm on {object} is marked as seen under your name. It stays listed until its condition clears.",
              { object: ack.entity_name },
            )}
          </p>
        </PlatformAction>
      )}
    </>
  );
}

/** Overview card: the alarms not yet acknowledged, worst first. */
export function AlarmsCard() {
  const list = useAlarms();
  const open = (list.rows ?? [])
    .filter((a) => !a.acknowledged)
    .sort(bySeverity);
  const red = open.filter((a) => a.status === "red").length;
  const yellow = open.filter((a) => a.status === "yellow").length;
  return (
    <Card
      title={tr("Alarms")}
      actions={
        <Link
          to="/vsphere/alarms"
          className="text-sm text-cable hover:underline"
        >
          {tr("All alarms")}
        </Link>
      }
    >
      <ErrorNotice error={list.error} />
      {list.rows && (
        <div className="mb-2 flex gap-4 text-sm">
          <StatusDot
            status={red ? "error" : "off"}
            label={tr("Critical: {n}", { n: red })}
          />
          <StatusDot
            status={yellow ? "warn" : "off"}
            label={tr("Warning: {n}", { n: yellow })}
          />
        </div>
      )}
      {list.rows && open.length === 0 && (
        <p className="text-sm text-muted">{tr("No unacknowledged alarms.")}</p>
      )}
      <ul className="divide-y divide-line">
        {open.slice(0, 6).map((a) => (
          <li
            key={`${a.vc}/${a.key}`}
            className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 py-2 text-sm"
          >
            <span className="truncate" title={a.alarm_name}>
              {a.alarm_name}
            </span>
            <StatusDot
              status={ALARM_STATUS[a.status]?.status ?? "off"}
              label={tr(ALARM_STATUS[a.status]?.label ?? a.status)}
            />
            <span className="col-span-2 flex min-w-0 gap-2 text-xs text-muted">
              <Entity a={a} />
              <span className="ml-auto shrink-0">{fmtDate(a.time)}</span>
            </span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

const AGES = [
  { value: "3", label: tr("Older than 3 days") },
  { value: "7", label: tr("Older than 7 days") },
  { value: "30", label: tr("Older than 30 days") },
];

const ageDays = (iso: string) =>
  Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / DAY));

export function SnapshotReport() {
  const list = useAcross<VmSnapshotSummary>("snapshots", { vim: true });
  const [days, setDays] = useState("7");
  const [onlyOld, setOnlyOld] = useState(false);
  const [removing, setRemoving] = useState<At<VmSnapshotSummary> | null>(null);
  const label = (vc: string) =>
    list.vcenters?.find((v) => v.id === vc)?.label ?? vc;
  const old = (r: VmSnapshotSummary) => ageDays(r.oldest) >= Number(days);
  const rows = list.rows
    ?.filter((r) => !onlyOld || old(r))
    .sort((a, b) => a.oldest.localeCompare(b.oldest));
  const nOld = list.rows?.filter(old).length ?? 0;
  const columns: Column<At<VmSnapshotSummary>>[] = [
    {
      key: "name",
      header: tr("Virtual machine"),
      cell: (r) => (
        <Link
          to={`/vsphere/vms/${enc(r.vc)}/${enc(r.vm)}?tab=snapshots`}
          className="truncate font-medium text-cable hover:underline"
        >
          {r.name}
        </Link>
      ),
      value: (r) => r.name,
    },
    {
      key: "count",
      header: tr("Snapshots"),
      width: "7rem",
      cell: (r) => r.count,
      value: (r) => r.count,
    },
    {
      key: "age",
      header: tr("Age"),
      width: "10rem",
      // Under a day: "5 hours", not "0 days".
      cell: (r) => (old(r) ? <Badge tone="warn">{age(r.oldest)}</Badge> : age(r.oldest)),
      value: (r) => r.oldest,
    },
    {
      key: "oldest",
      header: tr("Oldest"),
      width: "12.5rem",
      hideBelow: "sm",
      cell: (r) => fmtDate(r.oldest),
      value: (r) => r.oldest,
    },
    {
      key: "newest",
      header: tr("Newest"),
      width: "12.5rem",
      hideBelow: "md",
      cell: (r) => fmtDate(r.newest),
      value: (r) => r.newest,
    },
    ...(list.many
      ? [
          {
            key: "domain",
            header: tr("Workload domain"),
            hideBelow: "md" as const,
            cell: (r: At<VmSnapshotSummary>) => label(r.vc),
            value: (r: At<VmSnapshotSummary>) => label(r.vc),
          },
        ]
      : []),
  ];
  return (
    <>
      <PageHeader
        title={tr("Snapshot report")}
        description={tr(
          "Virtual machines that have snapshots. Snapshots are not backups: their delta disks keep growing and slow the VM down, so delete the ones you no longer need.",
        )}
      />
      <ErrorNotice error={list.error} className="mb-4" />
      {list.rows && nOld > 0 && (
        <p className="mb-4 text-sm text-[#9a6412] dark:text-led-amber">
          {tr("{n} VMs have snapshots older than {days} days.", {
            n: nOld,
            days,
          })}{" "}
          <button
            type="button"
            className="text-cable hover:underline"
            onClick={() => setOnlyOld(!onlyOld)}
          >
            {onlyOld ? tr("Show all") : tr("Show only those")}
          </button>
        </p>
      )}
      <DataTable
        rows={rows}
        columns={columns}
        rowKey={(r) => `${r.vc}/${r.vm}`}
        loading={list.loading}
        tableId="vs-snapshot-report"
        noun={tr("virtual machines")}
        rowLabel={(r) => r.name}
        empty={tr("No virtual machine has snapshots.")}
        onRefresh={list.refetch}
        refreshing={list.fetching}
        toolbar={
          <Picker
            value={days}
            onChange={setDays}
            options={AGES}
            size="sm"
            aria-label={tr("Flag snapshots")}
            className="w-48"
          />
        }
        rowActions={(r) => [
          {
            label: tr("Delete all snapshots"),
            icon: "trash",
            danger: true,
            onSelect: () => setRemoving(r),
          },
        ]}
      />
      {removing && (
        <PlatformAction
          scope="vsphere"
          danger
          onClose={() => setRemoving(null)}
          title={tr("Delete all snapshots of {name}?", { name: removing.name })}
          submitLabel={tr("Delete all")}
          done={(r: "done" | "running") =>
            r === "done"
              ? tr("Snapshots of {name} deleted", { name: removing.name })
              : tr("Still running in vCenter: {what}", {
                  what: tr("Snapshots of {name} deleted", {
                    name: removing.name,
                  }),
                })
          }
          run={async () =>
            waitTask(
              removing.vc,
              await vim.del<{ task: string }>(
                removing.vc,
                `vms/${enc(removing.vm)}/snapshots`,
              ),
              300_000,
            )
          }
        >
          <p className="text-sm">
            {tr(
              "All {n} snapshots are merged into the VM's disks and removed. The VM keeps its current state.",
              { n: removing.count },
            )}
          </p>
        </PlatformAction>
      )}
    </>
  );
}

const TASK_STATE: Record<string, { label: string; status: Status }> = {
  success: { label: "Completed", status: "ok" },
  error: { label: "Failed", status: "error" },
  running: { label: "Running", status: "warn" },
  queued: { label: "Queued", status: "off" },
};

const TASK_SHOW = [
  { value: "", label: tr("All tasks") },
  { value: "running", label: tr("Running") },
  { value: "error", label: tr("Failed") },
];

export function RecentTasks() {
  const list = useAcross<RecentTask>("recent-tasks", { vim: true, poll: (ts) => ts.some((t) => t.state === "running" || t.state === "queued") });
  const [show, setShow] = useState("");
  const label = (vc: string) => list.vcenters?.find((v) => v.id === vc)?.label ?? vc;
  const rows = list.rows
    ?.filter((t) => !show || (show === "running" ? t.state === "running" || t.state === "queued" : t.state === show))
    .sort((a, b) => (b.queue_time ?? "").localeCompare(a.queue_time ?? ""));
  const admin = !!useSession().data?.is_admin;
  const target = (t: At<RecentTask>) =>
    entityLink(t, admin) ? (
      <Link to={entityLink(t, admin)!} className="truncate text-cable hover:underline">
        {t.entity_name ?? t.entity}
      </Link>
    ) : (
      <span className="truncate">{t.entity_name ?? t.entity ?? "—"}</span>
    );
  const columns: Column<At<RecentTask>>[] = [
    {
      key: "name",
      header: tr("Task"),
      cell: (t) => (
        <span className="min-w-0">
          <span className="block truncate font-medium" title={t.description_id}>
            {taskLabel(t.name)}
          </span>
          {t.error && (
            <span className="block truncate text-xs text-led-red" title={t.error}>
              {t.error}
            </span>
          )}
        </span>
      ),
      value: (t) => t.name,
    },
    { key: "target", header: tr("Object"), cell: target, value: (t) => t.entity_name },
    {
      key: "state",
      header: tr("Status"),
      width: "9rem",
      cell: (t) => {
        const s = TASK_STATE[t.state];
        return <StatusDot status={s?.status ?? "off"} label={t.state === "running" && t.progress != null ? `${tr("Running")} ${t.progress}%` : tr(s?.label ?? t.state)} />;
      },
      value: (t) => t.state,
    },
    { key: "user", header: tr("Initiator"), width: "14rem", hideBelow: "md", cell: (t) => <span className="truncate">{t.user ?? "—"}</span>, value: (t) => t.user },
    ...(list.many ? [{ key: "domain", header: tr("Workload domain"), hideBelow: "lg" as const, cell: (t: At<RecentTask>) => label(t.vc), value: (t: At<RecentTask>) => label(t.vc) }] : []),
    { key: "queued", header: tr("Started"), width: "12.5rem", hideBelow: "sm", cell: (t) => fmtDate(t.start_time ?? t.queue_time), value: (t) => t.queue_time },
    { key: "done", header: tr("Completed"), width: "12.5rem", hideBelow: "lg", cell: (t) => fmtDate(t.complete_time), value: (t) => t.complete_time },
  ];
  return (
    <>
      <PageHeader
        title={tr("vCenter tasks")}
        description={tr("Tasks the vCenter Servers ran recently, from every user and tool: running ones and those that ended in the last minutes.")}
      />
      <ErrorNotice error={list.error} className="mb-4" />
      <DataTable
        rows={rows}
        columns={columns}
        rowKey={(t) => `${t.vc}/${t.task}`}
        loading={list.loading}
        tableId="vs-recent-tasks"
        noun={tr("tasks")}
        rowLabel={(t) => taskLabel(t.name)}
        empty={tr("No recent tasks.")}
        onRefresh={list.refetch}
        refreshing={list.fetching}
        toolbar={<Picker value={show} onChange={setShow} options={TASK_SHOW} size="sm" aria-label={tr("Show")} className="w-44" />}
      />
    </>
  );
}
