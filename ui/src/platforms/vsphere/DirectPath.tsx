/**
 * DirectPath I/O (`/api/platform/vim/<vc>/hosts/<host>/pci-devices`, `/vms/<vm>/pci-devices`):
 * - host: its PCI devices, turn passthrough on or off, SR-IOV virtual functions (active once the
 *   host reboots);
 * - VM: its DirectPath and Dynamic DirectPath devices, add one the VM's host offers, remove;
 *   SR-IOV network adapters on a physical function and a port group or NSX segment of its host.
 */
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { type Column, DataTable } from "@/components/DataTable";
import { Picker } from "@/components/Picker";
import { Badge, Button, ErrorNotice, Field, Icon, Input, Mono, StatusDot, Switch } from "@/components/ui";
import { tr } from "@/lib/i18n";
import { PlatformAction } from "../vcf/common";
import { vim, waitTask } from "./api";

const enc = encodeURIComponent;

interface Sriov {
  capable: boolean;
  enabled: boolean;
  active: boolean;
  virtual_functions: number;
  requested: number;
  max: number;
}
interface HostPci {
  id: string;
  name: string;
  vendor: string;
  ids: string;
  capable: boolean;
  enabled: boolean;
  active: boolean;
  dependent: string;
  sriov?: Sriov | null;
}
interface VmPci {
  key: number;
  label: string;
  kind: "directpath" | "dynamic";
  device: string;
  allowed: string[];
  custom_label: string;
}
interface Options {
  direct: { id: string; name: string; vendor: string; ids: string }[];
  dynamic: { vendor_id: number; device_id: number; vendor: string; name: string; label: string }[];
}

function passState(d: HostPci) {
  if (!d.capable) return <span className="text-muted">{tr("Not supported")}</span>;
  if (d.enabled === d.active) return d.enabled ? <StatusDot status="ok" label={tr("On")} /> : <StatusDot status="off" label={tr("Off")} />;
  return <StatusDot status="warn" label={d.enabled ? tr("On after reboot") : tr("Off after reboot")} />;
}

function sriovState(s?: Sriov | null) {
  if (!s) return "—";
  if (!s.enabled && !s.active) return tr("Off");
  const pending = s.enabled !== s.active || s.requested !== s.virtual_functions;
  return pending ? <StatusDot status="warn" label={tr("{n} after reboot", { n: s.requested })} /> : tr("{n} virtual functions", { n: s.virtual_functions });
}

/** The host's PCI devices and their passthrough. */
export function HostPciPanel({ vc, host, hostName }: { vc: string; host: string; hostName: string }) {
  const q = useQuery({ queryKey: ["vsphere", vc, "vim:host-pci", host], queryFn: () => vim.get<HostPci[]>(vc, `hosts/${enc(host)}/pci-devices`), retry: false });
  const [onlyCapable, setOnlyCapable] = useState(true);
  const [op, setOp] = useState<{ toggle: HostPci } | { sriov: HostPci } | null>(null);
  const pending = (q.data ?? []).some((d) => d.enabled !== d.active || (d.sriov && (d.sriov.enabled !== d.sriov.active || d.sriov.requested !== d.sriov.virtual_functions)));
  const cols: Column<HostPci>[] = [
    { key: "id", header: tr("Address"), width: "9.5rem", cell: (d) => <Mono>{d.id}</Mono>, value: (d) => d.id },
    {
      key: "name",
      header: tr("Device"),
      cell: (d) => (
        <span className="min-w-0">
          <span className="block truncate font-medium">{d.name || d.ids}</span>
          <span className="block truncate text-xs text-muted">
            {d.vendor} · {d.ids}
            {d.dependent && ` · ${tr("passes through with {id}", { id: d.dependent })}`}
          </span>
        </span>
      ),
      value: (d) => d.name,
    },
    { key: "pass", header: tr("Passthrough"), width: "11rem", cell: passState, value: (d) => `${d.capable}${d.enabled}${d.active}` },
    { key: "sriov", header: tr("SR-IOV"), width: "11rem", hideBelow: "md", cell: (d) => sriovState(d.sriov), value: (d) => String(d.sriov?.virtual_functions ?? "") },
  ];
  return (
    <section className="space-y-3">
      <ErrorNotice error={q.error} />
      {pending && <p className="text-sm text-[#9a6412] dark:text-led-amber">{tr("Some changes take effect when the host reboots: put it in maintenance mode, then reboot it.")}</p>}
      <DataTable
        rows={(q.data ?? []).filter((d) => !onlyCapable || d.capable || d.sriov?.capable)}
        columns={cols}
        rowKey={(d) => d.id}
        loading={q.isPending}
        tableId="vs-host-pci"
        noun={tr("PCI devices")}
        rowLabel={(d) => d.name || d.id}
        empty={onlyCapable ? tr("No device of this host can be passed through.") : tr("No PCI devices.")}
        onRefresh={() => q.refetch()}
        refreshing={q.isFetching}
        toolbar={<Switch checked={onlyCapable} onChange={setOnlyCapable} label={tr("Only devices that can be passed through")} />}
        rowActions={(d) => [
          d.capable && { label: d.enabled ? tr("Turn passthrough off") : tr("Turn passthrough on"), icon: "plug", onSelect: () => setOp({ toggle: d }) },
          !!d.sriov?.capable && { label: tr("SR-IOV virtual functions…"), icon: "split", onSelect: () => setOp({ sriov: d }) },
        ]}
      />
      {op && "toggle" in op && (
        <PlatformAction
          scope="vsphere"
          danger={op.toggle.enabled}
          onClose={() => setOp(null)}
          title={op.toggle.enabled ? tr("Turn passthrough off for {name}?", { name: op.toggle.name || op.toggle.id }) : tr("Turn passthrough on for {name}?", { name: op.toggle.name || op.toggle.id })}
          submitLabel={op.toggle.enabled ? tr("Turn off") : tr("Turn on")}
          done={tr("Saved: reboot {host} to apply", { host: hostName })}
          run={() => vim.put(vc, `hosts/${enc(host)}/pci-devices/${enc(op.toggle.id)}/passthrough`, { enabled: !op.toggle.enabled })}
        >
          <p className="text-sm">
            {op.toggle.enabled
              ? tr("After the host reboots, ESXi uses the device again and VMs with it as a DirectPath device can't power on on this host.")
              : tr("After the host reboots, ESXi stops using the device and VMs on this host can use it as a DirectPath device. Don't pass through a device ESXi needs (its boot disk controller or management network adapter).")}
          </p>
          {op.toggle.dependent && <p className="mt-2 text-sm text-[#9a6412] dark:text-led-amber">{tr("{id} is passed through together with it.", { id: op.toggle.dependent })}</p>}
        </PlatformAction>
      )}
      {op && "sriov" in op && <SriovDialog vc={vc} host={host} hostName={hostName} d={op.sriov} onClose={() => setOp(null)} />}
    </section>
  );
}

function SriovDialog({ vc, host, hostName, d, onClose }: { vc: string; host: string; hostName: string; d: HostPci; onClose: () => void }) {
  const s = d.sriov!;
  const [n, setN] = useState(String(s.requested || s.virtual_functions || 0));
  const v = Number(n);
  const bad = !Number.isInteger(v) || v < 0 || v > s.max;
  return (
    <PlatformAction
      scope="vsphere"
      onClose={onClose}
      title={tr("SR-IOV virtual functions of {name}", { name: d.name || d.id })}
      submitLabel={tr("Save")}
      canSubmit={n !== "" && !bad}
      done={tr("Saved: reboot {host} to apply", { host: hostName })}
      run={() => vim.put(vc, `hosts/${enc(host)}/pci-devices/${enc(d.id)}/passthrough`, { enabled: d.enabled, virtual_functions: v })}
    >
      <Field label={tr("Virtual functions")} hint={bad ? tr("0 to {max}", { max: s.max }) : tr("0 turns SR-IOV off. Up to {max}.", { max: s.max })}>
        {(fid) => <Input id={fid} inputMode="numeric" value={n} onChange={(e) => setN(e.target.value.replace(/\D/g, ""))} maxLength={4} />}
      </Field>
      <p className="mt-3 text-sm text-muted">{tr("VMs then get a virtual function as an SR-IOV network adapter. The change takes effect when the host reboots.")}</p>
    </PlatformAction>
  );
}

/** The VM's DirectPath devices. */
export function VmPciSection({ vc, vm, name, powered }: { vc: string; vm: string; name: string; powered: boolean }) {
  const q = useQuery({ queryKey: ["vsphere", vc, "vim:vm-pci", vm], queryFn: () => vim.get<VmPci[]>(vc, `vms/${enc(vm)}/pci-devices`), retry: false });
  const [op, setOp] = useState<"add" | { remove: VmPci } | null>(null);
  const off = powered ? tr("Power off the virtual machine first") : undefined;
  const cols: Column<VmPci>[] = [
    { key: "label", header: tr("Device"), cell: (x) => <span className="font-medium">{x.label || x.key}</span>, value: (x) => x.label },
    { key: "kind", header: tr("Type"), width: "12rem", cell: (x) => <Badge tone={x.kind === "dynamic" ? "accent" : "neutral"}>{x.kind === "dynamic" ? tr("Dynamic DirectPath") : tr("DirectPath")}</Badge>, value: (x) => x.kind },
    {
      key: "dev",
      header: tr("Host device"),
      cell: (x) =>
        x.kind === "directpath" ? (
          <Mono>{x.device}</Mono>
        ) : (
          <span className="truncate">
            {[x.custom_label, x.allowed.join(", ")].filter(Boolean).join(" · ")}
            {x.device ? ` → ${x.device}` : ""}
          </span>
        ),
      value: (x) => x.device,
    },
  ];
  return (
    <section>
      <h2 className="mb-2 text-sm font-semibold">{tr("PCI passthrough (DirectPath I/O)")}</h2>
      <ErrorNotice error={q.error} className="mb-2" />
      <DataTable
        rows={q.data}
        columns={cols}
        rowKey={(x) => String(x.key)}
        loading={q.isPending} onRefresh={() => q.refetch()} refreshing={q.isFetching}
        tableId="vs-vm-pci"
        noun={tr("PCI devices")}
        rowLabel={(x) => x.label}
        empty={tr("No PCI passthrough devices.")}
        toolbar={
          <Button disabled={powered} title={off} onClick={() => setOp("add")}>
            <Icon name="plus" />
            {tr("Add PCI device")}
          </Button>
        }
        rowActions={(x) => [{ label: tr("Remove"), icon: "trash", danger: true, disabled: off, onSelect: () => setOp({ remove: x }) }]}
      />
      {op === "add" && <AddPciDialog vc={vc} vm={vm} name={name} onClose={() => setOp(null)} />}
      {op && typeof op === "object" && (
        <PlatformAction
          scope="vsphere"
          danger
          onClose={() => setOp(null)}
          title={tr("Remove {name}", { name: op.remove.label || String(op.remove.key) })}
          submitLabel={tr("Remove")}
          done={tr("Device removed")}
          run={async () => {
            const r = await vim.del<{ task: string }>(vc, `vms/${enc(vm)}/pci-devices/${op.remove.key}`);
            await waitTask(vc, r);
            return r;
          }}
        >
          <p className="text-sm">{tr("The guest loses the device. The VM's memory stays fully reserved; change that in its resource settings.")}</p>
        </PlatformAction>
      )}
    </section>
  );
}

function AddPciDialog({ vc, vm, name, onClose }: { vc: string; vm: string; name: string; onClose: () => void }) {
  const opts = useQuery({ queryKey: ["vsphere", vc, "vim:vm-pci-options", vm], queryFn: () => vim.get<Options>(vc, `vms/${enc(vm)}/pci-options`), retry: false, gcTime: 0 });
  const o = opts.data;
  const choices = [
    ...(o?.direct ?? []).map((d) => ({ value: `d:${d.id}`, label: d.name || d.id, description: `${tr("DirectPath")} · ${d.id} · ${d.vendor} · ${d.ids}` })),
    ...(o?.dynamic ?? []).map((d) => ({
      value: `y:${d.vendor_id}:${d.device_id}`,
      label: d.label ? `${d.name} (${d.label})` : d.name,
      description: `${tr("Dynamic DirectPath: any free device of this model on the host the VM starts on")} · ${d.vendor}`,
    })),
  ];
  const [pick, setPick] = useState("");
  const chosen = pick || choices[0]?.value || "";
  const body = chosen.startsWith("d:") ? { kind: "directpath", id: chosen.slice(2) } : (() => { const [, v, d] = chosen.split(":"); return { kind: "dynamic", vendor_id: Number(v), device_id: Number(d) }; })();
  return (
    <PlatformAction
      scope="vsphere"
      size="md"
      onClose={onClose}
      title={tr("Add a PCI device to {name}", { name })}
      description={tr("The guest gets the physical device. The VM's memory becomes fully reserved, and it can't be suspended, snapshotted with memory, or moved with vMotion while it has the device.")}
      submitLabel={tr("Add")}
      canSubmit={!!chosen}
      done={tr("PCI device added")}
      run={async () => {
        const r = await vim.post<{ task: string }>(vc, `vms/${enc(vm)}/pci-devices`, body);
        await waitTask(vc, r);
        return r;
      }}
    >
      <ErrorNotice error={opts.error} className="mb-3" />
      {opts.isPending ? (
        <p className="text-sm text-muted">{tr("Asking the VM's host which devices it offers…")}</p>
      ) : choices.length === 0 ? (
        <p className="text-sm">{tr("The VM's host offers no device. Turn passthrough on for a device on the host's PCI devices tab and reboot the host.")}</p>
      ) : (
        <Field label={tr("Device")}>{(fid) => <Picker id={fid} value={chosen} onChange={setPick} options={choices} />}</Field>
      )}
    </PlatformAction>
  );
}

interface VmSriovNic {
  key: number;
  label: string;
  mac: string;
  network: string;
  physical_function: string;
  virtual_function: string;
  guest_mtu_change: boolean;
}
interface SriovOptions {
  functions: { id: string; name: string; vendor: string; pnic: string }[];
  networks: { id: string; name: string; kind: "standard" | "distributed" | "nsx"; switch: string; segment: string }[];
}

/** SR-IOV network adapters of a VM (`/vms/<vm>/sriov-nics`). */
export function VmSriovSection({ vc, vm, name, powered }: { vc: string; vm: string; name: string; powered: boolean }) {
  const q = useQuery({ queryKey: ["vsphere", vc, "vim:vm-sriov", vm], queryFn: () => vim.get<VmSriovNic[]>(vc, `vms/${enc(vm)}/sriov-nics`), retry: false });
  const [op, setOp] = useState<"add" | { remove: VmSriovNic } | null>(null);
  const off = powered ? tr("Power off the virtual machine first") : undefined;
  const cols: Column<VmSriovNic>[] = [
    { key: "label", header: tr("Adapter"), cell: (x) => <span className="font-medium">{x.label || x.key}</span>, value: (x) => x.label },
    { key: "net", header: tr("Port group"), cell: (x) => <Mono>{x.network}</Mono>, value: (x) => x.network },
    { key: "pf", header: tr("Physical function"), width: "10rem", cell: (x) => <Mono>{x.physical_function}</Mono>, value: (x) => x.physical_function },
    { key: "vf", header: tr("Virtual function"), width: "10rem", cell: (x) => (x.virtual_function ? <Mono>{x.virtual_function}</Mono> : <span className="text-muted">{tr("on power-on")}</span>), value: (x) => x.virtual_function },
    { key: "mac", header: tr("MAC address"), width: "11rem", cell: (x) => <Mono>{x.mac}</Mono>, value: (x) => x.mac },
    { key: "mtu", header: tr("Guest MTU change"), width: "9rem", cell: (x) => (x.guest_mtu_change ? tr("Allowed") : tr("No")), value: (x) => String(x.guest_mtu_change) },
  ];
  return (
    <section>
      <h2 className="mb-2 text-sm font-semibold">{tr("SR-IOV network adapters")}</h2>
      <ErrorNotice error={q.error} className="mb-2" />
      <DataTable
        rows={q.data}
        columns={cols}
        rowKey={(x) => String(x.key)}
        loading={q.isPending} onRefresh={() => q.refetch()} refreshing={q.isFetching}
        tableId="vs-vm-sriov"
        noun={tr("SR-IOV network adapters")}
        rowLabel={(x) => x.label}
        empty={tr("No SR-IOV network adapters.")}
        toolbar={
          <Button disabled={powered} title={off} onClick={() => setOp("add")}>
            <Icon name="plus" />
            {tr("Add SR-IOV adapter")}
          </Button>
        }
        rowActions={(x) => [{ label: tr("Remove"), icon: "trash", danger: true, disabled: off, onSelect: () => setOp({ remove: x }) }]}
      />
      {op === "add" && <AddSriovDialog vc={vc} vm={vm} name={name} onClose={() => setOp(null)} />}
      {op && typeof op === "object" && (
        <PlatformAction
          scope="vsphere"
          danger
          onClose={() => setOp(null)}
          title={tr("Remove {name}", { name: op.remove.label || String(op.remove.key) })}
          submitLabel={tr("Remove")}
          done={tr("Network adapter removed")}
          run={async () => {
            const r = await vim.del<{ task: string }>(vc, `vms/${enc(vm)}/sriov-nics/${op.remove.key}`);
            await waitTask(vc, r);
            return r;
          }}
        >
          <p className="text-sm">{tr("The guest loses this network adapter. The VM's memory stays fully reserved; change that in its resource settings.")}</p>
        </PlatformAction>
      )}
    </section>
  );
}

function AddSriovDialog({ vc, vm, name, onClose }: { vc: string; vm: string; name: string; onClose: () => void }) {
  const opts = useQuery({ queryKey: ["vsphere", vc, "vim:vm-sriov-options", vm], queryFn: () => vim.get<SriovOptions>(vc, `vms/${enc(vm)}/sriov-options`), retry: false, gcTime: 0 });
  const o = opts.data;
  const fns = (o?.functions ?? []).map((f) => ({ value: f.id, label: f.pnic ? `${f.pnic} · ${f.name || f.id}` : f.name || f.id, description: `${f.id} · ${f.vendor}` }));
  const nets = (o?.networks ?? []).map((n) => ({ value: n.id, label: n.name || n.id, description: n.kind === "nsx" ? `${tr("NSX segment")} · ${n.switch}` : n.kind === "distributed" ? `${tr("Distributed port group")} · ${n.switch}` : tr("Standard port group"), group: n.kind === "nsx" ? tr("NSX segments") : tr("Port groups") }));
  const [pf, setPf] = useState("");
  const [net, setNet] = useState("");
  const [mtu, setMtu] = useState(false);
  const pfv = pf || fns[0]?.value || "";
  const netv = net || nets[0]?.value || "";
  return (
    <PlatformAction
      scope="vsphere"
      size="md"
      onClose={onClose}
      title={tr("Add an SR-IOV network adapter to {name}", { name })}
      description={tr("ESXi gives the adapter a virtual function of the physical NIC when the VM powers on. The VM's memory becomes fully reserved, and it can't be suspended or moved with vMotion while it has the adapter.")}
      submitLabel={tr("Add")}
      canSubmit={!!pfv && !!netv}
      done={tr("SR-IOV network adapter added")}
      run={async () => {
        const r = await vim.post<{ task: string }>(vc, `vms/${enc(vm)}/sriov-nics`, { physical_function: pfv, network: netv, guest_mtu_change: mtu });
        await waitTask(vc, r);
        return r;
      }}
    >
      <ErrorNotice error={opts.error} className="mb-3" />
      {opts.isPending ? (
        <p className="text-sm text-muted">{tr("Asking the VM's host which SR-IOV NICs it offers…")}</p>
      ) : fns.length === 0 ? (
        <p className="text-sm">{tr("The VM's host offers no SR-IOV physical function. Turn SR-IOV on for a NIC on the host's PCI devices tab and reboot the host.")}</p>
      ) : (
        <div className="space-y-4">
          <Field label={tr("Physical function")}>{(fid) => <Picker id={fid} value={pfv} onChange={setPf} options={fns} />}</Field>
          <Field label={tr("Network")} hint={tr("Standard or distributed port groups, and NSX segments on a distributed switch (NSX doesn't support SR-IOV on N-VDS networks)")}>{(fid) => <Picker id={fid} value={netv} onChange={setNet} options={nets} />}</Field>
          <Switch checked={mtu} onChange={setMtu} label={tr("Let the guest change the MTU")} />
        </div>
      )}
    </PlatformAction>
  );
}
