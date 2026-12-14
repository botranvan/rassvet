import { useState } from "react";
import { useNavigate } from "react-router";
import { Picker } from "@/components/Picker";
import { type Column, DataTable } from "@/components/DataTable";
import { Badge, ErrorNotice, PageHeader } from "@/components/ui";
import { fmtDate } from "@/lib/format";
import { tr } from "@/lib/i18n";
import { Usage } from "../vcf/common";
import { type At, type Datastore, type LibraryItem, NETWORK_TYPES, type Network, bytes, useAcross, useAllLibraryItems } from "./api";

function useLabel(vcenters?: { id: string; label: string }[]) {
  return (vc: string) => vcenters?.find((v) => v.id === vc)?.label ?? vc;
}

// ------------------------------------------------------------------ Templates

const ITEM_TYPES: Record<string, string> = { "vm-template": "VM template", ovf: "OVF template", iso: "ISO image" };

export function Templates() {
  const list = useAllLibraryItems();
  const navigate = useNavigate();
  const label = useLabel(list.vcenters);
  const columns: Column<At<LibraryItem>>[] = [
    { key: "name", header: tr("Name"), cell: (i) => <span className="truncate font-medium">{i.name}</span>, value: (i) => i.name },
    { key: "type", header: tr("Type"), width: "9rem", cell: (i) => <Badge tone={i.type === "iso" ? "neutral" : "accent"}>{tr(ITEM_TYPES[i.type ?? ""] ?? i.type ?? "—")}</Badge>, value: (i) => i.type },
    ...(list.many ? [{ key: "domain", header: tr("Workload domain"), hideBelow: "md" as const, cell: (i: At<LibraryItem>) => label(i.vc), value: (i: At<LibraryItem>) => label(i.vc) }] : []),
    { key: "size", header: tr("Size"), width: "7rem", hideBelow: "md", cell: (i) => bytes(i.size), value: (i) => i.size },
    { key: "desc", header: tr("Description"), hideBelow: "lg", cell: (i) => i.description || "—", value: (i) => i.description },
    { key: "modified", header: tr("Updated"), width: "11rem", hideBelow: "xl", cell: (i) => fmtDate(i.last_modified_time ?? i.creation_time), value: (i) => i.last_modified_time ?? i.creation_time },
  ];
  return (
    <>
      <PageHeader
        title={tr("Templates")}
        description={tr("VM templates, OVF templates and ISO images of the vCenter content libraries: the images new virtual machines start from.")}
      />
      <ErrorNotice error={list.error} className="mb-4" />
      <DataTable
        rows={list.rows}
        columns={columns}
        rowKey={(i) => `${i.vc}/${i.id}`}
        loading={!list.rows}
        tableId="vs-templates"
        noun={tr("templates")}
        rowLabel={(i) => i.name}
        empty={tr("No content library items.")}
        onRefresh={list.refetch}
        refreshing={list.fetching}
        rowActions={(i) => [i.type !== "iso" && { label: tr("Create a virtual machine"), icon: "plus", onSelect: () => navigate("/vsphere/vms/new") }]}
      />
    </>
  );
}

// ------------------------------------------------------------------ Datastores

export function Datastores() {
  const list = useAcross<Datastore>("vcenter/datastore");
  const label = useLabel(list.vcenters);
  const [type, setType] = useState("");
  const types = [...new Set((list.rows ?? []).map((d) => d.type).filter((t): t is string => !!t))].sort();
  const rows = list.rows?.filter((d) => !type || d.type === type);
  const used = (d: Datastore) => (d.capacity ? Math.round(((d.capacity - (d.free_space ?? 0)) / d.capacity) * 100) : null);
  const columns: Column<At<Datastore>>[] = [
    { key: "name", header: tr("Name"), cell: (d) => <span className="truncate font-medium">{d.name}</span>, value: (d) => d.name },
    { key: "type", header: tr("Type"), width: "7rem", cell: (d) => <Badge>{d.type ?? "—"}</Badge>, value: (d) => d.type },
    ...(list.many ? [{ key: "domain", header: tr("Workload domain"), hideBelow: "md" as const, cell: (d: At<Datastore>) => label(d.vc), value: (d: At<Datastore>) => label(d.vc) }] : []),
    { key: "usage", header: tr("Used"), width: "14rem", wrap: true, cell: (d) => <Usage pct={used(d)} text={tr("{free} free of {total}", { free: bytes(d.free_space), total: bytes(d.capacity) })} />, value: (d) => used(d) },
    { key: "capacity", header: tr("Capacity"), width: "8rem", hideBelow: "lg", cell: (d) => bytes(d.capacity), value: (d) => d.capacity },
  ];
  return (
    <>
      <PageHeader title={tr("Datastores")} description={tr("Storage for virtual machine disks: vSAN, VMFS, NFS and vVols datastores.")} />
      <ErrorNotice error={list.error} className="mb-4" />
      <DataTable
        rows={rows}
        columns={columns}
        rowKey={(d) => `${d.vc}/${d.datastore}`}
        loading={list.loading}
        tableId="vs-datastores"
        noun={tr("datastores")}
        rowLabel={(d) => d.name}
        empty={tr("No datastores.")}
        onRefresh={list.refetch}
        refreshing={list.fetching}
        toolbar={<Picker value={type} onChange={setType} size="sm" aria-label={tr("Type")} className="w-36" options={[{ value: "", label: tr("All types") }, ...types.map((t) => ({ value: t, label: t }))]} />}
      />
    </>
  );
}

// ------------------------------------------------------------------ VM networks

export function Networks() {
  const list = useAcross<Network>("vcenter/network");
  const label = useLabel(list.vcenters);
  const columns: Column<At<Network>>[] = [
    { key: "name", header: tr("Name"), cell: (n) => <span className="truncate font-medium">{n.name}</span>, value: (n) => n.name },
    { key: "type", header: tr("Type"), width: "13rem", cell: (n) => tr(NETWORK_TYPES[n.type] ?? n.type), value: (n) => n.type },
    ...(list.many ? [{ key: "domain", header: tr("Workload domain"), hideBelow: "md" as const, cell: (n: At<Network>) => label(n.vc), value: (n: At<Network>) => label(n.vc) }] : []),
    { key: "id", header: tr("ID"), width: "10rem", hideBelow: "lg", mono: true, cell: (n) => n.network, value: (n) => n.network },
  ];
  return (
    <>
      <PageHeader title={tr("VM networks")} description={tr("Port groups and NSX segments virtual machines connect to.")} />
      <ErrorNotice error={list.error} className="mb-4" />
      <DataTable rows={list.rows} columns={columns} rowKey={(n) => `${n.vc}/${n.network}`} loading={list.loading} tableId="vs-networks" noun={tr("networks")} empty={tr("No networks.")} onRefresh={list.refetch} refreshing={list.fetching} />
    </>
  );
}
