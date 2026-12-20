/**
 * vCenter roles of every vCenter (vim25 AuthorizationManager through
 * `/api/platform/vim/<vc>/roles` and `/privileges`): the built-in roles, read only, and custom
 * roles to create (or clone from any role), rename, change the privileges of, and delete; a
 * role's page shows its privileges. Roles are given to users and groups on inventory objects
 * in the objects' Permissions.
 */
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { type Column, DataTable } from "@/components/DataTable";
import { Picker } from "@/components/Picker";
import { Badge, Button, Card, Detail, ErrorNotice, Field, Icon, Input, Mono, PageHeader, Switch } from "@/components/ui";
import { tr } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { PlatformAction } from "../vcf/common";
import { type At, useAcross, useVcenters, vim } from "./api";
import { useNewParam } from "@/lib/useTab";

const enc = encodeURIComponent;

export const rolePath = (vc: string, role: number | string) => `/admin/vsphere/roles/${enc(vc)}/${enc(String(role))}`;

export type Role = { id: number; name: string; label: string; summary: string; system: boolean; privileges: number; privilege_ids: string[] };
type Privilege = { id: string; group: string; label: string; summary: string };
type Privileges = { groups: { id: string; label: string }[]; privileges: Privilege[] };

/** What the server accepts: 1–80 characters, no control characters or `<>&`. */
const nameOk = (n: string) => n.trim().length > 0 && n.trim().length <= 80 && !/[<>&\p{Cc}]/u.test(n);

/** Privileges every role holds whatever is picked (vCenter adds them itself). */
const ALWAYS = ["System.Anonymous", "System.Read", "System.View"];

function usePrivileges(vc: string) {
  return useQuery({ queryKey: ["vsphere", vc, "vim:privileges"], queryFn: () => vim.get<Privileges>(vc, "privileges"), enabled: !!vc, staleTime: 600_000, retry: false });
}

const roleBadge = (r: Role) => (r.system ? <Badge>{tr("Built in")}</Badge> : <Badge tone="accent">{tr("Custom")}</Badge>);

export default function Roles() {
  const navigate = useNavigate();
  const list = useAcross<Role>("roles", { vim: true });
  const [editing, setEditing] = useState<{ vc?: string; role?: At<Role>; clone?: boolean } | null>(null);
  useNewParam(() => setEditing({}));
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
            <Link to={rolePath(r.vc, r.id)} className="block truncate font-medium text-cable hover:underline">
              {r.label || r.name}
            </Link>
            {r.summary && r.summary !== r.label && <span className="block truncate text-xs text-muted">{r.summary}</span>}
          </span>
          <span className="shrink-0">{roleBadge(r)}</span>
        </span>
      ),
      value: (r) => r.label || r.name,
    },
    { key: "privileges", header: tr("Privileges"), width: "8rem", cell: (r) => r.privileges, value: (r) => r.privileges },
    ...(list.many ? [{ key: "domain", header: tr("Workload domain"), width: "10rem", hideBelow: "md" as const, cell: (r: At<Role>) => label(r.vc), value: (r: At<Role>) => label(r.vc) }] : []),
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
          { label: tr("View details"), icon: "eye", onSelect: () => navigate(rolePath(r.vc, r.id)) },
          "-",
          !r.system && { label: tr("Edit"), icon: "pencil", onSelect: () => setEditing({ vc: r.vc, role: r }) },
          { label: tr("Clone"), icon: "copy-plus", onSelect: () => setEditing({ vc: r.vc, role: r, clone: true }) },
          ...(r.system ? [] : ["-" as const, { label: tr("Delete role"), icon: "trash", danger: true, onSelect: () => setDeleting(r) }]),
        ]}
      />
      {editing && <RoleDialog initial={editing} onClose={() => setEditing(null)} />}
      {deleting && <DeleteRole r={deleting} onClose={() => setDeleting(null)} />}
    </>
  );
}

// ------------------------------------------------------------------ one role

/** A role's page: what it is, and its privileges (read only); custom roles are edited from here. */
export function RoleDetail() {
  const { vc = "", role = "" } = useParams();
  const navigate = useNavigate();
  const vcs = useVcenters();
  const where = vcs.data?.find((v) => v.id === vc);
  // The same list as the roles page (vim25 has no single-role read).
  const roles = useQuery({ queryKey: ["vsphere", vc, "vim:roles"], queryFn: () => vim.get<Role[]>(vc, "roles"), enabled: !!vc });
  const found = roles.data?.find((x) => String(x.id) === role);
  const r: At<Role> | undefined = found && { ...found, vc };
  const granted = useMemo(() => new Set(found?.privilege_ids ?? []), [found]);
  const [op, setOp] = useState<"edit" | "clone" | "delete" | null>(null);
  return (
    <>
      <Link to="/admin/vsphere/roles" className="mb-3 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink">
        <Icon name="arrow-left" className="size-3.5" />
        {tr("vCenter roles")}
      </Link>
      <PageHeader
        title={r ? r.label || r.name : tr("Role")}
        description={
          r && (
            <span className="inline-flex flex-wrap items-center gap-2">
              {roleBadge(r)}
              {r.summary && r.summary !== r.label && <span>{r.summary}</span>}
              {where && vcs.many && <span>· {where.label}</span>}
            </span>
          )
        }
        actions={
          r && (
            <>
              {!r.system && (
                <Button onClick={() => setOp("edit")}>
                  <Icon name="pencil" />
                  {tr("Edit")}
                </Button>
              )}
              <Button onClick={() => setOp("clone")}>
                <Icon name="copy-plus" />
                {tr("Clone")}
              </Button>
              {!r.system && (
                <Button variant="danger" onClick={() => setOp("delete")}>
                  <Icon name="trash" />
                  {tr("Delete role")}
                </Button>
              )}
            </>
          )
        }
      />
      <ErrorNotice error={roles.error} className="mb-4" />
      {roles.isPending && <p className="text-sm text-muted">{tr("Loading…")}</p>}
      {roles.data && !r && <p className="text-sm text-muted">{tr("This role is not in the vCenter any more: it was deleted.")}</p>}
      {r && (
        <section className="grid items-start gap-6 xl:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
          <Card title={tr("Details")}>
            <dl>
              <Detail label={tr("Name")}>{r.name}</Detail>
              <Detail label={tr("Description")} wrap>
                {r.summary || "—"}
              </Detail>
              <Detail label={tr("Type")}>{roleBadge(r)}</Detail>
              <Detail label={tr("Privileges")}>{r.privileges}</Detail>
              {where && <Detail label={tr("vCenter Server")}>{where.label}</Detail>}
              <Detail label={tr("ID")}>
                <Mono>{r.id}</Mono>
              </Detail>
            </dl>
            {r.system && <p className="mt-3 text-xs text-muted">{tr("A built-in role: its privileges can't be changed. Clone it to make a custom role.")}</p>}
          </Card>
          <Card title={tr("Privileges")}>
            <PrivilegeTree vc={vc} picked={granted} />
          </Card>
        </section>
      )}
      {(op === "edit" || op === "clone") && r && <RoleDialog initial={{ vc, role: r, clone: op === "clone" }} onClose={() => setOp(null)} />}
      {op === "delete" && r && <DeleteRole r={r} onClose={() => setOp(null)} onDone={() => navigate("/admin/vsphere/roles")} />}
    </>
  );
}

function DeleteRole({ r, onClose, onDone }: { r: At<Role>; onClose: () => void; onDone?: () => void }) {
  return (
    <PlatformAction
      scope="vsphere"
      danger
      onClose={onClose}
      onDone={onDone}
      title={tr("Delete {name}?", { name: r.name })}
      submitLabel={tr("Delete role")}
      done={tr("{name} deleted", { name: r.name })}
      run={() => vim.del(r.vc, `roles/${r.id}`)}
    >
      <p className="text-sm">{tr("vCenter refuses to delete a role while a permission still uses it: remove those permissions first.")}</p>
    </PlatformAction>
  );
}

/**
 * The privileges under their groups, with a search box. With `onChange` they are ticked to be
 * picked (System.Anonymous, System.Read and System.View, always included, are left out);
 * without, read only: the boxes show what `picked` holds, at first only those privileges.
 */
function PrivilegeTree({ vc, picked, onChange }: { vc: string; picked: Set<string>; onChange?: (next: Set<string>) => void }) {
  const readOnly = !onChange;
  const privs = usePrivileges(vc);
  const [search, setSearch] = useState("");
  const [only, setOnly] = useState(readOnly);
  const [open, setOpen] = useState<Set<string>>(new Set());

  // Privileges under their group, filtered by the search; groups in label order.
  const groups = useMemo(() => {
    const d = privs.data;
    if (!d) return [];
    const q = search.trim().toLowerCase();
    const byGroup = new Map<string, Privilege[]>();
    for (const p of d.privileges) {
      if (!readOnly && ALWAYS.includes(p.id)) continue;
      if (readOnly && only && !picked.has(p.id)) continue;
      if (q && !`${p.id} ${p.label} ${p.summary}`.toLowerCase().includes(q)) continue;
      byGroup.set(p.group, [...(byGroup.get(p.group) ?? []), p]);
    }
    const glabel = (g: string) => d.groups.find((x) => x.id === g)?.label || g;
    return [...byGroup.entries()].map(([id, ps]) => ({ id, label: glabel(id), ps })).sort((a, b) => a.label.localeCompare(b.label));
  }, [privs.data, search, readOnly, only, picked]);

  // Read only: how many of each group's privileges are held, whatever the filters.
  const held = useMemo(() => {
    const m = new Map<string, { n: number; of: number }>();
    for (const p of privs.data?.privileges ?? []) {
      const s = m.get(p.group) ?? { n: 0, of: 0 };
      s.of += 1;
      if (picked.has(p.id)) s.n += 1;
      m.set(p.group, s);
    }
    return m;
  }, [privs.data, picked]);

  const toggle = (ids: string[], on: boolean) => {
    const next = new Set(picked);
    ids.forEach((id) => (on ? next.add(id) : next.delete(id)));
    onChange?.(next);
  };
  const searching = search.trim().length > 0;
  // Read only: boxes that show a state but can't be changed (not greyed out like disabled ones).
  const box = cn("size-4 accent-[var(--color-cable)]", readOnly && "pointer-events-none");

  return (
    <div>
      <div className={cn("mb-2", readOnly && "flex flex-wrap items-center gap-x-4 gap-y-2")}>
        <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={tr("Search privileges")} aria-label={tr("Search privileges")} className={readOnly ? "max-w-xs" : undefined} />
        {readOnly && <Switch size="sm" checked={only} onChange={setOnly} label={tr("Only this role's privileges")} />}
      </div>
      <ErrorNotice error={privs.error} />
      {privs.isPending && vc && <p className="text-sm text-muted">{tr("Loading…")}</p>}
      {privs.data && groups.length === 0 && <p className="text-sm text-muted">{tr("No privileges match.")}</p>}
      {groups.length > 0 && (
        <ul className={cn("divide-y divide-line rounded-md border border-line text-sm", !readOnly && "max-h-[22rem] overflow-y-auto")}>
          {groups.map((g) => {
            const count = readOnly ? (held.get(g.id) ?? { n: 0, of: 0 }) : { n: g.ps.filter((p) => picked.has(p.id)).length, of: g.ps.length };
            const expanded = searching || open.has(g.id);
            return (
              <li key={g.id}>
                <div className="flex items-center gap-2 px-3 py-2">
                  <input
                    type="checkbox"
                    aria-label={tr("All of {group}", { group: g.label })}
                    checked={count.of > 0 && count.n === count.of}
                    ref={(el) => {
                      if (el) el.indeterminate = count.n > 0 && count.n < count.of;
                    }}
                    readOnly={readOnly}
                    tabIndex={readOnly ? -1 : undefined}
                    onChange={readOnly ? undefined : (e) => toggle(g.ps.map((p) => p.id), e.target.checked)}
                    className={box}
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
                    <span className="truncate font-mono text-xs text-muted">{g.id}</span>
                    <span className="ml-auto shrink-0 text-xs text-muted tabular-nums">
                      {count.n}/{count.of}
                    </span>
                    <Icon name={expanded ? "chevron-up" : "chevron-down"} className="size-4 shrink-0 text-muted" />
                  </button>
                </div>
                {expanded && (
                  <ul className="pb-2">
                    {g.ps.map((p) => {
                      const Row = readOnly ? "div" : "label";
                      return (
                        <li key={p.id}>
                          <Row className={cn("flex items-start gap-2 py-1 pr-3 pl-9", !readOnly && "cursor-pointer hover:bg-ink/5")}>
                            <input
                              type="checkbox"
                              aria-label={readOnly ? p.label || p.id : undefined}
                              checked={picked.has(p.id)}
                              readOnly={readOnly}
                              tabIndex={readOnly ? -1 : undefined}
                              onChange={readOnly ? undefined : (e) => toggle([p.id], e.target.checked)}
                              className={cn("mt-0.5", box)}
                            />
                            <span className="min-w-0">
                              <span className={cn("block", readOnly && !picked.has(p.id) && "text-muted")}>{p.label || p.id}</span>
                              <span className="block truncate text-xs text-muted" title={p.summary}>
                                <span className="font-mono">{p.id}</span>
                                {p.summary && p.summary !== p.label ? ` · ${p.summary}` : ""}
                              </span>
                            </span>
                          </Row>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function RoleDialog({ initial, onClose }: { initial: { vc?: string; role?: At<Role>; clone?: boolean }; onClose: () => void }) {
  const vcs = useVcenters();
  const connected = (vcs.data ?? []).filter((v) => v.connected);
  const [chosen, setVc] = useState(initial.vc ?? "");
  const vc = chosen || (connected.length === 1 ? connected[0].id : "");
  const role = initial.role;
  const creating = !role || !!initial.clone;
  const [name, setName] = useState(role ? (initial.clone ? tr("Copy of {name}", { name: role.label || role.name }).slice(0, 80) : role.name) : "");
  const [picked, setPicked] = useState<Set<string>>(() => new Set(role?.privilege_ids ?? []));
  const privs = usePrivileges(vc);
  const ids = [...picked].filter((p) => !ALWAYS.includes(p));
  const changed = creating || name.trim() !== role?.name || ids.length !== role.privilege_ids.filter((p) => !ALWAYS.includes(p)).length || ids.some((p) => !role.privilege_ids.includes(p));
  const valid = !!vc && nameOk(name) && changed && !!privs.data;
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
      <div className="space-y-4">
        {!initial.vc && connected.length > 1 && (
          <Field label={tr("Workload domain")}>{(id) => <Picker id={id} value={vc} onChange={setVc} options={connected.map((v) => ({ value: v.id, label: v.label }))} placeholder={tr("Choose a vCenter")} />}</Field>
        )}
        <Field label={tr("Name")}>{(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoFocus />}</Field>
        <div>
          <div className="mb-1.5 flex items-center gap-3">
            <span className="text-sm font-medium">{tr("Privileges")}</span>
            <span className="text-xs text-muted">{tr("{n} chosen · System.Anonymous, System.Read and System.View are always included", { n: ids.length })}</span>
          </div>
          <PrivilegeTree vc={vc} picked={picked} onChange={setPicked} />
        </div>
      </div>
    </PlatformAction>
  );
}
