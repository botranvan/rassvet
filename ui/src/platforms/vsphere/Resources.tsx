import { useState } from "react";
import { useNavigate } from "react-router";
import { Picker } from "@/components/Picker";
import { type Column, DataTable } from "@/components/DataTable";
import { Badge, Button, ErrorNotice, Field, Icon, Input, PageHeader, Tabs } from "@/components/ui";
import { fmtDate } from "@/lib/format";
import { tr } from "@/lib/i18n";
import { PlatformAction, Usage } from "../vcf/common";
import { ImportDialog, ImportsCard, useImports } from "./LibraryImport";
import { EditDialog, LibrariesDialog } from "./Libraries";
import { RenameEntityDialog, VmTemplatesTable } from "./VmTemplates";
import { type PortGroup, PortGroupDialog, usePortGroups, vlanLabel } from "./PortGroups";
import { DatastoreBrowser } from "./vimInventory";
import { type At, type Datastore, type LibraryItem, NETWORK_TYPES, type Network, bytes, useAcross, useAllLibraryItems, useVcenters, useVs, vim, vs, waitTask } from "./api";
import { PermissionsDialog, type PermissionTarget } from "./Permissions";

function useLabel(vcenters?: { id: string; label: string }[]) {
  return (vc: string) => vcenters?.find((v) => v.id === vc)?.label ?? vc;
}

// ------------------------------------------------------------------ Templates

const ITEM_TYPES: Record<string, string> = { "vm-template": "VM template", ovf: "OVF template", iso: "ISO image" };

export function Templates() {
  const list = useAllLibraryItems();
  const navigate = useNavigate();
  const label = useLabel(list.vcenters);
  const [creating, setCreating] = useState(false);
  const [importing, setImporting] = useState<"url" | "file" | null>(null);
  const imports = useImports();
  const [deleting, setDeleting] = useState<At<LibraryItem> | null>(null);
  const [editing, setEditing] = useState<At<LibraryItem> | null>(null);
  const [libs, setLibs] = useState(false);
  const [tab, setTab] = useState<"library" | "vcenter">("library");
  const columns: Column<At<LibraryItem>>[] = [
    { key: "name", header: tr("Name"), cell: (i) => <span className="truncate font-medium">{i.name}</span>, value: (i) => i.name },
    { key: "type", header: tr("Type"), width: "9rem", cell: (i) => <Badge tone={i.type === "iso" ? "neutral" : "accent"}>{tr(ITEM_TYPES[i.type ?? ""] ?? i.type ?? "—")}</Badge>, value: (i) => i.type },
    ...(list.many ? [{ key: "domain", header: tr("Workload domain"), hideBelow: "md" as const, cell: (i: At<LibraryItem>) => label(i.vc), value: (i: At<LibraryItem>) => label(i.vc) }] : []),
    { key: "size", header: tr("Size"), width: "7rem", hideBelow: "md", cell: (i) => bytes(i.size), value: (i) => i.size },
    { key: "desc", header: tr("Description"), hideBelow: "lg", cell: (i) => i.description || "—", value: (i) => i.description },
    { key: "modified", header: tr("Updated"), width: "11rem", hideBelow: "xl", cell: (i) => fmtDate(i.last_modified_time ?? i.creation_time), value: (i) => i.last_modified_time ?? i.creation_time },
  ];
  return (
    <>
      <PageHeader
        title={tr("Templates")}
        description={tr("VM templates, OVF templates and ISO images of the vCenter content libraries, and vCenter's own VM templates: the images new virtual machines start from. Save or convert a virtual machine to a template from its menu.")}
        actions={
          <>
            <Button onClick={() => setImporting("file")}>
              <Icon name="upload" />
              {tr("Upload file")}
            </Button>
            <Button onClick={() => setImporting("url")}>
              <Icon name="link" />
              {tr("Import from URL")}
            </Button>
            <Button onClick={() => setLibs(true)}>
              <Icon name="archive" />
              {tr("Content libraries")}
            </Button>
            <Button onClick={() => setCreating(true)}>
              <Icon name="plus" />
              {tr("Create content library")}
            </Button>
          </>
        }
      />
      <Tabs
        value={tab}
        onChange={setTab}
        className="mb-5"
        tabs={[
          { id: "library", label: tr("Content libraries") },
          { id: "vcenter", label: tr("vCenter templates") },
        ]}
      />
      {tab === "vcenter" && <VmTemplatesTable />}
      <div hidden={tab !== "library"}>
      <ErrorNotice error={list.error} className="mb-4" />
      <ImportsCard imports={imports} />
      {importing && <ImportDialog mode={importing} onClose={() => setImporting(null)} onStarted={imports.add} defaultVc={list.rows?.[0]?.vc} />}
      <DataTable
        rows={list.rows}
        columns={columns}
        rowKey={(i) => `${i.vc}/${i.id}`}
        loading={!list.rows}
        tableId="vs-templates"
        noun={tr("templates")}
        rowLabel={(i) => i.name}
        empty={tr("No content library items.")}
        onRefresh={list.refetch}
        refreshing={list.fetching}
        rowActions={(i) => [
          i.type !== "iso" && { label: tr("Create a virtual machine"), icon: "plus", onSelect: () => navigate("/vsphere/vms/new") },
          { label: tr("Edit name and description"), icon: "pencil", onSelect: () => setEditing(i) },
          "-",
          { label: tr("Delete"), icon: "trash", danger: true, onSelect: () => setDeleting(i) },
        ]}
      />
      </div>
      {creating && <CreateLibrary onClose={() => setCreating(false)} />}
      {libs && <LibrariesDialog items={list.rows} onClose={() => setLibs(false)} />}
      {editing && (
        <EditDialog
          title={tr("Edit {name}", { name: editing.name })}
          initial={editing}
          onClose={() => setEditing(null)}
          run={(b) => vs.patch(editing.vc, `content/library/item/${encodeURIComponent(editing.id)}`, b)}
        />
      )}
      {deleting && (
        <PlatformAction
          scope="vsphere"
          danger
          onClose={() => setDeleting(null)}
          title={tr("Delete {name}?", { name: deleting.name })}
          submitLabel={tr("Delete")}
          done={tr("{name} deleted", { name: deleting.name })}
          run={() => vs.del(deleting.vc, `content/library/item/${encodeURIComponent(deleting.id)}`)}
        >
          <p className="text-sm">{tr("The item and its files are deleted from the content library. Virtual machines already created from it are not affected.")}</p>
        </PlatformAction>
      )}
    </>
  );
}

function CreateLibrary({ onClose }: { onClose: () => void }) {
  const vcs = useVcenters();
  const connected = (vcs.data ?? []).filter((v) => v.connected);
  const [vcPick, setVc] = useState("");
  const vc = vcPick || connected[0]?.id || "";
  const datastores = useVs<Datastore[]>(vc || undefined, "vcenter/datastore");
  const [dsPick, setDs] = useState("");
  const ds = dsPick || datastores.data?.[0]?.datastore || "";
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const valid = !!vc && !!ds && name.trim().length > 0 && name.trim().length <= 80;
  return (
    <PlatformAction
      scope="vsphere"
      onClose={onClose}
      title={tr("Create content library")}
      description={tr("A local content library on a datastore, for VM templates, OVF templates and ISO images.")}
      submitLabel={tr("Create content library")}
      done={tr("{name} created", { name: name.trim() })}
      canSubmit={valid}
      run={() =>
        vs.post<string>(vc, "content/local-library", { name: name.trim(), description, type: "LOCAL", storage_backings: [{ type: "DATASTORE", datastore_id: ds }] })
      }
    >
      <div className="space-y-4">
        {connected.length > 1 && (
          <Field label={tr("Workload domain")}>
            {(id) => <Picker id={id} value={vc} onChange={(v) => (setVc(v), setDs(""))} options={connected.map((v) => ({ value: v.id, label: v.label }))} />}
          </Field>
        )}
        <Field label={tr("Name")}>{(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoFocus />}</Field>
        <Field label={tr("Datastore")}>
          {(id) => (
            <Picker
              id={id}
              value={ds}
              onChange={setDs}
              loading={datastores.isPending}
              options={(datastores.data ?? []).map((d) => ({ value: d.datastore, label: d.name, icon: "hard-drive", description: tr("{free} free of {total} · {type}", { free: bytes(d.free_space), total: bytes(d.capacity), type: d.type ?? "" }) }))}
            />
          )}
        </Field>
        <Field label={tr("Description")}>{(id) => <Input id={id} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={1024} />}</Field>
      </div>
    </PlatformAction>
  );
}

// ------------------------------------------------------------------ Datastores

export function Datastores() {
  const list = useAcross<Datastore>("vcenter/datastore");
  const label = useLabel(list.vcenters);
  const [type, setType] = useState("");
  const [browsing, setBrowsing] = useState<At<Datastore> | null>(null);
  const [renamingDs, setRenamingDs] = useState<At<Datastore> | null>(null);
  const [perm, setPerm] = useState<PermissionTarget | null>(null);
  const types = [...new Set((list.rows ?? []).map((d) => d.type).filter((t): t is string => !!t))].sort();
  const rows = list.rows?.filter((d) => !type || d.type === type);
  const used = (d: Datastore) => (d.capacity ? Math.round(((d.capacity - (d.free_space ?? 0)) / d.capacity) * 100) : null);
  const columns: Column<At<Datastore>>[] = [
    { key: "name", header: tr("Name"), cell: (d) => <span className="truncate font-medium">{d.name}</span>, value: (d) => d.name },
    { key: "type", header: tr("Type"), width: "7rem", cell: (d) => <Badge>{d.type ?? "—"}</Badge>, value: (d) => d.type },
    ...(list.many ? [{ key: "domain", header: tr("Workload domain"), hideBelow: "md" as const, cell: (d: At<Datastore>) => label(d.vc), value: (d: At<Datastore>) => label(d.vc) }] : []),
    { key: "usage", header: tr("Used"), width: "14rem", wrap: true, cell: (d) => <Usage pct={used(d)} text={tr("{free} free of {total}", { free: bytes(d.free_space), total: bytes(d.capacity) })} />, value: (d) => used(d) },
    { key: "capacity", header: tr("Capacity"), width: "8rem", hideBelow: "lg", cell: (d) => bytes(d.capacity), value: (d) => d.capacity },
  ];
  return (
    <>
      <PageHeader title={tr("Datastores")} description={tr("Storage for virtual machine disks: vSAN, VMFS, NFS and vVols datastores.")} />
      <ErrorNotice error={list.error} className="mb-4" />
      <DataTable
        rows={rows}
        columns={columns}
        rowKey={(d) => `${d.vc}/${d.datastore}`}
        loading={list.loading}
        tableId="vs-datastores"
        noun={tr("datastores")}
        rowLabel={(d) => d.name}
        empty={tr("No datastores.")}
        onRefresh={list.refetch}
        refreshing={list.fetching}
        toolbar={<Picker value={type} onChange={setType} size="sm" aria-label={tr("Type")} className="w-36" options={[{ value: "", label: tr("All types") }, ...types.map((t) => ({ value: t, label: t }))]} />}
        rowActions={(d) => [{ label: tr("Browse files"), icon: "folder-open", onSelect: () => setBrowsing(d) }, { label: tr("Rename"), icon: "pencil", onSelect: () => setRenamingDs(d) }, { label: tr("Permissions"), icon: "shield", onSelect: () => setPerm({ vc: d.vc, type: "Datastore", id: d.datastore, name: d.name }) }]}
      />
      {renamingDs && <RenameEntityDialog vc={renamingDs.vc} type="Datastore" id={renamingDs.datastore} name={renamingDs.name} onClose={() => setRenamingDs(null)} />}
      {browsing && <DatastoreBrowser vc={browsing.vc} datastore={browsing.datastore} name={browsing.name} onClose={() => setBrowsing(null)} />}
      {perm && <PermissionsDialog target={perm} onClose={() => setPerm(null)} />}
    </>
  );
}

// ------------------------------------------------------------------ VM networks

export function Networks() {
  const list = useAcross<Network>("vcenter/network");
  const label = useLabel(list.vcenters);
  const pgs = usePortGroups();
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<{ vc: string; pg: PortGroup } | null>(null);
  const [deleting, setDeleting] = useState<{ vc: string; pg: PortGroup } | null>(null);
  const pgOf = (n: At<Network>) => (n.type === "DISTRIBUTED_PORTGROUP" ? pgs.byVc[n.vc]?.port_groups.find((p) => p.id === n.network) : undefined);
  const canCreate = pgs.connected.some((v) => (pgs.byVc[v.id]?.switches.length ?? 0) > 0);
  const columns: Column<At<Network>>[] = [
    { key: "name", header: tr("Name"), cell: (n) => <span className="truncate font-medium">{n.name}</span>, value: (n) => n.name },
    { key: "type", header: tr("Type"), width: "13rem", cell: (n) => (pgOf(n)?.uplink ? tr("Uplink port group") : tr(NETWORK_TYPES[n.type] ?? n.type)), value: (n) => n.type },
    { key: "switch", header: tr("Switch"), width: "11rem", hideBelow: "md", cell: (n) => pgOf(n)?.switch.name ?? "—", value: (n) => pgOf(n)?.switch.name },
    { key: "vlan", header: tr("VLAN"), width: "10rem", cell: (n) => vlanLabel(pgOf(n)?.vlan), value: (n) => vlanLabel(pgOf(n)?.vlan) },
    { key: "vms", header: tr("VMs"), width: "5rem", hideBelow: "lg", cell: (n) => pgOf(n)?.vms ?? "—", value: (n) => pgOf(n)?.vms },
    ...(list.many ? [{ key: "domain", header: tr("Workload domain"), hideBelow: "md" as const, cell: (n: At<Network>) => label(n.vc), value: (n: At<Network>) => label(n.vc) }] : []),
    { key: "id", header: tr("ID"), width: "10rem", hideBelow: "xl", mono: true, cell: (n) => n.network, value: (n) => n.network },
  ];
  return (
    <>
      <PageHeader
        title={tr("VM networks")}
        description={tr("Port groups and NSX segments virtual machines connect to.")}
        actions={
          canCreate && (
            <Button variant="primary" onClick={() => setCreating(true)}>
              <Icon name="plus" />
              {tr("Create port group")}
            </Button>
          )
        }
      />
      <ErrorNotice error={list.error ?? pgs.error} className="mb-4" />
      <DataTable
        rows={list.rows}
        columns={columns}
        rowKey={(n) => `${n.vc}/${n.network}`}
        loading={list.loading}
        tableId="vs-networks"
        noun={tr("networks")}
        rowLabel={(n) => n.name}
        empty={tr("No networks.")}
        onRefresh={list.refetch}
        refreshing={list.fetching}
        rowActions={(n) => {
          const pg = pgOf(n);
          const why = pg?.uplink ? tr("Uplink port groups are changed in the vSphere Client") : n.type === "OPAQUE_NETWORK" ? tr("NSX segments are managed in NSX") : n.type === "STANDARD_PORTGROUP" ? tr("Standard port groups are set on each host") : !pg ? tr("Loading…") : null;
          if (why || !pg) return [{ label: why ?? "", icon: "info", disabled: true, onSelect: () => {} }];
          return [
            { label: tr("Edit port group"), icon: "pencil", onSelect: () => setEditing({ vc: n.vc, pg }) },
            "-",
            { label: tr("Delete port group"), icon: "trash", danger: true, disabled: pg.vms > 0 ? tr("VMs are connected") : undefined, onSelect: () => setDeleting({ vc: n.vc, pg }) },
          ];
        }}
      />
      {creating && <PortGroupDialog onClose={() => setCreating(false)} />}
      {editing && <PortGroupDialog vc={editing.vc} pg={editing.pg} onClose={() => setEditing(null)} />}
      {deleting && (
        <PlatformAction
          scope="vsphere"
          danger
          onClose={() => setDeleting(null)}
          title={tr("Delete {name}?", { name: deleting.pg.name })}
          submitLabel={tr("Delete port group")}
          done={(r: "done" | "running") => (r === "done" ? tr("{name} deleted", { name: deleting.pg.name }) : tr("Still running in vCenter: {what}", { what: tr("{name} deleted", { name: deleting.pg.name }) }))}
          run={async () => waitTask(deleting.vc, await vim.del<{ task: string }>(deleting.vc, `port-groups/${encodeURIComponent(deleting.pg.id)}`))}
        >
          <p className="text-sm">{tr("The port group is removed from every host of {switch}.", { switch: deleting.pg.switch.name })}</p>
        </PlatformAction>
      )}
    </>
  );
}
