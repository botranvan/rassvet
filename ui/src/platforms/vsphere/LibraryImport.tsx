/**
 * Content library import from a URL (server route `/api/platform/vim/<vc>/library/imports`):
 * vCenter downloads the .ova or .iso itself. Imports started here are followed on the
 * Templates page until vCenter finishes; the list is kept for the browser tab only
 * (sessionStorage: vCenter, session id and name, nothing secret).
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Picker } from "@/components/Picker";
import { Button, Card, ErrorNotice, Field, Icon, Input, StatusDot } from "@/components/ui";
import { tr } from "@/lib/i18n";
import { PlatformAction } from "../vcf/common";
import { useVcenters, vim, vs } from "./api";

const enc = encodeURIComponent;
const KEY = "rassvet.vsphere.imports";

export type Import = { vc: string; session: string; item: string; name: string };
type Status = { session: string; item: string; state: string; progress: number | null; error: string | null };

function load(): Import[] {
  try {
    const v = JSON.parse(sessionStorage.getItem(KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x) => x && typeof x.vc === "string" && typeof x.session === "string") : [];
  } catch {
    return [];
  }
}

/** Imports started in this browser tab. */
export function useImports() {
  const [list, setList] = useState<Import[]>(load);
  useEffect(() => sessionStorage.setItem(KEY, JSON.stringify(list)), [list]);
  return {
    list,
    add: (i: Import) => setList((l) => [i, ...l.filter((x) => x.session !== i.session)]),
    remove: (session: string) => setList((l) => l.filter((x) => x.session !== session)),
  };
}

/** File name of a URL without its extension, as a default item name. */
function nameOf(url: string) {
  try {
    const last = new URL(url).pathname.split("/").pop() ?? "";
    return decodeURIComponent(last).replace(/\.(ova|iso)$/i, "").slice(0, 80);
  } catch {
    return "";
  }
}

const urlOk = (u: string) => /^https?:\/\/[^/@\s]+\/\S*\.(ova|iso)(\?\S*)?$/i.test(u.trim());

function useLibraries(vc: string) {
  return useQuery({
    queryKey: ["vsphere", vc, "libraries"],
    enabled: !!vc,
    queryFn: async () => {
      const ids = await vs.get<string[]>(vc, "content/library");
      return Promise.all(ids.map((id) => vs.get<{ id: string; name: string; type?: string }>(vc, `content/library/${enc(id)}`)));
    },
  });
}

export function ImportDialog({ onClose, onStarted, defaultVc }: { onClose: () => void; onStarted: (i: Import) => void; defaultVc?: string }) {
  const vcs = useVcenters();
  const connected = (vcs.data ?? []).filter((v) => v.connected);
  const [chosen, setVc] = useState("");
  const vc = chosen || connected.find((v) => v.id === defaultVc)?.id || connected[0]?.id || "";
  const libs = useLibraries(vc);
  const local = (libs.data ?? []).filter((l) => l.type !== "SUBSCRIBED");
  const [library, setLibrary] = useState("");
  const lib = library || local[0]?.id || "";
  const [url, setUrl] = useState("");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const effName = name || nameOf(url);
  const valid = !!vc && !!lib && urlOk(url) && effName.trim().length > 0 && effName.trim().length <= 80;
  return (
    <PlatformAction
      scope="vsphere"
      onClose={onClose}
      title={tr("Import from URL")}
      description={tr("vCenter downloads the file itself and adds it to the content library: an .ova becomes an OVF template, an .iso an ISO image.")}
      submitLabel={tr("Start import")}
      canSubmit={valid}
      done={tr("Import of {name} started", { name: effName.trim() })}
      run={async () => {
        const r = await vim.post<{ item: string; session: string }>(vc, "library/imports", { library: lib, name: effName.trim(), description, url: url.trim() });
        onStarted({ vc, session: r.session, item: r.item, name: effName.trim() });
        return r;
      }}
    >
      <div className="space-y-4">
        {connected.length > 1 && (
          <Field label={tr("vCenter Server")}>
            {(id) => (
              <Picker
                id={id}
                value={vc}
                onChange={(v) => {
                  setVc(v);
                  setLibrary("");
                }}
                options={connected.map((v) => ({ value: v.id, label: v.label }))}
              />
            )}
          </Field>
        )}
        <Field label={tr("Content library")} hint={!libs.isPending && local.length === 0 ? tr("This vCenter has no local content library: create one first.") : undefined}>
          {(id) => <Picker id={id} value={lib} onChange={setLibrary} loading={libs.isPending} options={local.map((l) => ({ value: l.id, label: l.name, icon: "archive" }))} />}
        </Field>
        <ErrorNotice error={libs.error} />
        <Field
          label={tr("URL")}
          hint={tr("An http(s) link to an .ova or .iso that vCenter can reach. No user name or password in the link: use a public or pre-signed URL.")}
        >
          {(id) => <Input id={id} value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://images.example.com/noble-server-cloudimg-amd64.ova" maxLength={2048} autoFocus />}
        </Field>
        <Field label={tr("Name")}>{(id) => <Input id={id} value={effName} onChange={(e) => setName(e.target.value)} maxLength={80} />}</Field>
        <Field label={tr("Description")}>{(id) => <Input id={id} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={1024} />}</Field>
      </div>
    </PlatformAction>
  );
}

function ImportRow({ i, onRemove }: { i: Import; onRemove: () => void }) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["vsphere", i.vc, "vim:import", i.session],
    queryFn: () => vim.get<Status>(i.vc, `library/imports/${enc(i.session)}`),
    refetchInterval: (query) => (query.state.data && query.state.data.state !== "ACTIVE" ? false : 3000),
    retry: false,
  });
  const st = q.data?.state;
  useEffect(() => {
    if (st === "DONE") qc.invalidateQueries({ queryKey: ["vsphere", i.vc, "library-items"] });
  }, [st, qc, i.vc]);
  const [cancelling, setCancelling] = useState(false);
  const status = st === "DONE" ? "ok" : st === "ERROR" ? "error" : st === "ACTIVE" ? "warn" : "off";
  const label =
    st === "DONE" ? tr("Imported") : st === "ERROR" ? tr("Failed") : st === "CANCELED" ? tr("Cancelled") : st === "ACTIVE" ? (q.data?.progress ? `${tr("Downloading")} ${q.data.progress}%` : tr("Downloading")) : tr("Loading…");
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-4 px-5 py-2.5 text-sm">
      <span className="min-w-0">
        <span className="block truncate font-medium">{i.name}</span>
        {(q.data?.error || q.error) && <span className="block truncate text-xs text-led-red">{q.data?.error ?? (q.error instanceof Error ? q.error.message : String(q.error))}</span>}
      </span>
      <StatusDot status={status} label={label} />
      {st === "ACTIVE" ? (
        <Button onClick={() => setCancelling(true)}>{tr("Cancel")}</Button>
      ) : (
        <button type="button" aria-label={tr("Dismiss")} className="rounded-md p-1.5 text-muted hover:bg-ink/5 hover:text-ink" onClick={onRemove}>
          <Icon name="x" />
        </button>
      )}
      {cancelling && (
        <PlatformAction
          scope="vsphere"
          danger
          onClose={() => setCancelling(false)}
          title={tr("Cancel the import of {name}?", { name: i.name })}
          submitLabel={tr("Cancel import")}
          done={tr("Import of {name} cancelled", { name: i.name })}
          run={() => vim.del(i.vc, `library/imports/${enc(i.session)}`)}
        >
          <p className="text-sm">{tr("vCenter stops the download. The library item stays, empty: delete it from the list if you don't need it.")}</p>
        </PlatformAction>
      )}
    </li>
  );
}

export function ImportsCard({ imports }: { imports: ReturnType<typeof useImports> }) {
  if (imports.list.length === 0) return null;
  return (
    <Card flush title={tr("Imports")} className="mb-5">
      <ul className="divide-y divide-line">
        {imports.list.map((i) => (
          <ImportRow key={i.session} i={i} onRemove={() => imports.remove(i.session)} />
        ))}
      </ul>
    </Card>
  );
}
