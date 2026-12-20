/**
 * vSphere tags and tag categories (vSphere Automation `cis/tagging`), across the vCenters:
 * create, rename / describe and delete. Tags are attached to virtual machines from the VM page.
 */
import { useState } from "react";
import { type Column, DataTable } from "@/components/DataTable";
import { Picker } from "@/components/Picker";
import { Badge, Button, ErrorNotice, Field, Icon, Input, PageHeader, Tabs } from "@/components/ui";
import { tr } from "@/lib/i18n";
import { useTab, useNewParam } from "@/lib/useTab";
import { PlatformAction } from "../vcf/common";
import { AddField, CustomAttributesTable } from "./CustomAttributes";
import { EditDialog } from "./Libraries";
import { type At, type Tag, type TagCategory, useAllTagging, useTagging, vs } from "./api";

const enc = encodeURIComponent;
type Tab = "tags" | "categories";
type Creating = Tab | "attributes";
const TABS = ["tags", "categories", "attributes"] as const;

export default function Tags() {
  const t = useAllTagging();
  const [tab, setTab] = useTab(TABS, "tags");
  const [creating, setCreating] = useState<Creating | null>(null);
  useNewParam(() => setCreating(tab));
  const [deleting, setDeleting] = useState<{ kind: Tab; vc: string; id: string; name: string } | null>(null);
  const [editing, setEditing] = useState<{ kind: Tab; vc: string; id: string; name: string; description?: string } | null>(null);
  const label = (vc: string) => t.vcenters?.find((v) => v.id === vc)?.label ?? vc;
  const catName = (vc: string, id: string) => t.categories?.find((c) => c.vc === vc && c.id === id)?.name ?? id;
  const domain = <T extends { vc: string }>(): Column<T>[] =>
    t.many ? [{ key: "domain", header: tr("Workload domain"), hideBelow: "md", cell: (r: T) => label(r.vc), value: (r: T) => label(r.vc) }] : [];

  const tagColumns: Column<At<Tag>>[] = [
    { key: "name", header: tr("Tag"), cell: (x) => <span className="truncate font-medium">{x.name}</span>, value: (x) => x.name },
    { key: "category", header: tr("Category"), width: "12rem", cell: (x) => <Badge>{catName(x.vc, x.category_id)}</Badge>, value: (x) => catName(x.vc, x.category_id) },
    ...domain<At<Tag>>(),
    { key: "desc", header: tr("Description"), hideBelow: "lg", cell: (x) => x.description || "—", value: (x) => x.description },
  ];
  const catColumns: Column<At<TagCategory>>[] = [
    { key: "name", header: tr("Category"), cell: (c) => <span className="truncate font-medium">{c.name}</span>, value: (c) => c.name },
    { key: "card", header: tr("Tags per object"), width: "10rem", cell: (c) => (c.cardinality === "SINGLE" ? tr("One") : tr("Many")), value: (c) => c.cardinality },
    {
      key: "types",
      header: tr("Applies to"),
      width: "12rem",
      hideBelow: "md",
      cell: (c) => (c.associable_types?.length ? c.associable_types.map(typeLabel).join(", ") : tr("All objects")),
      value: (c) => c.associable_types?.join(","),
    },
    { key: "tags", header: tr("Tags"), width: "6rem", cell: (c) => t.tags?.filter((x) => x.vc === c.vc && x.category_id === c.id).length ?? 0, value: (c) => t.tags?.filter((x) => x.vc === c.vc && x.category_id === c.id).length },
    ...domain<At<TagCategory>>(),
  ];
  return (
    <>
      <PageHeader
        title={tr("Tags")}
        description={tr("vSphere tags label virtual machines (owner, environment, backup policy…). Each tag belongs to a category. Custom attributes give objects a value of their own, such as an owner or a cost center.")}
        actions={
          tab === "tags" ? (
            <Button variant="primary" onClick={() => setCreating("tags")} disabled={!t.categories?.length}>
              <Icon name="plus" />
              {tr("Create tag")}
            </Button>
          ) : tab === "categories" ? (
            <Button variant="primary" onClick={() => setCreating("categories")}>
              <Icon name="plus" />
              {tr("Create category")}
            </Button>
          ) : (
            <Button variant="primary" onClick={() => setCreating("attributes")} disabled={!t.connected.length}>
              <Icon name="plus" />
              {tr("Add attribute")}
            </Button>
          )
        }
      />
      <ErrorNotice error={t.error} className="mb-4" />
      <Tabs
        value={tab}
        onChange={setTab}
        className="mb-5"
        tabs={[
          { id: "tags", label: tr("Tags ({n})", { n: t.tags?.length ?? 0 }) },
          { id: "categories", label: tr("Categories ({n})", { n: t.categories?.length ?? 0 }) },
          { id: "attributes", label: tr("Custom attributes") },
        ]}
      />
      {tab === "attributes" && <CustomAttributesTable connected={t.connected} many={t.many} />}
      {tab === "tags" && (
        <DataTable
          rows={t.tags}
          columns={tagColumns}
          rowKey={(x) => `${x.vc}/${x.id}`}
          loading={!t.tags}
          tableId="vs-tags"
          noun={tr("tags")}
          rowLabel={(x) => x.name}
          empty={tr("No tags.")}
          onRefresh={t.refetch}
          refreshing={t.fetching}
          rowActions={(x) => [
            { label: tr("Edit name and description"), icon: "pencil", onSelect: () => setEditing({ kind: "tags", ...x }) },
            "-",
            { label: tr("Delete tag"), icon: "trash", danger: true, onSelect: () => setDeleting({ kind: "tags", vc: x.vc, id: x.id, name: x.name }) },
          ]}
        />
      )}
      {tab === "categories" && (
        <DataTable
          rows={t.categories}
          columns={catColumns}
          rowKey={(c) => `${c.vc}/${c.id}`}
          loading={!t.categories}
          tableId="vs-tag-categories"
          noun={tr("categories")}
          rowLabel={(c) => c.name}
          empty={tr("No categories.")}
          onRefresh={t.refetch}
          refreshing={t.fetching}
          rowActions={(c) => [
            { label: tr("Edit name and description"), icon: "pencil", onSelect: () => setEditing({ kind: "categories", ...c }) },
            "-",
            { label: tr("Delete category"), icon: "trash", danger: true, onSelect: () => setDeleting({ kind: "categories", vc: c.vc, id: c.id, name: c.name }) },
          ]}
        />
      )}
      {creating === "categories" && <CreateCategory vcs={t.connected} onClose={() => setCreating(null)} />}
      {creating === "tags" && <CreateTag vcs={t.connected} onClose={() => setCreating(null)} />}
      {creating === "attributes" && <AddField vcs={t.connected} onClose={() => setCreating(null)} />}
      {editing && (
        <EditDialog
          title={editing.kind === "tags" ? tr("Edit tag {name}", { name: editing.name }) : tr("Edit category {name}", { name: editing.name })}
          initial={editing}
          onClose={() => setEditing(null)}
          run={(b) => vs.patch(editing.vc, `cis/tagging/${editing.kind === "tags" ? "tag" : "category"}/${enc(editing.id)}`, b)}
        />
      )}
      {deleting && (
        <PlatformAction
          scope="vsphere"
          danger
          onClose={() => setDeleting(null)}
          title={tr("Delete {name}?", { name: deleting.name })}
          submitLabel={deleting.kind === "tags" ? tr("Delete tag") : tr("Delete category")}
          done={tr("{name} deleted", { name: deleting.name })}
          run={() => vs.del(deleting.vc, `cis/tagging/${deleting.kind === "tags" ? "tag" : "category"}/${enc(deleting.id)}`)}
        >
          <p className="text-sm">
            {deleting.kind === "tags"
              ? tr("The tag is removed from every object it is attached to.")
              : tr("Its tags are deleted with it and removed from every object they are attached to.")}
          </p>
        </PlatformAction>
      )}
    </>
  );
}

function VcField({ vcs, value, onChange }: { vcs: { id: string; label: string }[]; value: string; onChange: (v: string) => void }) {
  if (vcs.length < 2) return null;
  return <Field label={tr("Workload domain")}>{(id) => <Picker id={id} value={value} onChange={onChange} options={vcs.map((v) => ({ value: v.id, label: v.label }))} />}</Field>;
}

/** vSphere managed object types a category can apply to, as people call them. */
const TYPE_LABELS: Record<string, string> = {
  VirtualMachine: "Virtual machines",
  HostSystem: "Hosts",
  ClusterComputeResource: "Clusters",
  Datastore: "Datastores",
  StoragePod: "Datastore clusters",
  Datacenter: "Datacenters",
  Folder: "Folders",
  ResourcePool: "Resource pools",
  Network: "Networks",
  DistributedVirtualPortgroup: "Distributed port groups",
  VmwareDistributedVirtualSwitch: "Distributed switches",
  VirtualApp: "vApps",
  "com.vmware.content.Library": "Content libraries",
  "com.vmware.content.library.Item": "Library items",
};
const typeLabel = (t: string) => (TYPE_LABELS[t] ? tr(TYPE_LABELS[t]) : t);

const TYPES = [
  { value: "", label: tr("All objects") },
  { value: "VirtualMachine", label: tr("Virtual machines") },
];

function CreateCategory({ vcs, onClose }: { vcs: { id: string; label: string }[]; onClose: () => void }) {
  const [vcPick, setVc] = useState("");
  const vc = vcPick || vcs[0]?.id || "";
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [single, setSingle] = useState("MULTIPLE");
  const [types, setTypes] = useState("");
  const valid = !!vc && name.trim().length > 0 && name.trim().length <= 80;
  return (
    <PlatformAction
      scope="vsphere"
      onClose={onClose}
      title={tr("Create category")}
      submitLabel={tr("Create category")}
      done={tr("{name} created", { name: name.trim() })}
      canSubmit={valid}
      run={() =>
        vs.post<string>(vc, "cis/tagging/category", { name: name.trim(), description, cardinality: single, associable_types: types ? [types] : [] })
      }
    >
      <div className="space-y-4">
        <VcField vcs={vcs} value={vc} onChange={setVc} />
        <Field label={tr("Name")}>{(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoFocus />}</Field>
        <Field label={tr("Tags per object")}>
          {(id) => (
            <Picker
              id={id}
              value={single}
              onChange={setSingle}
              options={[
                { value: "MULTIPLE", label: tr("Many"), description: tr("An object can have several tags of this category") },
                { value: "SINGLE", label: tr("One"), description: tr("An object has at most one tag of this category") },
              ]}
            />
          )}
        </Field>
        <Field label={tr("Applies to")}>{(id) => <Picker id={id} value={types} onChange={setTypes} options={TYPES} />}</Field>
        <Field label={tr("Description")}>{(id) => <Input id={id} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={1024} />}</Field>
      </div>
    </PlatformAction>
  );
}

function CreateTag({ vcs, onClose }: { vcs: { id: string; label: string }[]; onClose: () => void }) {
  const [vcPick, setVc] = useState("");
  const vc = vcPick || vcs[0]?.id || "";
  const t = useTagging(vc || undefined);
  const [catPick, setCat] = useState("");
  const cat = catPick || t.data?.categories[0]?.id || "";
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const valid = !!vc && !!cat && name.trim().length > 0 && name.trim().length <= 80;
  return (
    <PlatformAction
      scope="vsphere"
      onClose={onClose}
      title={tr("Create tag")}
      submitLabel={tr("Create tag")}
      done={tr("{name} created", { name: name.trim() })}
      canSubmit={valid}
      run={() => vs.post<string>(vc, "cis/tagging/tag", { name: name.trim(), description, category_id: cat })}
    >
      <div className="space-y-4">
        <VcField vcs={vcs} value={vc} onChange={(v) => (setVc(v), setCat(""))} />
        <Field label={tr("Category")} hint={t.data && !t.data.categories.length ? tr("This vCenter Server has no category yet.") : undefined}>
          {(id) => <Picker id={id} value={cat} onChange={setCat} loading={t.isPending} options={(t.data?.categories ?? []).map((c) => ({ value: c.id, label: c.name, icon: "tags" }))} />}
        </Field>
        <Field label={tr("Name")}>{(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoFocus />}</Field>
        <Field label={tr("Description")}>{(id) => <Input id={id} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={1024} />}</Field>
      </div>
    </PlatformAction>
  );
}
