/**
 * VCF lifecycle through SDDC Manager: create a workload domain (`POST /v1/domains`, through
 * `/api/platform/vcf-ops`, which fills in the appliance passwords), create a cluster, add or
 * remove its hosts, rename it, delete it (`/v1/clusters`), and create an NSX edge cluster
 * (`/v1/edge-clusters`, through `vcf-ops` too). Every create or change is validated first
 * (`…/validations`) and only starts when the validation succeeded.
 */
import { useState } from "react";
import { Picker } from "@/components/Picker";
import { Badge, ErrorNotice, Field, Input, Switch } from "@/components/ui";
import { api } from "@/lib/api";
import { tr } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { type Cluster, type Domain, type Host, useVcfList, vcf } from "./api";
import { type CheckColumn, CheckTable } from "./CheckTable";
import { VcfAction } from "./common";
import { type Validation, validate } from "./validation";

type Json = Parameters<typeof api.post>[1];

const NAME_RE = /^[a-zA-Z0-9-]{3,20}$/;
const IP_RE = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const CIDR_RE = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}\/(\d|[12]\d|3[0-2])$/;
const FQDN_RE = /^(?=.{1,253}$)([a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,63}$/;
const vlanOk = (v: string) => /^\d+$/.test(v) && +v >= 0 && +v <= 4094;
const text = (s: string) => s.trim();

/** "Validating… / Creating…" while a validation runs, shown in the dialog. */
function Progress({ v, phase }: { v: Validation | null; phase: string }) {
  if (!phase) return null;
  return (
    <p className="flex items-center gap-2 text-sm text-muted">
      <span className="size-3.5 animate-spin rounded-full border-2 border-current border-r-transparent" />
      {phase}
      {v?.executionStatus && <Badge>{v.executionStatus.toLowerCase().replace(/_/g, " ")}</Badge>}
    </p>
  );
}

function useProgress() {
  const [v, setV] = useState<Validation | null>(null);
  const [phase, setPhase] = useState("");
  return { v, phase, setV, setPhase, view: <Progress v={v} phase={phase} /> };
}

// ------------------------------------------------------------------ host picking

const STORAGE: Record<string, string> = { VSAN: "vSAN", VSAN_ESA: tr("vSAN ESA"), NFS: "NFS", VMFS_FC: tr("VMFS on Fibre Channel"), VVOL: "vVols" };
const storageOf = (h: Host) => (h.storageType ? (STORAGE[h.storageType] ?? h.storageType) : "—");

const HOST_COLUMNS: CheckColumn<Host>[] = [
  { key: "fqdn", header: tr("FQDN"), mono: true, cell: (h) => h.fqdn ?? h.id, text: (h) => h.fqdn ?? h.id },
  { key: "storage", header: tr("Storage"), width: "8rem", cell: storageOf, text: storageOf },
  { key: "pool", header: tr("Network pool"), width: "9rem", cell: (h) => h.networkPool?.name ?? "—", text: (h) => h.networkPool?.name },
];

/** Hosts as a checkbox table (FQDN, storage, network pool), with how many are chosen against `min`. */
function HostChooser({ hosts, chosen, onChange, min, loading, empty }: { hosts: Host[]; chosen: string[]; onChange: (ids: string[]) => void; min?: number; loading?: boolean; empty?: string }) {
  if (loading) return <p className="text-sm text-muted">{tr("Loading…")}</p>;
  if (hosts.length === 0) return <p className="text-sm text-muted">{empty ?? tr("No free hosts: commission hosts first (Hosts page).")}</p>;
  return (
    <div className="space-y-1">
      <CheckTable rows={hosts} columns={HOST_COLUMNS} rowKey={(h) => h.id} chosen={chosen} onChange={onChange} label={tr("Hosts")} />
      {min != null && <p className={cn("text-xs", chosen.length < min ? "text-led-amber" : "text-muted")}>{tr("{n} chosen (at least {min})", { n: chosen.length, min })}</p>}
    </div>
  );
}

/** Free (commissioned, usable) hosts. */
function useFreeHosts() {
  const hosts = useVcfList<Host>("hosts");
  return { free: (hosts.data ?? []).filter((h) => h.status === "UNASSIGNED_USEABLE"), loading: hosts.isPending, error: hosts.error };
}

/** The physical NICs of every host, given to one VDS (VCF needs at least two). */
function nicsOk(nics: string) {
  const l = nics.split(",").map(text).filter(Boolean);
  return l.length >= 2 && l.length <= 8 && l.every((n) => /^vmnic\d{1,2}$/.test(n));
}
const nicList = (nics: string) => nics.split(",").map(text).filter(Boolean);

// ------------------------------------------------------------------ cluster spec

export interface ClusterForm {
  name: string;
  hosts: string[];
  storage: "VSAN" | "VSAN_ESA";
  datastore: string;
  ftt: string;
  vds: string;
  nics: string;
  geneveVlan: string;
}

export function emptyCluster(prefix = ""): ClusterForm {
  return { name: prefix ? `${prefix}-cl01` : "", hosts: [], storage: "VSAN", datastore: "", ftt: "1", vds: "", nics: "vmnic0, vmnic1", geneveVlan: "" };
}

const minHosts = (f: ClusterForm) => (+f.ftt >= 2 ? 5 : 3);

export function clusterOk(f: ClusterForm) {
  return NAME_RE.test(f.name) && f.hosts.length >= minHosts(f) && nicsOk(f.nics) && vlanOk(f.geneveVlan) && (!f.datastore || /^[a-zA-Z0-9-_.]{1,80}$/.test(f.datastore)) && (!f.vds || /^[a-zA-Z0-9-_.]{1,80}$/.test(f.vds));
}

/** `ClusterSpec` of a vSAN cluster with one VDS carrying management, vMotion, vSAN and NSX. */
export function clusterSpec(f: ClusterForm) {
  const vds = text(f.vds) || `${f.name}-vds01`;
  return {
    name: f.name,
    hostSpecs: f.hosts.map((id) => ({ id, hostNetworkSpec: { vmNics: nicList(f.nics).map((n) => ({ id: n, vdsName: vds })) } })),
    datastoreSpec: {
      vsanDatastoreSpec: {
        datastoreName: text(f.datastore) || `${f.name}-ds-vsan01`,
        failuresToTolerate: +f.ftt,
        ...(f.storage === "VSAN_ESA" ? { esaConfig: { enabled: true } } : {}),
      },
    },
    networkSpec: {
      vdsSpecs: [
        {
          name: vds,
          isUsedByNsxt: true,
          portGroupSpecs: [
            { name: `${f.name}-vds01-pg-mgmt`, transportType: "MANAGEMENT" },
            { name: `${f.name}-vds01-pg-vmotion`, transportType: "VMOTION" },
            { name: `${f.name}-vds01-pg-vsan`, transportType: "VSAN" },
          ],
        },
      ],
      nsxClusterSpec: { nsxTClusterSpec: { geneveVlanId: +f.geneveVlan } },
    },
  };
}

export function ClusterFields({ f, set }: { f: ClusterForm; set: (p: Partial<ClusterForm>) => void }) {
  const { free, loading, error } = useFreeHosts();
  return (
    <div className="space-y-3">
      <ErrorNotice error={error} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={tr("Cluster name")} hint={f.name && !NAME_RE.test(f.name) ? tr("3 to 20 letters, digits or -") : undefined}>
          {(id) => <Input id={id} value={f.name} onChange={(e) => set({ name: e.target.value })} maxLength={20} placeholder="sfo-w02-cl01" />}
        </Field>
        <Field label={tr("Storage")}>
          {(id) => (
            <Picker
              id={id}
              value={f.storage}
              onChange={(v) => set({ storage: v as ClusterForm["storage"] })}
              options={[
                { value: "VSAN", label: tr("vSAN (original storage architecture)") },
                { value: "VSAN_ESA", label: tr("vSAN Express Storage Architecture") },
              ]}
            />
          )}
        </Field>
        <Field label={tr("vSAN datastore name")} hint={tr("Empty: {name}", { name: `${f.name || "cluster"}-ds-vsan01` })}>
          {(id) => <Input id={id} value={f.datastore} onChange={(e) => set({ datastore: e.target.value })} maxLength={80} />}
        </Field>
        <Field label={tr("Failures to tolerate")}>
          {(id) => (
            <Picker
              id={id}
              value={f.ftt}
              onChange={(v) => set({ ftt: v })}
              options={[
                { value: "1", label: tr("1 failure (3 hosts or more)") },
                { value: "2", label: tr("2 failures (5 hosts or more)") },
              ]}
            />
          )}
        </Field>
        <Field label={tr("Distributed switch name")} hint={tr("Empty: {name}", { name: `${f.name || "cluster"}-vds01` })}>
          {(id) => <Input id={id} value={f.vds} onChange={(e) => set({ vds: e.target.value })} maxLength={80} />}
        </Field>
        <Field label={tr("Physical NICs of each host")} hint={f.nics && !nicsOk(f.nics) ? tr("2 to 8, e.g. vmnic0, vmnic1") : undefined}>
          {(id) => <Input id={id} value={f.nics} onChange={(e) => set({ nics: e.target.value })} />}
        </Field>
        <Field label={tr("NSX host overlay VLAN")} hint={f.geneveVlan && !vlanOk(f.geneveVlan) ? tr("0 to 4094") : tr("The VLAN of the hosts' tunnel endpoints (TEP).")}>
          {(id) => <Input id={id} value={f.geneveVlan} onChange={(e) => set({ geneveVlan: e.target.value })} inputMode="numeric" placeholder="1634" />}
        </Field>
      </div>
      <Field label={tr("Hosts")}>{() => <HostChooser hosts={free} loading={loading} chosen={f.hosts} onChange={(hosts) => set({ hosts })} min={minHosts(f)} />}</Field>
    </div>
  );
}

// ------------------------------------------------------------------ create cluster

export function CreateClusterDialog({ onClose }: { onClose: () => void }) {
  const domains = useVcfList<Domain>("domains");
  const vi = domains.data ?? [];
  const [domain, setDomain] = useState("");
  const [f, setF] = useState<ClusterForm>(emptyCluster());
  const p = useProgress();
  const set = (x: Partial<ClusterForm>) => setF((o) => ({ ...o, ...x }));
  return (
    <VcfAction
      onClose={onClose}
      size="lg"
      title={tr("Create cluster")}
      description={tr("A vSAN cluster from free hosts, added to a workload domain. SDDC Manager validates the spec first; the cluster is created only if it passes.")}
      submitLabel={tr("Validate and create")}
      canSubmit={!!domain && clusterOk(f) && !p.phase}
      done={tr("Creating cluster {name}: follow it in Tasks", { name: f.name })}
      run={async () => {
        const body = { domainId: domain, computeSpec: { clusterSpecs: [clusterSpec(f)] } } as unknown as Json;
        try {
          p.setPhase(tr("Validating the spec in SDDC Manager…"));
          await validate({ start: "clusters/validations", poll: "clusters/validations", body, onProgress: p.setV });
          p.setPhase(tr("Starting the creation…"));
          return await vcf.post("clusters", body);
        } finally {
          p.setPhase("");
        }
      }}
    >
      <ErrorNotice error={domains.error} />
      <Field label={tr("Workload domain")}>
        {(id) => <Picker id={id} value={domain} onChange={setDomain} loading={domains.isPending} placeholder={tr("Choose a workload domain")} options={vi.map((d) => ({ value: d.id, label: d.name, description: d.type === "MANAGEMENT" ? tr("management") : undefined }))} />}
      </Field>
      <ClusterFields f={f} set={set} />
      {p.view}
    </VcfAction>
  );
}

// ------------------------------------------------------------------ change a cluster

/** Validates a `ClusterUpdateSpec` for `cluster`, then applies it (PATCH). */
async function updateCluster(cluster: Cluster, spec: object, p: ReturnType<typeof useProgress>) {
  const body = spec as unknown as Json;
  try {
    p.setPhase(tr("Validating the change in SDDC Manager…"));
    await validate({ start: `clusters/${encodeURIComponent(cluster.id)}/validations`, poll: `clusters/${encodeURIComponent(cluster.id)}/validations`, body, onProgress: p.setV });
    p.setPhase(tr("Starting the change…"));
    return await vcf.patch(`clusters/${encodeURIComponent(cluster.id)}`, body);
  } finally {
    p.setPhase("");
  }
}

export function AddHostsDialog({ cluster, onClose }: { cluster: Cluster; onClose: () => void }) {
  const { free, loading, error } = useFreeHosts();
  const [hosts, setHosts] = useState<string[]>([]);
  const [vds, setVds] = useState(`${cluster.name}-vds01`);
  const [nics, setNics] = useState("vmnic0, vmnic1");
  const p = useProgress();
  const ok = hosts.length > 0 && hosts.length <= 64 && nicsOk(nics) && /^[a-zA-Z0-9-_.]{1,80}$/.test(vds);
  return (
    <VcfAction
      onClose={onClose}
      size="md"
      title={tr("Add hosts to {name}", { name: cluster.name })}
      submitLabel={tr("Validate and add")}
      canSubmit={ok && !p.phase}
      done={tr("Adding hosts to {name}: follow it in Tasks", { name: cluster.name })}
      run={() => updateCluster(cluster, { clusterExpansionSpec: { hostSpecs: hosts.map((id) => ({ id, hostNetworkSpec: { vmNics: nicList(nics).map((n) => ({ id: n, vdsName: vds.trim() })) } })) } }, p)}
    >
      <ErrorNotice error={error} />
      <Field label={tr("Hosts")}>{() => <HostChooser hosts={free} loading={loading} chosen={hosts} onChange={setHosts} min={1} />}</Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={tr("Distributed switch of the cluster")}>{(id) => <Input id={id} value={vds} onChange={(e) => setVds(e.target.value)} maxLength={80} />}</Field>
        <Field label={tr("Physical NICs of each host")} hint={nics && !nicsOk(nics) ? tr("2 to 8, e.g. vmnic0, vmnic1") : undefined}>{(id) => <Input id={id} value={nics} onChange={(e) => setNics(e.target.value)} />}</Field>
      </div>
      {p.view}
    </VcfAction>
  );
}

export function RemoveHostsDialog({ cluster, onClose }: { cluster: Cluster; onClose: () => void }) {
  const all = useVcfList<Host>("hosts");
  const mine = (all.data ?? []).filter((h) => h.cluster?.id === cluster.id);
  const [hosts, setHosts] = useState<string[]>([]);
  const [force, setForce] = useState(false);
  const p = useProgress();
  const left = mine.length - hosts.length;
  return (
    <VcfAction
      onClose={onClose}
      danger
      size="md"
      title={tr("Remove hosts from {name}", { name: cluster.name })}
      submitLabel={tr("Validate and remove")}
      canSubmit={hosts.length > 0 && left >= 1 && !p.phase}
      done={tr("Removing hosts from {name}: follow it in Tasks", { name: cluster.name })}
      run={() => updateCluster(cluster, { clusterCompactionSpec: { hosts: mine.filter((h) => hosts.includes(h.id)).map((h) => ({ id: h.id, fqdn: h.fqdn })), ...(force ? { force: true } : {}) } }, p)}
    >
      <ErrorNotice error={all.error} />
      <p className="text-sm">{tr("Their virtual machines are moved to the other hosts first (vSAN data too). Removed hosts go back to the free pool.")}</p>
      <Field label={tr("Hosts")}>{() => <HostChooser hosts={mine} loading={all.isPending} empty={tr("No hosts.")} chosen={hosts} onChange={setHosts} />}</Field>
      {left < 1 && hosts.length > 0 && <p className="text-sm text-led-red">{tr("A cluster keeps at least one host: delete the cluster instead.")}</p>}
      <Switch checked={force} onChange={setForce} label={tr("Force: remove hosts that don't respond")} />
      {p.view}
    </VcfAction>
  );
}

export function RenameClusterDialog({ cluster, onClose }: { cluster: Cluster; onClose: () => void }) {
  const [name, setName] = useState(cluster.name);
  const p = useProgress();
  return (
    <VcfAction
      onClose={onClose}
      title={tr("Rename {name}", { name: cluster.name })}
      submitLabel={tr("Rename")}
      canSubmit={/^[a-zA-Z0-9-_.]{1,80}$/.test(name.trim()) && name.trim() !== cluster.name && !p.phase}
      done={tr("Renaming {name}: follow it in Tasks", { name: cluster.name })}
      run={() => updateCluster(cluster, { name: name.trim() }, p)}
    >
      <Field label={tr("New name")}>{(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoFocus />}</Field>
      {p.view}
    </VcfAction>
  );
}

export function DeleteClusterDialog({ cluster, onClose }: { cluster: Cluster; onClose: () => void }) {
  const [confirm, setConfirm] = useState("");
  return (
    <VcfAction
      onClose={onClose}
      danger
      title={tr("Delete cluster {name}?", { name: cluster.name })}
      submitLabel={tr("Delete cluster")}
      canSubmit={confirm === cluster.name}
      done={tr("Deleting cluster {name}: follow it in Tasks", { name: cluster.name })}
      run={async () => {
        await vcf.patch(`clusters/${encodeURIComponent(cluster.id)}`, { markForDeletion: true });
        return vcf.del(`clusters/${encodeURIComponent(cluster.id)}`);
      }}
    >
      <p className="text-sm">{tr("Its virtual machines and vSAN datastore are deleted, and its hosts go back to the free pool, where they must be decommissioned and re-imaged before reuse. The last cluster of a workload domain can't be deleted: delete the domain.")}</p>
      <Field label={tr("Type {name} to confirm", { name: cluster.name })}>{(id) => <Input id={id} value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="off" />}</Field>
    </VcfAction>
  );
}

// ------------------------------------------------------------------ create workload domain

interface Appliance {
  name: string;
  fqdn: string;
  ip: string;
}
const emptyAppliance = (): Appliance => ({ name: "", fqdn: "", ip: "" });
const applianceOk = (a: Appliance) => /^[a-zA-Z0-9-]{1,63}$/.test(a.name) && FQDN_RE.test(a.fqdn) && IP_RE.test(a.ip);

/** Columns of the appliance rows: appliance, VM name, FQDN, IP address. */
const APPLIANCE_GRID = "grid grid-cols-[7rem_1fr_1.4fr_1fr] items-center gap-2 text-sm";

/** One appliance (VM name, FQDN, IP address) under the headings of `ApplianceHead`; `ex` are example values. */
function ApplianceRow({ label, a, set, ex }: { label: string; a: Appliance; set: (a: Appliance) => void; ex: [string, string, string] }) {
  return (
    <div className={APPLIANCE_GRID}>
      <span className="truncate text-muted" title={label}>
        {label}
      </span>
      <Input aria-label={tr("{what} VM name", { what: label })} placeholder={ex[0]} value={a.name} onChange={(e) => set({ ...a, name: e.target.value })} />
      <Input aria-label={tr("{what} FQDN", { what: label })} placeholder={ex[1]} value={a.fqdn} onChange={(e) => set({ ...a, fqdn: e.target.value })} />
      <Input aria-label={tr("{what} IP address", { what: label })} placeholder={ex[2]} value={a.ip} onChange={(e) => set({ ...a, ip: e.target.value })} />
    </div>
  );
}

/** The column headings over the appliance rows (each input has its own accessible name). */
function ApplianceHead() {
  return (
    <div className={cn(APPLIANCE_GRID, "text-xs font-medium text-muted")} aria-hidden>
      <span />
      <span className="truncate">{tr("VM name")}</span>
      <span className="truncate">{tr("FQDN")}</span>
      <span className="truncate">{tr("IP address")}</span>
    </div>
  );
}

export function CreateDomainDialog({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState("");
  const [org, setOrg] = useState("");
  const [vc, setVc] = useState<Appliance>(emptyAppliance());
  const [gateway, setGateway] = useState("");
  const [mask, setMask] = useState("255.255.255.0");
  const [dc, setDc] = useState("");
  const [vcSize, setVcSize] = useState("small");
  const [vip, setVip] = useState<Appliance>(emptyAppliance());
  const [nsx, setNsx] = useState<Appliance[]>([emptyAppliance(), emptyAppliance(), emptyAppliance()]);
  const [nsxSize, setNsxSize] = useState("medium");
  const [f, setF] = useState<ClusterForm>(emptyCluster());
  const p = useProgress();
  const set = (x: Partial<ClusterForm>) => setF((o) => ({ ...o, ...x }));
  const ok =
    NAME_RE.test(name) && (!org || NAME_RE.test(org)) && applianceOk(vc) && IP_RE.test(gateway) && IP_RE.test(mask) && /^[a-zA-Z0-9-_.]{1,80}$/.test(dc) && FQDN_RE.test(vip.fqdn) && IP_RE.test(vip.ip) && nsx.every(applianceOk) && clusterOk(f);
  const net = (a: Appliance) => ({ ipAddress: a.ip.trim(), dnsName: a.fqdn.trim(), gateway: gateway.trim(), subnetMask: mask.trim() });
  return (
    <VcfAction
      onClose={onClose}
      size="xl"
      title={tr("Create workload domain")}
      description={tr("A VI workload domain: its own vCenter Server, an NSX Manager cluster and a first vSAN cluster. SDDC Manager validates the spec first; the domain is created only if it passes. It takes a few hours.")}
      submitLabel={tr("Validate and create")}
      canSubmit={ok && !p.phase}
      done={tr("Creating workload domain {name}: follow it in Tasks", { name })}
      run={async () => {
        const body = {
          domainName: name,
          ...(org ? { orgName: org } : {}),
          vcenterSpec: { name: vc.name.trim(), networkDetailsSpec: net(vc), datacenterName: dc.trim(), vmSize: vcSize, storageSize: "lstorage" },
          nsxTSpec: { nsxManagerSpecs: nsx.map((a) => ({ name: a.name.trim(), networkDetailsSpec: net(a) })), vip: vip.ip.trim(), vipFqdn: vip.fqdn.trim(), formFactor: nsxSize },
          computeSpec: { clusterSpecs: [clusterSpec(f)] },
        } as unknown as Json;
        try {
          p.setPhase(tr("Validating the spec in SDDC Manager…"));
          await validate({ start: "domains/validations", poll: "domains/validations", body, ops: true, onProgress: p.setV, timeoutMs: 900_000 });
          p.setPhase(tr("Starting the creation…"));
          return await api.post("/platform/vcf-ops/domains", body);
        } finally {
          p.setPhase("");
        }
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={tr("Domain name")} hint={name && !NAME_RE.test(name) ? tr("3 to 20 letters, digits or -") : undefined}>{(id) => <Input id={id} value={name} onChange={(e) => { setName(e.target.value); if (!f.name || f.name === `${name}-cl01`) set({ name: `${e.target.value}-cl01` }); }} maxLength={20} placeholder="sfo-w02" />}</Field>
        <Field label={tr("Organization (optional)")}>{(id) => <Input id={id} value={org} onChange={(e) => setOrg(e.target.value)} maxLength={20} />}</Field>
      </div>
      <fieldset className="space-y-2">
        <legend className="mb-1 text-sm font-medium">{tr("Management network of the appliances")}</legend>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={tr("Gateway")}>{(id) => <Input id={id} value={gateway} onChange={(e) => setGateway(e.target.value)} placeholder="172.16.11.253" />}</Field>
          <Field label={tr("Subnet mask")}>{(id) => <Input id={id} value={mask} onChange={(e) => setMask(e.target.value)} />}</Field>
        </div>
        {/* Narrow screens scroll the rows sideways rather than squeezing the fields. */}
        <div className="overflow-x-auto">
          <div className="min-w-[36rem] space-y-2">
            <ApplianceHead />
            <ApplianceRow label={tr("vCenter Server")} a={vc} set={setVc} ex={["sfo-w02-vc01", "sfo-w02-vc01.sfo.rainpole.io", "172.16.11.64"]} />
            <div className={APPLIANCE_GRID}>
              <span className="truncate text-muted" title={tr("NSX VIP")}>
                {tr("NSX VIP")}
              </span>
              <span className="text-xs leading-tight text-muted">{tr("Virtual IP of the NSX cluster")}</span>
              <Input aria-label={tr("NSX VIP FQDN")} placeholder="sfo-w02-nsx01.sfo.rainpole.io" value={vip.fqdn} onChange={(e) => setVip({ ...vip, fqdn: e.target.value })} />
              <Input aria-label={tr("NSX VIP IP address")} placeholder="172.16.11.65" value={vip.ip} onChange={(e) => setVip({ ...vip, ip: e.target.value })} />
            </div>
            {nsx.map((a, i) => {
              const n = `sfo-w02-nsx01${"abc"[i] ?? i + 1}`;
              return <ApplianceRow key={i} label={tr("NSX Manager {n}", { n: i + 1 })} a={a} set={(x) => setNsx((l) => l.map((y, j) => (j === i ? x : y)))} ex={[n, `${n}.sfo.rainpole.io`, `172.16.11.${66 + i}`]} />;
            })}
          </div>
        </div>
      </fieldset>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label={tr("Datacenter name")}>{(id) => <Input id={id} value={dc} onChange={(e) => setDc(e.target.value)} maxLength={80} placeholder="sfo-w02-dc01" />}</Field>
        <Field label={tr("vCenter Server size")}>{(id) => <Picker id={id} value={vcSize} onChange={setVcSize} options={["tiny", "small", "medium", "large", "xlarge"].map((v) => ({ value: v, label: v }))} />}</Field>
        <Field label={tr("NSX Manager size")}>{(id) => <Picker id={id} value={nsxSize} onChange={setNsxSize} options={["small", "medium", "large", "xlarge"].map((v) => ({ value: v, label: v }))} />}</Field>
      </div>
      <fieldset>
        <legend className="mb-2 text-sm font-medium">{tr("First cluster")}</legend>
        <ClusterFields f={f} set={set} />
      </fieldset>
      <p className="rounded-md border border-line bg-surface px-3 py-2 text-xs text-muted">
        {tr("Rassvet generates the vCenter Server root and NSX Manager admin / audit passwords on the server; they never reach this browser. SDDC Manager keeps them: look them up or rotate them under Security → Password management.")}
      </p>
      {p.view}
    </VcfAction>
  );
}

// ------------------------------------------------------------------ create edge cluster

interface Uplink {
  vlan: string;
  ip: string;
  peer: string;
  peerAsn: string;
  bgpPassword: string;
}
interface EdgeNode {
  name: string;
  mgmtIp: string;
  mgmtGateway: string;
  tep1: string;
  tep2: string;
  tepGateway: string;
  tepVlan: string;
  cluster: string;
  uplinks: [Uplink, Uplink];
}
const emptyUplink = (): Uplink => ({ vlan: "", ip: "", peer: "", peerAsn: "", bgpPassword: "" });
const emptyNode = (): EdgeNode => ({ name: "", mgmtIp: "", mgmtGateway: "", tep1: "", tep2: "", tepGateway: "", tepVlan: "", cluster: "", uplinks: [emptyUplink(), emptyUplink()] });

function uplinkOk(u: Uplink, bgp: boolean) {
  return vlanOk(u.vlan) && CIDR_RE.test(u.ip) && IP_RE.test(u.peer) && (!bgp || (/^\d+$/.test(u.peerAsn) && +u.peerAsn >= 1 && +u.peerAsn <= 4294967295));
}
function nodeOk(n: EdgeNode, bgp: boolean) {
  return /^[a-zA-Z0-9-.]{1,80}$/.test(n.name) && CIDR_RE.test(n.mgmtIp) && IP_RE.test(n.mgmtGateway) && CIDR_RE.test(n.tep1) && CIDR_RE.test(n.tep2) && IP_RE.test(n.tepGateway) && vlanOk(n.tepVlan) && !!n.cluster && n.uplinks.every((u) => uplinkOk(u, bgp));
}

function NodeFields({ n, set, i, clusters, bgp }: { n: EdgeNode; set: (n: EdgeNode) => void; i: number; clusters: Cluster[]; bgp: boolean }) {
  const s = (p: Partial<EdgeNode>) => set({ ...n, ...p });
  const su = (k: 0 | 1, p: Partial<Uplink>) => set({ ...n, uplinks: n.uplinks.map((u, j) => (j === k ? { ...u, ...p } : u)) as [Uplink, Uplink] });
  const L = (what: string) => tr("Edge node {n} {what}", { n: i + 1, what });
  // Uplink rows under column headings: uplink, VLAN, interface IP, peer (with eBGP also the peer's ASN and BGP password).
  const grid = cn("grid items-center gap-2 text-sm", bgp ? "grid-cols-[5.5rem_5.5rem_1fr_1fr_6.5rem_1fr]" : "grid-cols-[5.5rem_5.5rem_1fr_1fr]");
  return (
    <fieldset className="space-y-3 rounded-md border border-line p-3">
      <legend className="px-1 text-sm font-medium">{tr("Edge node {n}", { n: i + 1 })}</legend>
      <div className="grid gap-3 sm:grid-cols-4">
        <div className="sm:col-span-2">
          <Field label={tr("FQDN")}>{(id) => <Input id={id} placeholder={`sfo-w02-en0${i + 1}.sfo.rainpole.io`} value={n.name} onChange={(e) => s({ name: e.target.value })} />}</Field>
        </div>
        <div className="sm:col-span-2">
          <Field label={tr("vSphere cluster")}>{(id) => <Picker id={id} value={n.cluster} onChange={(v) => s({ cluster: v })} options={clusters.map((c) => ({ value: c.id, label: c.name }))} />}</Field>
        </div>
        <Field label={tr("Management IP/prefix")}>{(id) => <Input id={id} placeholder={`172.16.11.${69 + i}/24`} value={n.mgmtIp} onChange={(e) => s({ mgmtIp: e.target.value })} />}</Field>
        <Field label={tr("Management gateway")}>{(id) => <Input id={id} placeholder="172.16.11.253" value={n.mgmtGateway} onChange={(e) => s({ mgmtGateway: e.target.value })} />}</Field>
        <Field label={tr("TEP 1 IP/prefix")}>{(id) => <Input id={id} placeholder={`172.16.19.${12 + 2 * i}/24`} value={n.tep1} onChange={(e) => s({ tep1: e.target.value })} />}</Field>
        <Field label={tr("TEP 2 IP/prefix")}>{(id) => <Input id={id} placeholder={`172.16.19.${13 + 2 * i}/24`} value={n.tep2} onChange={(e) => s({ tep2: e.target.value })} />}</Field>
        <Field label={tr("TEP gateway")}>{(id) => <Input id={id} placeholder="172.16.19.253" value={n.tepGateway} onChange={(e) => s({ tepGateway: e.target.value })} />}</Field>
        <Field label={tr("TEP VLAN")}>{(id) => <Input id={id} placeholder="1619" value={n.tepVlan} onChange={(e) => s({ tepVlan: e.target.value })} inputMode="numeric" />}</Field>
      </div>
      {/* Narrow screens scroll the uplink rows sideways rather than squeezing the fields. */}
      <div className="overflow-x-auto">
        <div className={cn("space-y-2", bgp ? "min-w-[40rem]" : "min-w-[28rem]")}>
          <div className={cn(grid, "text-xs font-medium text-muted")} aria-hidden>
            <span />
            <span className="truncate">{tr("VLAN")}</span>
            <span className="truncate">{tr("Interface IP/prefix")}</span>
            <span className="truncate">{bgp ? tr("BGP peer IP") : tr("Next hop IP")}</span>
            {bgp && <span className="truncate">{tr("Peer ASN")}</span>}
            {bgp && <span className="truncate">{tr("BGP password (optional)")}</span>}
          </div>
          {([0, 1] as const).map((k) => (
            <div key={k} className={grid}>
              <span className="truncate text-muted">{tr("Uplink {k}", { k: k + 1 })}</span>
              <Input aria-label={L(tr("uplink {k} VLAN", { k: k + 1 }))} placeholder={String(2731 + k)} value={n.uplinks[k].vlan} onChange={(e) => su(k, { vlan: e.target.value })} inputMode="numeric" />
              <Input aria-label={L(tr("uplink {k} IP", { k: k + 1 }))} placeholder={`172.27.${31 + k}.${2 + i}/24`} value={n.uplinks[k].ip} onChange={(e) => su(k, { ip: e.target.value })} />
              <Input aria-label={L(tr("uplink {k} peer", { k: k + 1 }))} placeholder={`172.27.${31 + k}.1`} value={n.uplinks[k].peer} onChange={(e) => su(k, { peer: e.target.value })} />
              {bgp && <Input aria-label={L(tr("uplink {k} peer ASN", { k: k + 1 }))} placeholder="65001" value={n.uplinks[k].peerAsn} onChange={(e) => su(k, { peerAsn: e.target.value })} inputMode="numeric" />}
              {bgp && <Input aria-label={L(tr("uplink {k} BGP password", { k: k + 1 }))} type="password" autoComplete="new-password" value={n.uplinks[k].bgpPassword} onChange={(e) => su(k, { bgpPassword: e.target.value })} />}
            </div>
          ))}
        </div>
      </div>
    </fieldset>
  );
}

export function CreateEdgeClusterDialog({ onClose }: { onClose: () => void }) {
  const clusters = useVcfList<Cluster>("clusters");
  const [name, setName] = useState("");
  const [size, setSize] = useState("MEDIUM");
  const [ha, setHa] = useState("ACTIVE_ACTIVE");
  const [routing, setRouting] = useState("EBGP");
  const [asn, setAsn] = useState("65003");
  const [mtu, setMtu] = useState("9000");
  const [t0, setT0] = useState("");
  const [t1, setT1] = useState("");
  const [nodes, setNodes] = useState<EdgeNode[]>([emptyNode(), emptyNode()]);
  const p = useProgress();
  const bgp = routing === "EBGP";
  const ok =
    /^[a-zA-Z0-9-_.]{1,80}$/.test(name) && /^\d+$/.test(mtu) && +mtu >= 1600 && +mtu <= 9000 && (!bgp || (/^\d+$/.test(asn) && +asn >= 1 && +asn <= 4294967295)) && t0.length <= 30 && t1.length <= 30 && nodes.length >= 1 && nodes.length <= (ha === "ACTIVE_STANDBY" ? 2 : 8) && nodes.every((n) => nodeOk(n, bgp));
  return (
    <VcfAction
      onClose={onClose}
      size="xl"
      title={tr("Create edge cluster")}
      description={tr("NSX edge nodes with a tier-0 and a tier-1 gateway, for north-south traffic of a workload domain. SDDC Manager validates the spec first; the edge cluster is created only if it passes.")}
      submitLabel={tr("Validate and create")}
      canSubmit={ok && !p.phase}
      done={tr("Creating edge cluster {name}: follow it in Tasks", { name })}
      run={async () => {
        const body = {
          edgeClusterName: name.trim(),
          edgeClusterType: "NSX-T",
          edgeFormFactor: size,
          tier0ServicesHighAvailability: ha,
          mtu: +mtu,
          ...(bgp ? { asn: +asn } : {}),
          tier0RoutingType: routing,
          ...(t0.trim() ? { tier0Name: t0.trim() } : {}),
          ...(t1.trim() ? { tier1Name: t1.trim() } : {}),
          edgeClusterProfileType: "DEFAULT",
          edgeNodeSpecs: nodes.map((n) => ({
            edgeNodeName: n.name.trim(),
            managementIP: n.mgmtIp.trim(),
            managementGateway: n.mgmtGateway.trim(),
            edgeTepGateway: n.tepGateway.trim(),
            edgeTep1IP: n.tep1.trim(),
            edgeTep2IP: n.tep2.trim(),
            edgeTepVlan: +n.tepVlan,
            clusterId: n.cluster,
            interRackCluster: false,
            uplinkNetwork: n.uplinks.map((u) => ({
              uplinkVlan: +u.vlan,
              uplinkInterfaceIP: u.ip.trim(),
              peerIP: u.peer.trim(),
              ...(bgp ? { asnPeer: +u.peerAsn, ...(u.bgpPassword ? { bgpPeerPassword: u.bgpPassword } : {}) } : {}),
            })),
          })),
        } as unknown as Json;
        try {
          p.setPhase(tr("Validating the spec in SDDC Manager…"));
          await validate({ start: "edge-clusters/validations", poll: "edge-clusters/validations", body, ops: true, onProgress: p.setV });
          p.setPhase(tr("Starting the creation…"));
          return await api.post("/platform/vcf-ops/edge-clusters", body);
        } finally {
          p.setPhase("");
        }
      }}
    >
      <ErrorNotice error={clusters.error} />
      <div className="grid gap-3 sm:grid-cols-4">
        <Field label={tr("Name")}>{(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="sfo-w02-ec01" />}</Field>
        <Field label={tr("Edge size")}>{(id) => <Picker id={id} value={size} onChange={setSize} options={["SMALL", "MEDIUM", "LARGE", "XLARGE"].map((v) => ({ value: v, label: v.toLowerCase() }))} />}</Field>
        <Field label={tr("Tier-0 availability")}>{(id) => <Picker id={id} value={ha} onChange={setHa} options={[{ value: "ACTIVE_ACTIVE", label: tr("Active-active") }, { value: "ACTIVE_STANDBY", label: tr("Active-standby") }]} />}</Field>
        <Field label={tr("Tier-0 routing")}>{(id) => <Picker id={id} value={routing} onChange={setRouting} options={[{ value: "EBGP", label: "eBGP" }, { value: "STATIC", label: tr("Static") }]} />}</Field>
        {bgp && <Field label={tr("Local ASN")}>{(id) => <Input id={id} value={asn} onChange={(e) => setAsn(e.target.value)} inputMode="numeric" />}</Field>}
        <Field label={tr("MTU")}>{(id) => <Input id={id} value={mtu} onChange={(e) => setMtu(e.target.value)} inputMode="numeric" />}</Field>
        <Field label={tr("Tier-0 name (optional)")}>{(id) => <Input id={id} value={t0} onChange={(e) => setT0(e.target.value)} maxLength={30} />}</Field>
        <Field label={tr("Tier-1 name (optional)")}>{(id) => <Input id={id} value={t1} onChange={(e) => setT1(e.target.value)} maxLength={30} />}</Field>
      </div>
      {nodes.map((n, i) => (
        <NodeFields key={i} i={i} n={n} bgp={bgp} clusters={clusters.data ?? []} set={(x) => setNodes((l) => l.map((y, j) => (j === i ? x : y)))} />
      ))}
      <div className="flex gap-2">
        <button type="button" className="text-sm text-cable hover:underline disabled:opacity-50" disabled={nodes.length >= (ha === "ACTIVE_STANDBY" ? 2 : 8)} onClick={() => setNodes((l) => [...l, emptyNode()])}>
          {tr("Add edge node")}
        </button>
        {nodes.length > 1 && (
          <button type="button" className="text-sm text-muted hover:underline" onClick={() => setNodes((l) => l.slice(0, -1))}>
            {tr("Remove the last edge node")}
          </button>
        )}
      </div>
      <p className="rounded-md border border-line bg-surface px-3 py-2 text-xs text-muted">
        {tr("Rassvet generates the edge nodes' root, admin and audit passwords on the server; they never reach this browser. SDDC Manager keeps them under Security → Password management. A BGP password, when the peer needs one, is sent once and not kept here.")}
      </p>
      {p.view}
    </VcfAction>
  );
}
