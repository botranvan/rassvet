/**
 * Permissions on an inventory object (server routes `/api/platform/vim/<vc>/roles` and
 * `/api/platform/vim/<vc>/permissions/<type>/<id>`): who has which vCenter role on it, set
 * here or inherited from a parent. A tab of the object's page: a permission set here opens
 * from its name (change the role) or from its ⋮ menu (change the role, remove).
 */
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { type Column, DataTable } from "@/components/DataTable";
import { Picker } from "@/components/Picker";
import { Button, ErrorNotice, Field, Icon, Input, Switch } from "@/components/ui";
import { tr } from "@/lib/i18n";
import { PlatformAction } from "../vcf/common";
import { vim } from "./api";

const enc = encodeURIComponent;

export type PermissionTarget = { vc: string; type: string; id: string; name: string };

type Role = { id: number; name: string; label: string; summary: string; system: boolean; privileges: number };
type Permission = { principal: string; group: boolean; role: number; propagate: boolean; entity: string; entity_type: string; entity_name: string; inherited: boolean };

const TYPE_LABEL: Record<string, string> = {
  Folder: "folder",
  Datacenter: "datacenter",
  ClusterComputeResource: "cluster",
  HostSystem: "host",
  ResourcePool: "resource pool",
  Datastore: "datastore",
  VirtualMachine: "virtual machine",
};
const typeLabel = (t: string) => tr(TYPE_LABEL[t] ?? t);

/** `DOMAIN\name` or `name@domain` (what the server accepts). */
const principalOk = (p: string) => /^[\p{L}\p{N}._\- ]+[\\@][\p{L}\p{N}._\- ]+$/u.test(p.trim()) && p.trim().length >= 3 && p.trim().length <= 256;

/** A principal the server takes back to change or remove its permission (`permissions::principal_ok`). */
const changeable = (p: string) => {
  const t = p.trim();
  return t.length >= 3 && t.length <= 256 && /[\\@]/.test(t) && /^[\p{L}\p{N}._\-@\\ ]+$/u.test(t) && !/^[\\@]|[\\@]$/.test(t);
};

/** `DOMAIN\name` and `name@domain` as the name and its domain. */
function split(p: string) {
  const i = p.indexOf("\\");
  if (i > 0) return { who: p.slice(i + 1), domain: p.slice(0, i) };
  const j = p.lastIndexOf("@");
  if (j > 0) return { who: p.slice(0, j), domain: p.slice(j + 1) };
  return { who: p, domain: "" };
}

function useRoles(vc: string) {
  return useQuery({ queryKey: ["vsphere", vc, "vim:roles"], queryFn: () => vim.get<Role[]>(vc, "roles"), staleTime: 300_000, retry: false });
}

type Op = { kind: "add" } | { kind: "edit" | "remove"; p: Permission };

/** The permissions tab of an object's page. */
export function PermissionsPanel({ target }: { target: PermissionTarget }) {
  const { vc, type, id, name } = target;
  const [scope, setScope] = useState("");
  const [op, setOp] = useState<Op | null>(null);
  const roles = useRoles(vc);
  const perms = useQuery({
    queryKey: ["vsphere", vc, "vim:permissions", type, id],
    queryFn: () => vim.get<Permission[]>(vc, `permissions/${enc(type)}/${enc(id)}`),
    retry: false,
  });
  const roleName = (r: number) => {
    const x = roles.data?.find((y) => y.id === r);
    return x ? x.label || x.name : String(r);
  };
  const applies = (p: Permission) => (p.propagate ? tr("This object and its children") : tr("This object only"));
  const origin = (p: Permission) => (p.inherited ? tr("Inherited from the {type}", { type: typeLabel(p.entity_type) }) : tr("Set on this object"));
  const rows = perms.data?.filter((p) => !scope || (scope === "inherited") === p.inherited);
  const columns: Column<Permission>[] = [
    {
      key: "principal",
      header: tr("User or group"),
      cell: (p) => {
        const { who, domain } = split(p.principal);
        return (
          <span className="flex min-w-0 items-center gap-3">
            <span className="grid size-8 shrink-0 place-items-center rounded-full bg-ink/6 text-muted">
              <Icon name={p.group ? "users" : "user"} className="size-4" />
            </span>
            <span className="min-w-0">
              {!p.inherited && changeable(p.principal) ? (
                <button type="button" onClick={() => setOp({ kind: "edit", p })} className="block max-w-full truncate text-left font-medium text-cable hover:underline">
                  {who}
                </button>
              ) : (
                <span className="block truncate font-medium">{who}</span>
              )}
              <span className="block truncate text-xs text-muted">{[domain, p.group ? tr("Group") : tr("User")].filter(Boolean).join(" · ")}</span>
            </span>
          </span>
        );
      },
      value: (p) => p.principal,
    },
    {
      key: "role",
      header: tr("Role"),
      width: "15rem",
      cell: (p) => (
        <span className="block min-w-0">
          <span className="block truncate font-medium">{roleName(p.role)}</span>
          <span className="block truncate text-xs text-muted">{applies(p)}</span>
        </span>
      ),
      value: (p) => roleName(p.role),
      csv: (p) => `${roleName(p.role)} (${applies(p)})`,
    },
    {
      key: "defined",
      header: tr("Defined in"),
      width: "14rem",
      hideBelow: "md",
      cell: (p) => (
        <span className="block min-w-0">
          <span className="block truncate">{p.inherited ? p.entity_name || p.entity : name}</span>
          <span className="block truncate text-xs text-muted">{origin(p)}</span>
        </span>
      ),
      value: (p) => (p.inherited ? p.entity_name || p.entity : name),
      csv: (p) => (p.inherited ? tr("Inherited from {what}", { what: `${typeLabel(p.entity_type)} ${p.entity_name || p.entity}` }) : tr("This object")),
    },
  ];
  const close = () => setOp(null);
  return (
    <>
      <p className="mb-4 max-w-3xl text-sm text-muted">{tr("vCenter roles users and groups have on this object: set here, or inherited from a parent and changed there.")}</p>
      <ErrorNotice error={perms.error ?? roles.error} className="mb-4" />
      {!perms.error && (
        <DataTable
          rows={rows}
          columns={columns}
          rowKey={(p) => `${p.entity}/${p.group}/${p.principal}`}
          loading={perms.isPending}
          tableId="vs-permissions"
          noun={tr("permissions")}
          rowLabel={(p) => p.principal}
          empty={scope ? tr("None of the permissions here match.") : tr("No permissions apply to this object.")}
          onRefresh={() => perms.refetch()}
          refreshing={perms.isFetching}
          toolbar={
            <>
              <Picker
                value={scope}
                onChange={setScope}
                size="sm"
                aria-label={tr("Defined in")}
                className="w-48"
                options={[
                  { value: "", label: tr("All permissions") },
                  { value: "here", label: tr("Set on this object") },
                  { value: "inherited", label: tr("Inherited") },
                ]}
              />
              <Button className="h-9" onClick={() => setOp({ kind: "add" })} disabled={!roles.data}>
                <Icon name="shield-plus" />
                {tr("Add permission")}
              </Button>
            </>
          }
          rowActions={(p) =>
            p.inherited
              ? []
              : [
                  { label: tr("Change role"), icon: "pencil", disabled: !changeable(p.principal) && tr("Change it in the vSphere Client"), onSelect: () => setOp({ kind: "edit", p }) },
                  "-",
                  { label: tr("Remove"), icon: "trash", danger: true, disabled: !changeable(p.principal) && tr("Change it in the vSphere Client"), onSelect: () => setOp({ kind: "remove", p }) },
                ]
          }
        />
      )}
      {op?.kind === "add" && roles.data && <AddPermissionDialog target={target} roles={roles.data} onClose={close} />}
      {op?.kind === "edit" && roles.data && <ChangeRoleDialog target={target} roles={roles.data} p={op.p} onClose={close} />}
      {op?.kind === "remove" && (
        <PlatformAction
          scope="vsphere"
          danger
          onClose={close}
          title={tr("Remove the permission of {name}?", { name: op.p.principal })}
          submitLabel={tr("Remove")}
          done={tr("Permission of {name} removed", { name: op.p.principal })}
          run={() => vim.del(vc, `permissions/${enc(type)}/${enc(id)}?${new URLSearchParams({ principal: op.p.principal, group: String(op.p.group) })}`)}
        >
          <div className="space-y-2 text-sm">
            <p>{tr("{name} loses the {role} role set on {object}; permissions inherited from parents still apply.", { name: op.p.principal, role: roleName(op.p.role), object: name })}</p>
            {op.p.role === -1 && <p className="text-led-red">{tr("This is an Administrator permission: make sure someone keeps administrator access, or you may lock yourself out of this object.")}</p>}
          </div>
        </PlatformAction>
      )}
    </>
  );
}

/** A role's summary when it says more than its name (custom roles repeat the name). */
const summary = (r: Role | undefined) => (r?.summary && r.summary !== (r.label || r.name) ? r.summary : undefined);

function roleOptions(roles: Role[]) {
  return roles.map((r) => ({ value: String(r.id), label: r.label || r.name, description: r.system ? tr("Built in") : tr("{n} privileges", { n: r.privileges }) }));
}

function AddPermissionDialog({ target, roles, onClose }: { target: PermissionTarget; roles: Role[]; onClose: () => void }) {
  const { vc, type, id, name } = target;
  const [principal, setPrincipal] = useState("");
  const [group, setGroup] = useState(false);
  const readOnly = roles.find((r) => r.name === "ReadOnly")?.id ?? roles[0]?.id ?? -2;
  const [role, setRole] = useState(String(readOnly));
  const [propagate, setPropagate] = useState(true);
  const ok = principalOk(principal);
  const chosen = roles.find((r) => String(r.id) === role);
  return (
    <PlatformAction
      scope="vsphere"
      danger={chosen?.id === -1}
      onClose={onClose}
      title={tr("Add permission on {name}", { name })}
      description={tr("Gives a vCenter SSO user or group a role on this object. A permission it already has here is replaced.")}
      submitLabel={tr("Add")}
      canSubmit={ok && !!chosen}
      done={tr("{name} now has the {role} role", { name: principal.trim(), role: chosen?.label || chosen?.name || "" })}
      run={() => vim.post(vc, `permissions/${enc(type)}/${enc(id)}`, { principal: principal.trim(), group, role: Number(role), propagate })}
    >
      <div className="space-y-4">
        <Field label={tr("User or group")} hint={principal && !ok ? tr("As DOMAIN\\name or name@domain, e.g. VSPHERE.LOCAL\\vm-operators.") : tr("As vCenter knows it, e.g. VSPHERE.LOCAL\\vm-operators or ops@rainpole.io.")}>
          {(fid) => <Input id={fid} value={principal} onChange={(e) => setPrincipal(e.target.value)} maxLength={256} autoFocus autoComplete="off" />}
        </Field>
        <Switch size="sm" checked={group} onChange={setGroup} label={tr("This is a group")} />
        <Field label={tr("Role")} hint={summary(chosen)}>
          {(fid) => <Picker id={fid} value={role} onChange={setRole} searchable options={roleOptions(roles)} />}
        </Field>
        <Switch size="sm" checked={propagate} onChange={setPropagate} label={tr("Propagate to children")} hint={tr("Also applies to everything inside this object (folders, clusters and their VMs).")} />
        {chosen?.id === -1 && <p className="text-sm text-led-red">{tr("Administrator gives every privilege on this object.")}</p>}
        <p className="text-xs text-muted">{tr("On a {type}.", { type: typeLabel(type) })}</p>
      </div>
    </PlatformAction>
  );
}

/** The role (and propagation) of a permission set on this object: vCenter replaces it. */
function ChangeRoleDialog({ target, roles, p, onClose }: { target: PermissionTarget; roles: Role[]; p: Permission; onClose: () => void }) {
  const { vc, type, id, name } = target;
  const [role, setRole] = useState(String(p.role));
  const [propagate, setPropagate] = useState(p.propagate);
  const chosen = roles.find((r) => String(r.id) === role);
  const losesAdmin = p.role === -1 && chosen?.id !== -1;
  return (
    <PlatformAction
      scope="vsphere"
      danger={chosen?.id === -1 || losesAdmin}
      onClose={onClose}
      title={tr("Change the role of {name}", { name: p.principal })}
      description={tr("On {object}. Permissions inherited from parents are changed where they are set.", { object: name })}
      submitLabel={tr("Save")}
      canSubmit={!!chosen && (chosen.id !== p.role || propagate !== p.propagate)}
      done={tr("{name} now has the {role} role", { name: p.principal, role: chosen?.label || chosen?.name || "" })}
      run={() => vim.post(vc, `permissions/${enc(type)}/${enc(id)}`, { principal: p.principal, group: p.group, role: Number(role), propagate })}
    >
      <div className="space-y-4">
        <Field label={tr("Role")} hint={summary(chosen)}>
          {(fid) => <Picker id={fid} value={role} onChange={setRole} searchable options={roleOptions(roles)} />}
        </Field>
        <Switch size="sm" checked={propagate} onChange={setPropagate} label={tr("Propagate to children")} hint={tr("Also applies to everything inside this object (folders, clusters and their VMs).")} />
        {losesAdmin && <p className="text-sm text-led-red">{tr("This is an Administrator permission: make sure someone keeps administrator access, or you may lock yourself out of this object.")}</p>}
        {chosen?.id === -1 && p.role !== -1 && <p className="text-sm text-led-red">{tr("Administrator gives every privilege on this object.")}</p>}
      </div>
    </PlatformAction>
  );
}
