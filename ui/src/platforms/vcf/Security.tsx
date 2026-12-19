/**
 * VCF security and protection through SDDC Manager:
 * - Certificates of a workload domain's components (one tab), their CSRs (a tab) and the
 *   certificate authority (a tab): generating CSRs and certificates, installing them,
 *   uploading signed ones (`/v1/domains/{id}/…`, `/v1/certificate-authorities`).
 * - Passwords of the managed accounts: list (passwords removed by the server), rotate, auto-rotate
 *   policy, expiry check (`/api/platform/vcf-ops/credentials…`, `/v1/credentials/expirations`),
 *   and the rotation tasks (a tab).
 * - Backups of SDDC Manager: SFTP location, schedule and retention, back up now
 *   (`/v1/system/backup-configuration`, `/v1/backups/tasks`).
 */
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { type BulkAction, BulkActionDialog } from "@/components/BulkActions";
import { CodeBlock, copyText } from "@/components/CodeBlock";
import { type Column, DataTable } from "@/components/DataTable";
import type { MenuEntry } from "@/components/Menu";
import { Picker } from "@/components/Picker";
import { SimpleTable } from "@/components/SimpleTable";
import { useToast } from "@/components/Toast";
import { Badge, Button, Card, Detail, ErrorNotice, Field, Icon, Input, Mono, PageHeader, Switch, Tabs } from "@/components/ui";
import { api } from "@/lib/api";
import { fmtDate } from "@/lib/format";
import { tr } from "@/lib/i18n";
import { useTab } from "@/lib/useTab";
import { type Domain, useVcfList, vcf, words } from "./api";
import { type CheckColumn, CheckTable } from "./CheckTable";
import { VcfAction, VcfStatus } from "./common";

type Json = Parameters<typeof api.post>[1];
const enc = encodeURIComponent;

// ------------------------------------------------------------------ Certificates

interface Cert {
  issuedTo?: string;
  issuedBy?: string;
  subject?: string;
  notBefore?: string;
  notAfter?: string;
  numberOfDaysToExpire?: number;
  expirationStatus?: string;
  isInstalled?: boolean;
  serialNumber?: string;
  thumbprint?: string;
  keySize?: string;
  subjectAlternativeName?: string[];
  pemEncoded?: string;
  resource?: { fqdn?: string; type?: string; resourceId?: string };
}

interface Resource {
  fqdn: string;
  type: string;
}

interface Csr {
  csrEncodedContent?: string;
  resource?: Resource;
}

interface Ca {
  id: string;
  commonName?: string;
  serverUrl?: string;
  templateName?: string;
  username?: string;
  organization?: string;
}

/** The components of a domain that have certificates, from the domain itself. */
function resourcesOf(d: Domain | undefined, manager?: string): Resource[] {
  if (!d) return [];
  const out: Resource[] = [];
  if (d.type === "MANAGEMENT" && manager) out.push({ fqdn: manager, type: "SDDC_MANAGER" });
  d.vcenters?.forEach((v) => v.fqdn && out.push({ fqdn: v.fqdn, type: "VCENTER" }));
  if (d.nsxtCluster?.vipFqdn) out.push({ fqdn: d.nsxtCluster.vipFqdn, type: "NSXT_MANAGER" });
  return out;
}

const RESOURCE_COLUMNS: CheckColumn<Resource>[] = [
  { key: "fqdn", header: tr("Component"), mono: true, cell: (r) => r.fqdn, text: (r) => r.fqdn },
  { key: "type", header: tr("Type"), width: "10rem", cell: (r) => words(r.type), text: (r) => words(r.type) },
];

function ResourcePicker({ all, chosen, onChange }: { all: Resource[]; chosen: string[]; onChange: (fqdns: string[]) => void }) {
  return <CheckTable rows={all} columns={RESOURCE_COLUMNS} rowKey={(r) => r.fqdn} chosen={chosen} onChange={onChange} label={tr("Components")} />;
}

const expiryTone = (days?: number) => (days == null ? "neutral" : days < 30 ? "warn" : "neutral");
/** Who a certificate is for: as SDDC Manager says, else its component or subject. */
const issuedTo = (c: Cert) => c.issuedTo ?? c.resource?.fqdn ?? c.subject;
/** A download name from a component's FQDN. */
const fileOf = (s?: string) => (s || "certificate").replace(/[^A-Za-z0-9._-]+/g, "_");

const CERT_TABS = ["certificates", "csrs", "ca"] as const;
const CA_KINDS = ["Microsoft", "OpenSSL"] as const;
type CaKind = (typeof CA_KINDS)[number];

/** A dialog of the page; `only` / `fqdn` start it with one component chosen. */
type CertOp = { kind: "csr" | "generate" | "install"; only?: string } | { kind: "upload"; fqdn?: string } | { kind: "ca"; ca: CaKind } | { kind: "remove"; ca: Ca } | null;

export function Certificates() {
  const [tab, setTab] = useTab(CERT_TABS, "certificates");
  const toast = useToast();
  const domains = useVcfList<Domain>("domains");
  const managers = useVcfList<{ fqdn?: string }>("sddc-managers");
  const [domainId, setDomainId] = useState("");
  const domain = (domains.data ?? []).find((d) => d.id === domainId) ?? domains.data?.[0];
  const id = domain?.id ?? "";
  const certs = useQuery({ queryKey: ["vcf", `domains/${id}/resource-certificates`], queryFn: async () => (await vcf.get<{ elements?: Cert[] }>(`domains/${enc(id)}/resource-certificates`)).elements ?? [], enabled: !!id && tab === "certificates" });
  const csrs = useQuery({ queryKey: ["vcf", `domains/${id}/csrs`], queryFn: async () => (await vcf.get<{ elements?: Csr[] }>(`domains/${enc(id)}/csrs`)).elements ?? [], enabled: !!id && tab === "csrs" });
  const cas = useVcfList<Ca>("certificate-authorities", { enabled: tab === "ca" });
  const [op, setOp] = useState<CertOp>(null);
  const resources = resourcesOf(domain, managers.data?.[0]?.fqdn);
  /** The dialogs act on the domain's components only. */
  const known = (fqdn?: string): fqdn is string => !!fqdn && resources.some((r) => r.fqdn === fqdn);
  const copy = async (text: string) => {
    if (await copyText(text)) toast(tr("Copied"));
  };

  const columns: Column<Cert>[] = [
    { key: "to", header: tr("Issued to"), cell: (c) => <span className="font-mono text-xs">{issuedTo(c) ?? "—"}</span>, value: issuedTo },
    { key: "type", header: tr("Component"), width: "10rem", cell: (c) => words(c.resource?.type), value: (c) => (c.resource?.type ? words(c.resource.type) : undefined) },
    { key: "by", header: tr("Issued by"), hideBelow: "md", cell: (c) => c.issuedBy ?? "—", value: (c) => c.issuedBy },
    { key: "until", header: tr("Valid until"), width: "11rem", cell: (c) => fmtDate(c.notAfter, false) ?? "—", value: (c) => c.notAfter, csv: (c) => fmtDate(c.notAfter, false) },
    {
      key: "days",
      header: tr("Expires in"),
      width: "8rem",
      cell: (c) => (c.numberOfDaysToExpire == null ? "—" : <Badge tone={expiryTone(c.numberOfDaysToExpire)}>{tr("{n} days", { n: c.numberOfDaysToExpire })}</Badge>),
      value: (c) => c.numberOfDaysToExpire,
    },
    { key: "status", header: tr("Status"), width: "8rem", hideBelow: "lg", cell: (c) => <VcfStatus status={c.expirationStatus} />, value: (c) => (c.expirationStatus ? words(c.expirationStatus) : undefined) },
  ];
  const csrColumns: Column<Csr>[] = [
    { key: "fqdn", header: tr("Component"), cell: (c) => <span className="font-mono text-xs">{c.resource?.fqdn ?? "—"}</span>, value: (c) => c.resource?.fqdn },
    { key: "type", header: tr("Type"), width: "11rem", cell: (c) => words(c.resource?.type), value: (c) => (c.resource?.type ? words(c.resource.type) : undefined) },
  ];
  const certActions = (c: Cert): MenuEntry[] => {
    const fqdn = c.resource?.fqdn;
    if (!known(fqdn)) return [];
    return [
      { label: tr("Generate CSR"), icon: "file-code", onSelect: () => setOp({ kind: "csr", only: fqdn }) },
      { label: tr("Generate certificate"), icon: "badge-check", onSelect: () => setOp({ kind: "generate", only: fqdn }) },
      { label: tr("Install certificate"), icon: "shield-check", onSelect: () => setOp({ kind: "install", only: fqdn }) },
      "-",
      { label: tr("Upload signed certificate"), icon: "upload", onSelect: () => setOp({ kind: "upload", fqdn }) },
    ];
  };
  // Microsoft and OpenSSL, plus any other CA SDDC Manager lists.
  const caKinds = [...new Set<string>([...CA_KINDS, ...(cas.data ?? []).map((c) => c.id)])];

  return (
    <>
      <PageHeader
        title={tr("Certificates")}
        description={tr("Certificates of the SDDC Manager, vCenter Server and NSX Manager of each workload domain. Replace them with ones from your certificate authority: generate CSRs, then let SDDC Manager get them signed by the configured CA, or upload certificates you had signed.")}
        actions={
          tab !== "ca" && (
            <div className="flex items-center gap-2">
              <label htmlFor="vcf-cert-domain" className="shrink-0 text-sm text-muted">
                {tr("Workload domain")}
              </label>
              <Picker id="vcf-cert-domain" value={id} onChange={setDomainId} loading={domains.isPending} className="w-56" options={(domains.data ?? []).map((d) => ({ value: d.id, label: d.name, description: words(d.type) }))} />
            </div>
          )
        }
      />
      <Tabs
        className="mb-4"
        value={tab}
        onChange={setTab}
        tabs={[
          { id: "certificates", label: tr("Certificates") },
          { id: "csrs", label: tr("CSRs") },
          { id: "ca", label: tr("Certificate authority") },
        ]}
      />
      {tab === "certificates" && (
        <>
          <ErrorNotice error={domains.error ?? certs.error} className="mb-4" />
          <DataTable
            rows={certs.data}
            columns={columns}
            rowKey={(c) => c.serialNumber ?? c.thumbprint ?? c.issuedTo ?? JSON.stringify(c)}
            loading={certs.isPending && !!id}
            tableId="vcf-certificates"
            noun={tr("certificates")}
            rowLabel={(c) => issuedTo(c) ?? ""}
            empty={tr("No certificates.")}
            onRefresh={() => certs.refetch()}
            refreshing={certs.isFetching}
            toolbar={
              <>
                <Button className="h-9" onClick={() => setOp({ kind: "generate" })} disabled={!id}>
                  {tr("Generate certificates")}
                </Button>
                <Button className="h-9" onClick={() => setOp({ kind: "install" })} disabled={!id}>
                  {tr("Install certificates")}
                </Button>
                <Button className="h-9" onClick={() => setOp({ kind: "upload" })} disabled={!id}>
                  <Icon name="upload" />
                  {tr("Upload signed certificate")}
                </Button>
              </>
            }
            expand={(c) => <CertDetails c={c} />}
            rowActions={certActions}
          />
        </>
      )}
      {tab === "csrs" && (
        <>
          <p className="mb-4 text-sm text-muted">{tr("Copy a request to your certificate authority, then upload the signed certificate.")}</p>
          <ErrorNotice error={domains.error ?? csrs.error} className="mb-4" />
          <DataTable
            rows={csrs.data}
            columns={csrColumns}
            rowKey={(c) => c.resource?.fqdn ?? c.csrEncodedContent ?? JSON.stringify(c)}
            loading={csrs.isPending && !!id}
            tableId="vcf-csrs"
            noun={tr("CSRs")}
            rowLabel={(c) => c.resource?.fqdn ?? ""}
            empty={tr("No CSRs: generate them first.")}
            onRefresh={() => csrs.refetch()}
            refreshing={csrs.isFetching}
            toolbar={
              <>
                <Button className="h-9" onClick={() => setOp({ kind: "csr" })} disabled={!id}>
                  <Icon name="plus" />
                  {tr("Generate CSRs")}
                </Button>
                <Button className="h-9" onClick={() => setOp({ kind: "upload" })} disabled={!id}>
                  <Icon name="upload" />
                  {tr("Upload signed certificate")}
                </Button>
              </>
            }
            expand={(c) => (c.csrEncodedContent ? <CodeBlock code={c.csrEncodedContent} filename={`${fileOf(c.resource?.fqdn)}.csr`} /> : <p className="py-2 text-sm text-muted">—</p>)}
            rowActions={(c) => [
              { label: tr("Copy CSR"), icon: "copy", disabled: !c.csrEncodedContent, onSelect: () => copy(c.csrEncodedContent ?? "") },
              known(c.resource?.fqdn) && { label: tr("Upload signed certificate"), icon: "upload", onSelect: () => setOp({ kind: "upload", fqdn: c.resource?.fqdn }) },
            ]}
          />
        </>
      )}
      {tab === "ca" && (
        <>
          <p className="mb-4 max-w-[100ch] text-sm text-muted">{tr("The CA SDDC Manager asks to sign certificates when you generate them: a Microsoft Active Directory Certificate Services server, or the OpenSSL CA built into SDDC Manager.")}</p>
          <ErrorNotice error={cas.error} className="mb-4" />
          <div className="grid items-start gap-6 lg:grid-cols-2">
            {caKinds.map((kind) => {
              const c = cas.data?.find((x) => x.id === kind);
              const configurable = (CA_KINDS as readonly string[]).includes(kind);
              return (
                <Card
                  key={kind}
                  title={tr("{kind} CA", { kind })}
                  actions={
                    <>
                      {configurable && (
                        <Button className="h-8 px-2.5" disabled={cas.isPending} onClick={() => setOp({ kind: "ca", ca: kind as CaKind })}>
                          {c ? tr("Reconfigure") : tr("Configure")}
                        </Button>
                      )}
                      {c && (
                        <Button className="h-8 px-2.5 text-led-red" variant="ghost" onClick={() => setOp({ kind: "remove", ca: c })}>
                          {tr("Remove")}
                        </Button>
                      )}
                    </>
                  }
                >
                  {cas.isPending ? (
                    <p className="text-sm text-muted">{tr("Loading…")}</p>
                  ) : c ? (
                    <dl>
                      {c.serverUrl && <Detail label={tr("Server")}>{c.serverUrl}</Detail>}
                      {c.templateName && <Detail label={tr("Template")}>{c.templateName}</Detail>}
                      {c.username && <Detail label={tr("User")}>{c.username}</Detail>}
                      {c.commonName && <Detail label={tr("Common name")}>{c.commonName}</Detail>}
                      {c.organization && <Detail label={tr("Organization")}>{c.organization}</Detail>}
                    </dl>
                  ) : (
                    <p className="text-sm text-muted">{tr("Not configured")}</p>
                  )}
                </Card>
              );
            })}
          </div>
        </>
      )}
      {op?.kind === "ca" && <CaForm kind={op.ca} existing={(cas.data ?? []).some((c) => c.id === op.ca)} onClose={() => setOp(null)} />}
      {op?.kind === "remove" && (
        <VcfAction danger onClose={() => setOp(null)} title={tr("Remove the {id} certificate authority?", { id: op.ca.id })} submitLabel={tr("Remove")} done={tr("Certificate authority removed")} run={() => vcf.del(`certificate-authorities/${enc(op.ca.id)}`)}>
          <p className="text-sm">{tr("Installed certificates stay; SDDC Manager can't generate new ones with this CA any more.")}</p>
        </VcfAction>
      )}
      {op?.kind === "csr" && domain && <CsrDialog domain={domain} resources={resources} only={op.only} onClose={() => setOp(null)} />}
      {op?.kind === "generate" && domain && <GenerateDialog domain={domain} resources={resources} only={op.only} onClose={() => setOp(null)} />}
      {op?.kind === "install" && domain && <InstallDialog domain={domain} resources={resources} only={op.only} onClose={() => setOp(null)} />}
      {op?.kind === "upload" && domain && <UploadDialog domain={domain} resources={resources} fqdn={op.fqdn} onClose={() => setOp(null)} />}
    </>
  );
}

/** A certificate's details and PEM, under its row. */
function CertDetails({ c }: { c: Cert }) {
  return (
    <div className="grid items-start gap-x-6 gap-y-3 xl:grid-cols-2">
      <dl className="min-w-0">
        <Detail label={tr("Subject")} wrap>
          {c.subject ?? "—"}
        </Detail>
        <Detail label={tr("Issued by")} wrap>
          {c.issuedBy ?? "—"}
        </Detail>
        <Detail label={tr("Valid from")}>{fmtDate(c.notBefore) ?? "—"}</Detail>
        <Detail label={tr("Valid until")}>{fmtDate(c.notAfter) ?? "—"}</Detail>
        <Detail label={tr("Alternative names")} wrap>
          {c.subjectAlternativeName?.join(", ") || "—"}
        </Detail>
        <Detail label={tr("Serial number")}>{c.serialNumber ? <Mono>{c.serialNumber}</Mono> : "—"}</Detail>
        <Detail label={tr("Thumbprint")} wrap>
          {c.thumbprint ? <Mono className="break-all">{c.thumbprint}</Mono> : "—"}
        </Detail>
        <Detail label={tr("Key size")}>{c.keySize ?? "—"}</Detail>
      </dl>
      {c.pemEncoded && (
        <div className="min-w-0">
          <CodeBlock code={c.pemEncoded} filename={`${fileOf(c.resource?.fqdn ?? c.issuedTo)}.pem`} />
        </div>
      )}
    </div>
  );
}

function CaForm({ kind, existing, onClose }: { kind: "OpenSSL" | "Microsoft"; existing: boolean; onClose: () => void }) {
  const [v, setV] = useState({ serverUrl: "", templateName: "", username: "", secret: "", commonName: "", country: "US", state: "", locality: "", organization: "", organizationUnit: "" });
  const set = (p: Partial<typeof v>) => setV((o) => ({ ...o, ...p }));
  // Reconfiguring changes only the template (Microsoft) or the common name (OpenSSL).
  const ms = kind === "Microsoft";
  const ok = ms ? (existing ? !!v.templateName.trim() : /^https:\/\/.+/.test(v.serverUrl.trim()) && !!v.templateName.trim() && !!v.username.trim() && !!v.secret) : existing ? !!v.commonName.trim() : !!v.commonName.trim() && /^[A-Z]{2}$/.test(v.country) && !!v.state.trim() && !!v.locality.trim() && !!v.organization.trim() && !!v.organizationUnit.trim();
  return (
    <VcfAction
      onClose={onClose}
      size="md"
      title={existing ? tr("Reconfigure the {kind} CA", { kind }) : tr("Configure the {kind} CA", { kind })}
      submitLabel={tr("Save")}
      canSubmit={ok}
      done={tr("Certificate authority saved")}
      run={() => {
        const t = (s: string) => s.trim();
        if (ms) return existing ? vcf.patch("certificate-authorities", { microsoftCertificateAuthoritySpec: { templateName: t(v.templateName) } }) : vcf.put("certificate-authorities", { microsoftCertificateAuthoritySpec: { serverUrl: t(v.serverUrl), templateName: t(v.templateName), username: t(v.username), secret: v.secret } });
        return existing
          ? vcf.patch("certificate-authorities", { openSSLCertificateAuthoritySpec: { commonName: t(v.commonName) } })
          : vcf.put("certificate-authorities", { openSSLCertificateAuthoritySpec: { commonName: t(v.commonName), country: v.country, state: t(v.state), locality: t(v.locality), organization: t(v.organization), organizationUnit: t(v.organizationUnit) } });
      }}
    >
      {ms && !existing && <Field label={tr("Server URL")} hint={tr("e.g. https://ca01.rainpole.io/certsrv")}>{(id) => <Input id={id} value={v.serverUrl} onChange={(e) => set({ serverUrl: e.target.value })} />}</Field>}
      {ms && <Field label={tr("Template")}>{(id) => <Input id={id} value={v.templateName} onChange={(e) => set({ templateName: e.target.value })} placeholder="VMware" />}</Field>}
      {ms && !existing && <Field label={tr("User")}>{(id) => <Input id={id} value={v.username} onChange={(e) => set({ username: e.target.value })} placeholder="svc-vcf-ca@rainpole.io" />}</Field>}
      {ms && !existing && <Field label={tr("Password")} hint={tr("Sent once to SDDC Manager, which keeps it; never shown again.")}>{(id) => <Input id={id} type="password" autoComplete="new-password" value={v.secret} onChange={(e) => set({ secret: e.target.value })} />}</Field>}
      {!ms && <Field label={tr("Common name")}>{(id) => <Input id={id} value={v.commonName} onChange={(e) => set({ commonName: e.target.value })} placeholder="sfo-vcf01.sfo.rainpole.io" />}</Field>}
      {!ms && !existing && (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={tr("Country (2 letters)")}>{(id) => <Input id={id} value={v.country} onChange={(e) => set({ country: e.target.value.toUpperCase() })} maxLength={2} />}</Field>
          <Field label={tr("State")}>{(id) => <Input id={id} value={v.state} onChange={(e) => set({ state: e.target.value })} />}</Field>
          <Field label={tr("Locality")}>{(id) => <Input id={id} value={v.locality} onChange={(e) => set({ locality: e.target.value })} />}</Field>
          <Field label={tr("Organization")}>{(id) => <Input id={id} value={v.organization} onChange={(e) => set({ organization: e.target.value })} />}</Field>
          <Field label={tr("Organizational unit")}>{(id) => <Input id={id} value={v.organizationUnit} onChange={(e) => set({ organizationUnit: e.target.value })} />}</Field>
        </div>
      )}
    </VcfAction>
  );
}

function CsrDialog({ domain, resources, only, onClose }: { domain: Domain; resources: Resource[]; only?: string; onClose: () => void }) {
  const [chosen, setChosen] = useState(only ? [only] : resources.map((r) => r.fqdn));
  const [v, setV] = useState({ country: "US", state: "", locality: "", organization: "", organizationUnit: "", email: "", keySize: "3072" });
  const set = (p: Partial<typeof v>) => setV((o) => ({ ...o, ...p }));
  const ok = chosen.length > 0 && /^[A-Z]{2}$/.test(v.country) && !!v.state.trim() && !!v.locality.trim() && !!v.organization.trim() && !!v.organizationUnit.trim() && (!v.email || /^[^@\s]+@[^@\s]+$/.test(v.email));
  return (
    <VcfAction
      onClose={onClose}
      size="md"
      title={tr("Generate CSRs for {name}", { name: domain.name })}
      description={tr("SDDC Manager makes a new key pair and certificate signing request for each component. The private keys stay in SDDC Manager.")}
      submitLabel={tr("Generate")}
      canSubmit={ok}
      done={tr("Generating CSRs: follow it in Tasks")}
      run={() =>
        vcf.put(`domains/${enc(domain.id)}/csrs`, {
          csrGenerationSpec: { country: v.country, state: v.state.trim(), locality: v.locality.trim(), organization: v.organization.trim(), organizationUnit: v.organizationUnit.trim(), ...(v.email ? { email: v.email.trim() } : {}), keySize: v.keySize, keyAlgorithm: "RSA" },
          resources: resources.filter((r) => chosen.includes(r.fqdn)),
        } as unknown as Json)
      }
    >
      <ResourcePicker all={resources} chosen={chosen} onChange={setChosen} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={tr("Country (2 letters)")}>{(id) => <Input id={id} value={v.country} onChange={(e) => set({ country: e.target.value.toUpperCase() })} maxLength={2} />}</Field>
        <Field label={tr("State")}>{(id) => <Input id={id} value={v.state} onChange={(e) => set({ state: e.target.value })} />}</Field>
        <Field label={tr("Locality")}>{(id) => <Input id={id} value={v.locality} onChange={(e) => set({ locality: e.target.value })} />}</Field>
        <Field label={tr("Organization")}>{(id) => <Input id={id} value={v.organization} onChange={(e) => set({ organization: e.target.value })} />}</Field>
        <Field label={tr("Organizational unit")}>{(id) => <Input id={id} value={v.organizationUnit} onChange={(e) => set({ organizationUnit: e.target.value })} />}</Field>
        <Field label={tr("Email (optional)")}>{(id) => <Input id={id} value={v.email} onChange={(e) => set({ email: e.target.value })} />}</Field>
        <Field label={tr("Key size")}>{(id) => <Picker id={id} value={v.keySize} onChange={(k) => set({ keySize: k })} options={["2048", "3072", "4096"].map((k) => ({ value: k, label: `RSA ${k}` }))} />}</Field>
      </div>
    </VcfAction>
  );
}

function GenerateDialog({ domain, resources, only, onClose }: { domain: Domain; resources: Resource[]; only?: string; onClose: () => void }) {
  const cas = useVcfList<Ca>("certificate-authorities");
  const [ca, setCa] = useState("");
  const [chosen, setChosen] = useState(only ? [only] : resources.map((r) => r.fqdn));
  const caId = ca || cas.data?.[0]?.id || "";
  return (
    <VcfAction
      onClose={onClose}
      size="md"
      title={tr("Generate certificates for {name}", { name: domain.name })}
      description={tr("SDDC Manager sends the CSRs to the certificate authority and keeps the signed certificates. Install them afterwards.")}
      submitLabel={tr("Generate")}
      canSubmit={!!caId && chosen.length > 0}
      done={tr("Generating certificates: follow it in Tasks")}
      run={() => vcf.put(`domains/${enc(domain.id)}/certificates`, { caType: caId, resources: resources.filter((r) => chosen.includes(r.fqdn)) } as unknown as Json)}
    >
      <Field label={tr("Certificate authority")}>{(id) => <Picker id={id} value={caId} onChange={setCa} loading={cas.isPending} emptyText={tr("Configure a certificate authority first")} options={(cas.data ?? []).map((c) => ({ value: c.id, label: c.id }))} />}</Field>
      <ResourcePicker all={resources} chosen={chosen} onChange={setChosen} />
    </VcfAction>
  );
}

function InstallDialog({ domain, resources, only, onClose }: { domain: Domain; resources: Resource[]; only?: string; onClose: () => void }) {
  const [chosen, setChosen] = useState(only ? [only] : resources.map((r) => r.fqdn));
  return (
    <VcfAction
      onClose={onClose}
      danger
      size="md"
      title={tr("Install certificates on {name}?", { name: domain.name })}
      description={tr("Replaces the certificates of the chosen components with the generated ones. Their services restart; sessions to them drop for a few minutes.")}
      submitLabel={tr("Install")}
      canSubmit={chosen.length > 0}
      done={tr("Installing certificates: follow it in Tasks")}
      run={() => vcf.patch(`domains/${enc(domain.id)}/certificates`, { operationType: "INSTALL", resources: resources.filter((r) => chosen.includes(r.fqdn)) } as unknown as Json)}
    >
      <ResourcePicker all={resources} chosen={chosen} onChange={setChosen} />
    </VcfAction>
  );
}

const PEM_RE = /^-----BEGIN CERTIFICATE-----[\s\S]+-----END CERTIFICATE-----\s*$/;

function UploadDialog({ domain, resources, fqdn: initial, onClose }: { domain: Domain; resources: Resource[]; fqdn?: string; onClose: () => void }) {
  const [fqdn, setFqdn] = useState(initial ?? resources[0]?.fqdn ?? "");
  const [cert, setCert] = useState("");
  const [ca, setCa] = useState("");
  const [phase, setPhase] = useState("");
  const ok = !!fqdn && PEM_RE.test(cert.trim()) && PEM_RE.test(ca.trim()) && !/PRIVATE KEY/.test(cert + ca);
  return (
    <VcfAction
      onClose={onClose}
      danger
      size="lg"
      title={tr("Upload a signed certificate")}
      description={tr("For a component whose CSR you had signed by your own CA. SDDC Manager checks it against the CSR's key first, then installs it.")}
      submitLabel={tr("Validate and install")}
      canSubmit={ok && !phase}
      done={tr("Installing the certificate: follow it in Tasks")}
      run={async () => {
        const body = [{ resourceFqdn: fqdn, resourceCertificate: cert.trim(), caCertificate: ca.trim() }] as unknown as Json;
        try {
          setPhase(tr("Validating the certificate…"));
          let v = await vcf.put<{ validationId: string; completed?: boolean; validations?: { validationStatus?: string; validationMessage?: string }[] }>(`domains/${enc(domain.id)}/resource-certificates/validations`, body);
          for (let i = 0; !v.completed && i < 60; i++) {
            await new Promise((r) => setTimeout(r, 2000));
            v = await vcf.get(`domains/${enc(domain.id)}/resource-certificates/validations/${enc(v.validationId)}`);
          }
          const bad = (v.validations ?? []).filter((x) => x.validationStatus !== "SUCCESSFUL");
          if (!v.completed || bad.length) throw new Error(bad.map((x) => x.validationMessage).filter(Boolean).join("; ") || tr("The certificate didn't pass the validation."));
          setPhase(tr("Installing…"));
          return await vcf.put(`domains/${enc(domain.id)}/resource-certificates`, body);
        } finally {
          setPhase("");
        }
      }}
    >
      <Field label={tr("Component")}>{(id) => <Picker id={id} value={fqdn} onChange={setFqdn} options={resources.map((r) => ({ value: r.fqdn, label: r.fqdn, description: words(r.type) }))} />}</Field>
      <Field label={tr("Signed certificate (PEM)")}>{(id) => <textarea id={id} value={cert} onChange={(e) => setCert(e.target.value)} rows={6} className="w-full rounded-md border border-line bg-panel p-2 font-mono text-xs" placeholder="-----BEGIN CERTIFICATE-----" />}</Field>
      <Field label={tr("CA certificate chain (PEM)")}>{(id) => <textarea id={id} value={ca} onChange={(e) => setCa(e.target.value)} rows={6} className="w-full rounded-md border border-line bg-panel p-2 font-mono text-xs" placeholder="-----BEGIN CERTIFICATE-----" />}</Field>
      {/PRIVATE KEY/.test(cert + ca) && <p className="text-sm text-led-red">{tr("Remove the private key: only certificates are uploaded (SDDC Manager has the key of its CSR).")}</p>}
      {phase && <p className="text-sm text-muted">{phase}</p>}
    </VcfAction>
  );
}

// ------------------------------------------------------------------ Passwords

interface Credential {
  id: string;
  credentialType?: string;
  accountType?: string;
  username?: string;
  creationTimestamp?: string;
  modificationTimestamp?: string;
  autoRotatePolicy?: { enableAutoRotatePolicy?: boolean; frequencyInDays?: number; nextSchedule?: string };
  resource?: { resourceId?: string; resourceName?: string; resourceIp?: string; resourceType?: string; domainName?: string };
}

interface CredTask {
  id: string;
  name?: string;
  type?: string;
  status?: string;
  creationTimestamp?: string;
  subTasks?: { resourceName?: string; username?: string; credentialType?: string; status?: string; name?: string }[];
}

const ops = {
  get: <T,>(path: string) => api.get<T>(`/platform/vcf-ops/${path}`),
  post: <T,>(path: string, body: Json) => api.post<T>(`/platform/vcf-ops/${path}`, body),
};

function element(c: Credential) {
  return { resourceName: c.resource?.resourceName ?? "", resourceType: c.resource?.resourceType ?? "", credentials: [{ credentialType: c.credentialType ?? "", username: c.username ?? "" }] };
}

function AutoRotateForm({ onChange }: { onChange: (v: unknown) => void }) {
  const [on, setOn] = useState(true);
  const [days, setDays] = useState("30");
  const ok = !on || (/^\d+$/.test(days) && +days >= 1 && +days <= 365);
  useEffect(() => onChange(ok ? { enabled: on, days: +days } : undefined), [ok, on, days, onChange]);
  return (
    <div className="space-y-3">
      <Switch checked={on} onChange={setOn} label={tr("Rotate automatically")} />
      {on && <Field label={tr("Every (days)")}>{(id) => <Input id={id} value={days} onChange={(e) => setDays(e.target.value)} inputMode="numeric" />}</Field>}
    </div>
  );
}

const service = (c: Credential) => c.accountType !== "SERVICE" || tr("service accounts are managed by SDDC Manager");
const accountLabel = (c: Credential) => `${c.username} @ ${c.resource?.resourceName}`;

/** Rotate: on the selected accounts, or (with its own title) on one account from its ⋮ menu. */
const rotate = (title: string): BulkAction<Credential> => ({
  id: "rotate",
  label: tr("Rotate"),
  icon: "refresh",
  danger: true,
  title,
  body: tr("SDDC Manager sets a new random password on each component and keeps it. Integrations that use these accounts with a stored password stop working until they get the new one."),
  past: tr("rotated"),
  check: service,
  run: (c) => ops.post("credentials/rotate", { elements: [element(c)] }),
});

/** Auto-rotate policy: on the selected accounts, or (with its own title) on one account. */
const autoRotate = (title: string): BulkAction<Credential> => ({
  id: "auto",
  label: tr("Auto-rotate…"),
  icon: "clock",
  title,
  past: tr("updated"),
  check: service,
  form: AutoRotateForm,
  run: (c, input) => {
    const i = input as { enabled: boolean; days: number };
    return ops.post("credentials/auto-rotate", { elements: [element(c)], enabled: i.enabled, frequencyInDays: i.days });
  },
});

const PW_TABS = ["accounts", "tasks"] as const;
/** Rotation tasks SDDC Manager can still cancel: those that didn't succeed (running or failed). */
const cancellable = (t: CredTask) => !!t.status && t.status !== "SUCCESSFUL";

export function Passwords() {
  const [tab, setTab] = useTab(PW_TABS, "accounts");
  const [type, setType] = useState("");
  const list = useQuery({ queryKey: ["vcf", "ops:credentials", type], queryFn: async () => (await ops.get<{ elements?: Credential[] }>(`credentials${type ? `?resourceType=${enc(type)}` : ""}`)).elements ?? [] });
  const tasks = useQuery({ queryKey: ["vcf", "ops:credentials/tasks"], queryFn: async () => (await ops.get<{ elements?: CredTask[] }>("credentials/tasks")).elements ?? [], refetchInterval: 15_000, enabled: tab === "tasks" });
  const [cancelling, setCancelling] = useState<CredTask | null>(null);
  const [single, setSingle] = useState<{ action: BulkAction<Credential>; row: Credential } | null>(null);
  const types = ["", "SDDC_MANAGER", "VCENTER", "PSC", "NSXT_MANAGER", "NSXT_EDGE", "ESXI", "BACKUP", "VRSLCM"];
  const kind = (c: Credential) => `${words(c.credentialType)} · ${words(c.accountType)}`;
  const columns: Column<Credential>[] = [
    { key: "resource", header: tr("Component"), cell: (c) => <span className="font-mono text-xs">{c.resource?.resourceName ?? "—"}</span>, value: (c) => c.resource?.resourceName },
    { key: "type", header: tr("Type"), width: "9rem", cell: (c) => words(c.resource?.resourceType), value: (c) => (c.resource?.resourceType ? words(c.resource.resourceType) : undefined) },
    { key: "user", header: tr("Account"), width: "14rem", cell: (c) => <span className="font-mono text-xs">{c.username}</span>, value: (c) => c.username },
    { key: "kind", header: tr("Kind"), width: "8rem", hideBelow: "md", cell: kind, value: kind },
    { key: "domain", header: tr("Workload domain"), hideBelow: "lg", cell: (c) => c.resource?.domainName ?? "—", value: (c) => c.resource?.domainName },
    {
      key: "auto",
      header: tr("Auto-rotate"),
      width: "9rem",
      hideBelow: "lg",
      cell: (c) => (c.autoRotatePolicy?.enableAutoRotatePolicy ? <Badge tone="accent">{tr("every {n} days", { n: c.autoRotatePolicy.frequencyInDays ?? "?" })}</Badge> : "—"),
      value: (c) => c.autoRotatePolicy?.frequencyInDays,
    },
    { key: "changed", header: tr("Changed"), width: "10rem", hideBelow: "md", cell: (c) => fmtDate(c.modificationTimestamp, false), value: (c) => c.modificationTimestamp },
  ];
  const taskColumns: Column<CredTask>[] = [
    { key: "name", header: tr("Task"), cell: (t) => <span className="font-medium">{t.name ?? words(t.type)}</span>, value: (t) => t.name ?? words(t.type) },
    { key: "status", header: tr("Status"), width: "9rem", cell: (t) => <VcfStatus status={t.status} />, value: (t) => (t.status ? words(t.status) : undefined) },
    { key: "accounts", header: tr("Accounts"), width: "7rem", className: "tabular-nums", cell: (t) => t.subTasks?.length ?? 0, value: (t) => t.subTasks?.length ?? 0 },
    { key: "created", header: tr("Created"), width: "13rem", hideBelow: "sm", cell: (t) => fmtDate(t.creationTimestamp) ?? "—", value: (t) => t.creationTimestamp, csv: (t) => fmtDate(t.creationTimestamp) },
    { key: "id", header: tr("ID"), width: "9rem", hideBelow: "lg", mono: true, cell: (t) => t.id, value: (t) => t.id },
  ];
  return (
    <>
      <PageHeader
        title={tr("Passwords")}
        description={tr("Accounts SDDC Manager manages on every component. Rotating gives an account a new random password chosen by SDDC Manager. Passwords are never shown here: look them up in SDDC Manager when you need one.")}
      />
      <Tabs
        className="mb-4"
        value={tab}
        onChange={setTab}
        tabs={[
          { id: "accounts", label: tr("Accounts") },
          { id: "tasks", label: tr("Rotation tasks") },
        ]}
      />
      {tab === "accounts" && (
        <>
          <ErrorNotice error={list.error} className="mb-4" />
          <DataTable
            rows={list.data}
            columns={columns}
            rowKey={(c) => c.id}
            loading={list.isPending}
            tableId="vcf-passwords"
            noun={tr("accounts")}
            rowLabel={accountLabel}
            empty={tr("No accounts.")}
            onRefresh={() => list.refetch()}
            refreshing={list.isFetching}
            toolbar={<Picker aria-label={tr("Component type")} value={type} onChange={setType} size="sm" className="w-48" options={types.map((t) => ({ value: t, label: t ? words(t) : tr("All components") }))} />}
            bulkActions={[rotate(tr("Rotate the passwords of the selected accounts?")), autoRotate(tr("Set the auto-rotate policy of the selected accounts"))]}
            rowActions={(c) =>
              [rotate(tr("Rotate the password of {name}?", { name: accountLabel(c) })), autoRotate(tr("Set the auto-rotate policy of {name}", { name: accountLabel(c) }))].map((a) => {
                const ok = a.check?.(c) ?? true;
                return { label: a.label, icon: a.icon, danger: a.danger, disabled: ok === true ? false : ok, onSelect: () => setSingle({ action: a, row: c }) };
              })
            }
          />
        </>
      )}
      {tab === "tasks" && (
        <>
          <ErrorNotice error={tasks.error} className="mb-4" />
          <DataTable
            rows={tasks.data}
            columns={taskColumns}
            rowKey={(t) => t.id}
            loading={tasks.isPending}
            tableId="vcf-password-tasks"
            noun={tr("tasks")}
            rowLabel={(t) => t.name ?? t.id}
            empty={tr("No rotation tasks.")}
            onRefresh={() => tasks.refetch()}
            refreshing={tasks.isFetching}
            expand={(t) =>
              t.subTasks?.length ? (
                <div className="overflow-hidden rounded-md border border-line bg-panel">
                  <SimpleTable
                    rows={t.subTasks.map((s, i) => ({ ...s, i }))}
                    rowKey={(s) => String(s.i)}
                    columns={[
                      { key: "resource", header: tr("Component"), mono: true, cell: (s) => s.resourceName ?? "—" },
                      { key: "user", header: tr("Account"), mono: true, cell: (s) => s.username ?? "—" },
                      { key: "kind", header: tr("Kind"), width: "8rem", cell: (s) => (s.credentialType ? words(s.credentialType) : "—") },
                      { key: "status", header: tr("Status"), width: "9rem", cell: (s) => <VcfStatus status={s.status} />, title: (s) => words(s.status) },
                    ]}
                  />
                </div>
              ) : (
                <p className="py-2 text-sm text-muted">{tr("No accounts.")}</p>
              )
            }
            rowActions={(t) => [cancellable(t) && { label: tr("Cancel task"), icon: "ban", danger: true, onSelect: () => setCancelling(t) }]}
          />
        </>
      )}
      {single && <BulkActionDialog action={single.action} rows={[single.row]} rowKey={(c) => c.id} rowLabel={accountLabel} noun={tr("accounts")} onClose={() => setSingle(null)} onFinished={() => list.refetch()} />}
      {cancelling && (
        <VcfAction danger onClose={() => setCancelling(null)} title={tr("Cancel this rotation task?")} submitLabel={tr("Cancel task")} done={tr("Rotation task cancelled")} run={() => vcf.del(`credentials/tasks/${enc(cancelling.id)}`)}>
          <p className="text-sm">{tr("Accounts already rotated keep their new password; the others keep their current one.")}</p>
        </VcfAction>
      )}
    </>
  );
}

// ------------------------------------------------------------------ Backups

interface BackupLocation {
  server?: string;
  port?: number;
  protocol?: string;
  username?: string;
  directoryPath?: string;
  sshFingerprint?: string;
}
interface BackupSchedule {
  resourceType?: string;
  takeScheduledBackups?: boolean;
  frequency?: "WEEKLY" | "HOURLY" | string;
  daysOfWeek?: string[];
  hourOfDay?: number;
  minuteOfHour?: number;
  takeBackupOnStateChange?: boolean;
  retentionPolicy?: { numberOfMostRecentBackups?: number; numberOfDaysOfHourlyBackups?: number; numberOfDaysOfDailyBackups?: number };
}
interface BackupConfig {
  backupLocations?: BackupLocation[];
  backupSchedules?: BackupSchedule[];
  isConfigured?: boolean;
}

const DAYS = ["MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY", "SUNDAY"];
const DEFAULT_SCHEDULE: BackupSchedule = {
  resourceType: "SDDC_MANAGER",
  takeScheduledBackups: true,
  frequency: "WEEKLY",
  daysOfWeek: ["SUNDAY"],
  hourOfDay: 2,
  minuteOfHour: 0,
  takeBackupOnStateChange: true,
  retentionPolicy: { numberOfMostRecentBackups: 10, numberOfDaysOfHourlyBackups: 2, numberOfDaysOfDailyBackups: 15 },
};

/** The passphrase rules of SDDC Manager backups: 12+ characters, an upper case letter, two digits, a special character. */
export function passphraseOk(p: string) {
  return p.length >= 12 && /[A-Z]/.test(p) && (p.match(/\d/g) ?? []).length >= 2 && /[^A-Za-z0-9]/.test(p);
}

export function Backups() {
  const q = useQuery({ queryKey: ["vcf", "system/backup-configuration"], queryFn: () => vcf.get<BackupConfig>("system/backup-configuration") });
  const [op, setOp] = useState<"location" | "schedule" | "now" | null>(null);
  const loc = q.data?.backupLocations?.[0];
  const sch = q.data?.backupSchedules?.[0];
  return (
    <>
      <PageHeader
        title={tr("Backups")}
        description={tr("File-based backups of SDDC Manager to an SFTP server, encrypted with a passphrase. vCenter Server and NSX Manager backups are set in those products.")}
        actions={
          <>
            <Button onClick={() => setOp("location")}>{q.data?.isConfigured ? tr("Change location") : tr("Configure backups")}</Button>
            <Button onClick={() => setOp("schedule")} disabled={!q.data?.isConfigured}>{tr("Edit schedule")}</Button>
            <Button variant="primary" onClick={() => setOp("now")} disabled={!q.data?.isConfigured}>
              <Icon name="database-backup" />
              {tr("Back up now")}
            </Button>
          </>
        }
      />
      <ErrorNotice error={q.error} className="mb-4" />
      <div className="grid items-start gap-6 lg:grid-cols-2">
        <Card title={tr("Location")}>
          {!q.data?.isConfigured && !q.isPending && <p className="text-sm text-muted">{tr("Backups are not configured.")}</p>}
          {loc && (
            <dl>
              <Detail label={tr("Server")}>{`${loc.protocol ?? "SFTP"}://${loc.server}:${loc.port ?? 22}`}</Detail>
              <Detail label={tr("Directory")}>{loc.directoryPath ?? "—"}</Detail>
              <Detail label={tr("User")}>{loc.username ?? "—"}</Detail>
              <Detail label={tr("SSH fingerprint")} wrap>{loc.sshFingerprint ?? "—"}</Detail>
            </dl>
          )}
        </Card>
        <Card title={tr("Schedule")}>
          {sch ? (
            <dl>
              <Detail label={tr("Scheduled backups")}>{sch.takeScheduledBackups ? (sch.frequency === "HOURLY" ? tr("Every hour at :{m}", { m: String(sch.minuteOfHour ?? 0).padStart(2, "0") }) : tr("{days} at {h}:{m}", { days: (sch.daysOfWeek ?? []).map((d) => words(d)).join(", "), h: String(sch.hourOfDay ?? 0).padStart(2, "0"), m: String(sch.minuteOfHour ?? 0).padStart(2, "0") })) : tr("Off")}</Detail>
              <Detail label={tr("After changes")}>{sch.takeBackupOnStateChange ? tr("Yes") : tr("No")}</Detail>
              <Detail label={tr("Keep")}>{tr("{n} latest, hourly for {h} days, daily for {d} days", { n: sch.retentionPolicy?.numberOfMostRecentBackups ?? "?", h: sch.retentionPolicy?.numberOfDaysOfHourlyBackups ?? "?", d: sch.retentionPolicy?.numberOfDaysOfDailyBackups ?? "?" })}</Detail>
            </dl>
          ) : (
            <p className="text-sm text-muted">{tr("No schedule.")}</p>
          )}
        </Card>
      </div>
      {op === "location" && <LocationDialog current={loc} schedule={sch} onClose={() => setOp(null)} />}
      {op === "schedule" && <ScheduleDialog current={sch ?? DEFAULT_SCHEDULE} onClose={() => setOp(null)} />}
      {op === "now" && (
        <VcfAction onClose={() => setOp(null)} title={tr("Back up SDDC Manager now?")} submitLabel={tr("Back up")} done={tr("Backup started: follow it in Tasks")} run={() => vcf.post("backups/tasks", { elements: [{ resourceType: "SDDC_MANAGER" }] })}>
          <p className="text-sm">{tr("A backup of SDDC Manager goes to the configured SFTP server.")}</p>
        </VcfAction>
      )}
    </>
  );
}

function LocationDialog({ current, schedule, onClose }: { current?: BackupLocation; schedule?: BackupSchedule; onClose: () => void }) {
  const [v, setV] = useState({ server: current?.server ?? "", port: String(current?.port ?? 22), username: current?.username ?? "", password: "", directoryPath: current?.directoryPath ?? "", sshFingerprint: current?.sshFingerprint ?? "", passphrase: "", passphrase2: "" });
  const set = (p: Partial<typeof v>) => setV((o) => ({ ...o, ...p }));
  const ok = /^[a-zA-Z0-9.-]{1,253}$/.test(v.server.trim()) && /^\d+$/.test(v.port) && +v.port > 0 && +v.port < 65536 && !!v.username.trim() && !!v.password && v.directoryPath.startsWith("/") && !!v.sshFingerprint.trim() && passphraseOk(v.passphrase) && v.passphrase === v.passphrase2;
  return (
    <VcfAction
      onClose={onClose}
      size="md"
      title={tr("Backup location")}
      submitLabel={tr("Save")}
      canSubmit={ok}
      done={tr("Saving the backup settings: follow it in Tasks")}
      run={() =>
        vcf.put("system/backup-configuration", {
          encryption: { passphrase: v.passphrase },
          backupLocations: [{ server: v.server.trim(), port: +v.port, protocol: "SFTP", username: v.username.trim(), password: v.password, directoryPath: v.directoryPath.trim(), sshFingerprint: v.sshFingerprint.trim() }],
          backupSchedules: [schedule ?? DEFAULT_SCHEDULE],
        } as unknown as Json)
      }
    >
      <div className="grid gap-3 sm:grid-cols-[1fr_6rem]">
        <Field label={tr("SFTP server")}>{(id) => <Input id={id} value={v.server} onChange={(e) => set({ server: e.target.value })} placeholder="backup01.rainpole.io" />}</Field>
        <Field label={tr("Port")}>{(id) => <Input id={id} value={v.port} onChange={(e) => set({ port: e.target.value })} inputMode="numeric" />}</Field>
      </div>
      <Field label={tr("Directory")}>{(id) => <Input id={id} value={v.directoryPath} onChange={(e) => set({ directoryPath: e.target.value })} placeholder="/backups/sfo-vcf01" />}</Field>
      <Field label={tr("SSH fingerprint (SHA-256)")}>{(id) => <Input id={id} value={v.sshFingerprint} onChange={(e) => set({ sshFingerprint: e.target.value })} placeholder="SHA256:…" />}</Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={tr("User")}>{(id) => <Input id={id} value={v.username} onChange={(e) => set({ username: e.target.value })} />}</Field>
        <Field label={tr("Password")}>{(id) => <Input id={id} type="password" autoComplete="new-password" value={v.password} onChange={(e) => set({ password: e.target.value })} />}</Field>
        <Field label={tr("Encryption passphrase")} hint={v.passphrase && !passphraseOk(v.passphrase) ? tr("12+ characters, an upper case letter, two digits and a special character") : undefined}>{(id) => <Input id={id} type="password" autoComplete="new-password" value={v.passphrase} onChange={(e) => set({ passphrase: e.target.value })} />}</Field>
        <Field label={tr("Passphrase again")} hint={v.passphrase2 && v.passphrase2 !== v.passphrase ? tr("The passphrases differ") : undefined}>{(id) => <Input id={id} type="password" autoComplete="new-password" value={v.passphrase2} onChange={(e) => set({ passphrase2: e.target.value })} />}</Field>
      </div>
      <p className="text-xs text-muted">{tr("The password and passphrase are sent once to SDDC Manager, which keeps them; they are never shown again. Keep the passphrase: restoring needs it.")}</p>
    </VcfAction>
  );
}

function ScheduleDialog({ current, onClose }: { current: BackupSchedule; onClose: () => void }) {
  const [s, setS] = useState<BackupSchedule>({ ...DEFAULT_SCHEDULE, ...current, retentionPolicy: { ...DEFAULT_SCHEDULE.retentionPolicy, ...current.retentionPolicy } });
  const set = (p: Partial<BackupSchedule>) => setS((o) => ({ ...o, ...p }));
  const r = s.retentionPolicy ?? {};
  const setR = (p: Partial<NonNullable<BackupSchedule["retentionPolicy"]>>) => setS((o) => ({ ...o, retentionPolicy: { ...o.retentionPolicy, ...p } }));
  const num = (x: string, max: number) => (/^\d+$/.test(x) && +x <= max ? +x : undefined);
  const ok = !s.takeScheduledBackups || (s.frequency === "HOURLY" || (s.daysOfWeek?.length ?? 0) > 0);
  return (
    <VcfAction
      onClose={onClose}
      size="md"
      title={tr("Backup schedule")}
      submitLabel={tr("Save")}
      canSubmit={ok}
      done={tr("Saving the backup schedule: follow it in Tasks")}
      run={() => vcf.patch("system/backup-configuration", { backupSchedules: [{ ...s, resourceType: "SDDC_MANAGER", ...(s.frequency === "HOURLY" ? { daysOfWeek: undefined, hourOfDay: undefined } : {}) }] } as unknown as Json)}
    >
      <Switch checked={!!s.takeScheduledBackups} onChange={(v) => set({ takeScheduledBackups: v })} label={tr("Scheduled backups")} />
      {s.takeScheduledBackups && (
        <>
          <Field label={tr("Frequency")}>{(id) => <Picker id={id} value={s.frequency ?? "WEEKLY"} onChange={(v) => set({ frequency: v })} options={[{ value: "WEEKLY", label: tr("On chosen days") }, { value: "HOURLY", label: tr("Every hour") }]} />}</Field>
          {s.frequency !== "HOURLY" && (
            <div className="flex flex-wrap gap-2" role="group" aria-label={tr("Days")}>
              {DAYS.map((d) => (
                <label key={d} className="flex items-center gap-1.5 text-sm">
                  <input type="checkbox" checked={s.daysOfWeek?.includes(d) ?? false} onChange={(e) => set({ daysOfWeek: e.target.checked ? [...(s.daysOfWeek ?? []), d] : (s.daysOfWeek ?? []).filter((x) => x !== d) })} className="accent-[var(--color-cable)]" />
                  {words(d)}
                </label>
              ))}
            </div>
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            {s.frequency !== "HOURLY" && <Field label={tr("Hour (0–23)")}>{(id) => <Input id={id} value={String(s.hourOfDay ?? 0)} onChange={(e) => set({ hourOfDay: num(e.target.value, 23) ?? s.hourOfDay })} inputMode="numeric" />}</Field>}
            <Field label={tr("Minute (0–59)")}>{(id) => <Input id={id} value={String(s.minuteOfHour ?? 0)} onChange={(e) => set({ minuteOfHour: num(e.target.value, 59) ?? s.minuteOfHour })} inputMode="numeric" />}</Field>
          </div>
        </>
      )}
      <Switch checked={!!s.takeBackupOnStateChange} onChange={(v) => set({ takeBackupOnStateChange: v })} label={tr("Also back up after every change SDDC Manager makes")} />
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label={tr("Latest to keep")}>{(id) => <Input id={id} value={String(r.numberOfMostRecentBackups ?? "")} onChange={(e) => setR({ numberOfMostRecentBackups: num(e.target.value, 600) ?? r.numberOfMostRecentBackups })} inputMode="numeric" />}</Field>
        <Field label={tr("Hourly for (days)")}>{(id) => <Input id={id} value={String(r.numberOfDaysOfHourlyBackups ?? "")} onChange={(e) => setR({ numberOfDaysOfHourlyBackups: num(e.target.value, 60) ?? r.numberOfDaysOfHourlyBackups })} inputMode="numeric" />}</Field>
        <Field label={tr("Daily for (days)")}>{(id) => <Input id={id} value={String(r.numberOfDaysOfDailyBackups ?? "")} onChange={(e) => setR({ numberOfDaysOfDailyBackups: num(e.target.value, 600) ?? r.numberOfDaysOfDailyBackups })} inputMode="numeric" />}</Field>
      </div>
    </VcfAction>
  );
}
