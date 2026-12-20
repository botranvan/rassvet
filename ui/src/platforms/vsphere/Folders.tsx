/**
 * VM folders of every vCenter (vim25 through `/api/platform/vim/<vc>/folders`): the tree,
 * create, rename, and delete empty folders, and a folder's page (its subfolders, virtual
 * machines through `vcenter/vm?folders=`, and permissions). VMs are moved into folders from
 * the VM page.
 */
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { type Column, DataTable } from "@/components/DataTable";
import { ActionMenu } from "@/components/Menu";
import { Picker } from "@/components/Picker";
import { SimpleTable } from "@/components/SimpleTable";
import { Badge, Button, Card, Detail, ErrorNotice, Field, Icon, Input, Mono, PageHeader, StatusDot, Tabs } from "@/components/ui";
import { tr } from "@/lib/i18n";
import { useTab, useNewParam } from "@/lib/useTab";
import { PlatformAction } from "../vcf/common";
import { type At, type FolderInfo, type VmSummary, folderTree, mib, powerLabel, powerTone, useAcross, useVcenters, useVs, useVsInvalidate, vim, waitTask } from "./api";
import { folderOptions, useFolders } from "./vimActions";
import { PermissionsPanel } from "./Permissions";
import { vmPath } from "./VirtualMachines";
import { useVmActions } from "./vmActions";

const enc = encodeURIComponent;
type Row = { f: At<FolderInfo>; depth: number; path: string };

export const folderPath = (vc: string, folder: string) => `/vsphere/folders/${enc(vc)}/${enc(folder)}`;

/** The datacenter's own VM folder: it can't be renamed or deleted. */
const isRoot = (f: FolderInfo) => !f.parent;
const nameOk = (n: string) => n.trim().length > 0 && n.trim().length <= 80 && !/[/\\%]/.test(n);
const isEmpty = (f: FolderInfo) => f.vms + f.folders + f.other === 0;

export default function Folders() {
  const list = useAcross<FolderInfo>("folders", { vim: true });
  const navigate = useNavigate();
  const [creating, setCreating] = useState<{ vc?: string; parent?: string } | null>(null);
  useNewParam(() => setCreating({}));
  const [renaming, setRenaming] = useState<At<FolderInfo> | null>(null);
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
          <Link to={folderPath(r.f.vc, r.f.folder)} className="truncate font-medium text-cable hover:underline" title={r.path}>
            {r.f.name}
          </Link>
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
          { label: tr("View details"), icon: "eye", onSelect: () => navigate(folderPath(r.f.vc, r.f.folder)) },
          "-",
          { label: tr("Create subfolder"), icon: "folder-plus", onSelect: () => setCreating({ vc: r.f.vc, parent: r.f.folder }) },
          { label: tr("Permissions"), icon: "shield", onSelect: () => navigate(`${folderPath(r.f.vc, r.f.folder)}?tab=permissions`) },
          ...(isRoot(r.f)
            ? []
            : [
                "-" as const,
                { label: tr("Rename"), icon: "pencil", onSelect: () => setRenaming(r.f) },
                { label: tr("Delete folder"), icon: "trash", danger: true, disabled: !isEmpty(r.f) && tr("Only empty folders can be deleted"), onSelect: () => setDeleting(r.f) },
              ]),
        ]}
      />
      {creating && <CreateFolder initial={creating} onClose={() => setCreating(null)} />}
      {renaming && <RenameFolder f={renaming} onClose={() => setRenaming(null)} />}
      {deleting && <DeleteFolder f={deleting} onClose={() => setDeleting(null)} />}
    </>
  );
}

// ------------------------------------------------------------------ one folder

const TABS = ["overview", "vms", "permissions"] as const;

/** A VM folder's page: where it is, its subfolders and virtual machines, its permissions. */
export function FolderDetail() {
  const { vc = "", folder = "" } = useParams();
  const navigate = useNavigate();
  const folders = useFolders(vc);
  const vcs = useVcenters();
  const where = vcs.data?.find((v) => v.id === vc);
  const [tab, setTab] = useTab(TABS, "overview");
  const [op, setOp] = useState<"create" | "rename" | "delete" | null>(null);
  const tree = folderTree(folders.data ?? []);
  const me = tree.find((r) => r.f.folder === folder);
  const f: At<FolderInfo> | undefined = me && { ...me.f, vc };
  const parent = f?.parent ? tree.find((r) => r.f.folder === f.parent) : undefined;
  const subfolders = tree.filter((r) => r.f.parent === folder);
  const vms = useVs<VmSummary[]>(vc, f && tab === "vms" ? `vcenter/vm?folders=${enc(folder)}` : null);
  const actions = useVmActions();
  const invalidate = useVsInvalidate();
  const vmColumns: Column<VmSummary>[] = [
    {
      key: "name",
      header: tr("Name"),
      cell: (v) => (
        <Link to={vmPath(vc, v.vm)} className="truncate font-medium text-cable hover:underline">
          {v.name}
        </Link>
      ),
      value: (v) => v.name,
    },
    { key: "power", header: tr("Power"), width: "9rem", cell: (v) => <StatusDot status={powerTone(v.power_state)} label={powerLabel(v.power_state)} />, value: (v) => v.power_state },
    { key: "cpu", header: tr("vCPUs"), width: "6rem", hideBelow: "sm", cell: (v) => v.cpu_count ?? "—", value: (v) => v.cpu_count },
    { key: "memory", header: tr("Memory"), width: "7rem", hideBelow: "sm", cell: (v) => mib(v.memory_size_MiB), value: (v) => v.memory_size_MiB, csv: (v) => v.memory_size_MiB },
    { key: "id", header: tr("ID"), width: "8rem", hideBelow: "lg", mono: true, cell: (v) => v.vm, value: (v) => v.vm },
  ];
  return (
    <>
      <Link to="/vsphere/folders" className="mb-3 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink">
        <Icon name="arrow-left" className="size-3.5" />
        {tr("VM folders")}
      </Link>
      <PageHeader
        title={f?.name ?? tr("Folder")}
        description={
          me && (
            <span className="inline-flex flex-wrap items-center gap-2">
              <span>{me.path}</span>
              {isRoot(me.f) && <Badge>{tr("Datacenter root")}</Badge>}
              {where && vcs.many && <span>· {where.label}</span>}
            </span>
          )
        }
        actions={
          f && (
            <>
              <Button onClick={() => setOp("create")}>
                <Icon name="folder-plus" />
                {tr("Create subfolder")}
              </Button>
              {!isRoot(f) && (
                <ActionMenu
                  variant="button"
                  items={() => [
                    { label: tr("Rename"), icon: "pencil", onSelect: () => setOp("rename") },
                    { label: tr("Delete folder"), icon: "trash", danger: true, disabled: !isEmpty(f) && tr("Only empty folders can be deleted"), onSelect: () => setOp("delete") },
                  ]}
                />
              )}
            </>
          )
        }
      />
      <ErrorNotice error={folders.error} className="mb-4" />
      {folders.isPending && <p className="text-sm text-muted">{tr("Loading…")}</p>}
      {folders.data && !me && <p className="text-sm text-muted">{tr("This folder is not in the vCenter any more: it was deleted or moved out of the VM folders.")}</p>}
      {me && f && (
        <>
          <Tabs
            value={tab}
            onChange={setTab}
            className="mb-5"
            tabs={[
              { id: "overview", label: tr("Overview") },
              { id: "vms", label: tr("Virtual machines ({n})", { n: f.vms }) },
              { id: "permissions", label: tr("Permissions") },
            ]}
          />
          {tab === "overview" && (
            <section className="grid items-start gap-6 lg:grid-cols-2">
              <Card title={tr("Details")}>
                <dl>
                  <Detail label={tr("Name")}>{f.name}</Detail>
                  <Detail label={tr("Path")}>{me.path}</Detail>
                  <Detail label={tr("Parent folder")}>
                    {parent ? (
                      <Link to={folderPath(vc, parent.f.folder)} className="text-cable hover:underline" title={parent.path}>
                        {parent.path}
                      </Link>
                    ) : (
                      tr("None: the datacenter's VM folder")
                    )}
                  </Detail>
                  {where && <Detail label={tr("vCenter Server")}>{where.label}</Detail>}
                  <Detail label={tr("Contents")}>{tr("{vms} virtual machines · {folders} subfolders", { vms: f.vms, folders: f.folders })}</Detail>
                  <Detail label={tr("ID")}>
                    <Mono>{f.folder}</Mono>
                  </Detail>
                </dl>
              </Card>
              <Card flush title={tr("Subfolders ({n})", { n: subfolders.length })}>
                <SimpleTable
                  rows={subfolders}
                  rowKey={(r) => r.f.folder}
                  empty={tr("No subfolders.")}
                  minWidth="20rem"
                  columns={[
                    {
                      key: "name",
                      header: tr("Name"),
                      cell: (r) => (
                        <span className="flex min-w-0 items-center gap-2">
                          <Icon name="folder" className="size-4 shrink-0 text-muted" />
                          <Link to={folderPath(vc, r.f.folder)} className="truncate font-medium text-cable hover:underline">
                            {r.f.name}
                          </Link>
                        </span>
                      ),
                      title: (r) => r.f.name,
                    },
                    { key: "vms", header: tr("VMs"), width: "5.5rem", className: "text-right tabular-nums", cell: (r) => r.f.vms },
                    { key: "folders", header: tr("Subfolders"), width: "7.5rem", className: "text-right tabular-nums", cell: (r) => r.f.folders },
                  ]}
                />
              </Card>
            </section>
          )}
          {tab === "vms" && (
            <>
              <ErrorNotice error={vms.error} className="mb-4" />
              <DataTable
                rows={vms.data}
                columns={vmColumns}
                rowKey={(v) => v.vm}
                loading={vms.isPending && !vms.error}
                tableId="vs-folder-vms"
                noun={tr("virtual machines")}
                rowLabel={(v) => v.name}
                empty={tr("No virtual machines in this folder.")}
                onRefresh={() => vms.refetch()}
                refreshing={vms.isFetching}
                rowActions={(v) => [{ label: tr("View details"), icon: "eye", onSelect: () => navigate(vmPath(vc, v.vm)) }, "-", ...actions.menu({ ...v, vc }, invalidate)]}
              />
              {actions.dialogs}
            </>
          )}
          {tab === "permissions" && <PermissionsPanel target={{ vc, type: "Folder", id: folder, name: me.path }} />}
        </>
      )}
      {op === "create" && f && <CreateFolder initial={{ vc, parent: f.folder }} onClose={() => setOp(null)} />}
      {op === "rename" && f && <RenameFolder f={f} onClose={() => setOp(null)} />}
      {op === "delete" && f && <DeleteFolder f={f} onClose={() => setOp(null)} onDone={() => navigate("/vsphere/folders")} />}
    </>
  );
}

function DeleteFolder({ f, onClose, onDone }: { f: At<FolderInfo>; onClose: () => void; onDone?: () => void }) {
  return (
    <PlatformAction
      scope="vsphere"
      danger
      onClose={onClose}
      onDone={onDone}
      title={tr("Delete {name}?", { name: f.name })}
      submitLabel={tr("Delete folder")}
      done={tr("{name} deleted", { name: f.name })}
      run={async () => waitTask(f.vc, await vim.del<{ task: string }>(f.vc, `folders/${enc(f.folder)}`))}
    >
      <p className="text-sm">{tr("The folder is empty; permissions set on it are removed with it.")}</p>
    </PlatformAction>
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
