import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { type Column, DataTable } from "@/components/DataTable";
import { Picker } from "@/components/Picker";
import { Button, ErrorNotice, Icon, PageHeader, StatusDot } from "@/components/ui";
import { tr } from "@/lib/i18n";
import { type At, type VmSummary, mib, powerLabel, powerTone, useAcross, useVsInvalidate, vs } from "./api";
import { useVmActions } from "./vmActions";

const POWER_FILTERS = [
  { value: "", label: tr("All states") },
  { value: "POWERED_ON", label: tr("Powered on") },
  { value: "POWERED_OFF", label: tr("Powered off") },
  { value: "SUSPENDED", label: tr("Suspended") },
];

export const vmPath = (vc: string, vm: string) => `/vsphere/vms/${encodeURIComponent(vc)}/${encodeURIComponent(vm)}`;

export default function VirtualMachines() {
  const list = useAcross<VmSummary>("vcenter/vm", { refetchInterval: 20_000 });
  const invalidate = useVsInvalidate();
  const navigate = useNavigate();
  const actions = useVmActions();
  const [power, setPower] = useState("");
  const [where, setWhere] = useState("");
  const rows = list.rows?.filter((v) => (!power || v.power_state === power) && (!where || v.vc === where));
  const label = (vc: string) => list.vcenters?.find((v) => v.id === vc)?.label ?? vc;

  const columns: Column<At<VmSummary>>[] = [
    {
      key: "name",
      header: tr("Name"),
      cell: (v) => (
        <Link to={vmPath(v.vc, v.vm)} className="truncate font-medium text-cable hover:underline">
          {v.name}
        </Link>
      ),
      value: (v) => v.name,
    },
    { key: "power", header: tr("Power"), width: "9rem", cell: (v) => <StatusDot status={powerTone(v.power_state)} label={powerLabel(v.power_state)} />, value: (v) => v.power_state },
    ...(list.many ? [{ key: "domain", header: tr("Workload domain"), hideBelow: "md" as const, cell: (v: At<VmSummary>) => label(v.vc), value: (v: At<VmSummary>) => label(v.vc) }] : []),
    { key: "cpu", header: tr("vCPUs"), width: "6rem", cell: (v) => v.cpu_count ?? "—", value: (v) => v.cpu_count },
    { key: "memory", header: tr("Memory"), width: "7rem", cell: (v) => mib(v.memory_size_MiB), value: (v) => v.memory_size_MiB, csv: (v) => v.memory_size_MiB },
    { key: "id", header: tr("ID"), width: "8rem", hideBelow: "lg", mono: true, cell: (v) => v.vm, value: (v) => v.vm },
  ];

  const bulk = (label: string, past: string, run: (v: At<VmSummary>) => Promise<unknown>, danger = false, body?: string) => ({
    id: label,
    label,
    danger,
    title: tr("{action} the selected virtual machines?", { action: label }),
    past,
    body,
    run,
  });

  return (
    <>
      <PageHeader
        title={tr("Virtual machines")}
        description={list.many ? tr("Virtual machines of every workload domain's vCenter Server.") : tr("Virtual machines of the vCenter Server.")}
        actions={
          <Button variant="primary" onClick={() => navigate("/vsphere/vms/new")} disabled={!!actions.readOnly} title={actions.readOnly || undefined}>
            <Icon name="plus" />
            {tr("Create virtual machine")}
          </Button>
        }
      />
      <ErrorNotice error={list.error} className="mb-4" />
      <DataTable
        rows={rows}
        columns={columns}
        rowKey={(v) => `${v.vc}/${v.vm}`}
        loading={list.loading}
        tableId="vs-vms"
        noun={tr("virtual machines")}
        rowLabel={(v) => v.name}
        empty={tr("No virtual machines yet.")}
        onRefresh={list.refetch}
        refreshing={list.fetching}
        onBulkDone={invalidate}
        toolbar={
          <>
            <Picker value={power} onChange={setPower} options={POWER_FILTERS} size="sm" aria-label={tr("Power state")} className="w-40" />
            {list.many && (
              <Picker
                value={where}
                onChange={setWhere}
                size="sm"
                aria-label={tr("Workload domain")}
                className="w-48"
                options={[{ value: "", label: tr("All workload domains") }, ...(list.vcenters ?? []).filter((v) => v.connected).map((v) => ({ value: v.id, label: v.label, description: v.fqdn }))]}
              />
            )}
          </>
        }
        rowActions={(v) => actions.menu(v, invalidate)}
        bulkActions={actions.readOnly ? undefined : [
          { ...bulk(tr("Power on"), tr("powered on"), (v) => vs.post(v.vc, `vcenter/vm/${encodeURIComponent(v.vm)}/power?action=start`)), icon: "play", check: (v) => v.power_state !== "POWERED_ON" || tr("already powered on") },
          { ...bulk(tr("Shut down"), tr("shut down"), (v) => vs.post(v.vc, `vcenter/vm/${encodeURIComponent(v.vm)}/guest/power?action=shutdown`)), icon: "power", check: (v) => v.power_state === "POWERED_ON" || tr("not running") },
          {
            ...bulk(tr("Power off"), tr("powered off"), (v) => vs.post(v.vc, `vcenter/vm/${encodeURIComponent(v.vm)}/power?action=stop`), true, tr("The guest OS doesn't shut down cleanly.")),
            icon: "ban",
            check: (v) => v.power_state !== "POWERED_OFF" || tr("already powered off"),
          },
          {
            ...bulk(
              tr("Delete"),
              tr("deleted"),
              async (v) => {
                if (v.power_state !== "POWERED_OFF") await vs.post(v.vc, `vcenter/vm/${encodeURIComponent(v.vm)}/power?action=stop`);
                return vs.del(v.vc, `vcenter/vm/${encodeURIComponent(v.vm)}`);
              },
              true,
              tr("Running virtual machines are powered off first. Their disks are deleted with them."),
            ),
            icon: "trash",
          },
        ]}
      />
      {actions.dialogs}
    </>
  );
}
