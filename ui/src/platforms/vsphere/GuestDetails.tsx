/** Guest network adapters and file systems of a powered-on VM, as VMware Tools reports them. */
import { Card, Mono } from "@/components/ui";
import { tr } from "@/lib/i18n";
import { Usage } from "../vcf/common";
import { type GuestFilesystems, type GuestInterface, bytes, useVs } from "./api";

export function GuestDetailsCard({ vc, vm, nicLabels }: { vc: string; vm: string; nicLabels: Record<string, string | undefined> }) {
  const base = `vcenter/vm/${encodeURIComponent(vm)}/guest`;
  const nics = useVs<GuestInterface[]>(vc, `${base}/networking/interfaces`, { retry: false, refetchInterval: 60_000 });
  const fs = useVs<GuestFilesystems>(vc, `${base}/local-filesystem`, { retry: false, refetchInterval: 60_000 });
  const mounts = Object.entries(fs.data ?? {}).sort(([a], [b]) => a.localeCompare(b));
  const none = (q: { isPending: boolean }) => <p className="text-sm text-muted">{q.isPending ? tr("Loading…") : tr("Not reported by VMware Tools.")}</p>;
  return (
    <Card title={tr("Guest networking and storage")}>
      <h3 className="mb-2 text-xs font-medium tracking-wide text-muted uppercase">{tr("Network adapters")}</h3>
      {nics.data && nics.data.length > 0 ? (
        <ul className="space-y-2 text-sm">
          {nics.data.map((n, i) => {
            const ips = (n.ip?.ip_addresses ?? []).filter((a) => a.state !== "INVALID");
            return (
              <li key={n.mac_address ?? i} className="min-w-0">
                <div className="flex justify-between gap-3">
                  <span className="truncate font-medium">{(n.nic && nicLabels[n.nic]) || tr("Adapter {n}", { n: i + 1 })}</span>
                  {n.mac_address && <Mono className="text-xs text-muted">{n.mac_address}</Mono>}
                </div>
                {ips.length > 0 ? (
                  <ul className="mt-0.5">
                    {ips.map((a) => (
                      <li key={a.ip_address}>
                        <Mono className="text-xs">
                          {a.ip_address}/{a.prefix_length}
                        </Mono>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-xs text-muted">{tr("No IP address")}</p>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        none(nics)
      )}
      <h3 className="mt-5 mb-2 text-xs font-medium tracking-wide text-muted uppercase">{tr("File systems")}</h3>
      {mounts.length > 0 ? (
        <ul className="space-y-3">
          {mounts.map(([mount, f]) => {
            const used = Math.max(0, f.capacity - f.free_space);
            return (
              <li key={mount}>
                <div className="mb-0.5 flex justify-between gap-3 text-sm">
                  <Mono className="truncate">{mount}</Mono>
                  {f.filesystem && <span className="text-xs text-muted">{f.filesystem}</span>}
                </div>
                <Usage
                  pct={f.capacity > 0 ? Math.round((used / f.capacity) * 100) : null}
                  text={tr("{used} of {total} used", { used: bytes(used), total: bytes(f.capacity) })}
                />
              </li>
            );
          })}
        </ul>
      ) : (
        none(fs)
      )}
    </Card>
  );
}
