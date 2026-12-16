/**
 * Inventory dialogs through vim25 (`/api/platform/vim/<vc>/...`): the datastore browser,
 * cluster HA / DRS settings, and a host's performance.
 */
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Dialog } from "@/components/Dialog";
import { Picker } from "@/components/Picker";
import { Button, ErrorNotice, Field, Icon, Switch } from "@/components/ui";
import { fmtDate } from "@/lib/format";
import { tr } from "@/lib/i18n";
import { PlatformAction } from "../vcf/common";
import { bytes, vim, waitTask } from "./api";
import { PerformancePanel } from "./Performance";

const enc = encodeURIComponent;

type DsFile = { name: string; kind: string; size: number | null; modified: string | null };
type Listing = { datastore_name: string; path: string; files: DsFile[] };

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

export function DatastoreBrowser({ vc, datastore, name, onClose }: { vc: string; datastore: string; name: string; onClose: () => void }) {
  const [path, setPath] = useState("");
  const q = useQuery({
    queryKey: ["vsphere", vc, "vim:files", datastore, path],
    queryFn: () => vim.get<Listing>(vc, `datastores/${enc(datastore)}/files?path=${enc(path)}`),
    retry: false,
  });
  const parts = path ? path.split("/") : [];
  return (
    <Dialog
      open
      onClose={onClose}
      size="xl"
      title={tr("Browse {name}", { name })}
      description={tr("Read-only listing of the datastore's folders and files, as vCenter reports them.")}
      footer={<Button onClick={onClose}>{tr("Close")}</Button>}
    >
      <nav aria-label={tr("Path")} className="flex flex-wrap items-center gap-1 text-sm">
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
      <ErrorNotice error={q.error} />
      {q.isPending && <p className="text-sm text-muted">{tr("Loading…")}</p>}
      {q.data && q.data.files.length === 0 && <p className="text-sm text-muted">{tr("This folder is empty.")}</p>}
      {q.data && q.data.files.length > 0 && (
        <table className="w-full text-sm">
          <thead className="text-left text-muted">
            <tr className="border-b border-line">
              <th className="py-2 pr-3 font-medium">{tr("Name")}</th>
              <th className="hidden py-2 pr-3 font-medium sm:table-cell">{tr("Type")}</th>
              <th className="py-2 pr-3 text-right font-medium">{tr("Size")}</th>
              <th className="hidden py-2 font-medium md:table-cell">{tr("Modified")}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {q.data.files.map((f) => {
              const k = KIND[f.kind] ?? KIND.file;
              return (
                <tr key={f.name}>
                  <td className="py-1.5 pr-3">
                    <span className="flex min-w-0 items-center gap-2">
                      <Icon name={k.icon} className="size-4 shrink-0 text-muted" />
                      {f.kind === "folder" ? (
                        <button type="button" className="truncate text-left text-cable hover:underline" onClick={() => setPath(path ? `${path}/${f.name}` : f.name)}>
                          {f.name}
                        </button>
                      ) : (
                        <span className="truncate">{f.name}</span>
                      )}
                    </span>
                  </td>
                  <td className="hidden py-1.5 pr-3 text-muted sm:table-cell">{tr(k.label)}</td>
                  <td className="py-1.5 pr-3 text-right tabular-nums">{f.kind === "folder" ? "—" : bytes(f.size ?? undefined)}</td>
                  <td className="hidden py-1.5 text-muted md:table-cell">{fmtDate(f.modified)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </Dialog>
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
