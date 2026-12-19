/**
 * Key providers of a vCenter (vim25 `CryptoManagerKmip` through
 * `/api/platform/vim/<vc>/key-providers`, health from REST `vcenter/crypto-manager/kms/providers`):
 * list with the default and backup state, add a native key provider, back one up (a password
 * protected PKCS#12 file the server downloads from vCenter), make one the default, delete; and a
 * key provider's page (its details, and for a standard provider its KMIP servers and trust).
 * Standard (KMIP) providers, their servers and trust, and restoring a native provider backup
 * are in `KmipServers.tsx`.
 */
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { type Column, DataTable } from "@/components/DataTable";
import { Picker } from "@/components/Picker";
import { Badge, Button, Card, Detail, ErrorNotice, Field, Icon, Input, PageHeader, StatusDot, Switch, Tabs } from "@/components/ui";
import { cloudHeaders } from "@/lib/api";
import { tr } from "@/lib/i18n";
import { useTab } from "@/lib/useTab";
import { PlatformAction } from "../vcf/common";
import { useVcenters, useVs, vim, vs } from "./api";
import { DeleteStandardDialog, KmipServersPanel, KmipTrustCard, RestoreDialog, ServerDialog, useKmipStatus } from "./KmipServers";

const enc = encodeURIComponent;
const KMS = "vcenter/crypto-manager/kms/providers";

export const keyProviderPath = (vc: string, provider: string) => `/admin/vsphere/key-providers/${enc(vc)}/${enc(provider)}`;

export interface KeyProvider {
  id: string;
  kind: string;
  default: boolean;
  has_backup?: boolean | null;
  tpm_required?: boolean | null;
  servers: string[];
}

type Health = { provider: string; type?: string; health?: string };

const KINDS: Record<string, string> = { nativeProvider: "Native", vCenter: "Standard (KMIP)", trustAuthority: "Trust Authority" };
const HEALTH: Record<string, { status: "ok" | "warn" | "error" | "off"; label: string }> = {
  OK: { status: "ok", label: "Healthy" },
  WARNING: { status: "warn", label: "Warning" },
  ERROR: { status: "error", label: "Error" },
  NONE: { status: "off", label: "Unknown" },
};
/** Provider ids vCenter accepts (as the server checks). */
const ID = /^[A-Za-z0-9_.-](?:[A-Za-z0-9 _.-]{0,78}[A-Za-z0-9_.-])?$/;

const kindLabel = (p: KeyProvider) => tr(KINDS[p.kind] ?? p.kind);
const deletable = (p: KeyProvider) => p.kind === "nativeProvider" || p.kind === "vCenter";

function HealthDot({ health }: { health?: string }) {
  if (!health) return <>—</>;
  const h = HEALTH[health];
  return <StatusDot status={h?.status ?? "off"} label={h ? tr(h.label) : health} />;
}

/** The key providers of a vCenter (vim25), shared by the list and a provider's page. */
function useProviders(vc: string) {
  return useQuery({ queryKey: ["vsphere", vc, "vim:key-providers"], queryFn: () => vim.get<KeyProvider[]>(vc, "key-providers"), enabled: !!vc, retry: false });
}

export function KeyProviders() {
  const vcs = useVcenters();
  const navigate = useNavigate();
  const list = vcs.data?.filter((v) => v.connected) ?? [];
  const [picked, setPicked] = useState("");
  const vc = picked || list[0]?.id || "";
  const providers = useProviders(vc);
  const health = useVs<Health[]>(vc || undefined, KMS, { retry: false });
  const [op, setOp] = useState<"add" | "standard" | "restore" | { backup: KeyProvider } | { dflt: KeyProvider } | { remove: KeyProvider } | { addServer: KeyProvider } | null>(null);
  const h = (id: string) => (health.data ?? []).find((x) => x.provider === id)?.health;
  const columns: Column<KeyProvider>[] = [
    {
      key: "id",
      header: tr("Key provider"),
      cell: (p) => (
        <span className="flex min-w-0 items-center gap-2">
          <Link to={keyProviderPath(vc, p.id)} className="min-w-0 truncate font-medium text-cable hover:underline" title={p.id}>
            {p.id}
          </Link>
          {p.default && (
            <span className="shrink-0">
              <Badge tone="accent">{tr("Default")}</Badge>
            </span>
          )}
        </span>
      ),
      value: (p) => p.id,
    },
    { key: "kind", header: tr("Type"), width: "11rem", cell: kindLabel, value: (p) => p.kind },
    { key: "health", header: tr("Health"), width: "9rem", cell: (p) => <HealthDot health={h(p.id)} />, value: (p) => h(p.id) },
    {
      key: "backup",
      header: tr("Backup"),
      width: "10rem",
      cell: (p) => (p.kind !== "nativeProvider" ? "—" : p.has_backup ? tr("Backed up") : <Badge tone="warn">{tr("Not backed up")}</Badge>),
      value: (p) => String(p.has_backup),
    },
    { key: "tpm", header: tr("Hosts"), width: "10rem", hideBelow: "md", cell: (p) => (p.tpm_required ? tr("With a TPM only") : tr("All")), value: (p) => String(p.tpm_required) },
    { key: "servers", header: tr("KMIP servers"), hideBelow: "lg", cell: (p) => <span className="truncate text-muted">{p.servers.join(", ") || "—"}</span>, value: (p) => p.servers.join(",") },
  ];
  return (
    <>
      <PageHeader
        title={tr("Key providers")}
        description={tr("Where vCenter gets the keys that encrypt VMs, vTPMs and vSAN. VM encryption uses the default provider unless another is chosen.")}
        actions={
          list.length > 1 && (
            <div className="w-64">
              <Picker id="vc-kms-vc" value={vc} onChange={setPicked} options={list.map((v) => ({ value: v.id, label: v.label }))} />
            </div>
          )
        }
      />
      <ErrorNotice error={vcs.error ?? providers.error} className="mb-4" />
      <DataTable
        rows={providers.data}
        columns={columns}
        rowKey={(p) => p.id}
        loading={providers.isPending && !!vc}
        tableId="vs-key-providers"
        noun={tr("key providers")}
        rowLabel={(p) => p.id}
        empty={tr("No key provider: add a native or standard key provider to encrypt VMs and add vTPMs.")}
        onRefresh={() => {
          providers.refetch();
          health.refetch();
        }}
        refreshing={providers.isFetching}
        toolbar={
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" disabled={!vc} onClick={() => setOp("add")}>
              <Icon name="plus" />
              {tr("Add native key provider")}
            </Button>
            <Button disabled={!vc} onClick={() => setOp("standard")}>
              <Icon name="server" />
              {tr("Add standard key provider")}
            </Button>
            <Button disabled={!vc} onClick={() => setOp("restore")}>
              <Icon name="upload" />
              {tr("Restore backup…")}
            </Button>
          </div>
        }
        rowActions={(p) => [
          { label: tr("View details"), icon: "eye", onSelect: () => navigate(keyProviderPath(vc, p.id)) },
          "-",
          !p.default && { label: tr("Set as default"), icon: "check", onSelect: () => setOp({ dflt: p }) },
          p.kind === "nativeProvider" && { label: tr("Back up…"), icon: "download", onSelect: () => setOp({ backup: p }) },
          p.kind === "vCenter" && { label: tr("KMIP servers and trust"), icon: "server", onSelect: () => navigate(`${keyProviderPath(vc, p.id)}?tab=servers`) },
          p.kind === "vCenter" && { label: tr("Add KMIP server…"), icon: "plus", onSelect: () => setOp({ addServer: p }) },
          deletable(p) && "-",
          deletable(p) && { label: tr("Delete"), icon: "trash", danger: true, onSelect: () => setOp({ remove: p }) },
        ]}
      />
      {op === "add" && <AddDialog vc={vc} taken={(providers.data ?? []).map((p) => p.id)} onClose={() => setOp(null)} />}
      {op && typeof op === "object" && "backup" in op && <BackupDialog vc={vc} p={op.backup} onClose={() => setOp(null)} onDone={() => providers.refetch()} />}
      {op && typeof op === "object" && "dflt" in op && <DefaultDialog vc={vc} p={op.dflt} onClose={() => setOp(null)} />}
      {op && typeof op === "object" && "remove" in op && (op.remove.kind === "vCenter" ? <DeleteStandardDialog vc={vc} p={op.remove} onClose={() => setOp(null)} /> : <DeleteDialog vc={vc} p={op.remove} onClose={() => setOp(null)} />)}
      {op === "standard" && <ServerDialog vc={vc} taken={(providers.data ?? []).map((p) => p.id)} onClose={() => setOp(null)} />}
      {op === "restore" && <RestoreDialog vc={vc} onClose={() => setOp(null)} />}
      {op && typeof op === "object" && "addServer" in op && <ServerDialog vc={vc} provider={op.addServer.id} onClose={() => setOp(null)} />}
    </>
  );
}

// ------------------------------------------------------------------ one key provider

const TABS = ["overview", "servers"] as const;

/** A key provider's page: its details; for a standard provider, its KMIP servers and trust. */
export function KeyProviderDetail() {
  const { vc = "", provider = "" } = useParams();
  const navigate = useNavigate();
  const vcs = useVcenters();
  const where = vcs.data?.find((v) => v.id === vc);
  const providers = useProviders(vc);
  const health = useVs<Health[]>(vc, KMS, { retry: false });
  const p = providers.data?.find((x) => x.id === provider);
  const standard = p?.kind === "vCenter";
  const native = p?.kind === "nativeProvider";
  const status = useKmipStatus(vc, provider, standard);
  const [tabParam, setTab] = useTab(TABS, "overview");
  // Only standard providers have KMIP servers.
  const tab = standard ? tabParam : "overview";
  const [op, setOp] = useState<"default" | "backup" | "delete" | null>(null);
  const h = health.data?.find((x) => x.provider === provider)?.health;
  const back = () => navigate("/admin/vsphere/key-providers");
  return (
    <>
      <Link to="/admin/vsphere/key-providers" className="mb-3 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink">
        <Icon name="arrow-left" className="size-3.5" />
        {tr("Key providers")}
      </Link>
      <PageHeader
        title={provider}
        description={
          p && (
            <span className="inline-flex flex-wrap items-center gap-2">
              {h && <HealthDot health={h} />}
              <span>
                {h ? "· " : ""}
                {kindLabel(p)}
              </span>
              {p.default && <Badge tone="accent">{tr("Default")}</Badge>}
              {where && vcs.many && <span>· {where.label}</span>}
            </span>
          )
        }
        actions={
          p && (
            <>
              {!p.default && (
                <Button onClick={() => setOp("default")}>
                  <Icon name="check" />
                  {tr("Set as default")}
                </Button>
              )}
              {native && (
                <Button onClick={() => setOp("backup")}>
                  <Icon name="download" />
                  {tr("Back up…")}
                </Button>
              )}
              {deletable(p) && (
                <Button variant="danger" onClick={() => setOp("delete")}>
                  <Icon name="trash" />
                  {tr("Delete")}
                </Button>
              )}
            </>
          )
        }
      />
      <ErrorNotice error={providers.error} className="mb-4" />
      {providers.isPending && <p className="text-sm text-muted">{tr("Loading…")}</p>}
      {providers.data && !p && <p className="text-sm text-muted">{tr("This key provider is not in the vCenter any more: it was deleted.")}</p>}
      {p && (
        <>
          {standard && (
            <Tabs
              value={tab}
              onChange={setTab}
              className="mb-5"
              tabs={[
                { id: "overview", label: tr("Overview") },
                { id: "servers", label: tr("KMIP servers ({n})", { n: status.data?.servers.length ?? p.servers.length }) },
              ]}
            />
          )}
          {tab === "overview" && (
            <section className="grid items-start gap-6 lg:grid-cols-2">
              <Card title={tr("Details")}>
                <dl>
                  <Detail label={tr("Name")}>{p.id}</Detail>
                  <Detail label={tr("Type")}>{kindLabel(p)}</Detail>
                  <Detail label={tr("Default")}>{p.default ? tr("Yes") : tr("No")}</Detail>
                  <Detail label={tr("Health")}>
                    <HealthDot health={h} />
                  </Detail>
                  {native && <Detail label={tr("Backup")}>{p.has_backup ? tr("Backed up") : <Badge tone="warn">{tr("Not backed up")}</Badge>}</Detail>}
                  {native && <Detail label={tr("Hosts")}>{p.tpm_required ? tr("With a TPM only") : tr("All")}</Detail>}
                  {standard && (
                    <Detail label={tr("KMIP servers")} wrap>
                      {p.servers.join(", ") || "—"}
                    </Detail>
                  )}
                  {where && <Detail label={tr("vCenter Server")}>{where.label}</Detail>}
                </dl>
              </Card>
              {standard && <KmipTrustCard status={status} />}
            </section>
          )}
          {tab === "servers" && <KmipServersPanel vc={vc} provider={provider} status={status} />}
        </>
      )}
      {op === "default" && p && <DefaultDialog vc={vc} p={p} onClose={() => setOp(null)} />}
      {op === "backup" && p && <BackupDialog vc={vc} p={p} onClose={() => setOp(null)} onDone={() => providers.refetch()} />}
      {op === "delete" && p && (standard ? <DeleteStandardDialog vc={vc} p={p} onClose={() => setOp(null)} onDone={back} /> : <DeleteDialog vc={vc} p={p} onClose={() => setOp(null)} onDone={back} />)}
    </>
  );
}

function DefaultDialog({ vc, p, onClose }: { vc: string; p: KeyProvider; onClose: () => void }) {
  return (
    <PlatformAction
      scope="vsphere"
      onClose={onClose}
      title={tr("Make {name} the default key provider?", { name: p.id })}
      submitLabel={tr("Set as default")}
      done={tr("{name} is the default key provider", { name: p.id })}
      run={() => vim.post(vc, `key-providers/${enc(p.id)}/default`)}
    >
      <p className="text-sm">{tr("New encryption (VMs, vTPMs) uses it. VMs already encrypted keep their keys.")}</p>
    </PlatformAction>
  );
}

function AddDialog({ vc, taken, onClose }: { vc: string; taken: string[]; onClose: () => void }) {
  const [id, setId] = useState("");
  const [tpm, setTpm] = useState(false);
  const n = id.trim();
  const bad = n && (!ID.test(n) ? tr("1 to 80 letters, digits, spaces or -_.") : taken.includes(n) ? tr("A key provider with this name exists") : "");
  return (
    <PlatformAction
      scope="vsphere"
      onClose={onClose}
      title={tr("Add a native key provider")}
      description={tr("vCenter keeps the keys itself and hands them to the hosts: no external key server is needed. Back it up right after adding it.")}
      submitLabel={tr("Add")}
      canSubmit={!!n && !bad}
      done={tr("{name} added: back it up now", { name: n })}
      run={() => vs.post(vc, KMS, { provider: n, constraints: { tpm_required: tpm } })}
    >
      <div className="space-y-4">
        <Field label={tr("Name")} hint={bad || undefined}>
          {(fid) => <Input id={fid} value={id} onChange={(e) => setId(e.target.value)} maxLength={80} autoComplete="off" />}
        </Field>
        <Switch checked={tpm} onChange={setTpm} label={tr("Use only on hosts with a TPM 2.0 (keys sealed in the host's TPM)")} />
      </div>
    </PlatformAction>
  );
}

function BackupDialog({ vc, p, onClose, onDone }: { vc: string; p: KeyProvider; onClose: () => void; onDone: () => void }) {
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const short = pw.length > 0 && pw.length < 8;
  const differ = pw2.length > 0 && pw !== pw2;
  return (
    <PlatformAction
      scope="vsphere"
      onClose={onClose}
      title={tr("Back up {name}", { name: p.id })}
      description={tr("Downloads the provider as a file protected by this password. Keep both safe and apart: anyone with them can decrypt this vCenter's VMs, and without them a lost vCenter's VMs can't be restored.")}
      submitLabel={tr("Download backup")}
      canSubmit={pw.length >= 8 && pw === pw2}
      done={tr("Backup of {name} downloaded", { name: p.id })}
      onDone={onDone}
      run={async () => {
        const r = await fetch(`/api/platform/vim/${enc(vc)}/key-providers/${enc(p.id)}/backup`, {
          method: "POST",
          headers: { ...cloudHeaders(), "content-type": "application/json", "x-rassvet-csrf": "1" },
          body: JSON.stringify({ password: pw }),
        });
        if (!r.ok) throw new Error(((await r.json().catch(() => null)) as { error?: { message?: string } } | null)?.error?.message ?? r.statusText);
        const url = URL.createObjectURL(await r.blob());
        const a = document.createElement("a");
        a.href = url;
        a.download = `${p.id.replace(/ /g, "_")}.p12`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 10_000);
        setPw("");
        setPw2("");
        return null;
      }}
    >
      <div className="space-y-4">
        <Field label={tr("Password")} hint={short ? tr("At least 8 characters") : undefined}>
          {(fid) => <Input id={fid} type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="new-password" maxLength={256} />}
        </Field>
        <Field label={tr("Repeat the password")} hint={differ ? tr("The passwords differ") : undefined}>
          {(fid) => <Input id={fid} type="password" value={pw2} onChange={(e) => setPw2(e.target.value)} autoComplete="new-password" maxLength={256} />}
        </Field>
      </div>
    </PlatformAction>
  );
}

function DeleteDialog({ vc, p, onClose, onDone }: { vc: string; p: KeyProvider; onClose: () => void; onDone?: () => void }) {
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
      run={() => vs.del(vc, `${KMS}/${enc(p.id)}`)}
    >
      <p className="text-sm">{tr("VMs and vTPMs encrypted with its keys can no longer be powered on or registered, unless the provider is restored from a backup.")}</p>
      <Field label={tr("Type {name} to confirm", { name: p.id })}>{(fid) => <Input id={fid} value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />}</Field>
    </PlatformAction>
  );
}
