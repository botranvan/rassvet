/**
 * vCenter Server certificates (vSphere Automation `vcenter/certificate-management/vcenter/*`):
 * the machine SSL (TLS) certificate (renew with VMCA, replace with a VMCA-signed or a custom
 * certificate) and the trusted root certificate chains (view, add, remove). Private keys go
 * to vCenter through the server and are never shown again.
 */
import { useState } from "react";
import { type Column, DataTable } from "@/components/DataTable";
import { Picker } from "@/components/Picker";
import { Dialog } from "@/components/Dialog";
import { Badge, Button, Card, Detail, ErrorNotice, Field, Icon, Input, Mono, PageHeader, Textarea } from "@/components/ui";
import { fmtDate } from "@/lib/format";
import { tr } from "@/lib/i18n";
import { PlatformAction } from "../vcf/common";
import { useVcenters, useVs, vs } from "./api";

const enc = encodeURIComponent;
const TLS = "vcenter/certificate-management/vcenter/tls";
const ROOTS = "vcenter/certificate-management/vcenter/trusted-root-chains";

type Tls = {
  subject_dn?: string;
  issuer_dn?: string;
  valid_from?: string;
  valid_to?: string;
  thumbprint?: string;
  serial_number?: string;
  signature_algorithm?: string;
  subject_alternative_name?: string[];
  is_ca?: boolean;
};

const CERT = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g;
/** The PEM certificates in a pasted bundle. */
export const pems = (s: string) => s.match(CERT) ?? [];
const keyOk = (s: string) => /^-----BEGIN (RSA |EC )?PRIVATE KEY-----[\s\S]+-----END (RSA |EC )?PRIVATE KEY-----$/.test(s.trim());
const ALIAS = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

function daysLeft(to?: string) {
  if (!to) return null;
  return Math.floor((new Date(to).getTime() - Date.now()) / 86_400_000);
}

export function VcenterCertificates() {
  const vcs = useVcenters();
  const list = vcs.data?.filter((v) => v.connected) ?? [];
  const [picked, setPicked] = useState("");
  const vc = picked || list[0]?.id || "";
  const tls = useVs<Tls>(vc || undefined, TLS, { retry: false });
  const roots = useVs<{ chain: string }[]>(vc || undefined, ROOTS, { retry: false });
  const [op, setOp] = useState<"renew" | "vmca" | "custom" | "add" | { view: string } | { remove: string } | null>(null);
  const t = tls.data;
  const left = daysLeft(t?.valid_to);
  const columns: Column<{ chain: string }>[] = [{ key: "chain", header: tr("Trusted root chain"), mono: true, cell: (r) => r.chain, value: (r) => r.chain }];
  return (
    <>
      <PageHeader
        title={tr("vCenter certificates")}
        description={tr("The machine SSL certificate browsers and API clients see, and the root certificates vCenter trusts.")}
        actions={
          list.length > 1 && (
            <div className="w-64">
              <Picker id="vc-cert-vc" value={vc} onChange={setPicked} options={list.map((v) => ({ value: v.id, label: v.label }))} />
            </div>
          )
        }
      />
      <ErrorNotice error={vcs.error} className="mb-4" />
      <div className="space-y-6">
        <Card
          title={tr("Machine SSL certificate")}
          actions={
            <span className="flex flex-wrap gap-2">
              <Button className="h-8 px-2.5" disabled={!t} onClick={() => setOp("renew")}>
                <Icon name="refresh" />
                {tr("Renew")}
              </Button>
              <Button className="h-8 px-2.5" disabled={!t} onClick={() => setOp("vmca")}>
                {tr("Replace with VMCA certificate")}
              </Button>
              <Button className="h-8 px-2.5" disabled={!t} onClick={() => setOp("custom")}>
                {tr("Replace with custom certificate")}
              </Button>
            </span>
          }
        >
          <ErrorNotice error={tls.error} />
          {tls.isPending && vc && <p className="text-sm text-muted">{tr("Loading…")}</p>}
          {t && (
            <dl>
              <Detail label={tr("Subject")}>{t.subject_dn || "—"}</Detail>
              <Detail label={tr("Issuer")}>{t.issuer_dn || "—"}</Detail>
              <Detail label={tr("Valid from")}>{t.valid_from ? fmtDate(t.valid_from) : "—"}</Detail>
              <Detail label={tr("Expires")}>
                <span className="flex items-center gap-2">
                  {t.valid_to ? fmtDate(t.valid_to) : "—"}
                  {left != null && <Badge tone={left < 30 ? "warn" : "neutral"}>{left < 0 ? tr("Expired") : tr("{n} days left", { n: left })}</Badge>}
                </span>
              </Detail>
              <Detail label={tr("Alternative names")} wrap>
                {t.subject_alternative_name?.join(", ") || "—"}
              </Detail>
              <Detail label={tr("Signature")}>{t.signature_algorithm || "—"}</Detail>
              <Detail label={tr("Thumbprint")}>
                <Mono>{t.thumbprint || "—"}</Mono>
              </Detail>
            </dl>
          )}
        </Card>
        <DataTable
          rows={roots.data ?? []}
          columns={columns}
          rowKey={(r) => r.chain}
          tableId="vs-trusted-roots"
          noun={tr("root chains")}
          rowLabel={(r) => r.chain}
          empty={roots.isPending ? tr("Loading…") : tr("No trusted root chains.")}
          onRefresh={() => roots.refetch()}
          refreshing={roots.isFetching}
          toolbar={
            <Button variant="primary" disabled={!vc} onClick={() => setOp("add")}>
              <Icon name="plus" />
              {tr("Add root certificate")}
            </Button>
          }
          rowActions={(r) => [
            { label: tr("View"), icon: "eye", onSelect: () => setOp({ view: r.chain }) },
            "-",
            { label: tr("Remove"), icon: "trash", danger: true, onSelect: () => setOp({ remove: r.chain }) },
          ]}
        />
        <ErrorNotice error={roots.error} />
      </div>
      {op === "renew" && <RenewDialog vc={vc} onClose={() => setOp(null)} />}
      {op === "vmca" && <VmcaDialog vc={vc} onClose={() => setOp(null)} />}
      {op === "custom" && <CustomDialog vc={vc} onClose={() => setOp(null)} />}
      {op === "add" && <AddRootDialog vc={vc} onClose={() => setOp(null)} />}
      {op && typeof op === "object" && "view" in op && <ViewRootDialog vc={vc} chain={op.view} onClose={() => setOp(null)} />}
      {op && typeof op === "object" && "remove" in op && <RemoveRootDialog vc={vc} chain={op.remove} onClose={() => setOp(null)} />}
    </>
  );
}

const RESTART = "vCenter services restart to load the new certificate: the vCenter Server and this page are unavailable for several minutes.";

function RenewDialog({ vc, onClose }: { vc: string; onClose: () => void }) {
  const [days, setDays] = useState(730);
  return (
    <PlatformAction
      scope="vsphere"
      danger
      onClose={onClose}
      title={tr("Renew the machine SSL certificate")}
      submitLabel={tr("Renew")}
      canSubmit={Number.isInteger(days) && days >= 1 && days <= 730}
      done={tr("Certificate renewed; vCenter services are restarting")}
      run={() => vs.post(vc, `${TLS}?action=renew`, { duration: days })}
    >
      <p className="text-sm">{tr("VMCA signs a new certificate with the same subject. Only VMCA-signed certificates can be renewed.")}</p>
      <Field label={tr("Valid for (days)")} hint={tr("1–730 days.")}>
        {(id) => <Input id={id} type="number" min={1} max={730} value={days} onChange={(e) => setDays(Number(e.target.value))} />}
      </Field>
      <p className="text-xs text-warn">{tr(RESTART)}</p>
    </PlatformAction>
  );
}

function VmcaDialog({ vc, onClose }: { vc: string; onClose: () => void }) {
  const [f, setF] = useState({ common_name: "", organization: "", organization_unit: "", locality: "", state_or_province: "", country: "", email_address: "", san: "" });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const ok = !!f.organization.trim() && !!f.locality.trim() && !!f.state_or_province.trim() && /^[A-Za-z]{2}$/.test(f.country) && /^[^\s@]+@[^\s@]+$/.test(f.email_address);
  const san = f.san
    .split(/[\s,]+/)
    .map((x) => x.trim())
    .filter(Boolean);
  return (
    <PlatformAction
      scope="vsphere"
      danger
      size="md"
      onClose={onClose}
      title={tr("Replace with a VMCA-signed certificate")}
      submitLabel={tr("Replace")}
      canSubmit={ok && san.length <= 32}
      done={tr("Certificate replaced; vCenter services are restarting")}
      run={() =>
        vs.post(vc, `${TLS}?action=replace-vmca-signed`, {
          ...(f.common_name.trim() ? { common_name: f.common_name.trim() } : {}),
          organization: f.organization.trim(),
          organization_unit: f.organization_unit.trim(),
          locality: f.locality.trim(),
          state_or_province: f.state_or_province.trim(),
          country: f.country.toUpperCase(),
          email_address: f.email_address.trim(),
          ...(san.length ? { subject_alt_name: san } : {}),
        })
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={tr("Common name (optional)")} hint={tr("Defaults to the vCenter name.")}>{(id) => <Input id={id} value={f.common_name} onChange={set("common_name")} />}</Field>
        <Field label={tr("Organization")}>{(id) => <Input id={id} value={f.organization} onChange={set("organization")} />}</Field>
        <Field label={tr("Organizational unit (optional)")}>{(id) => <Input id={id} value={f.organization_unit} onChange={set("organization_unit")} />}</Field>
        <Field label={tr("City")}>{(id) => <Input id={id} value={f.locality} onChange={set("locality")} />}</Field>
        <Field label={tr("State or province")}>{(id) => <Input id={id} value={f.state_or_province} onChange={set("state_or_province")} />}</Field>
        <Field label={tr("Country code")} hint={tr("Two letters, e.g. VN.")}>{(id) => <Input id={id} value={f.country} maxLength={2} onChange={set("country")} />}</Field>
        <Field label={tr("Email")}>{(id) => <Input id={id} type="email" value={f.email_address} onChange={set("email_address")} />}</Field>
        <Field label={tr("Alternative names (optional)")} hint={tr("Host names or IP addresses, separated by commas.")}>{(id) => <Input id={id} value={f.san} onChange={set("san")} />}</Field>
      </div>
      <p className="text-xs text-warn">{tr(RESTART)}</p>
    </PlatformAction>
  );
}

function CustomDialog({ vc, onClose }: { vc: string; onClose: () => void }) {
  const [cert, setCert] = useState("");
  const [key, setKey] = useState("");
  const [root, setRoot] = useState("");
  const certs = pems(cert);
  const ok = certs.length === 1 && keyOk(key) && (!root.trim() || pems(root).length > 0);
  return (
    <PlatformAction
      scope="vsphere"
      danger
      size="lg"
      onClose={onClose}
      title={tr("Replace with a custom certificate")}
      submitLabel={tr("Replace")}
      canSubmit={ok}
      done={tr("Certificate replaced; vCenter services are restarting")}
      run={() => vs.put(vc, TLS, { cert: certs[0], key: key.trim(), ...(root.trim() ? { root_cert: pems(root).join("\n") } : {}) })}
    >
      <Field label={tr("Certificate (PEM)")} hint={tr("The server certificate signed by your certificate authority.")}>
        {(id) => <Textarea id={id} rows={5} className="font-mono text-xs" value={cert} onChange={(e) => setCert(e.target.value)} />}
      </Field>
      <Field label={tr("Private key (PEM)")} hint={tr("Sent to vCenter only; Rassvet does not keep it.")}>
        {(id) => <Textarea id={id} rows={5} className="font-mono text-xs" autoComplete="off" spellCheck={false} value={key} onChange={(e) => setKey(e.target.value)} />}
      </Field>
      <Field label={tr("Root and intermediate certificates (PEM, optional)")} hint={tr("Needed when vCenter does not trust your certificate authority yet.")}>
        {(id) => <Textarea id={id} rows={4} className="font-mono text-xs" value={root} onChange={(e) => setRoot(e.target.value)} />}
      </Field>
      <p className="text-xs text-warn">{tr(RESTART)}</p>
    </PlatformAction>
  );
}

function AddRootDialog({ vc, onClose }: { vc: string; onClose: () => void }) {
  const [text, setText] = useState("");
  const [alias, setAlias] = useState("");
  const certs = pems(text);
  return (
    <PlatformAction
      scope="vsphere"
      size="md"
      onClose={onClose}
      title={tr("Add a trusted root certificate")}
      submitLabel={tr("Add")}
      canSubmit={certs.length > 0 && certs.length <= 10 && (!alias || ALIAS.test(alias))}
      done={tr("Root certificate added")}
      run={() => vs.post(vc, ROOTS, { cert_chain: { cert_chain: certs }, ...(alias ? { chain: alias } : {}) })}
    >
      <Field label={tr("Certificate chain (PEM)")} hint={certs.length ? tr("{n} certificates found.", { n: certs.length }) : tr("Root first, then intermediates.")}>
        {(id) => <Textarea id={id} rows={8} className="font-mono text-xs" value={text} onChange={(e) => setText(e.target.value)} />}
      </Field>
      <Field label={tr("ID (optional)")} hint={tr("vCenter makes one up when left empty.")}>{(id) => <Input id={id} value={alias} onChange={(e) => setAlias(e.target.value)} />}</Field>
    </PlatformAction>
  );
}

function ViewRootDialog({ vc, chain, onClose }: { vc: string; chain: string; onClose: () => void }) {
  const q = useVs<{ cert_chain: { cert_chain: string[] } }>(vc, `${ROOTS}/${enc(chain)}`, { retry: false });
  return (
    <Dialog open onClose={onClose} title={chain} size="lg">
      <ErrorNotice error={q.error} />
      {q.isPending && <p className="text-sm text-muted">{tr("Loading…")}</p>}
      {q.data?.cert_chain.cert_chain.map((c, i) => (
        <pre key={i} className="mb-3 max-h-64 overflow-auto rounded-md bg-panel p-3 font-mono text-xs select-all">
          {c}
        </pre>
      ))}
    </Dialog>
  );
}

function RemoveRootDialog({ vc, chain, onClose }: { vc: string; chain: string; onClose: () => void }) {
  return (
    <PlatformAction scope="vsphere" danger onClose={onClose} title={tr("Remove root chain {id}", { id: chain })} submitLabel={tr("Remove")} done={tr("Root chain removed")} run={() => vs.del(vc, `${ROOTS}/${enc(chain)}`)}>
      <p className="text-sm">{tr("vCenter stops trusting certificates signed by this authority. Connections to servers that use them fail.")}</p>
    </PlatformAction>
  );
}
