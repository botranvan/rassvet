/**
 * VCF Operations extension: alerts (symptoms, recommendations, notes; suspend, cancel, take /
 * release ownership) and resource health, through `/api/ext/vcf-operations/*`. The server holds
 * the VCF Operations token; the browser only sees these answers.
 */
import { useState } from "react";
import {
  ActionDialog,
  Badge,
  Button,
  type Column,
  DataTable,
  Dialog,
  ErrorNotice,
  type ExtensionUi,
  Field,
  Input,
  PageHeader,
  Picker,
  Tabs,
  Textarea,
  api,
  tr,
  useQuery,
  useQueryClient,
} from "@rassvet/sdk";

const ID = "vcf-operations";
const enc = encodeURIComponent;
const base = `/ext/${ID}`;

interface Info {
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
const level = (l?: string) => tr(LEVEL_LABEL[l ?? ""] ?? words(l));

function OperationsPage() {
  const info = useQuery({ queryKey: [ID, "info"], queryFn: () => api.get<Info>(`${base}/info`), retry: false });
  const [tab, setTab] = useState<"alerts" | "health">("alerts");
  const ready = !!info.data?.connected;
  return (
    <>
      <PageHeader title={tr("VCF Operations")} description={tr("Alerts and resource health from the VCF Operations of this instance{fqdn}.", { fqdn: info.data?.fqdn ? ` (${info.data.fqdn})` : "" })} />
      <ErrorNotice error={info.error} className="mb-4" />
      {info.data && !info.data.present && <p className="mb-4 text-sm text-muted">{tr("No VCF Operations found for this cloud: the SDDC Manager lists none, and no url is set in [cloud.extensions.vcf-operations].")}</p>}
      {info.data?.present && !ready && (
        <p className="mb-4 rounded-md border border-line bg-surface px-3 py-2 text-xs text-muted">{tr("Not signed in to VCF Operations {fqdn}: {error}", { fqdn: info.data.fqdn ?? "", error: info.data.error ?? "" })}</p>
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
  const [lvl, setLvl] = useState("");
  const q = useQuery({
    queryKey: [ID, "alerts", active, lvl],
    enabled: ready,
    retry: false,
    queryFn: () => api.get<{ alerts: Alert[]; names: Record<string, string>; total: number }>(`${base}/alerts?active=${active === "active"}${lvl ? `&level=${lvl}` : ""}`),
  });
  const [op, setOp] = useState<AlertOp | null>(null);
  const resName = (a: Alert) => (a.resourceId ? (q.data?.names[a.resourceId] ?? a.resourceId) : "—");
  const name = (a: Alert) => a.alertDefinitionName ?? a.alertId;
  const cols: Column<Alert>[] = [
    { key: "level", header: tr("Criticality"), width: "8rem", cell: (a) => <Badge tone={levelTone(a.alertLevel)}>{level(a.alertLevel)}</Badge>, value: (a) => LEVELS.indexOf(a.alertLevel ?? "") },
    { key: "name", header: tr("Alert"), wrap: true, cell: (a) => <span className="font-medium">{name(a)}</span>, value: (a) => a.alertDefinitionName },
    { key: "res", header: tr("Resource"), cell: resName, value: resName },
    { key: "impact", header: tr("Impact"), width: "7rem", hideBelow: "lg", cell: (a) => words(a.alertImpact), value: (a) => a.alertImpact },
    { key: "status", header: tr("Status"), width: "7rem", cell: (a) => words(a.status), value: (a) => a.status },
    { key: "state", header: tr("State"), width: "8rem", cell: (a) => (a.controlState === "SUSPENDED" ? tr("Suspended until {t}", { t: when(a.suspendUntilTimeUTC) }) : words(a.controlState)), value: (a) => a.controlState },
    { key: "owner", header: tr("Owner"), hideBelow: "xl", cell: (a) => a.ownerName || "—", value: (a) => a.ownerName },
    { key: "start", header: tr("Started"), width: "11rem", cell: (a) => when(a.startTimeUTC), value: (a) => a.startTimeUTC },
  ];
  const close = () => setOp(null);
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
        rowLabel={name}
        onRefresh={() => q.refetch()}
        refreshing={q.isFetching}
        toolbar={
          <div className="flex gap-2">
            <div className="w-40">
              <Picker id="ops-active" value={active} onChange={setActive} options={[{ value: "active", label: tr("Active alerts") }, { value: "all", label: tr("All alerts") }]} />
            </div>
            <div className="w-44">
              <Picker id="ops-level" value={lvl} onChange={setLvl} clearable placeholder={tr("Any criticality")} options={LEVELS.map((l) => ({ value: l, label: level(l) }))} />
            </div>
          </div>
        }
        rowActions={(a) => [
          { label: tr("Details"), icon: "info", onSelect: () => setOp({ detail: a }) },
          { label: tr("Notes"), icon: "scroll-text", onSelect: () => setOp({ notes: a }) },
          ...(a.status !== "CANCELED"
            ? [
                a.ownerName ? { label: tr("Release ownership"), icon: "user", onSelect: () => setOp({ release: a }) } : { label: tr("Take ownership"), icon: "user-plus", onSelect: () => setOp({ own: a }) },
                { label: tr("Suspend"), icon: "pause", onSelect: () => setOp({ suspend: a }) },
                { label: tr("Cancel alert"), icon: "x", danger: true, onSelect: () => setOp({ cancel: a }) },
              ]
            : []),
        ]}
      />
      {q.data && q.data.total > q.data.alerts.length && <p className="mt-2 text-xs text-muted">{tr("Showing the first {n} of {total} alerts.", { n: q.data.alerts.length, total: q.data.total })}</p>}
      {op && "suspend" in op && <SuspendDialog a={op.suspend} onClose={close} />}
      {op && "cancel" in op && (
        <AlertAction a={op.cancel} action="cancel" danger title={tr("Cancel alert {name}", { name: name(op.cancel) })} submit={tr("Cancel alert")} done={tr("Alert canceled")} onClose={close}>
          <p className="text-sm">{tr("The alert is closed. VCF Operations raises it again if its symptoms are still present.")}</p>
        </AlertAction>
      )}
      {op && "own" in op && <AlertAction a={op.own} action="takeownership" title={tr("Take ownership of {name}", { name: name(op.own) })} submit={tr("Take ownership")} done={tr("You own the alert")} onClose={close} />}
      {op && "release" in op && (
        <AlertAction a={op.release} action="releaseownership" title={tr("Release ownership of {name}", { name: name(op.release) })} submit={tr("Release")} done={tr("Ownership released")} onClose={close}>
          <p className="text-sm">{tr("Owner: {name}", { name: op.release.ownerName ?? "" })}</p>
        </AlertAction>
      )}
      {op && "detail" in op && <AlertDetail a={op.detail} resource={resName(op.detail)} onClose={close} />}
      {op && "notes" in op && <NotesDialog a={op.notes} onClose={close} />}
    </>
  );
}

/** A change, then the extension's cached answers are read again. */
function Change<R>(props: Omit<Parameters<typeof ActionDialog<R>>[0], "onDone"> & { onClose: () => void }) {
  const qc = useQueryClient();
  return <ActionDialog<R> {...props} onDone={() => qc.invalidateQueries({ queryKey: [ID] })} />;
}

function AlertAction({ a, action, minutes, title, submit, done, danger, canSubmit, onClose, children }: { a: Alert; action: string; minutes?: number; title: string; submit: string; done: string; danger?: boolean; canSubmit?: boolean; onClose: () => void; children?: React.ReactNode }) {
  return (
    <Change danger={danger} canSubmit={canSubmit} onClose={onClose} title={title} submitLabel={submit} done={done} run={() => api.post(`${base}/alerts/${enc(a.alertId)}/actions`, { action, ...(minutes ? { minutes } : {}) })}>
      {children}
    </Change>
  );
}

function SuspendDialog({ a, onClose }: { a: Alert; onClose: () => void }) {
  const [minutes, setMinutes] = useState("60");
  const n = Number(minutes);
  const ok = Number.isInteger(n) && n >= 1 && n <= 525600;
  return (
    <AlertAction a={a} action="suspend" minutes={ok ? n : undefined} canSubmit={ok} title={tr("Suspend {name}", { name: a.alertDefinitionName ?? a.alertId })} submit={tr("Suspend")} done={tr("Alert suspended")} onClose={onClose}>
      <Field label={tr("Minutes")} hint={ok ? tr("The alert stays out of the active list until then") : tr("A whole number of minutes, 1 to 525600")}>
        {(fid) => <Input id={fid} value={minutes} onChange={(e) => setMinutes(e.target.value)} inputMode="numeric" autoComplete="off" />}
      </Field>
    </AlertAction>
  );
}

interface Detail {
  description?: string | null;
  conditions: { text: string; severity?: string }[];
  recommendations: { id: string; description?: string }[];
}

function AlertDetail({ a, resource, onClose }: { a: Alert; resource: string; onClose: () => void }) {
  const q = useQuery({
    queryKey: [ID, "detail", a.alertId],
    retry: false,
    queryFn: () => api.get<Detail>(`${base}/alerts/${enc(a.alertId)}/detail${a.alertDefinitionId ? `?definition=${enc(a.alertDefinitionId)}` : ""}`),
  });
  const d = q.data;
  return (
    <Dialog open onClose={onClose} size="lg" title={a.alertDefinitionName ?? a.alertId} description={tr("{level} alert on {resource}, started {t}", { level: level(a.alertLevel), resource, t: when(a.startTimeUTC) })} footer={<Button onClick={onClose}>{tr("Close")}</Button>}>
      <div className="space-y-4 text-sm">
        <ErrorNotice error={q.error} />
        {q.isPending && <p className="text-muted">{tr("Loading…")}</p>}
        {d?.description && <p>{d.description}</p>}
        {d && (
          <>
            <section>
              <h3 className="mb-1 font-medium">{tr("Symptoms")}</h3>
              {d.conditions.length ? (
                <ul className="list-disc space-y-1 pl-5">
                  {d.conditions.map((c, i) => (
                    <li key={i}>
                      <span className="font-mono text-xs">{c.text}</span> {c.severity && <Badge tone={levelTone(c.severity)}>{level(c.severity)}</Badge>}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-muted">{tr("No symptom details.")}</p>
              )}
            </section>
            <section>
              <h3 className="mb-1 font-medium">{tr("Recommendations")}</h3>
              {d.recommendations.length ? (
                <ol className="list-decimal space-y-1 pl-5">
                  {d.recommendations.map((r) => (
                    <li key={r.id}>{r.description || r.id}</li>
                  ))}
                </ol>
              ) : (
                <p className="text-muted">{tr("No recommendations.")}</p>
              )}
            </section>
          </>
        )}
        <p className="font-mono text-xs text-muted">{a.alertId}</p>
      </div>
    </Dialog>
  );
}

function NotesDialog({ a, onClose }: { a: Alert; onClose: () => void }) {
  const notes = useQuery({ queryKey: [ID, "notes", a.alertId], queryFn: () => api.get<{ notes: Note[] }>(`${base}/alerts/${enc(a.alertId)}/notes`), retry: false });
  const [add, setAdd] = useState(false);
  const [del, setDel] = useState<Note | null>(null);
  const list = [...(notes.data?.notes ?? [])].sort((x, y) => (y.creationTimeUTC ?? 0) - (x.creationTimeUTC ?? 0));
  return (
    <>
      {/* Unmounted, not closed, while another dialog is open: closing it would end the flow. */}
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
          {notes.isPending ? (
            <p className="text-sm text-muted">{tr("Loading…")}</p>
          ) : list.length === 0 ? (
            <p className="text-sm text-muted">{tr("No notes yet.")}</p>
          ) : (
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
        <Change danger onClose={() => setDel(null)} title={tr("Delete note")} submitLabel={tr("Delete")} done={tr("Note deleted")} run={() => api.del(`${base}/alerts/${enc(a.alertId)}/notes/${enc(del.id)}`)}>
          <p className="whitespace-pre-wrap text-sm">{del.note}</p>
        </Change>
      )}
    </>
  );
}

function AddNote({ a, onClose }: { a: Alert; onClose: () => void }) {
  const [text, setText] = useState("");
  const ok = text.trim().length > 0 && text.length <= 4000;
  return (
    <Change size="md" canSubmit={ok} onClose={onClose} title={tr("Add note")} submitLabel={tr("Add")} done={tr("Note added")} run={() => api.post(`${base}/alerts/${enc(a.alertId)}/notes`, { content: text.trim() })}>
      <Field label={tr("Note")}>{(fid) => <Textarea id={fid} rows={4} value={text} onChange={(e) => setText(e.target.value)} />}</Field>
    </Change>
  );
}

/* ------------------------------------------------------------------ health */

function Health({ ready }: { ready: boolean }) {
  const [health, setHealth] = useState("attention");
  const q = useQuery({
    queryKey: [ID, "resources", health],
    enabled: ready,
    retry: false,
    queryFn: () => api.get<{ resources: Resource[]; total: number }>(`${base}/resources?health=${health}`),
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
        rows={ready ? q.data?.resources : []}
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
            <Picker id="ops-health" value={health} onChange={setHealth} options={[{ value: "attention", label: tr("Needs attention") }, ...HEALTH.map((h) => ({ value: h, label: tr(HEALTH_LABEL[h]) })), { value: "all", label: tr("All resources") }]} />
          </div>
        }
      />
      {q.data && q.data.total > q.data.resources.length && <p className="mt-2 text-xs text-muted">{tr("Showing the first {n} of {total} resources.", { n: q.data.resources.length, total: q.data.total })}</p>}
    </>
  );
}

const ui: ExtensionUi = {
  routes: [{ path: "alerts", component: OperationsPage }],
  palette: { keywords: "aria alerts health vrops" },
};
export default ui;
