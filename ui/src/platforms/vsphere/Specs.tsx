/**
 * Customization spec management (REST `vcenter/guest/customization-specs`, vim25
 * `CustomizationSpecManager` through `/api/platform/vim/<vc>/customization-specs/...`):
 * details (passwords hidden by the server), duplicate, rename, delete, import from a file,
 * and applying a spec to a powered-off VM (`PUT vcenter/vm/{vm}/guest/customization`).
 * Specs aren't edited here: their passwords never come to the browser.
 */
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Dialog } from "@/components/Dialog";
import { Picker } from "@/components/Picker";
import { Badge, Button, ErrorNotice, Field, Input } from "@/components/ui";
import { api } from "@/lib/api";
import { fmtDate } from "@/lib/format";
import { tr } from "@/lib/i18n";
import { PlatformAction } from "../vcf/common";
import { type At, type CustomizationSpec, useVcenters, useVs, vim, vs } from "./api";
import type { VmRef } from "./vmActions";

const enc = encodeURIComponent;

/** What the server accepts as a spec name (same rule as its gateway). */
export const specNameOk = (n: string) => /^[\p{L}\p{N} \-_.()+,@]{1,80}$/u.test(n) && /[\p{L}\p{N}]/u.test(n) && n.trim() === n;

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === "object" ? (v as Json) : {});
const str = (v: unknown) => (typeof v === "string" || typeof v === "number" ? String(v) : "");

/** `GET vcenter/guest/customization-specs/{name}` (passwords replaced by "(hidden)"). */
type SpecInfo = { name: string; description?: string; last_modified?: string; spec?: Json };

function hostName(h: Json) {
  switch (h.type) {
    case "FIXED":
      return str(h.fixed_name);
    case "PREFIX":
      return tr("{prefix} + a number", { prefix: str(h.prefix) });
    case "VIRTUAL_MACHINE":
      return tr("The virtual machine's name");
    case "USER_INPUT_REQUIRED":
      return tr("Asked when applied");
    default:
      return str(h.type) || "—";
  }
}

function Row({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[10rem_1fr] gap-3 py-1.5">
      <dt className="text-muted">{label}</dt>
      <dd className="min-w-0 break-words">{value || "—"}</dd>
    </div>
  );
}

export function SpecDetails({ spec, onClose }: { spec: At<CustomizationSpec>; onClose: () => void }) {
  const q = useVs<SpecInfo>(spec.vc, `vcenter/guest/customization-specs/${enc(spec.name)}`, { retry: false });
  const s = obj(q.data?.spec);
  const conf = obj(s.configuration_spec);
  const linux = obj(conf.linux_config);
  const sysprep = obj(obj(conf.windows_config).sysprep);
  const win = Object.keys(sysprep).length > 0;
  const dns = obj(s.global_DNS_settings);
  const nics = Array.isArray(s.interfaces) ? (s.interfaces as Json[]) : [];
  const [raw, setRaw] = useState(false);
  return (
    <Dialog open onClose={onClose} size="lg" title={spec.name} description={spec.description || undefined} footer={<Button onClick={onClose}>{tr("Close")}</Button>}>
      <ErrorNotice error={q.error} />
      {q.isPending && <p className="text-sm text-muted">{tr("Loading…")}</p>}
      {q.data && (
        <div className="space-y-4 text-sm">
          <dl className="divide-y divide-line">
            <Row label={tr("Guest OS")} value={<Badge>{win ? "Windows" : Object.keys(linux).length ? "Linux" : (spec.os_type ?? "—")}</Badge>} />
            <Row label={tr("Computer name")} value={hostName(win ? obj(obj(sysprep.user_data).computer_name) : obj(linux.hostname))} />
            {!win && <Row label={tr("Domain")} value={str(linux.domain)} />}
            {!win && <Row label={tr("Time zone")} value={str(linux.time_zone)} />}
            {win && <Row label={tr("Join")} value={str(obj(sysprep.domain).domain) ? tr("Domain {d}", { d: str(obj(sysprep.domain).domain) }) : str(obj(sysprep.domain).workgroup) ? tr("Workgroup {w}", { w: str(obj(sysprep.domain).workgroup) }) : ""} />}
            <Row label={tr("DNS servers")} value={(dns.dns_servers as string[] | undefined)?.join(", ")} />
            <Row label={tr("DNS suffixes")} value={(dns.dns_suffix_list as string[] | undefined)?.join(", ")} />
            {nics.map((n, i) => {
              const v4 = obj(obj(n.adapter).ipv4);
              return (
                <Row
                  key={i}
                  label={tr("Network adapter {n}", { n: i + 1 })}
                  value={
                    v4.type === "STATIC"
                      ? `${str(v4.ip_address)}/${str(v4.prefix)}${(v4.gateways as string[] | undefined)?.length ? ` · ${tr("gateway")} ${(v4.gateways as string[]).join(", ")}` : ""}`
                      : v4.type === "DHCP"
                        ? "DHCP"
                        : v4.type === "USER_INPUT_REQUIRED"
                          ? tr("Asked when applied")
                          : str(v4.type)
                  }
                />
              );
            })}
            <Row label={tr("Updated")} value={fmtDate(q.data.last_modified ?? spec.last_modified)} />
          </dl>
          <div>
            <button type="button" className="text-sm text-cable hover:underline" onClick={() => setRaw(!raw)}>
              {raw ? tr("Hide all settings") : tr("Show all settings")}
            </button>
            {raw && <pre className="mt-2 max-h-80 overflow-auto rounded-md border border-line bg-surface p-3 font-mono text-xs">{JSON.stringify(q.data.spec, null, 2)}</pre>}
            <p className="mt-2 text-xs text-muted">{tr("Passwords and product keys stay in vCenter and are shown as (hidden).")}</p>
          </div>
        </div>
      )}
    </Dialog>
  );
}

export function CopyRenameSpec({ spec, copy, onClose }: { spec: At<CustomizationSpec>; copy: boolean; onClose: () => void }) {
  const [name, setName] = useState(copy ? `${spec.name} copy`.slice(0, 80) : spec.name);
  const n = name.trim();
  return (
    <PlatformAction
      scope="vsphere"
      onClose={onClose}
      title={copy ? tr("Duplicate {name}", { name: spec.name }) : tr("Rename {name}", { name: spec.name })}
      description={copy ? tr("vCenter copies the spec with its settings and passwords.") : undefined}
      submitLabel={copy ? tr("Duplicate") : tr("Rename")}
      done={copy ? tr("{name} created", { name: n }) : tr("Renamed to {name}", { name: n })}
      canSubmit={specNameOk(n) && n !== spec.name}
      run={() => vim.post(spec.vc, `customization-specs/${enc(spec.name)}/${copy ? "duplicate" : "rename"}`, { new_name: n })}
    >
      <Field label={tr("New name")} hint={n && !specNameOk(n) ? tr("1 to 80 letters, digits, spaces or -_.()+,@") : undefined}>
        {(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoFocus />}
      </Field>
    </PlatformAction>
  );
}

/** Max size of an imported spec file (vCenter's exports are a few KB). */
const MAX_IMPORT = 256 * 1024;

/** Reads (no name) or creates (with a name) a spec from an exported file, on the server. */
const specImport = (vc: string) => `/platform/vsphere-spec-import/${encodeURIComponent(vc)}`;

export function ImportSpec({ onClose }: { onClose: () => void }) {
  const vcs = useVcenters();
  const connected = (vcs.data ?? []).filter((v) => v.connected);
  const [vcPick, setVc] = useState("");
  const vc = vcPick || connected[0]?.id || "";
  const [text, setText] = useState("");
  const [file, setFile] = useState("");
  const [fileError, setFileError] = useState("");
  const [name, setName] = useState("");
  const [fileNo, setFileNo] = useState(0);
  // vCenter reads the file and answers the spec it would create (passwords hidden by the
  // server); creating sends the file again, so its passwords never come back to the browser.
  // The file itself is never part of a query key or kept in the query cache.
  const parsed = useQuery({
    queryKey: ["vsphere", vc, "spec-import", fileNo],
    queryFn: () => api.post<Json>(specImport(vc), { item: text }),
    enabled: !!vc && text.length > 0,
    retry: false,
    gcTime: 0,
  });
  const n = (name || str(parsed.data?.name)).trim();
  return (
    <PlatformAction
      scope="vsphere"
      onClose={onClose}
      title={tr("Import customization spec")}
      description={tr("A spec exported from vCenter (XML or JSON). Its passwords stay encrypted for the vCenter that exported it: re-enter them in the vSphere Client if this is another vCenter.")}
      submitLabel={tr("Create spec")}
      done={tr("{name} created", { name: n })}
      canSubmit={!!parsed.data && specNameOk(n)}
      run={() => api.post(specImport(vc), { item: text, name: n })}
    >
      <div className="space-y-4">
        {connected.length > 1 && (
          <Field label={tr("Workload domain")}>{(id) => <Picker id={id} value={vc} onChange={setVc} options={connected.map((v) => ({ value: v.id, label: v.label }))} />}</Field>
        )}
        <Field label={tr("File")} hint={fileError || file || undefined}>
          {(id) => (
            <input
              id={id}
              type="file"
              accept=".xml,.json,application/xml,application/json,text/xml"
              className="block w-full text-sm file:mr-3 file:rounded-md file:border file:border-line file:bg-panel file:px-3 file:py-1.5 file:text-sm"
              onChange={async (e) => {
                const f = e.target.files?.[0];
                setFileError("");
                setText("");
                setName("");
                if (!f) return;
                if (f.size > MAX_IMPORT) return setFileError(tr("The file is larger than 256 KB."));
                setFile(f.name);
                setText(await f.text());
                setFileNo((x) => x + 1);
              }}
            />
          )}
        </Field>
        {parsed.isFetching && <p className="text-sm text-muted">{tr("Reading the file…")}</p>}
        <ErrorNotice error={parsed.error} />
        {parsed.data && (
          <Field label={tr("Name")} hint={n && !specNameOk(n) ? tr("1 to 80 letters, digits, spaces or -_.()+,@") : undefined}>
            {(id) => <Input id={id} value={name || str(parsed.data?.name)} onChange={(e) => setName(e.target.value)} maxLength={80} />}
          </Field>
        )}
      </div>
    </PlatformAction>
  );
}

/** Applies a customization spec to a powered-off VM: vCenter customizes it at its next power-on. */
export function ApplySpecDialog({ vm, onClose }: { vm: VmRef; onClose: () => void }) {
  const specs = useVs<CustomizationSpec[]>(vm.vc, "vcenter/guest/customization-specs");
  const [name, setName] = useState("");
  const off = vm.power_state === "POWERED_OFF";
  return (
    <PlatformAction
      scope="vsphere"
      onClose={onClose}
      title={tr("Customize {name}", { name: vm.name })}
      description={tr("vCenter applies the spec's computer name, network and domain settings to the guest the next time the virtual machine powers on (needs VMware Tools).")}
      submitLabel={tr("Apply spec")}
      done={tr("Spec set on {name}: applied at next power-on", { name: vm.name })}
      canSubmit={off && !!name}
      run={() => vs.put(vm.vc, `vcenter/vm/${enc(vm.vm)}/guest/customization`, { name })}
    >
      <div className="space-y-3">
        {!off && <p className="text-sm text-led-red">{tr("Power the virtual machine off first.")}</p>}
        <Field label={tr("Customization spec")}>
          {(id) => (
            <Picker
              id={id}
              value={name}
              onChange={setName}
              loading={specs.isPending}
              disabled={!off}
              placeholder={tr("Choose a spec")}
              emptyText={tr("This vCenter has no customization specs.")}
              options={(specs.data ?? []).map((s) => ({ value: s.name, label: s.name, description: [s.os_type, s.description].filter(Boolean).join(" · ") }))}
            />
          )}
        </Field>
        <ErrorNotice error={specs.error} />
      </div>
    </PlatformAction>
  );
}
