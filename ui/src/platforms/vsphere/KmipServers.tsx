/**
 * Standard key providers (KMIP servers) and native provider restore, for the Key providers
 * list and a key provider's page (`/api/platform/vim/<vc>/key-providers/...`,
 * `/key-provider-restore`):
 * - add a standard provider (its first KMIP server), add, edit and remove servers, delete it;
 * - connection and trust of each server: make vCenter trust the certificate a server presents
 *   (after checking its fingerprint) or a CA certificate; make the KMIP server trust vCenter
 *   (vCenter's certificate, a new self-signed one, a CSR, the signed certificate, or a
 *   certificate and private key);
 * - restore a native provider from its backup file, checked first.
 * Passwords and private keys go only to the Rassvet server, which passes them to vCenter.
 */
import { type UseQueryResult, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { type Column, DataTable } from "@/components/DataTable";
import { Dialog } from "@/components/Dialog";
import { FileDrop } from "@/components/FileDrop";
import { Picker } from "@/components/Picker";
import { Badge, Button, Card, Detail, ErrorNotice, Field, Icon, Input, Mono, StatusDot, Textarea } from "@/components/ui";
import { tr } from "@/lib/i18n";
import { PlatformAction } from "../vcf/common";
import { vim } from "./api";
import type { KeyProvider } from "./KeyProviders";

const enc = encodeURIComponent;
/** Provider and server names the server accepts. */
export const NAME = /^[A-Za-z0-9_.-](?:[A-Za-z0-9 _.-]{0,78}[A-Za-z0-9_.-])?$/;
const ADDRESS = /^[A-Za-z0-9:][A-Za-z0-9.:-]{0,252}$/;
const PEM = /^\s*-----BEGIN [^-]+-----[\s\S]+-----END [^-]+-----\s*$/;

interface CertInfo {
  subject: string;
  issuer: string;
  serial: string;
  not_before: string;
  not_after: string;
  fingerprint: string;
}
interface ServerStatus {
  name: string;
  address: string;
  port: string;
  status: string;
  connection: string;
  cert?: CertInfo | null;
  vcenter_trusts_server?: boolean | null;
  server_trusts_vcenter?: boolean | null;
}
export interface KmipStatus {
  provider: string;
  overall: string;
  client_cert?: CertInfo | null;
  servers: ServerStatus[];
}
interface ServerCert {
  certificate: string;
  info?: CertInfo | null;
  trusted?: boolean | null;
}
interface ImportResult {
  provider: string;
  kind: string;
  export_time: string;
  tpm_required?: boolean | null;
}

const DOT: Record<string, "ok" | "warn" | "error" | "off"> = { green: "ok", yellow: "warn", red: "error", gray: "off" };
const day = (s?: string) => (s ? new Date(s).toLocaleDateString() : "—");
const yesNo = (b?: boolean | null) => (b == null ? "—" : b ? <StatusDot status="ok" label={tr("Yes")} /> : <StatusDot status="error" label={tr("No")} />);

function download(name: string, text: string) {
  const a = document.createElement("a");
  a.href = "data:application/x-pem-file;charset=utf-8," + encodeURIComponent(text);
  a.download = name;
  a.click();
}

/** Connection and trust of a standard provider's KMIP servers (asks each server). */
export function useKmipStatus(vc: string, provider: string, enabled = true) {
  return useQuery({
    queryKey: ["vsphere", vc, "vim:kmip-status", provider],
    queryFn: () => vim.get<KmipStatus>(vc, `key-providers/${enc(provider)}/status`),
    enabled: !!vc && !!provider && enabled,
    retry: false,
  });
}

const overallDot = (s: KmipStatus) => <StatusDot status={DOT[s.overall] ?? "off"} label={tr(s.overall.charAt(0).toUpperCase() + s.overall.slice(1))} />;

/** A KMIP server's row, expanded: its address and the certificate it presents. */
function ServerDetails({ s }: { s: ServerStatus }) {
  const cert = s.cert;
  return (
    <div className="max-w-3xl">
      <dl>
        <Detail label={tr("Address")} wrap>
          <Mono className="break-all">{`${s.address}:${s.port}`}</Mono>
        </Detail>
        {cert && (
          <>
            <Detail label={tr("Subject")} wrap>
              {cert.subject}
            </Detail>
            <Detail label={tr("Issuer")} wrap>
              {cert.issuer}
            </Detail>
            <Detail label={tr("Serial number")}>
              <Mono>{cert.serial}</Mono>
            </Detail>
            <Detail label={tr("Valid")}>{`${day(cert.not_before)} – ${day(cert.not_after)}`}</Detail>
            <Detail label={tr("Fingerprint")} wrap>
              <Mono className="break-all">{cert.fingerprint}</Mono>
            </Detail>
          </>
        )}
      </dl>
      {!cert && <p className="pt-2.5 text-sm text-muted">{tr("No certificate: vCenter couldn't read one from this server.")}</p>}
    </div>
  );
}

/** Whether vCenter and the KMIP servers of a standard provider trust each other, and vCenter's client certificate. */
export function KmipTrustCard({ status }: { status: UseQueryResult<KmipStatus> }) {
  const cc = status.data?.client_cert;
  return (
    <Card title={tr("Trust")}>
      <p className="mb-3 text-sm text-muted">{tr("Both sides must trust each other before vCenter can get keys: vCenter trusts each KMIP server's certificate, and each server trusts vCenter's client certificate.")}</p>
      <ErrorNotice error={status.error} className="mb-3" />
      <dl>
        <Detail label={tr("Overall")}>{status.data ? overallDot(status.data) : status.isPending ? tr("Loading…") : "—"}</Detail>
        <Detail label={tr("Client certificate")} wrap>
          {cc ? cc.subject : status.data ? tr("None yet: make the servers trust vCenter") : "—"}
        </Detail>
        {cc && (
          <>
            <Detail label={tr("Issuer")} wrap>
              {cc.issuer}
            </Detail>
            <Detail label={tr("Valid")}>{`${day(cc.not_before)} – ${day(cc.not_after)}`}</Detail>
            <Detail label={tr("Fingerprint")} wrap>
              <Mono className="break-all">{cc.fingerprint}</Mono>
            </Detail>
          </>
        )}
      </dl>
    </Card>
  );
}

/** The KMIP servers of a standard provider: connection and trust of each, and what to do about it. */
export function KmipServersPanel({ vc, provider, status }: { vc: string; provider: string; status: UseQueryResult<KmipStatus> }) {
  type Op = "add" | "ca" | "client" | { edit: ServerStatus } | { trust: ServerStatus } | { remove: ServerStatus } | { pem: { title: string; text: string; file: string } };
  const [op, setOp] = useState<Op | null>(null);
  const columns: Column<ServerStatus>[] = [
    { key: "name", header: tr("Server"), cell: (s) => <span className="font-medium">{s.name}</span>, value: (s) => s.name },
    { key: "addr", header: tr("Address"), hideBelow: "md", cell: (s) => <Mono>{`${s.address}:${s.port}`}</Mono>, value: (s) => `${s.address}:${s.port}` },
    { key: "status", header: tr("Status"), width: "10rem", cell: (s) => <StatusDot status={DOT[s.status] ?? "off"} label={s.connection || s.status} />, value: (s) => s.status },
    { key: "vt", header: tr("vCenter trusts it"), width: "10.5rem", cell: (s) => yesNo(s.vcenter_trusts_server), value: (s) => String(s.vcenter_trusts_server) },
    { key: "st", header: tr("It trusts vCenter"), width: "10.5rem", cell: (s) => yesNo(s.server_trusts_vcenter), value: (s) => String(s.server_trusts_vcenter) },
    { key: "exp", header: tr("Certificate expires"), width: "11rem", hideBelow: "lg", cell: (s) => day(s.cert?.not_after), value: (s) => s.cert?.not_after },
  ];
  return (
    <>
      <ErrorNotice error={status.error} className="mb-4" />
      <DataTable
        rows={status.data?.servers}
        columns={columns}
        rowKey={(s) => s.name}
        loading={status.isPending}
        tableId="vs-kmip-servers"
        noun={tr("KMIP servers")}
        rowLabel={(s) => s.name}
        empty={tr("No KMIP server")}
        onRefresh={() => status.refetch()}
        refreshing={status.isFetching}
        toolbar={
          <>
            <Button className="h-9" onClick={() => setOp("add")}>
              <Icon name="plus" />
              {tr("Add server")}
            </Button>
            <Button className="h-9" onClick={() => setOp("client")}>
              <Icon name="key-round" />
              {tr("Make the servers trust vCenter…")}
            </Button>
            <Button className="h-9" onClick={() => setOp("ca")}>
              <Icon name="badge-check" />
              {tr("Trust a CA certificate…")}
            </Button>
          </>
        }
        expand={(s) => <ServerDetails s={s} />}
        rowActions={(s) => [
          { label: tr("Trust its certificate…"), icon: "badge-check", onSelect: () => setOp({ trust: s }) },
          { label: tr("Edit…"), icon: "pencil", onSelect: () => setOp({ edit: s }) },
          "-",
          { label: tr("Remove"), icon: "trash", danger: true, onSelect: () => setOp({ remove: s }) },
        ]}
      />
      {(op === "add" || (op && typeof op === "object" && "edit" in op)) && (
        <ServerDialog vc={vc} provider={provider} server={op !== "add" && "edit" in op ? op.edit : undefined} onClose={() => setOp(null)} />
      )}
      {op && typeof op === "object" && "trust" in op && <TrustServerDialog vc={vc} provider={provider} server={op.trust.name} onClose={() => setOp(null)} />}
      {op === "ca" && <TrustCaDialog vc={vc} provider={provider} onClose={() => setOp(null)} />}
      {op === "client" && <ClientTrustDialog vc={vc} provider={provider} onClose={() => setOp((o) => (o === "client" ? null : o))} onPem={(pem) => setOp({ pem })} />}
      {op && typeof op === "object" && "pem" in op && <PemDialog {...op.pem} onClose={() => setOp(null)} />}
      {op && typeof op === "object" && "remove" in op && (
        <PlatformAction
          scope="vsphere"
          danger
          onClose={() => setOp(null)}
          title={tr("Remove KMIP server {name}?", { name: op.remove.name })}
          submitLabel={tr("Remove")}
          done={tr("{name} removed", { name: op.remove.name })}
          run={() => vim.del(vc, `key-providers/${enc(provider)}/servers/${enc(op.remove.name)}`)}
        >
          <p className="text-sm">
            {(status.data?.servers.length ?? 0) <= 1
              ? tr("It is the provider's last server: vCenter can't get new keys or unlock encrypted VMs from this provider until a server is added again.")
              : tr("vCenter keeps using the provider's other servers.")}
          </p>
        </PlatformAction>
      )}
    </>
  );
}

/** Add a standard provider (`provider` empty: name it here), add a server, or edit one. */
export function ServerDialog({ vc, provider, server, taken = [], onClose }: { vc: string; provider?: string; server?: ServerStatus; taken?: string[]; onClose: () => void }) {
  const [pid, setPid] = useState("");
  const [name, setName] = useState(server?.name ?? "");
  const [address, setAddress] = useState(server?.address ?? "");
  const [port, setPort] = useState(server?.port ?? "5696");
  const [proxy, setProxy] = useState("");
  const [proxyPort, setProxyPort] = useState("");
  const [user, setUser] = useState("");
  const [pw, setPw] = useState("");
  const prov = provider ?? pid.trim();
  const n = name.trim();
  const a = address.trim();
  const pt = Number(port);
  const ppt = Number(proxyPort);
  const badPid = !provider && pid.trim() && (!NAME.test(pid.trim()) ? tr("1 to 80 letters, digits, spaces or -_.") : taken.includes(pid.trim()) ? tr("A key provider with this name exists") : "");
  const badName = n && !NAME.test(n) ? tr("1 to 80 letters, digits, spaces or -_.") : "";
  const badAddr = a && !ADDRESS.test(a) ? tr("A host name or IP address") : "";
  const badPort = !Number.isInteger(pt) || pt < 1 || pt > 65535;
  const badProxy = proxy.trim() !== "" && (!ADDRESS.test(proxy.trim()) || !Number.isInteger(ppt) || ppt < 1 || ppt > 65535);
  const ok = !!prov && !badPid && !!n && !badName && !!a && !badAddr && !badPort && !badProxy;
  const body = {
    name: n,
    address: a,
    port: pt,
    ...(proxy.trim() ? { proxy_address: proxy.trim(), proxy_port: ppt } : {}),
    ...(user.trim() ? { username: user.trim() } : {}),
    ...(pw ? { password: pw } : {}),
  };
  return (
    <PlatformAction
      scope="vsphere"
      size="md"
      onClose={onClose}
      title={server ? tr("Edit KMIP server {name}", { name: server.name }) : provider ? tr("Add a KMIP server to {name}", { name: provider }) : tr("Add a standard key provider")}
      description={!provider ? tr("Keys come from external KMIP key servers. After adding it, set up trust both ways from its servers list.") : undefined}
      submitLabel={server ? tr("Save") : tr("Add")}
      canSubmit={ok}
      done={server ? tr("{name} saved", { name: n }) : tr("{name} added", { name: n })}
      run={() => (server ? vim.put(vc, `key-providers/${enc(prov)}/servers/${enc(n)}`, body) : vim.post(vc, `key-providers/${enc(prov)}/servers`, body))}
    >
      <div className="grid grid-cols-2 gap-4">
        {!provider && (
          <div className="col-span-2">
            <Field label={tr("Key provider name")} hint={badPid || undefined}>
              {(fid) => <Input id={fid} value={pid} onChange={(e) => setPid(e.target.value)} maxLength={80} autoComplete="off" />}
            </Field>
          </div>
        )}
        <div className="col-span-2">
          <Field label={tr("Server name")} hint={badName || (server ? tr("A server can't be renamed") : undefined)}>
            {(fid) => <Input id={fid} value={name} disabled={!!server} onChange={(e) => setName(e.target.value)} maxLength={80} autoComplete="off" />}
          </Field>
        </div>
        <Field label={tr("Address")} hint={badAddr || undefined}>
          {(fid) => <Input id={fid} value={address} onChange={(e) => setAddress(e.target.value)} maxLength={253} autoComplete="off" placeholder="kms.example.com" />}
        </Field>
        <Field label={tr("Port")} hint={port && badPort ? tr("1 to 65535") : undefined}>
          {(fid) => <Input id={fid} inputMode="numeric" value={port} onChange={(e) => setPort(e.target.value.replace(/\D/g, ""))} maxLength={5} />}
        </Field>
        <Field label={tr("Proxy (optional)")} hint={badProxy ? tr("A host name or IP address, and a port") : undefined}>
          {(fid) => <Input id={fid} value={proxy} onChange={(e) => setProxy(e.target.value)} maxLength={253} autoComplete="off" />}
        </Field>
        <Field label={tr("Proxy port")}>{(fid) => <Input id={fid} inputMode="numeric" value={proxyPort} disabled={!proxy.trim()} onChange={(e) => setProxyPort(e.target.value.replace(/\D/g, ""))} maxLength={5} />}</Field>
        <Field label={tr("User name (optional)")}>{(fid) => <Input id={fid} value={user} onChange={(e) => setUser(e.target.value)} maxLength={256} autoComplete="off" />}</Field>
        <Field label={tr("Password (optional)")} hint={server ? tr("Leave empty to keep it") : undefined}>
          {(fid) => <Input id={fid} type="password" value={pw} onChange={(e) => setPw(e.target.value)} maxLength={256} autoComplete="new-password" />}
        </Field>
      </div>
    </PlatformAction>
  );
}

/** vCenter trusts the certificate the server presents, once the user has checked it. */
function TrustServerDialog({ vc, provider, server, onClose }: { vc: string; provider: string; server: string; onClose: () => void }) {
  const cert = useQuery({
    queryKey: ["vsphere", vc, "vim:kmip-cert", provider, server],
    queryFn: () => vim.get<ServerCert>(vc, `key-providers/${enc(provider)}/servers/${enc(server)}/certificate`),
    retry: false,
    gcTime: 0,
  });
  const i = cert.data?.info;
  return (
    <PlatformAction
      scope="vsphere"
      size="md"
      onClose={onClose}
      title={tr("Trust the certificate of {name}?", { name: server })}
      description={tr("Check the fingerprint with the key server's administrator before trusting it.")}
      submitLabel={tr("Trust this certificate")}
      canSubmit={!!i?.fingerprint}
      done={tr("vCenter trusts {name}", { name: server })}
      run={() => vim.post(vc, `key-providers/${enc(provider)}/servers/${enc(server)}/trust`, { fingerprint: i!.fingerprint })}
    >
      <ErrorNotice error={cert.error} className="mb-3" />
      {cert.isPending ? (
        <p className="text-sm text-muted">{tr("Asking the server for its certificate…")}</p>
      ) : (
        i && (
          <dl>
            <Detail label={tr("Fingerprint")} wrap>
              <Mono>{i.fingerprint}</Mono>
            </Detail>
            <Detail label={tr("Subject")} wrap>{i.subject}</Detail>
            <Detail label={tr("Issuer")} wrap>{i.issuer}</Detail>
            <Detail label={tr("Valid")}>{`${day(i.not_before)} – ${day(i.not_after)}`}</Detail>
            <Detail label={tr("Trusted now")}>{cert.data?.trusted ? <Badge tone="accent">{tr("Yes")}</Badge> : tr("No")}</Detail>
          </dl>
        )
      )}
    </PlatformAction>
  );
}

function TrustCaDialog({ vc, provider, onClose }: { vc: string; provider: string; onClose: () => void }) {
  const [pem, setPem] = useState("");
  const bad = pem.trim() !== "" && !PEM.test(pem);
  return (
    <PlatformAction
      scope="vsphere"
      size="md"
      onClose={onClose}
      title={tr("Trust a CA certificate")}
      description={tr("vCenter then trusts every KMIP server of {name} whose certificate this CA signed.", { name: provider })}
      submitLabel={tr("Trust")}
      canSubmit={!!pem.trim() && !bad}
      done={tr("CA certificate trusted")}
      run={() => vim.post(vc, `key-providers/${enc(provider)}/trusted-certificates`, { certificate: pem })}
    >
      <Field label={tr("Certificate (PEM)")} hint={bad ? tr("Paste the -----BEGIN CERTIFICATE----- text") : undefined}>
        {(fid) => <Textarea id={fid} rows={8} className="font-mono text-xs" value={pem} onChange={(e) => setPem(e.target.value)} spellCheck={false} />}
      </Field>
    </PlatformAction>
  );
}

type Method = "current" | "self_signed" | "csr" | "signed_csr" | "upload";

function ClientTrustDialog({ vc, provider, onClose, onPem }: { vc: string; provider: string; onClose: () => void; onPem: (p: { title: string; text: string; file: string }) => void }) {
  const [method, setMethod] = useState<Method>("self_signed");
  const [cert, setCert] = useState("");
  const [key, setKey] = useState("");
  const needCert = method === "signed_csr" || method === "upload";
  const badCert = cert.trim() !== "" && !PEM.test(cert);
  const badKey = key.trim() !== "" && !PEM.test(key);
  const ok = !needCert || (PEM.test(cert) && (method !== "upload" || PEM.test(key)));
  const options: { value: Method; label: string; description: string }[] = [
    { value: "self_signed", label: tr("New self-signed certificate"), description: tr("vCenter makes one; upload it to the key servers") },
    { value: "csr", label: tr("New certificate signing request"), description: tr("The key server's CA signs it; then upload the signed certificate here") },
    { value: "signed_csr", label: tr("Signed certificate from the CSR"), description: tr("The certificate the key server's CA signed") },
    { value: "upload", label: tr("Certificate and private key"), description: tr("A pair the key server's vendor gave you") },
    { value: "current", label: tr("Download vCenter's current certificate"), description: tr("To upload it to another key server") },
  ];
  const changes = method !== "current";
  return (
    <PlatformAction<{ pem?: string | null }>
      scope="vsphere"
      size="md"
      onClose={onClose}
      title={tr("Make the KMIP servers trust vCenter")}
      description={tr("vCenter shows each KMIP server a client certificate. The servers must trust it before they hand over keys.")}
      submitLabel={method === "current" ? tr("Download") : method === "csr" ? tr("Make CSR") : method === "self_signed" ? tr("Make certificate") : tr("Upload")}
      canSubmit={ok}
      done={() => (method === "self_signed" ? tr("New client certificate in use: upload it to the key servers") : method === "csr" ? tr("CSR made: have it signed") : method === "current" ? tr("Certificate ready") : tr("Client certificate in use"))}
      run={() => vim.post<{ pem?: string | null }>(vc, `key-providers/${enc(provider)}/client-trust`, { method, ...(needCert ? { certificate: cert } : {}), ...(method === "upload" ? { private_key: key } : {}) })}
      onDone={(r) => {
        if (r?.pem)
          onPem({
            title: method === "csr" ? tr("Certificate signing request") : tr("vCenter client certificate"),
            text: r.pem,
            file: `${provider.replace(/ /g, "_")}-${method === "csr" ? "vcenter.csr" : "vcenter-client.pem"}`,
          });
      }}
    >
      <div className="space-y-4">
        <Field label={tr("How")}>{(fid) => <Picker id={fid} value={method} onChange={(v) => setMethod(v as Method)} options={options} />}</Field>
        {method === "self_signed" && <p className="text-sm text-[#9a6412] dark:text-led-amber">{tr("This replaces vCenter's client certificate for this provider: key servers that trusted the old one must get the new one.")}</p>}
        {needCert && (
          <Field label={tr("Certificate (PEM)")} hint={badCert ? tr("Paste the -----BEGIN CERTIFICATE----- text") : undefined}>
            {(fid) => <Textarea id={fid} rows={6} className="font-mono text-xs" value={cert} onChange={(e) => setCert(e.target.value)} spellCheck={false} />}
          </Field>
        )}
        {method === "upload" && (
          <Field label={tr("Private key (PEM)")} hint={badKey ? tr("Paste the -----BEGIN PRIVATE KEY----- text") : tr("Sent only to vCenter")}>
            {(fid) => <Textarea id={fid} rows={6} className="font-mono text-xs" value={key} onChange={(e) => setKey(e.target.value)} spellCheck={false} autoComplete="off" />}
          </Field>
        )}
        {!changes && <p className="text-sm text-muted">{tr("Nothing changes on vCenter.")}</p>}
      </div>
    </PlatformAction>
  );
}

function PemDialog({ title, text, file, onClose }: { title: string; text: string; file: string; onClose: () => void }) {
  return (
    <Dialog
      open
      onClose={onClose}
      size="md"
      title={title}
      footer={
        <>
          <Button type="button" onClick={() => navigator.clipboard?.writeText(text)}>
            <Icon name="copy" />
            {tr("Copy")}
          </Button>
          <Button type="button" variant="primary" onClick={() => download(file, text)}>
            <Icon name="download" />
            {tr("Download")}
          </Button>
        </>
      }
    >
      <pre className="max-h-72 overflow-auto rounded-md bg-surface p-3 font-mono text-xs">{text}</pre>
    </Dialog>
  );
}

/** Restore a native key provider from its backup file: checked first, then restored. */
export function RestoreDialog({ vc, onClose }: { vc: string; onClose: () => void }) {
  const qc = useQueryClient();
  const [file, setFile] = useState<{ name: string; size: number; b64: string } | null>(null);
  const [pw, setPw] = useState("");
  const [seen, setSeen] = useState<ImportResult | null>(null);
  const [checking, setChecking] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const pick = (f?: File) => {
    setSeen(null);
    setErr(null);
    if (!f) return setFile(null);
    if (f.size > 1024 * 1024) {
      setFile(null);
      return setErr(new Error(tr("The backup file is larger than 1 MiB")));
    }
    const r = new FileReader();
    r.onload = () => setFile({ name: f.name, size: f.size, b64: String(r.result).split(",", 2)[1] ?? "" });
    r.readAsDataURL(f);
  };
  const body = (dry: boolean) => ({ file: file!.b64, password: pw, dry_run: dry });
  const check = async () => {
    setChecking(true);
    setErr(null);
    try {
      setSeen(await vim.post<ImportResult>(vc, "key-provider-restore", body(true)));
    } catch (e) {
      setErr(e);
    } finally {
      setChecking(false);
    }
  };
  return (
    <PlatformAction<ImportResult>
      scope="vsphere"
      size="md"
      onClose={onClose}
      title={tr("Restore a native key provider")}
      description={tr("From a backup file made when the provider was backed up, and its password. VMs encrypted with its keys can then be powered on again.")}
      submitLabel={tr("Restore")}
      canSubmit={!!seen && !!file}
      done={(r) => tr("{name} restored", { name: r.provider })}
      onDone={() => qc.invalidateQueries({ queryKey: ["vsphere", vc, "vim:key-providers"] })}
      run={() => vim.post<ImportResult>(vc, "key-provider-restore", body(false))}
    >
      <div className="space-y-4">
        <Field label={tr("Backup file (.p12)")}>
          {(fid) => <FileDrop id={fid} file={file} onFile={pick} accept=".p12,.pfx,application/x-pkcs12" icon="lock-keyhole" prompt={tr("Drop the backup file here, or choose it.")} />}
        </Field>
        <Field label={tr("Password")}>
          {(fid) => (
            <Input
              id={fid}
              type="password"
              value={pw}
              onChange={(e) => {
                setPw(e.target.value);
                setSeen(null);
              }}
              maxLength={256}
              autoComplete="off"
            />
          )}
        </Field>
        <div className="flex items-center gap-3">
          <Button type="button" className="h-8 px-2.5" disabled={!file || checking} busy={checking} onClick={check}>
            <Icon name="search" />
            {tr("Check the file")}
          </Button>
          {!seen && <span className="text-sm text-muted">{tr("Check it before restoring.")}</span>}
        </div>
        <ErrorNotice error={err} />
        {seen && (
          <dl>
            <Detail label={tr("Key provider")}>{seen.provider}</Detail>
            <Detail label={tr("Backed up")}>{seen.export_time ? new Date(seen.export_time).toLocaleString() : "—"}</Detail>
            <Detail label={tr("Hosts")}>{seen.tpm_required ? tr("With a TPM only") : tr("All")}</Detail>
          </dl>
        )}
      </div>
    </PlatformAction>
  );
}

/** Delete a standard provider and its servers. */
export function DeleteStandardDialog({ vc, p, onClose, onDone }: { vc: string; p: KeyProvider; onClose: () => void; onDone?: () => void }) {
  const [typed, setTyped] = useState("");
  return (
    <PlatformAction
      scope="vsphere"
      danger
      onClose={onClose}
      onDone={onDone}
      title={tr("Delete key provider {name}?", { name: p.id })}
      submitLabel={tr("Delete")}
      canSubmit={typed === p.id}
      done={tr("{name} deleted", { name: p.id })}
      run={() => vim.del(vc, `key-providers/${enc(p.id)}`)}
    >
      <p className="text-sm">{tr("vCenter forgets its KMIP servers. The keys stay on the servers, but VMs encrypted with them can't be powered on until the provider is added again with the same name.")}</p>
      <Field label={tr("Type {name} to confirm", { name: p.id })}>{(fid) => <Input id={fid} value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />}</Field>
    </PlatformAction>
  );
}
