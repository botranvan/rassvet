/**
 * Permissions on an inventory object (server routes `/api/platform/vim/<vc>/roles` and
 * `/api/platform/vim/<vc>/permissions/<type>/<id>`): who has which vCenter role on it, set
 * here or inherited from a parent, with adding and removing a user's or group's permission.
 */
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Dialog } from "@/components/Dialog";
import { Picker } from "@/components/Picker";
import { Badge, Button, ErrorNotice, Field, Icon, Input, Switch } from "@/components/ui";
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

/** `DOMAIN\name` or `name@domain` (what the server accepts). */
const principalOk = (p: string) => /^[\p{L}\p{N}._\- ]+[\\@][\p{L}\p{N}._\- ]+$/u.test(p.trim()) && p.trim().length >= 3 && p.trim().length <= 256;

export function PermissionsDialog({ target, onClose }: { target: PermissionTarget; onClose: () => void }) {
  const { vc, type, id, name } = target;
  const [sub, setSub] = useState<{ kind: "add" } | { kind: "remove"; p: Permission } | null>(null);
  const roles = useQuery({ queryKey: ["vsphere", vc, "vim:roles"], queryFn: () => vim.get<Role[]>(vc, "roles"), staleTime: 300_000, retry: false });
  const perms = useQuery({
    queryKey: ["vsphere", vc, "vim:permissions", type, id],
    queryFn: () => vim.get<Permission[]>(vc, `permissions/${enc(type)}/${enc(id)}`),
    retry: false,
  });
  const roleName = (r: number) => {
    const x = roles.data?.find((y) => y.id === r);
    return x ? x.label || x.name : String(r);
  };
  const rows = perms.data ?? [];
  return (
    <>
      <Dialog
        open={!sub}
        onClose={() => !sub && onClose()}
        size="lg"
        title={tr("Permissions on {name}", { name })}
        description={tr("vCenter roles users and groups have on this object: set here, or inherited from a parent and changed there.")}
        footer={
          <>
            <Button onClick={() => setSub({ kind: "add" })} disabled={!roles.data}>
              <Icon name="shield-plus" />
              {tr("Add permission")}
            </Button>
            <Button onClick={onClose}>{tr("Close")}</Button>
          </>
        }
      >
        <ErrorNotice error={perms.error ?? roles.error} />
        {perms.isPending && <p className="text-sm text-muted">{tr("Loading…")}</p>}
        {perms.data && rows.length === 0 && <p className="text-sm text-muted">{tr("No permissions apply to this object.")}</p>}
        {rows.length > 0 && (
          <table className="w-full text-sm">
            <thead className="text-left text-muted">
              <tr className="border-b border-line">
                <th className="py-2 pr-3 font-medium">{tr("User or group")}</th>
                <th className="py-2 pr-3 font-medium">{tr("Role")}</th>
                <th className="hidden py-2 pr-3 font-medium sm:table-cell">{tr("Defined in")}</th>
                <th className="w-10 py-2">
                  <span className="sr-only">{tr("Actions")}</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((p) => (
                <tr key={`${p.entity}/${p.group}/${p.principal}`}>
                  <td className="py-1.5 pr-3">
                    <span className="flex min-w-0 items-center gap-2">
                      <Icon name={p.group ? "users" : "user"} className="size-4 shrink-0 text-muted" />
                      <span className="truncate">{p.principal}</span>
                    </span>
                  </td>
                  <td className="py-1.5 pr-3">
                    {roleName(p.role)}
                    {!p.propagate && (
                      <span className="ml-2">
                        <Badge tone="neutral">{tr("This object only")}</Badge>
                      </span>
                    )}
                  </td>
                  <td className="hidden py-1.5 pr-3 text-muted sm:table-cell">{p.inherited ? tr("Inherited from {what}", { what: `${tr(TYPE_LABEL[p.entity_type] ?? p.entity_type)} ${p.entity_name || p.entity}` }) : tr("This object")}</td>
                  <td className="py-1.5 text-right">
                    {!p.inherited && (
                      <button
                        type="button"
                        aria-label={tr("Remove permission of {name}", { name: p.principal })}
                        title={tr("Remove")}
                        className="rounded-md p-1 text-muted hover:bg-ink/5 hover:text-led-red"
                        onClick={() => setSub({ kind: "remove", p })}
                      >
                        <Icon name="trash" className="size-4" />
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Dialog>
      {sub?.kind === "add" && roles.data && <AddPermissionDialog target={target} roles={roles.data} onClose={() => setSub(null)} />}
      {sub?.kind === "remove" && (
        <PlatformAction
          scope="vsphere"
          danger
          onClose={() => setSub(null)}
          title={tr("Remove the permission of {name}?", { name: sub.p.principal })}
          submitLabel={tr("Remove")}
          done={tr("Permission of {name} removed", { name: sub.p.principal })}
          run={() => vim.del(vc, `permissions/${enc(type)}/${enc(id)}?${new URLSearchParams({ principal: sub.p.principal, group: String(sub.p.group) })}`)}
        >
          <div className="space-y-2 text-sm">
            <p>{tr("{name} loses the {role} role set on {object}; permissions inherited from parents still apply.", { name: sub.p.principal, role: roleName(sub.p.role), object: name })}</p>
            {sub.p.role === -1 && <p className="text-led-red">{tr("This is an Administrator permission: make sure someone keeps administrator access, or you may lock yourself out of this object.")}</p>}
          </div>
        </PlatformAction>
      )}
    </>
  );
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
        <Field label={tr("Role")} hint={chosen?.summary || undefined}>
          {(fid) => (
            <Picker
              id={fid}
              value={role}
              onChange={setRole}
              searchable
              options={roles.map((r) => ({ value: String(r.id), label: r.label || r.name, description: r.system ? tr("Built in") : tr("{n} privileges", { n: r.privileges }) }))}
            />
          )}
        </Field>
        <Switch size="sm" checked={propagate} onChange={setPropagate} label={tr("Propagate to children")} hint={tr("Also applies to everything inside this object (folders, clusters and their VMs).")} />
        {chosen?.id === -1 && <p className="text-sm text-led-red">{tr("Administrator gives every privilege on this object.")}</p>}
        <p className="text-xs text-muted">{tr("On a {type}.", { type: tr(TYPE_LABEL[type] ?? type) })}</p>
      </div>
    </PlatformAction>
  );
}
