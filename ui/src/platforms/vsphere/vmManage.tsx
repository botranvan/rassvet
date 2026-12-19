/**
 * Virtual machine management dialogs (vSphere Automation REST, 7.0 U2+): clone
 * (`POST vcenter/vm?action=clone`), migrate (`POST vcenter/vm/{vm}?action=relocate`), save as a
 * template in a content library (`POST vcenter/vm-template/library-items`), and hardware:
 * disks, network adapters and CD/DVD drives (`vcenter/vm/{vm}/hardware/*`).
 */
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Picker } from "@/components/Picker";
import { Badge, Button, Card, Detail, Field, Input, StatusDot, Switch } from "@/components/ui";
import { tr } from "@/lib/i18n";
import { PlatformAction } from "../vcf/common";
import { type Cluster, type Datastore, type Folder, type Host, type Network, type StoragePolicy, type ToolsInfo, type VmStoragePolicy, bytes, useLibraryItems, useTagging, useVs, vs } from "./api";
import type { VmRef } from "./vmActions";

const enc = encodeURIComponent;
const GiB = 1024 ** 3;

function useNetworks(vc: string) {
  const networks = useVs<Network[]>(vc, "vcenter/network");
  const backing = (id: string) => ({ type: networks.data?.find((n) => n.network === id)?.type ?? "STANDARD_PORTGROUP", network: id });
  return { networks, backing };
}

function ClusterPicker({ vc, value, onChange, optional }: { vc: string; value: string; onChange: (v: string) => void; optional?: boolean }) {
  const clusters = useVs<Cluster[]>(vc, "vcenter/cluster");
  return (
    <Field label={tr("Cluster")} hint={tr("DRS picks the host in the cluster.")}>
      {(id) => (
        <Picker
          id={id}
          value={value}
          onChange={onChange}
          loading={clusters.isPending}
          options={[...(optional ? [{ value: "", label: tr("Keep the current one") }] : []), ...(clusters.data ?? []).map((c) => ({ value: c.cluster, label: c.name, icon: "layers" }))]}
        />
      )}
    </Field>
  );
}

function DatastorePicker({ vc, value, onChange, optional }: { vc: string; value: string; onChange: (v: string) => void; optional?: boolean }) {
  const datastores = useVs<Datastore[]>(vc, "vcenter/datastore");
  return (
    <Field label={tr("Datastore")}>
      {(id) => (
        <Picker
          id={id}
          value={value}
          onChange={onChange}
          loading={datastores.isPending}
          options={[
            ...(optional ? [{ value: "", label: tr("Keep the current one") }] : []),
            ...(datastores.data ?? []).map((d) => ({
              value: d.datastore,
              label: d.name,
              icon: "hard-drive",
              description: tr("{free} free of {total} · {type}", { free: bytes(d.free_space), total: bytes(d.capacity), type: d.type ?? "" }),
            })),
          ]}
        />
      )}
    </Field>
  );
}

function FolderPicker({ vc, value, onChange, optional }: { vc: string; value: string; onChange: (v: string) => void; optional?: boolean }) {
  const folders = useVs<Folder[]>(vc, "vcenter/folder?type=VIRTUAL_MACHINE");
  return (
    <Field label={tr("Folder")}>
      {(id) => (
        <Picker
          id={id}
          value={value}
          onChange={onChange}
          loading={folders.isPending}
          options={[...(optional ? [{ value: "", label: tr("Keep the current one") }] : []), ...(folders.data ?? []).map((f) => ({ value: f.folder, label: f.name, icon: "folder" }))]}
        />
      )}
    </Field>
  );
}

/** Only the fields that are set (vCenter keeps the others). */
function placement(p: Record<string, string>) {
  return Object.fromEntries(Object.entries(p).filter(([, v]) => v));
}

// ------------------------------------------------------------------ Clone

export function CloneDialog({ vm, onClose }: { vm: VmRef; onClose: () => void }) {
  const [name, setName] = useState(`${vm.name}-clone`);
  const [cluster, setCluster] = useState("");
  const [folder, setFolder] = useState("");
  const [datastore, setDatastore] = useState("");
  const [powerOn, setPowerOn] = useState(false);
  const valid = name.trim().length > 0 && name.trim().length <= 80 && !!cluster && !!folder;
  return (
    <PlatformAction
      scope="vsphere"
      size="md"
      onClose={onClose}
      title={tr("Clone {name}", { name: vm.name })}
      description={tr("A full copy of the virtual machine: its configuration and disks.")}
      submitLabel={tr("Clone")}
      done={tr("{name} cloned", { name: vm.name })}
      canSubmit={valid}
      run={() => vs.post<string>(vm.vc, "vcenter/vm?action=clone", { source: vm.vm, name: name.trim(), placement: placement({ cluster, folder, datastore }), power_on: powerOn })}
    >
      <div className="space-y-4">
        <Field label={tr("Name")}>{(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoFocus />}</Field>
        <ClusterPicker vc={vm.vc} value={cluster} onChange={setCluster} />
        <FolderPicker vc={vm.vc} value={folder} onChange={setFolder} />
        <DatastorePicker vc={vm.vc} value={datastore} onChange={setDatastore} optional />
        <Switch checked={powerOn} onChange={setPowerOn} label={tr("Power on the clone")} />
      </div>
    </PlatformAction>
  );
}

// ------------------------------------------------------------------ Migrate

export function MigrateDialog({ vm, onClose }: { vm: VmRef; onClose: () => void }) {
  const [cluster, setCluster] = useState("");
  const [host, setHost] = useState("");
  const [datastore, setDatastore] = useState("");
  const [folder, setFolder] = useState("");
  const hosts = useVs<Host[]>(vm.vc, cluster ? `vcenter/host?clusters=${enc(cluster)}` : "vcenter/host");
  const valid = !!(cluster || host || datastore || folder);
  return (
    <PlatformAction
      scope="vsphere"
      size="md"
      onClose={onClose}
      title={tr("Migrate {name}", { name: vm.name })}
      description={tr("Move the virtual machine to another cluster or host (compute), another datastore (storage), or both. A running virtual machine moves with vMotion.")}
      submitLabel={tr("Migrate")}
      done={tr("{name} migrated", { name: vm.name })}
      canSubmit={valid}
      run={() => vs.post(vm.vc, `vcenter/vm/${enc(vm.vm)}?action=relocate`, { placement: placement({ cluster, host, datastore, folder }) })}
    >
      <div className="space-y-4">
        <ClusterPicker vc={vm.vc} value={cluster} onChange={(v) => (setCluster(v), setHost(""))} optional />
        <Field label={tr("Host")}>
          {(id) => (
            <Picker
              id={id}
              value={host}
              onChange={setHost}
              loading={hosts.isPending}
              options={[
                { value: "", label: cluster ? tr("Any host of the cluster (DRS)") : tr("Keep the current one") },
                ...(hosts.data ?? []).filter((h) => h.connection_state === "CONNECTED").map((h) => ({ value: h.host, label: h.name, icon: "server" })),
              ]}
            />
          )}
        </Field>
        <DatastorePicker vc={vm.vc} value={datastore} onChange={setDatastore} optional />
        <FolderPicker vc={vm.vc} value={folder} onChange={setFolder} optional />
      </div>
    </PlatformAction>
  );
}

// ------------------------------------------------------------------ Save as template

interface Library {
  id: string;
  name: string;
  type?: string;
}

function useLocalLibraries(vc: string) {
  return useQuery({
    queryKey: ["vsphere", vc, "libraries"],
    queryFn: async () => {
      const ids = await vs.get<string[]>(vc, "content/library");
      const libs = await Promise.all(ids.map((id) => vs.get<Library>(vc, `content/library/${enc(id)}`)));
      return libs.filter((l) => l.type === "LOCAL");
    },
  });
}

export function TemplateDialog({ vm, onClose }: { vm: VmRef; onClose: () => void }) {
  const libs = useLocalLibraries(vm.vc);
  const [library, setLibrary] = useState("");
  const [name, setName] = useState(`${vm.name}-template`);
  const [description, setDescription] = useState("");
  const lib = library || libs.data?.[0]?.id || "";
  const valid = !!lib && name.trim().length > 0 && name.trim().length <= 80;
  return (
    <PlatformAction
      scope="vsphere"
      size="md"
      onClose={onClose}
      title={tr("Save {name} as a template", { name: vm.name })}
      description={tr("A VM template in a local content library, from a copy of this virtual machine. New virtual machines can then start from it.")}
      submitLabel={tr("Save template")}
      done={tr("Template {name} saved", { name: name.trim() })}
      canSubmit={valid}
      run={() => vs.post<string>(vm.vc, "vcenter/vm-template/library-items", { source_vm: vm.vm, name: name.trim(), library: lib, description })}
    >
      <div className="space-y-4">
        <Field label={tr("Content library")} hint={libs.data && !libs.data.length ? tr("No local content library: create one on the Templates page.") : undefined}>
          {(id) => <Picker id={id} value={lib} onChange={setLibrary} loading={libs.isPending} options={(libs.data ?? []).map((l) => ({ value: l.id, label: l.name, icon: "archive" }))} />}
        </Field>
        <Field label={tr("Template name")}>{(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />}</Field>
        <Field label={tr("Description")}>{(id) => <Input id={id} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={1024} />}</Field>
      </div>
    </PlatformAction>
  );
}

// ------------------------------------------------------------------ Hardware

export function AddDiskDialog({ vm, onClose }: { vm: VmRef; onClose: () => void }) {
  const [size, setSize] = useState("20");
  const gib = Number(size);
  return (
    <PlatformAction
      scope="vsphere"
      onClose={onClose}
      title={tr("Add a disk to {name}", { name: vm.name })}
      description={tr("A new thin virtual disk on the virtual machine's datastore.")}
      submitLabel={tr("Add disk")}
      done={tr("Disk added to {name}", { name: vm.name })}
      canSubmit={gib >= 1 && gib <= 62 * 1024}
      run={() => vs.post(vm.vc, `vcenter/vm/${enc(vm.vm)}/hardware/disk`, { new_vmdk: { capacity: Math.round(gib * GiB) } })}
    >
      <Field label={tr("Size (GiB)")}>{(id) => <Input id={id} type="number" min={1} max={62 * 1024} value={size} onChange={(e) => setSize(e.target.value)} />}</Field>
    </PlatformAction>
  );
}

export function NicDialog({ vm, nic, current, onClose }: { vm: VmRef; nic?: string; current?: string; onClose: () => void }) {
  const { networks, backing } = useNetworks(vm.vc);
  const [network, setNetwork] = useState(current ?? "");
  const [connected, setConnected] = useState(true);
  const net = network || networks.data?.[0]?.network || "";
  return (
    <PlatformAction
      scope="vsphere"
      onClose={onClose}
      title={nic ? tr("Change the network of {name}", { name: vm.name }) : tr("Add a network adapter to {name}", { name: vm.name })}
      submitLabel={nic ? tr("Apply") : tr("Add network adapter")}
      done={nic ? tr("{name} changed", { name: vm.name }) : tr("Network adapter added to {name}", { name: vm.name })}
      canSubmit={!!net && net !== current}
      run={() =>
        nic
          ? vs.patch(vm.vc, `vcenter/vm/${enc(vm.vm)}/hardware/ethernet/${enc(nic)}`, { backing: backing(net) })
          : vs.post(vm.vc, `vcenter/vm/${enc(vm.vm)}/hardware/ethernet`, { type: "VMXNET3", backing: backing(net), start_connected: connected })
      }
    >
      <div className="space-y-4">
        <Field label={tr("Network")}>
          {(id) => <Picker id={id} value={net} onChange={setNetwork} loading={networks.isPending} options={(networks.data ?? []).map((n) => ({ value: n.network, label: n.name, icon: "network" }))} />}
        </Field>
        {!nic && <Switch checked={connected} onChange={setConnected} label={tr("Connect at power on")} />}
      </div>
    </PlatformAction>
  );
}

export function IsoDialog({ vm, onClose }: { vm: VmRef; onClose: () => void }) {
  const items = useLibraryItems(vm.vc);
  const isos = (items.data ?? []).filter((i) => i.type === "iso");
  const [iso, setIso] = useState("");
  const pick = iso || isos[0]?.id || "";
  return (
    <PlatformAction
      scope="vsphere"
      onClose={onClose}
      title={tr("Mount an ISO image on {name}", { name: vm.name })}
      description={tr("The ISO image from a content library goes in a new CD/DVD drive of the virtual machine.")}
      submitLabel={tr("Mount")}
      done={tr("ISO image mounted on {name}", { name: vm.name })}
      canSubmit={!!pick}
      run={() => vs.post(vm.vc, "vcenter/iso/image?action=mount", { library_item: pick, vm: vm.vm })}
    >
      <Field label={tr("ISO image")} hint={items.data && !isos.length ? tr("No ISO image in the content libraries.") : undefined}>
        {(id) => <Picker id={id} value={pick} onChange={setIso} loading={items.isPending} options={isos.map((i) => ({ value: i.id, label: i.name, icon: "disc-3" }))} />}
      </Field>
    </PlatformAction>
  );
}

/** A confirmed change of one device: remove, connect, disconnect. */
export type DeviceKind = "disk" | "ethernet" | "cdrom";
export type DeviceOp = { op: "remove" | "connect" | "disconnect"; kind: DeviceKind; id: string; label: string };

const KIND_LABEL: Record<DeviceKind, string> = { disk: "disk", ethernet: "network adapter", cdrom: "CD/DVD drive" };

export function DeviceDialog({ vm, op, onClose }: { vm: VmRef; op: DeviceOp; onClose: () => void }) {
  const path = `vcenter/vm/${enc(vm.vm)}/hardware/${op.kind}/${enc(op.id)}`;
  const remove = op.op === "remove";
  return (
    <PlatformAction
      scope="vsphere"
      danger={remove || op.op === "disconnect"}
      onClose={onClose}
      title={
        remove
          ? tr("Remove {device} from {name}?", { device: op.label, name: vm.name })
          : op.op === "connect"
            ? tr("Connect {device}?", { device: op.label })
            : tr("Disconnect {device}?", { device: op.label })
      }
      submitLabel={remove ? tr("Remove {kind}", { kind: tr(KIND_LABEL[op.kind]) }) : op.op === "connect" ? tr("Connect") : tr("Disconnect")}
      done={remove ? tr("{device} removed", { device: op.label }) : tr("{device} changed", { device: op.label })}
      run={() => (remove ? vs.del(vm.vc, path) : vs.post(vm.vc, `${path}?action=${op.op}`))}
    >
      <p className="text-sm">
        {remove
          ? op.kind === "disk"
            ? tr("The disk is detached from the virtual machine. Its VMDK file stays on the datastore.")
            : tr("The device is removed from the virtual machine's configuration.")
          : tr("Works while the virtual machine is powered on.")}
      </p>
    </PlatformAction>
  );
}

// ------------------------------------------------------------------ Tools, tags, storage policy

const TOOLS: Record<string, { label: string; status: "ok" | "warn" | "error" | "off" }> = {
  CURRENT: { label: "Current", status: "ok" },
  UNMANAGED: { label: "Guest managed", status: "ok" },
  SUPPORTED_OLD: { label: "Upgrade available", status: "warn" },
  SUPPORTED_NEW: { label: "Newer than the host", status: "ok" },
  TOO_OLD_UNSUPPORTED: { label: "Too old (unsupported)", status: "error" },
  TOO_NEW: { label: "Too new (unsupported)", status: "error" },
  BLACKLISTED: { label: "Known issue: upgrade", status: "error" },
  NOT_INSTALLED: { label: "Not installed", status: "off" },
};

/** VMware Tools status, with an upgrade action when the host has a newer version. */
export function ToolsCard({ vm, on }: { vm: VmRef; on: boolean }) {
  const tools = useVs<ToolsInfo>(vm.vc, `vcenter/vm/${enc(vm.vm)}/tools`, { poll: (t) => t?.run_state === "EXECUTING_SCRIPTS", retry: false });
  const [upgrading, setUpgrading] = useState(false);
  const t = tools.data;
  const s = TOOLS[t?.version_status ?? ""];
  const canUpgrade = on && t?.run_state === "RUNNING" && (t.version_status === "SUPPORTED_OLD" || t.version_status === "TOO_OLD_UNSUPPORTED" || t.version_status === "BLACKLISTED");
  return (
    <Card
      title={tr("VMware Tools")}
      actions={
        canUpgrade && (
          <Button onClick={() => setUpgrading(true)}>
            {tr("Upgrade")}
          </Button>
        )
      }
    >
      {t ? (
        <dl>
          <Detail label={tr("Version")}>
            <StatusDot status={s?.status ?? "off"} label={`${t.version ?? "—"} · ${tr(s?.label ?? t.version_status ?? "—")}`} />
          </Detail>
          <Detail label={tr("Running")}>{t.run_state === "RUNNING" ? tr("Yes") : tr("No")}</Detail>
          <Detail label={tr("Installed as")}>{t.install_type?.replace(/_/g, " ").toLowerCase() ?? "—"}</Detail>
        </dl>
      ) : (
        <p className="text-sm text-muted">{tools.isPending ? tr("Loading…") : tr("Not reported.")}</p>
      )}
      {upgrading && (
        <PlatformAction
          scope="vsphere"
          onClose={() => setUpgrading(false)}
          title={tr("Upgrade VMware Tools on {name}?", { name: vm.name })}
          submitLabel={tr("Upgrade")}
          done={tr("VMware Tools upgrade started on {name}", { name: vm.name })}
          run={() => vs.post(vm.vc, `vcenter/vm/${enc(vm.vm)}/tools?action=upgrade`, {})}
        >
          <p className="text-sm">{tr("Installs the version the ESXi host ships. Some guests restart to finish.")}</p>
        </PlatformAction>
      )}
    </Card>
  );
}

/** Tags attached to the VM, with attach / detach. */
export function TagsCard({ vm }: { vm: VmRef }) {
  const all = useTagging(vm.vc);
  const objectId = { type: "VirtualMachine", id: vm.vm };
  const attached = useQuery({
    queryKey: ["vsphere", vm.vc, "vm-tags", vm.vm],
    queryFn: () => vs.post<string[]>(vm.vc, "cis/tagging/tag-association?action=list-attached-tags", { object_id: objectId }),
  });
  const [attaching, setAttaching] = useState(false);
  const [detaching, setDetaching] = useState<{ id: string; name: string } | null>(null);
  const tags = all.data?.tags ?? [];
  const cat = (id: string) => all.data?.categories.find((c) => c.id === id)?.name ?? "";
  const mine = (attached.data ?? []).map((id) => tags.find((t) => t.id === id) ?? { id, name: id, category_id: "" });
  return (
    <Card
      title={tr("Tags")}
      actions={
        <Button onClick={() => setAttaching(true)} disabled={!tags.length}>
          {tr("Assign tag")}
        </Button>
      }
    >
      {attached.isPending ? (
        <p className="text-sm text-muted">{tr("Loading…")}</p>
      ) : mine.length ? (
        <div className="flex flex-wrap gap-2">
          {mine.map((t) => (
            <span key={t.id} className="inline-flex items-center gap-1">
              <Badge tone="accent">{cat(t.category_id) ? `${cat(t.category_id)}: ${t.name}` : t.name}</Badge>
              <button type="button" className="px-1 text-base leading-none text-muted hover:text-ink" aria-label={tr("Remove tag {name}", { name: t.name })} onClick={() => setDetaching({ id: t.id, name: t.name })}>
                ×
              </button>
            </span>
          ))}
        </div>
      ) : (
        <p className="text-sm text-muted">{tags.length ? tr("No tags.") : tr("No tags on this vCenter Server: create them on the Tags page.")}</p>
      )}
      {attaching && <AttachTag vm={vm} attached={attached.data ?? []} onClose={() => setAttaching(false)} />}
      {detaching && (
        <PlatformAction
          scope="vsphere"
          onClose={() => setDetaching(null)}
          title={tr("Remove tag {name} from {vm}?", { name: detaching.name, vm: vm.name })}
          submitLabel={tr("Remove tag")}
          done={tr("Tag {name} removed", { name: detaching.name })}
          run={() => vs.post(vm.vc, `cis/tagging/tag-association/${enc(detaching.id)}?action=detach`, { object_id: objectId })}
        />
      )}
    </Card>
  );
}

function AttachTag({ vm, attached, onClose }: { vm: VmRef; attached: string[]; onClose: () => void }) {
  const all = useTagging(vm.vc);
  const free = (all.data?.tags ?? []).filter((t) => !attached.includes(t.id));
  const [pick, setPick] = useState("");
  const tag = pick || free[0]?.id || "";
  const cat = (id: string) => all.data?.categories.find((c) => c.id === id);
  return (
    <PlatformAction
      scope="vsphere"
      onClose={onClose}
      title={tr("Assign a tag to {name}", { name: vm.name })}
      description={tr("In a category that allows one tag per object, the new tag replaces the old one.")}
      submitLabel={tr("Assign tag")}
      done={tr("Tag assigned to {name}", { name: vm.name })}
      canSubmit={!!tag}
      run={() => vs.post(vm.vc, `cis/tagging/tag-association/${enc(tag)}?action=attach`, { object_id: { type: "VirtualMachine", id: vm.vm } })}
    >
      <Field label={tr("Tag")}>
        {(id) => (
          <Picker
            id={id}
            value={tag}
            onChange={setPick}
            options={free.map((t) => ({ value: t.id, label: t.name, group: cat(t.category_id)?.name, icon: "tags" }))}
          />
        )}
      </Field>
    </PlatformAction>
  );
}

/** The VM home's storage policy (and each disk's), with a change action. */
export function StoragePolicyCard({ vm, diskLabels }: { vm: VmRef; diskLabels?: Record<string, string | undefined> }) {
  const current = useVs<VmStoragePolicy>(vm.vc, `vcenter/vm/${enc(vm.vm)}/storage/policy`, { retry: false });
  const policies = useVs<StoragePolicy[]>(vm.vc, "vcenter/storage/policies");
  const [changing, setChanging] = useState(false);
  const name = (id?: string) => (id ? (policies.data?.find((p) => p.policy === id)?.name ?? id) : tr("Datastore default"));
  const disks = Object.entries(current.data?.disks ?? {});
  return (
    <Card
      title={tr("Storage policy")}
      actions={
        <Button onClick={() => setChanging(true)} disabled={!policies.data?.length}>
          {tr("Change")}
        </Button>
      }
    >
      {current.data ? (
        <dl>
          <Detail label={tr("VM home")}>{name(current.data.vm_home)}</Detail>
          {disks.map(([k, p]) => (
            <Detail key={k} label={diskLabels?.[k] ?? tr("Disk {id}", { id: k })}>
              {name(p)}
            </Detail>
          ))}
        </dl>
      ) : (
        <p className="text-sm text-muted">{current.isPending ? tr("Loading…") : tr("Not reported.")}</p>
      )}
      {changing && <ChangePolicy vm={vm} current={current.data} policies={policies.data ?? []} onClose={() => setChanging(false)} />}
    </Card>
  );
}

function ChangePolicy({ vm, current, policies, onClose }: { vm: VmRef; current?: VmStoragePolicy; policies: StoragePolicy[]; onClose: () => void }) {
  const [policy, setPolicy] = useState(current?.vm_home ?? policies[0]?.policy ?? "");
  const [withDisks, setWithDisks] = useState(true);
  const disks = Object.keys(current?.disks ?? {});
  return (
    <PlatformAction
      scope="vsphere"
      onClose={onClose}
      title={tr("Change the storage policy of {name}", { name: vm.name })}
      description={tr("vCenter moves or reconfigures the VM's files to meet the policy's rules; this can take a while.")}
      submitLabel={tr("Apply")}
      done={tr("{name} changed", { name: vm.name })}
      canSubmit={!!policy}
      run={() =>
        vs.patch(vm.vc, `vcenter/vm/${enc(vm.vm)}/storage/policy`, {
          vm_home: { type: "USE_SPECIFIED_POLICY", policy },
          ...(withDisks && disks.length ? { disks: Object.fromEntries(disks.map((d) => [d, { type: "USE_SPECIFIED_POLICY", policy }])) } : {}),
        })
      }
    >
      <div className="space-y-4">
        <Field label={tr("Storage policy")}>
          {(id) => <Picker id={id} value={policy} onChange={setPolicy} options={policies.map((p) => ({ value: p.policy, label: p.name, description: p.description }))} />}
        </Field>
        {disks.length > 0 && <Switch checked={withDisks} onChange={setWithDisks} label={tr("Apply to all disks too")} />}
      </div>
    </PlatformAction>
  );
}

/** Virtual hardware (compatibility) upgrade to the newest version the host supports. */
export function HardwareUpgradeDialog({ vm, version, onClose }: { vm: VmRef; version?: string; onClose: () => void }) {
  return (
    <PlatformAction
      scope="vsphere"
      danger
      onClose={onClose}
      title={tr("Upgrade the compatibility of {name}?", { name: vm.name })}
      submitLabel={tr("Upgrade compatibility")}
      done={tr("{name} upgraded", { name: vm.name })}
      run={() => vs.post(vm.vc, `vcenter/vm/${enc(vm.vm)}/hardware?action=upgrade`, {})}
    >
      <p className="text-sm">
        {tr("Now {v}. The virtual hardware goes to the newest version the ESXi hosts support; it can't be downgraded and the virtual machine must be powered off. Upgrade VMware Tools first.", {
          v: version?.replace("VMX_", "") ?? "—",
        })}
      </p>
    </PlatformAction>
  );
}
