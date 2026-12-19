import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { ActionMenu, type MenuEntry } from "@/components/Menu";
import {
  Badge,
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
  type GuestIdentity,
  type VmInfo,
  bytes,
  guestLabel,
  mib,
  powerLabel,
  powerTone,
  useVcenters,
  useVs,
  useVsInvalidate,
} from "./api";
import { useVmActions } from "./vmActions";
import { GuestDetailsCard } from "./GuestDetails";
import { BootCard, NotesCard, ResourcesCard } from "./VmSettings";
import { ConsolidationNotice, CustomAttributesCard } from "./CustomAttributes";
import { CompatibilityValue, QuestionNotice } from "./VmUpkeep";
import { EjectIsoDialog, InsertIsoDialog } from "./DatastoreIso";
import { PermissionsPanel } from "./Permissions";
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

const TABS = ["overview", "performance", "disks", "nics", "cdroms", "devices", "snapshots", "scheduled", "events", "permissions"] as const;

export default function VmDetail() {
  const { vc = "", vm = "" } = useParams();
  const navigate = useNavigate();
  const info = useVs<VmInfo>(vc, `vcenter/vm/${encodeURIComponent(vm)}`, {
    refetchInterval: 15_000,
  });
  const on = info.data?.power_state === "POWERED_ON";
  // Needs VMware Tools in the guest; vCenter answers an error otherwise (not worth a retry).
  const guest = useVs<GuestIdentity>(
    on ? vc : undefined,
    `vcenter/vm/${encodeURIComponent(vm)}/guest/identity`,
    { retry: false, refetchInterval: 30_000 },
  );
  const vcs = useVcenters();
  const invalidate = useVsInvalidate();
  const actions = useVmActions(() => navigate("/vsphere/vms"));
  const [tab, setTab] = useTab(TABS, "overview");
  const [hw, setHw] = useState<
    | { kind: "disk" | "nic" | "iso" | "upgrade" | "rename" | "move" | "screenshot" | "ovf" }
    | { kind: "insert"; cdrom: string; label: string }
    | { kind: "eject"; cdrom: string; label: string; iso: string }
    | { kind: "extend"; disk: string; label: string; capacity?: number }
    | { kind: "network"; nic: string; current?: string }
    | { kind: "device"; op: DeviceOp }
    | null
  >(null);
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
              <Button onClick={() => actions.console(ref)} disabled={!on}>
                <Icon name="monitor" />
                {tr("Remote console")}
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
              { id: "devices", label: tr("Security and devices") },
              { id: "snapshots", label: tr("Snapshots") },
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
          {tab === "devices" && ref && <DevicesPanel vc={vc} vm={vm} name={ref.name} powered={v.power_state !== "POWERED_OFF"} />}
          {tab === "snapshots" && ref && <SnapshotsPanel vm={ref} />}
          {tab === "scheduled" && ref && <ScheduledTasksPanel vm={ref} />}
          {tab === "events" && ref && <EventsPanel vm={ref} />}
          {tab === "permissions" && <PermissionsPanel target={{ vc, type: "VirtualMachine", id: vm, name: v.name }} />}
          {tab === "performance" && <PerformancePanel vc={vc} type="VirtualMachine" entity={vm} />}
          {tab === "disks" && (
            <List
              empty={tr("No disks.")}
              add={{
                label: tr("Add disk"),
                onClick: () => setHw({ kind: "disk" }),
              }}
              rows={disks.map(([k, d]) => ({
                key: k,
                title: d.label ?? k,
                meta: [d.type, bytes(d.capacity)],
                detail: d.backing?.vmdk_file,
                menu: [
                  { label: tr("Extend disk"), icon: "expand", onSelect: () => setHw({ kind: "extend", disk: k, label: d.label ?? k, capacity: d.capacity }) },
                  "-",
                  {
                    label: tr("Remove disk"),
                    icon: "trash",
                    danger: true,
                    onSelect: () =>
                      setHw({
                        kind: "device",
                        op: {
                          op: "remove",
                          kind: "disk",
                          id: k,
                          label: d.label ?? k,
                        },
                      }),
                  },
                ],
              }))}
            />
          )}
          {tab === "nics" && (
            <List
              empty={tr("No network adapters.")}
              add={{
                label: tr("Add network adapter"),
                onClick: () => setHw({ kind: "nic" }),
              }}
              rows={nics.map(([k, n]) => {
                const label = n.label ?? k;
                const connected = n.state === "CONNECTED";
                return {
                  key: k,
                  title: label,
                  meta: [n.backing?.network_name ?? n.backing?.network, n.type],
                  detail: n.mac_address,
                  badge: connected ? tr("Connected") : tr("Disconnected"),
                  menu: [
                    {
                      label: tr("Change network"),
                      icon: "network",
                      onSelect: () =>
                        setHw({
                          kind: "network",
                          nic: k,
                          current: n.backing?.network,
                        }),
                    },
                    on && {
                      label: connected ? tr("Disconnect") : tr("Connect"),
                      icon: connected ? "unplug" : "plug",
                      onSelect: () =>
                        setHw({
                          kind: "device",
                          op: {
                            op: connected ? "disconnect" : "connect",
                            kind: "ethernet",
                            id: k,
                            label,
                          },
                        }),
                    },
                    "-",
                    {
                      label: tr("Remove network adapter"),
                      icon: "trash",
                      danger: true,
                      onSelect: () =>
                        setHw({
                          kind: "device",
                          op: { op: "remove", kind: "ethernet", id: k, label },
                        }),
                    },
                  ],
                };
              })}
            />
          )}
          {tab === "cdroms" && (
            <List
              empty={tr("No CD/DVD drives.")}
              add={{
                label: tr("Mount ISO image"),
                onClick: () => setHw({ kind: "iso" }),
              }}
              rows={cdroms.map(([k, c]) => {
                const label = c.label ?? k;
                const connected = c.state === "CONNECTED";
                return {
                  key: k,
                  title: label,
                  meta: [c.backing?.type?.replace(/_/g, " ").toLowerCase()],
                  detail: c.backing?.iso_file,
                  badge: connected ? tr("Connected") : tr("Disconnected"),
                  menu: [
                    { label: tr("Insert ISO from datastore"), icon: "disc-3", onSelect: () => setHw({ kind: "insert", cdrom: k, label }) },
                    c.backing?.type === "ISO_FILE" && c.backing.iso_file && { label: tr("Eject ISO"), icon: "x", onSelect: () => setHw({ kind: "eject", cdrom: k, label, iso: c.backing!.iso_file! }) },
                    "-",
                    on && {
                      label: connected ? tr("Disconnect") : tr("Connect"),
                      icon: connected ? "unplug" : "plug",
                      onSelect: () =>
                        setHw({
                          kind: "device",
                          op: {
                            op: connected ? "disconnect" : "connect",
                            kind: "cdrom",
                            id: k,
                            label,
                          },
                        }),
                    },
                    on && "-",
                    {
                      label: tr("Remove CD/DVD drive"),
                      icon: "trash",
                      danger: true,
                      onSelect: () =>
                        setHw({
                          kind: "device",
                          op: { op: "remove", kind: "cdrom", id: k, label },
                        }),
                    },
                  ],
                };
              })}
            />
          )}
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

function List({
  rows,
  empty,
  add,
}: {
  rows: {
    key: string;
    title: string;
    meta: (string | undefined)[];
    detail?: string;
    badge?: string;
    menu?: MenuEntry[];
  }[];
  empty: string;
  add?: { label: string; onClick: () => void };
}) {
  return (
    <Card
      flush
      actions={
        add && (
          <Button onClick={add.onClick}>
            <Icon name="plus" />
            {add.label}
          </Button>
        )
      }
    >
      {rows.length === 0 ? (
        <p className="px-5 py-4 text-sm text-muted">{empty}</p>
      ) : (
        <ul className="divide-y divide-line text-sm">
          {rows.map((r) => (
            <li key={r.key} className="flex items-center gap-4 px-5 py-3">
              <span className="w-36 shrink-0 font-medium">{r.title}</span>
              <span className="w-64 shrink-0 truncate text-muted">
                {r.meta.filter(Boolean).join(" · ")}
              </span>
              <span
                className="min-w-0 flex-1 truncate font-mono text-[12.5px] text-muted"
                title={r.detail}
              >
                {r.detail}
              </span>
              {r.badge && (
                <Badge
                  tone={r.badge === tr("Connected") ? "accent" : "neutral"}
                >
                  {r.badge}
                </Badge>
              )}
              {r.menu && <ActionMenu items={() => r.menu!} />}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
