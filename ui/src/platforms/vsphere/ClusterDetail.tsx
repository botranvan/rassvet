/**
 * One vSphere cluster: overview (its hosts), DRS rules and groups (DrsRules.tsx), vSAN (health
 * tests, capacity, deduplication and compression, performance service, guest UNMAP through
 * `/api/platform/vim/<vc>/clusters/<id>/vsan/*`) and its vSphere Lifecycle Manager image
 * (vSphere Automation `esx/settings/clusters/<id>/*`: the desired image, compliance, compliance
 * checks, remediation, base image changes through a draft, image management).
 */
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useParams } from "react-router";
import { type Column, DataTable } from "@/components/DataTable";
import { ActionMenu } from "@/components/Menu";
import { Picker } from "@/components/Picker";
import { SimpleTable } from "@/components/SimpleTable";
import { Button, Card, Checkbox, Detail, ErrorNotice, Field, Icon, Input, Mono, PageHeader, type Status, StatusDot, Switch, Tabs } from "@/components/ui";
import { fmtDate } from "@/lib/format";
import { tr } from "@/lib/i18n";
import { useTab } from "@/lib/useTab";
import { PlatformAction, Usage } from "../vcf/common";
import { bytes, type Cluster, type Host, useVcenters, useVs, vim, vs, waitCisTask, waitTask } from "./api";
import { DrsRulesPanel } from "./DrsRules";
import { hostPath } from "./HostDetail";
import { PermissionsPanel } from "./Permissions";

const enc = encodeURIComponent;

export const clusterPath = (vc: string, cluster: string) => `/admin/vsphere/clusters/${enc(vc)}/${enc(cluster)}`;

type HealthTest = { id: string; name: string; health: string; description: string };
type HealthGroup = { id: string; name: string; health: string; tests: HealthTest[] };
type VsanHealth = { overall: string; description: string; groups: HealthGroup[] };
type VsanSpace = { total: number; free: number; uncommitted: number };
type VsanSettings = { enabled: boolean; dedup: boolean; compression: boolean; encryption: boolean; performance_service: boolean; unmap: boolean };

type Msg = { default_message?: string };
type Notification = { message?: Msg; resolution?: Msg };
type Software = {
  base_image?: { version: string; details?: { display_name?: string; display_version?: string; release_date?: string } };
  add_on?: { name: string; version: string; details?: { display_name?: string; display_version?: string; vendor?: string } } | null;
  components?: Record<string, { version: string; details?: { display_name?: string; vendor?: string } }>;
};
type Compliance = {
  status: "COMPLIANT" | "NON_COMPLIANT" | "INCOMPATIBLE" | "UNAVAILABLE" | string;
  impact?: string;
  scan_time?: string;
  compliant_hosts?: string[];
  non_compliant_hosts?: string[];
  incompatible_hosts?: string[];
  unavailable_hosts?: string[];
  notifications?: { info?: Notification[]; warnings?: Notification[]; errors?: Notification[] };
};
type BaseImage = { display_name: string; display_version: string; version: string; release_date?: string; kb?: string; summary?: string };
type Component = { name: string; display: string; vendor: string; version: string };

const healthStatus = (h: string): Status => (h === "green" ? "ok" : h === "yellow" ? "warn" : h === "red" ? "error" : "off");
const healthLabel = (h: string) => (h === "green" ? tr("Healthy") : h === "yellow" ? tr("Warning") : h === "red" ? tr("Error") : h || tr("Unknown"));

const COMPLIANCE: Record<string, { status: Status; label: string }> = {
  COMPLIANT: { status: "ok", label: "Compliant" },
  NON_COMPLIANT: { status: "warn", label: "Not compliant" },
  INCOMPATIBLE: { status: "error", label: "Incompatible" },
  UNAVAILABLE: { status: "off", label: "Not checked yet" },
};

const CONNECTION: Record<string, { status: Status; label: string }> = {
  CONNECTED: { status: "ok", label: "Connected" },
  DISCONNECTED: { status: "error", label: "Disconnected" },
  NOT_RESPONDING: { status: "error", label: "Not responding" },
};
const hostPower = (p?: string) => (p === "POWERED_ON" ? tr("Powered on") : p === "STANDBY" ? tr("Standby") : p === "POWERED_OFF" ? tr("Powered off") : (p ?? "—"));

const TABS = ["overview", "drs", "vsan", "image", "permissions"] as const;

export function ClusterDetail() {
  const { vc = "", cluster = "" } = useParams();
  const list = useVs<Cluster[]>(vc, "vcenter/cluster");
  const hosts = useVs<Host[]>(vc, `vcenter/host?clusters=${enc(cluster)}`);
  const vcs = useVcenters();
  const where = vcs.data?.find((v) => v.id === vc);
  const c = list.data?.find((x) => x.cluster === cluster);
  const [tab, setTab] = useTab(TABS, "overview");
  const hostName = (id: string) => hosts.data?.find((h) => h.host === id)?.name ?? id;
  const name = c?.name ?? cluster;
  return (
    <>
      <Link to="/admin/vsphere/clusters" className="mb-3 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink">
        <Icon name="arrow-left" className="size-3.5" />
        {tr("Clusters")}
      </Link>
      <PageHeader title={name} description={where && <span className="text-muted">{where.label}</span>} />
      <ErrorNotice error={list.error} className="mb-4" />
      {list.data && !c ? (
        <p className="text-sm text-muted">{tr("This cluster is not in the vCenter any more: it was deleted.")}</p>
      ) : (
        <>
          <Tabs
            value={tab}
            onChange={setTab}
            className="mb-5"
            tabs={[
              { id: "overview", label: tr("Overview") },
              { id: "drs", label: tr("DRS rules") },
              { id: "vsan", label: tr("vSAN") },
              { id: "image", label: tr("Image and updates") },
              { id: "permissions", label: tr("Permissions") },
            ]}
          />
          {tab === "overview" && (
            <section className="grid items-start gap-6 lg:grid-cols-2">
              <Card title={tr("Cluster")}>
                <dl>
                  <Detail label={tr("vSphere HA")}>{c ? (c.ha_enabled ? tr("On") : tr("Off")) : "—"}</Detail>
                  <Detail label={tr("DRS")}>{c ? (c.drs_enabled ? tr("On") : tr("Off")) : "—"}</Detail>
                  <Detail label={tr("ID")}>
                    <Mono>{cluster}</Mono>
                  </Detail>
                </dl>
              </Card>
              <Card flush title={tr("ESXi hosts ({n})", { n: hosts.data?.length ?? 0 })}>
                <ErrorNotice error={hosts.error} className="m-4" />
                {hosts.isPending ? (
                  <p className="px-5 py-4 text-sm text-muted">{tr("Loading…")}</p>
                ) : (
                  <SimpleTable
                    rows={hosts.data ?? []}
                    rowKey={(h) => h.host}
                    empty={hosts.data && tr("No hosts in this cluster.")}
                    minWidth="22rem"
                    columns={[
                      {
                        key: "name",
                        header: tr("Host"),
                        cell: (h) => (
                          <Link to={hostPath(vc, h.host)} className="font-medium text-cable hover:underline">
                            {h.name}
                          </Link>
                        ),
                        title: (h) => h.name,
                      },
                      {
                        key: "connection",
                        header: tr("Connection"),
                        width: "9.5rem",
                        cell: (h) => {
                          const s = CONNECTION[h.connection_state ?? ""];
                          return <StatusDot status={s?.status ?? "off"} label={s ? tr(s.label) : (h.connection_state ?? "—")} />;
                        },
                      },
                      ...(hosts.data?.some((h) => h.power_state) ? [{ key: "power", header: tr("Power"), width: "7.5rem", cell: (h: Host) => hostPower(h.power_state) }] : []),
                    ]}
                  />
                )}
              </Card>
            </section>
          )}
          {tab === "drs" && <DrsRulesPanel vc={vc} cluster={cluster} drsOn={c?.drs_enabled} />}
          {tab === "vsan" && <VsanPanel vc={vc} cluster={cluster} name={name} />}
          {tab === "image" && <ImagePanel vc={vc} cluster={cluster} name={name} hostName={hostName} hosts={hosts.data ?? []} />}
          {tab === "permissions" && <PermissionsPanel target={{ vc, type: "ClusterComputeResource", id: cluster, name }} />}
        </>
      )}
    </>
  );
}

// ------------------------------------------------------------------------------ vSAN

function VsanPanel({ vc, cluster, name }: { vc: string; cluster: string; name: string }) {
  const path = `clusters/${enc(cluster)}/vsan`;
  const settings = useQuery({ queryKey: ["vsphere", vc, "vim:vsan-settings", cluster], queryFn: () => vim.get<VsanSettings>(vc, `${path}/settings`), retry: false });
  const on = settings.data?.enabled;
  const space = useQuery({ queryKey: ["vsphere", vc, "vim:vsan-space", cluster], queryFn: () => vim.get<VsanSpace>(vc, `${path}/space`), retry: false, enabled: !!on });
  const [fresh, setFresh] = useState(false);
  const health = useQuery({ queryKey: ["vsphere", vc, "vim:vsan-health", cluster, fresh], queryFn: () => vim.get<VsanHealth>(vc, `${path}/health?fresh=${fresh}`), retry: false, enabled: !!on });
  const [editing, setEditing] = useState(false);
  if (settings.isPending) return <p className="text-sm text-muted">{tr("Loading…")}</p>;
  if (settings.error) return <ErrorNotice error={settings.error} />;
  if (!on) return <p className="text-sm text-muted">{tr("vSAN is not turned on for this cluster.")}</p>;
  const s = settings.data!;
  const sp = space.data;
  const used = sp ? sp.total - sp.free : 0;
  const tests = (health.data?.groups ?? []).flatMap((g) => g.tests.map((t) => ({ ...t, group: g.name })));
  const columns: Column<HealthTest & { group: string }>[] = [
    { key: "name", header: tr("Test"), cell: (t) => <span className="truncate font-medium" title={t.description}>{t.name}</span>, value: (t) => t.name },
    { key: "group", header: tr("Group"), width: "14rem", hideBelow: "md", cell: (t) => t.group, value: (t) => t.group },
    { key: "health", header: tr("Result"), width: "9rem", cell: (t) => <StatusDot status={healthStatus(t.health)} label={healthLabel(t.health)} />, value: (t) => ["red", "yellow", "green"].indexOf(t.health) },
  ];
  return (
    <div className="space-y-6">
      <section className="grid items-start gap-6 lg:grid-cols-2">
        <Card title={tr("Capacity")}>
          <ErrorNotice error={space.error} />
          {sp && (
            <div className="space-y-3">
              <Usage pct={sp.total ? (used / sp.total) * 100 : null} text={tr("{used} used of {total}", { used: bytes(used), total: bytes(sp.total) })} />
              <dl>
                <Detail label={tr("Free")}>{bytes(sp.free)}</Detail>
                <Detail label={tr("Promised to thin disks, not written")}>{bytes(sp.uncommitted)}</Detail>
              </dl>
            </div>
          )}
        </Card>
        <Card
          title={tr("Services")}
          actions={
            <Button className="h-8 px-2.5" onClick={() => setEditing(true)}>
              <Icon name="settings" />
              {tr("Edit")}
            </Button>
          }
        >
          <dl>
            <Detail label={tr("Deduplication and compression")}>{s.dedup ? tr("On") : s.compression ? tr("Compression only") : tr("Off")}</Detail>
            <Detail label={tr("Performance service")}>{s.performance_service ? tr("On") : tr("Off")}</Detail>
            <Detail label={tr("Guest TRIM/UNMAP")}>{s.unmap ? tr("On") : tr("Off")}</Detail>
            <Detail label={tr("Data-at-rest encryption")}>{s.encryption ? tr("On") : tr("Off")}</Detail>
          </dl>
        </Card>
      </section>
      <section>
        <div className="mb-2 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          <h2 className="text-sm font-semibold">{tr("Health")}</h2>
          {health.data && <StatusDot status={healthStatus(health.data.overall)} label={health.data.description || healthLabel(health.data.overall)} />}
        </div>
        <ErrorNotice error={health.error} className="mb-2" />
        <DataTable
          rows={health.data ? tests : undefined}
          columns={columns}
          rowKey={(t) => `${t.group}/${t.id}`}
          loading={health.isPending}
          tableId="vs-vsan-health"
          noun={tr("tests")}
          rowLabel={(t) => t.name}
          empty={tr("No health tests reported.")}
          toolbar={
            <Button className="h-9" disabled={health.isFetching} onClick={() => (fresh ? health.refetch() : setFresh(true))}>
              <Icon name="refresh" />
              {health.isFetching ? tr("Running tests…") : tr("Run tests again")}
            </Button>
          }
        />
      </section>
      {editing && <VsanSettingsDialog vc={vc} cluster={cluster} name={name} s={s} onClose={() => setEditing(false)} />}
    </div>
  );
}

function VsanSettingsDialog({ vc, cluster, name, s, onClose }: { vc: string; cluster: string; name: string; s: VsanSettings; onClose: () => void }) {
  const [dedup, setDedup] = useState(s.dedup);
  const [compression, setCompression] = useState(s.compression);
  const [perf, setPerf] = useState(s.performance_service);
  const [unmap, setUnmap] = useState(s.unmap);
  const efficiencyChanged = dedup !== s.dedup || compression !== s.compression;
  const body = {
    ...(efficiencyChanged ? { dedup, compression } : {}),
    ...(perf !== s.performance_service ? { performance_service: perf } : {}),
    ...(unmap !== s.unmap ? { unmap } : {}),
  };
  return (
    <PlatformAction
      scope="vsphere"
      size="md"
      onClose={onClose}
      title={tr("vSAN services of {name}", { name })}
      submitLabel={tr("Save")}
      canSubmit={Object.keys(body).length > 0}
      done={tr("vSAN settings saved")}
      run={async () => {
        const r = await vim.put<{ task: string }>(vc, `clusters/${enc(cluster)}/vsan/settings`, body);
        await waitTask(vc, r, 600_000);
        return r;
      }}
    >
      <Switch
        checked={dedup}
        onChange={(v) => {
          setDedup(v);
          if (v) setCompression(true);
        }}
        label={tr("Deduplication and compression")}
      />
      <Switch
        checked={compression}
        onChange={(v) => {
          setCompression(v);
          if (!v) setDedup(false);
        }}
        label={tr("Compression")}
      />
      {efficiencyChanged && <p className="text-xs text-[#9a6412] dark:text-led-amber">{tr("vSAN reformats every disk group one at a time to change this (all-flash clusters only). It can take hours and moves data off each disk group first.")}</p>}
      <Switch checked={perf} onChange={setPerf} label={tr("Performance service")} />
      <Switch checked={unmap} onChange={setUnmap} label={tr("Guest TRIM/UNMAP")} />
      {unmap !== s.unmap && <p className="text-xs text-muted">{tr("Virtual machines pick up the UNMAP change after a power off and on.")}</p>}
    </PlatformAction>
  );
}

// ---------------------------------------------------------------------- vLCM image

function messages(n?: Notification[]) {
  return (n ?? []).map((x) => x.message?.default_message).filter(Boolean) as string[];
}

function ImagePanel({ vc, cluster, name, hostName, hosts }: { vc: string; cluster: string; name: string; hostName: (id: string) => string; hosts: Host[] }) {
  const base = `esx/settings/clusters/${enc(cluster)}`;
  const enabled = useVs<{ enabled: boolean }>(vc, `${base}/enablement/software`, { retry: false });
  const managed = enabled.data?.enabled;
  const sw = useVs<Software>(managed ? vc : undefined, `${base}/software`, { retry: false });
  const comp = useVs<Compliance>(managed ? vc : undefined, `${base}/software/compliance`, { retry: false });
  // The list maps each draft id to its summary, whose only field is `metadata`.
  const drafts = useVs<Record<string, { metadata?: { owner?: string; status?: string; creation_time?: string } }>>(managed ? vc : undefined, `${base}/software/drafts`, { retry: false });
  const [op, setOp] = useState<"enable" | "scan" | "apply" | "base" | { remove: Component } | { discard: string } | null>(null);
  if (enabled.isPending) return <p className="text-sm text-muted">{tr("Loading…")}</p>;
  if (enabled.error) return <ErrorNotice error={enabled.error} />;
  if (!managed)
    return (
      <Card title={tr("Image management")}>
        <p className="mb-4 text-sm text-muted">{tr("This cluster is managed with baselines. Manage it with a single image to check and remediate every host against one ESXi version, add-on and components.")}</p>
        <Button variant="primary" onClick={() => setOp("enable")}>
          {tr("Manage with a single image")}
        </Button>
        {op === "enable" && <EnableDialog vc={vc} base={base} name={name} onClose={() => setOp(null)} />}
      </Card>
    );
  const s = sw.data;
  const components: Component[] = Object.entries(s?.components ?? {}).map(([k, v]) => ({ name: k, display: v.details?.display_name || k, vendor: v.details?.vendor ?? "", version: v.version }));
  const cp = comp.data;
  const st = cp ? (COMPLIANCE[cp.status] ?? { status: "off" as Status, label: cp.status }) : null;
  const errs = messages(cp?.notifications?.errors);
  const warns = messages(cp?.notifications?.warnings);
  const draftIds = Object.keys(drafts.data ?? {});
  const columns: Column<Component>[] = [
    { key: "display", header: tr("Component"), cell: (c) => <span className="truncate font-medium">{c.display}</span>, value: (c) => c.display },
    { key: "vendor", header: tr("Vendor"), width: "12rem", hideBelow: "md", cell: (c) => c.vendor || "—", value: (c) => c.vendor },
    { key: "version", header: tr("Version"), width: "14rem", mono: true, cell: (c) => c.version, value: (c) => c.version },
  ];
  // "2 · esx-01, esx-02": cut to one line, the full list on hover.
  const hostList = (label: string, ids?: string[]) => (ids && ids.length > 0 ? <Detail label={label}>{`${ids.length} · ${ids.map(hostName).join(", ")}`}</Detail> : null);
  return (
    <div className="space-y-6">
      <section className="grid items-start gap-6 lg:grid-cols-2">
        <Card
          title={tr("Desired image")}
          actions={
            <Button className="h-8 px-2.5" disabled={!s} onClick={() => setOp("base")}>
              <Icon name="pencil" />
              {tr("Change ESXi version")}
            </Button>
          }
        >
          <ErrorNotice error={sw.error} />
          {s && (
            <dl>
              <Detail label={tr("ESXi version")}>{s.base_image ? `${s.base_image.details?.display_version || s.base_image.version}` : "—"}</Detail>
              <Detail label={tr("Released")}>{s.base_image?.details?.release_date ? fmtDate(s.base_image.details.release_date) : "—"}</Detail>
              <Detail label={tr("Vendor add-on")}>{s.add_on ? `${s.add_on.details?.display_name || s.add_on.name} ${s.add_on.details?.display_version || s.add_on.version}` : tr("None")}</Detail>
              <Detail label={tr("Components")}>{components.length}</Detail>
            </dl>
          )}
        </Card>
        <Card
          title={tr("Compliance")}
          actions={
            <span className="flex gap-2">
              <Button className="h-8 px-2.5" onClick={() => setOp("scan")}>
                <Icon name="refresh" />
                {tr("Check compliance")}
              </Button>
              <Button className="h-8 px-2.5" variant="primary" disabled={!cp || cp.status === "COMPLIANT" || cp.status === "INCOMPATIBLE"} onClick={() => setOp("apply")}>
                {tr("Remediate")}
              </Button>
            </span>
          }
        >
          <ErrorNotice error={comp.error} />
          {cp && st && (
            <dl>
              <Detail label={tr("Status")}>
                <StatusDot status={st.status} label={tr(st.label)} />
              </Detail>
              <Detail label={tr("Last checked")}>{cp.scan_time ? fmtDate(cp.scan_time) : "—"}</Detail>
              {cp.impact && cp.impact !== "NO_IMPACT" && <Detail label={tr("Impact")}>{cp.impact === "REBOOT_REQUIRED" ? tr("Hosts restart") : cp.impact === "MAINTENANCE_MODE_REQUIRED" ? tr("Hosts enter maintenance mode") : cp.impact}</Detail>}
              {hostList(tr("Not compliant"), cp.non_compliant_hosts)}
              {hostList(tr("Incompatible"), cp.incompatible_hosts)}
              {hostList(tr("Not checked"), cp.unavailable_hosts)}
            </dl>
          )}
          {[...errs.map((m) => ["error", m]), ...warns.map((m) => ["warn", m])].map(([k, m], i) => (
            <p key={i} className={k === "error" ? "mt-2 text-sm text-led-red" : "mt-2 text-sm text-[#9a6412] dark:text-led-amber"}>
              {m}
            </p>
          ))}
        </Card>
      </section>
      {draftIds.length > 0 && (
        <Card flush title={tr("Unfinished image changes")}>
          <SimpleTable
            rows={draftIds}
            rowKey={(d) => d}
            minWidth="26rem"
            columns={[
              { key: "id", header: tr("Draft"), mono: true, cell: (d) => d },
              { key: "owner", header: tr("Owner"), cell: (d) => drafts.data?.[d]?.metadata?.owner || "—" },
              { key: "created", header: tr("Created"), width: "11rem", cell: (d) => fmtDate(drafts.data?.[d]?.metadata?.creation_time) ?? "—" },
              {
                key: "actions",
                header: "",
                width: "4rem",
                wrap: true,
                className: "text-right",
                cell: (d) => <ActionMenu label={tr("Actions for {name}", { name: tr("Draft {id}", { id: d }) })} items={[{ label: tr("Discard"), icon: "trash", danger: true, onSelect: () => setOp({ discard: d }) }]} />,
              },
            ]}
          />
        </Card>
      )}
      <DataTable
        rows={components}
        columns={columns}
        rowKey={(c) => c.name}
        tableId="vs-image-components"
        noun={tr("components")}
        rowLabel={(c) => c.display}
        empty={tr("No extra components in the image.")}
        onRefresh={() => sw.refetch()}
        refreshing={sw.isFetching}
        rowActions={(c) => [{ label: tr("Remove from image"), icon: "trash", danger: true, onSelect: () => setOp({ remove: c }) }]}
      />
      {op === "scan" && <ScanDialog vc={vc} base={base} name={name} onClose={() => setOp(null)} />}
      {op === "apply" && cp && <ApplyDialog vc={vc} base={base} name={name} c={cp} hosts={hosts} onClose={() => setOp(null)} />}
      {op === "base" && s && <BaseImageDialog vc={vc} base={base} name={name} current={s.base_image?.version} onClose={() => setOp(null)} />}
      {op && typeof op === "object" && "remove" in op && <RemoveComponentDialog vc={vc} base={base} c={op.remove} onClose={() => setOp(null)} />}
      {op && typeof op === "object" && "discard" in op && <DiscardDialog vc={vc} base={base} draft={op.discard} onClose={() => setOp(null)} />}
    </div>
  );
}

function EnableDialog({ vc, base, name, onClose }: { vc: string; base: string; name: string; onClose: () => void }) {
  const [ok, setOk] = useState(false);
  return (
    <PlatformAction
      scope="vsphere"
      danger
      onClose={onClose}
      title={tr("Manage {name} with a single image", { name })}
      submitLabel={tr("Manage with an image")}
      canSubmit={ok}
      done={tr("The cluster is managed with an image")}
      run={async () => {
        const task = await vs.put<string>(vc, `${base}/enablement/software?vmw-task=true`, { skip_software_check: false });
        await waitCisTask(vc, task, 600_000);
        return task;
      }}
    >
      <p className="text-sm">{tr("vCenter builds the image from the software on the hosts and checks that every host can use it. Baselines no longer apply to this cluster.")}</p>
      <Checkbox checked={ok} onChange={setOk}>
        {tr("I understand this cannot be switched back to baselines.")}
      </Checkbox>
    </PlatformAction>
  );
}

function ScanDialog({ vc, base, name, onClose }: { vc: string; base: string; name: string; onClose: () => void }) {
  return (
    <PlatformAction
      scope="vsphere"
      onClose={onClose}
      title={tr("Check compliance of {name}", { name })}
      submitLabel={tr("Check")}
      done={tr("Compliance checked")}
      run={async () => {
        const task = await vs.post<string>(vc, `${base}/software?action=scan&vmw-task=true`);
        await waitCisTask(vc, task, 600_000);
        return task;
      }}
    >
      <p className="text-sm">{tr("vCenter compares the software on every host with the desired image. Hosts keep running.")}</p>
    </PlatformAction>
  );
}

function ApplyDialog({ vc, base, name, c, hosts, onClose }: { vc: string; base: string; name: string; c: Compliance; hosts: Host[]; onClose: () => void }) {
  const [eula, setEula] = useState(false);
  const targets = c.non_compliant_hosts ?? [];
  const [only, setOnly] = useState("*");
  return (
    <PlatformAction
      scope="vsphere"
      danger
      size="md"
      onClose={onClose}
      title={tr("Remediate {name}", { name })}
      submitLabel={tr("Remediate")}
      canSubmit={eula}
      done={(r) => (r === "running" ? tr("Remediation started; it keeps running in vCenter") : tr("Hosts remediated"))}
      run={async () => {
        const task = await vs.post<string>(vc, `${base}/software?action=apply&vmw-task=true`, { accept_eula: true, ...(only !== "*" ? { hosts: [only] } : {}) });
        return waitCisTask(vc, task, 900_000);
      }}
    >
      <p className="text-sm">{tr("Each host enters maintenance mode, has the image installed and restarts if needed, one host at a time. Running virtual machines move to other hosts when DRS is fully automated; otherwise move or power them off first.")}</p>
      <Field label={tr("Hosts")}>
        {(id) => (
          <Picker
            id={id}
            value={only}
            onChange={setOnly}
            options={[{ value: "*", label: tr("Every host that is not compliant ({n})", { n: targets.length }) }, ...targets.map((h) => ({ value: h, label: hosts.find((x) => x.host === h)?.name ?? h }))]}
          />
        )}
      </Field>
      <Checkbox checked={eula} onChange={setEula}>
        {tr("I accept the VMware End User License Agreement for the software in the image.")}
      </Checkbox>
    </PlatformAction>
  );
}

/** A new base image through a draft: create, set the base image, commit (the draft is discarded on failure). */
function BaseImageDialog({ vc, base, name, current, onClose }: { vc: string; base: string; name: string; current?: string; onClose: () => void }) {
  const images = useVs<BaseImage[]>(vc, "esx/settings/depot-content/base-images");
  const [version, setVersion] = useState("");
  const [message, setMessage] = useState("");
  const options = (images.data ?? [])
    .slice()
    .sort((a, b) => (b.release_date ?? "").localeCompare(a.release_date ?? ""))
    .map((i) => ({ value: i.version, label: `${i.display_name} ${i.display_version}${i.version === current ? ` (${tr("current")})` : ""}` }));
  return (
    <PlatformAction
      scope="vsphere"
      size="md"
      onClose={onClose}
      title={tr("ESXi version of {name}", { name })}
      submitLabel={tr("Save image")}
      canSubmit={!!version && version !== current && message.length <= 200}
      done={tr("Image saved; check compliance, then remediate the hosts")}
      run={async () => {
        const draft = await vs.post<string>(vc, `${base}/software/drafts`);
        try {
          await vs.put(vc, `${base}/software/drafts/${enc(draft)}/software/base-image`, { version });
          const task = await vs.post<string>(vc, `${base}/software/drafts/${enc(draft)}?action=commit&vmw-task=true`, message ? { message } : {});
          await waitCisTask(vc, task);
          return task;
        } catch (e) {
          await vs.del(vc, `${base}/software/drafts/${enc(draft)}`).catch(() => undefined);
          throw e;
        }
      }}
    >
      <Field label={tr("ESXi version")} hint={tr("Base images in the vCenter depot.")}>
        {(id) => <Picker id={id} value={version} onChange={setVersion} options={options} loading={images.isPending} emptyText={tr("No base images in the depot.")} />}
      </Field>
      <ErrorNotice error={images.error} />
      <Field label={tr("Note (optional)")}>{(id) => <Input id={id} value={message} maxLength={200} onChange={(e) => setMessage(e.target.value)} />}</Field>
      <p className="text-xs text-muted">{tr("Saving changes only the desired image. Hosts change when you remediate.")}</p>
    </PlatformAction>
  );
}

function RemoveComponentDialog({ vc, base, c, onClose }: { vc: string; base: string; c: Component; onClose: () => void }) {
  return (
    <PlatformAction
      scope="vsphere"
      danger
      onClose={onClose}
      title={tr("Remove {name} from the image", { name: c.display })}
      submitLabel={tr("Remove")}
      done={tr("Component removed from the image")}
      run={async () => {
        const draft = await vs.post<string>(vc, `${base}/software/drafts`);
        try {
          await vs.del(vc, `${base}/software/drafts/${enc(draft)}/software/components/${enc(c.name)}`);
          const task = await vs.post<string>(vc, `${base}/software/drafts/${enc(draft)}?action=commit&vmw-task=true`, {});
          await waitCisTask(vc, task);
          return task;
        } catch (e) {
          await vs.del(vc, `${base}/software/drafts/${enc(draft)}`).catch(() => undefined);
          throw e;
        }
      }}
    >
      <p className="text-sm">{tr("Hosts keep {name} {version} until you remediate them.", { name: c.display, version: c.version })}</p>
    </PlatformAction>
  );
}

function DiscardDialog({ vc, base, draft, onClose }: { vc: string; base: string; draft: string; onClose: () => void }) {
  return (
    <PlatformAction scope="vsphere" danger onClose={onClose} title={tr("Discard draft {id}", { id: draft })} submitLabel={tr("Discard")} done={tr("Draft discarded")} run={() => vs.del(vc, `${base}/software/drafts/${enc(draft)}`)}>
      <p className="text-sm">{tr("The unsaved image changes in this draft are lost.")}</p>
    </PlatformAction>
  );
}
