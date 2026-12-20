/**
 * Storage policies (`vcenter/storage/policies`) and guest customization specs
 * (`vcenter/guest/customization-specs`) of the vCenters. Policies are applied to VMs from the
 * VM page; specs when deploying a VM template or to a powered-off VM. A name opens its page
 * (a policy's rules in `PolicyAdmin.tsx`, a spec's settings in `Specs.tsx`); specs are
 * duplicated, renamed, deleted and imported (`Specs.tsx`).
 */
import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { type Column, DataTable } from "@/components/DataTable";
import { Badge, Button, ErrorNotice, Icon, PageHeader } from "@/components/ui";
import { fmtDate } from "@/lib/format";
import { tr } from "@/lib/i18n";
import { type At, type CustomizationSpec, type StoragePolicy, useAcross } from "./api";
import { DeletePolicyDialog, PolicyFormDialog, storagePolicyPath } from "./PolicyAdmin";
import { CopyRenameSpec, DeleteSpec, ImportSpec, osLabel, specPath } from "./Specs";
import { useNewParam } from "@/lib/useTab";

function useLabel(vcenters?: { id: string; label: string }[]) {
  return (vc: string) => vcenters?.find((v) => v.id === vc)?.label ?? vc;
}

export function StoragePolicies() {
  const navigate = useNavigate();
  const list = useAcross<StoragePolicy>("vcenter/storage/policies");
  const label = useLabel(list.vcenters);
  const [op, setOp] = useState<{ kind: "new" } | { kind: "edit" | "delete"; p: At<StoragePolicy> } | null>(null);
  useNewParam(() => setOp({ kind: "new" }));
  const close = () => setOp(null);
  const columns: Column<At<StoragePolicy>>[] = [
    {
      key: "name",
      header: tr("Name"),
      cell: (p) => (
        <Link to={storagePolicyPath(p.vc, p.policy)} className="truncate font-medium text-cable hover:underline">
          {p.name}
        </Link>
      ),
      value: (p) => p.name,
    },
    ...(list.many ? [{ key: "domain", header: tr("Workload domain"), hideBelow: "md" as const, cell: (p: At<StoragePolicy>) => label(p.vc), value: (p: At<StoragePolicy>) => label(p.vc) }] : []),
    { key: "desc", header: tr("Description"), hideBelow: "lg", wrap: true, cell: (p) => p.description || "—", value: (p) => p.description },
    { key: "id", header: tr("ID"), width: "18rem", hideBelow: "xl", mono: true, cell: (p) => p.policy, value: (p) => p.policy },
  ];
  return (
    <>
      <PageHeader
        title={tr("Storage policies")}
        description={tr("VM storage policies (vSAN, VMFS, vVols rules) of the vCenter Servers. Change a virtual machine's policy from its page.")}
        actions={
          <Button variant="primary" onClick={() => setOp({ kind: "new" })}>
            <Icon name="plus" />
            {tr("New vSAN policy")}
          </Button>
        }
      />
      <ErrorNotice error={list.error} className="mb-4" />
      <DataTable
        rows={list.rows}
        columns={columns}
        rowKey={(p) => `${p.vc}/${p.policy}`}
        loading={list.loading}
        tableId="vs-storage-policies"
        noun={tr("storage policies")}
        rowLabel={(p) => p.name}
        empty={tr("No storage policies.")}
        onRefresh={list.refetch}
        refreshing={list.fetching}
        rowActions={(p) => [
          { label: tr("View details"), icon: "eye", onSelect: () => navigate(storagePolicyPath(p.vc, p.policy)) },
          "-",
          { label: tr("Edit"), icon: "pencil", onSelect: () => setOp({ kind: "edit", p }) },
          "-",
          { label: tr("Delete"), icon: "trash", danger: true, onSelect: () => setOp({ kind: "delete", p }) },
        ]}
      />
      {op?.kind === "new" && <PolicyFormDialog vcs={(list.vcenters ?? []).filter((v) => v.connected)} onClose={close} />}
      {op?.kind === "edit" && <PolicyFormDialog vcs={[]} p={op.p} onClose={close} />}
      {op?.kind === "delete" && <DeletePolicyDialog p={op.p} onClose={close} />}
    </>
  );
}

export function CustomizationSpecs() {
  const navigate = useNavigate();
  const list = useAcross<CustomizationSpec>("vcenter/guest/customization-specs");
  const label = useLabel(list.vcenters);
  const [op, setOp] = useState<{ kind: "copy" | "rename" | "delete"; s: At<CustomizationSpec> } | { kind: "import" } | null>(null);
  useNewParam(() => setOp({ kind: "import" }));
  const close = () => setOp(null);
  const columns: Column<At<CustomizationSpec>>[] = [
    {
      key: "name",
      header: tr("Name"),
      cell: (s) => (
        <Link to={specPath(s.vc, s.name)} className="truncate font-medium text-cable hover:underline">
          {s.name}
        </Link>
      ),
      value: (s) => s.name,
    },
    { key: "os", header: tr("Guest OS"), width: "8rem", cell: (s) => <Badge>{osLabel(s.os_type)}</Badge>, value: (s) => s.os_type },
    ...(list.many ? [{ key: "domain", header: tr("Workload domain"), hideBelow: "md" as const, cell: (s: At<CustomizationSpec>) => label(s.vc), value: (s: At<CustomizationSpec>) => label(s.vc) }] : []),
    { key: "desc", header: tr("Description"), hideBelow: "lg", cell: (s) => s.description || "—", value: (s) => s.description },
    { key: "modified", header: tr("Updated"), width: "13rem", hideBelow: "xl", cell: (s) => fmtDate(s.last_modified), value: (s) => s.last_modified },
  ];
  return (
    <>
      <PageHeader
        title={tr("Customization specs")}
        description={tr("Guest customization specifications: host name, network and domain settings applied when a VM template is deployed, or to a powered-off VM from its menu.")}
        actions={
          <Button variant="primary" onClick={() => setOp({ kind: "import" })}>
            <Icon name="upload" />
            {tr("Import spec")}
          </Button>
        }
      />
      <ErrorNotice error={list.error} className="mb-4" />
      <DataTable
        rows={list.rows}
        columns={columns}
        rowKey={(s) => `${s.vc}/${s.name}`}
        loading={list.loading}
        tableId="vs-customization-specs"
        noun={tr("specs")}
        rowLabel={(s) => s.name}
        empty={tr("No customization specs.")}
        onRefresh={list.refetch}
        refreshing={list.fetching}
        rowActions={(x) => [
          { label: tr("View details"), icon: "eye", onSelect: () => navigate(specPath(x.vc, x.name)) },
          "-",
          { label: tr("Duplicate"), icon: "copy-plus", onSelect: () => setOp({ kind: "copy", s: x }) },
          { label: tr("Rename"), icon: "pencil", onSelect: () => setOp({ kind: "rename", s: x }) },
          "-",
          { label: tr("Delete spec"), icon: "trash", danger: true, onSelect: () => setOp({ kind: "delete", s: x }) },
        ]}
      />
      {(op?.kind === "copy" || op?.kind === "rename") && <CopyRenameSpec spec={op.s} copy={op.kind === "copy"} onClose={close} />}
      {op?.kind === "import" && <ImportSpec onClose={close} />}
      {op?.kind === "delete" && <DeleteSpec spec={op.s} onClose={close} />}
    </>
  );
}
