/**
 * VCF Operations of a VCF instance through the server's gateway at `/api/platform/operations/...`
 * (Suite API `/suite-api/api/...`): alerts (with their symptoms, recommendations and notes, and
 * the suspend / cancel / ownership actions) and the health of the resources it monitors.
 */
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { type Column, DataTable } from "@/components/DataTable";
import { Dialog } from "@/components/Dialog";
import { Picker } from "@/components/Picker";
import { Badge, Button, ErrorNotice, Field, Input, PageHeader, Tabs, Textarea } from "@/components/ui";
import { api } from "@/lib/api";
import { tr } from "@/lib/i18n";
import { PlatformAction } from "./common";

type Json = Parameters<typeof api.post>[1];
const enc = encodeURIComponent;
const ops = {
  get: <T,>(path: string) => api.get<T>(`/platform/operations/${path}`),
  post: <T,>(path: string, body: Json) => api.post<T>(`/platform/operations/${path}`, body),
  del: <T,>(path: string) => api.del<T>(`/platform/operations/${path}`),
};

interface OpsInfo {
  present: boolean;
  fqdn: string | null;
  connected: boolean;
  error: string | null;
  auth: "user" | "service";
}

interface Alert {
  alertId: string;
  resourceId?: string;
  alertLevel?: string;
  status?: string;
  controlState?: string;
  ownerName?: string;
  alertDefinitionId?: string;
  alertDefinitionName?: string;
  alertImpact?: string;
  startTimeUTC?: number;
  updateTimeUTC?: number;
  cancelTimeUTC?: number;
  suspendUntilTimeUTC?: number;
}

interface Resource {
  identifier: string;
  resourceKey?: { name?: string; adapterKindKey?: string; resourceKindKey?: string };
  resourceHealth?: string;
  resourceHealthValue?: number;
  badges?: { type?: string; color?: string; score?: number }[];
}

interface Note {
  id: string;
  creationTimeUTC?: number;
  type?: string;
  userName?: string;
  note?: string;
}

const LEVELS = ["CRITICAL", "IMMEDIATE", "WARNING", "INFORMATION"];
const LEVEL_LABEL: Record<string, string> = { CRITICAL: "Critical", IMMEDIATE: "Immediate", WARNING: "Warning", INFORMATION: "Information" };
const HEALTH = ["RED", "ORANGE", "YELLOW", "GREEN", "GREY"];
const HEALTH_LABEL: Record<string, string> = { RED: "Critical", ORANGE: "Immediate", YELLOW: "Warning", GREEN: "Healthy", GREY: "Unknown" };
const when = (ms?: number) => (ms ? new Date(ms).toLocaleString() : "—");
const levelTone = (l?: string) => (l === "CRITICAL" || l === "IMMEDIATE" ? "warn" : l === "WARNING" ? "accent" : "neutral");
const healthTone = (h?: string) => (h === "RED" || h === "ORANGE" ? "warn" : h === "YELLOW" ? "accent" : "neutral");
const words = (s?: string) => (s ? s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, " ") : "—");

/** Names of resources by id, read in chunks of 50 (`resources?resourceId=...`). */
async function resourceNames(ids: string[]): Promise<Record<string, Resource>> {
  const out: Record<string, Resource> = {};
  const uniq = [...new Set(ids)];
  for (let i = 0; i < uniq.length && i < 1000; i += 50) {
    const q = uniq.slice(i, i + 50).map((id) => `resourceId=${enc(id)}`).join("&");
    const r = await ops.get<{ resourceList?: Resource[] }>(`resources?${q}&pageSize=50`);
    for (const x of r.resourceList ?? []) out[x.identifier] = x;
  }
  return out;
}

function useInfo() {
  return useQuery({ queryKey: ["ops", "info"], queryFn: () => api.get<OpsInfo>("/platform/operations-info"), retry: false });
}

export function VcfOperations() {
  const info = useInfo();
  const [tab, setTab] = useState<"alerts" | "health">("alerts");
  const ready = !!info.data?.connected;
  return (
    <>
      <PageHeader
        title={tr("VCF Operations")}
        description={tr("Alerts and resource health from the VCF Operations of this instance{fqdn}.", { fqdn: info.data?.fqdn ? ` (${info.data.fqdn})` : "" })}
      />
      <ErrorNotice error={info.error} className="mb-4" />
      {info.data && !info.data.present && <p className="mb-4 text-sm text-muted">{tr("The SDDC Manager lists no VCF Operations, and operations_url is not set in rassvet.toml.")}</p>}
      {info.data?.present && !ready && (
        <p className="mb-4 rounded-md border border-line bg-surface px-3 py-2 text-xs text-muted">
          {tr("Not signed in to VCF Operations {fqdn}: {error}", { fqdn: info.data.fqdn ?? "", error: info.data.error ?? "" })}
        </p>
      )}
      <Tabs className="mb-4" value={tab} onChange={setTab} tabs={[{ id: "alerts", label: tr("Alerts") }, { id: "health", label: tr("Resource health") }]} />
      {tab === "alerts" ? <Alerts ready={ready} /> : <Health ready={ready} />}
    </>
  );
}

/* ------------------------------------------------------------------ alerts */

type AlertOp = { suspend: Alert } | { cancel: Alert } | { own: Alert } | { release: Alert } | { detail: Alert } | { notes: Alert };

function Alerts({ ready }: { ready: boolean }) {
  const [active, setActive] = useState("active");
  const [level, setLevel] = useState("");
  const q = useQuery({
    queryKey: ["ops", "alerts", active, level],
    enabled: ready,
    retry: false,
    queryFn: async () => {
      const body: Record<string, unknown> = { activeOnly: active === "active" };
      if (level) body.alertCriticality = [level];
      const r = await ops.post<{ alerts?: Alert[]; pageInfo?: { totalCount?: number } }>("alerts/query?page=0&pageSize=1000", body as Json);
      const alerts = r.alerts ?? [];
      const names = await resourceNames(alerts.map((a) => a.resourceId).filter((x): x is string => !!x)).catch(() => ({}) as Record<string, Resource>);
      return { alerts, names, total: r.pageInfo?.totalCount ?? alerts.length };
    },
  });
  const [op, setOp] = useState<AlertOp | null>(null);
  const names = q.data?.names ?? {};
  const resName = (a: Alert) => (a.resourceId ? (names[a.resourceId]?.resourceKey?.name ?? a.resourceId) : "—");
  const cols: Column<Alert>[] = [
    { key: "level", header: tr("Criticality"), width: "8rem", cell: (a) => <Badge tone={levelTone(a.alertLevel)}>{tr(LEVEL_LABEL[a.alertLevel ?? ""] ?? words(a.alertLevel))}</Badge>, value: (a) => LEVELS.indexOf(a.alertLevel ?? "") },
    { key: "name", header: tr("Alert"), wrap: true, cell: (a) => <span className="font-medium">{a.alertDefinitionName || a.alertDefinitionId || a.alertId}</span>, value: (a) => a.alertDefinitionName },
    { key: "res", header: tr("Resource"), cell: resName, value: resName },
    { key: "impact", header: tr("Impact"), width: "7rem", hideBelow: "lg", cell: (a) => words(a.alertImpact), value: (a) => a.alertImpact },
    { key: "status", header: tr("Status"), width: "7rem", cell: (a) => words(a.status), value: (a) => a.status },
    { key: "state", header: tr("State"), width: "8rem", cell: (a) => (a.controlState === "SUSPENDED" ? tr("Suspended until {t}", { t: when(a.suspendUntilTimeUTC) }) : words(a.controlState)), value: (a) => a.controlState },
    { key: "owner", header: tr("Owner"), hideBelow: "xl", cell: (a) => a.ownerName || "—", value: (a) => a.ownerName },
    { key: "start", header: tr("Started"), width: "11rem", cell: (a) => when(a.startTimeUTC), value: (a) => a.startTimeUTC },
  ];
  const isOpen = (a: Alert) => a.status !== "CANCELED";
  return (
    <>
      <ErrorNotice error={q.error} className="mb-4" />
      <DataTable
        rows={ready ? q.data?.alerts : []}
        columns={cols}
        rowKey={(a) => a.alertId}
        loading={ready && q.isPending}
        tableId="ops-alerts"
        noun={tr("alerts")}
        rowLabel={(a) => a.alertDefinitionName ?? a.alertId}
        onRefresh={() => q.refetch()}
        refreshing={q.isFetching}
        toolbar={
          <div className="flex gap-2">
            <div className="w-40">
              <Picker id="ops-active" value={active} onChange={setActive} options={[{ value: "active", label: tr("Active alerts") }, { value: "all", label: tr("All alerts") }]} />
            </div>
            <div className="w-44">
              <Picker id="ops-level" value={level} onChange={setLevel} clearable placeholder={tr("Any criticality")} options={LEVELS.map((l) => ({ value: l, label: tr(LEVEL_LABEL[l]) }))} />
            </div>
          </div>
        }
        rowActions={(a) => [
          { label: tr("Details"), icon: "info", onSelect: () => setOp({ detail: a }) },
          { label: tr("Notes"), icon: "scroll-text", onSelect: () => setOp({ notes: a }) },
          ...(isOpen(a)
            ? [
                a.ownerName ? { label: tr("Release ownership"), icon: "user", onSelect: () => setOp({ release: a }) } : { label: tr("Take ownership"), icon: "user-plus", onSelect: () => setOp({ own: a }) },
                { label: tr("Suspend"), icon: "pause", onSelect: () => setOp({ suspend: a }) },
                { label: tr("Cancel alert"), icon: "x", danger: true, onSelect: () => setOp({ cancel: a }) },
              ]
            : []),
        ]}
      />
      {q.data && q.data.total > q.data.alerts.length && <p className="mt-2 text-xs text-muted">{tr("Showing the first {n} of {total} alerts.", { n: q.data.alerts.length, total: q.data.total })}</p>}
      {op && "suspend" in op && <SuspendDialog a={op.suspend} onClose={() => setOp(null)} />}
      {op && "cancel" in op && (
        <AlertAction a={op.cancel} action="cancel" danger title={tr("Cancel alert {name}", { name: op.cancel.alertDefinitionName ?? op.cancel.alertId })} submit={tr("Cancel alert")} done={tr("Alert canceled")} onClose={() => setOp(null)}>
          <p className="text-sm">{tr("The alert is closed. VCF Operations raises it again if its symptoms are still present.")}</p>
        </AlertAction>
      )}
      {op && "own" in op && <AlertAction a={op.own} action="takeownership" title={tr("Take ownership of {name}", { name: op.own.alertDefinitionName ?? op.own.alertId })} submit={tr("Take ownership")} done={tr("You own the alert")} onClose={() => setOp(null)} />}
      {op && "release" in op && (
        <AlertAction a={op.release} action="releaseownership" title={tr("Release ownership of {name}", { name: op.release.alertDefinitionName ?? op.release.alertId })} submit={tr("Release")} done={tr("Ownership released")} onClose={() => setOp(null)}>
          <p className="text-sm">{tr("Owner: {name}", { name: op.release.ownerName ?? "" })}</p>
        </AlertAction>
      )}
      {op && "detail" in op && <AlertDetail a={op.detail} resource={resName(op.detail)} onClose={() => setOp(null)} />}
      {op && "notes" in op && <NotesDialog a={op.notes} onClose={() => setOp(null)} />}
    </>
  );
}

function AlertAction({ a, action, query = "", title, submit, done, danger, canSubmit, onClose, children }: { a: Alert; action: string; query?: string; title: string; submit: string; done: string; danger?: boolean; canSubmit?: boolean; onClose: () => void; children?: React.ReactNode }) {
  return (
    <PlatformAction scope="ops" danger={danger} canSubmit={canSubmit} onClose={onClose} title={title} submitLabel={submit} done={done} run={() => ops.post(`alerts?action=${action}${query}`, { uuids: [a.alertId] })}>
      {children}
    </PlatformAction>
  );
}

function SuspendDialog({ a, onClose }: { a: Alert; onClose: () => void }) {
  const [minutes, setMinutes] = useState("60");
  const n = Number(minutes);
  const ok = Number.isInteger(n) && n >= 1 && n <= 525600;
  return (
    <AlertAction a={a} action="suspend" query={`&minutes=${ok ? n : 0}`} canSubmit={ok} title={tr("Suspend {name}", { name: a.alertDefinitionName ?? a.alertId })} submit={tr("Suspend")} done={tr("Alert suspended")} onClose={onClose}>
      <Field label={tr("Minutes")} hint={ok ? tr("The alert stays out of the active list until then") : tr("A whole number of minutes, 1 to 525600")}>
        {(fid) => <Input id={fid} value={minutes} onChange={(e) => setMinutes(e.target.value)} inputMode="numeric" autoComplete="off" />}
      </Field>
    </AlertAction>
  );
}

interface Condition {
  id?: string;
  severity?: string;
  condition?: { key?: string; operator?: string; value?: string; type?: string; faultKey?: string; message?: string; eventType?: string };
}
interface SymptomsAnswer {
  contributingSymptoms?: { alertId?: string; contributingSymptoms?: { contributingSymptoms?: { symptomId?: string; symptomDefinitionsIds?: string[]; alertConditions?: Condition[] }[] } }[];
}
interface Definition {
  id?: string;
  name?: string;
  description?: string;
  states?: { severity?: string; impact?: { detail?: string }; recommendationPriorityMap?: Record<string, number> }[];
}

function AlertDetail({ a, resource, onClose }: { a: Alert; resource: string; onClose: () => void }) {
  const sym = useQuery({ queryKey: ["ops", "symptoms", a.alertId], queryFn: () => ops.get<SymptomsAnswer>(`alerts/contributingsymptoms?id=${enc(a.alertId)}`), retry: false });
  const def = useQuery({
    queryKey: ["ops", "definition", a.alertDefinitionId],
    enabled: !!a.alertDefinitionId,
    retry: false,
    queryFn: async () => {
      const d = await ops.get<Definition>(`alertdefinitions/${enc(a.alertDefinitionId ?? "")}`);
      const pri: Record<string, number> = {};
      for (const s of d.states ?? []) Object.assign(pri, s.recommendationPriorityMap ?? {});
      const ids = Object.keys(pri).slice(0, 50);
      const recs = ids.length ? ((await ops.get<{ recommendations?: { id: string; description?: string }[] }>(`recommendations?${ids.map((i) => `id=${enc(i)}`).join("&")}`)).recommendations ?? []) : [];
      recs.sort((x, y) => (pri[x.id] ?? 99) - (pri[y.id] ?? 99));
      return { d, recs };
    },
  });
  const conditions = (sym.data?.contributingSymptoms ?? []).flatMap((s) => s.contributingSymptoms?.contributingSymptoms ?? []).flatMap((s) => s.alertConditions ?? []);
  const cond = (c: Condition) => {
    const x = c.condition ?? {};
    return x.message || [x.key ?? x.faultKey ?? x.eventType, x.operator, x.value].filter(Boolean).join(" ") || c.id || "—";
  };
  return (
    <Dialog open onClose={onClose} size="lg" title={a.alertDefinitionName ?? a.alertId} description={tr("{level} alert on {resource}, started {t}", { level: tr(LEVEL_LABEL[a.alertLevel ?? ""] ?? words(a.alertLevel)), resource, t: when(a.startTimeUTC) })} footer={<Button onClick={onClose}>{tr("Close")}</Button>}>
      <div className="space-y-4 text-sm">
        {def.data?.d.description && <p>{def.data.d.description}</p>}
        <section>
          <h3 className="mb-1 font-medium">{tr("Symptoms")}</h3>
          <ErrorNotice error={sym.error} />
          {sym.isPending ? <p className="text-muted">{tr("Loading…")}</p> : conditions.length ? (
            <ul className="list-disc space-y-1 pl-5">
              {conditions.map((c, i) => (
                <li key={c.id ?? i}>
                  <span className="font-mono text-xs">{cond(c)}</span> {c.severity && <Badge tone={levelTone(c.severity)}>{tr(LEVEL_LABEL[c.severity] ?? words(c.severity))}</Badge>}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-muted">{tr("No symptom details.")}</p>
          )}
        </section>
        <section>
          <h3 className="mb-1 font-medium">{tr("Recommendations")}</h3>
          <ErrorNotice error={def.error} />
          {def.isPending && a.alertDefinitionId ? <p className="text-muted">{tr("Loading…")}</p> : def.data?.recs.length ? (
            <ol className="list-decimal space-y-1 pl-5">
              {def.data.recs.map((r) => (
                <li key={r.id}>{r.description || r.id}</li>
              ))}
            </ol>
          ) : (
            <p className="text-muted">{tr("No recommendations.")}</p>
          )}
        </section>
        <p className="font-mono text-xs text-muted">{a.alertId}</p>
      </div>
    </Dialog>
  );
}

function NotesDialog({ a, onClose }: { a: Alert; onClose: () => void }) {
  const notes = useQuery({ queryKey: ["ops", "notes", a.alertId], queryFn: () => ops.get<{ alertNotes?: Note[] }>(`alerts/${enc(a.alertId)}/notes`), retry: false });
  const [add, setAdd] = useState(false);
  const [del, setDel] = useState<Note | null>(null);
  const list = [...(notes.data?.alertNotes ?? [])].sort((x, y) => (y.creationTimeUTC ?? 0) - (x.creationTimeUTC ?? 0));
  return (
    <>
      {!add && !del && (
      <Dialog
        open
        onClose={onClose}
        size="lg"
        title={tr("Notes: {name}", { name: a.alertDefinitionName ?? a.alertId })}
        footer={
          <>
            <Button onClick={onClose}>{tr("Close")}</Button>
            <Button variant="primary" onClick={() => setAdd(true)}>
              {tr("Add note")}
            </Button>
          </>
        }
      >
        <ErrorNotice error={notes.error} />
        {notes.isPending ? <p className="text-sm text-muted">{tr("Loading…")}</p> : list.length === 0 ? <p className="text-sm text-muted">{tr("No notes yet.")}</p> : (
          <ul className="space-y-3">
            {list.map((n) => (
              <li key={n.id} className="rounded-md border border-line px-3 py-2">
                <div className="mb-1 flex items-center justify-between gap-2 text-xs text-muted">
                  <span>
                    {n.userName ?? "—"} · {when(n.creationTimeUTC)}
                  </span>
                  {n.type !== "SYSTEM" && (
                    <Button variant="ghost" onClick={() => setDel(n)}>
                      {tr("Delete")}
                    </Button>
                  )}
                </div>
                <p className="whitespace-pre-wrap text-sm">{n.note}</p>
              </li>
            ))}
          </ul>
        )}
      </Dialog>
      )}
      {add && <AddNote a={a} onClose={() => setAdd(false)} />}
      {del && (
        <PlatformAction scope="ops" danger onClose={() => setDel(null)} title={tr("Delete note")} submitLabel={tr("Delete")} done={tr("Note deleted")} run={() => ops.del(`alerts/${enc(a.alertId)}/notes/${enc(del.id)}`)}>
          <p className="whitespace-pre-wrap text-sm">{del.note}</p>
        </PlatformAction>
      )}
    </>
  );
}

function AddNote({ a, onClose }: { a: Alert; onClose: () => void }) {
  const [text, setText] = useState("");
  const ok = text.trim().length > 0 && text.length <= 4000;
  return (
    <PlatformAction scope="ops" size="md" canSubmit={ok} onClose={onClose} title={tr("Add note")} submitLabel={tr("Add")} done={tr("Note added")} run={() => ops.post(`alerts/${enc(a.alertId)}/notes`, { content: text.trim() })}>
      <Field label={tr("Note")}>{(fid) => <Textarea id={fid} rows={4} value={text} onChange={(e) => setText(e.target.value)} />}</Field>
    </PlatformAction>
  );
}

/* ------------------------------------------------------------------ health */

function Health({ ready }: { ready: boolean }) {
  const [health, setHealth] = useState("attention");
  const q = useQuery({
    queryKey: ["ops", "resources", health],
    enabled: ready,
    retry: false,
    queryFn: async () => {
      const hs = health === "attention" ? ["RED", "ORANGE", "YELLOW"] : health === "all" ? [] : [health];
      const filter = hs.map((h) => `resourceHealth=${h}`).join("&");
      const r = await ops.get<{ resourceList?: Resource[]; pageInfo?: { totalCount?: number } }>(`resources?${filter ? `${filter}&` : ""}page=0&pageSize=1000`);
      return { list: r.resourceList ?? [], total: r.pageInfo?.totalCount ?? 0 };
    },
  });
  const badge = (r: Resource, t: string) => r.badges?.find((b) => b.type === t);
  const score = (r: Resource, t: string) => {
    const b = badge(r, t);
    return b?.score != null && b.score >= 0 ? `${Math.round(b.score)}` : "—";
  };
  const cols: Column<Resource>[] = [
    { key: "health", header: tr("Health"), width: "8rem", cell: (r) => <Badge tone={healthTone(r.resourceHealth)}>{tr(HEALTH_LABEL[r.resourceHealth ?? ""] ?? words(r.resourceHealth))}</Badge>, value: (r) => HEALTH.indexOf(r.resourceHealth ?? "GREY") },
    { key: "name", header: tr("Resource"), cell: (r) => <span className="font-medium">{r.resourceKey?.name ?? r.identifier}</span>, value: (r) => r.resourceKey?.name },
    { key: "kind", header: tr("Kind"), cell: (r) => r.resourceKey?.resourceKindKey ?? "—", value: (r) => r.resourceKey?.resourceKindKey },
    { key: "adapter", header: tr("Adapter"), hideBelow: "lg", cell: (r) => r.resourceKey?.adapterKindKey ?? "—", value: (r) => r.resourceKey?.adapterKindKey },
    { key: "hv", header: tr("Health score"), width: "8rem", cell: (r) => (r.resourceHealthValue != null && r.resourceHealthValue >= 0 ? Math.round(r.resourceHealthValue) : "—"), value: (r) => r.resourceHealthValue },
    { key: "risk", header: tr("Risk"), width: "6rem", hideBelow: "xl", cell: (r) => score(r, "RISK"), value: (r) => badge(r, "RISK")?.score },
    { key: "eff", header: tr("Efficiency"), width: "7rem", hideBelow: "xl", cell: (r) => score(r, "EFFICIENCY"), value: (r) => badge(r, "EFFICIENCY")?.score },
  ];
  return (
    <>
      <ErrorNotice error={q.error} className="mb-4" />
      <DataTable
        rows={ready ? q.data?.list : []}
        columns={cols}
        rowKey={(r) => r.identifier}
        loading={ready && q.isPending}
        tableId="ops-resources"
        noun={tr("resources")}
        rowLabel={(r) => r.resourceKey?.name ?? r.identifier}
        onRefresh={() => q.refetch()}
        refreshing={q.isFetching}
        toolbar={
          <div className="w-52">
            <Picker
              id="ops-health"
              value={health}
              onChange={setHealth}
              options={[{ value: "attention", label: tr("Needs attention") }, ...HEALTH.map((h) => ({ value: h, label: tr(HEALTH_LABEL[h]) })), { value: "all", label: tr("All resources") }]}
            />
          </div>
        }
      />
      {q.data && q.data.total > q.data.list.length && <p className="mt-2 text-xs text-muted">{tr("Showing the first {n} of {total} resources.", { n: q.data.list.length, total: q.data.total })}</p>}
    </>
  );
}
