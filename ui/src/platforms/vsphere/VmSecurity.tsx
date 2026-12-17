/**
 * A VM's encryption and vTPM (`/api/platform/vim/<vc>/vms/<vm>/encryption`, `.../vtpm`):
 * encrypt the VM files (and, with an encryption storage policy, its disks) with a key of the
 * chosen key provider, decrypt, add or remove a vTPM. Every change needs the VM powered off.
 */
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Picker } from "@/components/Picker";
import { Badge, Button, Card, ErrorNotice, Field, Icon, StatusDot } from "@/components/ui";
import { tr } from "@/lib/i18n";
import { PlatformAction } from "../vcf/common";
import { type StoragePolicy, useVs, vim, waitTask } from "./api";
import type { KeyProvider } from "./KeyProviders";

const enc = encodeURIComponent;

export interface VmEncryption {
  encrypted: boolean;
  key_provider?: string | null;
  disks: { key: number; label: string; encrypted: boolean }[];
  vtpm?: number | null;
  firmware: string;
  has_snapshots: boolean;
}

type Op = "encrypt" | "decrypt" | "vtpm-add" | "vtpm-remove" | null;

export function SecurityPanel({ vc, vm, name, powered }: { vc: string; vm: string; name: string; powered: boolean }) {
  const q = useQuery({ queryKey: ["vsphere", vc, "vim:encryption", vm], queryFn: () => vim.get<VmEncryption>(vc, `vms/${enc(vm)}/encryption`), retry: false });
  const [op, setOp] = useState<Op>(null);
  const e = q.data;
  const off = !powered;
  const why = powered ? tr("Power the virtual machine off first") : e?.has_snapshots ? tr("Delete the VM's snapshots first") : undefined;
  const encDisks = e ? e.disks.filter((d) => d.encrypted).length : 0;
  const close = () => setOp(null);
  return (
    <>
      <div className="grid gap-6 lg:grid-cols-2">
        <Card
          title={tr("Encryption")}
          actions={
            e &&
            (e.encrypted ? (
              <Button className="h-8 px-2.5" disabled={!off || e.has_snapshots || !!e.vtpm} title={e.vtpm ? tr("Remove the vTPM first: a VM with a vTPM stays encrypted") : why} onClick={() => setOp("decrypt")}>
                {tr("Decrypt")}
              </Button>
            ) : (
              <Button className="h-8 px-2.5" disabled={!off || e.has_snapshots} title={why} onClick={() => setOp("encrypt")}>
                <Icon name="lock" />
                {tr("Encrypt")}
              </Button>
            ))
          }
        >
          <ErrorNotice error={q.error} />
          {e && (
            <div className="space-y-2 text-sm">
              <StatusDot status={e.encrypted ? "ok" : "off"} label={e.encrypted ? tr("Encrypted") : tr("Not encrypted")} />
              {e.encrypted && (
                <p className="text-muted">
                  {tr("Key provider {p}. VM files encrypted; {n} of {t} disks encrypted.", { p: e.key_provider ?? "—", n: String(encDisks), t: String(e.disks.length) })}
                </p>
              )}
              {!e.encrypted && <p className="text-muted">{tr("Encryption protects the VM's files and disks at rest with a key from a key provider.")}</p>}
            </div>
          )}
        </Card>
        <Card
          title={tr("Virtual TPM")}
          actions={
            e &&
            (e.vtpm ? (
              <Button className="h-8 px-2.5" disabled={!off} title={why} onClick={() => setOp("vtpm-remove")}>
                {tr("Remove")}
              </Button>
            ) : (
              <Button
                className="h-8 px-2.5"
                disabled={!off || e.firmware !== "efi" || (!e.encrypted && e.has_snapshots)}
                title={e.firmware !== "efi" ? tr("A vTPM needs EFI firmware") : why}
                onClick={() => setOp("vtpm-add")}
              >
                <Icon name="plus" />
                {tr("Add vTPM")}
              </Button>
            ))
          }
        >
          {e && (
            <div className="space-y-2 text-sm">
              <StatusDot status={e.vtpm ? "ok" : "off"} label={e.vtpm ? tr("Present") : tr("None")} />
              <p className="text-muted">
                {e.firmware !== "efi"
                  ? tr("The VM boots with BIOS firmware: a vTPM needs EFI.")
                  : tr("A vTPM lets the guest use Secure Boot measurements, BitLocker and Windows 11. It needs the VM files encrypted.")}
              </p>
            </div>
          )}
        </Card>
      </div>
      {op === "encrypt" && e && <EncryptDialog vc={vc} vm={vm} name={name} disks={e.disks.length} onClose={close} />}
      {op === "decrypt" && (
        <PlatformAction
          scope="vsphere"
          danger
          onClose={close}
          title={tr("Decrypt {name}?", { name })}
          submitLabel={tr("Decrypt")}
          done={tr("{name} decrypted", { name })}
          run={async () => {
            const r = await vim.del<{ task: string }>(vc, `vms/${enc(vm)}/encryption`);
            await waitTask(vc, r);
            return r;
          }}
        >
          <p className="text-sm">{tr("The VM files and every encrypted disk are decrypted and go back to the datastore's default storage policy. Large disks take a while.")}</p>
        </PlatformAction>
      )}
      {op === "vtpm-add" && e && (
        <PlatformAction
          scope="vsphere"
          onClose={close}
          title={tr("Add a vTPM to {name}?", { name })}
          submitLabel={tr("Add vTPM")}
          done={tr("vTPM added")}
          run={async () => {
            const r = await vim.post<{ task: string }>(vc, `vms/${enc(vm)}/vtpm`);
            await waitTask(vc, r);
            return r;
          }}
        >
          <p className="text-sm">
            {e.encrypted
              ? tr("The VM is already encrypted: the vTPM's secrets are kept in its encrypted files.")
              : tr("The VM files are encrypted in the same change, with a key from the default key provider (the disks stay as they are). Set a default key provider first.")}
          </p>
        </PlatformAction>
      )}
      {op === "vtpm-remove" && (
        <PlatformAction
          scope="vsphere"
          danger
          onClose={close}
          title={tr("Remove the vTPM of {name}?", { name })}
          submitLabel={tr("Remove vTPM")}
          done={tr("vTPM removed")}
          run={async () => {
            const r = await vim.del<{ task: string }>(vc, `vms/${enc(vm)}/vtpm`);
            await waitTask(vc, r);
            return r;
          }}
        >
          <p className="text-sm">{tr("The vTPM's secrets are lost: a guest that relies on it (BitLocker, Windows Hello, measured boot) may ask for its recovery key or not start. The VM stays encrypted.")}</p>
        </PlatformAction>
      )}
    </>
  );
}

const DEFAULT = "*";

function EncryptDialog({ vc, vm, name, disks, onClose }: { vc: string; vm: string; name: string; disks: number; onClose: () => void }) {
  const providers = useQuery({ queryKey: ["vsphere", vc, "vim:key-providers"], queryFn: () => vim.get<KeyProvider[]>(vc, "key-providers"), retry: false });
  const policies = useVs<StoragePolicy[]>(vc, "vcenter/storage/policies");
  const [provider, setProvider] = useState(DEFAULT);
  const [scope, setScope] = useState<"all" | "files">(disks > 0 ? "all" : "files");
  const [policyPick, setPolicy] = useState("");
  // The policy vCenter ships for this ("VM Encryption Policy"), when nothing was picked.
  const policy = policyPick || (policies.data ?? []).find((p) => /encrypt/i.test(p.name))?.policy || "";
  const list = providers.data ?? [];
  const def = list.find((p) => p.default);
  return (
    <PlatformAction
      scope="vsphere"
      onClose={onClose}
      size="md"
      title={tr("Encrypt {name}", { name })}
      submitLabel={tr("Encrypt")}
      canSubmit={list.length > 0 && (provider !== DEFAULT || !!def) && (scope === "files" || !!policy)}
      done={tr("{name} encrypted", { name })}
      run={async () => {
        const r = await vim.post<{ task: string }>(vc, `vms/${enc(vm)}/encryption`, { provider: provider === DEFAULT ? null : provider, policy: scope === "all" ? policy : null });
        await waitTask(vc, r);
        return r;
      }}
    >
      <div className="space-y-4">
        <ErrorNotice error={providers.error ?? policies.error} />
        {providers.data && list.length === 0 && <p className="text-sm text-led-red">{tr("This vCenter has no key provider: add one under Key providers first.")}</p>}
        <Field label={tr("Key provider")}>
          {(id) => (
            <Picker
              id={id}
              value={provider}
              onChange={setProvider}
              options={[{ value: DEFAULT, label: def ? tr("Default ({name})", { name: def.id }) : tr("Default (none set)") }, ...list.map((p) => ({ value: p.id, label: p.id }))]}
            />
          )}
        </Field>
        <Field label={tr("What to encrypt")}>
          {(id) => (
            <Picker
              id={id}
              value={scope}
              onChange={(v) => setScope(v as "all" | "files")}
              options={[
                { value: "all", label: tr("VM files and disks") },
                { value: "files", label: tr("VM files only") },
              ]}
            />
          )}
        </Field>
        {scope === "all" && (
          <Field label={tr("Encryption storage policy")} hint={tr("The VM home and every disk get this policy. Pick a policy with the encryption rule, such as \"VM Encryption Policy\".")}>
            {(id) => <Picker id={id} value={policy} onChange={setPolicy} options={(policies.data ?? []).map((p) => ({ value: p.policy, label: p.name }))} />}
          </Field>
        )}
        <p className="text-sm text-muted">
          {scope === "all" ? tr("Encrypting {n} disks rewrites them: it takes a while for large disks.", { n: String(disks) }) : tr("Only the configuration, swap and other VM files are encrypted. The disks stay as they are.")}
        </p>
        {list.some((p) => p.kind === "nativeProvider" && p.has_backup === false) && (
          <p className="flex items-center gap-2 text-sm">
            <Badge tone="warn">{tr("Not backed up")}</Badge>
            {tr("A native key provider without a backup can't be restored if vCenter is lost.")}
          </p>
        )}
      </div>
    </PlatformAction>
  );
}
