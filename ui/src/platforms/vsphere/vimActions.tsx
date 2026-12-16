/**
 * VM operations through vim25 (server routes `/api/platform/vim/...`): snapshots (take,
 * revert, delete, delete all), rename, disk extend, move to folder, and the VM's events. Each change starts a vCenter task
 * that the dialog follows until it ends.
 */
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { ActionMenu } from "@/components/Menu";
import { Badge, Button, Card, ErrorNotice, Field, Icon, Input, Switch } from "@/components/ui";
import { fmtDate } from "@/lib/format";
import { tr } from "@/lib/i18n";
import { PlatformAction } from "../vcf/common";
import { Picker } from "@/components/Picker";
import { type FolderInfo, type Snapshot, type VcEvent, bytes, folderTree, vim, waitTask } from "./api";
import type { VmRef } from "./vmActions";

const enc = encodeURIComponent;
const GiB = 1024 ** 3;

/** `done` text, or a note that the task goes on in vCenter. */
const finished = (done: string) => (r: "done" | "running") => (r === "done" ? done : tr("Still running in vCenter: {what}", { what: done }));

function useSnapshots(vm: VmRef) {
  return useQuery({
    queryKey: ["vsphere", vm.vc, "snapshots", vm.vm],
    queryFn: () => vim.get<{ current: string | null; tree: Snapshot[] }>(vm.vc, `vms/${enc(vm.vm)}/snapshots`),
    retry: false,
  });
}

type Op = { kind: "take" } | { kind: "all" } | { kind: "revert" | "delete"; s: Snapshot };

export function SnapshotsPanel({ vm }: { vm: VmRef }) {
  const q = useSnapshots(vm);
  const [op, setOp] = useState<Op | null>(null);
  const rows: { s: Snapshot; depth: number }[] = [];
  const walk = (list: Snapshot[], depth: number) =>
    list.forEach((s) => {
      rows.push({ s, depth });
      walk(s.children, depth + 1);
    });
  walk(q.data?.tree ?? [], 0);
  const close = () => setOp(null);
  return (
    <Card
      flush
      actions={
        <>
          {rows.length > 0 && (
            <Button onClick={() => setOp({ kind: "all" })}>
              <Icon name="trash" />
              {tr("Delete all")}
            </Button>
          )}
          <Button variant="primary" onClick={() => setOp({ kind: "take" })} disabled={!!q.error}>
            <Icon name="camera" />
            {tr("Take snapshot")}
          </Button>
        </>
      }
    >
      {q.error ? (
        <div className="px-5 py-4">
          <ErrorNotice error={q.error} />
        </div>
      ) : q.isPending ? (
        <p className="px-5 py-4 text-sm text-muted">{tr("Loading…")}</p>
      ) : rows.length === 0 ? (
        <p className="px-5 py-4 text-sm text-muted">{tr("No snapshots. A snapshot keeps the disks (and optionally the memory) as they are now, to go back to later.")}</p>
      ) : (
        <ul className="divide-y divide-line text-sm">
          {rows.map(({ s, depth }) => (
            <li key={s.snapshot} className="flex items-center gap-3 px-5 py-3">
              <span className="flex min-w-0 flex-1 items-center gap-2" style={{ paddingLeft: `${Math.min(depth, 8) * 1.25}rem` }}>
                {depth > 0 && <span className="text-muted">└</span>}
                <Icon name="camera" className="text-muted" />
                <span className="min-w-0">
                  <span className="block truncate font-medium">{s.name}</span>
                  {s.description && <span className="block truncate text-xs text-muted">{s.description}</span>}
                </span>
                {q.data?.current === s.snapshot && <Badge tone="accent">{tr("You are here")}</Badge>}
              </span>
              <span className="hidden w-28 shrink-0 text-xs text-muted sm:block">
                {s.state === "poweredOn" ? tr("With memory") : s.state === "suspended" ? tr("Suspended") : tr("Powered off")}
                {s.quiesced ? ` · ${tr("quiesced")}` : ""}
              </span>
              <span className="hidden w-40 shrink-0 text-xs text-muted md:block">{fmtDate(s.create_time)}</span>
              <ActionMenu
                items={() => [
                  { label: tr("Revert to this snapshot"), icon: "undo", onSelect: () => setOp({ kind: "revert", s }) },
                  "-",
                  { label: tr("Delete snapshot"), icon: "trash", danger: true, onSelect: () => setOp({ kind: "delete", s }) },
                ]}
              />
            </li>
          ))}
        </ul>
      )}
      {op?.kind === "take" && <TakeSnapshot vm={vm} onClose={close} />}
      {op?.kind === "revert" && (
        <PlatformAction
          scope="vsphere"
          danger
          onClose={close}
          title={tr("Revert {vm} to {name}?", { vm: vm.name, name: op.s.name })}
          submitLabel={tr("Revert")}
          done={finished(tr("{name} reverted", { name: vm.name }))}
          run={async () => waitTask(vm.vc, await vim.post<{ task: string }>(vm.vc, `snapshots/${enc(op.s.snapshot)}/revert`))}
        >
          <p className="text-sm">
            {op.s.state === "poweredOn"
              ? tr("The virtual machine goes back to the snapshot, running with the memory it had. Changes since then are lost.")
              : tr("The virtual machine goes back to the snapshot, powered off. Changes since then are lost.")}
          </p>
        </PlatformAction>
      )}
      {op?.kind === "delete" && <DeleteSnapshot vm={vm} s={op.s} onClose={close} />}
      {op?.kind === "all" && (
        <PlatformAction
          scope="vsphere"
          danger
          onClose={close}
          title={tr("Delete all snapshots of {name}?", { name: vm.name })}
          submitLabel={tr("Delete all")}
          done={finished(tr("Snapshots of {name} deleted", { name: vm.name }))}
          run={async () => waitTask(vm.vc, await vim.del<{ task: string }>(vm.vc, `vms/${enc(vm.vm)}/snapshots`), 600_000)}
        >
          <p className="text-sm">{tr("The virtual machine keeps its current state; the snapshots' changes are merged into its disks. This can take a while for large snapshots.")}</p>
        </PlatformAction>
      )}
    </Card>
  );
}

function TakeSnapshot({ vm, onClose }: { vm: VmRef; onClose: () => void }) {
  const on = vm.power_state === "POWERED_ON";
  const [name, setName] = useState(`${vm.name} ${new Date().toISOString().slice(0, 16).replace("T", " ")}`);
  const [description, setDescription] = useState("");
  const [memory, setMemory] = useState(false);
  const [quiesce, setQuiesce] = useState(false);
  const valid = name.trim().length > 0 && name.trim().length <= 80;
  return (
    <PlatformAction
      scope="vsphere"
      onClose={onClose}
      title={tr("Take a snapshot of {name}", { name: vm.name })}
      description={tr("Snapshots are short-term restore points (before a patch or an upgrade), not backups: delete them when done, as they grow and slow the disks.")}
      submitLabel={tr("Take snapshot")}
      done={finished(tr("Snapshot of {name} taken", { name: vm.name }))}
      canSubmit={valid}
      run={async () =>
        waitTask(vm.vc, await vim.post<{ task: string }>(vm.vc, `vms/${enc(vm.vm)}/snapshots`, { name: name.trim(), description, memory: on && memory, quiesce: on && !memory && quiesce }))
      }
    >
      <div className="space-y-4">
        <Field label={tr("Name")}>{(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoFocus />}</Field>
        <Field label={tr("Description")}>{(id) => <Input id={id} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={1024} />}</Field>
        {on && (
          <>
            <Switch checked={memory} onChange={setMemory} label={tr("Include the memory")} hint={tr("Reverting then resumes the VM running, as it was. Takes longer and uses more space.")} />
            <Switch
              checked={quiesce && !memory}
              onChange={setQuiesce}
              disabled={memory}
              label={tr("Quiesce the guest file systems")}
              hint={tr("Flushes the guest's disk writes first (needs VMware Tools), for consistent application data.")}
            />
          </>
        )}
      </div>
    </PlatformAction>
  );
}

function DeleteSnapshot({ vm, s, onClose }: { vm: VmRef; s: Snapshot; onClose: () => void }) {
  const [children, setChildren] = useState(false);
  return (
    <PlatformAction
      scope="vsphere"
      danger
      onClose={onClose}
      title={tr("Delete snapshot {name}?", { name: s.name })}
      submitLabel={tr("Delete snapshot")}
      done={finished(tr("Snapshot {name} deleted", { name: s.name }))}
      run={async () => waitTask(vm.vc, await vim.del<{ task: string }>(vm.vc, `snapshots/${enc(s.snapshot)}${children ? "?children=true" : ""}`), 600_000)}
    >
      <div className="space-y-4">
        <p className="text-sm">{tr("The virtual machine doesn't change: the snapshot's data is merged into the next one (or the disks). You can no longer go back to it.")}</p>
        {s.children.length > 0 && <Switch checked={children} onChange={setChildren} label={tr("Also delete the snapshots taken after it ({n})", { n: s.children.length })} />}
      </div>
    </PlatformAction>
  );
}

export function RenameDialog({ vm, onClose }: { vm: VmRef; onClose: () => void }) {
  const [name, setName] = useState(vm.name);
  const valid = name.trim().length > 0 && name.trim().length <= 80 && name.trim() !== vm.name;
  return (
    <PlatformAction
      scope="vsphere"
      onClose={onClose}
      title={tr("Rename {name}", { name: vm.name })}
      description={tr("Changes the name in vCenter. The guest's host name and the VM's folder on the datastore keep their names.")}
      submitLabel={tr("Rename")}
      done={finished(tr("{name} renamed", { name: vm.name }))}
      canSubmit={valid}
      run={async () => waitTask(vm.vc, await vim.post<{ task: string }>(vm.vc, `vms/${enc(vm.vm)}/rename`, { name: name.trim() }))}
    >
      <Field label={tr("Name")}>{(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoFocus />}</Field>
    </PlatformAction>
  );
}

export function ExtendDiskDialog({ vm, disk, label, capacity, onClose }: { vm: VmRef; disk: string; label: string; capacity?: number; onClose: () => void }) {
  const now = (capacity ?? 0) / GiB;
  const [size, setSize] = useState(String(Math.ceil(now) + 10));
  const gib = Number(size);
  const valid = gib > now && gib <= 62 * 1024;
  return (
    <PlatformAction
      scope="vsphere"
      onClose={onClose}
      title={tr("Extend {disk} of {name}", { disk: label, name: vm.name })}
      description={tr("Disks can only grow, and not while the virtual machine has snapshots. Afterwards, extend the partition and file system inside the guest to use the space.")}
      submitLabel={tr("Extend disk")}
      done={finished(tr("{disk} extended", { disk: label }))}
      canSubmit={valid}
      run={async () => waitTask(vm.vc, await vim.post<{ task: string }>(vm.vc, `vms/${enc(vm.vm)}/disks/${enc(disk)}/extend`, { capacity: Math.round(gib * GiB) }))}
    >
      <Field label={tr("New size (GiB)")} hint={tr("Now {n}", { n: bytes(capacity) })}>
        {(id) => <Input id={id} type="number" min={Math.ceil(now) + 1} max={62 * 1024} value={size} onChange={(e) => setSize(e.target.value)} />}
      </Field>
    </PlatformAction>
  );
}

export function useFolders(vc: string | undefined) {
  return useQuery({ queryKey: ["vsphere", vc, "vim:folders"], queryFn: () => vim.get<FolderInfo[]>(vc!, "folders"), enabled: !!vc, retry: false });
}

/** VM folders of a vCenter as picker options in tree order, with their path. */
export function folderOptions(list: FolderInfo[] | undefined, skip?: string) {
  return folderTree(list ?? [])
    .filter((r) => r.f.folder !== skip)
    .map((r) => ({ value: r.f.folder, label: r.f.name, icon: "folder", description: r.depth ? r.path : undefined, keywords: r.path }));
}

export function MoveToFolderDialog({ vm, onClose }: { vm: VmRef; onClose: () => void }) {
  const folders = useFolders(vm.vc);
  const [folder, setFolder] = useState("");
  const target = folders.data?.find((f) => f.folder === folder);
  return (
    <PlatformAction
      scope="vsphere"
      onClose={onClose}
      title={tr("Move {name} to a folder", { name: vm.name })}
      description={tr("Folders only organize the inventory (and permissions set on them): the VM keeps running where it is.")}
      submitLabel={tr("Move")}
      done={finished(tr("{name} moved to {folder}", { name: vm.name, folder: target?.name ?? folder }))}
      canSubmit={!!folder}
      run={async () => waitTask(vm.vc, await vim.post<{ task: string }>(vm.vc, `folders/${enc(folder)}/move`, { vms: [vm.vm] }))}
    >
      <ErrorNotice error={folders.error} className="mb-3" />
      <Field label={tr("Folder")}>{(id) => <Picker id={id} value={folder} onChange={setFolder} loading={folders.isPending} options={folderOptions(folders.data)} />}</Field>
    </PlatformAction>
  );
}

/** The VM's newest vCenter events. */
/** Events of a VM (default) or another entity type vCenter keeps events for (`HostSystem`). */
export function EventsPanel({ vm, type = "VirtualMachine" }: { vm: Pick<VmRef, "vc" | "vm">; type?: string }) {
  const q = useQuery({
    queryKey: ["vsphere", vm.vc, "vim:events", type, vm.vm],
    queryFn: () => vim.get<VcEvent[]>(vm.vc, `events/${type}/${enc(vm.vm)}`),
    retry: false,
    refetchInterval: 30_000,
  });
  return (
    <Card flush title={tr("Events")} actions={<span className="text-xs text-muted">{tr("The newest {n}, as vCenter keeps them", { n: 200 })}</span>}>
      <ErrorNotice error={q.error} className="m-4" />
      {q.isPending && <p className="px-5 py-4 text-sm text-muted">{tr("Loading…")}</p>}
      {q.data?.length === 0 && <p className="px-5 py-4 text-sm text-muted">{tr("No events.")}</p>}
      <ul className="divide-y divide-line">
        {q.data?.map((e) => (
          <li key={e.key} className="grid gap-x-4 gap-y-0.5 px-5 py-2.5 text-sm sm:grid-cols-[11rem_minmax(0,1fr)]">
            <span className="text-xs text-muted sm:text-sm">{fmtDate(e.time)}</span>
            <span className="min-w-0">
              <span className={e.kind.includes("Error") || e.kind.includes("Failed") ? "text-led-red" : ""}>{e.message || e.kind}</span>
              {e.user && <span className="ml-2 text-xs text-muted">{e.user}</span>}
            </span>
          </li>
        ))}
      </ul>
    </Card>
  );
}
