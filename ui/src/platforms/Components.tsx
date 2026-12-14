import { useQuery } from "@tanstack/react-query";
import { Card, ErrorNotice, Mono, type Status, StatusDot } from "@/components/ui";
import { api } from "@/lib/api";
import { tr } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { SessionInfo } from "@/lib/session";

/** What Rassvet knows about a VMware module (`GET /api/platform/capabilities`). */
export type CapabilityState = "ok" | "not_configured" | "not_installed" | "unsupported" | "unauthorized" | "connection_failed";

interface Part {
  name: string;
  state: CapabilityState;
  version?: string;
  detail?: string;
}

export interface Capability extends Omit<Part, "name"> {
  id: string;
  label: string;
  instances?: Part[];
}

export const STATE: Record<CapabilityState, { label: string; status: Status }> = {
  ok: { label: "Available", status: "ok" },
  not_configured: { label: "Not configured", status: "off" },
  not_installed: { label: "Not installed", status: "off" },
  unsupported: { label: "Unsupported", status: "off" },
  unauthorized: { label: "Unauthorized", status: "warn" },
  connection_failed: { label: "Connection failed", status: "error" },
};

export function useCapabilities(session: SessionInfo) {
  return useQuery({
    queryKey: ["platform-capabilities", session.cloud.id],
    queryFn: async () => (await api.get<{ modules: Capability[] }>("/platform/capabilities")).modules,
    enabled: session.platform !== "openstack",
    staleTime: 5 * 60_000,
  });
}

function Row({ part, label, nested }: { part: Part; label: string; nested?: boolean }) {
  const s = STATE[part.state];
  return (
    <div className={cn("grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-0.5 md:grid-cols-[minmax(0,12rem)_9rem_6rem_minmax(0,1fr)]", nested ? "py-1.5 text-xs" : "py-2.5 text-sm")}>
      <span className={nested ? "truncate pl-5 text-muted" : "truncate font-medium"} title={label}>
        {label}
      </span>
      <StatusDot status={s.status} label={s.label} />
      <span className="hidden truncate text-muted md:block">{part.version ? <Mono>{part.version}</Mono> : "—"}</span>
      <span className="col-span-2 min-w-0 break-words text-muted md:col-span-1">{part.detail ?? ""}</span>
    </div>
  );
}

/** The cloud's VMware modules and their state, for the overview page. */
export function ComponentsCard({ session }: { session: SessionInfo }) {
  const caps = useCapabilities(session);
  return (
    <Card title={tr("Components")}>
      <ErrorNotice error={caps.error} />
      {caps.isPending && <p className="text-sm text-muted">{tr("Loading…")}</p>}
      <div className="divide-y divide-line">
        {caps.data?.map((m) => (
          <div key={m.id}>
            <Row part={{ ...m, name: m.label }} label={tr(m.label)} />
            {m.instances?.map((i) => <Row key={i.name} part={i} label={i.name} nested />)}
          </div>
        ))}
      </div>
    </Card>
  );
}
