/**
 * An ESXi host as vCenter sees it (vim25 `/api/platform/vim/<vc>/hosts/<host>/details`):
 * hardware, ESXi version, usage, physical adapters, services (start / stop / restart, startup
 * policy), PCI passthrough, performance and events.
 */
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useParams } from "react-router";
import { type Column, DataTable } from "@/components/DataTable";
import { Picker } from "@/components/Picker";
import { SimpleTable } from "@/components/SimpleTable";
import { Badge, Card, Detail, ErrorNotice, Icon, Mono, PageHeader, StatusDot, Tabs } from "@/components/ui";
import { PermissionsPanel } from "./Permissions";
import { fmtDate } from "@/lib/format";
import { tr } from "@/lib/i18n";
import { useTab } from "@/lib/useTab";
import { PlatformAction, Usage } from "../vcf/common";
import { bytes, useVcenters, vim } from "./api";
import { HostPciPanel } from "./DirectPath";
import { NetworkingPanel, StoragePanel } from "./HostConfig";
import { PerformancePanel } from "./Performance";
import { EventsPanel } from "./vimActions";

const enc = encodeURIComponent;

type Nic = { device: string; mac: string; driver: string; speed_mb: number | null; full_duplex: boolean | null };
type Service = { key: string; label: string; running: boolean; policy: string; required: boolean };
type Details = {
  name: string;
  vendor: string;
  model: string;
  cpu_model: string;
  cpu_mhz: number;
  cpu_packages: number;
  cpu_cores: number;
  cpu_threads: number;
  memory_bytes: number;
  product: string;
  version: string;
  build: string;
  connection_state: string;
  power_state: string;
  maintenance: boolean;
  boot_time: string | null;
  uptime_seconds: number | null;
  cpu_usage_mhz: number | null;
  memory_usage_mb: number | null;
  nics: Nic[];
  services: Service[];
};

export const hostPath = (vc: string, host: string) => `/admin/vsphere/hosts/${enc(vc)}/${enc(host)}`;

const POLICIES = [
  { value: "on", label: "Start and stop with host" },
  { value: "automatic", label: "Start and stop with firewall ports" },
  { value: "off", label: "Start and stop manually" },
];

function uptime(s: number | null) {
  if (s == null) return "—";
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  return d > 0 ? tr("{d} d {h} h", { d, h }) : tr("{h} h {m} min", { h, m: Math.floor((s % 3600) / 60) });
}

function speed(n: Nic) {
  if (n.speed_mb == null) return <StatusDot status="error" label={tr("Link down")} />;
  const s = n.speed_mb >= 1000 ? `${n.speed_mb / 1000} Gb/s` : `${n.speed_mb} Mb/s`;
  return <StatusDot status="ok" label={n.full_duplex === false ? `${s} ${tr("half duplex")}` : s} />;
}

type Op = { svc: Service; action?: "start" | "stop" | "restart"; policy?: string };

const TABS = ["overview", "services", "networking", "storage", "pci", "performance", "events", "permissions"] as const;

export function HostDetail() {
  const { vc = "", host = "" } = useParams();
  const q = useQuery({ queryKey: ["vsphere", vc, "vim:host", host], queryFn: () => vim.get<Details>(vc, `hosts/${enc(host)}/details`), retry: false, refetchInterval: 30_000 });
  const vcs = useVcenters();
  const where = vcs.data?.find((v) => v.id === vc);
  const [tab, setTab] = useTab(TABS, "overview");
  const [op, setOp] = useState<Op | null>(null);
  const d = q.data;
  const ref = { vc, vm: host, name: d?.name ?? host };
  const cpuTotal = d ? d.cpu_mhz * d.cpu_cores : 0;
  const memMb = d ? d.memory_bytes / 1024 / 1024 : 0;
  const svcColumns: Column<Service>[] = [
    { key: "label", header: tr("Service"), cell: (s) => <span className="truncate font-medium">{s.label}</span>, value: (s) => s.label },
    { key: "key", header: tr("Key"), width: "10rem", hideBelow: "md", mono: true, cell: (s) => s.key, value: (s) => s.key },
    { key: "running", header: tr("State"), width: "9rem", cell: (s) => <StatusDot status={s.running ? "ok" : "off"} label={s.running ? tr("Running") : tr("Stopped")} />, value: (s) => (s.running ? 1 : 0) },
    { key: "policy", header: tr("Startup policy"), width: "16rem", hideBelow: "sm", cell: (s) => tr(POLICIES.find((p) => p.value === s.policy)?.label ?? s.policy), value: (s) => s.policy },
  ];
  return (
    <>
      <Link to="/admin/vsphere/hosts" className="mb-3 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink">
        <Icon name="arrow-left" />
        {tr("ESXi hosts")}
      </Link>
      <PageHeader
        title={d?.name ?? host}
        description={
          d && (
            <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <StatusDot status={d.connection_state === "connected" ? "ok" : "error"} label={d.connection_state === "connected" ? tr("Connected") : d.connection_state} />
              {d.maintenance && <Badge tone="warn">{tr("In maintenance")}</Badge>}
              <span className="text-muted">· {d.product || "—"}</span>
              {where && <span className="text-muted">· {where.label}</span>}
            </span>
          )
        }
      />
      <ErrorNotice error={q.error} className="mb-4" />
      {q.isPending && <p className="text-sm text-muted">{tr("Loading…")}</p>}
      {d && (
        <>
          <Tabs
            value={tab}
            onChange={setTab}
            className="mb-5"
            tabs={[
              { id: "overview", label: tr("Overview") },
              { id: "services", label: tr("Services ({n})", { n: d.services.length }) },
              { id: "networking", label: tr("Networking") },
              { id: "storage", label: tr("Storage") },
              { id: "pci", label: tr("PCI devices") },
              { id: "performance", label: tr("Performance") },
              { id: "events", label: tr("Events") },
              { id: "permissions", label: tr("Permissions") },
            ]}
          />
          {tab === "overview" && (
            <section className="grid items-start gap-6 lg:grid-cols-2">
              <div className="space-y-6">
                <Card title={tr("Hardware")}>
                  <dl>
                    <Detail label={tr("Model")}>{[d.vendor, d.model].filter(Boolean).join(" ") || "—"}</Detail>
                    <Detail label={tr("Processor")}>{d.cpu_model || "—"}</Detail>
                    <Detail label={tr("CPU")}>{tr("{p} sockets · {c} cores · {t} threads · {mhz} MHz", { p: d.cpu_packages, c: d.cpu_cores, t: d.cpu_threads, mhz: d.cpu_mhz.toLocaleString() })}</Detail>
                    <Detail label={tr("Memory")}>{bytes(d.memory_bytes)}</Detail>
                  </dl>
                </Card>
                <Card title={tr("ESXi")}>
                  <dl>
                    <Detail label={tr("Version")}>{d.version ? `${d.version} (${tr("build {b}", { b: d.build })})` : "—"}</Detail>
                    <Detail label={tr("Booted")}>{d.boot_time ? fmtDate(d.boot_time) : "—"}</Detail>
                    <Detail label={tr("Uptime")}>{uptime(d.uptime_seconds)}</Detail>
                    <Detail label={tr("ID")}>
                      <Mono>{host}</Mono>
                    </Detail>
                  </dl>
                </Card>
              </div>
              <div className="space-y-6">
                <Card title={tr("Usage")}>
                  <div className="space-y-4">
                    <Usage pct={d.cpu_usage_mhz != null && cpuTotal ? Math.round((d.cpu_usage_mhz / cpuTotal) * 100) : null} text={tr("CPU {used} of {total}", { used: `${(d.cpu_usage_mhz ?? 0).toLocaleString()} MHz`, total: `${cpuTotal.toLocaleString()} MHz` })} />
                    <Usage pct={d.memory_usage_mb != null && memMb ? Math.round((d.memory_usage_mb / memMb) * 100) : null} text={tr("Memory {used} of {total}", { used: bytes((d.memory_usage_mb ?? 0) * 1024 * 1024), total: bytes(d.memory_bytes) })} />
                  </div>
                </Card>
                <Card flush title={tr("Physical adapters ({n})", { n: d.nics.length })}>
                  <SimpleTable
                    rows={d.nics}
                    rowKey={(n) => n.device}
                    empty={tr("None reported.")}
                    minWidth="28rem"
                    columns={[
                      { key: "device", header: tr("Device"), width: "6.5rem", cell: (n) => <span className="font-medium">{n.device}</span>, title: (n) => n.device },
                      { key: "mac", header: tr("MAC address"), width: "10.5rem", mono: true, cell: (n) => n.mac || "—" },
                      { key: "driver", header: tr("Driver"), cell: (n) => n.driver || "—" },
                      { key: "speed", header: tr("Link speed"), width: "10rem", cell: speed },
                    ]}
                  />
                </Card>
              </div>
            </section>
          )}
          {tab === "services" && (
            <DataTable
              rows={d.services}
              columns={svcColumns}
              rowKey={(s) => s.key}
              tableId="vs-host-services"
              noun={tr("services")}
              rowLabel={(s) => s.label}
              empty={tr("No services.")}
              onRefresh={() => q.refetch()}
              refreshing={q.isFetching}
              rowActions={(s) => [
                !s.running && { label: tr("Start"), icon: "play", onSelect: () => setOp({ svc: s, action: "start" }) },
                s.running && { label: tr("Restart"), icon: "refresh", onSelect: () => setOp({ svc: s, action: "restart" }) },
                s.running && { label: tr("Stop"), icon: "pause", danger: true, disabled: s.required ? tr("Required by ESXi") : undefined, onSelect: () => setOp({ svc: s, action: "stop" }) },
                "-",
                { label: tr("Startup policy…"), icon: "settings", onSelect: () => setOp({ svc: s, policy: s.policy }) },
              ]}
            />
          )}
          {tab === "networking" && <NetworkingPanel vc={vc} host={host} />}
          {tab === "storage" && <StoragePanel vc={vc} host={host} />}
          {tab === "pci" && <HostPciPanel vc={vc} host={host} hostName={d.name ?? host} />}
          {tab === "performance" && <PerformancePanel vc={vc} type="HostSystem" entity={host} />}
          {tab === "events" && <EventsPanel vm={ref} type="HostSystem" />}
          {tab === "permissions" && <PermissionsPanel target={{ vc, type: "HostSystem", id: host, name: d.name ?? host }} />}
        </>
      )}
      {op && d && <ServiceDialog vc={vc} host={host} hostName={d.name} op={op} onClose={() => setOp(null)} />}
    </>
  );
}

const SSH_KEYS = ["TSM-SSH", "TSM"];

function ServiceDialog({ vc, host, hostName, op, onClose }: { vc: string; host: string; hostName: string; op: Op; onClose: () => void }) {
  const [policy, setPolicy] = useState(op.policy ?? "off");
  const s = op.svc;
  const verb = { start: tr("Start"), stop: tr("Stop"), restart: tr("Restart") };
  const title = op.action ? tr("{verb} {service} on {host}?", { verb: verb[op.action], service: s.label, host: hostName }) : tr("Startup policy of {service}", { service: s.label });
  const done = op.action ? tr("{service}: {verb} done", { service: s.label, verb: verb[op.action].toLowerCase() }) : tr("{service} startup policy updated", { service: s.label });
  return (
    <PlatformAction
      scope="vsphere"
      danger={op.action === "stop" || (op.action === "start" && SSH_KEYS.includes(s.key))}
      onClose={onClose}
      title={title}
      submitLabel={op.action ? verb[op.action] : tr("Save")}
      canSubmit={!!op.action || policy !== s.policy}
      done={done}
      run={() => vim.post(vc, `hosts/${enc(host)}/services/${enc(s.key)}`, op.action ? { action: op.action } : { policy })}
    >
      {op.action ? (
        <p className="text-sm">
          {op.action === "start" && SSH_KEYS.includes(s.key)
            ? tr("Opens shell access to the host. Stop it again when you are done; ESXi shows a warning while it runs.")
            : op.action === "stop"
              ? tr("Clients using {service} on this host lose it until it is started again.", { service: s.label })
              : tr("The service restarts on {host}.", { host: hostName })}
        </p>
      ) : (
        <Picker value={policy} onChange={setPolicy} aria-label={tr("Startup policy")} options={POLICIES.map((p) => ({ value: p.value, label: tr(p.label) }))} />
      )}
    </PlatformAction>
  );
}
