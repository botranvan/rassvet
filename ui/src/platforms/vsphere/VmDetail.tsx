import { useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { type Column, DataTable } from "@/components/DataTable";
import { ActionMenu } from "@/components/Menu";
import {
  Button,
  Card,
  Detail,
  ErrorNotice,
  Icon,
  Mono,
  PageHeader,
  StatusDot,
  Tabs,
} from "@/components/ui";
import { tr } from "@/lib/i18n";
import { useTab } from "@/lib/useTab";
import {
  type Datastore,
  type GuestIdentity,
  type VmInfo,
  bytes,
  deviceSlot,
  dsPath,
  guestLabel,
  mib,
  powerLabel,
  powerTone,
  useVcenters,
  useVs,
  useVsInvalidate,
} from "./api";
import { useVmActions } from "./vmActions";
import { VmConsolePanel } from "./RemoteConsole";
import { GuestDetailsCard } from "./GuestDetails";
import { BootCard, NotesCard, ResourcesCard } from "./VmSettings";
import { ConsolidationNotice, CustomAttributesCard } from "./CustomAttributes";
import { CompatibilityValue, QuestionNotice } from "./VmUpkeep";
import { EjectIsoDialog, InsertIsoDialog } from "./DatastoreIso";
import { PermissionsPanel } from "./Permissions";
import { datastorePath } from "./DatastoreDetail";
import { PerformancePanel } from "./Performance";
import { DevicesPanel, ExportOvfDialog, ScreenshotDialog } from "./VmDevices";
import { ScheduledTasksPanel } from "./ScheduledTasks";
import { EventsPanel, ExtendDiskDialog, MoveToFolderDialog, RenameDialog, SnapshotsPanel } from "./vimActions";
import {
  AddDiskDialog,
  DeviceDialog,
  type DeviceOp,
  HardwareUpgradeDialog,
  IsoDialog,
  NicDialog,
  StoragePolicyCard,
  TagsCard,
  ToolsCard,
} from "./vmManage";

/** The dialog open on the page. */
type Hw =
  | { kind: "disk" | "nic" | "iso" | "upgrade" | "rename" | "move" | "screenshot" | "ovf" }
  | { kind: "insert"; cdrom: string; label: string }
  | { kind: "eject"; cdrom: string; label: string; iso: string }
  | { kind: "extend"; disk: string; label: string; capacity?: number }
  | { kind: "network"; nic: string; current?: string }
  | { kind: "device"; op: DeviceOp };

const TABS = ["overview", "console", "performance", "disks", "nics", "cdroms", "snapshots", "devices", "scheduled", "events", "permissions"] as const;

export default function VmDetail() {
  const { vc = "", vm = "" } = useParams();
  const navigate = useNavigate();
  const info = useVs<VmInfo>(vc, `vcenter/vm/${encodeURIComponent(vm)}`);
  const on = info.data?.power_state === "POWERED_ON";
  // Needs VMware Tools in the guest; vCenter answers an error otherwise (not worth a retry).
  const guest = useVs<GuestIdentity>(
    on ? vc : undefined,
    `vcenter/vm/${encodeURIComponent(vm)}/guest/identity`,
    { retry: false },
  );
  const vcs = useVcenters();
  const invalidate = useVsInvalidate();
  const actions = useVmActions(() => navigate("/vsphere/vms"));
  const [tab, setTab] = useTab(TABS, "overview");
  const [hw, setHw] = useState<Hw | null>(null);
  const v = info.data;
  const where = vcs.data?.find((x) => x.id === vc);
  const ref = v && {
    vc,
    vm,
    name: v.name,
    power_state: v.power_state,
    cpu_count: v.cpu?.count,
    memory_size_MiB: v.memory?.size_MiB,
  };
  const disks = Object.entries(v?.disks ?? {});
  const nics = Object.entries(v?.nics ?? {});
  const cdroms = Object.entries(v?.cdroms ?? {});

  return (
    <>
      <Link
        to="/vsphere/vms"
        className="mb-3 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink"
      >
        <Icon name="arrow-left" className="size-3.5" />
        {tr("Virtual machines")}
      </Link>
      <PageHeader
        title={v?.name ?? tr("Virtual machine")}
        description={
          v && (
            <span className="inline-flex flex-wrap items-center gap-2">
              <StatusDot
                status={powerTone(v.power_state)}
                label={powerLabel(v.power_state)}
              />
              <span>
                · {guestLabel(v.guest_OS)} ·{" "}
                {tr("{n} vCPUs", { n: v.cpu?.count ?? "—" })} ·{" "}
                {mib(v.memory?.size_MiB)}
                {where && vcs.many ? ` · ${where.label}` : ""}
              </span>
            </span>
          )
        }
        actions={
          ref && (
            <>
              <Button onClick={() => setTab("console")} disabled={!on}>
                <Icon name="monitor" />
                {tr("Console")}
              </Button>
              <ActionMenu
                variant="button"
                items={() => [
                  ...actions.menu(ref, invalidate),
                  "-",
                  { label: tr("Rename"), icon: "pencil", onSelect: () => setHw({ kind: "rename" }) },
                  { label: tr("Move to folder"), icon: "folder-up", onSelect: () => setHw({ kind: "move" }) },
                  { label: tr("Permissions"), icon: "shield", onSelect: () => setTab("permissions") },
                  { label: tr("Console screenshot"), icon: "camera", disabled: !on && tr("Power on the virtual machine first"), onSelect: () => setHw({ kind: "screenshot" }) },
                  { label: tr("Export as OVF to a library"), icon: "download", onSelect: () => setHw({ kind: "ovf" }) },
                  {
                    label: tr("Upgrade compatibility"),
                    icon: "arrow-up",
                    disabled:
                      v?.power_state !== "POWERED_OFF" &&
                      tr("Power off the virtual machine first"),
                    onSelect: () => setHw({ kind: "upgrade" }),
                  },
                ]}
              />
            </>
          )
        }
      />
      <ErrorNotice error={info.error} className="mb-4" />

      {v && (
        <>
          <Tabs
            value={tab}
            onChange={setTab}
            className="mb-5"
            tabs={[
              { id: "overview", label: tr("Overview") },
              { id: "console", label: tr("Console") },
              { id: "performance", label: tr("Performance") },
              { id: "disks", label: tr("Disks ({n})", { n: disks.length }) },
              {
                id: "nics",
                label: tr("Network adapters ({n})", { n: nics.length }),
              },
              {
                id: "cdroms",
                label: tr("CD/DVD drives ({n})", { n: cdroms.length }),
              },
              { id: "snapshots", label: tr("Snapshots") },
              { id: "devices", label: tr("Security and devices") },
              { id: "scheduled", label: tr("Scheduled tasks") },
              { id: "events", label: tr("Events") },
              { id: "permissions", label: tr("Permissions") },
            ]}
          />
          {ref && <QuestionNotice vm={ref} />}
          {ref && <ConsolidationNotice vm={ref} />}
          {tab === "overview" && (
            <section className="grid items-start gap-6 lg:grid-cols-2">
              <div className="space-y-6">
                <Card title={tr("Details")}>
                  <dl>
                    <Detail label={tr("Name")}>{v.name}</Detail>
                    <Detail label={tr("ID")}>
                      <Mono>{vm}</Mono>
                    </Detail>
                    <Detail label={tr("Guest OS")}>
                      {guestLabel(v.guest_OS)}
                    </Detail>
                    <Detail label={tr("Firmware")}>
                      {v.boot?.type ?? "—"}
                    </Detail>
                    <Detail label={tr("Hardware version")}>
                      {ref ? <CompatibilityValue vm={ref} fallback={v.hardware?.version?.replace("VMX_", "") ?? "—"} /> : (v.hardware?.version?.replace("VMX_", "") ?? "—")}
                    </Detail>
                    <Detail label={tr("Instance UUID")}>
                      <Mono>{v.identity?.instance_uuid ?? "—"}</Mono>
                    </Detail>
                    <Detail label={tr("vCenter Server")}>
                      {where?.fqdn ?? vc}
                    </Detail>
                  </dl>
                </Card>
                {ref && <ToolsCard vm={ref} on={on} />}
                {ref && <StoragePolicyCard vm={ref} diskLabels={Object.fromEntries(disks.map(([k, d]) => [k, d.label]))} />}
                {ref && <ResourcesCard vm={ref} />}
                {ref && v && <BootCard vm={ref} info={v} on={on} />}
              </div>
              <div className="space-y-6">
                <Card title={tr("Guest")}>
                  {!on ? (
                    <p className="text-sm text-muted">
                      {tr("Shown while the virtual machine is powered on.")}
                    </p>
                  ) : guest.data ? (
                    <dl>
                      <Detail label={tr("Host name")}>
                        {guest.data.host_name ?? "—"}
                      </Detail>
                      <Detail label={tr("IP address")}>
                        <Mono>{guest.data.ip_address ?? "—"}</Mono>
                      </Detail>
                      <Detail label={tr("Operating system")}>
                        {guest.data.full_name?.default_message ??
                          guest.data.family ??
                          "—"}
                      </Detail>
                    </dl>
                  ) : (
                    <p className="text-sm text-muted">
                      {guest.isPending
                        ? tr("Loading…")
                        : tr(
                            "Not reported: VMware Tools isn't running in the guest.",
                          )}
                    </p>
                  )}
                </Card>
                {on && guest.data && (
                  <GuestDetailsCard
                    vc={vc}
                    vm={vm}
                    nicLabels={Object.fromEntries(nics.map(([k, n]) => [k, n.label]))}
                  />
                )}
                <Card title={tr("Hardware")}>
                  <dl>
                    <Detail label={tr("vCPUs")}>
                      {v.cpu?.count ?? "—"}
                      {v.cpu?.cores_per_socket && v.cpu.cores_per_socket > 1 ? (
                        <span className="text-muted">
                          {" "}
                          ·{" "}
                          {tr("{n} cores per socket", {
                            n: v.cpu.cores_per_socket,
                          })}
                        </span>
                      ) : null}
                    </Detail>
                    <Detail label={tr("Memory")}>
                      {mib(v.memory?.size_MiB)}
                    </Detail>
                    <Detail label={tr("Hot add")}>
                      {[
                        v.cpu?.hot_add_enabled && tr("CPU"),
                        v.memory?.hot_add_enabled && tr("memory"),
                      ]
                        .filter(Boolean)
                        .join(", ") || tr("Off")}
                    </Detail>
                    <Detail label={tr("Disks")}>
                      {bytes(
                        disks.reduce((a, [, d]) => a + (d.capacity ?? 0), 0),
                      )}
                    </Detail>
                  </dl>
                </Card>
                {ref && <TagsCard vm={ref} />}
                {ref && <NotesCard vm={ref} />}
                {ref && <CustomAttributesCard vm={ref} />}
              </div>
            </section>
          )}
          {tab === "console" && <VmConsolePanel vc={vc} vm={vm} name={v.name} on={on} />}
          {tab === "devices" && ref && <DevicesPanel vc={vc} vm={vm} name={ref.name} powered={v.power_state !== "POWERED_OFF"} />}
          {tab === "snapshots" && ref && <SnapshotsPanel vm={ref} />}
          {tab === "scheduled" && ref && <ScheduledTasksPanel vm={ref} />}
          {tab === "events" && ref && <EventsPanel vm={ref} />}
          {tab === "permissions" && <PermissionsPanel target={{ vc, type: "VirtualMachine", id: vm, name: v.name }} />}
          {tab === "performance" && <PerformancePanel vc={vc} type="VirtualMachine" entity={vm} />}
          {tab === "disks" && <DisksTab vc={vc} v={v} loading={info.isPending} refresh={() => info.refetch()} refreshing={info.isFetching} set={setHw} />}
          {tab === "nics" && <NicsTab v={v} on={on} refresh={() => info.refetch()} refreshing={info.isFetching} set={setHw} />}
          {tab === "cdroms" && <CdromsTab vc={vc} v={v} on={on} refresh={() => info.refetch()} refreshing={info.isFetching} set={setHw} />}
        </>
      )}
      {actions.dialogs}
      {ref && hw?.kind === "disk" && (
        <AddDiskDialog vm={ref} onClose={() => setHw(null)} />
      )}
      {ref && hw?.kind === "nic" && (
        <NicDialog vm={ref} onClose={() => setHw(null)} />
      )}
      {ref && hw?.kind === "network" && (
        <NicDialog
          vm={ref}
          nic={hw.nic}
          current={hw.current}
          onClose={() => setHw(null)}
        />
      )}
      {ref && hw?.kind === "iso" && (
        <IsoDialog vm={ref} onClose={() => setHw(null)} />
      )}
      {ref && hw?.kind === "insert" && <InsertIsoDialog vc={vc} vm={vm} cdrom={hw.cdrom} label={hw.label} onClose={() => setHw(null)} />}
      {ref && hw?.kind === "eject" && <EjectIsoDialog vc={vc} vm={vm} cdrom={hw.cdrom} label={hw.label} iso={hw.iso} onClose={() => setHw(null)} />}
      {ref && hw?.kind === "screenshot" && <ScreenshotDialog vc={vc} vm={vm} name={ref.name} onClose={() => setHw(null)} />}
      {ref && hw?.kind === "ovf" && <ExportOvfDialog vc={vc} vm={vm} name={ref.name} onClose={() => setHw(null)} />}
      {ref && hw?.kind === "rename" && <RenameDialog vm={ref} onClose={() => setHw(null)} />}
      {ref && hw?.kind === "move" && <MoveToFolderDialog vm={ref} onClose={() => setHw(null)} />}
      {ref && hw?.kind === "extend" && <ExtendDiskDialog vm={ref} disk={hw.disk} label={hw.label} capacity={hw.capacity} onClose={() => setHw(null)} />}
      {ref && hw?.kind === "upgrade" && (
        <HardwareUpgradeDialog
          vm={ref}
          version={v?.hardware?.version}
          onClose={() => setHw(null)}
        />
      )}
      {ref && hw?.kind === "device" && (
        <DeviceDialog vm={ref} op={hw.op} onClose={() => setHw(null)} />
      )}
    </>
  );
}

type Disk = NonNullable<VmInfo["disks"]>[string] & { key: string };
type Nic = NonNullable<VmInfo["nics"]>[string] & { key: string };
type Cdrom = NonNullable<VmInfo["cdroms"]>[string] & { key: string };
const rows = <T,>(m: Record<string, T> | undefined) => Object.entries(m ?? {}).map(([key, d]) => ({ ...d, key }));
type TabProps = { v: VmInfo; refresh: () => void; refreshing: boolean; set: (hw: Hw) => void };

const connectedDot = (state?: string) =>
  state === "CONNECTED" ? <StatusDot status="ok" label={tr("Connected")} /> : <StatusDot status="off" label={tr("Disconnected")} />;
const yesNo = (b?: boolean) => (b ? tr("Yes") : tr("No"));

/** The datastore's name, a link to its page once the datastore list knows it. */
function DatastoreLink({ vc, name, ids }: { vc: string; name: string; ids: Map<string, string> }) {
  if (!name) return <span className="text-muted">—</span>;
  const id = ids.get(name);
  return id ? (
    <Link to={datastorePath(vc, id)} className="truncate text-cable hover:underline">
      {name}
    </Link>
  ) : (
    <span className="truncate">{name}</span>
  );
}

function useDatastoreIds(vc: string) {
  const list = useVs<Datastore[]>(vc, "vcenter/datastore");
  return useMemo(() => new Map((list.data ?? []).map((d) => [d.name, d.datastore])), [list.data]);
}

function DisksTab({ vc, v, loading, refresh, refreshing, set }: TabProps & { vc: string; loading: boolean }) {
  const ids = useDatastoreIds(vc);
  const columns: Column<Disk>[] = [
    { key: "name", header: tr("Name"), width: "9rem", cell: (d) => <span className="font-medium">{d.label ?? d.key}</span>, value: (d) => d.label ?? d.key },
    { key: "slot", header: tr("Controller"), width: "8rem", cell: (d) => deviceSlot(d) || "—", value: (d) => deviceSlot(d) },
    { key: "capacity", header: tr("Capacity"), width: "7rem", className: "text-right tabular-nums", cell: (d) => bytes(d.capacity), value: (d) => d.capacity ?? 0, csv: (d) => bytes(d.capacity) },
    {
      key: "datastore",
      header: tr("Datastore"),
      width: "12rem",
      hideBelow: "sm",
      cell: (d) => <DatastoreLink vc={vc} name={dsPath(d.backing?.vmdk_file).datastore} ids={ids} />,
      value: (d) => dsPath(d.backing?.vmdk_file).datastore,
    },
    { key: "file", header: tr("File"), mono: true, hideBelow: "md", cell: (d) => dsPath(d.backing?.vmdk_file).path || "—", value: (d) => d.backing?.vmdk_file },
  ];
  return (
    <DataTable
      rows={rows(v.disks)}
      columns={columns}
      rowKey={(d) => d.key}
      loading={loading}
      tableId="vs-vm-disks"
      noun={tr("disks")}
      rowLabel={(d) => d.label ?? d.key}
      empty={tr("No disks.")}
      onRefresh={refresh}
      refreshing={refreshing}
      toolbar={
        <Button className="h-9" onClick={() => set({ kind: "disk" })}>
          <Icon name="plus" />
          {tr("Add disk")}
        </Button>
      }
      rowActions={(d) => {
        const label = d.label ?? d.key;
        return [
          { label: tr("Extend disk"), icon: "expand", onSelect: () => set({ kind: "extend", disk: d.key, label, capacity: d.capacity }) },
          "-",
          { label: tr("Remove disk"), icon: "trash", danger: true, onSelect: () => set({ kind: "device", op: { op: "remove", kind: "disk", id: d.key, label } }) },
        ];
      }}
    />
  );
}

function NicsTab({ v, on, refresh, refreshing, set }: TabProps & { on: boolean }) {
  const columns: Column<Nic>[] = [
    { key: "name", header: tr("Name"), width: "11rem", cell: (n) => <span className="font-medium">{n.label ?? n.key}</span>, value: (n) => n.label ?? n.key },
    { key: "network", header: tr("Network"), cell: (n) => n.backing?.network_name ?? n.backing?.network ?? "—", value: (n) => n.backing?.network_name ?? n.backing?.network },
    { key: "type", header: tr("Adapter type"), width: "8rem", cell: (n) => n.type ?? "—", value: (n) => n.type },
    { key: "mac", header: tr("MAC address"), width: "10.5rem", mono: true, hideBelow: "md", cell: (n) => n.mac_address ?? "—", value: (n) => n.mac_address },
    { key: "state", header: tr("Status"), width: "8.5rem", cell: (n) => connectedDot(n.state), value: (n) => (n.state === "CONNECTED" ? tr("Connected") : tr("Disconnected")) },
    { key: "start", header: tr("Connect at power on"), width: "10rem", hideBelow: "lg", cell: (n) => yesNo(n.start_connected), value: (n) => yesNo(n.start_connected) },
  ];
  return (
    <DataTable
      rows={rows(v.nics)}
      columns={columns}
      rowKey={(n) => n.key}
      tableId="vs-vm-nics"
      noun={tr("network adapters")}
      rowLabel={(n) => n.label ?? n.key}
      empty={tr("No network adapters.")}
      onRefresh={refresh}
      refreshing={refreshing}
      toolbar={
        <Button className="h-9" onClick={() => set({ kind: "nic" })}>
          <Icon name="plus" />
          {tr("Add network adapter")}
        </Button>
      }
      rowActions={(n) => {
        const label = n.label ?? n.key;
        const connected = n.state === "CONNECTED";
        return [
          { label: tr("Change network"), icon: "network", onSelect: () => set({ kind: "network", nic: n.key, current: n.backing?.network }) },
          on && {
            label: connected ? tr("Disconnect") : tr("Connect"),
            icon: connected ? "unplug" : "plug",
            onSelect: () => set({ kind: "device", op: { op: connected ? "disconnect" : "connect", kind: "ethernet", id: n.key, label } }),
          },
          "-",
          { label: tr("Remove network adapter"), icon: "trash", danger: true, onSelect: () => set({ kind: "device", op: { op: "remove", kind: "ethernet", id: n.key, label } }) },
        ];
      }}
    />
  );
}

const MEDIA: Record<string, string> = {
  ISO_FILE: tr("Datastore ISO file"),
  HOST_DEVICE: tr("Host device"),
  CLIENT_DEVICE: tr("Client device"),
};

function CdromsTab({ vc, v, on, refresh, refreshing, set }: TabProps & { vc: string; on: boolean }) {
  const ids = useDatastoreIds(vc);
  const media = (c: Cdrom) => (c.backing?.type ? (MEDIA[c.backing.type] ?? c.backing.type) : "—");
  const columns: Column<Cdrom>[] = [
    { key: "name", header: tr("Name"), width: "10rem", cell: (c) => <span className="font-medium">{c.label ?? c.key}</span>, value: (c) => c.label ?? c.key },
    { key: "slot", header: tr("Controller"), width: "8rem", hideBelow: "md", cell: (c) => deviceSlot(c) || "—", value: (c) => deviceSlot(c) },
    { key: "media", header: tr("Media"), width: "10rem", cell: media, value: media },
    {
      key: "datastore",
      header: tr("Datastore"),
      width: "11rem",
      hideBelow: "sm",
      cell: (c) => (c.backing?.type === "ISO_FILE" ? <DatastoreLink vc={vc} name={dsPath(c.backing.iso_file).datastore} ids={ids} /> : <span className="text-muted">—</span>),
      value: (c) => (c.backing?.type === "ISO_FILE" ? dsPath(c.backing.iso_file).datastore : ""),
    },
    {
      key: "file",
      header: tr("ISO file or device"),
      mono: true,
      hideBelow: "md",
      cell: (c) => (c.backing?.type === "ISO_FILE" ? dsPath(c.backing.iso_file).path : c.backing?.host_device) || "—",
      value: (c) => c.backing?.iso_file ?? c.backing?.host_device,
    },
    { key: "state", header: tr("Status"), width: "8.5rem", cell: (c) => connectedDot(c.state), value: (c) => (c.state === "CONNECTED" ? tr("Connected") : tr("Disconnected")) },
    { key: "start", header: tr("Connect at power on"), width: "10rem", hideBelow: "lg", cell: (c) => yesNo(c.start_connected), value: (c) => yesNo(c.start_connected) },
  ];
  return (
    <DataTable
      rows={rows(v.cdroms)}
      columns={columns}
      rowKey={(c) => c.key}
      tableId="vs-vm-cdroms"
      noun={tr("CD/DVD drives")}
      rowLabel={(c) => c.label ?? c.key}
      empty={tr("No CD/DVD drives.")}
      onRefresh={refresh}
      refreshing={refreshing}
      toolbar={
        <Button className="h-9" onClick={() => set({ kind: "iso" })}>
          <Icon name="plus" />
          {tr("Mount ISO image")}
        </Button>
      }
      rowActions={(c) => {
        const label = c.label ?? c.key;
        const connected = c.state === "CONNECTED";
        const iso = c.backing?.type === "ISO_FILE" ? c.backing.iso_file : undefined;
        return [
          { label: tr("Insert ISO from datastore"), icon: "disc-3", onSelect: () => set({ kind: "insert", cdrom: c.key, label }) },
          iso && { label: tr("Eject ISO"), icon: "x", onSelect: () => set({ kind: "eject", cdrom: c.key, label, iso }) },
          "-",
          on && {
            label: connected ? tr("Disconnect") : tr("Connect"),
            icon: connected ? "unplug" : "plug",
            onSelect: () => set({ kind: "device", op: { op: connected ? "disconnect" : "connect", kind: "cdrom", id: c.key, label } }),
          },
          on && "-",
          { label: tr("Remove CD/DVD drive"), icon: "trash", danger: true, onSelect: () => set({ kind: "device", op: { op: "remove", kind: "cdrom", id: c.key, label } }) },
        ];
      }}
    />
  );
}
