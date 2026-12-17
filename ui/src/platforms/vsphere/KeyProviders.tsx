/**
 * Key providers of a vCenter (vim25 `CryptoManagerKmip` through
 * `/api/platform/vim/<vc>/key-providers`, health from REST `vcenter/crypto-manager/kms/providers`):
 * list with the default and backup state, add a native key provider, back one up (a password
 * protected PKCS#12 file the server downloads from vCenter), make one the default, delete.
 * Standard (KMIP) providers, their servers and trust, and restoring a native provider backup
 * are in `KmipServers.tsx`.
 */
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { type Column, DataTable } from "@/components/DataTable";
import { Picker } from "@/components/Picker";
import { Badge, ErrorNotice, Field, Icon, Button, Input, PageHeader, StatusDot, Switch } from "@/components/ui";
import { cloudHeaders } from "@/lib/api";
import { tr } from "@/lib/i18n";
import { PlatformAction } from "../vcf/common";
import { useVcenters, useVs, vim, vs } from "./api";
import { DeleteStandardDialog, RestoreDialog, ServerDialog, StandardDialog } from "./KmipServers";

const enc = encodeURIComponent;
const KMS = "vcenter/crypto-manager/kms/providers";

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
const HEALTH: Record<string, "ok" | "warn" | "error" | "off"> = { OK: "ok", WARNING: "warn", ERROR: "error", NONE: "off" };
/** Provider ids vCenter accepts (as the server checks). */
const ID = /^[A-Za-z0-9_.-](?:[A-Za-z0-9 _.-]{0,78}[A-Za-z0-9_.-])?$/;

export function KeyProviders() {
  const vcs = useVcenters();
  const list = vcs.data?.filter((v) => v.connected) ?? [];
  const [picked, setPicked] = useState("");
  const vc = picked || list[0]?.id || "";
  const providers = useQuery({ queryKey: ["vsphere", vc, "vim:key-providers"], queryFn: () => vim.get<KeyProvider[]>(vc, "key-providers"), enabled: !!vc, retry: false });
  const health = useVs<Health[]>(vc || undefined, KMS, { retry: false });
  const [op, setOp] = useState<"add" | "standard" | "restore" | { backup: KeyProvider } | { dflt: KeyProvider } | { remove: KeyProvider } | { servers: KeyProvider } | { addServer: KeyProvider } | null>(null);
  const h = (id: string) => (health.data ?? []).find((x) => x.provider === id)?.health;
  const columns: Column<KeyProvider>[] = [
    {
      key: "id",
      header: tr("Key provider"),
      cell: (p) => (
        <span className="flex items-center gap-2 font-medium">
          {p.id}
          {p.default && <Badge tone="accent">{tr("Default")}</Badge>}
        </span>
      ),
      value: (p) => p.id,
    },
    { key: "kind", header: tr("Type"), width: "11rem", cell: (p) => tr(KINDS[p.kind] ?? p.kind), value: (p) => p.kind },
    { key: "health", header: tr("Health"), width: "9rem", cell: (p) => (h(p.id) ? <StatusDot status={HEALTH[h(p.id)!] ?? "off"} label={tr(h(p.id)!.charAt(0) + h(p.id)!.slice(1).toLowerCase())} /> : "—"), value: (p) => h(p.id) },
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
          !p.default && { label: tr("Set as default"), icon: "check", onSelect: () => setOp({ dflt: p }) },
          p.kind === "nativeProvider" && { label: tr("Back up…"), icon: "download", onSelect: () => setOp({ backup: p }) },
          p.kind === "vCenter" && { label: tr("Servers and trust…"), icon: "server", onSelect: () => setOp({ servers: p }) },
          p.kind === "vCenter" && { label: tr("Add KMIP server…"), icon: "plus", onSelect: () => setOp({ addServer: p }) },
          (p.kind === "nativeProvider" || p.kind === "vCenter") && "-",
          (p.kind === "nativeProvider" || p.kind === "vCenter") && { label: tr("Delete"), icon: "trash", danger: true, onSelect: () => setOp({ remove: p }) },
        ]}
      />
      {op === "add" && <AddDialog vc={vc} taken={(providers.data ?? []).map((p) => p.id)} onClose={() => setOp(null)} />}
      {op && typeof op === "object" && "backup" in op && <BackupDialog vc={vc} p={op.backup} onClose={() => setOp(null)} onDone={() => providers.refetch()} />}
      {op && typeof op === "object" && "dflt" in op && (
        <PlatformAction
          scope="vsphere"
          onClose={() => setOp(null)}
          title={tr("Make {name} the default key provider?", { name: op.dflt.id })}
          submitLabel={tr("Set as default")}
          done={tr("{name} is the default key provider", { name: op.dflt.id })}
          run={() => vim.post(vc, `key-providers/${enc(op.dflt.id)}/default`)}
        >
          <p className="text-sm">{tr("New encryption (VMs, vTPMs) uses it. VMs already encrypted keep their keys.")}</p>
        </PlatformAction>
      )}
      {op && typeof op === "object" && "remove" in op && (op.remove.kind === "vCenter" ? <DeleteStandardDialog vc={vc} p={op.remove} onClose={() => setOp(null)} /> : <DeleteDialog vc={vc} p={op.remove} onClose={() => setOp(null)} />)}
      {op === "standard" && <ServerDialog vc={vc} taken={(providers.data ?? []).map((p) => p.id)} onClose={() => setOp(null)} />}
      {op === "restore" && <RestoreDialog vc={vc} onClose={() => setOp(null)} />}
      {op && typeof op === "object" && "servers" in op && <StandardDialog vc={vc} p={op.servers} onClose={() => setOp(null)} />}
      {op && typeof op === "object" && "addServer" in op && <ServerDialog vc={vc} provider={op.addServer.id} onClose={() => setOp(null)} />}
    </>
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

function DeleteDialog({ vc, p, onClose }: { vc: string; p: KeyProvider; onClose: () => void }) {
  const [typed, setTyped] = useState("");
  return (
    <PlatformAction
      scope="vsphere"
      danger
      onClose={onClose}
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
