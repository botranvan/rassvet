/**
 * vCenter roles of every vCenter (vim25 AuthorizationManager through
 * `/api/platform/vim/<vc>/roles` and `/privileges`): the built-in roles, read only, and custom
 * roles to create (or clone from any role), rename, change the privileges of, and delete.
 * Roles are given to users and groups on inventory objects in the objects' Permissions.
 */
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { type Column, DataTable } from "@/components/DataTable";
import { Dialog } from "@/components/Dialog";
import { Picker } from "@/components/Picker";
import { Badge, Button, ErrorNotice, Field, Icon, Input, PageHeader } from "@/components/ui";
import { tr } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { PlatformAction } from "../vcf/common";
import { type At, useAcross, useVcenters, vim } from "./api";

const enc = encodeURIComponent;

export type Role = { id: number; name: string; label: string; summary: string; system: boolean; privileges: number; privilege_ids: string[] };
type Privilege = { id: string; group: string; label: string; summary: string };
type Privileges = { groups: { id: string; label: string }[]; privileges: Privilege[] };

/** What the server accepts: 1–80 characters, no control characters or `<>&`. */
const nameOk = (n: string) => n.trim().length > 0 && n.trim().length <= 80 && !/[<>&\p{Cc}]/u.test(n);

/** Privileges every role holds whatever is picked (vCenter adds them itself). */
const ALWAYS = ["System.Anonymous", "System.Read", "System.View"];

export default function Roles() {
  const list = useAcross<Role>("roles", { vim: true });
  const [editing, setEditing] = useState<{ vc?: string; role?: At<Role>; clone?: boolean } | null>(null);
  const [deleting, setDeleting] = useState<At<Role> | null>(null);
  const label = (vc: string) => list.vcenters?.find((v) => v.id === vc)?.label ?? vc;
  const columns: Column<At<Role>>[] = [
    {
      key: "name",
      header: tr("Role"),
      cell: (r) => (
        <span className="flex min-w-0 items-center gap-2">
          <Icon name="key" className="size-4 shrink-0 text-muted" />
          <span className="min-w-0">
            <span className="block truncate font-medium">{r.label || r.name}</span>
            {r.summary && r.summary !== r.label && <span className="block truncate text-xs text-muted">{r.summary}</span>}
          </span>
          {r.system ? <Badge>{tr("Built in")}</Badge> : <Badge tone="accent">{tr("Custom")}</Badge>}
        </span>
      ),
      value: (r) => r.label || r.name,
    },
    { key: "privileges", header: tr("Privileges"), width: "8rem", cell: (r) => r.privileges, value: (r) => r.privileges },
    ...(list.many ? [{ key: "domain", header: tr("Workload domain"), hideBelow: "md" as const, cell: (r: At<Role>) => label(r.vc), value: (r: At<Role>) => label(r.vc) }] : []),
    { key: "id", header: tr("ID"), width: "6rem", hideBelow: "lg", mono: true, cell: (r) => r.id, value: (r) => r.id },
  ];
  return (
    <>
      <PageHeader
        title={tr("vCenter roles")}
        description={tr("A role is a set of privileges. Give a role to a user or group on an inventory object from the object's Permissions. Built-in roles can't be changed: clone one to start a custom role.")}
        actions={
          <Button variant="primary" onClick={() => setEditing({})}>
            <Icon name="plus" />
            {tr("Create role")}
          </Button>
        }
      />
      <ErrorNotice error={list.error} className="mb-4" />
      <DataTable
        rows={list.rows}
        columns={columns}
        rowKey={(r) => `${r.vc}/${r.id}`}
        loading={list.loading}
        tableId="vs-roles"
        noun={tr("roles")}
        rowLabel={(r) => r.label || r.name}
        empty={tr("No roles.")}
        onRefresh={list.refetch}
        refreshing={list.fetching}
        rowActions={(r) => [
          r.system
            ? { label: tr("View privileges"), icon: "eye", onSelect: () => setEditing({ vc: r.vc, role: r }) }
            : { label: tr("Edit"), icon: "pencil", onSelect: () => setEditing({ vc: r.vc, role: r }) },
          { label: tr("Clone"), icon: "copy-plus", onSelect: () => setEditing({ vc: r.vc, role: r, clone: true }) },
          ...(r.system ? [] : ["-" as const, { label: tr("Delete role"), icon: "trash", danger: true, onSelect: () => setDeleting(r) }]),
        ]}
      />
      {editing && <RoleDialog initial={editing} onClose={() => setEditing(null)} />}
      {deleting && (
        <PlatformAction
          scope="vsphere"
          danger
          onClose={() => setDeleting(null)}
          title={tr("Delete {name}?", { name: deleting.name })}
          submitLabel={tr("Delete role")}
          done={tr("{name} deleted", { name: deleting.name })}
          run={() => vim.del(deleting.vc, `roles/${deleting.id}`)}
        >
          <p className="text-sm">{tr("vCenter refuses to delete a role while a permission still uses it: remove those permissions first.")}</p>
        </PlatformAction>
      )}
    </>
  );
}

function RoleDialog({ initial, onClose }: { initial: { vc?: string; role?: At<Role>; clone?: boolean }; onClose: () => void }) {
  const vcs = useVcenters();
  const connected = (vcs.data ?? []).filter((v) => v.connected);
  const [chosen, setVc] = useState(initial.vc ?? "");
  const vc = chosen || (connected.length === 1 ? connected[0].id : "");
  const role = initial.role;
  const creating = !role || !!initial.clone;
  const readOnly = !!role?.system && !initial.clone;
  const [name, setName] = useState(role ? (initial.clone ? tr("Copy of {name}", { name: role.label || role.name }).slice(0, 80) : role.name) : "");
  const [picked, setPicked] = useState<Set<string>>(() => new Set(role?.privilege_ids ?? []));
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState<Set<string>>(new Set());
  const privs = useQuery({ queryKey: ["vsphere", vc, "vim:privileges"], queryFn: () => vim.get<Privileges>(vc, "privileges"), enabled: !!vc, staleTime: 600_000, retry: false });

  // Privileges under their group, filtered by the search; groups in label order.
  const groups = useMemo(() => {
    const d = privs.data;
    if (!d) return [];
    const q = search.trim().toLowerCase();
    const byGroup = new Map<string, Privilege[]>();
    for (const p of d.privileges) {
      if (ALWAYS.includes(p.id)) continue;
      if (q && !`${p.id} ${p.label} ${p.summary}`.toLowerCase().includes(q)) continue;
      byGroup.set(p.group, [...(byGroup.get(p.group) ?? []), p]);
    }
    const glabel = (g: string) => d.groups.find((x) => x.id === g)?.label || g;
    return [...byGroup.entries()].map(([id, ps]) => ({ id, label: glabel(id), ps })).sort((a, b) => a.label.localeCompare(b.label));
  }, [privs.data, search]);

  const toggle = (ids: string[], on: boolean) => {
    const next = new Set(picked);
    ids.forEach((id) => (on ? next.add(id) : next.delete(id)));
    setPicked(next);
  };
  const ids = [...picked].filter((p) => !ALWAYS.includes(p));
  const changed = creating || name.trim() !== role?.name || ids.length !== role.privilege_ids.filter((p) => !ALWAYS.includes(p)).length || ids.some((p) => !role.privilege_ids.includes(p));
  const valid = !!vc && nameOk(name) && changed && !!privs.data;
  const searching = search.trim().length > 0;

  const body = (
    <div className="space-y-4">
      {!initial.vc && connected.length > 1 && (
        <Field label={tr("Workload domain")}>{(id) => <Picker id={id} value={vc} onChange={setVc} options={connected.map((v) => ({ value: v.id, label: v.label }))} placeholder={tr("Choose a vCenter")} />}</Field>
      )}
      <Field label={tr("Name")}>{(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} disabled={readOnly} autoFocus={!readOnly} />}</Field>
      <div>
        <div className="mb-1.5 flex items-center gap-3">
          <span className="text-sm font-medium">{tr("Privileges")}</span>
          <span className="text-xs text-muted">{tr("{n} chosen · System.Anonymous, System.Read and System.View are always included", { n: ids.length })}</span>
        </div>
        <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={tr("Search privileges")} aria-label={tr("Search privileges")} className="mb-2" />
        <ErrorNotice error={privs.error} />
        {privs.isPending && vc && <p className="text-sm text-muted">{tr("Loading…")}</p>}
        {privs.data && groups.length === 0 && <p className="text-sm text-muted">{tr("No privileges match.")}</p>}
        {groups.length > 0 && (
          <ul className="max-h-[22rem] divide-y divide-line overflow-y-auto rounded-md border border-line text-sm">
            {groups.map((g) => {
              const n = g.ps.filter((p) => picked.has(p.id)).length;
              const expanded = searching || open.has(g.id);
              return (
                <li key={g.id}>
                  <div className="flex items-center gap-2 px-3 py-2">
                    <input
                      type="checkbox"
                      aria-label={tr("All of {group}", { group: g.label })}
                      checked={n === g.ps.length}
                      ref={(el) => {
                        if (el) el.indeterminate = n > 0 && n < g.ps.length;
                      }}
                      disabled={readOnly}
                      onChange={(e) => toggle(g.ps.map((p) => p.id), e.target.checked)}
                      className="size-4 accent-[var(--color-cable)]"
                    />
                    <button
                      type="button"
                      aria-expanded={expanded}
                      onClick={() => {
                        const next = new Set(open);
                        if (next.has(g.id)) next.delete(g.id);
                        else next.add(g.id);
                        setOpen(next);
                      }}
                      className="flex min-w-0 flex-1 items-center gap-2 text-left"
                    >
                      <span className="truncate font-medium">{g.label}</span>
                      <span className="font-mono text-xs text-muted">{g.id}</span>
                      <span className="ml-auto shrink-0 text-xs text-muted">
                        {n}/{g.ps.length}
                      </span>
                      <Icon name={expanded ? "chevron-up" : "chevron-down"} className="size-4 shrink-0 text-muted" />
                    </button>
                  </div>
                  {expanded && (
                    <ul className="pb-2">
                      {g.ps.map((p) => (
                        <li key={p.id}>
                          <label className={cn("flex items-start gap-2 py-1 pr-3 pl-9", !readOnly && "cursor-pointer hover:bg-ink/5")}>
                            <input type="checkbox" checked={picked.has(p.id)} disabled={readOnly} onChange={(e) => toggle([p.id], e.target.checked)} className="mt-0.5 size-4 accent-[var(--color-cable)]" />
                            <span className="min-w-0">
                              <span className="block">{p.label || p.id}</span>
                              <span className="block truncate text-xs text-muted" title={p.summary}>
                                <span className="font-mono">{p.id}</span>
                                {p.summary && p.summary !== p.label ? ` · ${p.summary}` : ""}
                              </span>
                            </span>
                          </label>
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );

  if (readOnly)
    return (
      <Dialog open onClose={onClose} size="lg" title={role!.label || role!.name} description={tr("A built-in role: its privileges can't be changed. Clone it to make a custom role.")} footer={<Button onClick={onClose}>{tr("Close")}</Button>}>
        {body}
      </Dialog>
    );
  return (
    <PlatformAction
      scope="vsphere"
      size="lg"
      onClose={onClose}
      title={creating ? (role ? tr("Clone {name}", { name: role.label || role.name }) : tr("Create role")) : tr("Edit {name}", { name: role!.name })}
      description={creating ? tr("Pick the privileges users and groups with this role get.") : tr("Changes apply at once to everyone with this role, on every object it is given on.")}
      submitLabel={creating ? tr("Create role") : tr("Save")}
      done={creating ? tr("Role {name} created", { name: name.trim() }) : tr("Role {name} saved", { name: name.trim() })}
      canSubmit={valid}
      run={() => (creating ? vim.post(vc, "roles", { name: name.trim(), privileges: ids }) : vim.post(vc, `roles/${enc(String(role!.id))}`, { name: name.trim(), privileges: ids }))}
    >
      {body}
    </PlatformAction>
  );
}
