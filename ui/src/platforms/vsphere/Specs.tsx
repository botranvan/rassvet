/**
 * Customization spec management (REST `vcenter/guest/customization-specs`, vim25
 * `CustomizationSpecManager` through `/api/platform/vim/<vc>/customization-specs/...`):
 * a spec's page (passwords hidden by the server), duplicate, rename, delete, import from a
 * file, and applying a spec to a powered-off VM (`PUT vcenter/vm/{vm}/guest/customization`).
 * Specs aren't edited here: their passwords never come to the browser.
 */
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { CodeBlock } from "@/components/CodeBlock";
import { FileDrop } from "@/components/FileDrop";
import { Picker } from "@/components/Picker";
import { type SimpleColumn, SimpleTable } from "@/components/SimpleTable";
import { Badge, Button, Card, Detail, ErrorNotice, Field, Icon, Input, PageHeader, Tabs } from "@/components/ui";
import { ApiError, api } from "@/lib/api";
import { fmtDate } from "@/lib/format";
import { tr } from "@/lib/i18n";
import { useTab } from "@/lib/useTab";
import { PlatformAction } from "../vcf/common";
import { type At, type CustomizationSpec, useVcenters, useVs, vim, vs } from "./api";
import type { VmRef } from "./vmActions";

const enc = encodeURIComponent;

/** A customization spec's page (names may hold spaces and other characters). */
export const specPath = (vc: string, name: string) => `/vsphere/customization-specs/${enc(vc)}/${enc(name)}`;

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

/** The guest OS of a spec, as the list's `os_type` says it. */
export const osLabel = (t?: string) => (t === "WINDOWS" ? "Windows" : t === "LINUX" ? "Linux" : (t ?? "—"));

type Nic = { n: number; v4: Json };
const gateways = (v4: Json) => (Array.isArray(v4.gateways) ? (v4.gateways as unknown[]).map(str).filter(Boolean) : []);

function ipv4Mode(v4: Json) {
  switch (v4.type) {
    case "STATIC":
      return tr("Static");
    case "DHCP":
      return "DHCP";
    case "USER_INPUT_REQUIRED":
      return tr("Asked when applied");
    default:
      return str(v4.type) || "—";
  }
}

const NIC_COLUMNS: SimpleColumn<Nic>[] = [
  { key: "adapter", header: tr("Adapter"), cell: (n) => tr("Network adapter {n}", { n: n.n }) },
  { key: "mode", header: tr("IPv4 settings"), cell: (n) => ipv4Mode(n.v4) },
  { key: "ip", header: tr("IP address"), mono: true, cell: (n) => (n.v4.type === "STATIC" ? `${str(n.v4.ip_address)}/${str(n.v4.prefix)}` : "—") },
  { key: "gw", header: tr("Gateway"), mono: true, cell: (n) => gateways(n.v4).join(", ") || "—" },
];

const joined = (v: unknown) => (Array.isArray(v) ? v.map(str).filter(Boolean).join(", ") : "") || "—";

const TABS = ["overview", "settings"] as const;

/** A customization spec's page: what it sets in the guest, its network adapters, all its settings. */
export function CustomizationSpecDetail() {
  const { vc = "", name = "" } = useParams();
  const navigate = useNavigate();
  const vcs = useVcenters();
  const where = vcs.data?.find((v) => v.id === vc);
  const q = useVs<SpecInfo>(vc, `vcenter/guest/customization-specs/${enc(name)}`, { retry: false });
  // The list says the guest OS of specs whose settings don't (cloud-init); usually cached.
  const all = useVs<CustomizationSpec[]>(vc, "vcenter/guest/customization-specs");
  const [tab, setTab] = useTab(TABS, "overview");
  const [op, setOp] = useState<"copy" | "rename" | "delete" | null>(null);
  const d = q.data;
  const gone = q.error instanceof ApiError && q.error.status === 404;
  const s = obj(d?.spec);
  const conf = obj(s.configuration_spec);
  const linux = obj(conf.linux_config);
  const windows = obj(conf.windows_config);
  const sysprep = obj(windows.sysprep);
  const win = Object.keys(windows).length > 0;
  const os = win ? "WINDOWS" : Object.keys(linux).length ? "LINUX" : all.data?.find((x) => x.name === name)?.os_type;
  const join = obj(sysprep.domain);
  const dns = obj(s.global_DNS_settings);
  const nics: Nic[] = (Array.isArray(s.interfaces) ? (s.interfaces as unknown[]) : []).map((n, i) => ({ n: i + 1, v4: obj(obj(obj(n).adapter).ipv4) }));
  const spec: At<CustomizationSpec> = { vc, name, description: d?.description, os_type: os, last_modified: d?.last_modified };
  return (
    <>
      <Link to="/vsphere/customization-specs" className="mb-3 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink">
        <Icon name="arrow-left" className="size-3.5" />
        {tr("Customization specs")}
      </Link>
      <PageHeader
        title={name}
        description={
          d && (
            <span className="inline-flex flex-wrap items-center gap-2">
              <Badge>{osLabel(os)}</Badge>
              {d.description && <span className="min-w-0">{d.description}</span>}
              {where && vcs.many && <span>· {where.label}</span>}
            </span>
          )
        }
        actions={
          d && (
            <>
              <Button onClick={() => setOp("copy")}>
                <Icon name="copy-plus" />
                {tr("Duplicate")}
              </Button>
              <Button onClick={() => setOp("rename")}>
                <Icon name="pencil" />
                {tr("Rename")}
              </Button>
              <Button variant="danger" onClick={() => setOp("delete")}>
                <Icon name="trash" />
                {tr("Delete spec")}
              </Button>
            </>
          )
        }
      />
      {!gone && <ErrorNotice error={q.error} className="mb-4" />}
      {q.isPending && <p className="text-sm text-muted">{tr("Loading…")}</p>}
      {gone && <p className="text-sm text-muted">{tr("This customization spec is not in the vCenter any more: it was deleted or renamed.")}</p>}
      {d && (
        <>
          <Tabs
            value={tab}
            onChange={setTab}
            className="mb-5"
            tabs={[
              { id: "overview", label: tr("Overview") },
              { id: "settings", label: tr("All settings") },
            ]}
          />
          {tab === "overview" && (
            <div className="space-y-6">
              <section className="grid items-start gap-6 lg:grid-cols-2">
                <Card title={tr("Details")}>
                  <dl>
                    <Detail label={tr("Name")}>{d.name}</Detail>
                    <Detail label={tr("Description")} wrap>
                      {d.description || "—"}
                    </Detail>
                    <Detail label={tr("Guest OS")}>{osLabel(os)}</Detail>
                    <Detail label={tr("Updated")}>{fmtDate(d.last_modified)}</Detail>
                    {where && <Detail label={tr("vCenter Server")}>{where.label}</Detail>}
                  </dl>
                </Card>
                <Card title={tr("Guest customization")}>
                  <dl>
                    <Detail label={tr("Computer name")}>{hostName(win ? obj(obj(sysprep.user_data).computer_name) : obj(linux.hostname)) || "—"}</Detail>
                    {win ? (
                      <Detail label={tr("Join")}>{str(join.domain) ? tr("Domain {d}", { d: str(join.domain) }) : str(join.workgroup) ? tr("Workgroup {w}", { w: str(join.workgroup) }) : "—"}</Detail>
                    ) : (
                      <>
                        <Detail label={tr("Domain")}>{str(linux.domain) || "—"}</Detail>
                        <Detail label={tr("Time zone")}>{str(linux.time_zone) || "—"}</Detail>
                      </>
                    )}
                    <Detail label={tr("DNS servers")} wrap>
                      {joined(dns.dns_servers)}
                    </Detail>
                    <Detail label={tr("DNS suffixes")} wrap>
                      {joined(dns.dns_suffix_list)}
                    </Detail>
                  </dl>
                </Card>
              </section>
              <Card flush title={tr("Network adapters ({n})", { n: nics.length })}>
                <SimpleTable rows={nics} columns={NIC_COLUMNS} rowKey={(n) => String(n.n)} empty={tr("No network adapters.")} minWidth="32rem" />
              </Card>
            </div>
          )}
          {tab === "settings" && (
            <div className="space-y-3">
              <p className="text-sm text-muted">{tr("Passwords and product keys stay in vCenter and are shown as (hidden).")}</p>
              <CodeBlock code={JSON.stringify(d.spec ?? {}, null, 2)} />
            </div>
          )}
        </>
      )}
      {(op === "copy" || op === "rename") && (
        <CopyRenameSpec spec={spec} copy={op === "copy"} onClose={() => setOp(null)} onDone={op === "rename" ? (n) => navigate(specPath(vc, n), { replace: true }) : undefined} />
      )}
      {op === "delete" && <DeleteSpec spec={spec} onClose={() => setOp(null)} onDone={() => navigate("/vsphere/customization-specs")} />}
    </>
  );
}

export function DeleteSpec({ spec, onClose, onDone }: { spec: At<CustomizationSpec>; onClose: () => void; onDone?: () => void }) {
  return (
    <PlatformAction
      scope="vsphere"
      danger
      onClose={onClose}
      onDone={onDone}
      title={tr("Delete {name}?", { name: spec.name })}
      submitLabel={tr("Delete spec")}
      done={tr("{name} deleted", { name: spec.name })}
      run={() => vs.del(spec.vc, `vcenter/guest/customization-specs/${enc(spec.name)}`)}
    >
      <p className="text-sm">{tr("Virtual machines already customized with it keep their settings.")}</p>
    </PlatformAction>
  );
}

/** Duplicate or rename a spec; `onDone` gets the new name. */
export function CopyRenameSpec({ spec, copy, onClose, onDone }: { spec: At<CustomizationSpec>; copy: boolean; onClose: () => void; onDone?: (name: string) => void }) {
  const [name, setName] = useState(copy ? `${spec.name} copy`.slice(0, 80) : spec.name);
  const n = name.trim();
  return (
    <PlatformAction
      scope="vsphere"
      onClose={onClose}
      onDone={() => onDone?.(n)}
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
  const [file, setFile] = useState<{ name: string; size: number } | null>(null);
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
        <Field label={tr("File")} hint={fileError ? <span className="text-led-red">{fileError}</span> : undefined}>
          {(id) => (
            <FileDrop
              id={id}
              file={file}
              accept=".xml,.json,application/xml,application/json,text/xml"
              icon="file-code"
              prompt={tr("Drop the exported spec (XML or JSON) here, or choose it.")}
              onFile={async (f) => {
                setFileError("");
                setText("");
                setName("");
                setFile({ name: f.name, size: f.size });
                if (f.size > MAX_IMPORT) return setFileError(tr("The file is larger than 256 KB."));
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
