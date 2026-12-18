/**
 * Port forwarding on a floating IP (Neutron `floating-ip-port-forwarding`): one public address
 * shared by several instances, each reached on its own external port. The floating IP itself
 * must not be associated with a port.
 */
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { Dialog } from "@/components/Dialog";
import { Picker } from "@/components/Picker";
import { useToast } from "@/components/Toast";
import { Button, ErrorNotice, Field, Icon, Input, Mono } from "@/components/ui";
import { useNeutronExtensions } from "@/lib/neutron";
import { type FloatingIp, type Port, os, useInvalidate, useOsList } from "@/lib/os";
import { tr } from "@/lib/i18n";

export interface PortForwarding {
  id: string;
  protocol: "tcp" | "udp" | string;
  internal_ip_address: string;
  internal_port?: number | null;
  external_port?: number | null;
  internal_port_range?: string | null;
  external_port_range?: string | null;
  internal_port_id: string;
  description?: string;
}

/** Whether the cloud has port forwarding, and port ranges / descriptions on it. */
export function usePortForwardingSupport() {
  const ext = useNeutronExtensions();
  return {
    on: !!ext.data?.has("floating-ip-port-forwarding"),
    ranges: !!ext.data?.has("floating-ip-port-forwarding-port-ranges"),
    description: !!ext.data?.has("floating-ip-port-forwarding-description"),
  };
}

/** "80" or "8000:8010" (with ranges); null when invalid. */
export function parsePorts(s: string, ranges: boolean): { single: number } | { range: string } | null {
  const v = s.trim();
  const ok = (n: number) => Number.isInteger(n) && n >= 1 && n <= 65535;
  if (/^\d+$/.test(v)) return ok(Number(v)) ? { single: Number(v) } : null;
  const m = ranges ? /^(\d+):(\d+)$/.exec(v) : null;
  if (!m) return null;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return ok(a) && ok(b) && a < b ? { range: `${a}:${b}` } : null;
}

const span = (p: { single: number } | { range: string }) => ("single" in p ? 1 : Number(p.range.split(":")[1]) - Number(p.range.split(":")[0]) + 1);

const asRange = (p: { single: number } | { range: string }) => ("single" in p ? String(p.single) : p.range);

const show = (single?: number | null, range?: string | null) => range ?? (single != null ? String(single) : "—");

export function PortForwardingDialog({
  fip,
  ports,
  serverName,
  onClose,
}: {
  fip: FloatingIp;
  /** Ports the rules may point to (the floating IP's project). */
  ports: Port[];
  serverName: (port: Port) => string | undefined;
  onClose: () => void;
}) {
  const support = usePortForwardingSupport();
  const path = `floatingips/${fip.id}/port_forwardings`;
  const rules = useOsList<PortForwarding>("network", path, "port_forwardings");
  const invalidate = useInvalidate();
  const toast = useToast();
  const [protocol, setProtocol] = useState("tcp");
  const [portId, setPortId] = useState("");
  const [ip, setIp] = useState("");
  const [external, setExternal] = useState("");
  const [internal, setInternal] = useState("");
  const [description, setDescription] = useState("");

  const candidates = ports.filter((p) => p.device_owner.startsWith("compute:") && p.fixed_ips.some((f) => !f.ip_address.includes(":")));
  const port = candidates.find((p) => p.id === portId);
  const v4 = port?.fixed_ips.filter((f) => !f.ip_address.includes(":")).map((f) => f.ip_address) ?? [];
  const address = ip && v4.includes(ip) ? ip : v4[0];
  const ext = parsePorts(external, support.ranges);
  // The internal port defaults to the external one.
  const int = internal.trim() ? parsePorts(internal, support.ranges) : ext;
  const sizes = ext && int ? span(ext) === span(int) || span(int) === 1 : true;
  const clash =
    !!ext &&
    (rules.data ?? []).some((r) => {
      if (r.protocol !== protocol) return false;
      const [lo, hi] = r.external_port_range ? r.external_port_range.split(":").map(Number) : [r.external_port ?? -1, r.external_port ?? -1];
      const [a, b] = "single" in ext ? [ext.single, ext.single] : ext.range.split(":").map(Number);
      return a <= hi && lo <= b;
    });
  const ready = !!port && !!address && !!ext && !!int && sizes && !clash;

  const add = useMutation({
    mutationFn: () => {
      if (!ready || !ext || !int || !port || !address) throw new Error(tr("Fill in the rule first"));
      return os.post("network", path, {
        port_forwarding: {
          protocol,
          internal_port_id: port.id,
          internal_ip_address: address,
          // Neutron doesn't mix the two forms: with a range on either side, both are ranges ("N" or "N:M").
          ...("single" in ext && "single" in int
            ? { external_port: ext.single, internal_port: int.single }
            : { external_port_range: asRange(ext), internal_port_range: asRange(int) }),
          ...(support.description && description.trim() ? { description: description.trim() } : {}),
        },
      });
    },
    onSuccess: () => {
      toast(tr("Port forwarding added"));
      setExternal("");
      setInternal("");
      setDescription("");
      invalidate("network");
    },
  });
  const del = useMutation({
    mutationFn: (r: PortForwarding) => os.del("network", `${path}/${r.id}`),
    onSuccess: () => {
      toast(tr("Port forwarding removed"));
      invalidate("network");
    },
  });
  const portLabel = (id: string) => {
    const p = ports.find((x) => x.id === id);
    return p ? (serverName(p) ?? p.name) || p.id.slice(0, 8) : id.slice(0, 8);
  };

  return (
    <Dialog
      open
      onClose={onClose}
      size="lg"
      title={tr("Port forwarding on {address}", { address: fip.floating_ip_address })}
      description={tr("Each rule sends traffic arriving on an external port of this address to a port of an instance. The address itself stays unassociated.")}
      onSubmit={() => ready && add.mutate()}
      footer={
        <>
          <Button type="button" onClick={onClose}>
            {tr("Close")}
          </Button>
          <Button type="submit" variant="primary" busy={add.isPending} disabled={!ready}>
            <Icon name="plus" />
            {tr("Add rule")}
          </Button>
        </>
      }
    >
      <ErrorNotice error={rules.error ?? del.error} />
      <div className="overflow-hidden rounded-md border border-line">
        <table className="w-full text-sm">
          <thead className="bg-surface text-left text-xs text-muted">
            <tr>
              <th className="px-3 py-2 font-medium">{tr("Protocol")}</th>
              <th className="px-3 py-2 font-medium">{tr("External port")}</th>
              <th className="px-3 py-2 font-medium">{tr("Goes to")}</th>
              {support.description && <th className="hidden px-3 py-2 font-medium sm:table-cell">{tr("Description")}</th>}
              <th className="w-10" />
            </tr>
          </thead>
          <tbody>
            {rules.isPending && (
              <tr>
                <td colSpan={5} className="px-3 py-4 text-center text-muted">
                  {tr("Loading…")}
                </td>
              </tr>
            )}
            {rules.data?.length === 0 && (
              <tr>
                <td colSpan={5} className="px-3 py-4 text-center text-muted">
                  {tr("No rules yet.")}
                </td>
              </tr>
            )}
            {rules.data?.map((r) => (
              <tr key={r.id} className="border-t border-line">
                <td className="px-3 py-2 uppercase">{r.protocol}</td>
                <td className="px-3 py-2">
                  <Mono>{show(r.external_port, r.external_port_range)}</Mono>
                </td>
                <td className="px-3 py-2">
                  {portLabel(r.internal_port_id)}{" "}
                  <Mono>
                    {r.internal_ip_address}:{show(r.internal_port, r.internal_port_range)}
                  </Mono>
                </td>
                {support.description && <td className="hidden px-3 py-2 text-muted sm:table-cell">{r.description || "—"}</td>}
                <td className="px-1 py-1 text-right">
                  <button
                    type="button"
                    onClick={() => del.mutate(r)}
                    disabled={del.isPending}
                    aria-label={tr("Remove rule {v}", { v: `${r.protocol} ${show(r.external_port, r.external_port_range)}` })}
                    className="rounded-md p-1.5 text-muted hover:bg-led-red/10 hover:text-led-red"
                  >
                    <Icon name="trash" />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h3 className="pt-2 text-sm font-semibold">{tr("New rule")}</h3>
      <div className="grid gap-4 sm:grid-cols-[7rem_minmax(0,1fr)]">
        <Field label={tr("Protocol")}>
          {(id) => (
            <Picker
              id={id}
              value={protocol}
              onChange={setProtocol}
              options={[
                { value: "tcp", label: "TCP" },
                { value: "udp", label: "UDP" },
              ]}
            />
          )}
        </Field>
        <Field label={tr("Instance port")} hint={candidates.length === 0 ? tr("No instance port in this floating IP's project.") : undefined}>
          {(id) => (
            <Picker
              id={id}
              value={portId}
              onChange={(v) => {
                setPortId(v);
                setIp("");
              }}
              searchable
              placeholder={tr("Choose an instance port")}
              options={candidates.map((p) => ({
                value: p.id,
                label: (serverName(p) ?? p.name) || p.id.slice(0, 8),
                description: p.fixed_ips.map((f) => f.ip_address).join(", "),
              }))}
            />
          )}
        </Field>
      </div>
      {v4.length > 1 && (
        <Field label={tr("Internal address")}>
          {(id) => <Picker id={id} value={address ?? ""} onChange={setIp} options={v4.map((a) => ({ value: a, label: a }))} />}
        </Field>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          label={tr("External port")}
          hint={
            external && !ext ? (
              <span className="text-led-red">{support.ranges ? tr("A port (1–65535) or a range like 8000:8010.") : tr("A port from 1 to 65535.")}</span>
            ) : clash ? (
              <span className="text-led-red">{tr("Already forwarded on this address.")}</span>
            ) : support.ranges ? (
              tr("A port, or a range like 8000:8010.")
            ) : undefined
          }
        >
          {(id) => <Input id={id} inputMode="numeric" value={external} onChange={(e) => setExternal(e.target.value)} placeholder="2222" className="font-mono" />}
        </Field>
        <Field
          label={tr("Internal port")}
          hint={
            internal && !int ? (
              <span className="text-led-red">{tr("Not a valid port.")}</span>
            ) : !sizes ? (
              <span className="text-led-red">{tr("A range must have as many ports as the external one.")}</span>
            ) : (
              tr("Defaults to the external port.")
            )
          }
        >
          {(id) => <Input id={id} inputMode="numeric" value={internal} onChange={(e) => setInternal(e.target.value)} placeholder={external || "22"} className="font-mono" />}
        </Field>
      </div>
      {support.description && (
        <Field label={tr("Description")}>{(id) => <Input id={id} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="ssh to web-1" />}</Field>
      )}
      <ErrorNotice error={add.error} />
    </Dialog>
  );
}
