/**
 * Storage policies (`vcenter/storage/policies`) and guest customization specs
 * (`vcenter/guest/customization-specs`) of the vCenters. Policies are applied to VMs from the
 * VM page; specs when deploying a VM template.
 */
import { type Column, DataTable } from "@/components/DataTable";
import { Badge, ErrorNotice, PageHeader } from "@/components/ui";
import { fmtDate } from "@/lib/format";
import { tr } from "@/lib/i18n";
import { type At, type CustomizationSpec, type StoragePolicy, useAcross } from "./api";

function useLabel(vcenters?: { id: string; label: string }[]) {
  return (vc: string) => vcenters?.find((v) => v.id === vc)?.label ?? vc;
}

export function StoragePolicies() {
  const list = useAcross<StoragePolicy>("vcenter/storage/policies");
  const label = useLabel(list.vcenters);
  const columns: Column<At<StoragePolicy>>[] = [
    { key: "name", header: tr("Name"), cell: (p) => <span className="truncate font-medium">{p.name}</span>, value: (p) => p.name },
    ...(list.many ? [{ key: "domain", header: tr("Workload domain"), hideBelow: "md" as const, cell: (p: At<StoragePolicy>) => label(p.vc), value: (p: At<StoragePolicy>) => label(p.vc) }] : []),
    { key: "desc", header: tr("Description"), hideBelow: "lg", wrap: true, cell: (p) => p.description || "—", value: (p) => p.description },
    { key: "id", header: tr("ID"), width: "18rem", hideBelow: "xl", mono: true, cell: (p) => p.policy, value: (p) => p.policy },
  ];
  return (
    <>
      <PageHeader
        title={tr("Storage policies")}
        description={tr("VM storage policies (vSAN, VMFS, vVols rules) of the vCenter Servers. Change a virtual machine's policy from its page.")}
      />
      <ErrorNotice error={list.error} className="mb-4" />
      <DataTable rows={list.rows} columns={columns} rowKey={(p) => `${p.vc}/${p.policy}`} loading={list.loading} tableId="vs-storage-policies" noun={tr("storage policies")} rowLabel={(p) => p.name} empty={tr("No storage policies.")} onRefresh={list.refetch} refreshing={list.fetching} />
    </>
  );
}

export function CustomizationSpecs() {
  const list = useAcross<CustomizationSpec>("vcenter/guest/customization-specs");
  const label = useLabel(list.vcenters);
  const columns: Column<At<CustomizationSpec>>[] = [
    { key: "name", header: tr("Name"), cell: (s) => <span className="truncate font-medium">{s.name}</span>, value: (s) => s.name },
    { key: "os", header: tr("Guest OS"), width: "8rem", cell: (s) => <Badge>{s.os_type === "WINDOWS" ? "Windows" : s.os_type === "LINUX" ? "Linux" : (s.os_type ?? "—")}</Badge>, value: (s) => s.os_type },
    ...(list.many ? [{ key: "domain", header: tr("Workload domain"), hideBelow: "md" as const, cell: (s: At<CustomizationSpec>) => label(s.vc), value: (s: At<CustomizationSpec>) => label(s.vc) }] : []),
    { key: "desc", header: tr("Description"), hideBelow: "lg", cell: (s) => s.description || "—", value: (s) => s.description },
    { key: "modified", header: tr("Updated"), width: "11rem", hideBelow: "xl", cell: (s) => fmtDate(s.last_modified), value: (s) => s.last_modified },
  ];
  return (
    <>
      <PageHeader
        title={tr("Customization specs")}
        description={tr("Guest customization specifications: host name, network and domain settings applied when a VM template is deployed.")}
      />
      <ErrorNotice error={list.error} className="mb-4" />
      <DataTable rows={list.rows} columns={columns} rowKey={(s) => `${s.vc}/${s.name}`} loading={list.loading} tableId="vs-customization-specs" noun={tr("specs")} rowLabel={(s) => s.name} empty={tr("No customization specs.")} onRefresh={list.refetch} refreshing={list.fetching} />
    </>
  );
}
