/**
 * A VM's CD/DVD drive backed by an ISO file on a datastore (REST
 * `PATCH vcenter/vm/<vm>/hardware/cdrom/<id>` with an `ISO_FILE` backing), picked in a small
 * datastore browser (`/api/platform/vim/<vc>/datastores/<ds>/files`), and ejecting it again
 * (`CLIENT_DEVICE` backing).
 */
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Picker } from "@/components/Picker";
import { ErrorNotice, Field, Icon } from "@/components/ui";
import { fmtDate } from "@/lib/format";
import { tr } from "@/lib/i18n";
import { PlatformAction } from "../vcf/common";
import { bytes, type Datastore, useVs, vim, vs } from "./api";

const enc = encodeURIComponent;

type DsFile = { name: string; kind: string; size: number | null; modified?: string | null };
type Listing = { datastore_name: string; path: string; files: DsFile[] };

export function InsertIsoDialog({ vc, vm, cdrom, label, onClose }: { vc: string; vm: string; cdrom: string; label: string; onClose: () => void }) {
  const dss = useVs<Datastore[]>(vc, "vcenter/datastore");
  const [chosenDs, setDs] = useState("");
  const ds = chosenDs || dss.data?.[0]?.datastore || "";
  const [path, setPath] = useState("");
  const [file, setFile] = useState<{ name: string; path: string } | null>(null);
  const q = useQuery({
    queryKey: ["vsphere", vc, "vim:files", ds, path],
    queryFn: () => vim.get<Listing>(vc, `datastores/${enc(ds)}/files?path=${enc(path)}`),
    enabled: !!ds,
    retry: false,
  });
  const dsName = q.data?.datastore_name ?? dss.data?.find((d) => d.datastore === ds)?.name ?? "";
  const shown = (q.data?.files ?? []).filter((f) => f.kind === "folder" || /\.iso$/i.test(f.name));
  const parts = path ? path.split("/") : [];
  return (
    <PlatformAction
      scope="vsphere"
      size="lg"
      onClose={onClose}
      title={tr("Insert ISO from datastore")}
      description={tr("{label} then reads this ISO file. A connected drive shows it to the guest right away.", { label })}
      submitLabel={tr("Insert")}
      canSubmit={!!file}
      done={tr("{file} inserted in {label}", { file: file?.name ?? "", label })}
      run={() => vs.patch(vc, `vcenter/vm/${enc(vm)}/hardware/cdrom/${enc(cdrom)}`, { backing: { type: "ISO_FILE", iso_file: `[${dsName}] ${file!.path}` } })}
    >
      <div className="space-y-4">
        <Field label={tr("Datastore")}>
          {(id) => (
            <Picker
              id={id}
              value={ds}
              loading={dss.isPending}
              searchable
              onChange={(v) => {
                setDs(v);
                setPath("");
                setFile(null);
              }}
              options={(dss.data ?? []).map((d) => ({ value: d.datastore, label: d.name, description: d.free_space != null ? `${bytes(d.free_space)} ${tr("free")}` : undefined }))}
            />
          )}
        </Field>
        <ErrorNotice error={dss.error ?? q.error} />
        <div className="overflow-hidden rounded-md border border-line">
          <nav aria-label={tr("Path")} className="flex flex-wrap items-center gap-1 border-b border-line px-3 py-2 text-sm">
            <button type="button" title={`[${dsName}]`} className="max-w-full truncate rounded px-1.5 py-0.5 font-mono text-cable hover:bg-ink/5 sm:max-w-64" onClick={() => setPath("")}>
              [{dsName}]
            </button>
            {parts.map((p, i) => (
              <span key={i} className="flex max-w-full min-w-0 items-center gap-1">
                <span className="shrink-0 text-muted">/</span>
                <button type="button" title={p} className="min-w-0 truncate rounded px-1.5 py-0.5 text-cable hover:bg-ink/5 sm:max-w-56" onClick={() => setPath(parts.slice(0, i + 1).join("/"))}>
                  {p}
                </button>
              </span>
            ))}
          </nav>
          {/* Column headings, aligned with the rows below. */}
          <div className="flex items-center gap-2 border-b border-line px-3 py-2 text-sm font-medium text-muted">
            <span className="size-4 shrink-0" />
            <span className="min-w-0 flex-1 truncate">{tr("Name")}</span>
            <span className="hidden w-44 shrink-0 truncate sm:block">{tr("Modified")}</span>
            <span className="w-24 shrink-0 truncate text-right">{tr("Size")}</span>
          </div>
          <ul role="listbox" aria-label={tr("ISO files")} className="max-h-72 divide-y divide-line overflow-y-auto text-sm">
            {q.isPending && ds && <li className="px-3 py-2 text-muted">{tr("Loading…")}</li>}
            {q.data && shown.length === 0 && <li className="px-3 py-2 text-muted">{tr("No folders or ISO files here.")}</li>}
            {shown.map((f) => {
              const full = path ? `${path}/${f.name}` : f.name;
              const selected = file?.path === full;
              const modified = <span className="hidden w-44 shrink-0 truncate text-muted sm:block">{fmtDate(f.modified) ?? ""}</span>;
              return (
                <li key={f.name}>
                  {f.kind === "folder" ? (
                    <button type="button" className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-ink/5" onClick={() => setPath(full)}>
                      <Icon name="folder" className="size-4 text-muted" />
                      <span className="min-w-0 flex-1 truncate text-cable" title={f.name}>
                        {f.name}
                      </span>
                      {modified}
                      <span className="w-24 shrink-0" />
                    </button>
                  ) : (
                    <button
                      type="button"
                      role="option"
                      aria-selected={selected}
                      className={`flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-ink/5 ${selected ? "bg-cable-soft/60 font-medium" : ""}`}
                      onClick={() => setFile({ name: f.name, path: full })}
                    >
                      <Icon name={selected ? "check" : "disc-3"} className="size-4 text-muted" />
                      <span className="min-w-0 flex-1 truncate" title={f.name}>
                        {f.name}
                      </span>
                      {modified}
                      <span className="w-24 shrink-0 truncate text-right text-muted tabular-nums">{bytes(f.size ?? undefined)}</span>
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
        {file && (
          <p className="font-mono text-xs break-all text-muted">
            [{dsName}] {file.path}
          </p>
        )}
      </div>
    </PlatformAction>
  );
}

export function EjectIsoDialog({ vc, vm, cdrom, label, iso, onClose }: { vc: string; vm: string; cdrom: string; label: string; iso: string; onClose: () => void }) {
  return (
    <PlatformAction
      scope="vsphere"
      onClose={onClose}
      title={tr("Eject {iso}?", { iso: iso.split(/[\]/]/).pop()?.trim() || iso })}
      submitLabel={tr("Eject")}
      done={tr("{label} ejected", { label })}
      run={() => vs.patch(vc, `vcenter/vm/${enc(vm)}/hardware/cdrom/${enc(cdrom)}`, { backing: { type: "CLIENT_DEVICE" } })}
    >
      <p className="text-sm">{tr("{label} goes back to an empty client device. If the guest has the disc open, it may hold it until it lets go.", { label })}</p>
    </PlatformAction>
  );
}
