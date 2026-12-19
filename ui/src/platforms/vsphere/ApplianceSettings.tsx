/**
 * A vCenter appliance's DNS servers, NTP servers and time synchronization (vSphere Automation
 * `appliance/networking/dns/servers`, `appliance/ntp`, `appliance/timesync`). In VCF 9.1 the
 * SDDC Manager DNS / NTP API is deprecated; these are each vCenter's own settings.
 */
import { useState } from "react";
import { Picker } from "@/components/Picker";
import { Button, Card, Detail, ErrorNotice, Field, Input, PageHeader } from "@/components/ui";
import { tr } from "@/lib/i18n";
import { PlatformAction } from "../vcf/common";
import { useVcenters, useVs, vs } from "./api";

const DNS = "appliance/networking/dns/servers";
const NTP = "appliance/ntp";
const SYNC = "appliance/timesync";

/** A host name or an IPv4 / IPv6 address. */
export const HOST = /^(?=.{1,253}$)(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)*[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$|^[0-9A-Fa-f:]{2,39}$/;
const IP = /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$|^[0-9A-Fa-f:]{2,39}$/;

/** Comma, space or line separated entries. */
const split = (s: string) => s.split(/[\s,]+/).filter(Boolean);

const SYNC_MODES = [
  { value: "NTP", label: "NTP servers" },
  { value: "HOST", label: "The ESXi host (VMware Tools)" },
  { value: "DISABLED", label: "Off" },
];

export function ApplianceSettings() {
  const vcs = useVcenters();
  const list = vcs.data?.filter((v) => v.connected) ?? [];
  const [picked, setPicked] = useState("");
  const vc = picked || list[0]?.id || "";
  const dns = useVs<{ mode: string; servers: string[] }>(vc || undefined, DNS, { retry: false });
  const ntp = useVs<string[]>(vc || undefined, NTP, { retry: false });
  const sync = useVs<string>(vc || undefined, SYNC, { retry: false });
  const [op, setOp] = useState<"dns" | "ntp" | null>(null);
  return (
    <>
      <PageHeader
        title={tr("vCenter appliance")}
        description={tr("The vCenter Server appliance's own DNS servers and clock. Wrong settings can break sign-in and certificates: check the servers answer from vCenter first.")}
        actions={
          list.length > 1 && (
            <div className="w-64">
              <Picker id="vc-appliance-vc" value={vc} onChange={setPicked} options={list.map((v) => ({ value: v.id, label: v.label }))} />
            </div>
          )
        }
      />
      <ErrorNotice error={vcs.error} className="mb-4" />
      <div className="grid items-start gap-6 lg:grid-cols-2">
        <Card title={tr("DNS servers")} actions={<Button className="h-8 px-2.5" disabled={!dns.data} onClick={() => setOp("dns")}>{tr("Edit")}</Button>}>
          <ErrorNotice error={dns.error} />
          <dl>
            <Detail label={tr("Source")}>{dns.data ? (dns.data.mode === "dhcp" ? tr("DHCP") : tr("Static")) : "—"}</Detail>
            <Detail label={tr("Servers")} wrap>{dns.data?.servers?.join(", ") || "—"}</Detail>
          </dl>
        </Card>
        <Card title={tr("Time")} actions={<Button className="h-8 px-2.5" disabled={!ntp.data || !sync.data} onClick={() => setOp("ntp")}>{tr("Edit")}</Button>}>
          <ErrorNotice error={ntp.error ?? sync.error} />
          <dl>
            <Detail label={tr("Synchronized with")}>{sync.data ? tr(SYNC_MODES.find((m) => m.value === sync.data)?.label ?? sync.data) : "—"}</Detail>
            <Detail label={tr("NTP servers")} wrap>{ntp.data?.join(", ") || "—"}</Detail>
          </dl>
        </Card>
      </div>
      {op === "dns" && dns.data && <DnsDialog vc={vc} cur={dns.data} onClose={() => setOp(null)} />}
      {op === "ntp" && ntp.data && sync.data && <TimeDialog vc={vc} servers={ntp.data} mode={sync.data} onClose={() => setOp(null)} />}
    </>
  );
}

function DnsDialog({ vc, cur, onClose }: { vc: string; cur: { mode: string; servers: string[] }; onClose: () => void }) {
  const [mode, setMode] = useState(cur.mode === "dhcp" ? "dhcp" : "is_static");
  const [text, setText] = useState((cur.servers ?? []).join(", "));
  const servers = split(text);
  const bad = mode === "is_static" && (servers.length === 0 || servers.length > 8 || servers.some((s) => !IP.test(s)));
  return (
    <PlatformAction
      scope="vsphere"
      onClose={onClose}
      title={tr("vCenter DNS servers")}
      submitLabel={tr("Save")}
      canSubmit={!bad}
      done={tr("DNS servers saved")}
      run={() => vs.put(vc, DNS, { mode, servers: mode === "dhcp" ? [] : servers })}
    >
      <div className="space-y-4">
        <Field label={tr("Source")}>
          {(fid) => <Picker id={fid} value={mode} onChange={setMode} options={[{ value: "is_static", label: tr("Static") }, { value: "dhcp", label: tr("DHCP") }]} />}
        </Field>
        {mode === "is_static" && (
          <Field label={tr("Servers")} hint={bad ? tr("1 to 8 IP addresses, separated by commas") : tr("In order of preference")}>
            {(fid) => <Input id={fid} value={text} onChange={(e) => setText(e.target.value)} placeholder="10.0.0.2, 10.0.0.3" autoComplete="off" />}
          </Field>
        )}
      </div>
    </PlatformAction>
  );
}

function TimeDialog({ vc, servers, mode, onClose }: { vc: string; servers: string[]; mode: string; onClose: () => void }) {
  const [m, setM] = useState(mode);
  const [text, setText] = useState(servers.join(", "));
  const list = split(text);
  const bad = m === "NTP" && (list.length === 0 || list.length > 8 || list.some((s) => !HOST.test(s)));
  return (
    <PlatformAction
      scope="vsphere"
      onClose={onClose}
      title={tr("vCenter time")}
      submitLabel={tr("Save")}
      canSubmit={!bad}
      done={tr("Time settings saved")}
      run={async () => {
        // Servers first, so the NTP mode starts with them.
        if (m === "NTP") await vs.put(vc, NTP, { servers: list });
        if (m !== mode) await vs.put(vc, SYNC, { mode: m });
        return null;
      }}
    >
      <div className="space-y-4">
        <Field label={tr("Synchronize with")}>{(fid) => <Picker id={fid} value={m} onChange={setM} options={SYNC_MODES.map((o) => ({ ...o, label: tr(o.label) }))} />}</Field>
        {m === "NTP" && (
          <Field label={tr("NTP servers")} hint={bad ? tr("1 to 8 host names or IP addresses, separated by commas") : undefined}>
            {(fid) => <Input id={fid} value={text} onChange={(e) => setText(e.target.value)} placeholder="ntp.example.com" autoComplete="off" />}
          </Field>
        )}
        {m === "DISABLED" && <p className="text-sm text-[#9a6412] dark:text-led-amber">{tr("A drifting clock breaks single sign-on and certificate checks.")}</p>}
      </div>
    </PlatformAction>
  );
}
