/**
 * One datastore: its details (vSphere Automation `vcenter/datastore/<id>`, with the capacity
 * from the list's summary `vcenter/datastore?datastores=<id>`), its folders and files (vim25
 * datastore browser) and its permissions.
 */
import { useState } from "react";
import { Link, useParams } from "react-router";
import { Button, Card, Detail, ErrorNotice, Icon, Mono, PageHeader, StatusDot, Tabs } from "@/components/ui";
import { tr } from "@/lib/i18n";
import { useTab } from "@/lib/useTab";
import { Usage } from "../vcf/common";
import { type Datastore, bytes, useVcenters, useVs } from "./api";
import { PermissionsPanel } from "./Permissions";
import { DatastoreFiles } from "./vimInventory";
import { RenameEntityDialog } from "./VmTemplates";

const enc = encodeURIComponent;

export const datastorePath = (vc: string, datastore: string) => `/vsphere/datastores/${enc(vc)}/${enc(datastore)}`;

/** vSphere Automation `vcenter.Datastore.Info`. */
type Info = { name: string; type: string; accessible: boolean; free_space?: number; multiple_host_access: boolean; thin_provisioning_supported: boolean };

const TABS = ["overview", "files", "permissions"] as const;

export function DatastoreDetail() {
  const { vc = "", datastore = "" } = useParams();
  const info = useVs<Info>(vc, `vcenter/datastore/${enc(datastore)}`);
  // The capacity is only in the list's summaries.
  const summary = useVs<Datastore[]>(vc, `vcenter/datastore?datastores=${enc(datastore)}`);
  const vcs = useVcenters();
  const where = vcs.data?.find((v) => v.id === vc);
  const [tab, setTab] = useTab(TABS, "overview");
  const [renaming, setRenaming] = useState(false);
  const d = info.data;
  const s = summary.data?.find((x) => x.datastore === datastore);
  const name = d?.name ?? s?.name ?? datastore;
  const free = d?.free_space ?? s?.free_space;
  const capacity = s?.capacity;
  const pct = capacity ? Math.round(((capacity - (free ?? 0)) / capacity) * 100) : null;
  return (
    <>
      <Link to="/vsphere/datastores" className="mb-3 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink">
        <Icon name="arrow-left" className="size-3.5" />
        {tr("Datastores")}
      </Link>
      <PageHeader
        title={name}
        description={
          d && (
            <span className="inline-flex flex-wrap items-center gap-2">
              <StatusDot status={d.accessible ? "ok" : "error"} label={d.accessible ? tr("Accessible") : tr("Not accessible")} />
              <span>· {d.type}</span>
              {capacity ? <span>· {tr("{free} free of {total}", { free: bytes(free), total: bytes(capacity) })}</span> : null}
              {where && vcs.many && <span>· {where.label}</span>}
            </span>
          )
        }
        actions={
          d && (
            <Button onClick={() => setRenaming(true)}>
              <Icon name="pencil" />
              {tr("Rename")}
            </Button>
          )
        }
      />
      <ErrorNotice error={info.error} className="mb-4" />
      {info.isPending && <p className="text-sm text-muted">{tr("Loading…")}</p>}
      {d && (
        <>
          <Tabs
            value={tab}
            onChange={setTab}
            className="mb-5"
            tabs={[
              { id: "overview", label: tr("Overview") },
              { id: "files", label: tr("Files") },
              { id: "permissions", label: tr("Permissions") },
            ]}
          />
          {tab === "overview" && (
            <section className="grid items-start gap-6 lg:grid-cols-2">
              <Card title={tr("Details")}>
                <dl>
                  <Detail label={tr("Name")}>{d.name}</Detail>
                  <Detail label={tr("Type")}>{d.type}</Detail>
                  <Detail label={tr("State")}>{d.accessible ? tr("Accessible") : tr("Not accessible")}</Detail>
                  <Detail label={tr("Shared by hosts")}>{d.multiple_host_access ? tr("Yes") : tr("No")}</Detail>
                  <Detail label={tr("Thin provisioning")}>{d.thin_provisioning_supported ? tr("Supported") : tr("Not supported")}</Detail>
                  {where && <Detail label={tr("vCenter Server")}>{where.label}</Detail>}
                  <Detail label={tr("ID")}>
                    <Mono>{datastore}</Mono>
                  </Detail>
                </dl>
              </Card>
              <Card title={tr("Capacity")}>
                <ErrorNotice error={summary.error} className="mb-3" />
                <div className="mb-4">
                  <Usage pct={pct} text={capacity ? tr("{free} free of {total}", { free: bytes(free), total: bytes(capacity) }) : undefined} />
                </div>
                <dl>
                  <Detail label={tr("Capacity")}>{bytes(capacity)}</Detail>
                  <Detail label={tr("Used")}>{capacity ? bytes(capacity - (free ?? 0)) : "—"}</Detail>
                  <Detail label={tr("Free")}>{bytes(free)}</Detail>
                </dl>
              </Card>
            </section>
          )}
          {tab === "files" && <DatastoreFiles vc={vc} datastore={datastore} name={name} />}
          {tab === "permissions" && <PermissionsPanel target={{ vc, type: "Datastore", id: datastore, name }} />}
        </>
      )}
      {renaming && <RenameEntityDialog vc={vc} type="Datastore" id={datastore} name={name} onClose={() => setRenaming(false)} />}
    </>
  );
}
