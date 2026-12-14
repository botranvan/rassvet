import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { ActionMenu } from "@/components/Menu";
import { Badge, Button, Card, Detail, ErrorNotice, Icon, Mono, PageHeader, StatusDot, Tabs } from "@/components/ui";
import { tr } from "@/lib/i18n";
import { type GuestIdentity, type VmInfo, bytes, guestLabel, mib, powerLabel, powerTone, useVcenters, useVs, useVsInvalidate } from "./api";
import { useVmActions } from "./vmActions";

type Tab = "overview" | "disks" | "nics" | "cdroms";

export default function VmDetail() {
  const { vc = "", vm = "" } = useParams();
  const navigate = useNavigate();
  const info = useVs<VmInfo>(vc, `vcenter/vm/${encodeURIComponent(vm)}`, { refetchInterval: 15_000 });
  const on = info.data?.power_state === "POWERED_ON";
  // Needs VMware Tools in the guest; vCenter answers an error otherwise (not worth a retry).
  const guest = useVs<GuestIdentity>(on ? vc : undefined, `vcenter/vm/${encodeURIComponent(vm)}/guest/identity`, { retry: false, refetchInterval: 30_000 });
  const vcs = useVcenters();
  const invalidate = useVsInvalidate();
  const actions = useVmActions(() => navigate("/vsphere/vms"));
  const [tab, setTab] = useState<Tab>("overview");
  const v = info.data;
  const where = vcs.data?.find((x) => x.id === vc);
  const ref = v && { vc, vm, name: v.name, power_state: v.power_state, cpu_count: v.cpu?.count, memory_size_MiB: v.memory?.size_MiB };
  const disks = Object.entries(v?.disks ?? {});
  const nics = Object.entries(v?.nics ?? {});
  const cdroms = Object.entries(v?.cdroms ?? {});

  return (
    <>
      <Link to="/vsphere/vms" className="mb-3 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink">
        <Icon name="arrow-left" className="size-3.5" />
        {tr("Virtual machines")}
      </Link>
      <PageHeader
        title={v?.name ?? tr("Virtual machine")}
        description={
          v && (
            <span className="inline-flex flex-wrap items-center gap-2">
              <StatusDot status={powerTone(v.power_state)} label={powerLabel(v.power_state)} />
              <span>
                · {guestLabel(v.guest_OS)} · {tr("{n} vCPUs", { n: v.cpu?.count ?? "—" })} · {mib(v.memory?.size_MiB)}
                {where && vcs.many ? ` · ${where.label}` : ""}
              </span>
            </span>
          )
        }
        actions={
          ref && (
            <>
              <Button onClick={() => actions.console(ref)} disabled={!on || !!actions.readOnly} title={actions.readOnly || undefined}>
                <Icon name="monitor" />
                {tr("Remote console")}
              </Button>
              <ActionMenu variant="button" items={() => actions.menu(ref, invalidate)} />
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
              { id: "disks", label: tr("Disks ({n})", { n: disks.length }) },
              { id: "nics", label: tr("Network adapters ({n})", { n: nics.length }) },
              { id: "cdroms", label: tr("CD/DVD drives ({n})", { n: cdroms.length }) },
            ]}
          />
          {tab === "overview" && (
            <section className="grid items-start gap-6 lg:grid-cols-2">
              <Card title={tr("Details")}>
                <dl>
                  <Detail label={tr("Name")}>{v.name}</Detail>
                  <Detail label={tr("ID")}>
                    <Mono>{vm}</Mono>
                  </Detail>
                  <Detail label={tr("Guest OS")}>{guestLabel(v.guest_OS)}</Detail>
                  <Detail label={tr("Firmware")}>{v.boot?.type ?? "—"}</Detail>
                  <Detail label={tr("Hardware version")}>{v.hardware?.version?.replace("VMX_", "") ?? "—"}</Detail>
                  <Detail label={tr("Instance UUID")}>
                    <Mono>{v.identity?.instance_uuid ?? "—"}</Mono>
                  </Detail>
                  <Detail label={tr("vCenter Server")}>{where?.fqdn ?? vc}</Detail>
                </dl>
              </Card>
              <div className="space-y-6">
                <Card title={tr("Guest")}>
                  {!on ? (
                    <p className="text-sm text-muted">{tr("Shown while the virtual machine is powered on.")}</p>
                  ) : guest.data ? (
                    <dl>
                      <Detail label={tr("Host name")}>{guest.data.host_name ?? "—"}</Detail>
                      <Detail label={tr("IP address")}>
                        <Mono>{guest.data.ip_address ?? "—"}</Mono>
                      </Detail>
                      <Detail label={tr("Operating system")}>{guest.data.full_name?.default_message ?? guest.data.family ?? "—"}</Detail>
                    </dl>
                  ) : (
                    <p className="text-sm text-muted">{guest.isPending ? tr("Loading…") : tr("Not reported: VMware Tools isn't running in the guest.")}</p>
                  )}
                </Card>
                <Card title={tr("Hardware")}>
                  <dl>
                    <Detail label={tr("vCPUs")}>
                      {v.cpu?.count ?? "—"}
                      {v.cpu?.cores_per_socket && v.cpu.cores_per_socket > 1 ? <span className="text-muted"> · {tr("{n} cores per socket", { n: v.cpu.cores_per_socket })}</span> : null}
                    </Detail>
                    <Detail label={tr("Memory")}>{mib(v.memory?.size_MiB)}</Detail>
                    <Detail label={tr("Hot add")}>
                      {[v.cpu?.hot_add_enabled && tr("CPU"), v.memory?.hot_add_enabled && tr("memory")].filter(Boolean).join(", ") || tr("Off")}
                    </Detail>
                    <Detail label={tr("Disks")}>{bytes(disks.reduce((a, [, d]) => a + (d.capacity ?? 0), 0))}</Detail>
                  </dl>
                </Card>
              </div>
            </section>
          )}
          {tab === "disks" && (
            <List
              empty={tr("No disks.")}
              rows={disks.map(([k, d]) => ({ key: k, title: d.label ?? k, meta: [d.type, bytes(d.capacity)], detail: d.backing?.vmdk_file }))}
            />
          )}
          {tab === "nics" && (
            <List
              empty={tr("No network adapters.")}
              rows={nics.map(([k, n]) => ({
                key: k,
                title: n.label ?? k,
                meta: [n.backing?.network_name ?? n.backing?.network, n.type],
                detail: n.mac_address,
                badge: n.state === "CONNECTED" ? tr("Connected") : tr("Disconnected"),
              }))}
            />
          )}
          {tab === "cdroms" && (
            <List
              empty={tr("No CD/DVD drives.")}
              rows={cdroms.map(([k, c]) => ({
                key: k,
                title: c.label ?? k,
                meta: [c.backing?.type?.replace(/_/g, " ").toLowerCase()],
                detail: c.backing?.iso_file,
                badge: c.state === "CONNECTED" ? tr("Connected") : tr("Disconnected"),
              }))}
            />
          )}
        </>
      )}
      {actions.dialogs}
    </>
  );
}

function List({ rows, empty }: { rows: { key: string; title: string; meta: (string | undefined)[]; detail?: string; badge?: string }[]; empty: string }) {
  return (
    <Card flush>
      {rows.length === 0 ? (
        <p className="px-5 py-4 text-sm text-muted">{empty}</p>
      ) : (
        <ul className="divide-y divide-line text-sm">
          {rows.map((r) => (
            <li key={r.key} className="flex items-center gap-4 px-5 py-3">
              <span className="w-36 shrink-0 font-medium">{r.title}</span>
              <span className="w-64 shrink-0 truncate text-muted">{r.meta.filter(Boolean).join(" · ")}</span>
              <span className="min-w-0 flex-1 truncate font-mono text-[12.5px] text-muted" title={r.detail}>
                {r.detail}
              </span>
              {r.badge && <Badge tone={r.badge === tr("Connected") ? "accent" : "neutral"}>{r.badge}</Badge>}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
