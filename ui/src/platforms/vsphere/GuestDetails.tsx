/** Guest network adapters and file systems of a powered-on VM, as VMware Tools reports them. */
import { SimpleTable } from "@/components/SimpleTable";
import { Card } from "@/components/ui";
import { tr } from "@/lib/i18n";
import { Usage } from "../vcf/common";
import { type GuestFilesystems, type GuestInterface, bytes, useVs } from "./api";

const heading = "px-5 pt-4 pb-1 text-xs font-medium tracking-wide text-muted uppercase";

export function GuestDetailsCard({ vc, vm, nicLabels }: { vc: string; vm: string; nicLabels: Record<string, string | undefined> }) {
  const base = `vcenter/vm/${encodeURIComponent(vm)}/guest`;
  const nics = useVs<GuestInterface[]>(vc, `${base}/networking/interfaces`, { retry: false, refetchInterval: 60_000 });
  const fs = useVs<GuestFilesystems>(vc, `${base}/local-filesystem`, { retry: false, refetchInterval: 60_000 });
  const adapters = (nics.data ?? []).map((n, i) => ({
    key: n.mac_address ?? `#${i}`,
    label: (n.nic && nicLabels[n.nic]) || tr("Adapter {n}", { n: i + 1 }),
    mac: n.mac_address,
    ips: (n.ip?.ip_addresses ?? []).filter((a) => a.state !== "INVALID").map((a) => `${a.ip_address}/${a.prefix_length}`),
  }));
  const mounts = Object.entries(fs.data ?? {})
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([mount, f]) => ({ mount, ...f, used: Math.max(0, f.capacity - f.free_space) }));
  const none = (q: { isPending: boolean }) => (q.isPending ? tr("Loading…") : tr("Not reported by VMware Tools."));
  return (
    <Card flush title={tr("Guest networking and storage")}>
      <h3 className={heading}>{tr("Network adapters")}</h3>
      <SimpleTable
        rows={adapters}
        rowKey={(a) => a.key}
        empty={none(nics)}
        minWidth="26rem"
        columns={[
          { key: "adapter", header: tr("Adapter"), width: "10.5rem", cell: (a) => <span className="font-medium">{a.label}</span>, title: (a) => a.label },
          { key: "mac", header: tr("MAC address"), width: "9.75rem", mono: true, cell: (a) => a.mac ?? "—" },
          {
            key: "ips",
            header: tr("IP addresses"),
            wrap: true,
            cell: (a) =>
              a.ips.length > 0 ? (
                <ul className="min-w-0 font-mono text-[12.5px]">
                  {a.ips.map((ip) => (
                    <li key={ip} className="truncate" title={ip}>
                      {ip}
                    </li>
                  ))}
                </ul>
              ) : (
                <span className="text-muted">{tr("No IP address")}</span>
              ),
          },
        ]}
      />
      <h3 className={`${heading} border-t border-line`}>{tr("File systems")}</h3>
      <SimpleTable
        rows={mounts}
        rowKey={(m) => m.mount}
        empty={none(fs)}
        minWidth="26rem"
        columns={[
          { key: "mount", header: tr("Mount point"), mono: true, cell: (m) => m.mount },
          { key: "type", header: tr("Type"), width: "5.5rem", cell: (m) => m.filesystem ?? "—" },
          {
            key: "usage",
            header: tr("Usage"),
            width: "14rem",
            wrap: true,
            cell: (m) => <Usage pct={m.capacity > 0 ? Math.round((m.used / m.capacity) * 100) : null} text={tr("{used} of {total}", { used: bytes(m.used), total: bytes(m.capacity) })} />,
          },
        ]}
      />
    </Card>
  );
}
