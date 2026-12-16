/**
 * Where a VM goes: a VM folder and a cluster or resource pool (a cluster resolves to its root
 * resource pool), for registering, deploying and converting templates to VMs.
 */
import { useState } from "react";
import { Picker } from "@/components/Picker";
import { ErrorNotice, Field } from "@/components/ui";
import { tr } from "@/lib/i18n";
import { type Cluster, type Datastore, type Folder, useVs, vs } from "./api";

const enc = encodeURIComponent;

export function usePlacement(vc: string, opts?: { folder?: boolean; datastore?: boolean; initialFolder?: string }) {
  const wantFolder = opts?.folder ?? true;
  const folders = useVs<Folder[]>(wantFolder ? vc : undefined, "vcenter/folder?type=VIRTUAL_MACHINE");
  const clusters = useVs<Cluster[]>(vc, "vcenter/cluster");
  const pools = useVs<{ resource_pool: string; name: string }[]>(vc, "vcenter/resource-pool");
  const datastores = useVs<Datastore[]>(opts?.datastore ? vc : undefined, "vcenter/datastore");
  const [folderPick, setFolder] = useState(opts?.initialFolder ?? "");
  const folder = folderPick || (folders.data ?? []).find((f) => f.name === "vm" || f.name === "Discovered virtual machine")?.folder || folders.data?.[0]?.folder || "";
  const [placePick, setPlace] = useState("");
  const place = placePick || (clusters.data?.[0] ? `c:${clusters.data[0].cluster}` : "");
  const [datastore, setDatastore] = useState("");
  const options = [
    ...(clusters.data ?? []).map((c) => ({ value: `c:${c.cluster}`, label: c.name, description: tr("Cluster"), icon: "layers" })),
    ...(pools.data ?? []).filter((p) => p.name !== "Resources").map((p) => ({ value: `p:${p.resource_pool}`, label: p.name, description: tr("Resource pool"), icon: "folder-tree" })),
  ];
  const fields = (
    <>
      {wantFolder && (
        <Field label={tr("Folder")}>
          {(id) => <Picker id={id} value={folder} onChange={setFolder} loading={folders.isPending} options={(folders.data ?? []).map((f) => ({ value: f.folder, label: f.name, icon: "folder" }))} />}
        </Field>
      )}
      <Field label={tr("Runs in")}>{(id) => <Picker id={id} value={place} onChange={setPlace} loading={clusters.isPending || pools.isPending} options={options} />}</Field>
      {opts?.datastore && (
        <Field label={tr("Datastore")} hint={tr("Empty: the template's datastore.")}>
          {(id) => (
            <Picker
              id={id}
              value={datastore}
              onChange={setDatastore}
              clearable
              placeholder={tr("Same as the template")}
              loading={datastores.isPending}
              options={(datastores.data ?? []).map((d) => ({ value: d.datastore, label: d.name, icon: "hard-drive" }))}
            />
          )}
        </Field>
      )}
      <ErrorNotice error={folders.error ?? clusters.error ?? pools.error ?? datastores.error} />
    </>
  );
  return {
    fields,
    folder,
    datastore,
    ready: (!wantFolder || !!folder) && !!place,
    /** The resource pool to send: a cluster's root pool, or the pool chosen. */
    pool: async () => (place.startsWith("c:") ? (await vs.get<{ resource_pool: string }>(vc, `vcenter/cluster/${enc(place.slice(2))}`)).resource_pool : place.slice(2)),
  };
}
