/**
 * VM devices and protection: virtual serial ports (vSphere Automation
 * `vcenter/vm/<vm>/hardware/serial`), USB 3 controllers, NVIDIA vGPUs, PCI passthrough
 * (`DirectPath.tsx`), Fault Tolerance
 * (vim25 through `/api/platform/vim/<vc>/vms/<vm>/...`), a console screenshot and capturing the VM
 * as an OVF package in a content library (`vcenter/ovf/library-item`).
 */
import { SecurityPanel } from "./VmSecurity";
import { VmPciSection, VmSriovSection } from "./DirectPath";
import { cloudHeaders } from "@/lib/api";
import { useQueries, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { type Column, DataTable } from "@/components/DataTable";
import { Dialog } from "@/components/Dialog";
import { Picker } from "@/components/Picker";
import { Badge, Button, Card, ErrorNotice, Field, Icon, Input, type Status, StatusDot, Switch, Textarea } from "@/components/ui";
import { tr } from "@/lib/i18n";
import { PlatformAction } from "../vcf/common";
import { useVs, vim, vs, waitTask } from "./api";

const enc = encodeURIComponent;

type Device = { key: number; label: string; kind: string };
type Devices = { fault_tolerance: string; usb: Device[]; vgpus: Device[]; gpu_profiles: string[] };
type Backing = { type: string; file?: string; host_device?: string; auto_detect?: boolean; pipe?: string; no_rx_loss?: boolean; network_location?: string; proxy?: string };
type Serial = { port: string; label: string; yield_on_poll: boolean; backing: Backing; state: string; start_connected: boolean; allow_guest_control: boolean };

const BACKINGS = [
  { value: "NETWORK_SERVER", label: "Network, VM listens (telnet://:port)" },
  { value: "NETWORK_CLIENT", label: "Network, VM connects out" },
  { value: "FILE", label: "File on a datastore" },
  { value: "PIPE_SERVER", label: "Named pipe, VM is the server" },
  { value: "PIPE_CLIENT", label: "Named pipe, VM is the client" },
  { value: "HOST_DEVICE", label: "Host serial device" },
];

const FT: Record<string, { status: Status; label: string }> = {
  notConfigured: { status: "off", label: "Off" },
  disabled: { status: "warn", label: "Suspended" },
  enabled: { status: "ok", label: "On" },
  needSecondary: { status: "warn", label: "Needs a secondary VM" },
  starting: { status: "warn", label: "Starting" },
  running: { status: "ok", label: "Protected" },
};

const URI = /^(telnet|telnets|tcp|tcp4|tcp6|ssl|tls|udp):\/\/[A-Za-z0-9.\-:[\]]*:\d{1,5}$/;
const DS_FILE = /^\[[^\]]+\] \S.*$/;

function backingText(b: Backing) {
  if (b.type.startsWith("NETWORK")) return b.network_location || "—";
  if (b.type === "FILE") return b.file || "—";
  if (b.type.startsWith("PIPE")) return b.pipe || "—";
  return b.auto_detect ? tr("Automatic") : b.host_device || "—";
}

export function DevicesPanel({ vc, vm, name, powered }: { vc: string; vm: string; name: string; powered: boolean }) {
  const base = `vcenter/vm/${enc(vm)}/hardware/serial`;
  const list = useVs<{ port: string }[]>(vc, base);
  const ports = useQueries({
    queries: (list.data ?? []).map((p) => ({ queryKey: ["vsphere", vc, `${base}/${p.port}`], queryFn: () => vs.get<Omit<Serial, "port">>(vc, `${base}/${enc(p.port)}`) })),
  });
  const serials: Serial[] = (list.data ?? []).flatMap((p, i) => (ports[i]?.data ? [{ ...ports[i].data!, port: p.port }] : []));
  const dev = useQuery({ queryKey: ["vsphere", vc, "vim:devices", vm], queryFn: () => vim.get<Devices>(vc, `vms/${enc(vm)}/devices`), retry: false });
  const [op, setOp] = useState<"serial" | "usb" | "vgpu" | "ft-on" | "ft-off" | { edit: Serial } | { remove: Serial } | { connect: Serial } | { removeDev: Device } | null>(null);
  const d = dev.data;
  const ft = d ? (FT[d.fault_tolerance] ?? { status: "off" as Status, label: d.fault_tolerance }) : null;
  const ftOn = !!d && d.fault_tolerance !== "notConfigured" && d.fault_tolerance !== "";
  const cols: Column<Serial>[] = [
    { key: "label", header: tr("Port"), width: "10rem", cell: (s) => <span className="font-medium">{s.label}</span>, value: (s) => s.label },
    { key: "type", header: tr("Connected to"), cell: (s) => <span className="truncate">{tr(BACKINGS.find((b) => b.value === s.backing.type)?.label ?? s.backing.type)} · {backingText(s.backing)}</span>, value: (s) => s.backing.type },
    { key: "state", header: tr("State"), width: "10rem", cell: (s) => <StatusDot status={s.state === "CONNECTED" ? "ok" : "off"} label={s.state === "CONNECTED" ? tr("Connected") : tr("Not connected")} />, value: (s) => s.state },
  ];
  const devCols: Column<Device>[] = [
    { key: "label", header: tr("Device"), cell: (x) => <span className="font-medium">{x.label || x.key}</span>, value: (x) => x.label },
    { key: "kind", header: tr("Type"), width: "14rem", cell: (x) => (x.kind === "usb3" ? tr("USB 3 controller") : x.kind === "usb2" ? tr("USB 2 controller") : <Badge>{x.kind}</Badge>), value: (x) => x.kind },
  ];
  return (
    <div className="space-y-6">
      <SecurityPanel vc={vc} vm={vm} name={name} powered={powered} />
      <Card
        title={tr("Fault Tolerance")}
        actions={
          d &&
          (ftOn ? (
            <Button className="h-8 px-2.5" onClick={() => setOp("ft-off")}>
              {tr("Turn off")}
            </Button>
          ) : (
            <Button className="h-8 px-2.5" onClick={() => setOp("ft-on")}>
              <Icon name="shield" />
              {tr("Turn on")}
            </Button>
          ))
        }
      >
        <ErrorNotice error={dev.error} />
        {ft && <StatusDot status={ft.status} label={tr(ft.label)} />}
        <p className="mt-2 text-sm text-muted">{tr("A secondary VM on another host runs in lockstep and takes over without downtime if this host fails.")}</p>
      </Card>
      <section>
        <h2 className="mb-2 text-sm font-semibold">{tr("Serial ports")}</h2>
        <ErrorNotice error={list.error} className="mb-2" />
        <DataTable
          rows={serials}
          columns={cols}
          rowKey={(s) => s.port}
          tableId="vs-vm-serial"
          noun={tr("serial ports")}
          rowLabel={(s) => s.label}
          loading={list.isPending}
          empty={tr("No serial ports.")}
          onRefresh={() => list.refetch()}
          refreshing={list.isFetching}
          toolbar={
            <Button disabled={powered} title={powered ? tr("Power off the virtual machine first") : undefined} onClick={() => setOp("serial")}>
              <Icon name="plus" />
              {tr("Add serial port")}
            </Button>
          }
          rowActions={(s) => [
            powered && { label: s.state === "CONNECTED" ? tr("Disconnect") : tr("Connect"), icon: "plug", onSelect: () => setOp({ connect: s }) },
            { label: tr("Edit"), icon: "pencil", disabled: powered ? tr("Power off the virtual machine first") : undefined, onSelect: () => setOp({ edit: s }) },
            "-",
            { label: tr("Remove"), icon: "trash", danger: true, disabled: powered ? tr("Power off the virtual machine first") : undefined, onSelect: () => setOp({ remove: s }) },
          ]}
        />
      </section>
      <section>
        <h2 className="mb-2 text-sm font-semibold">{tr("USB controllers and GPUs")}</h2>
        <DataTable
          rows={d ? [...d.usb, ...d.vgpus] : []}
          columns={devCols}
          rowKey={(x) => String(x.key)}
          tableId="vs-vm-usb-gpu"
          noun={tr("devices")}
          rowLabel={(x) => x.label}
          loading={dev.isPending}
          empty={tr("No USB controllers or vGPUs.")}
          onRefresh={() => dev.refetch()}
          refreshing={dev.isFetching}
          toolbar={
            <>
              <Button disabled={!d || d.usb.some((u) => u.kind === "usb3")} onClick={() => setOp("usb")}>
                <Icon name="plus" />
                {tr("Add USB 3 controller")}
              </Button>
              <Button disabled={!d || powered || d.gpu_profiles.length === 0} title={d && d.gpu_profiles.length === 0 ? tr("The host has no vGPU profiles") : powered ? tr("Power off the virtual machine first") : undefined} onClick={() => setOp("vgpu")}>
                <Icon name="plus" />
                {tr("Add vGPU")}
              </Button>
            </>
          }
          rowActions={(x) => [{ label: tr("Remove"), icon: "trash", danger: true, onSelect: () => setOp({ removeDev: x }) }]}
        />
      </section>
      <VmPciSection vc={vc} vm={vm} name={name} powered={powered} />
      <VmSriovSection vc={vc} vm={vm} name={name} powered={powered} />
      {(op === "serial" || (op && typeof op === "object" && "edit" in op)) && <SerialDialog vc={vc} base={base} port={op === "serial" ? undefined : op.edit} onClose={() => setOp(null)} />}
      {op && typeof op === "object" && "remove" in op && (
        <PlatformAction scope="vsphere" danger onClose={() => setOp(null)} title={tr("Remove {name}", { name: op.remove.label })} submitLabel={tr("Remove")} done={tr("Serial port removed")} run={() => vs.del(vc, `${base}/${enc(op.remove.port)}`)}>
          <p className="text-sm">{tr("The guest loses this serial port.")}</p>
        </PlatformAction>
      )}
      {op && typeof op === "object" && "connect" in op && (
        <PlatformAction
          scope="vsphere"
          onClose={() => setOp(null)}
          title={op.connect.state === "CONNECTED" ? tr("Disconnect {name}", { name: op.connect.label }) : tr("Connect {name}", { name: op.connect.label })}
          submitLabel={op.connect.state === "CONNECTED" ? tr("Disconnect") : tr("Connect")}
          done={tr("Serial port updated")}
          run={() => vs.post(vc, `${base}/${enc(op.connect.port)}?action=${op.connect.state === "CONNECTED" ? "disconnect" : "connect"}`)}
        >
          <p className="text-sm">{backingText(op.connect.backing)}</p>
        </PlatformAction>
      )}
      {op === "usb" && (
        <PlatformAction scope="vsphere" onClose={() => setOp(null)} title={tr("Add a USB 3 controller to {name}", { name })} submitLabel={tr("Add")} done={tr("USB controller added")} run={async () => { const r = await vim.post<{ task: string }>(vc, `vms/${enc(vm)}/devices/usb`); await waitTask(vc, r); return r; }}>
          <p className="text-sm">{tr("USB devices are then connected from the remote console. Devices don't connect on their own.")}</p>
        </PlatformAction>
      )}
      {op === "vgpu" && d && <VgpuDialog vc={vc} vm={vm} name={name} profiles={d.gpu_profiles} onClose={() => setOp(null)} />}
      {op && typeof op === "object" && "removeDev" in op && (
        <PlatformAction scope="vsphere" danger onClose={() => setOp(null)} title={tr("Remove {name}", { name: op.removeDev.label || String(op.removeDev.key) })} submitLabel={tr("Remove")} done={tr("Device removed")} run={async () => { const r = await vim.del<{ task: string }>(vc, `vms/${enc(vm)}/devices/${op.removeDev.key}`); await waitTask(vc, r); return r; }}>
          <p className="text-sm">{op.removeDev.kind.startsWith("usb") ? tr("Connected USB devices are disconnected from the guest.") : tr("vGPUs can only be removed while the virtual machine is powered off.")}</p>
        </PlatformAction>
      )}
      {op === "ft-on" && (
        <PlatformAction scope="vsphere" size="md" onClose={() => setOp(null)} title={tr("Turn on Fault Tolerance for {name}", { name })} submitLabel={tr("Turn on")} done={tr("Fault Tolerance turned on")} run={async () => { const r = await vim.post<{ task: string }>(vc, `vms/${enc(vm)}/fault-tolerance`); await waitTask(vc, r, 900_000); return r; }}>
          <p className="text-sm">{tr("vCenter creates a secondary VM on another host and keeps it in step. The cluster needs vSphere HA and an FT logging network on each host; the VM can have at most 8 vCPUs and no snapshots.")}</p>
        </PlatformAction>
      )}
      {op === "ft-off" && (
        <PlatformAction scope="vsphere" danger onClose={() => setOp(null)} title={tr("Turn off Fault Tolerance for {name}", { name })} submitLabel={tr("Turn off")} done={tr("Fault Tolerance turned off")} run={async () => { const r = await vim.del<{ task: string }>(vc, `vms/${enc(vm)}/fault-tolerance`); await waitTask(vc, r, 600_000); return r; }}>
          <p className="text-sm">{tr("The secondary VM is deleted. The VM keeps running, without protection against a host failure.")}</p>
        </PlatformAction>
      )}
    </div>
  );
}

function SerialDialog({ vc, base, port, onClose }: { vc: string; base: string; port?: Serial; onClose: () => void }) {
  const [type, setType] = useState(port?.backing.type ?? "NETWORK_SERVER");
  const [target, setTarget] = useState(port ? (port.backing.network_location ?? port.backing.file ?? port.backing.pipe ?? port.backing.host_device ?? "") : "telnet://:2001");
  const [proxy, setProxy] = useState(port?.backing.proxy ?? "");
  const [startConnected, setStartConnected] = useState(port?.start_connected ?? true);
  const [yieldPoll, setYieldPoll] = useState(port?.yield_on_poll ?? true);
  const net = type.startsWith("NETWORK");
  const pipe = type.startsWith("PIPE");
  const t = target.trim();
  const ok = net ? URI.test(t) && (!proxy || URI.test(proxy.trim())) : type === "FILE" ? DS_FILE.test(t) && t.length <= 255 : pipe ? /^[\w.\\/:-]{1,128}$/.test(t) : !t || /^\/dev\/[\w.-]{1,64}$/.test(t);
  const backing: Backing = net ? { type, network_location: t, ...(proxy.trim() ? { proxy: proxy.trim() } : {}) } : type === "FILE" ? { type, file: t } : pipe ? { type, pipe: t, no_rx_loss: false } : { type, ...(t ? { host_device: t } : {}) };
  const body = { backing, start_connected: startConnected, yield_on_poll: yieldPoll };
  return (
    <PlatformAction
      scope="vsphere"
      size="md"
      onClose={onClose}
      title={port ? tr("Edit {name}", { name: port.label }) : tr("Add a serial port")}
      submitLabel={port ? tr("Save") : tr("Add")}
      canSubmit={ok}
      done={port ? tr("Serial port saved") : tr("Serial port added")}
      run={() => (port ? vs.patch(vc, `${base}/${enc(port.port)}`, body) : vs.post(vc, base, body))}
    >
      <Field label={tr("Connected to")}>{(id) => <Picker id={id} value={type} onChange={(v) => { setType(v); setTarget(v.startsWith("NETWORK") ? "telnet://:2001" : ""); }} options={BACKINGS.map((b) => ({ value: b.value, label: tr(b.label) }))} />}</Field>
      <Field
        label={net ? tr("Address") : type === "FILE" ? tr("File") : pipe ? tr("Pipe name") : tr("Host device (optional)")}
        hint={net ? tr("For example telnet://:2001 (VM listens) or tcp://10.0.0.5:9000 (VM connects).") : type === "FILE" ? tr("Datastore path, e.g. [ds-01] web-01/serial.log") : type === "HOST_DEVICE" ? tr("e.g. /dev/char/serial/uart0; empty picks one automatically.") : undefined}
      >
        {(id) => <Input id={id} value={target} onChange={(e) => setTarget(e.target.value)} />}
      </Field>
      {net && <Field label={tr("Virtual serial port concentrator (optional)")} hint={tr("e.g. telnets://vspc.example.com:13370")}>{(id) => <Input id={id} value={proxy} onChange={(e) => setProxy(e.target.value)} />}</Field>}
      <Switch checked={startConnected} onChange={setStartConnected} label={tr("Connect at power on")} />
      <Switch checked={yieldPoll} onChange={setYieldPoll} label={tr("Yield CPU on poll")} />
    </PlatformAction>
  );
}

function VgpuDialog({ vc, vm, name, profiles, onClose }: { vc: string; vm: string; name: string; profiles: string[]; onClose: () => void }) {
  const [profile, setProfile] = useState(profiles[0] ?? "");
  return (
    <PlatformAction
      scope="vsphere"
      onClose={onClose}
      title={tr("Add a vGPU to {name}", { name })}
      submitLabel={tr("Add")}
      canSubmit={!!profile}
      done={tr("vGPU added")}
      run={async () => {
        const r = await vim.post<{ task: string }>(vc, `vms/${enc(vm)}/devices/vgpu`, { profile });
        await waitTask(vc, r);
        return r;
      }}
    >
      <Field label={tr("Profile")} hint={tr("Profiles of the GPUs on the VM's host.")}>{(id) => <Picker id={id} value={profile} onChange={setProfile} options={profiles.map((p) => ({ value: p, label: p }))} />}</Field>
      <p className="text-xs text-muted">{tr("All of the VM's memory is reserved, as vGPUs need. The guest needs the NVIDIA driver.")}</p>
    </PlatformAction>
  );
}

/** A PNG of the VM's console, taken by vCenter. */
export function ScreenshotDialog({ vc, vm, name, onClose }: { vc: string; vm: string; name: string; onClose: () => void }) {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    let gone = false;
    setError(null);
    fetch(`/api/platform/vim/${enc(vc)}/vms/${enc(vm)}/screenshot`, { headers: { ...cloudHeaders(), "x-rassvet-csrf": "1" } })
      .then(async (r) => {
        if (!r.ok) throw new Error(((await r.json().catch(() => null)) as { error?: { message?: string } } | null)?.error?.message ?? r.statusText);
        return r.blob();
      })
      // A data: URL: the page's Content-Security-Policy allows those for images, not blob: URLs.
      .then((b) => new Promise<string>((ok, fail) => { const f = new FileReader(); f.onload = () => ok(String(f.result)); f.onerror = () => fail(f.error); f.readAsDataURL(b); }))
      .then((u) => !gone && setUrl(u))
      .catch((e) => !gone && setError(e));
    return () => {
      gone = true;
    };
  }, [vc, vm, n]);
  return (
    <Dialog
      open
      onClose={onClose}
      title={tr("Console of {name}", { name })}
      size="lg"
      footer={
        <>
          {url && (
            <a className="mr-auto text-sm text-cable hover:underline" href={url} download={`${name}.png`}>
              {tr("Download PNG")}
            </a>
          )}
          <Button onClick={() => (setUrl(null), setN(n + 1))}>
            <Icon name="refresh" />
            {tr("Take again")}
          </Button>
        </>
      }
    >
      <ErrorNotice error={error} />
      {!url && !error && <p className="text-sm text-muted">{tr("Taking a screenshot…")}</p>}
      {url && <img src={url} alt={tr("Console of {name}", { name })} className="w-full rounded-md border border-line" />}
    </Dialog>
  );
}

/** Captures the VM as an OVF package in a local content library. */
export function ExportOvfDialog({ vc, vm, name, onClose }: { vc: string; vm: string; name: string; onClose: () => void }) {
  const libs = useVs<string[]>(vc, "content/library");
  const details = useQueries({ queries: (libs.data ?? []).map((id) => ({ queryKey: ["vsphere", vc, `content/library/${id}`], queryFn: () => vs.get<{ id: string; name: string; type: string }>(vc, `content/library/${enc(id)}`) })) });
  const local = details.flatMap((q) => (q.data && q.data.type === "LOCAL" ? [q.data] : []));
  const [lib, setLib] = useState("");
  const [item, setItem] = useState(`${name}-ovf`);
  const [desc, setDesc] = useState("");
  const nameOk = /^[^\s<>&"][^<>&"]{0,79}$/.test(item) && item.trim() === item;
  return (
    <PlatformAction
      scope="vsphere"
      size="md"
      onClose={onClose}
      title={tr("Export {name} as OVF", { name })}
      submitLabel={tr("Export")}
      canSubmit={!!lib && nameOk && desc.length <= 500}
      done={tr("OVF package saved in the library")}
      run={async () => {
        const r = await vs.post<{ succeeded: boolean; ovf_library_item_id?: string; error?: { errors?: { message?: { default_message?: string } }[] } }>(vc, "vcenter/ovf/library-item", {
          source: { type: "VirtualMachine", id: vm },
          target: { library_id: lib },
          create_spec: { name: item, ...(desc ? { description: desc } : {}) },
        });
        if (!r.succeeded) throw new Error(r.error?.errors?.map((e) => e.message?.default_message).filter(Boolean).join(" ") || tr("vCenter could not export the VM."));
        return r;
      }}
    >
      <ErrorNotice error={libs.error} />
      <Field label={tr("Content library")} hint={tr("Local libraries of this vCenter.")}>{(id) => <Picker id={id} value={lib} onChange={setLib} options={local.map((l) => ({ value: l.id, label: l.name }))} loading={libs.isPending} emptyText={tr("No local content libraries.")} />}</Field>
      <Field label={tr("Item name")}>{(id) => <Input id={id} value={item} maxLength={80} onChange={(e) => setItem(e.target.value)} />}</Field>
      <Field label={tr("Description (optional)")}>{(id) => <Textarea id={id} rows={2} value={desc} maxLength={500} onChange={(e) => setDesc(e.target.value)} />}</Field>
      <p className="text-xs text-muted">{tr("The package can be downloaded from the library or deployed again. A powered-on VM is exported as it is on disk; power it off for a consistent copy.")}</p>
    </PlatformAction>
  );
}
