/**
 * Content library import from a URL (server route `/api/platform/vim/<vc>/library/imports`):
 * vCenter downloads the .ova or .iso itself; or an upload from this computer
 * (`PUT /api/platform/vim/<vc>/library/uploads`), streamed through the Rassvet server so the
 * browser never holds a vCenter session. Imports started here are followed on the
 * Templates page until vCenter finishes; the list is kept for the browser tab only
 * (sessionStorage: vCenter, session id and name, nothing secret).
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { cloudHeaders } from "@/lib/api";
import { FileDrop } from "@/components/FileDrop";
import { Picker } from "@/components/Picker";
import { Button, Card, ErrorNotice, Field, Icon, Input, StatusDot } from "@/components/ui";
import { tr } from "@/lib/i18n";
import { PlatformAction } from "../vcf/common";
import { useVcenters, vim, vs } from "./api";

const enc = encodeURIComponent;
const KEY = "rassvet.vsphere.imports";

export type Import = { vc: string; session: string; item: string; name: string; upload?: boolean };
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

/** Largest file the server takes (`library::MAX_UPLOAD`). */
const MAX_UPLOAD = 64 * 1024 ** 3;
const fileOk = (f: File | null) => !!f && /^[^/\\.][^/\\]*\.(ova|iso)$/i.test(f.name) && f.size > 0 && f.size <= MAX_UPLOAD && f.name.length <= 255;

/** Streams `file` to the server with upload progress (fetch has none). */
function uploadFile(vc: string, q: Record<string, string>, file: File, onProgress: (loaded: number) => void) {
  const xhr = new XMLHttpRequest();
  const done = new Promise<{ item: string; session: string }>((resolve, reject) => {
    xhr.open("PUT", `/api/platform/vim/${enc(vc)}/library/uploads?${new URLSearchParams(q)}`);
    xhr.setRequestHeader("x-rassvet-csrf", "1");
    for (const [k, v] of Object.entries(cloudHeaders())) xhr.setRequestHeader(k, v);
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    xhr.upload.onprogress = (e) => onProgress(e.loaded);
    xhr.onload = () => {
      let body: { item?: string; session?: string; error?: { message?: string } } | null = null;
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        /* keep null */
      }
      if (xhr.status >= 200 && xhr.status < 300 && body?.item && body.session) return resolve({ item: body.item, session: body.session });
      reject(new Error(body?.error?.message ?? `HTTP ${xhr.status}`));
    };
    xhr.onerror = () => reject(new Error(tr("The connection was lost during the upload")));
    xhr.onabort = () => reject(new Error(tr("Upload cancelled")));
    xhr.send(file);
  });
  return { done, abort: () => xhr.abort() };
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

/** `mode` url: vCenter downloads a link; file: upload from this computer. */
export function ImportDialog({ onClose, onStarted, defaultVc, defaultLibrary, mode = "url" }: { onClose: () => void; onStarted: (i: Import) => void; defaultVc?: string; defaultLibrary?: string; mode?: "url" | "file" }) {
  const vcs = useVcenters();
  const connected = (vcs.data ?? []).filter((v) => v.connected);
  const [chosen, setVc] = useState("");
  const vc = chosen || connected.find((v) => v.id === defaultVc)?.id || connected[0]?.id || "";
  const libs = useLibraries(vc);
  const local = (libs.data ?? []).filter((l) => l.type !== "SUBSCRIBED");
  const [library, setLibrary] = useState("");
  const lib = library || local.find((l) => l.id === defaultLibrary)?.id || local[0]?.id || "";
  const [url, setUrl] = useState("");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [sent, setSent] = useState<number | null>(null);
  const abort = useRef<(() => void) | null>(null);
  const isFile = mode === "file";
  const effName = name || (isFile ? (file?.name ?? "").replace(/\.(ova|iso)$/i, "").slice(0, 80) : nameOf(url));
  const valid = !!vc && !!lib && (isFile ? fileOk(file) : urlOk(url)) && effName.trim().length > 0 && effName.trim().length <= 80;
  const close = () => {
    abort.current?.();
    onClose();
  };
  return (
    <PlatformAction
      scope="vsphere"
      onClose={close}
      title={isFile ? tr("Upload to content library") : tr("Import from URL")}
      description={
        isFile
          ? tr("The file goes from this computer through Rassvet to vCenter: an .ova becomes an OVF template, an .iso an ISO image. Keep this dialog open until the upload ends.")
          : tr("vCenter downloads the file itself and adds it to the content library: an .ova becomes an OVF template, an .iso an ISO image.")
      }
      submitLabel={isFile ? tr("Upload") : tr("Start import")}
      canSubmit={valid}
      done={isFile ? tr("{name} uploaded: vCenter is checking it", { name: effName.trim() }) : tr("Import of {name} started", { name: effName.trim() })}
      run={async () => {
        let r: { item: string; session: string };
        if (isFile && file) {
          setSent(0);
          const up = uploadFile(vc, { library: lib, name: effName.trim(), file: file.name, description }, file, setSent);
          abort.current = up.abort;
          try {
            r = await up.done;
          } finally {
            abort.current = null;
            setSent(null);
          }
        } else {
          r = await vim.post<{ item: string; session: string }>(vc, "library/imports", { library: lib, name: effName.trim(), description, url: url.trim() });
        }
        onStarted({ vc, session: r.session, item: r.item, name: effName.trim(), upload: isFile });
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
        {isFile ? (
          <Field
            label={tr("File")}
            hint={
              file && !fileOk(file) ? (
                <span className="text-led-red">{tr("Choose an .ova or .iso file of at most 64 GiB.")}</span>
              ) : (
                tr("An .ova (a single-file OVF template) or an .iso image, at most 64 GiB.")
              )
            }
          >
            {(id) => (
              <FileDrop
                id={id}
                file={file}
                onFile={setFile}
                accept=".ova,.iso"
                icon="package"
                prompt={tr("Drop an .ova or .iso file here, or choose one.")}
                disabled={sent !== null}
              />
            )}
          </Field>
        ) : (
          <Field
            label={tr("URL")}
            hint={tr("An http(s) link to an .ova or .iso that vCenter can reach. No user name or password in the link: use a public or pre-signed URL.")}
          >
            {(id) => <Input id={id} value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://images.example.com/noble-server-cloudimg-amd64.ova" maxLength={2048} autoFocus />}
          </Field>
        )}
        <Field label={tr("Name")}>{(id) => <Input id={id} value={effName} onChange={(e) => setName(e.target.value)} maxLength={80} />}</Field>
        <Field label={tr("Description")}>{(id) => <Input id={id} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={1024} />}</Field>
        {sent !== null && file && (
          <div role="progressbar" aria-label={tr("Upload progress")} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round((sent / file.size) * 100)}>
            <div className="mb-1 flex justify-between text-xs text-muted">
              <span>{sent >= file.size ? tr("Sending to vCenter…") : tr("Uploading…")}</span>
              <span>{Math.round((sent / file.size) * 100)}%</span>
            </div>
            <div className="h-2 overflow-hidden rounded-full bg-ink/10">
              <div className="h-full bg-cable transition-[width]" style={{ width: `${Math.min(100, (sent / file.size) * 100)}%` }} />
            </div>
          </div>
        )}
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
    st === "DONE" ? tr("Imported") : st === "ERROR" ? tr("Failed") : st === "CANCELED" ? tr("Cancelled") : st === "ACTIVE" ? (i.upload ? tr("Checking") : q.data?.progress ? `${tr("Downloading")} ${q.data.progress}%` : tr("Downloading")) : tr("Loading…");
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
