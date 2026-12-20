/**
 * Content libraries of every vCenter (REST `content/library`, `content/local-library`,
 * `content/subscribed-library`): the list (a tab of the Templates page) and a page per library
 * with its settings and items. Local libraries renamed, described or deleted, subscribed
 * libraries synced; library items renamed, described (`PATCH content/library/item/{id}`) or
 * deleted.
 */
import { useQueries } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { type Column, DataTable } from "@/components/DataTable";
import { ActionMenu, type MenuEntry } from "@/components/Menu";
import { Badge, Button, Card, Detail, ErrorNotice, Field, Icon, Input, Mono, PageHeader, Tabs } from "@/components/ui";
import { fmtDate } from "@/lib/format";
import { tr } from "@/lib/i18n";
import { useTab } from "@/lib/useTab";
import { PlatformAction } from "../vcf/common";
import { type At, type Datastore, type LibraryItem, bytes, useAllLibraryItems, useVcenters, useVs, vs } from "./api";
import { datastorePath } from "./DatastoreDetail";
import { ImportDialog, ImportsCard, useImports } from "./LibraryImport";

const enc = encodeURIComponent;

/** `GET content/library/{id}`. */
export interface Library {
  id: string;
  name: string;
  description?: string;
  type?: "LOCAL" | "SUBSCRIBED" | string;
  creation_time?: string;
  last_sync_time?: string;
  storage_backings?: { type?: string; datastore_id?: string }[];
  subscription_info?: { subscription_url?: string; automatic_sync_enabled?: boolean; on_demand?: boolean };
}

export async function libraries(vc: string): Promise<Library[]> {
  const ids = await vs.get<string[]>(vc, "content/library");
  return Promise.all(ids.map((id) => vs.get<Library>(vc, `content/library/${enc(id)}`)));
}

const nameOk = (n: string) => n.trim().length > 0 && n.trim().length <= 80;

export const libraryPath = (vc: string, id: string) => `/vsphere/templates/libraries/${enc(vc)}/${enc(id)}`;

const isLocal = (l: Library) => l.type !== "SUBSCRIBED";

/** Every content library of every signed-in vCenter (the same cache as the import dialog's). */
export function useLibraryList() {
  const vcs = useVcenters();
  const connected = (vcs.data ?? []).filter((v) => v.connected);
  const results = useQueries({ queries: connected.map((v) => ({ queryKey: ["vsphere", v.id, "libraries"], queryFn: () => libraries(v.id), retry: false })) });
  const pending = !vcs.data || results.some((r) => r.isPending);
  return {
    rows: pending ? undefined : results.flatMap((r, i) => (r.data ?? []).map((l): At<Library> => ({ ...l, vc: connected[i].id }))),
    error: vcs.error ?? results.find((r) => r.error)?.error ?? null,
    fetching: results.some((r) => r.isFetching),
    refetch: () => results.forEach((r) => r.refetch()),
    many: vcs.many,
    label: (vc: string) => connected.find((v) => v.id === vc)?.label ?? vc,
  };
}

type Op = { kind: "edit" | "delete" | "sync"; l: At<Library> };

/** ⋮ entries of a library and the dialogs they open. `items`: the library items, to count them. */
export function useLibraryActions(items: At<LibraryItem>[] | undefined, onDeleted?: () => void) {
  const [op, setOp] = useState<Op | null>(null);
  const count = (l: At<Library>) => items?.filter((i) => i.vc === l.vc && i.library_id === l.id).length;
  const menu = (l: At<Library>): MenuEntry[] =>
    isLocal(l)
      ? [
          { label: tr("Edit"), icon: "pencil", onSelect: () => setOp({ kind: "edit", l }) },
          "-",
          { label: tr("Delete library"), icon: "trash", danger: true, onSelect: () => setOp({ kind: "delete", l }) },
        ]
      : [{ label: tr("Sync now"), icon: "refresh", onSelect: () => setOp({ kind: "sync", l }) }];
  const dialogs = (
    <>
      {op?.kind === "edit" && <EditDialog title={tr("Edit {name}", { name: op.l.name })} initial={op.l} onClose={() => setOp(null)} run={(b) => vs.patch(op.l.vc, `content/local-library/${enc(op.l.id)}`, b)} />}
      {op?.kind === "sync" && (
        <PlatformAction
          scope="vsphere"
          onClose={() => setOp(null)}
          title={tr("Sync {name}?", { name: op.l.name })}
          submitLabel={tr("Sync now")}
          done={tr("{name}: sync started", { name: op.l.name })}
          run={() => vs.post(op.l.vc, `content/subscribed-library/${enc(op.l.id)}?action=sync`)}
        >
          <p className="text-sm">
            {op.l.subscription_info?.on_demand
              ? tr("The list of items is brought up to date with the published library; item files are still copied only when used.")
              : tr("The items and their files are brought up to date with the published library. Large libraries take a while; vCenter carries on in the background.")}
          </p>
        </PlatformAction>
      )}
      {op?.kind === "delete" && (
        <PlatformAction
          scope="vsphere"
          danger
          onClose={() => setOp(null)}
          onDone={onDeleted}
          title={tr("Delete {name}?", { name: op.l.name })}
          submitLabel={tr("Delete library")}
          done={tr("{name} deleted", { name: op.l.name })}
          run={() => vs.del(op.l.vc, `content/local-library/${enc(op.l.id)}`)}
        >
          <p className="text-sm">
            {count(op.l)
              ? tr("The library and its {n} item(s), with their files on the datastore, are deleted. Virtual machines already created from them are not affected.", { n: count(op.l) ?? 0 })
              : tr("The library is deleted.")}
          </p>
        </PlatformAction>
      )}
    </>
  );
  return { menu, dialogs, open: (kind: Op["kind"], l: At<Library>) => setOp({ kind, l }) };
}

const typeLabel = (l: Library) => (isLocal(l) ? tr("Local") : tr("Subscribed"));

/** The "Content libraries" tab of the Templates page: every library, its name opening its page. */
export function LibrariesTable({ items, toolbar }: { items?: At<LibraryItem>[]; toolbar?: ReactNode }) {
  const list = useLibraryList();
  const actions = useLibraryActions(items);
  const navigate = useNavigate();
  const count = (l: At<Library>) => items?.filter((i) => i.vc === l.vc && i.library_id === l.id).length;
  const columns: Column<At<Library>>[] = [
    {
      key: "name",
      header: tr("Name"),
      cell: (l) => (
        <Link to={libraryPath(l.vc, l.id)} className="truncate font-medium text-cable hover:underline">
          {l.name}
        </Link>
      ),
      value: (l) => l.name,
    },
    { key: "type", header: tr("Type"), width: "8rem", cell: (l) => <Badge tone={isLocal(l) ? "neutral" : "accent"}>{typeLabel(l)}</Badge>, value: typeLabel },
    { key: "items", header: tr("Items"), width: "6rem", className: "text-right tabular-nums", cell: (l) => count(l) ?? "—", value: (l) => count(l) ?? 0 },
    ...(list.many ? [{ key: "domain", header: tr("Workload domain"), width: "11rem", hideBelow: "md" as const, cell: (l: At<Library>) => list.label(l.vc), value: (l: At<Library>) => list.label(l.vc) }] : []),
    { key: "synced", header: tr("Last synced"), width: "11rem", hideBelow: "lg", cell: (l) => (isLocal(l) ? "—" : l.last_sync_time ? fmtDate(l.last_sync_time) : tr("Never synced")), value: (l) => l.last_sync_time ?? "" },
    { key: "url", header: tr("Subscription URL"), hideBelow: "xl", mono: true, cell: (l) => l.subscription_info?.subscription_url ?? "—", value: (l) => l.subscription_info?.subscription_url },
    { key: "desc", header: tr("Description"), hideBelow: "lg", cell: (l) => l.description || "—", value: (l) => l.description },
  ];
  return (
    <>
      <ErrorNotice error={list.error} className="mb-4" />
      <DataTable
        rows={list.rows}
        columns={columns}
        rowKey={(l) => `${l.vc}/${l.id}`}
        loading={!list.rows}
        tableId="vs-libraries"
        noun={tr("content libraries")}
        rowLabel={(l) => l.name}
        empty={tr("No content libraries.")}
        onRefresh={list.refetch}
        refreshing={list.fetching}
        toolbar={toolbar}
        rowActions={(l) => [{ label: tr("View details"), icon: "eye", onSelect: () => navigate(libraryPath(l.vc, l.id)) }, "-", ...actions.menu(l)]}
      />
      {actions.dialogs}
    </>
  );
}

const ITEM_TYPES: Record<string, string> = { "vm-template": "VM template", ovf: "OVF template", iso: "ISO image" };

/** Columns of a list of library items; `library`: name of an item's library, to show and link it. */
export function itemColumns(opts: { many?: boolean; label?: (vc: string) => string; library?: (i: At<LibraryItem>) => string | undefined }): Column<At<LibraryItem>>[] {
  const { many, label = (vc: string) => vc, library } = opts;
  return [
    { key: "name", header: tr("Name"), cell: (i) => <span className="font-medium">{i.name}</span>, value: (i) => i.name },
    { key: "type", header: tr("Type"), width: "9rem", cell: (i) => <Badge tone={i.type === "iso" ? "neutral" : "accent"}>{tr(ITEM_TYPES[i.type ?? ""] ?? i.type ?? "—")}</Badge>, value: (i) => i.type },
    ...(library
      ? [
          {
            key: "library",
            header: tr("Content library"),
            width: "12rem",
            hideBelow: "sm" as const,
            cell: (i: At<LibraryItem>) =>
              i.library_id && library(i) ? (
                <Link to={libraryPath(i.vc, i.library_id)} className="truncate text-cable hover:underline">
                  {library(i)}
                </Link>
              ) : (
                "—"
              ),
            value: (i: At<LibraryItem>) => library(i),
          },
        ]
      : []),
    ...(many ? [{ key: "domain", header: tr("Workload domain"), hideBelow: "md" as const, cell: (i: At<LibraryItem>) => label(i.vc), value: (i: At<LibraryItem>) => label(i.vc) }] : []),
    { key: "size", header: tr("Size"), width: "7rem", hideBelow: "md", className: "text-right tabular-nums", cell: (i) => bytes(i.size), value: (i) => i.size, csv: (i) => bytes(i.size) },
    { key: "desc", header: tr("Description"), hideBelow: "lg", cell: (i) => i.description || "—", value: (i) => i.description },
    { key: "modified", header: tr("Updated"), width: "11rem", hideBelow: "xl", cell: (i) => fmtDate(i.last_modified_time ?? i.creation_time), value: (i) => i.last_modified_time ?? i.creation_time },
  ];
}

/** ⋮ entries of a library item and the dialogs they open. */
export function useItemActions() {
  const navigate = useNavigate();
  const [editing, setEditing] = useState<At<LibraryItem> | null>(null);
  const [deleting, setDeleting] = useState<At<LibraryItem> | null>(null);
  const menu = (i: At<LibraryItem>): MenuEntry[] => [
    i.type !== "iso" && { label: tr("Create a virtual machine"), icon: "plus", onSelect: () => navigate("/vsphere/vms/new") },
    { label: tr("Edit name and description"), icon: "pencil", onSelect: () => setEditing(i) },
    "-",
    { label: tr("Delete"), icon: "trash", danger: true, onSelect: () => setDeleting(i) },
  ];
  const dialogs = (
    <>
      {editing && (
        <EditDialog
          title={tr("Edit {name}", { name: editing.name })}
          initial={editing}
          onClose={() => setEditing(null)}
          run={(b) => vs.patch(editing.vc, `content/library/item/${enc(editing.id)}`, b)}
        />
      )}
      {deleting && (
        <PlatformAction
          scope="vsphere"
          danger
          onClose={() => setDeleting(null)}
          title={tr("Delete {name}?", { name: deleting.name })}
          submitLabel={tr("Delete")}
          done={tr("{name} deleted", { name: deleting.name })}
          run={() => vs.del(deleting.vc, `content/library/item/${enc(deleting.id)}`)}
        >
          <p className="text-sm">{tr("The item and its files are deleted from the content library. Virtual machines already created from it are not affected.")}</p>
        </PlatformAction>
      )}
    </>
  );
  return { menu, dialogs };
}

const TABS = ["overview", "items"] as const;

/** One content library: its settings and its items. */
export function LibraryDetail() {
  const { vc = "", library = "" } = useParams();
  const navigate = useNavigate();
  const vcs = useVcenters();
  const where = vcs.data?.find((v) => v.id === vc);
  const info = useVs<Library>(vc, `content/library/${enc(library)}`);
  const all = useAllLibraryItems();
  const items = all.rows?.filter((i) => i.vc === vc && i.library_id === library);
  const datastores = useVs<Datastore[]>(vc, "vcenter/datastore");
  const [tab, setTab] = useTab(TABS, "overview");
  const [importing, setImporting] = useState<"url" | "file" | null>(null);
  const imports = useImports();
  const back = "/vsphere/templates?tab=libraries";
  const actions = useLibraryActions(all.rows, () => navigate(back));
  const itemActions = useItemActions();
  const l: At<Library> | undefined = info.data && { ...info.data, vc };
  const local = !l || isLocal(l);
  const backing = l?.storage_backings?.find((b) => b.datastore_id);
  const dsName = backing && datastores.data?.find((d) => d.datastore === backing.datastore_id)?.name;
  const sub = l?.subscription_info;
  return (
    <>
      <Link to={back} className="mb-3 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink">
        <Icon name="arrow-left" className="size-3.5" />
        {tr("Content libraries")}
      </Link>
      <PageHeader
        title={l?.name ?? tr("Content library")}
        description={
          l && (
            <span className="inline-flex flex-wrap items-center gap-2">
              <Badge tone={local ? "neutral" : "accent"}>{typeLabel(l)}</Badge>
              {items && <span>{tr("{n} item(s)", { n: items.length })}</span>}
              {where && vcs.many && <span>· {where.label}</span>}
            </span>
          )
        }
        actions={
          l &&
          (local ? (
            <>
              <Button onClick={() => setImporting("file")}>
                <Icon name="upload" />
                {tr("Upload file")}
              </Button>
              <ActionMenu
                variant="button"
                items={() => [
                  { label: tr("Import from URL"), icon: "link", onSelect: () => setImporting("url") },
                  "-",
                  ...actions.menu(l),
                ]}
              />
            </>
          ) : (
            <Button onClick={() => actions.open("sync", l)}>
              <Icon name="refresh" />
              {tr("Sync now")}
            </Button>
          ))
        }
      />
      <ErrorNotice error={info.error} className="mb-4" />
      {l && (
        <>
          <Tabs
            value={tab}
            onChange={setTab}
            className="mb-5"
            tabs={[
              { id: "overview", label: tr("Overview") },
              { id: "items", label: items ? tr("Items ({n})", { n: items.length }) : tr("Items") },
            ]}
          />
          {tab === "overview" && (
            <section className="grid items-start gap-6 lg:grid-cols-2">
              <Card title={tr("Details")}>
                <dl>
                  <Detail label={tr("Name")}>{l.name}</Detail>
                  <Detail label={tr("Type")}>{local ? tr("Local: its items are kept on a datastore") : tr("Subscribed: it copies a library published elsewhere")}</Detail>
                  <Detail label={tr("Description")}>{l.description || "—"}</Detail>
                  <Detail label={tr("Storage")}>
                    {backing?.datastore_id ? (
                      <Link to={datastorePath(vc, backing.datastore_id)} className="text-cable hover:underline">
                        {dsName ?? backing.datastore_id}
                      </Link>
                    ) : (
                      "—"
                    )}
                  </Detail>
                  <Detail label={tr("Created")}>{fmtDate(l.creation_time)}</Detail>
                  <Detail label={tr("vCenter Server")}>{where?.fqdn ?? vc}</Detail>
                  <Detail label={tr("ID")}>
                    <Mono>{l.id}</Mono>
                  </Detail>
                </dl>
              </Card>
              {!local && (
                <Card title={tr("Subscription")}>
                  <dl>
                    <Detail label={tr("Subscription URL")} wrap>
                      <Mono className="break-all">{sub?.subscription_url ?? "—"}</Mono>
                    </Detail>
                    <Detail label={tr("Download content")}>{sub?.on_demand ? tr("When needed") : tr("Immediately")}</Detail>
                    <Detail label={tr("Automatic sync")}>{sub?.automatic_sync_enabled ? tr("On") : tr("Off")}</Detail>
                    <Detail label={tr("Last synced")}>{l.last_sync_time ? fmtDate(l.last_sync_time) : tr("Never synced")}</Detail>
                  </dl>
                </Card>
              )}
            </section>
          )}
          {tab === "items" && (
            <>
              <ErrorNotice error={all.error} className="mb-4" />
              <ImportsCard imports={imports} />
              <DataTable
                rows={items}
                columns={itemColumns({})}
                rowKey={(i) => i.id}
                loading={!items}
                tableId="vs-library-items"
                noun={tr("items")}
                rowLabel={(i) => i.name}
                empty={tr("No items in this library.")}
                onRefresh={all.refetch}
                refreshing={all.fetching}
                rowActions={itemActions.menu}
              />
            </>
          )}
        </>
      )}
      {importing && (
        <ImportDialog
          mode={importing}
          defaultVc={vc}
          defaultLibrary={library}
          onClose={() => setImporting(null)}
          onStarted={(i) => {
            imports.add(i);
            setTab("items");
          }}
        />
      )}
      {actions.dialogs}
      {itemActions.dialogs}
    </>
  );
}

/** Name and description of a library or a library item. */
export function EditDialog({ title, initial, run, onClose }: { title: string; initial: { name: string; description?: string }; run: (b: { name: string; description: string }) => Promise<unknown>; onClose: () => void }) {
  const [name, setName] = useState(initial.name);
  const [description, setDescription] = useState(initial.description ?? "");
  const changed = name.trim() !== initial.name || description !== (initial.description ?? "");
  return (
    <PlatformAction
      scope="vsphere"
      onClose={onClose}
      title={title}
      submitLabel={tr("Save")}
      done={tr("{name} saved", { name: name.trim() })}
      canSubmit={nameOk(name) && changed}
      run={() => run({ name: name.trim(), description })}
    >
      <div className="space-y-4">
        <Field label={tr("Name")}>{(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoFocus />}</Field>
        <Field label={tr("Description")}>{(id) => <Input id={id} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={1024} />}</Field>
      </div>
    </PlatformAction>
  );
}
