/**
 * Inventory through vim25 (`/api/platform/vim/<vc>/...`): a datastore's files, the Files tab
 * of its page (with new folder, upload, download, delete, and registering a VM from its .vmx
 * file), and the cluster HA / DRS settings and host performance dialogs.
 */
import { useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { cloudHeaders, withCloud } from "@/lib/api";
import { type Column, DataTable } from "@/components/DataTable";
import { Dialog } from "@/components/Dialog";
import { Picker } from "@/components/Picker";
import { Button, ErrorNotice, Field, Icon, Input, Switch } from "@/components/ui";
import { fmtDate } from "@/lib/format";
import { tr } from "@/lib/i18n";
import { PlatformAction } from "../vcf/common";
import { bytes, vim, waitTask } from "./api";
import { usePlacement } from "./Placement";
import { PerformancePanel } from "./Performance";

const enc = encodeURIComponent;

type DsFile = { name: string; kind: string; size: number | null; modified: string | null };
type Listing = { datastore_name: string; path: string; files: DsFile[] };

/** A new folder's name: no slashes, brackets, backslashes or control characters, not `.`/`..`. */
const folderNameOk = (n: string) => n.trim().length > 0 && n.trim().length <= 200 && !/[\/\\[\]\x00-\x1f]/.test(n) && n.trim() !== "." && n.trim() !== "..";

const KIND: Record<string, { icon: string; label: string }> = {
  folder: { icon: "folder", label: "Folder" },
  disk: { icon: "hard-drive", label: "Virtual disk" },
  iso: { icon: "disc-3", label: "ISO image" },
  config: { icon: "file-code", label: "VM configuration" },
  log: { icon: "scroll-text", label: "Log" },
  nvram: { icon: "file", label: "NVRAM" },
  snapshot: { icon: "camera", label: "Snapshot" },
  floppy: { icon: "file", label: "Floppy image" },
  template: { icon: "archive", label: "Template configuration" },
  file: { icon: "file", label: "File" },
};

/** The files tab of a datastore's page: its folders and files, as vCenter reports them. */
export function DatastoreFiles({ vc, datastore, name }: { vc: string; datastore: string; name: string }) {
  const [path, setPath] = useState("");
  const [sub, setSub] = useState<{ kind: "folder" } | { kind: "upload" } | { kind: "delete" | "register"; file: DsFile } | null>(null);
  const q = useQuery({
    queryKey: ["vsphere", vc, "vim:files", datastore, path],
    queryFn: () => vim.get<Listing>(vc, `datastores/${enc(datastore)}/files?path=${enc(path)}`),
    retry: false,
  });
  const parts = path ? path.split("/") : [];
  const full = (f: DsFile) => (path ? `${path}/${f.name}` : f.name);
  const download = (f: DsFile) => {
    const a = document.createElement("a");
    a.href = withCloud(`/api/platform/vim/${enc(vc)}/datastores/${enc(datastore)}/download?path=${enc(full(f))}`);
    a.download = f.name;
    a.click();
  };
  const columns: Column<DsFile>[] = [
    {
      key: "name",
      header: tr("Name"),
      cell: (f) => {
        const k = KIND[f.kind] ?? KIND.file;
        return (
          <span className="flex min-w-0 items-center gap-2">
            <Icon name={k.icon} className="size-4 shrink-0 text-muted" />
            {f.kind === "folder" ? (
              <button type="button" className="truncate text-left font-medium text-cable hover:underline" onClick={() => setPath(full(f))}>
                {f.name}
              </button>
            ) : (
              <span className="truncate">{f.name}</span>
            )}
          </span>
        );
      },
      value: (f) => f.name,
    },
    { key: "kind", header: tr("Type"), width: "12rem", hideBelow: "sm", cell: (f) => tr((KIND[f.kind] ?? KIND.file).label), value: (f) => tr((KIND[f.kind] ?? KIND.file).label) },
    { key: "size", header: tr("Size"), width: "7rem", className: "text-right", cell: (f) => (f.kind === "folder" ? "—" : bytes(f.size ?? undefined)), value: (f) => (f.kind === "folder" ? -1 : (f.size ?? 0)) },
    { key: "modified", header: tr("Modified"), width: "13rem", hideBelow: "md", cell: (f) => fmtDate(f.modified), value: (f) => f.modified ?? "" },
  ];
  return (
    <>
      <nav aria-label={tr("Path")} className="mb-3 flex flex-wrap items-center gap-1 text-sm">
        <Icon name="hard-drive" className="mr-1 size-4 text-muted" />
        <button type="button" className="rounded px-1.5 py-0.5 font-mono text-cable hover:bg-ink/5" onClick={() => setPath("")}>
          [{name}]
        </button>
        {parts.map((p, i) => (
          <span key={i} className="flex items-center gap-1">
            <span className="text-muted">/</span>
            <button type="button" className="rounded px-1.5 py-0.5 text-cable hover:bg-ink/5" onClick={() => setPath(parts.slice(0, i + 1).join("/"))}>
              {p}
            </button>
          </span>
        ))}
      </nav>
      <ErrorNotice error={q.error} className="mb-4" />
      <DataTable
        rows={q.data?.files}
        columns={columns}
        rowKey={(f) => `${path}/${f.name}`}
        loading={q.isPending && !q.error}
        tableId="vs-datastore-files"
        noun={tr("files")}
        rowLabel={(f) => f.name}
        empty={tr("This folder is empty.")}
        onRefresh={() => q.refetch()}
        refreshing={q.isFetching}
        toolbar={
          <>
            {parts.length > 0 && (
              <Button className="h-9" onClick={() => setPath(parts.slice(0, -1).join("/"))}>
                <Icon name="folder-up" />
                {tr("Up one level")}
              </Button>
            )}
            <Button className="h-9" onClick={() => setSub({ kind: "upload" })} disabled={!q.data}>
              <Icon name="upload" />
              {tr("Upload file")}
            </Button>
            <Button className="h-9" onClick={() => setSub({ kind: "folder" })} disabled={!q.data}>
              <Icon name="folder-plus" />
              {tr("New folder")}
            </Button>
          </>
        }
        rowActions={(f) => [
          f.kind === "folder" && { label: tr("Open"), icon: "folder-open", onSelect: () => setPath(full(f)) },
          f.kind !== "folder" && { label: tr("Download"), icon: "download", onSelect: () => download(f) },
          f.kind === "config" && /\.vmx$/i.test(f.name) && { label: tr("Register virtual machine"), icon: "plus", onSelect: () => setSub({ kind: "register", file: f }) },
          "-",
          { label: tr("Delete"), icon: "trash", danger: true, onSelect: () => setSub({ kind: "delete", file: f }) },
        ]}
      />
      {sub?.kind === "upload" && <UploadFileDialog vc={vc} datastore={datastore} name={name} path={path} existing={q.data?.files ?? []} onClose={() => setSub(null)} />}
      {sub?.kind === "folder" && <NewFolderDialog vc={vc} datastore={datastore} name={name} path={path} onClose={() => setSub(null)} />}
      {sub?.kind === "register" && <RegisterVmDialog vc={vc} datastore={datastore} dsName={name} path={full(sub.file)} onClose={() => setSub(null)} />}
      {sub?.kind === "delete" && <DeleteFileDialog vc={vc} datastore={datastore} name={name} path={full(sub.file)} file={sub.file} onClose={() => setSub(null)} />}
    </>
  );
}

/** Largest file the server takes (`datastore_files::MAX_FILE`). */
const MAX_FILE = 64 * 1024 ** 3;

function UploadFileDialog({ vc, datastore, name, path, existing, onClose }: { vc: string; datastore: string; name: string; path: string; existing: DsFile[]; onClose: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [overwrite, setOverwrite] = useState(false);
  const [sent, setSent] = useState<number | null>(null);
  const abort = useRef<(() => void) | null>(null);
  const clash = file ? existing.find((f) => f.name === file.name) : undefined;
  const nameOk = !!file && file.name.length <= 200 && folderNameOk(file.name) && !file.name.startsWith(".");
  const ok = nameOk && file!.size <= MAX_FILE && clash?.kind !== "folder" && (!clash || overwrite);
  const close = () => {
    abort.current?.();
    onClose();
  };
  return (
    <PlatformAction
      scope="vsphere"
      onClose={close}
      danger={!!clash}
      title={tr("Upload file")}
      description={tr("To [{name}] {path}. The file goes from this computer through Rassvet to vCenter; keep this dialog open until it ends.", { name, path: path || "/" })}
      submitLabel={clash ? tr("Replace") : tr("Upload")}
      canSubmit={ok}
      done={tr("{name} uploaded", { name: file?.name ?? "" })}
      run={async () => {
        const target = path ? `${path}/${file!.name}` : file!.name;
        const xhr = new XMLHttpRequest();
        abort.current = () => xhr.abort();
        setSent(0);
        try {
          await new Promise<void>((resolve, reject) => {
            xhr.open("PUT", `/api/platform/vim/${enc(vc)}/datastores/${enc(datastore)}/upload?${new URLSearchParams({ path: target, overwrite: String(!!clash) })}`);
            xhr.setRequestHeader("x-rassvet-csrf", "1");
            for (const [k, v] of Object.entries(cloudHeaders())) xhr.setRequestHeader(k, v);
            xhr.setRequestHeader("Content-Type", "application/octet-stream");
            xhr.upload.onprogress = (e) => setSent(e.loaded);
            xhr.onload = () => {
              if (xhr.status >= 200 && xhr.status < 300) return resolve();
              let msg = `HTTP ${xhr.status}`;
              try {
                msg = JSON.parse(xhr.responseText).error.message ?? msg;
              } catch {
                /* keep the status */
              }
              reject(new Error(msg));
            };
            xhr.onerror = () => reject(new Error(tr("The connection was lost during the upload")));
            xhr.onabort = () => reject(new Error(tr("Upload cancelled")));
            xhr.send(file!);
          });
        } finally {
          abort.current = null;
          setSent(null);
        }
      }}
    >
      <div className="space-y-4">
        <Field
          label={tr("File")}
          hint={
            !file
              ? tr("Any file of at most 64 GiB, for example an ISO image to mount on virtual machines.")
              : !nameOk
                ? tr("This file name can't be used on a datastore: rename the file first.")
                : file.size > MAX_FILE
                  ? tr("The file is larger than 64 GiB.")
                  : clash?.kind === "folder"
                    ? tr("A folder with this name exists here.")
                    : `${file.name} · ${bytes(file.size)}`
          }
        >
          {(id) => (
            <input
              id={id}
              type="file"
              disabled={sent !== null}
              onChange={(e) => {
                setFile(e.target.files?.[0] ?? null);
                setOverwrite(false);
              }}
              className="block w-full text-sm file:mr-3 file:rounded-md file:border file:border-line file:bg-panel file:px-3 file:py-1.5 file:text-sm hover:file:bg-ink/5"
            />
          )}
        </Field>
        {clash && clash.kind !== "folder" && (
          <Switch size="sm" checked={overwrite} onChange={setOverwrite} label={tr("Replace the existing {name}", { name: clash.name })} hint={tr("The file on the datastore is overwritten. This can't be undone.")} />
        )}
        {sent !== null && file && (
          <div role="progressbar" aria-label={tr("Upload progress")} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round((sent / Math.max(1, file.size)) * 100)}>
            <div className="mb-1 flex justify-between text-xs text-muted">
              <span>{sent >= file.size ? tr("Sending to vCenter…") : tr("Uploading…")}</span>
              <span>{Math.round((sent / Math.max(1, file.size)) * 100)}%</span>
            </div>
            <div className="h-2 overflow-hidden rounded-full bg-ink/10">
              <div className="h-full bg-accent transition-[width]" style={{ width: `${Math.min(100, (sent / Math.max(1, file.size)) * 100)}%` }} />
            </div>
          </div>
        )}
      </div>
    </PlatformAction>
  );
}

function NewFolderDialog({ vc, datastore, name, path, onClose }: { vc: string; datastore: string; name: string; path: string; onClose: () => void }) {
  const [folder, setFolder] = useState("");
  const ok = folderNameOk(folder);
  return (
    <PlatformAction
      scope="vsphere"
      onClose={onClose}
      title={tr("New folder")}
      description={tr("In [{name}] {path}", { name, path: path || "/" })}
      submitLabel={tr("Create")}
      canSubmit={ok}
      done={tr("Folder {name} created", { name: folder.trim() })}
      run={() => vim.post(vc, `datastores/${enc(datastore)}/folders`, { path: path ? `${path}/${folder.trim()}` : folder.trim() })}
    >
      <Field label={tr("Name")} hint={folder && !ok ? tr("Up to 200 characters, without / \\ [ ] or control characters.") : undefined}>
        {(id) => <Input id={id} value={folder} onChange={(e) => setFolder(e.target.value)} maxLength={200} autoFocus />}
      </Field>
    </PlatformAction>
  );
}

/** Registers the VM whose .vmx file this is (`RegisterVM_Task`): name, folder and where it runs. */
function RegisterVmDialog({ vc, datastore, dsName, path, onClose }: { vc: string; datastore: string; dsName: string; path: string; onClose: () => void }) {
  const base = path.split("/").pop()!.replace(/\.vmx$/i, "");
  const [name, setName] = useState(base);
  const where = usePlacement(vc);
  const nameOk = name.length <= 80 && name.trim() === name && !/[\x00-\x1f]/.test(name);
  return (
    <PlatformAction
      scope="vsphere"
      onClose={onClose}
      title={tr("Register {name}", { name: path.split("/").pop()! })}
      description={tr("Adds the virtual machine described by [{ds}] {path} to the inventory, powered off. Its disks stay where they are.", { ds: dsName, path })}
      submitLabel={tr("Register")}
      done={(r: "done" | "running") => (r === "done" ? tr("{name} registered", { name: name || base }) : tr("Still running in vCenter: {what}", { what: tr("{name} registered", { name: name || base }) }))}
      canSubmit={nameOk && where.ready}
      run={async () => {
        const pool = await where.pool();
        return waitTask(vc, await vim.post<{ task: string }>(vc, "vms/register", { datastore, path, name, folder: where.folder, pool }));
      }}
    >
      <div className="space-y-4">
        <Field label={tr("Name")} hint={tr("Empty: the name in the .vmx file.")}>
          {(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoFocus />}
        </Field>
        {where.fields}
      </div>
    </PlatformAction>
  );
}

function DeleteFileDialog({ vc, datastore, name, path, file, onClose }: { vc: string; datastore: string; name: string; path: string; file: DsFile; onClose: () => void }) {
  const folder = file.kind === "folder";
  const [typed, setTyped] = useState("");
  return (
    <PlatformAction
      scope="vsphere"
      danger
      onClose={onClose}
      title={folder ? tr("Delete folder {name}?", { name: file.name }) : tr("Delete {name}?", { name: file.name })}
      submitLabel={tr("Delete")}
      canSubmit={!folder || typed === file.name}
      done={(r: "done" | "running") => (r === "done" ? tr("{name} deleted", { name: file.name }) : tr("Still running in vCenter: {what}", { what: tr("{name} deleted", { name: file.name }) }))}
      run={async () => waitTask(vc, await vim.del<{ task: string }>(vc, `datastores/${enc(datastore)}/files?path=${enc(path)}`), 120_000)}
    >
      <div className="space-y-3 text-sm">
        <p className="font-mono text-xs break-all">
          [{name}] {path}
        </p>
        <p>
          {folder ? tr("The folder and everything in it are deleted from the datastore. This can't be undone.") : tr("The file is deleted from the datastore. This can't be undone.")}{" "}
          {tr("vCenter refuses files a running virtual machine holds open, but a disk of a powered-off or unregistered VM is deleted.")}
        </p>
        {folder && <Field label={tr("Type the folder name to confirm")}>{(id) => <Input id={id} value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />}</Field>}
      </div>
    </PlatformAction>
  );
}

type ClusterSettings = { ha_enabled: boolean; drs_enabled: boolean; drs_behavior: string };

const BEHAVIORS = [
  { value: "fullyAutomated", label: tr("Fully automated"), description: tr("vCenter places and migrates VMs itself.") },
  { value: "partiallyAutomated", label: tr("Partially automated"), description: tr("vCenter places new VMs; migrations are only recommended.") },
  { value: "manual", label: tr("Manual"), description: tr("Placement and migrations are only recommended.") },
];

export function ClusterSettingsDialog({ vc, cluster, name, onClose }: { vc: string; cluster: string; name: string; onClose: () => void }) {
  const q = useQuery({
    queryKey: ["vsphere", vc, "vim:cluster-settings", cluster],
    queryFn: () => vim.get<ClusterSettings>(vc, `clusters/${enc(cluster)}/settings`),
    retry: false,
  });
  const [edit, setEdit] = useState<ClusterSettings | null>(null);
  const v = edit ?? q.data;
  const set = (p: Partial<ClusterSettings>) => v && setEdit({ ...v, ...p });
  const changed = !!(v && q.data && (v.ha_enabled !== q.data.ha_enabled || v.drs_enabled !== q.data.drs_enabled || v.drs_behavior !== q.data.drs_behavior));
  return (
    <PlatformAction
      scope="vsphere"
      danger={!!(v && q.data && ((q.data.ha_enabled && !v.ha_enabled) || (q.data.drs_enabled && !v.drs_enabled)))}
      onClose={onClose}
      title={tr("HA and DRS of {name}", { name })}
      submitLabel={tr("Save")}
      canSubmit={changed}
      done={(r: "done" | "running") => (r === "done" ? tr("{name} updated", { name }) : tr("Still running in vCenter: {what}", { what: tr("{name} updated", { name }) }))}
      run={async () => waitTask(vc, await vim.post<{ task: string }>(vc, `clusters/${enc(cluster)}/settings`, v), 300_000)}
    >
      <ErrorNotice error={q.error} />
      {q.isPending && <p className="text-sm text-muted">{tr("Loading…")}</p>}
      {v && (
        <div className="space-y-5">
          <Switch
            checked={v.ha_enabled}
            onChange={(b) => set({ ha_enabled: b })}
            label={tr("vSphere HA")}
            hint={tr("Restarts the VMs of a failed host on the other hosts. Turning it off leaves them unprotected.")}
          />
          <Switch
            checked={v.drs_enabled}
            onChange={(b) => set({ drs_enabled: b })}
            label={tr("vSphere DRS")}
            hint={tr("Balances VMs across the hosts. Turning it off deletes the cluster's resource pools and VM-host rules.")}
          />
          {v.drs_enabled && (
            <Field label={tr("DRS automation level")}>{(id) => <Picker id={id} value={v.drs_behavior} onChange={(b) => set({ drs_behavior: b })} options={BEHAVIORS} />}</Field>
          )}
        </div>
      )}
    </PlatformAction>
  );
}

export function HostPerformanceDialog({ vc, host, name, onClose }: { vc: string; host: string; name: string; onClose: () => void }) {
  return (
    <Dialog open onClose={onClose} size="xl" title={tr("Performance of {name}", { name })} footer={<Button onClick={onClose}>{tr("Close")}</Button>}>
      <PerformancePanel vc={vc} type="HostSystem" entity={host} />
    </Dialog>
  );
}
