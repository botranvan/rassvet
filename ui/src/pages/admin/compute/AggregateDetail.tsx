/**
 * Admin: one host aggregate (Compute → Host aggregates → aggregate). Its details and metadata,
 * and its hosts managed in place: the members on one side, the other compute hosts on the
 * other, each row added or removed with one click (no dialog), with the reason when Nova
 * would refuse (a host already in another availability zone).
 */
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { useParams } from "react-router";
import { type Column, DataTable } from "@/components/DataTable";
import { Link, useNavigate } from "@/components/Link";
import { ActionMenu, type MenuEntry } from "@/components/Menu";
import { useToast } from "@/components/Toast";
import { Badge, Button, Card, Detail, ErrorNotice, Icon, Mono, PageHeader, StatusDot, Tabs } from "@/components/ui";
import { fmtDate } from "@/lib/format";
import { os, useInvalidate, useOsGet } from "@/lib/os";
import { useTab } from "@/lib/useTab";
import { tr } from "@/lib/i18n";
import { AGG_LIST, type Aggregate, type ComputeService, aggMeta, svcState, useAggregateActions, useAggregates, useComputeServices } from "./ComputeAdmin";

const TABS = ["overview", "hosts"] as const;

export default function AggregateDetail() {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const agg = useOsGet<Aggregate>("compute", `os-aggregates/${id}`, (r: { aggregate: Aggregate }) => r.aggregate);
  const [tab, setTab] = useTab(TABS, "overview");
  const actions = useAggregateActions({ onDeleted: () => navigate(AGG_LIST) });
  const a = agg.data;
  const meta = a ? aggMeta(a) : {};
  return (
    <>
      <Link to={AGG_LIST} className="mb-3 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink">
        <Icon name="arrow-left" className="size-3.5" />
        {tr("Host aggregates")}
      </Link>
      <PageHeader
        title={a?.name ?? tr("Host aggregate")}
        description={
          a
            ? tr("{zone} · {n} host(s) · {m} metadata key(s)", {
                zone: a.availability_zone ? tr("Zone {availability_zone}", { availability_zone: a.availability_zone }) : tr("No availability zone"),
                n: a.hosts.length,
                m: Object.keys(meta).length,
              })
            : undefined
        }
        actions={a && <ActionMenu variant="button" items={() => actions.items(a, "detail")} />}
      />
      <ErrorNotice error={agg.error} className="mb-4" />
      <Tabs
        value={tab}
        onChange={setTab}
        className="mb-5"
        tabs={[
          { id: "overview", label: tr("Overview") },
          { id: "hosts", label: a ? tr("Hosts ({n})", { n: a.hosts.length }) : tr("Hosts") },
        ]}
      />
      {a && tab === "overview" && (
        <div className="grid items-start gap-6 lg:grid-cols-2">
          <Card
            title={tr("Details")}
            actions={
              <Button className="h-8 px-2.5" onClick={() => actions.openEdit(a)}>
                <Icon name="edit" />
                {tr("Edit")}
              </Button>
            }
          >
            <dl>
              <Detail label={tr("Name")}>{a.name}</Detail>
              <Detail label="ID">
                <Mono>{String(a.id)}</Mono>
              </Detail>
              {a.uuid && (
                <Detail label="UUID">
                  <Mono>{a.uuid}</Mono>
                </Detail>
              )}
              <Detail label={tr("Availability zone")}>{a.availability_zone ? <Badge tone="accent">{a.availability_zone}</Badge> : "—"}</Detail>
              <Detail label={tr("Hosts")}>
                <button type="button" className="text-cable hover:underline" onClick={() => setTab("hosts")}>
                  {tr("{n} host(s)", { n: a.hosts.length })}
                </button>
              </Detail>
              <Detail label={tr("Created")}>{fmtDate(a.created_at) ?? "—"}</Detail>
            </dl>
          </Card>
          <Card
            flush
            title={tr("Metadata")}
            actions={
              <Button className="h-8 px-2.5" onClick={() => actions.openMetadata(a)}>
                <Icon name="tags" />
                {tr("Edit")}
              </Button>
            }
          >
            {Object.keys(meta).length ? (
              <ul className="text-sm">
                {Object.entries(meta)
                  .sort(([x], [y]) => x.localeCompare(y))
                  .map(([k, v]) => (
                    <li key={k} className="flex gap-4 border-b border-line px-5 py-2.5 last:border-0">
                      <Mono className="w-56 min-w-0 shrink-0 truncate text-muted">{k}</Mono>
                      <Mono className="min-w-0 break-all">{v}</Mono>
                    </li>
                  ))}
              </ul>
            ) : (
              <p className="px-5 py-4 text-sm text-muted">{tr("No metadata. Flavors match it with aggregate_instance_extra_specs:<key>=<value>.")}</p>
            )}
          </Card>
        </div>
      )}
      {a && tab === "hosts" && <HostsTab a={a} />}
      {actions.dialogs}
    </>
  );
}

interface HostRow {
  host: string;
  svc?: ComputeService;
  /** Other aggregates of the host. */
  others: Aggregate[];
  /** Zone of another aggregate that keeps the host out of this one (Nova refuses the add). */
  conflict?: Aggregate;
}

function HostsTab({ a }: { a: Aggregate }) {
  const computes = useComputeServices({ binary: "nova-compute" });
  const aggs = useAggregates();
  const invalidate = useInvalidate();
  const toast = useToast();
  const navigate = useNavigate();
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const change = useMutation({
    mutationFn: ({ host, add }: { host: string; add: boolean }) => os.action("compute", `os-aggregates/${a.id}`, add ? { add_host: { host } } : { remove_host: { host } }),
    onMutate: ({ host }) => setBusy((b) => new Set(b).add(host)),
    onSuccess: (_r, { host, add }) => toast(add ? tr("{host} added to {name}", { host, name: a.name }) : tr("{host} removed from {name}", { host, name: a.name })),
    onError: (e, { host }) => toast(`${host}: ${e instanceof Error ? e.message : String(e)}`, "error"),
    onSettled: async (_r, _e, { host }) => {
      await invalidate("compute");
      setBusy((b) => {
        const n = new Set(b);
        n.delete(host);
        return n;
      });
    },
  });
  const all = aggs.data ?? [];
  const row = (host: string): HostRow => {
    const others = all.filter((o) => o.id !== a.id && o.hosts.includes(host));
    return {
      host,
      svc: computes.data?.find((s) => s.host === host),
      others,
      conflict: a.availability_zone ? others.find((o) => o.availability_zone && o.availability_zone !== a.availability_zone) : undefined,
    };
  };
  const members = a.hosts.map(row);
  const candidates = [...new Set((computes.data ?? []).map((s) => s.host))].filter((h) => !a.hosts.includes(h)).map(row);

  const toggle = (r: HostRow, add: boolean) => change.mutate({ host: r.host, add });
  const columns = (add: boolean): Column<HostRow>[] => [
    {
      key: "host",
      header: tr("Host"),
      cell: (r) => (
        <Link to={`/admin/compute/hypervisors/${encodeURIComponent(r.host)}`} className="font-medium text-cable hover:underline">
          {r.host}
        </Link>
      ),
      value: (r) => r.host,
    },
    {
      key: "state",
      header: tr("State"),
      width: "8rem",
      hideBelow: "sm",
      cell: (r) => (r.svc ? <StatusDot status={r.svc.forced_down || r.svc.state === "down" ? "error" : r.svc.status === "disabled" ? "warn" : "ok"} label={svcState(r.svc)} /> : <span className="text-muted">{tr("no service")}</span>),
      value: (r) => (r.svc ? svcState(r.svc) : ""),
    },
    { key: "zone", header: tr("Zone"), width: "7rem", hideBelow: "md", cell: (r) => r.svc?.zone ?? "—", value: (r) => r.svc?.zone ?? "" },
    {
      key: "others",
      header: tr("Other aggregates"),
      hideBelow: "xl",
      cell: (r) => (r.others.length ? r.others.map((o) => o.name).join(", ") : <span className="text-muted">—</span>),
      value: (r) => r.others.map((o) => o.name).join(", "),
    },
    {
      key: "do",
      header: "",
      width: "6.5rem",
      wrap: true,
      cell: (r) => {
        const pending = busy.has(r.host);
        const why = add && r.conflict ? tr("In zone {zone} through {name}", { zone: r.conflict.availability_zone ?? "", name: r.conflict.name }) : undefined;
        return (
          <Button className="h-7 px-2" disabled={pending || !!why} title={why} onClick={() => toggle(r, add)}>
            {pending ? <span className="size-3 animate-spin rounded-full border-2 border-current border-r-transparent" /> : <Icon name={add ? "plus" : "minus"} />}
            {add ? tr("Add") : tr("Remove")}
          </Button>
        );
      },
    },
  ];
  const menu = (r: HostRow, add: boolean): MenuEntry[] => [
    { label: tr("Open host"), icon: "server", onSelect: () => navigate(`/admin/compute/hypervisors/${encodeURIComponent(r.host)}`) },
    "-",
    add
      ? { label: tr("Add to {name}", { name: a.name }), icon: "plus", disabled: busy.has(r.host) || (r.conflict ? tr("In zone {zone} through {name}", { zone: r.conflict.availability_zone ?? "", name: r.conflict.name }) : false), onSelect: () => toggle(r, true) }
      : { label: tr("Remove from {name}", { name: a.name }), icon: "minus", danger: true, disabled: busy.has(r.host), onSelect: () => toggle(r, false) },
  ];
  return (
    <>
      <ErrorNotice error={computes.error ?? aggs.error} className="mb-4" />
      {a.availability_zone && (
        <p className="mb-4 text-sm text-muted">
          {tr("Hosts added here move to zone {availability_zone}; removed hosts go back to the default zone. A host already in another zone can't be added.", { availability_zone: a.availability_zone })}
        </p>
      )}
      <div className="grid items-start gap-6 2xl:grid-cols-2">
        <section className="min-w-0">
          <h2 className="mb-2 text-sm font-semibold">{tr("In this aggregate ({n})", { n: members.length })}</h2>
          <DataTable
            rows={members}
            columns={columns(false)}
            rowKey={(r) => r.host}
            loading={computes.isPending}
            tableId="admin-aggregate-members"
            noun={tr("hosts")}
            rowLabel={(r) => r.host}
            filterPlaceholder={tr("Filter hosts")}
            empty={tr("No hosts yet. Add compute hosts from the list of other hosts.")}
            onRefresh={() => invalidate("compute")}
            refreshing={computes.isFetching || aggs.isFetching}
            rowActions={(r) => menu(r, false)}
          />
        </section>
        <section className="min-w-0">
          <h2 className="mb-2 text-sm font-semibold">{tr("Other compute hosts ({n})", { n: candidates.length })}</h2>
          <DataTable
            rows={computes.data ? candidates : undefined}
            columns={columns(true)}
            rowKey={(r) => r.host}
            loading={computes.isPending}
            tableId="admin-aggregate-candidates"
            noun={tr("hosts")}
            rowLabel={(r) => r.host}
            filterPlaceholder={tr("Filter hosts")}
            empty={tr("Every compute host is already in this aggregate.")}
            onRefresh={() => invalidate("compute")}
            refreshing={computes.isFetching || aggs.isFetching}
            rowActions={(r) => menu(r, true)}
          />
        </section>
      </div>
    </>
  );
}

