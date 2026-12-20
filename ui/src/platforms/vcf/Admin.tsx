/**
 * SDDC Manager administration:
 * - Upgrades: what each domain / cluster can be upgraded to (`/v1/system/upgradables`), prechecks
 *   (check sets, `/v1/system/check-sets`, VCF 5.2 and 9.x), upgrade now or at a time
 *   (`/v1/upgrades`), reschedule.
 * - Health checks (`/v1/system/health-summary`), the result tar.gz through vcf-ops.
 * - Settings: DNS and NTP servers (validated first), depot account.
 * - License keys, users and roles, cluster images (vLCM personalities).
 */
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { type Column, DataTable } from "@/components/DataTable";
import { Picker } from "@/components/Picker";
import { Badge, Button, Card, Checkbox, Detail, ErrorNotice, Field, Icon, Input, PageHeader, Switch } from "@/components/ui";
import { ApiError, api, withCloud } from "@/lib/api";
import { fmtDate } from "@/lib/format";
import { tr } from "@/lib/i18n";
import { type Cluster, type Domain, type Task, type Vcenter, inProgress, useVcfList, vcf, words } from "./api";
import { VcfAction, VcfStatus } from "./common";
import { domainPath } from "./Inventory";
import { bundlePath, taskPath } from "./Resources";
import { validate } from "./validation";
import { useNewParam } from "@/lib/useTab";

type Json = Parameters<typeof api.post>[1];
const enc = encodeURIComponent;
const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const HOST = /^(?=.{1,253}$)[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;

/** Names of domains and clusters by id; `link` makes a domain's name a link to its page. */
function useNames() {
  const d = useVcfList<Domain>("domains");
  const c = useVcfList<Cluster>("clusters");
  const name = (id?: string) => (d.data ?? []).find((x) => x.id === id)?.name ?? (c.data ?? []).find((x) => x.id === id)?.name ?? id ?? "—";
  const link = (id?: string) =>
    id && (d.data ?? []).some((x) => x.id === id) ? (
      <Link to={domainPath(id)} className="text-cable hover:underline">
        {name(id)}
      </Link>
    ) : (
      name(id)
    );
  return { name, link };
}

// ------------------------------------------------------------------ Upgrades

interface Upgradable {
  bundleId?: string;
  bundleType?: string;
  status?: string;
  resource?: { resourceId?: string; type?: string };
  softwareComponents?: ({ type?: string; name?: string; fromVersion?: string; toVersion?: string; version?: string } | string)[];
}

interface Upgrade {
  id: string;
  bundleId?: string;
  resourceType?: string;
  status?: string;
  taskId?: string;
  resourceUpgradeSpecs?: { resourceId?: string; scheduledTimestamp?: string; upgradeNow?: boolean }[];
}

const component = (c: NonNullable<Upgradable["softwareComponents"]>[number]) =>
  typeof c === "string" ? c : [words(c.type ?? c.name), c.toVersion ?? c.version].filter(Boolean).join(" ");

export function Upgrades() {
  const names = useNames();
  const bundles = useVcfList<{ id: string; description?: string; version?: string }>("bundles");
  const ups = useVcfList<Upgradable>("system/upgradables");
  const history = useVcfList<Upgrade>("upgrades", { poll: (us) => us.some((u) => inProgress(u.status)) });
  const [prechecking, setPrechecking] = useState<Upgradable | null>(null);
  const [upgrading, setUpgrading] = useState<Upgradable | null>(null);
  const [rescheduling, setRescheduling] = useState<Upgrade | null>(null);
  const bundle = (id?: string) => (bundles.data ?? []).find((b) => b.id === id);
  const bundleLink = (id?: string) =>
    id ? (
      <Link to={bundlePath(id)} className="text-cable hover:underline">
        {bundle(id)?.description ?? id}
      </Link>
    ) : (
      "—"
    );
  const columns: Column<Upgradable>[] = [
    { key: "res", header: tr("Domain or cluster"), cell: (u) => <span className="font-medium">{names.link(u.resource?.resourceId)}</span>, value: (u) => names.name(u.resource?.resourceId) },
    { key: "kind", header: tr("Scope"), width: "7rem", cell: (u) => words(u.resource?.type), value: (u) => u.resource?.type },
    { key: "bundle", header: tr("Bundle"), cell: (u) => bundleLink(u.bundleId), value: (u) => bundle(u.bundleId)?.description ?? u.bundleId },
    { key: "comp", header: tr("Components"), hideBelow: "lg", cell: (u) => <span className="truncate text-muted">{(u.softwareComponents ?? []).map(component).join(", ") || words(u.bundleType)}</span>, value: (u) => u.bundleType },
    { key: "status", header: tr("Status"), width: "9rem", cell: (u) => <VcfStatus status={u.status} />, value: (u) => u.status },
  ];
  const hcols: Column<Upgrade>[] = [
    {
      key: "res",
      header: tr("Domain or cluster"),
      cell: (u) =>
        u.resourceUpgradeSpecs?.length
          ? u.resourceUpgradeSpecs.map((r, i) => (
              <span key={i}>
                {i > 0 && ", "}
                {names.link(r.resourceId)}
              </span>
            ))
          : "—",
      value: (u) => (u.resourceUpgradeSpecs ?? []).map((r) => names.name(r.resourceId)).join(", "),
    },
    { key: "bundle", header: tr("Bundle"), cell: (u) => bundleLink(u.bundleId), value: (u) => bundle(u.bundleId)?.description ?? u.bundleId },
    { key: "when", header: tr("When"), width: "12rem", cell: (u) => (u.resourceUpgradeSpecs?.[0]?.upgradeNow ? tr("Now") : fmtDate(u.resourceUpgradeSpecs?.[0]?.scheduledTimestamp)), value: (u) => u.resourceUpgradeSpecs?.[0]?.scheduledTimestamp },
    { key: "status", header: tr("Status"), width: "9rem", cell: (u) => <VcfStatus status={u.status} />, value: (u) => u.status },
    {
      key: "task",
      header: tr("Task"),
      width: "9rem",
      hideBelow: "md",
      mono: true,
      cell: (u) =>
        u.taskId ? (
          <Link to={taskPath(u.taskId)} className="text-cable hover:underline">
            {u.taskId}
          </Link>
        ) : (
          "—"
        ),
      value: (u) => u.taskId,
    },
  ];
  return (
    <>
      <PageHeader title={tr("Upgrades")} description={tr("Upgrade a workload domain or cluster with a downloaded bundle: SDDC Manager first, then NSX, vCenter Server and ESXi, in the order SDDC Manager offers them. Run a precheck first.")} />
      <ErrorNotice error={ups.error} className="mb-4" />
      <DataTable
        rows={ups.data}
        columns={columns}
        rowKey={(u) => `${u.bundleId}/${u.resource?.resourceId}`}
        loading={ups.isPending}
        tableId="vcf-upgradables"
        noun={tr("upgrades")}
        rowLabel={(u) => names.name(u.resource?.resourceId)}
        empty={tr("Nothing to upgrade: download a bundle, or everything is current.")}
        onRefresh={() => ups.refetch()}
        refreshing={ups.isFetching}
        rowActions={(u) => [
          { label: tr("Run precheck"), icon: "list-checks", onSelect: () => setPrechecking(u) },
          u.status === "AVAILABLE" && { label: tr("Upgrade…"), icon: "rocket", onSelect: () => setUpgrading(u) },
        ]}
      />
      <h2 className="mt-8 mb-3 text-sm font-semibold">{tr("Planned and past upgrades")}</h2>
      <ErrorNotice error={history.error} className="mb-4" />
      <DataTable
        rows={history.data}
        columns={hcols}
        rowKey={(u) => u.id}
        loading={history.isPending}
        tableId="vcf-upgrades"
        noun={tr("upgrades")}
        rowLabel={(u) => u.id}
        empty={tr("No upgrades yet.")}
        onRefresh={() => history.refetch()}
        refreshing={history.isFetching}
        rowActions={(u) => [(u.status === "SCHEDULED" || u.status === "PENDING") && { label: tr("Reschedule…"), icon: "clock", onSelect: () => setRescheduling(u) }]}
      />
      {prechecking && <PrecheckDialog u={prechecking} name={names.name(prechecking.resource?.resourceId)} onClose={() => setPrechecking(null)} />}
      {upgrading && <UpgradeDialog u={upgrading} name={names.name(upgrading.resource?.resourceId)} bundle={bundle(upgrading.bundleId)?.description ?? upgrading.bundleId ?? ""} onClose={() => setUpgrading(null)} />}
      {rescheduling && <RescheduleDialog u={rescheduling} onClose={() => setRescheduling(null)} />}
    </>
  );
}

function When({ onChange }: { onChange: (v: { upgradeNow: boolean; scheduledTimestamp?: string } | undefined) => void }) {
  const [now, setNow] = useState(true);
  const [at, setAt] = useState("");
  useEffect(() => {
    const t = at ? new Date(at) : null;
    onChange(now ? { upgradeNow: true } : t && t.getTime() > Date.now() ? { upgradeNow: false, scheduledTimestamp: t.toISOString() } : undefined);
  }, [now, at, onChange]);
  return (
    <>
      <Switch checked={now} onChange={setNow} label={tr("Start now")} />
      {!now && <Field label={tr("Start at (your time)")}>{(id) => <Input id={id} type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} />}</Field>}
    </>
  );
}

function UpgradeDialog({ u, name, bundle, onClose }: { u: Upgradable; name: string; bundle: string; onClose: () => void }) {
  const [when, setWhen] = useState<{ upgradeNow: boolean; scheduledTimestamp?: string }>();
  return (
    <VcfAction
      danger
      onClose={onClose}
      size="md"
      title={tr("Upgrade {name}?", { name })}
      description={tr("Applies {bundle}. Components restart during the upgrade; on ESXi clusters, VMs move off each host in turn. It can't be undone.", { bundle })}
      submitLabel={tr("Upgrade")}
      canSubmit={!!when}
      done={tr("Upgrade planned: follow it in Tasks")}
      run={() => vcf.post("upgrades", { bundleId: u.bundleId, resourceType: u.resource?.type, resourceUpgradeSpecs: [{ resourceId: u.resource?.resourceId, ...when }] } as unknown as Json)}
    >
      <When onChange={setWhen} />
    </VcfAction>
  );
}

function RescheduleDialog({ u, onClose }: { u: Upgrade; onClose: () => void }) {
  const [when, setWhen] = useState<{ upgradeNow: boolean; scheduledTimestamp?: string }>();
  return (
    <VcfAction onClose={onClose} size="md" title={tr("Reschedule the upgrade")} submitLabel={tr("Save")} canSubmit={!!when} done={tr("Upgrade rescheduled")} run={() => vcf.patch(`upgrades/${enc(u.id)}`, when as unknown as Json)}>
      <When onChange={setWhen} />
    </VcfAction>
  );
}

interface CheckSet {
  checkSetId: string;
  checkSetName?: string;
  checkSetType?: string;
}

interface CheckResource {
  resourceName?: string;
  resourceId: string;
  resourceType: string;
  resourceVersion?: string;
  domain?: { domainId?: string; domainName?: string; domainType?: string };
  checkSets?: CheckSet[];
}

interface VcfError {
  errorType?: string;
  message?: string;
  remediationMessage?: string;
  label?: string;
  nestedErrors?: VcfError[];
  notifications?: { severity?: string; message?: string; impactMessage?: string; remediations?: { message?: string }[] }[];
}

/** `GET /v1/system/check-sets/{runId}` (AssessmentOutput). */
interface Assessment {
  status?: "IN_PROGRESS" | "COMPLETED_WITH_SUCCESS" | "COMPLETED_WITH_FAILURE" | string;
  validationResult?: VcfError;
  inputValidationErrors?: VcfError[];
  completionTimestamp?: string;
}

/** One finding of a check run: a nested error or a notification, where it is, what to do about it. */
interface Finding {
  severity: string;
  /** The labels of the errors above this one (e.g. the domain, then the cluster). */
  resource: string;
  text: string;
  fix?: string;
}

function findings(e: VcfError | undefined, out: Finding[] = [], where: string[] = []): Finding[] {
  if (!e) return out;
  const resource = where.join(" › ");
  for (const n of e.notifications ?? []) {
    out.push({ severity: n.severity ?? "INFO", resource, text: [n.message, n.impactMessage].filter(Boolean).join(" "), fix: (n.remediations ?? []).map((r) => r.message).filter(Boolean).join(" ") || undefined });
  }
  for (const x of e.nestedErrors ?? []) {
    if ((x.nestedErrors ?? []).length || (x.notifications ?? []).length) findings(x, out, x.label ? [...where, x.label] : where);
    else if (x.message || x.label) out.push({ severity: x.errorType ?? "ERROR", resource, text: [x.label, x.message].filter(Boolean).join(": "), fix: x.remediationMessage });
  }
  return out;
}

const sevTone = (s: string) => (/ERROR|FAIL|CRITICAL/i.test(s) ? "warn" : "neutral");

/**
 * A precheck run's page, under Upgrades (which stays the current menu entry); `resource` (the
 * domain or cluster checked) names it: the run's own answer doesn't say.
 */
export const precheckPath = (id: string, resource?: string) => `/admin/vcf/upgrades/prechecks/${enc(id)}${resource ? `?resource=${enc(resource)}` : ""}`;

/**
 * Upgrade precheck as SDDC Manager check sets (VCF 5.2 and 9.x): asks which UPGRADE check sets
 * apply to the domain and runs the chosen ones; the run is followed on its own page. Checks
 * change nothing.
 */
function PrecheckDialog({ u, name, onClose }: { u: Upgradable; name: string; onClose: () => void }) {
  const navigate = useNavigate();
  const domains = useVcfList<Domain>("domains");
  const rid = u.resource?.resourceId;
  const domainId = u.resource?.type === "DOMAIN" ? rid : (domains.data ?? []).find((d) => (d.clusters ?? []).some((c) => c.id === rid))?.id;
  const query = useQuery({
    // Not under ["vcf"]: starting the run refreshes the platform's lists, not this query.
    queryKey: ["vcf-check-sets", "query", domainId],
    queryFn: () => vcf.post<{ queryId: string; resources?: CheckResource[] }>("system/check-sets/queries", { checkSetType: "UPGRADE", domains: [{ domainId }] } as unknown as Json),
    enabled: !!domainId,
    retry: false,
    gcTime: 0,
  });
  const resources = query.data?.resources ?? [];
  // Checks of the upgraded cluster (or of the whole domain), all selected to begin with.
  const [picked, setPicked] = useState<Record<string, boolean> | null>(null);
  const key = (r: CheckResource, c: CheckSet) => `${r.resourceId}/${c.checkSetId}`;
  useEffect(() => {
    if (!query.data || picked) return;
    const own = resources.filter((r) => r.resourceId === rid);
    const pick = u.resource?.type === "DOMAIN" || own.length === 0 ? resources : own;
    setPicked(Object.fromEntries(pick.flatMap((r) => (r.checkSets ?? []).map((c) => [key(r, c), true]))));
  }, [query.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const chosen = resources.map((r) => ({ ...r, checkSets: (r.checkSets ?? []).filter((c) => picked?.[key(r, c)]) })).filter((r) => r.checkSets.length > 0);
  return (
    <VcfAction
      onClose={onClose}
      size="lg"
      title={tr("Precheck of {name}", { name })}
      description={tr("Checks that the domain or cluster is ready for the upgrade: it changes nothing.")}
      submitLabel={tr("Run checks")}
      canSubmit={!!query.data && chosen.length > 0}
      done={tr("Precheck started")}
      run={() =>
        vcf.post<Task>("system/check-sets", {
          queryId: query.data!.queryId,
          resources: chosen.map((r) => ({ resourceName: r.resourceName, resourceId: r.resourceId, resourceType: r.resourceType, domain: r.domain, checkSets: r.checkSets.map((c) => ({ checkSetId: c.checkSetId })) })),
        } as unknown as Json)
      }
      onDone={(t) => t?.id && navigate(precheckPath(t.id, rid))}
    >
      <ErrorNotice error={domains.error ?? query.error} />
      {!domainId && domains.data && <p className="text-sm text-muted">{tr("The domain of this cluster wasn't found.")}</p>}
      {query.isFetching && <p className="text-sm text-muted">{tr("Finding the checks that apply…")}</p>}
      {query.data && (
        <div className="space-y-3">
          {resources.length === 0 && <p className="text-sm text-muted">{tr("SDDC Manager has no upgrade checks for this domain.")}</p>}
          {resources.map((r) => (
            <div key={r.resourceId} className="rounded-md border border-line p-3">
              <div className="mb-2 flex min-w-0 items-center gap-2 text-sm">
                <span className="min-w-0 truncate font-medium" title={r.resourceName ?? r.resourceId}>
                  {r.resourceName ?? r.resourceId}
                </span>
                <Badge>{words(r.resourceType)}</Badge>
                {r.resourceVersion && <span className="shrink-0 text-muted">{r.resourceVersion}</span>}
              </div>
              <div className="grid gap-1.5 sm:grid-cols-2">
                {(r.checkSets ?? []).map((c) => (
                  <Checkbox key={c.checkSetId} checked={!!picked?.[key(r, c)]} onChange={(v) => setPicked((p) => ({ ...(p ?? {}), [key(r, c)]: v }))}>
                    {c.checkSetName ?? c.checkSetId}
                  </Checkbox>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </VcfAction>
  );
}

type FindingRow = Finding & { n: number };

/** A precheck run: followed while SDDC Manager checks, then its findings. */
export function PrecheckDetail() {
  const { id = "" } = useParams();
  const [params] = useSearchParams();
  const resource = params.get("resource");
  const names = useNames();
  const check = useQuery({
    queryKey: ["vcf", `system/check-sets/${id}`],
    queryFn: async () => (await vcf.get<Assessment>(`system/check-sets/${enc(id)}`)) ?? null,
    refetchInterval: (q) => (q.state.data?.status === "IN_PROGRESS" ? 3000 : false),
  });
  const run = check.data;
  // SDDC Manager answers 404 (or nothing) for a run it doesn't have.
  const gone = check.data === null || (check.error instanceof ApiError && check.error.status === 404);
  const checking = run?.status === "IN_PROGRESS";
  const rows: FindingRow[] | undefined = run ? [...findings(run.validationResult), ...(run.inputValidationErrors ?? []).flatMap((e) => findings({ nestedErrors: [e] }))].map((f, n) => ({ ...f, n })) : undefined;
  const columns: Column<FindingRow>[] = [
    { key: "severity", header: tr("Severity"), width: "7rem", cell: (f) => <Badge tone={sevTone(f.severity)}>{words(f.severity)}</Badge>, value: (f) => f.severity },
    { key: "resource", header: tr("Resource"), width: "13rem", hideBelow: "md", cell: (f) => f.resource || "—", value: (f) => f.resource },
    { key: "finding", header: tr("Finding"), wrap: true, className: "break-words", cell: (f) => f.text, value: (f) => f.text },
    { key: "fix", header: tr("Remediation"), wrap: true, className: "break-words", cell: (f) => (f.fix ? <span className="text-muted">{f.fix}</span> : "—"), value: (f) => f.fix },
  ];
  return (
    <>
      <Link to="/admin/vcf/upgrades" className="mb-3 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink">
        <Icon name="arrow-left" className="size-3.5" />
        {tr("Upgrades")}
      </Link>
      <PageHeader
        title={resource ? tr("Precheck of {name}", { name: names.name(resource) }) : tr("Upgrade precheck")}
        description={
          run ? (
            <span className="inline-flex flex-wrap items-center gap-2">
              <VcfStatus status={run.status} />
              {checking && <span>· {tr("Checking… (this can take several minutes)")}</span>}
              {run.completionTimestamp && <span>· {fmtDate(run.completionTimestamp)}</span>}
            </span>
          ) : (
            tr("Checks that the domain or cluster is ready for the upgrade: it changes nothing.")
          )
        }
      />
      <ErrorNotice error={gone ? null : check.error} className="mb-4" />
      {check.isPending && <p className="text-sm text-muted">{tr("Loading…")}</p>}
      {gone && <p className="text-sm text-muted">{tr("This precheck run is not in SDDC Manager any more.")}</p>}
      {run && (
        <>
          {run.validationResult?.message && <p className="mb-4 max-w-[100ch] text-sm break-words">{run.validationResult.message}</p>}
          <DataTable
            rows={rows}
            columns={columns}
            rowKey={(f) => String(f.n)}
            tableId="vcf-precheck-findings"
            noun={tr("findings")}
            rowLabel={(f) => f.text}
            empty={checking ? tr("Checking… (this can take several minutes)") : tr("No findings.")}
            onRefresh={() => check.refetch()}
            refreshing={check.isFetching}
          />
        </>
      )}
    </>
  );
}

// ------------------------------------------------------------------ Health checks

interface Health {
  id: string;
  status?: string;
  description?: string;
  creationTimestamp?: string;
  completionTimestamp?: string;
  bundleAvailable?: boolean;
  bundleName?: string;
}

const CHECKS = ["servicesHealth", "generalHealth", "certificateHealth", "passwordHealth", "connectivityHealth", "computeHealth", "storageHealth", "dnsHealth", "ntpHealth", "hardwareCompatibilityHealth", "versionHealth"] as const;
const CHECK_LABELS: Record<(typeof CHECKS)[number], string> = {
  servicesHealth: "Services",
  generalHealth: "General",
  certificateHealth: "Certificates",
  passwordHealth: "Passwords",
  connectivityHealth: "Connectivity",
  computeHealth: "Compute",
  storageHealth: "Storage",
  dnsHealth: "DNS",
  ntpHealth: "NTP",
  hardwareCompatibilityHealth: "Hardware compatibility",
  versionHealth: "Versions",
};

export function HealthChecks() {
  const list = useVcfList<Health>("system/health-summary", { poll: (hs) => hs.some((h) => inProgress(h.status)) });
  const [starting, setStarting] = useState(false);
  useNewParam(() => setStarting(true));
  const columns: Column<Health>[] = [
    { key: "started", header: tr("Started"), width: "12rem", cell: (h) => fmtDate(h.creationTimestamp), value: (h) => h.creationTimestamp },
    { key: "desc", header: tr("Description"), cell: (h) => <span className="truncate">{h.description ?? h.bundleName ?? h.id}</span>, value: (h) => h.description },
    { key: "status", header: tr("Status"), width: "12rem", cell: (h) => <VcfStatus status={h.status} />, value: (h) => h.status },
    { key: "done", header: tr("Finished"), width: "12rem", hideBelow: "md", cell: (h) => fmtDate(h.completionTimestamp), value: (h) => h.completionTimestamp },
    {
      key: "dl",
      header: tr("Report"),
      width: "9rem",
      cell: (h) =>
        h.bundleAvailable ? (
          <a href={withCloud(`/api/platform/vcf-ops/health-summary/${enc(h.id)}/data`)} download className="inline-flex items-center gap-1.5 text-cable hover:underline">
            <Icon name="download" />
            tar.gz
          </a>
        ) : (
          "—"
        ),
    },
  ];
  return (
    <>
      <PageHeader
        title={tr("Health checks")}
        description={tr("SDDC Manager checks services, certificates, passwords, connectivity, compute, storage, DNS, NTP, hardware compatibility and versions across the domains, and writes a report you can download.")}
        actions={
          <Button variant="primary" onClick={() => setStarting(true)}>
            <Icon name="activity" />
            {tr("Run health check")}
          </Button>
        }
      />
      <ErrorNotice error={list.error} className="mb-4" />
      <DataTable rows={list.data} columns={columns} rowKey={(h) => h.id} loading={list.isPending} tableId="vcf-health" noun={tr("health checks")} rowLabel={(h) => h.id} empty={tr("No health checks yet.")} onRefresh={() => list.refetch()} refreshing={list.isFetching} />
      {starting && <HealthDialog onClose={() => setStarting(false)} />}
    </>
  );
}

function HealthDialog({ onClose }: { onClose: () => void }) {
  const domains = useVcfList<Domain>("domains");
  const [checks, setChecks] = useState<string[]>([...CHECKS]);
  const [all, setAll] = useState(true);
  const [chosen, setChosen] = useState<string[]>([]);
  const [free, setFree] = useState(false);
  return (
    <VcfAction
      onClose={onClose}
      size="md"
      title={tr("Run a health check")}
      submitLabel={tr("Run")}
      canSubmit={checks.length > 0 && (all || chosen.length > 0)}
      done={tr("Health check started")}
      run={() =>
        vcf.post("system/health-summary", {
          healthChecks: Object.fromEntries(CHECKS.map((c) => [c, checks.includes(c)])),
          scope: all ? { includeAllDomains: true, includeFreeHosts: free } : { includeAllDomains: false, includeFreeHosts: free, domains: chosen.map((d) => ({ domainName: d })) },
        } as unknown as Json)
      }
    >
      <fieldset className="grid grid-cols-2 gap-2 text-sm">
        <legend className="mb-1 text-xs font-medium text-muted">{tr("Checks")}</legend>
        {CHECKS.map((c) => (
          <label key={c} className="flex items-center gap-2">
            <input type="checkbox" checked={checks.includes(c)} onChange={(e) => setChecks(e.target.checked ? [...checks, c] : checks.filter((x) => x !== c))} className="accent-[var(--color-cable)]" />
            {tr(CHECK_LABELS[c])}
          </label>
        ))}
      </fieldset>
      <Switch checked={all} onChange={setAll} label={tr("All workload domains")} />
      {!all && (
        <div className="flex flex-wrap gap-3 text-sm">
          {(domains.data ?? []).map((d) => (
            <label key={d.id} className="flex items-center gap-2">
              <input type="checkbox" checked={chosen.includes(d.name)} onChange={(e) => setChosen(e.target.checked ? [...chosen, d.name] : chosen.filter((x) => x !== d.name))} className="accent-[var(--color-cable)]" />
              {d.name}
            </label>
          ))}
        </div>
      )}
      <Switch checked={free} onChange={setFree} label={tr("Include free hosts")} />
    </VcfAction>
  );
}

// ------------------------------------------------------------------ Settings

/** SDDC Manager `DepotSettings`: the connection state is on each account (`DepotAccount`). */
interface DepotAccount {
  username?: string;
  status?: string;
  message?: string;
}

interface Depot {
  vmwareAccount?: DepotAccount;
  offlineAccount?: DepotAccount;
  depotConfiguration?: { isOfflineDepot?: boolean; hostname?: string; port?: number };
}

export function SystemSettings() {
  const dns = useQuery({ queryKey: ["vcf", "system/dns-configuration"], queryFn: () => vcf.get<{ dnsServers?: { ipAddress: string; isPrimary?: boolean }[] }>("system/dns-configuration") });
  const ntp = useQuery({ queryKey: ["vcf", "system/ntp-configuration"], queryFn: () => vcf.get<{ ntpServers?: { ipAddress: string }[] }>("system/ntp-configuration") });
  const depot = useQuery({ queryKey: ["vcf", "system/settings/depot"], queryFn: () => vcf.get<Depot>("system/settings/depot") });
  // The account in use: the offline depot's when there is one, else the online depot's.
  const depotAccount = depot.data?.depotConfiguration?.isOfflineDepot ? (depot.data.offlineAccount ?? depot.data.vmwareAccount) : depot.data?.vmwareAccount;
  const sddc = useQuery({ queryKey: ["vcf", "sddc-managers"], queryFn: () => vcf.get<{ elements?: { version?: string }[] }>("sddc-managers") });
  // The DNS / NTP configuration API is deprecated from VCF 9.1 (still served).
  const [maj, min] = (sddc.data?.elements?.[0]?.version ?? "").split(".").map(Number);
  const deprecated = maj > 9 || (maj === 9 && min >= 1);
  const [op, setOp] = useState<"dns" | "ntp" | "depot" | "nodepot" | null>(null);
  const primary = dns.data?.dnsServers?.find((s) => s.isPrimary) ?? dns.data?.dnsServers?.[0];
  return (
    <>
      <PageHeader title={tr("Settings")} description={tr("DNS and NTP servers SDDC Manager configures on every component, and the account it downloads bundles with.")} />
      {deprecated && (
        <p className="mb-4 text-sm text-[#9a6412] dark:text-led-amber">
          {tr("SDDC Manager {v} marks its DNS and NTP settings as deprecated: they still work, but may be removed in a later release. Each vCenter's own settings are on the vCenter appliance page.", { v: sddc.data?.elements?.[0]?.version ?? "" })}
        </p>
      )}
      <div className="grid items-start gap-6 lg:grid-cols-2">
        <Card title={tr("DNS servers")} actions={<Button className="h-8 px-2.5" onClick={() => setOp("dns")} disabled={!dns.data}>{tr("Edit")}</Button>}>
          <ErrorNotice error={dns.error} />
          <dl>
            <Detail label={tr("Primary")}>{primary?.ipAddress ?? "—"}</Detail>
            <Detail label={tr("Secondary")}>{dns.data?.dnsServers?.filter((s) => s !== primary).map((s) => s.ipAddress).join(", ") || "—"}</Detail>
          </dl>
        </Card>
        <Card title={tr("NTP servers")} actions={<Button className="h-8 px-2.5" onClick={() => setOp("ntp")} disabled={!ntp.data}>{tr("Edit")}</Button>}>
          <ErrorNotice error={ntp.error} />
          <dl>
            <Detail label={tr("Servers")} wrap>{ntp.data?.ntpServers?.map((s) => s.ipAddress).join(", ") || "—"}</Detail>
          </dl>
        </Card>
        <Card
          title={tr("Depot")}
          actions={
            <>
              <Button className="h-8 px-2.5" onClick={() => setOp("depot")}>{depot.data?.vmwareAccount?.username ? tr("Change account") : tr("Set account")}</Button>
              {depot.data?.vmwareAccount?.username && (
                <Button className="h-8 px-2.5" variant="ghost" onClick={() => setOp("nodepot")}>
                  {tr("Remove")}
                </Button>
              )}
            </>
          }
        >
          <ErrorNotice error={depot.error} />
          <dl>
            <Detail label={tr("Online depot account")}>{depot.data?.vmwareAccount?.username ?? "—"}</Detail>
            {depot.data?.depotConfiguration?.isOfflineDepot && <Detail label={tr("Offline depot")}>{`${depot.data.depotConfiguration.hostname}:${depot.data.depotConfiguration.port ?? 443}`}</Detail>}
            <Detail label={tr("Connection")}>
              {depotAccount?.status ? (
                <span title={depotAccount.message}>
                  <VcfStatus status={depotAccount.status} />
                  {depotAccount.message && <span className="ml-2 text-xs text-muted">{depotAccount.message}</span>}
                </span>
              ) : (
                "—"
              )}
            </Detail>
          </dl>
        </Card>
      </div>
      {op === "dns" && <ServersDialog kind="dns" current={(dns.data?.dnsServers ?? []).slice().sort((a, b) => Number(!!b.isPrimary) - Number(!!a.isPrimary)).map((s) => s.ipAddress)} onClose={() => setOp(null)} />}
      {op === "ntp" && <ServersDialog kind="ntp" current={(ntp.data?.ntpServers ?? []).map((s) => s.ipAddress)} onClose={() => setOp(null)} />}
      {op === "depot" && <DepotDialog onClose={() => setOp(null)} />}
      {op === "nodepot" && (
        <VcfAction danger onClose={() => setOp(null)} title={tr("Remove the depot account?")} submitLabel={tr("Remove")} done={tr("Depot account removed")} run={() => vcf.del("system/settings/depot")}>
          <p className="text-sm">{tr("SDDC Manager stops downloading bundles until an account is set again.")}</p>
        </VcfAction>
      )}
    </>
  );
}

function ServersDialog({ kind, current, onClose }: { kind: "dns" | "ntp"; current: string[]; onClose: () => void }) {
  const [text, setText] = useState(current.join("\n"));
  const [phase, setPhase] = useState("");
  const list = text.split(/[\s,]+/).filter(Boolean);
  const ok = list.length > 0 && list.length <= (kind === "dns" ? 3 : 5) && new Set(list).size === list.length && list.every((s) => (kind === "dns" ? IPV4.test(s) : IPV4.test(s) || HOST.test(s)));
  const path = `system/${kind}-configuration`;
  const body = (kind === "dns" ? { dnsServers: list.map((ipAddress, i) => ({ ipAddress, isPrimary: i === 0 })) } : { ntpServers: list.map((ipAddress) => ({ ipAddress })) }) as unknown as Json;
  return (
    <VcfAction
      danger
      onClose={onClose}
      size="md"
      title={kind === "dns" ? tr("DNS servers") : tr("NTP servers")}
      description={tr("SDDC Manager checks the servers first, then sets them on SDDC Manager, every vCenter Server, NSX Manager and ESXi host. Wrong servers break name resolution or time sync of the whole platform.")}
      submitLabel={tr("Validate and apply")}
      canSubmit={ok && !phase}
      done={tr("Applying: follow it in Tasks")}
      run={async () => {
        try {
          setPhase(tr("Validating…"));
          await validate({ start: `${path}/validations`, poll: `${path}/validations`, body, timeoutMs: 300_000 });
          setPhase(tr("Applying…"));
          return await vcf.put(path, body);
        } finally {
          setPhase("");
        }
      }}
    >
      <Field label={kind === "dns" ? tr("IP addresses, primary first (up to 3)") : tr("IP addresses or host names (up to 5)")}>{(id) => <textarea id={id} value={text} onChange={(e) => setText(e.target.value)} rows={4} className="w-full rounded-md border border-line bg-panel p-2 font-mono text-sm" />}</Field>
      {phase && <p className="text-sm text-muted">{phase}</p>}
    </VcfAction>
  );
}

function DepotDialog({ onClose }: { onClose: () => void }) {
  const [user, setUser] = useState("");
  const [pass, setPass] = useState("");
  return (
    <VcfAction onClose={onClose} size="md" title={tr("Online depot account")} description={tr("The Broadcom support account SDDC Manager downloads bundles with. The password is sent once to SDDC Manager, which keeps it.")} submitLabel={tr("Save")} canSubmit={!!user.trim() && !!pass} done={tr("Depot account saved")} run={() => vcf.put("system/settings/depot", { vmwareAccount: { username: user.trim(), password: pass } })}>
      <Field label={tr("User")}>{(id) => <Input id={id} value={user} onChange={(e) => setUser(e.target.value)} autoComplete="off" />}</Field>
      <Field label={tr("Password")}>{(id) => <Input id={id} type="password" autoComplete="new-password" value={pass} onChange={(e) => setPass(e.target.value)} />}</Field>
    </VcfAction>
  );
}

// ------------------------------------------------------------------ License keys

interface License {
  id?: string;
  key: string;
  productType?: string;
  description?: string;
  isUnlimited?: boolean;
  licenseKeyUsage?: { total?: number; used?: number; remaining?: number; licenseUnit?: string };
  licenseKeyValidity?: { licenseKeyStatus?: string; expiryDate?: string };
}

const LICENSE_RE = /^[A-Z0-9]{5}(-[A-Z0-9]{5}){4}$/;
const PRODUCTS = ["VCENTER", "ESXI", "VSAN", "NSXT", "WCP", "HCX"];

export function Licenses() {
  const list = useVcfList<License>("license-keys");
  const [adding, setAdding] = useState(false);
  useNewParam(() => setAdding(true));
  const [removing, setRemoving] = useState<License | null>(null);
  const columns: Column<License>[] = [
    { key: "key", header: tr("License key"), cell: (l) => <span className="font-mono text-xs">{l.key}</span>, value: (l) => l.key },
    { key: "product", header: tr("Product"), width: "9rem", cell: (l) => words(l.productType === "NSXT" ? "NSXT_MANAGER" : l.productType), value: (l) => l.productType },
    { key: "desc", header: tr("Description"), hideBelow: "md", cell: (l) => <span className="truncate">{l.description || "—"}</span>, value: (l) => l.description },
    {
      key: "usage",
      header: tr("Usage"),
      width: "11rem",
      cell: (l) => (l.isUnlimited ? tr("Unlimited") : l.licenseKeyUsage ? `${l.licenseKeyUsage.used ?? 0} / ${l.licenseKeyUsage.total ?? "?"} ${(l.licenseKeyUsage.licenseUnit ?? "").toLowerCase()}` : "—"),
      value: (l) => l.licenseKeyUsage?.used,
    },
    { key: "expires", header: tr("Expires"), width: "9rem", hideBelow: "lg", cell: (l) => (l.licenseKeyValidity?.expiryDate ? fmtDate(l.licenseKeyValidity.expiryDate, false) : tr("Never")), value: (l) => l.licenseKeyValidity?.expiryDate },
    { key: "status", header: tr("Status"), width: "8rem", cell: (l) => <VcfStatus status={l.licenseKeyValidity?.licenseKeyStatus} />, value: (l) => l.licenseKeyValidity?.licenseKeyStatus },
  ];
  return (
    <>
      <PageHeader
        title={tr("License keys")}
        description={tr("Keys SDDC Manager assigns to vCenter Server, ESXi, vSAN and NSX when it builds domains and clusters.")}
        actions={
          <Button variant="primary" onClick={() => setAdding(true)}>
            <Icon name="plus" />
            {tr("Add license key")}
          </Button>
        }
      />
      <ErrorNotice error={list.error} className="mb-4" />
      <DataTable
        rows={list.data}
        columns={columns}
        rowKey={(l) => l.key}
        loading={list.isPending}
        tableId="vcf-licenses"
        noun={tr("license keys")}
        rowLabel={(l) => l.key}
        empty={tr("No license keys.")}
        onRefresh={() => list.refetch()}
        refreshing={list.isFetching}
        rowActions={(l) => [{ label: tr("Remove"), icon: "trash", danger: true, onSelect: () => setRemoving(l) }]}
      />
      {adding && <AddLicense onClose={() => setAdding(false)} />}
      {removing && (
        <VcfAction danger onClose={() => setRemoving(null)} title={tr("Remove license key?")} description={<span className="font-mono">{removing.key}</span>} submitLabel={tr("Remove")} done={tr("License key removed")} run={() => vcf.del(`license-keys/${enc(removing.key)}`)}>
          <p className="text-sm">{tr("Only unused keys can be removed; products already licensed with it keep their license.")}</p>
        </VcfAction>
      )}
    </>
  );
}

function AddLicense({ onClose }: { onClose: () => void }) {
  const [key, setKey] = useState("");
  const [product, setProduct] = useState("VCENTER");
  const [desc, setDesc] = useState("");
  const k = key.trim().toUpperCase();
  return (
    <VcfAction onClose={onClose} size="md" title={tr("Add license key")} submitLabel={tr("Add")} canSubmit={LICENSE_RE.test(k) && desc.length <= 256} done={tr("License key added")} run={() => vcf.post("license-keys", { key: k, productType: product, description: desc.trim() })}>
      <Field label={tr("License key")} hint={key && !LICENSE_RE.test(k) ? tr("Five groups of five letters or digits, e.g. AAAAA-BBBBB-CCCCC-DDDDD-EEEEE") : undefined}>{(id) => <Input id={id} value={key} onChange={(e) => setKey(e.target.value)} className="font-mono" autoComplete="off" />}</Field>
      <Field label={tr("Product")}>{(id) => <Picker id={id} value={product} onChange={setProduct} options={PRODUCTS.map((p) => ({ value: p, label: p === "NSXT" ? "NSX" : p === "WCP" ? "vSphere with Tanzu" : words(p) }))} />}</Field>
      <Field label={tr("Description")}>{(id) => <Input id={id} value={desc} onChange={(e) => setDesc(e.target.value)} />}</Field>
    </VcfAction>
  );
}

// ------------------------------------------------------------------ Users

interface User {
  id: string;
  name: string;
  domain?: string;
  type?: string;
  role?: { id?: string; name?: string };
  creationTimestamp?: string;
}
interface Role {
  id: string;
  name: string;
  description?: string;
}

export function Users() {
  const users = useVcfList<User>("users");
  const roles = useVcfList<Role>("roles");
  const [adding, setAdding] = useState(false);
  useNewParam(() => setAdding(true));
  const [removing, setRemoving] = useState<User | null>(null);
  const role = (u: User) => u.role?.name ?? (roles.data ?? []).find((r) => r.id === u.role?.id)?.name;
  const columns: Column<User>[] = [
    { key: "name", header: tr("Name"), cell: (u) => <span className="font-medium">{u.name}</span>, value: (u) => u.name },
    { key: "domain", header: tr("Domain"), width: "12rem", cell: (u) => u.domain ?? "—", value: (u) => u.domain },
    { key: "type", header: tr("Type"), width: "8rem", cell: (u) => words(u.type), value: (u) => u.type },
    { key: "role", header: tr("Role"), width: "9rem", cell: (u) => <Badge tone={role(u) === "ADMIN" ? "accent" : "neutral"}>{words(role(u))}</Badge>, value: (u) => role(u) },
    { key: "created", header: tr("Added"), width: "10rem", hideBelow: "md", cell: (u) => fmtDate(u.creationTimestamp, false), value: (u) => u.creationTimestamp },
  ];
  return (
    <>
      <PageHeader
        title={tr("SDDC Manager users")}
        description={tr("vCenter Single Sign-On users and groups, and service accounts, that can use SDDC Manager, with their role: Admin, Operator or Viewer.")}
        actions={
          <Button variant="primary" onClick={() => setAdding(true)}>
            <Icon name="user-plus" />
            {tr("Add user or group")}
          </Button>
        }
      />
      <ErrorNotice error={users.error ?? roles.error} className="mb-4" />
      <DataTable
        rows={users.data}
        columns={columns}
        rowKey={(u) => u.id}
        loading={users.isPending}
        tableId="vcf-users"
        noun={tr("users")}
        rowLabel={(u) => u.name}
        empty={tr("No users.")}
        onRefresh={() => users.refetch()}
        refreshing={users.isFetching}
        rowActions={(u) => [{ label: tr("Remove"), icon: "trash", danger: true, onSelect: () => setRemoving(u) }]}
      />
      {adding && <AddUser roles={roles.data ?? []} onClose={() => setAdding(false)} />}
      {removing && (
        <VcfAction danger onClose={() => setRemoving(null)} title={tr("Remove {name}?", { name: removing.name })} submitLabel={tr("Remove")} done={tr("User removed")} run={() => vcf.del(`users/${enc(removing.id)}`)}>
          <p className="text-sm">{tr("They can no longer use SDDC Manager (their vCenter Single Sign-On account stays).")}</p>
        </VcfAction>
      )}
    </>
  );
}

function AddUser({ roles, onClose }: { roles: Role[]; onClose: () => void }) {
  const sso = useQuery({ queryKey: ["vcf", "sso-domains"], queryFn: () => vcf.get<string[] | { elements?: (string | { name?: string })[] }>("sso-domains") });
  const domains = (Array.isArray(sso.data) ? sso.data : (sso.data?.elements ?? [])).map((d) => (typeof d === "string" ? d : (d.name ?? ""))).filter(Boolean);
  const [type, setType] = useState("USER");
  const [name, setName] = useState("");
  const [domain, setDomain] = useState("");
  const [roleId, setRoleId] = useState("");
  const dom = domain || domains[0] || "vsphere.local";
  const rid = roleId || roles.find((r) => r.name === "VIEWER")?.id || roles[0]?.id || "";
  const ok = /^[A-Za-z0-9._@-]{1,128}$/.test(name.trim()) && !!rid && (type === "SERVICE" || HOST.test(dom));
  return (
    <VcfAction
      onClose={onClose}
      size="md"
      title={tr("Add user or group")}
      submitLabel={tr("Add")}
      canSubmit={ok}
      done={tr("Added")}
      run={() => vcf.post("users", [{ name: name.trim(), type, role: { id: rid }, ...(type === "SERVICE" ? {} : { domain: dom }) }] as unknown as Json)}
    >
      <ErrorNotice error={sso.error} />
      <Field label={tr("Type")}>{(id) => <Picker id={id} value={type} onChange={setType} options={[{ value: "USER", label: tr("User") }, { value: "GROUP", label: tr("Group") }, { value: "SERVICE", label: tr("Service account"), description: tr("For automation with an API key") }]} />}</Field>
      <Field label={type === "GROUP" ? tr("Group name") : tr("User name")}>{(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} placeholder={type === "GROUP" ? "vcf-admins" : "jdoe"} />}</Field>
      {type !== "SERVICE" && <Field label={tr("SSO domain")}>{(id) => (domains.length ? <Picker id={id} value={dom} onChange={setDomain} options={domains.map((d) => ({ value: d, label: d }))} /> : <Input id={id} value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="vsphere.local" />)}</Field>}
      <Field label={tr("Role")}>{(id) => <Picker id={id} value={rid} onChange={setRoleId} options={roles.map((r) => ({ value: r.id, label: words(r.name), description: r.description }))} />}</Field>
      {type === "SERVICE" && <p className="text-xs text-muted">{tr("SDDC Manager makes an API key for the account. Rassvet never shows API keys: copy it from SDDC Manager (Administration → Users).")}</p>}
    </VcfAction>
  );
}

// ------------------------------------------------------------------ Cluster images

interface Personality {
  personalityId: string;
  personalityName?: string;
  displayName?: string;
  version?: string;
  description?: string;
  createdBy?: string;
  importTimestamp?: string;
  softwareInfo?: { baseImage?: { version?: string } };
}

type VcfCluster = Cluster & { managedObjectReferenceId?: string; vcenter?: { id?: string } };

export function ClusterImages() {
  const list = useVcfList<Personality>("personalities");
  const [importing, setImporting] = useState(false);
  useNewParam(() => setImporting(true));
  const [removing, setRemoving] = useState<Personality | null>(null);
  const columns: Column<Personality>[] = [
    { key: "name", header: tr("Name"), cell: (p) => <span className="font-medium">{p.displayName ?? p.personalityName}</span>, value: (p) => p.displayName ?? p.personalityName },
    { key: "esxi", header: tr("ESXi"), width: "11rem", cell: (p) => p.softwareInfo?.baseImage?.version ?? p.version ?? "—", value: (p) => p.softwareInfo?.baseImage?.version },
    { key: "by", header: tr("Imported by"), width: "12rem", hideBelow: "md", cell: (p) => p.createdBy ?? "—", value: (p) => p.createdBy },
    { key: "when", header: tr("Imported"), width: "10rem", hideBelow: "lg", cell: (p) => fmtDate(p.importTimestamp, false), value: (p) => p.importTimestamp },
  ];
  return (
    <>
      <PageHeader
        title={tr("Cluster images")}
        description={tr("vSphere Lifecycle Manager images (ESXi version, vendor add-on, firmware and drivers) SDDC Manager uses to build and upgrade clusters. Import one from a cluster that already has the image you want.")}
        actions={
          <Button variant="primary" onClick={() => setImporting(true)}>
            <Icon name="download" />
            {tr("Import from cluster")}
          </Button>
        }
      />
      <ErrorNotice error={list.error} className="mb-4" />
      <DataTable
        rows={list.data}
        columns={columns}
        rowKey={(p) => p.personalityId}
        loading={list.isPending}
        tableId="vcf-cluster-images"
        noun={tr("images")}
        rowLabel={(p) => p.displayName ?? p.personalityId}
        empty={tr("No cluster images.")}
        onRefresh={() => list.refetch()}
        refreshing={list.isFetching}
        rowActions={(p) => [{ label: tr("Delete"), icon: "trash", danger: true, onSelect: () => setRemoving(p) }]}
      />
      {importing && <ImportImage onClose={() => setImporting(false)} />}
      {removing && (
        <VcfAction danger onClose={() => setRemoving(null)} title={tr("Delete the image {name}?", { name: removing.displayName ?? removing.personalityName ?? "" })} submitLabel={tr("Delete")} done={tr("Cluster image deleted")} run={() => vcf.del(`personalities?personalityId=${enc(removing.personalityId)}`)}>
          <p className="text-sm">{tr("Clusters built with it keep their image; it can't be picked for new clusters any more.")}</p>
        </VcfAction>
      )}
    </>
  );
}

function ImportImage({ onClose }: { onClose: () => void }) {
  const clusters = useVcfList<VcfCluster>("clusters");
  const vcenters = useVcfList<Vcenter>("vcenters");
  const [id, setId] = useState("");
  const [name, setName] = useState("");
  const c = (clusters.data ?? []).find((x) => x.id === id);
  const vc = c?.vcenter?.id ?? (vcenters.data ?? []).find((v) => v.domain?.id === c?.domain?.id)?.id;
  const ok = !!c?.managedObjectReferenceId && !!vc && /^[\w .-]{1,80}$/.test(name.trim());
  return (
    <VcfAction
      onClose={onClose}
      size="md"
      title={tr("Import a cluster image")}
      submitLabel={tr("Import")}
      canSubmit={ok}
      done={tr("Importing the image: follow it in Tasks")}
      run={() => vcf.post("personalities", { uploadMode: "REFERRED", name: name.trim(), uploadSpecReferredMode: { vCenterId: vc, clusterId: c?.managedObjectReferenceId, clusterMorId: c?.managedObjectReferenceId } })}
    >
      <ErrorNotice error={clusters.error} />
      <Field label={tr("Cluster")} hint={c && !c.managedObjectReferenceId ? tr("SDDC Manager doesn't report this cluster's vCenter id.") : undefined}>
        {(fid) => <Picker id={fid} value={id} onChange={setId} loading={clusters.isPending} options={(clusters.data ?? []).map((x) => ({ value: x.id, label: x.name, description: x.managedObjectReferenceId }))} />}
      </Field>
      <Field label={tr("Image name")}>{(fid) => <Input id={fid} value={name} onChange={(e) => setName(e.target.value)} placeholder="esxi-8.0u3-dell" />}</Field>
    </VcfAction>
  );
}
