/**
 * An ESXi host's standard networking and storage (vim25 through `/api/platform/vim/<vc>/hosts/<host>/…`):
 * standard switches (uplinks, MTU), port groups (VLAN), VMkernel adapters (IP, MTU, services);
 * datastores and adapters, rescan, new VMFS datastore on a free disk, NFS mount / unmount.
 * Also new and empty-only deletion of datacenters and clusters.
 */
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { type Column, DataTable } from "@/components/DataTable";
import { Dialog } from "@/components/Dialog";
import { Picker } from "@/components/Picker";
import { Badge, Button, Card, ErrorNotice, Field, Icon, Input, Switch } from "@/components/ui";
import { tr } from "@/lib/i18n";
import { PlatformAction, Usage } from "../vcf/common";
import { bytes, useAcross, vim, waitTask } from "./api";

const enc = encodeURIComponent;
const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const NAME = /^[A-Za-z0-9 ._()-]{1,59}$/;
const MASKS = ["255.255.255.0", "255.255.254.0", "255.255.252.0", "255.255.248.0", "255.255.240.0", "255.255.0.0", "255.255.255.128", "255.255.255.192", "255.255.255.224", "255.255.255.240"];

type VSwitch = { name: string; ports: number; mtu: number | null; nics: string[]; portgroups: string[] };
type PortGroup = { name: string; vswitch: string; vlan: number; used_ports: number };
type Vmk = { device: string; portgroup: string; distributed: boolean; dhcp: boolean; ip: string; mask: string; mac: string; mtu: number | null; services: string[] };
type Networking = { vswitches: VSwitch[]; portgroups: PortGroup[]; vmknics: Vmk[]; free_nics: string[]; services: string[] };

const SERVICE_LABELS: Record<string, string> = {
  management: "Management",
  vmotion: "vMotion",
  vSphereProvisioning: "Provisioning",
  faultToleranceLogging: "Fault tolerance logging",
  vSphereReplication: "vSphere Replication",
  vSphereReplicationNFC: "vSphere Replication NFC",
  vsan: "vSAN",
  vsanWitness: "vSAN witness",
  vSphereBackupNFC: "Backup NFC",
  ptp: "PTP",
  nvmeTcp: "NVMe over TCP",
  nvmeRdma: "NVMe over RDMA",
};
const svc = (s: string) => tr(SERVICE_LABELS[s] ?? s);

type NetOp =
  | { kind: "switch"; sw?: VSwitch }
  | { kind: "delswitch"; sw: VSwitch }
  | { kind: "pg"; pg?: PortGroup }
  | { kind: "delpg"; pg: PortGroup }
  | { kind: "vmk"; nic?: Vmk }
  | { kind: "services"; nic: Vmk }
  | { kind: "delvmk"; nic: Vmk };

export function NetworkingPanel({ vc, host }: { vc: string; host: string }) {
  const q = useQuery({ queryKey: ["vsphere", vc, "vim:host-net", host], queryFn: () => vim.get<Networking>(vc, `hosts/${enc(host)}/networking`) });
  const [op, setOp] = useState<NetOp | null>(null);
  const n = q.data;
  const swCols: Column<VSwitch>[] = [
    { key: "name", header: tr("Switch"), cell: (s) => <span className="font-medium">{s.name}</span>, value: (s) => s.name },
    { key: "nics", header: tr("Uplinks"), cell: (s) => (s.nics.length ? s.nics.join(", ") : <span className="text-muted">{tr("None")}</span>), value: (s) => s.nics.join(",") },
    { key: "mtu", header: tr("MTU"), width: "6rem", cell: (s) => s.mtu ?? "—", value: (s) => s.mtu },
    { key: "pgs", header: tr("Port groups"), width: "8rem", cell: (s) => s.portgroups.length, value: (s) => s.portgroups.length },
  ];
  const pgCols: Column<PortGroup>[] = [
    { key: "name", header: tr("Port group"), cell: (p) => <span className="font-medium">{p.name}</span>, value: (p) => p.name },
    { key: "sw", header: tr("Switch"), width: "10rem", cell: (p) => p.vswitch, value: (p) => p.vswitch },
    { key: "vlan", header: tr("VLAN"), width: "7rem", cell: (p) => (p.vlan === 0 ? tr("None") : p.vlan === 4095 ? tr("All") : p.vlan), value: (p) => p.vlan },
    { key: "used", header: tr("Ports in use"), width: "8rem", cell: (p) => p.used_ports, value: (p) => p.used_ports },
  ];
  const vmkCols: Column<Vmk>[] = [
    { key: "dev", header: tr("Adapter"), width: "6rem", cell: (v) => <span className="font-mono text-xs">{v.device}</span>, value: (v) => v.device },
    { key: "pg", header: tr("Port group"), cell: (v) => (v.distributed ? <Badge>{tr("Distributed switch")}</Badge> : v.portgroup), value: (v) => v.portgroup },
    { key: "ip", header: tr("IP"), width: "12rem", cell: (v) => (v.dhcp ? `${v.ip || "—"} (DHCP)` : `${v.ip}/${v.mask}`), value: (v) => v.ip },
    { key: "mtu", header: tr("MTU"), width: "5rem", hideBelow: "md", cell: (v) => v.mtu ?? "—", value: (v) => v.mtu },
    { key: "svc", header: tr("Services"), cell: (v) => <span className="flex flex-wrap gap-1">{v.services.map((s) => <Badge key={s} tone={s === "management" ? "accent" : "neutral"}>{svc(s)}</Badge>)}</span>, value: (v) => v.services.join(",") },
  ];
  return (
    <div className="space-y-6">
      <ErrorNotice error={q.error} />
      <Card title={tr("Standard switches")} flush actions={<Button className="h-8 px-2.5" onClick={() => setOp({ kind: "switch" })} disabled={!n}><Icon name="plus" />{tr("Add switch")}</Button>}>
        <DataTable rows={n?.vswitches} columns={swCols} rowKey={(s) => s.name} loading={q.isPending} tableId="vs-host-vswitches" noun={tr("switches")} rowLabel={(s) => s.name} empty={tr("No standard switches.")} rowActions={(s) => [{ label: tr("Edit uplinks and MTU"), icon: "pencil", onSelect: () => setOp({ kind: "switch", sw: s }) }, { label: tr("Remove"), icon: "trash", danger: true, onSelect: () => setOp({ kind: "delswitch", sw: s }) }]} />
        {n && n.free_nics.length > 0 && <p className="border-t border-line px-5 py-2 text-xs text-muted">{tr("Unused physical adapters: {list}", { list: n.free_nics.join(", ") })}</p>}
      </Card>
      <Card title={tr("Port groups")} flush actions={<Button className="h-8 px-2.5" onClick={() => setOp({ kind: "pg" })} disabled={!n?.vswitches.length}><Icon name="plus" />{tr("Add port group")}</Button>}>
        <DataTable rows={n?.portgroups} columns={pgCols} rowKey={(p) => p.name} loading={q.isPending} tableId="vs-host-portgroups" noun={tr("port groups")} rowLabel={(p) => p.name} empty={tr("No port groups.")} rowActions={(p) => [{ label: tr("Change VLAN"), icon: "pencil", onSelect: () => setOp({ kind: "pg", pg: p }) }, { label: tr("Remove"), icon: "trash", danger: true, disabled: p.used_ports > 0, onSelect: () => setOp({ kind: "delpg", pg: p }) }]} />
      </Card>
      <Card title={tr("VMkernel adapters")} flush actions={<Button className="h-8 px-2.5" onClick={() => setOp({ kind: "vmk" })} disabled={!n?.portgroups.length}><Icon name="plus" />{tr("Add VMkernel adapter")}</Button>}>
        <DataTable
          rows={n?.vmknics}
          columns={vmkCols}
          rowKey={(v) => v.device}
          loading={q.isPending}
          tableId="vs-host-vmknics"
          noun={tr("adapters")}
          rowLabel={(v) => v.device}
          empty={tr("No VMkernel adapters.")}
          rowActions={(v) => [
            { label: tr("Edit IP settings"), icon: "pencil", onSelect: () => setOp({ kind: "vmk", nic: v }) },
            { label: tr("Services"), icon: "settings", onSelect: () => setOp({ kind: "services", nic: v }) },
            { label: tr("Remove"), icon: "trash", danger: true, disabled: v.services.includes("management"), onSelect: () => setOp({ kind: "delvmk", nic: v }) },
          ]}
        />
      </Card>
      {n && op?.kind === "switch" && <SwitchDialog vc={vc} host={host} net={n} sw={op.sw} onClose={() => setOp(null)} />}
      {n && op?.kind === "pg" && <PortGroupDialog vc={vc} host={host} net={n} pg={op.pg} onClose={() => setOp(null)} />}
      {n && op?.kind === "vmk" && <VmkDialog vc={vc} host={host} net={n} nic={op.nic} onClose={() => setOp(null)} />}
      {n && op?.kind === "services" && <ServicesDialog vc={vc} host={host} net={n} nic={op.nic} onClose={() => setOp(null)} />}
      {op?.kind === "delswitch" && (
        <PlatformAction scope="vsphere" danger onClose={() => setOp(null)} title={tr("Remove switch {name}?", { name: op.sw.name })} submitLabel={tr("Remove")} done={tr("Switch removed")} run={() => vim.del(vc, `hosts/${enc(host)}/vswitches/${enc(op.sw.name)}`)}>
          <p className="text-sm">{tr("Its port groups go with it; VMs and VMkernel adapters on them lose their network.")}</p>
        </PlatformAction>
      )}
      {op?.kind === "delpg" && (
        <PlatformAction scope="vsphere" danger onClose={() => setOp(null)} title={tr("Remove port group {name}?", { name: op.pg.name })} submitLabel={tr("Remove")} done={tr("Port group removed")} run={() => vim.del(vc, `hosts/${enc(host)}/portgroups/${enc(op.pg.name)}`)}>
          <p className="text-sm">{tr("Only port groups nothing is connected to can be removed.")}</p>
        </PlatformAction>
      )}
      {op?.kind === "delvmk" && (
        <PlatformAction scope="vsphere" danger onClose={() => setOp(null)} title={tr("Remove {device}?", { device: op.nic.device })} submitLabel={tr("Remove")} done={tr("VMkernel adapter removed")} run={() => vim.del(vc, `hosts/${enc(host)}/vmknics/${enc(op.nic.device)}`)}>
          <p className="text-sm">{tr("Traffic of its services ({list}) stops on this host.", { list: op.nic.services.map(svc).join(", ") || tr("none") })}</p>
        </PlatformAction>
      )}
    </div>
  );
}

function NicPicker({ all, chosen, onChange }: { all: string[]; chosen: string[]; onChange: (v: string[]) => void }) {
  if (!all.length) return <p className="text-sm text-muted">{tr("No unused physical adapters.")}</p>;
  return (
    <div className="flex flex-wrap gap-3 text-sm" role="group" aria-label={tr("Uplinks")}>
      {all.map((x) => (
        <label key={x} className="flex items-center gap-1.5 font-mono text-xs">
          <input type="checkbox" checked={chosen.includes(x)} onChange={(e) => onChange(e.target.checked ? [...chosen, x] : chosen.filter((y) => y !== x))} className="accent-[var(--color-cable)]" />
          {x}
        </label>
      ))}
    </div>
  );
}

const mtuOk = (m: string) => m === "" || (/^\d+$/.test(m) && +m >= 1280 && +m <= 9000);

function SwitchDialog({ vc, host, net, sw, onClose }: { vc: string; host: string; net: Networking; sw?: VSwitch; onClose: () => void }) {
  const [name, setName] = useState(sw?.name ?? "");
  const [nics, setNics] = useState<string[]>(sw?.nics ?? []);
  const [mtu, setMtu] = useState(String(sw?.mtu ?? 1500));
  const carriesVmk = sw && net.vmknics.some((v) => net.portgroups.some((p) => p.vswitch === sw.name && p.name === v.portgroup));
  const ok = NAME.test(name.trim()) && mtuOk(mtu) && (!sw || nics.length > 0 || !carriesVmk);
  const body = { nics, mtu: mtu ? +mtu : undefined };
  return (
    <PlatformAction
      scope="vsphere"
      danger={!!sw}
      onClose={onClose}
      size="md"
      title={sw ? tr("Edit {name}", { name: sw.name }) : tr("Add standard switch")}
      description={sw ? tr("All chosen uplinks become active. Removing the uplink that carries the host's management traffic disconnects the host.") : undefined}
      submitLabel={sw ? tr("Save") : tr("Add")}
      canSubmit={ok}
      done={sw ? tr("Switch updated") : tr("Switch added")}
      run={() => (sw ? vim.put(vc, `hosts/${enc(host)}/vswitches/${enc(sw.name)}`, body) : vim.post(vc, `hosts/${enc(host)}/vswitches`, { name: name.trim(), ...body }))}
    >
      {!sw && <Field label={tr("Name")}>{(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} placeholder="vSwitch1" />}</Field>}
      <Field label={tr("Uplinks")}>{() => <NicPicker all={[...(sw?.nics ?? []), ...net.free_nics]} chosen={nics} onChange={setNics} />}</Field>
      {sw && carriesVmk && nics.length === 0 && <p className="text-sm text-led-red">{tr("VMkernel adapters use this switch: keep at least one uplink.")}</p>}
      <Field label={tr("MTU")} hint={tr("1500, or 9000 for jumbo frames (the physical network must allow it)")}>{(id) => <Input id={id} value={mtu} onChange={(e) => setMtu(e.target.value)} inputMode="numeric" />}</Field>
    </PlatformAction>
  );
}

function PortGroupDialog({ vc, host, net, pg, onClose }: { vc: string; host: string; net: Networking; pg?: PortGroup; onClose: () => void }) {
  const [name, setName] = useState(pg?.name ?? "");
  const [sw, setSw] = useState(pg?.vswitch ?? net.vswitches[0]?.name ?? "");
  const [vlan, setVlan] = useState(String(pg?.vlan ?? 0));
  const ok = NAME.test(name.trim()) && !!sw && /^\d+$/.test(vlan) && +vlan <= 4095 && (!!pg || !net.portgroups.some((p) => p.name === name.trim()));
  return (
    <PlatformAction
      scope="vsphere"
      onClose={onClose}
      size="md"
      title={pg ? tr("VLAN of {name}", { name: pg.name }) : tr("Add port group")}
      submitLabel={pg ? tr("Save") : tr("Add")}
      canSubmit={ok}
      done={pg ? tr("Port group updated") : tr("Port group added")}
      run={() => (pg ? vim.put(vc, `hosts/${enc(host)}/portgroups/${enc(pg.name)}`, { vlan: +vlan }) : vim.post(vc, `hosts/${enc(host)}/portgroups`, { name: name.trim(), vswitch: sw, vlan: +vlan }))}
    >
      {!pg && (
        <>
          <Field label={tr("Name")}>{(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} placeholder="VM Network 1612" />}</Field>
          <Field label={tr("Switch")}>{(id) => <Picker id={id} value={sw} onChange={setSw} options={net.vswitches.map((s) => ({ value: s.name, label: s.name, description: s.nics.join(", ") }))} />}</Field>
        </>
      )}
      <Field label={tr("VLAN ID")} hint={tr("0 for none, 4095 for all VLANs (guest tagging)")}>{(id) => <Input id={id} value={vlan} onChange={(e) => setVlan(e.target.value)} inputMode="numeric" />}</Field>
    </PlatformAction>
  );
}

function ServiceChecks({ all, chosen, onChange }: { all: string[]; chosen: string[]; onChange: (v: string[]) => void }) {
  return (
    <div className="grid grid-cols-2 gap-2 text-sm" role="group" aria-label={tr("Services")}>
      {all.map((s) => (
        <label key={s} className="flex items-center gap-2">
          <input type="checkbox" checked={chosen.includes(s)} onChange={(e) => onChange(e.target.checked ? [...chosen, s] : chosen.filter((x) => x !== s))} className="accent-[var(--color-cable)]" />
          {svc(s)}
        </label>
      ))}
    </div>
  );
}

function VmkDialog({ vc, host, net, nic, onClose }: { vc: string; host: string; net: Networking; nic?: Vmk; onClose: () => void }) {
  const stdPgs = net.portgroups.filter((p) => !net.vmknics.some((v) => v.portgroup === p.name) || p.name === nic?.portgroup);
  const [pg, setPg] = useState(nic?.portgroup ?? stdPgs[0]?.name ?? "");
  const [dhcp, setDhcp] = useState(nic?.dhcp ?? false);
  const [ip, setIp] = useState(nic?.dhcp ? "" : (nic?.ip ?? ""));
  const [mask, setMask] = useState(nic?.mask || "255.255.255.0");
  const [mtu, setMtu] = useState(String(nic?.mtu ?? 1500));
  const [services, setServices] = useState<string[]>([]);
  const ok = (nic || !!pg) && (dhcp || (IPV4.test(ip) && IPV4.test(mask))) && mtuOk(mtu);
  const ipBody = { dhcp, ip: dhcp ? "" : ip, mask: dhcp ? "" : mask };
  const mgmt = nic?.services.includes("management");
  return (
    <PlatformAction
      scope="vsphere"
      danger={mgmt}
      onClose={onClose}
      size="md"
      title={nic ? tr("IP settings of {device}", { device: nic.device }) : tr("Add VMkernel adapter")}
      description={mgmt ? tr("This adapter carries management traffic: a wrong address disconnects the host from vCenter.") : undefined}
      submitLabel={nic ? tr("Save") : tr("Add")}
      canSubmit={!!ok}
      done={nic ? tr("Adapter updated") : (r: unknown) => tr("{device} added", { device: (r as { device?: string })?.device ?? "" })}
      run={() => (nic ? vim.put(vc, `hosts/${enc(host)}/vmknics/${enc(nic.device)}`, { ip: ipBody, mtu: mtu ? +mtu : undefined }) : vim.post(vc, `hosts/${enc(host)}/vmknics`, { portgroup: pg, ip: ipBody, mtu: mtu ? +mtu : undefined, services }))}
    >
      {!nic && <Field label={tr("Port group")} hint={tr("A standard port group no other adapter uses")}>{(id) => <Picker id={id} value={pg} onChange={setPg} options={stdPgs.map((p) => ({ value: p.name, label: p.name, description: `${p.vswitch} · VLAN ${p.vlan}` }))} />}</Field>}
      <Switch checked={dhcp} onChange={setDhcp} label={tr("Get the address from DHCP")} />
      {!dhcp && (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={tr("IPv4 address")}>{(id) => <Input id={id} value={ip} onChange={(e) => setIp(e.target.value)} placeholder="172.16.12.101" />}</Field>
          <Field label={tr("Subnet mask")}>{(id) => <Picker id={id} value={mask} onChange={setMask} options={(MASKS.includes(mask) ? MASKS : [mask, ...MASKS]).map((m) => ({ value: m, label: m }))} />}</Field>
        </div>
      )}
      <Field label={tr("MTU")}>{(id) => <Input id={id} value={mtu} onChange={(e) => setMtu(e.target.value)} inputMode="numeric" />}</Field>
      {!nic && <Field label={tr("Services")}>{() => <ServiceChecks all={net.services.filter((s) => s !== "management")} chosen={services} onChange={setServices} />}</Field>}
    </PlatformAction>
  );
}

function ServicesDialog({ vc, host, net, nic, onClose }: { vc: string; host: string; net: Networking; nic: Vmk; onClose: () => void }) {
  const [services, setServices] = useState(nic.services);
  const othersManage = net.vmknics.some((v) => v.device !== nic.device && v.services.includes("management"));
  const dropsMgmt = nic.services.includes("management") && !services.includes("management");
  return (
    <PlatformAction
      scope="vsphere"
      danger={dropsMgmt}
      onClose={onClose}
      size="md"
      title={tr("Services of {device}", { device: nic.device })}
      description={tr("Traffic types that use this adapter. Services with one adapter per host (vMotion, provisioning) move here from another adapter.")}
      submitLabel={tr("Save")}
      canSubmit={!(dropsMgmt && !othersManage)}
      done={tr("Services updated")}
      run={() => vim.put(vc, `hosts/${enc(host)}/vmknics/${enc(nic.device)}/services`, { services })}
    >
      <ServiceChecks all={net.services} chosen={services} onChange={setServices} />
      {dropsMgmt && !othersManage && <p className="text-sm text-led-red">{tr("No other adapter carries management traffic: the host would drop out of vCenter.")}</p>}
    </PlatformAction>
  );
}

// ------------------------------------------------------------------ storage

type Ds = { id: string; name: string; kind: string; capacity: number; free: number; accessible: boolean; vms: number };
type Adapter = { device: string; model: string; kind: string; status: string };
type Storage = { datastores: Ds[]; adapters: Adapter[] };
type Disk = { name: string; canonical_name: string; device_path: string; capacity: number; ssd: boolean };

export function StoragePanel({ vc, host }: { vc: string; host: string }) {
  const q = useQuery({ queryKey: ["vsphere", vc, "vim:host-storage", host], queryFn: () => vim.get<Storage>(vc, `hosts/${enc(host)}/storage`) });
  const [op, setOp] = useState<"vmfs" | "nfs" | "rescan" | Ds | null>(null);
  const cols: Column<Ds>[] = [
    { key: "name", header: tr("Datastore"), cell: (d) => <span className="font-medium">{d.name}</span>, value: (d) => d.name },
    { key: "kind", header: tr("Type"), width: "7rem", cell: (d) => d.kind, value: (d) => d.kind },
    { key: "used", header: tr("Used"), width: "14rem", cell: (d) => <Usage pct={d.capacity ? ((d.capacity - d.free) / d.capacity) * 100 : null} text={`${bytes(d.capacity - d.free)} / ${bytes(d.capacity)}`} />, value: (d) => (d.capacity ? (d.capacity - d.free) / d.capacity : 0) },
    { key: "vms", header: tr("VMs"), width: "5rem", cell: (d) => d.vms, value: (d) => d.vms },
    { key: "ok", header: tr("Accessible"), width: "7rem", hideBelow: "md", cell: (d) => (d.accessible ? tr("Yes") : <Badge tone="warn">{tr("No")}</Badge>), value: (d) => (d.accessible ? 1 : 0) },
  ];
  const acols: Column<Adapter>[] = [
    { key: "dev", header: tr("Adapter"), width: "8rem", cell: (a) => <span className="font-mono text-xs">{a.device}</span>, value: (a) => a.device },
    { key: "model", header: tr("Model"), cell: (a) => <span className="truncate">{a.model}</span>, value: (a) => a.model },
    { key: "kind", header: tr("Type"), width: "10rem", cell: (a) => a.kind, value: (a) => a.kind },
    { key: "status", header: tr("Status"), width: "8rem", cell: (a) => a.status, value: (a) => a.status },
  ];
  return (
    <div className="space-y-6">
      <ErrorNotice error={q.error} />
      <Card
        title={tr("Datastores")}
        flush
        actions={
          <>
            <Button className="h-8 px-2.5" onClick={() => setOp("rescan")}><Icon name="refresh" />{tr("Rescan storage")}</Button>
            <Button className="h-8 px-2.5" onClick={() => setOp("vmfs")}><Icon name="plus" />{tr("New VMFS datastore")}</Button>
            <Button className="h-8 px-2.5" onClick={() => setOp("nfs")}><Icon name="plus" />{tr("Mount NFS")}</Button>
          </>
        }
      >
        <DataTable rows={q.data?.datastores} columns={cols} rowKey={(d) => d.id} loading={q.isPending} tableId="vs-host-datastores" noun={tr("datastores")} rowLabel={(d) => d.name} empty={tr("No datastores.")} rowActions={(d) => [d.kind.startsWith("NFS") && { label: tr("Unmount"), icon: "unplug", danger: true, disabled: d.vms > 0, onSelect: () => setOp(d) }]} />
      </Card>
      <Card title={tr("Storage adapters")} flush>
        <DataTable rows={q.data?.adapters} columns={acols} rowKey={(a) => a.device} loading={q.isPending} tableId="vs-host-adapters" noun={tr("adapters")} rowLabel={(a) => a.device} empty={tr("No storage adapters.")} />
      </Card>
      {op === "rescan" && (
        <PlatformAction scope="vsphere" onClose={() => setOp(null)} title={tr("Rescan storage?")} submitLabel={tr("Rescan")} done={tr("Storage rescanned")} run={() => vim.post(vc, `hosts/${enc(host)}/storage/rescan`)}>
          <p className="text-sm">{tr("The host looks for new disks on every adapter, then for new VMFS volumes. It can take a minute.")}</p>
        </PlatformAction>
      )}
      {op === "vmfs" && <VmfsDialog vc={vc} host={host} onClose={() => setOp(null)} />}
      {op === "nfs" && <NfsDialog vc={vc} host={host} onClose={() => setOp(null)} />}
      {op && typeof op === "object" && (
        <PlatformAction scope="vsphere" danger onClose={() => setOp(null)} title={tr("Unmount {name} from this host?", { name: op.name })} submitLabel={tr("Unmount")} done={tr("Datastore unmounted")} run={() => vim.del(vc, `hosts/${enc(host)}/datastores/${enc(op.id)}`)}>
          <p className="text-sm">{tr("The files stay on the NFS server; other hosts keep their mount.")}</p>
        </PlatformAction>
      )}
    </div>
  );
}

function VmfsDialog({ vc, host, onClose }: { vc: string; host: string; onClose: () => void }) {
  const disks = useQuery({ queryKey: ["vsphere", vc, "vim:free-disks", host], queryFn: () => vim.get<Disk[]>(vc, `hosts/${enc(host)}/storage/free-disks`) });
  const [path, setPath] = useState("");
  const [name, setName] = useState("");
  const [confirm, setConfirm] = useState("");
  const disk = (disks.data ?? []).find((d) => d.device_path === path);
  const ok = !!disk && /^[A-Za-z0-9 ._()-]{1,42}$/.test(name.trim()) && confirm === disk.canonical_name;
  return (
    <PlatformAction
      scope="vsphere"
      danger
      onClose={onClose}
      size="md"
      title={tr("New VMFS datastore")}
      description={tr("Formats the whole disk with VMFS 6. Anything on the disk is erased.")}
      submitLabel={tr("Create")}
      canSubmit={ok}
      done={tr("Datastore created")}
      run={() => vim.post(vc, `hosts/${enc(host)}/datastores/vmfs`, { device_path: path, name: name.trim() })}
    >
      <ErrorNotice error={disks.error} />
      <Field label={tr("Disk")}>{(id) => <Picker id={id} value={path} onChange={setPath} loading={disks.isPending} emptyText={tr("No free disks: rescan storage, or present a LUN to the host")} options={(disks.data ?? []).map((d) => ({ value: d.device_path, label: d.name || d.canonical_name, description: `${bytes(d.capacity)}${d.ssd ? " · SSD" : ""} · ${d.canonical_name}` }))} />}</Field>
      <Field label={tr("Datastore name")}>{(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} placeholder="sfo-w01-vmfs01" />}</Field>
      {disk && <Field label={tr("Type {name} to confirm", { name: disk.canonical_name })}>{(id) => <Input id={id} value={confirm} onChange={(e) => setConfirm(e.target.value)} className="font-mono" autoComplete="off" />}</Field>}
    </PlatformAction>
  );
}

function NfsDialog({ vc, host, onClose }: { vc: string; host: string; onClose: () => void }) {
  const [server, setServer] = useState("");
  const [path, setPath] = useState("");
  const [name, setName] = useState("");
  const [version, setVersion] = useState("3");
  const [ro, setRo] = useState(false);
  const ok = /^[A-Za-z0-9.-]{1,253}$/.test(server.trim()) && /^\/[A-Za-z0-9/_.-]*$/.test(path.trim()) && !path.includes("..") && /^[A-Za-z0-9 ._()-]{1,42}$/.test(name.trim());
  return (
    <PlatformAction
      scope="vsphere"
      onClose={onClose}
      size="md"
      title={tr("Mount an NFS datastore")}
      description={tr("The export must allow this host's VMkernel address (root access for read-write).")}
      submitLabel={tr("Mount")}
      canSubmit={ok}
      done={tr("Datastore mounted")}
      run={() => vim.post(vc, `hosts/${enc(host)}/datastores/nfs`, { server: server.trim(), path: path.trim(), name: name.trim(), version, read_only: ro })}
    >
      <Field label={tr("NFS server")}>{(id) => <Input id={id} value={server} onChange={(e) => setServer(e.target.value)} placeholder="nas01.rainpole.io" />}</Field>
      <Field label={tr("Export")}>{(id) => <Input id={id} value={path} onChange={(e) => setPath(e.target.value)} placeholder="/exports/vms" />}</Field>
      <Field label={tr("Datastore name")}>{(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} placeholder="nfs-vms01" />}</Field>
      <Field label={tr("NFS version")}>{(id) => <Picker id={id} value={version} onChange={setVersion} options={[{ value: "3", label: "NFS 3" }, { value: "4.1", label: "NFS 4.1" }]} />}</Field>
      <Switch checked={ro} onChange={setRo} label={tr("Read-only (ISO libraries)")} />
    </PlatformAction>
  );
}

// ------------------------------------------------------------------ datacenters and clusters

type Dc = { datacenter: string; name: string; vc: string };

function useDatacenters() {
  return useAcross<{ datacenter: string; name: string }>("vcenter/datacenter");
}

const ENTITY = /^[^/\\%<>&]{1,80}$/;

export function NewClusterDialog({ onClose }: { onClose: () => void }) {
  const dcs = useDatacenters();
  const label = (vc: string) => dcs.vcenters?.find((v) => v.id === vc)?.label ?? vc;
  const [key, setKey] = useState("");
  const [name, setName] = useState("");
  const [ha, setHa] = useState(true);
  const [drs, setDrs] = useState(true);
  const all = (dcs.rows ?? []) as Dc[];
  const dc = all.find((d) => `${d.vc}/${d.datacenter}` === key) ?? all[0];
  const ok = !!dc && ENTITY.test(name.trim());
  return (
    <PlatformAction scope="vsphere" onClose={onClose} size="md" title={tr("New cluster")} description={tr("An empty vSphere cluster. In VMware Cloud Foundation, create clusters in SDDC Manager instead (Clusters → Create cluster), so it manages them.")} submitLabel={tr("Create")} canSubmit={ok} done={tr("Cluster created")} run={() => vim.post(dc!.vc, `datacenters/${enc(dc!.datacenter)}/clusters`, { name: name.trim(), ha, drs })}>
      <Field label={tr("Datacenter")}>{(id) => <Picker id={id} value={dc ? `${dc.vc}/${dc.datacenter}` : ""} onChange={setKey} loading={dcs.loading} options={all.map((d) => ({ value: `${d.vc}/${d.datacenter}`, label: d.name, description: dcs.many ? label(d.vc) : undefined }))} />}</Field>
      <Field label={tr("Name")}>{(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} placeholder="sfo-w01-cl03" />}</Field>
      <Switch checked={ha} onChange={setHa} label={tr("vSphere HA")} />
      <Switch checked={drs} onChange={setDrs} label={tr("DRS")} />
    </PlatformAction>
  );
}

/** The datacenters of every vCenter: new, and delete when empty. */
export function DatacentersDialog({ onClose }: { onClose: () => void }) {
  const dcs = useDatacenters();
  const label = (vc: string) => dcs.vcenters?.find((v) => v.id === vc)?.label ?? vc;
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<Dc | null>(null);
  const busy = adding || !!removing;
  return (
    <>
      <Dialog open={!busy} onClose={() => !busy && onClose()} size="md" title={tr("Datacenters")} footer={<><Button onClick={() => setAdding(true)}><Icon name="plus" />{tr("New datacenter")}</Button><Button onClick={onClose}>{tr("Close")}</Button></>}>
        <ErrorNotice error={dcs.error} />
        <ul className="divide-y divide-line rounded-md border border-line text-sm">
          {((dcs.rows ?? []) as Dc[]).map((d) => (
            <li key={`${d.vc}/${d.datacenter}`} className="flex items-center gap-3 px-3 py-2">
              <span className="min-w-0 flex-1 truncate font-medium">{d.name}</span>
              {dcs.many && <span className="text-muted">{label(d.vc)}</span>}
              <span className="font-mono text-xs text-muted">{d.datacenter}</span>
              <Button className="h-8 px-2.5" variant="ghost" onClick={() => setRemoving(d)} aria-label={tr("Delete {name}", { name: d.name })}>
                <Icon name="trash" />
              </Button>
            </li>
          ))}
        </ul>
      </Dialog>
      {adding && <NewDatacenterDialog vcenters={(dcs.vcenters ?? []).filter((v) => v.connected)} onClose={() => setAdding(false)} />}
      {removing && <DeleteEntityDialog vc={removing.vc} kind="datacenter" id={removing.datacenter} name={removing.name} onClose={() => setRemoving(null)} />}
    </>
  );
}

function NewDatacenterDialog({ vcenters, onClose }: { vcenters: { id: string; label: string }[]; onClose: () => void }) {
  const [vc, setVc] = useState(vcenters[0]?.id ?? "");
  const [name, setName] = useState("");
  return (
    <PlatformAction scope="vsphere" onClose={onClose} title={tr("New datacenter")} submitLabel={tr("Create")} canSubmit={!!vc && ENTITY.test(name.trim())} done={tr("Datacenter created")} run={() => vim.post(vc, "datacenters", { name: name.trim() })}>
      {vcenters.length > 1 && <Field label={tr("vCenter Server")}>{(id) => <Picker id={id} value={vc} onChange={setVc} options={vcenters.map((v) => ({ value: v.id, label: v.label }))} />}</Field>}
      <Field label={tr("Name")}>{(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} placeholder="sfo-dc02" />}</Field>
    </PlatformAction>
  );
}

export function DeleteEntityDialog({ vc, kind, id, name, onClose }: { vc: string; kind: "cluster" | "datacenter"; id: string; name: string; onClose: () => void }) {
  const [typed, setTyped] = useState("");
  return (
    <PlatformAction
      scope="vsphere"
      danger
      onClose={onClose}
      title={kind === "cluster" ? tr("Delete cluster {name}?", { name }) : tr("Delete datacenter {name}?", { name })}
      submitLabel={tr("Delete")}
      canSubmit={typed === name}
      done={tr("Deleted")}
      run={async () => {
        const r = await vim.del<{ task: string }>(vc, kind === "cluster" ? `clusters/${enc(id)}` : `datacenters/${enc(id)}`);
        await waitTask(vc, r);
        return r;
      }}
    >
      <p className="text-sm">{kind === "cluster" ? tr("Only an empty cluster (no hosts) can be deleted.") : tr("Only an empty datacenter (no hosts or clusters) can be deleted.")}</p>
      <Field label={tr("Type {name} to confirm", { name })}>{(fid) => <Input id={fid} value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />}</Field>
    </PlatformAction>
  );
}
