/**
 * VM folders of every vCenter (vim25 through `/api/platform/vim/<vc>/folders`): the tree,
 * create, rename, and delete empty folders. VMs are moved into folders from the VM page.
 */
import { useState } from "react";
import { type Column, DataTable } from "@/components/DataTable";
import { Picker } from "@/components/Picker";
import { Badge, Button, ErrorNotice, Field, Icon, Input, PageHeader } from "@/components/ui";
import { tr } from "@/lib/i18n";
import { PlatformAction } from "../vcf/common";
import { type At, type FolderInfo, folderTree, useAcross, useVcenters, vim, waitTask } from "./api";
import { folderOptions, useFolders } from "./vimActions";
import { PermissionsDialog, type PermissionTarget } from "./Permissions";

const enc = encodeURIComponent;
type Row = { f: At<FolderInfo>; depth: number; path: string };

/** The datacenter's own VM folder: it can't be renamed or deleted. */
const isRoot = (f: FolderInfo) => !f.parent;
const nameOk = (n: string) => n.trim().length > 0 && n.trim().length <= 80 && !/[/\\%]/.test(n);

export default function Folders() {
  const list = useAcross<FolderInfo>("folders", { vim: true });
  const [creating, setCreating] = useState<{ vc?: string; parent?: string } | null>(null);
  const [renaming, setRenaming] = useState<At<FolderInfo> | null>(null);
  const [perm, setPerm] = useState<PermissionTarget | null>(null);
  const [deleting, setDeleting] = useState<At<FolderInfo> | null>(null);
  const label = (vc: string) => list.vcenters?.find((v) => v.id === vc)?.label ?? vc;
  // Tree order per vCenter, vCenters one after the other.
  const rows: Row[] | undefined = list.rows && [...new Set(list.rows.map((f) => f.vc))].flatMap((vc) => folderTree(list.rows!.filter((f) => f.vc === vc)));
  const columns: Column<Row>[] = [
    {
      key: "name",
      header: tr("Folder"),
      cell: (r) => (
        <span className="flex min-w-0 items-center gap-2" style={{ paddingLeft: `${r.depth * 1.25}rem` }}>
          <Icon name="folder" className="size-4 shrink-0 text-muted" />
          <span className="truncate font-medium" title={r.path}>
            {r.f.name}
          </span>
          {isRoot(r.f) && <Badge>{tr("Datacenter root")}</Badge>}
        </span>
      ),
      value: (r) => r.path,
    },
    { key: "vms", header: tr("Virtual machines"), width: "10rem", cell: (r) => r.f.vms, value: (r) => r.f.vms },
    { key: "folders", header: tr("Subfolders"), width: "8rem", hideBelow: "sm", cell: (r) => r.f.folders, value: (r) => r.f.folders },
    ...(list.many ? [{ key: "domain", header: tr("Workload domain"), hideBelow: "md" as const, cell: (r: Row) => label(r.f.vc), value: (r: Row) => label(r.f.vc) }] : []),
    { key: "id", header: tr("ID"), width: "9rem", hideBelow: "lg", mono: true, cell: (r) => r.f.folder, value: (r) => r.f.folder },
  ];
  const empty = (f: FolderInfo) => f.vms + f.folders + f.other === 0;
  return (
    <>
      <PageHeader
        title={tr("VM folders")}
        description={tr("Folders organize virtual machines in vCenter and carry permissions. Move a VM into a folder from its page.")}
        actions={
          <Button variant="primary" onClick={() => setCreating({})}>
            <Icon name="folder-plus" />
            {tr("Create folder")}
          </Button>
        }
      />
      <ErrorNotice error={list.error} className="mb-4" />
      <DataTable
        rows={rows}
        columns={columns}
        rowKey={(r) => `${r.f.vc}/${r.f.folder}`}
        loading={list.loading}
        tableId="vs-folders"
        noun={tr("folders")}
        rowLabel={(r) => r.path}
        empty={tr("No folders.")}
        onRefresh={list.refetch}
        refreshing={list.fetching}
        rowActions={(r) => [
          { label: tr("Create subfolder"), icon: "folder-plus", onSelect: () => setCreating({ vc: r.f.vc, parent: r.f.folder }) },
          { label: tr("Permissions"), icon: "shield", onSelect: () => setPerm({ vc: r.f.vc, type: "Folder", id: r.f.folder, name: r.path }) },
          ...(isRoot(r.f)
            ? []
            : [
                { label: tr("Rename"), icon: "pencil", onSelect: () => setRenaming(r.f) },
                { label: tr("Delete folder"), icon: "trash", danger: true, disabled: !empty(r.f) && tr("Only empty folders can be deleted"), onSelect: () => setDeleting(r.f) },
              ]),
        ]}
      />
      {creating && <CreateFolder initial={creating} onClose={() => setCreating(null)} />}
      {renaming && <RenameFolder f={renaming} onClose={() => setRenaming(null)} />}
      {perm && <PermissionsDialog target={perm} onClose={() => setPerm(null)} />}
      {deleting && (
        <PlatformAction
          scope="vsphere"
          danger
          onClose={() => setDeleting(null)}
          title={tr("Delete {name}?", { name: deleting.name })}
          submitLabel={tr("Delete folder")}
          done={tr("{name} deleted", { name: deleting.name })}
          run={async () => waitTask(deleting.vc, await vim.del<{ task: string }>(deleting.vc, `folders/${enc(deleting.folder)}`))}
        >
          <p className="text-sm">{tr("The folder is empty; permissions set on it are removed with it.")}</p>
        </PlatformAction>
      )}
    </>
  );
}

function CreateFolder({ initial, onClose }: { initial: { vc?: string; parent?: string }; onClose: () => void }) {
  const vcs = useVcenters();
  const connected = (vcs.data ?? []).filter((v) => v.connected);
  const [chosen, setVc] = useState(initial.vc ?? "");
  // The first signed-in vCenter until one is chosen (the list may arrive after the dialog opens).
  const vc = chosen || connected[0]?.id || "";
  const [parent, setParent] = useState(initial.parent ?? "");
  const [name, setName] = useState("");
  const folders = useFolders(vc);
  return (
    <PlatformAction
      scope="vsphere"
      onClose={onClose}
      title={tr("Create folder")}
      submitLabel={tr("Create folder")}
      done={tr("{name} created", { name: name.trim() })}
      canSubmit={!!vc && !!parent && nameOk(name)}
      run={() => vim.post(vc, "folders", { parent, name: name.trim() })}
    >
      <div className="space-y-4">
        {connected.length > 1 && !initial.vc && (
          <Field label={tr("vCenter Server")}>
            {(id) => (
              <Picker
                id={id}
                value={vc}
                onChange={(v) => {
                  setVc(v);
                  setParent("");
                }}
                options={connected.map((v) => ({ value: v.id, label: v.label }))}
              />
            )}
          </Field>
        )}
        <Field label={tr("Parent folder")}>{(id) => <Picker id={id} value={parent} onChange={setParent} loading={folders.isPending} options={folderOptions(folders.data)} />}</Field>
        <ErrorNotice error={folders.error} />
        <Field label={tr("Name")} hint={tr("Up to 80 characters, without / \\ or %.")}>
          {(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoFocus />}
        </Field>
      </div>
    </PlatformAction>
  );
}

function RenameFolder({ f, onClose }: { f: At<FolderInfo>; onClose: () => void }) {
  const [name, setName] = useState(f.name);
  return (
    <PlatformAction
      scope="vsphere"
      onClose={onClose}
      title={tr("Rename {name}", { name: f.name })}
      submitLabel={tr("Rename")}
      done={tr("{name} renamed", { name: f.name })}
      canSubmit={nameOk(name) && name.trim() !== f.name}
      run={async () => waitTask(f.vc, await vim.post<{ task: string }>(f.vc, `folders/${enc(f.folder)}/rename`, { name: name.trim() }))}
    >
      <Field label={tr("Name")}>{(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoFocus />}</Field>
    </PlatformAction>
  );
}
