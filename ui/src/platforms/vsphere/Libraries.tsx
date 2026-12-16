/**
 * Content libraries of every vCenter (REST `content/library`, `content/local-library`,
 * `content/subscribed-library`): local libraries renamed, described or deleted, subscribed
 * libraries synced; library items renamed and described (`PATCH content/library/item/{id}`).
 */
import { useQueries } from "@tanstack/react-query";
import { useState } from "react";
import { Dialog } from "@/components/Dialog";
import { ActionMenu } from "@/components/Menu";
import { Badge, Button, ErrorNotice, Field, Icon, Input } from "@/components/ui";
import { fmtDate } from "@/lib/format";
import { tr } from "@/lib/i18n";
import { PlatformAction } from "../vcf/common";
import { type At, type LibraryItem, useVcenters, vs } from "./api";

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

async function libraries(vc: string): Promise<Library[]> {
  const ids = await vs.get<string[]>(vc, "content/library");
  return Promise.all(ids.map((id) => vs.get<Library>(vc, `content/library/${enc(id)}`)));
}

const nameOk = (n: string) => n.trim().length > 0 && n.trim().length <= 80;

type Op = { kind: "edit" | "delete" | "sync"; l: At<Library> };

/** Every content library, with what can be done to it. `items`: the library items, to count them. */
export function LibrariesDialog({ items, onClose }: { items?: At<LibraryItem>[]; onClose: () => void }) {
  const vcs = useVcenters();
  const connected = (vcs.data ?? []).filter((v) => v.connected);
  const results = useQueries({ queries: connected.map((v) => ({ queryKey: ["vsphere", v.id, "libraries"], queryFn: () => libraries(v.id), retry: false })) });
  const rows: At<Library>[] = results.flatMap((r, i) => (r.data ?? []).map((l) => ({ ...l, vc: connected[i].id })));
  const label = (vc: string) => connected.find((v) => v.id === vc)?.label ?? vc;
  const [op, setOp] = useState<Op | null>(null);
  const count = (l: At<Library>) => items?.filter((i) => i.vc === l.vc && i.library_id === l.id).length;
  return (
    <>
      <Dialog
        open={!op}
        onClose={() => !op && onClose()}
        size="lg"
        title={tr("Content libraries")}
        description={tr("Local libraries keep their items on a datastore; subscribed libraries copy the items of a library published elsewhere.")}
        footer={<Button onClick={onClose}>{tr("Close")}</Button>}
      >
        <ErrorNotice error={results.find((r) => r.error)?.error ?? null} />
        {results.some((r) => r.isPending) && <p className="text-sm text-muted">{tr("Loading…")}</p>}
        {!results.some((r) => r.isPending) && rows.length === 0 && <p className="text-sm text-muted">{tr("No content libraries.")}</p>}
        {rows.length > 0 && (
          <ul className="divide-y divide-line rounded-md border border-line text-sm">
            {rows.map((l) => {
              const local = l.type !== "SUBSCRIBED";
              const n = count(l);
              return (
                <li key={`${l.vc}/${l.id}`} className="flex items-center gap-3 px-4 py-3">
                  <Icon name="archive" className="shrink-0 text-muted" />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2">
                      <span className="truncate font-medium">{l.name}</span>
                      <Badge tone={local ? "neutral" : "accent"}>{local ? tr("Local") : tr("Subscribed")}</Badge>
                    </span>
                    <span className="block truncate text-xs text-muted">
                      {[connected.length > 1 ? label(l.vc) : null, n !== undefined ? tr("{n} item(s)", { n }) : null, !local && l.subscription_info?.subscription_url, l.description].filter(Boolean).join(" · ")}
                    </span>
                    {!local && <span className="block text-xs text-muted">{l.last_sync_time ? tr("Last synced {at}", { at: fmtDate(l.last_sync_time) }) : tr("Never synced")}</span>}
                  </span>
                  <ActionMenu
                    items={() =>
                      local
                        ? [
                            { label: tr("Edit"), icon: "pencil", onSelect: () => setOp({ kind: "edit", l }) },
                            "-",
                            { label: tr("Delete library"), icon: "trash", danger: true, onSelect: () => setOp({ kind: "delete", l }) },
                          ]
                        : [{ label: tr("Sync now"), icon: "refresh", onSelect: () => setOp({ kind: "sync", l }) }]
                    }
                  />
                </li>
              );
            })}
          </ul>
        )}
      </Dialog>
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
