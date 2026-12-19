import { useMutation, useQueries } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router";
import { Picker } from "@/components/Picker";
import { useToast } from "@/components/Toast";
import { Button, Card, ErrorNotice, Field, Icon, Input, PageHeader, Switch, Tabs } from "@/components/ui";
import { fmtDate } from "@/lib/format";
import { tr } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import {
  type CustomizationSpec,
  type Cluster,
  type Datastore,
  type Folder,
  GUEST_OS,
  type Host,
  type LibraryItem,
  NETWORK_TYPES,
  type Network,
  bytes,
  guestLabel,
  mib,
  useLibraryItems,
  useVcenters,
  useVs,
  useVsInvalidate,
  vim,
  vs,
} from "./api";
import { vmPath } from "./VirtualMachines";

type Step = "details" | "source" | "size" | "placement" | "storage" | "network" | "review";

const STEPS: { id: Step; label: string }[] = [
  { id: "details", label: tr("Details") },
  { id: "source", label: tr("Source") },
  { id: "size", label: tr("Size") },
  { id: "placement", label: tr("Placement") },
  { id: "storage", label: tr("Disks & media") },
  { id: "network", label: tr("Networks") },
  { id: "review", label: tr("Review") },
];

/** Ready-made sizes, like OpenStack flavors. */
const SIZES = [
  { id: "xsmall", label: "x-small", cpu: 1, mem: 2 },
  { id: "small", label: "small", cpu: 2, mem: 4 },
  { id: "medium", label: "medium", cpu: 4, mem: 8 },
  { id: "large", label: "large", cpu: 8, mem: 16 },
  { id: "xlarge", label: "x-large", cpu: 8, mem: 32 },
  { id: "2xlarge", label: "2x-large", cpu: 16, mem: 64 },
];

const GiB = 1024 ** 3;
const enc = encodeURIComponent;

export default function CreateVm() {
  const navigate = useNavigate();
  const toast = useToast();
  const invalidate = useVsInvalidate();
  const vcs = useVcenters();
  const connected = (vcs.data ?? []).filter((v) => v.connected);

  const [step, setStep] = useState<Step>("details");
  const [name, setName] = useState("");
  const [vc, setVc] = useState("");
  const [guestOs, setGuestOs] = useState("UBUNTU_64");
  const [firmware, setFirmware] = useState<"EFI" | "BIOS">("EFI");
  const [source, setSource] = useState<"blank" | "template">("blank");
  const [templateId, setTemplateId] = useState("");
  const [spec, setSpec] = useState("");
  const [size, setSize] = useState("small");
  const [cpu, setCpu] = useState(2);
  const [mem, setMem] = useState(4);
  const [cluster, setCluster] = useState("");
  const [folder, setFolder] = useState("");
  const [datastore, setDatastore] = useState("");
  const [disks, setDisks] = useState<number[]>([40]);
  const [iso, setIso] = useState("");
  const [nics, setNics] = useState<string[]>([""]);
  const [powerOn, setPowerOn] = useState(true);

  useEffect(() => {
    // A VI workload domain rather than the management domain, which runs VCF itself.
    const first = connected.find((v) => !v.management) ?? connected[0];
    if (!vc && first && vcs.ready) setVc(first.id);
  }, [vc, connected, vcs.ready]);

  const clusters = useVs<Cluster[]>(vc, "vcenter/cluster");
  const datastores = useVs<Datastore[]>(vc, "vcenter/datastore");
  const networks = useVs<Network[]>(vc, "vcenter/network");
  const folders = useVs<Folder[]>(vc, "vcenter/folder?type=VIRTUAL_MACHINE");
  const items = useLibraryItems(vc);
  const templates = (items.data ?? []).filter((i) => i.type === "vm-template" || i.type === "ovf");
  const isos = (items.data ?? []).filter((i) => i.type === "iso");
  const template = templates.find((t) => t.id === templateId);
  const specs = useVs<CustomizationSpec[]>(vc, "vcenter/guest/customization-specs");
  // Specs are per vCenter.
  useEffect(() => setSpec(""), [vc]);

  // Sensible defaults once the vCenter's lists arrive (and again when the vCenter changes).
  useEffect(() => {
    setCluster(clusters.data?.[0]?.cluster ?? "");
  }, [clusters.data]);
  // The datastores the chosen cluster can use: those every connected host of it mounts
  // (unknown while loading, or when a host's storage can't be read: then every datastore).
  const clusterHosts = useVs<Host[]>(vc, cluster ? `vcenter/host?clusters=${enc(cluster)}` : null);
  const hostIds = (clusterHosts.data ?? []).filter((h) => h.connection_state === "CONNECTED").map((h) => h.host);
  const hostStorage = useQueries({
    queries: hostIds.map((h) => ({
      queryKey: ["vsphere", vc, `vim:hosts/${h}/storage`],
      queryFn: () => vim.get<{ datastores: { id: string; accessible: boolean }[] }>(vc, `hosts/${enc(h)}/storage`),
      retry: false,
    })),
  });
  const reachable = useMemo(() => {
    if (!clusterHosts.data || hostIds.length === 0 || hostStorage.some((q) => !q.data)) return null;
    const sets = hostStorage.map((q) => new Set(q.data!.datastores.filter((d) => d.accessible).map((d) => d.id)));
    return sets.reduce((a, b) => new Set([...a].filter((x) => b.has(x))));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clusterHosts.data, hostStorage.map((q) => q.dataUpdatedAt).join()]);
  const usable = useMemo(
    () => (datastores.data ?? []).filter((d) => !reachable || reachable.has(d.datastore)),
    [datastores.data, reachable],
  );
  useEffect(() => {
    const best = [...usable].sort((a, b) => (b.free_space ?? 0) - (a.free_space ?? 0))[0];
    setDatastore(best?.datastore ?? "");
  }, [usable]);
  useEffect(() => {
    setFolder((folders.data ?? []).find((f) => f.name === "vm" || f.name === "Discovered virtual machine")?.folder ?? folders.data?.[0]?.folder ?? "");
  }, [folders.data]);
  useEffect(() => {
    setNics([networks.data?.[0]?.network ?? ""]);
  }, [networks.data]);
  useEffect(() => {
    setTemplateId("");
    setIso("");
  }, [vc]);

  const pickSize = (id: string) => {
    setSize(id);
    const s = SIZES.find((x) => x.id === id);
    if (s) {
      setCpu(s.cpu);
      setMem(s.mem);
    }
  };

  const problems = useMemo(() => {
    const p: Partial<Record<Step, string>> = {};
    if (!name.trim()) p.details = tr("Give the virtual machine a name.");
    else if (name.length > 80) p.details = tr("The name is longer than 80 characters.");
    else if (!vc) p.details = tr("No vCenter Server is signed in.");
    if (source === "template" && !templateId) p.source = tr("Choose a template.");
    if (cpu < 1 || mem <= 0) p.size = tr("Choose a size.");
    if (!cluster || !datastore || !folder) p.placement = tr("Choose a cluster, a folder and a datastore.");
    if (source === "blank" && (disks.length === 0 || disks.some((d) => !(d >= 1)))) p.storage = tr("Each disk needs at least 1 GiB.");
    if (nics.some((n) => !n)) p.network = tr("Choose a network for each adapter.");
    return p;
  }, [name, vc, source, templateId, cpu, mem, cluster, datastore, folder, disks, nics]);
  const ready = Object.keys(problems).length === 0;

  const nicBacking = (id: string) => ({ type: networks.data?.find((n) => n.network === id)?.type ?? "STANDARD_PORTGROUP", network: id });

  const create = useMutation({
    mutationFn: async () => {
      const memMiB = Math.round(mem * 1024);
      let vm: string;
      if (source === "blank") {
        vm = await vs.post<string>(vc, "vcenter/vm", {
          name: name.trim(),
          guest_OS: guestOs,
          boot: { type: firmware },
          placement: { folder, cluster, datastore },
          cpu: { count: cpu },
          memory: { size_MiB: memMiB },
          disks: disks.map((g) => ({ new_vmdk: { capacity: g * GiB } })),
          nics: nics.map((n) => ({ backing: nicBacking(n), start_connected: true })),
          ...(iso ? { cdroms: [{ start_connected: true, allow_guest_control: true }] } : {}),
        });
        if (iso) await vs.post(vc, "vcenter/iso/image?action=mount", { library_item: iso, vm });
      } else if (template?.type === "vm-template") {
        vm = await vs.post<string>(vc, `vcenter/vm-template/library-items/${enc(templateId)}?action=deploy`, {
          name: name.trim(),
          placement: { folder, cluster },
          disk_storage: { datastore },
          hardware_customization: { cpu_update: { num_cpus: cpu }, memory_update: { memory: memMiB } },
          powered_on: false,
          ...(spec ? { guest_customization: { name: spec } } : {}),
        });
      } else {
        const c = await vs.get<{ resource_pool: string }>(vc, `vcenter/cluster/${enc(cluster)}`);
        const r = await vs.post<{ succeeded: boolean; resource_id?: { id: string }; error?: { errors?: { message?: { default_message?: string } }[] } }>(
          vc,
          `vcenter/ovf/library-item/${enc(templateId)}?action=deploy`,
          { target: { resource_pool_id: c.resource_pool, folder_id: folder }, deployment_spec: { name: name.trim(), accept_all_EULA: true, default_datastore_id: datastore } },
        );
        if (!r.succeeded || !r.resource_id) throw new Error(r.error?.errors?.[0]?.message?.default_message ?? tr("The OVF template could not be deployed."));
        vm = r.resource_id.id;
        await vs.patch(vc, `vcenter/vm/${enc(vm)}/hardware/cpu`, { count: cpu });
        await vs.patch(vc, `vcenter/vm/${enc(vm)}/hardware/memory`, { size_MiB: memMiB });
      }
      if (source === "template" && nics[0]) {
        // The template's first adapter goes on the chosen network.
        const existing = await vs.get<{ nic: string }[]>(vc, `vcenter/vm/${enc(vm)}/hardware/ethernet`);
        if (existing[0]) await vs.patch(vc, `vcenter/vm/${enc(vm)}/hardware/ethernet/${enc(existing[0].nic)}`, { backing: nicBacking(nics[0]) });
      }
      if (powerOn) await vs.post(vc, `vcenter/vm/${enc(vm)}/power?action=start`);
      return vm;
    },
    onSuccess: (vm) => {
      toast(tr("Virtual machine {name} created", { name: name.trim() }));
      invalidate();
      navigate(vmPath(vc, vm));
    },
  });

  const idx = STEPS.findIndex((s) => s.id === step);
  const nameOf = <T,>(list: T[] | undefined, key: keyof T, id: string) => (list?.find((x) => x[key] === id) as { name?: string } | undefined)?.name ?? "—";
  const where = connected.find((v) => v.id === vc);

  return (
    <>
      <Link to="/vsphere/vms" className="mb-3 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink">
        <Icon name="arrow-left" className="size-3.5" />
        {tr("Virtual machines")}
      </Link>
      <PageHeader title={tr("Create virtual machine")} description={where ? tr("On vCenter Server {fqdn}.", { fqdn: where.fqdn }) : undefined} />
      <ErrorNotice error={vcs.error} className="mb-4" />

      <div className="grid items-start gap-6 lg:grid-cols-[13rem_minmax(0,1fr)]">
        <nav aria-label={tr("Steps")} className="flex gap-1 overflow-x-auto lg:sticky lg:top-4 lg:flex-col">
          {STEPS.map((s, i) => (
            <button
              key={s.id}
              type="button"
              onClick={() => setStep(s.id)}
              aria-current={step === s.id ? "step" : undefined}
              className={cn(
                "flex shrink-0 items-center gap-2.5 rounded-md px-3 py-2 text-left text-sm whitespace-nowrap transition-colors",
                step === s.id ? "bg-cable-soft font-medium text-cable" : "text-muted hover:bg-ink/5 hover:text-ink",
              )}
            >
              <span
                className={cn(
                  "grid size-5 shrink-0 place-items-center rounded-full border text-[11px] tabular-nums",
                  problems[s.id] && i < idx ? "border-led-amber text-[#9a6412] dark:text-led-amber" : i < idx ? "border-cable bg-cable text-white" : "border-line",
                )}
              >
                {i < idx && !problems[s.id] ? <Icon name="check" className="size-3" /> : i + 1}
              </span>
              {s.label}
            </button>
          ))}
        </nav>

        <div className="min-w-0 space-y-4">
          {step === "details" && (
            <Card title={tr("Details")}>
              <div className="space-y-4">
                <Field label={tr("Virtual machine name")}>
                  {(id) => <Input id={id} autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="web-01" />}
                </Field>
                {vcs.many && (
                  <Field label={tr("Workload domain")} hint={tr("The virtual machine is created in this domain's vCenter Server.")}>
                    {(id) => (
                      <Picker
                        id={id}
                        value={vc}
                        onChange={setVc}
                        options={(vcs.data ?? []).map((v) => ({
                          value: v.id,
                          label: v.label,
                          description: v.management ? tr("{fqdn} · management domain", { fqdn: v.fqdn }) : v.fqdn,
                          disabled: v.connected ? false : (v.error ?? tr("not signed in")),
                        }))}
                      />
                    )}
                  </Field>
                )}
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label={tr("Guest OS")} hint={source === "template" ? tr("Templates bring their own.") : undefined}>
                    {(id) => <Picker id={id} value={guestOs} onChange={setGuestOs} disabled={source === "template"} options={GUEST_OS.map((g) => ({ value: g.value, label: g.label, group: g.group }))} />}
                  </Field>
                  <Field label={tr("Firmware")}>
                    {(id) => (
                      <Picker
                        id={id}
                        value={firmware}
                        onChange={(v) => setFirmware(v as "EFI" | "BIOS")}
                        disabled={source === "template"}
                        options={[
                          { value: "EFI", label: "UEFI", description: tr("Recommended for current operating systems") },
                          { value: "BIOS", label: "BIOS", description: tr("For old operating systems") },
                        ]}
                      />
                    )}
                  </Field>
                </div>
              </div>
            </Card>
          )}

          {step === "source" && (
            <Card title={tr("Source")}>
              <Tabs
                value={source}
                onChange={setSource}
                className="mb-4"
                tabs={[
                  { id: "blank", label: tr("New virtual machine") },
                  { id: "template", label: tr("From a template ({n})", { n: templates.length }) },
                ]}
              />
              {source === "blank" ? (
                <p className="text-sm text-muted">{tr("An empty virtual machine: install its operating system from an ISO image (step Disks & media), or over the network.")}</p>
              ) : templates.length === 0 ? (
                <p className="text-sm text-muted">{items.isPending ? tr("Loading…") : tr("No templates in this vCenter's content libraries.")}</p>
              ) : (
                <TemplatePicker templates={templates} value={templateId} onChange={setTemplateId} />
              )}
              {source === "template" && template?.type === "vm-template" && (
                <div className="mt-4">
                  <Field label={tr("Guest customization")} hint={tr("Sets the host name, network and domain in the guest on first boot (needs VMware Tools in the template).")}>
                    {(id) => (
                      <Picker
                        id={id}
                        value={spec}
                        onChange={setSpec}
                        loading={specs.isPending}
                        options={[
                          { value: "", label: tr("None") },
                          ...(specs.data ?? []).map((s) => ({ value: s.name, label: s.name, description: [s.os_type === "WINDOWS" ? "Windows" : s.os_type === "LINUX" ? "Linux" : s.os_type, s.description].filter(Boolean).join(" · "), icon: "settings" })),
                        ]}
                      />
                    )}
                  </Field>
                </div>
              )}
            </Card>
          )}

          {step === "size" && (
            <Card title={tr("Size")}>
              <div className="grid gap-2 sm:grid-cols-3">
                {SIZES.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => pickSize(s.id)}
                    className={cn(
                      "rounded-lg border px-4 py-3 text-left transition-colors",
                      size === s.id ? "border-cable bg-cable-soft/60 ring-3 ring-cable/15" : "border-line hover:border-ink/25",
                    )}
                  >
                    <span className="block text-sm font-medium">{s.label}</span>
                    <span className="block text-xs text-muted">
                      {tr("{cpu} vCPUs · {mem} GiB", { cpu: s.cpu, mem: s.mem })}
                    </span>
                  </button>
                ))}
              </div>
              <div className="mt-4 grid gap-4 border-t border-line pt-4 sm:grid-cols-2">
                <Field label={tr("vCPUs")}>
                  {(id) => <Input id={id} type="number" min={1} max={768} value={cpu} onChange={(e) => (setCpu(Math.max(1, Number(e.target.value) || 1)), setSize("custom"))} />}
                </Field>
                <Field label={tr("Memory (GiB)")}>
                  {(id) => <Input id={id} type="number" min={0.25} step={0.25} value={mem} onChange={(e) => (setMem(Number(e.target.value) || 0), setSize("custom"))} />}
                </Field>
              </div>
            </Card>
          )}

          {step === "placement" && (
            <Card title={tr("Placement")}>
              <div className="space-y-4">
                <Field label={tr("Cluster")} hint={tr("DRS picks the host in the cluster.")}>
                  {(id) => (
                    <Picker
                      id={id}
                      value={cluster}
                      onChange={setCluster}
                      loading={clusters.isPending}
                      options={(clusters.data ?? []).map((c) => ({ value: c.cluster, label: c.name, icon: "layers", description: [c.drs_enabled && "DRS", c.ha_enabled && "HA"].filter(Boolean).join(" · ") }))}
                    />
                  )}
                </Field>
                <Field label={tr("Folder")}>
                  {(id) => <Picker id={id} value={folder} onChange={setFolder} loading={folders.isPending} options={(folders.data ?? []).map((f) => ({ value: f.folder, label: f.name, icon: "folder" }))} />}
                </Field>
                <Field label={tr("Datastore")} hint={tr("The datastores every host of the cluster can reach.")}>
                  {(id) => (
                    <Picker
                      id={id}
                      value={datastore}
                      onChange={setDatastore}
                      loading={datastores.isPending}
                      options={usable.map((d) => ({
                        value: d.datastore,
                        label: d.name,
                        icon: "hard-drive",
                        description: tr("{free} free of {total} · {type}", { free: bytes(d.free_space), total: bytes(d.capacity), type: d.type ?? "" }),
                      }))}
                    />
                  )}
                </Field>
              </div>
            </Card>
          )}

          {step === "storage" && (
            <>
              <Card title={tr("Disks")}>
                {source === "template" ? (
                  <p className="text-sm text-muted">{tr("The virtual machine gets the template's disks, on the chosen datastore.")}</p>
                ) : (
                  <div className="space-y-2">
                    <div className="flex items-center gap-3 text-xs font-medium text-muted">
                      <span className="w-28 shrink-0 truncate">{tr("Disk")}</span>
                      <span className="w-32 shrink-0 truncate">{tr("Size (GiB)")}</span>
                    </div>
                    {disks.map((d, i) => (
                      <div key={i} className="flex items-center gap-3">
                        <span className="w-28 shrink-0 truncate text-sm">{i === 0 ? tr("Boot disk") : tr("Data disk {n}", { n: i })}</span>
                        <Input
                          aria-label={tr("Size (GiB)")}
                          type="number"
                          min={1}
                          className="w-32 shrink-0"
                          value={d}
                          onChange={(e) => setDisks((x) => x.map((v, j) => (j === i ? Number(e.target.value) : v)))}
                        />
                        {i > 0 && (
                          <Button type="button" variant="ghost" aria-label={tr("Remove")} onClick={() => setDisks((x) => x.filter((_, j) => j !== i))}>
                            <Icon name="x" />
                          </Button>
                        )}
                      </div>
                    ))}
                    <Button type="button" variant="ghost" onClick={() => setDisks((x) => [...x, 100])}>
                      <Icon name="plus" />
                      {tr("Add a data disk")}
                    </Button>
                  </div>
                )}
              </Card>
              {source === "blank" && (
                <Card title={tr("CD/DVD drive")}>
                  <Field label={tr("ISO image")} hint={tr("From the vCenter's content libraries; mounted at first boot to install the operating system.")}>
                    {(id) => (
                      <Picker
                        id={id}
                        value={iso}
                        onChange={setIso}
                        loading={items.isPending}
                        options={[{ value: "", label: tr("None") }, ...isos.map((i) => ({ value: i.id, label: i.name, icon: "disc-3", description: bytes(i.size) }))]}
                      />
                    )}
                  </Field>
                </Card>
              )}
            </>
          )}

          {step === "network" && (
            <Card title={tr("Network adapters")}>
              <div className="space-y-2">
                <div className="flex items-center gap-3 text-xs font-medium text-muted">
                  <span className="w-28 shrink-0 truncate">{tr("Adapter")}</span>
                  <span className="min-w-0 flex-1 truncate">{tr("Network")}</span>
                </div>
                {nics.map((n, i) => (
                  <div key={i} className="flex items-center gap-3">
                    <span className="w-28 shrink-0 truncate text-sm">{tr("Adapter {n}", { n: i + 1 })}</span>
                    <Picker
                      className="min-w-0 flex-1"
                      aria-label={tr("Adapter {n}", { n: i + 1 })}
                      value={n}
                      onChange={(v) => setNics((x) => x.map((y, j) => (j === i ? v : y)))}
                      loading={networks.isPending}
                      placeholder={tr("Choose a network")}
                      options={(networks.data ?? []).map((x) => ({ value: x.network, label: x.name, icon: "waypoints", description: NETWORK_TYPES[x.type] ?? x.type }))}
                    />
                    {i > 0 ? (
                      <Button type="button" variant="ghost" className="shrink-0" aria-label={tr("Remove")} onClick={() => setNics((x) => x.filter((_, j) => j !== i))}>
                        <Icon name="x" />
                      </Button>
                    ) : (
                      nics.length > 1 && <span aria-hidden className="w-11 shrink-0" />
                    )}
                  </div>
                ))}
                {source === "blank" && nics.length < 10 && (
                  <Button type="button" variant="ghost" onClick={() => setNics((x) => [...x, networks.data?.[0]?.network ?? ""])}>
                    <Icon name="plus" />
                    {tr("Add an adapter")}
                  </Button>
                )}
                {source === "template" && <p className="text-xs text-muted">{tr("The template's first adapter is connected to this network.")}</p>}
              </div>
            </Card>
          )}

          {step === "review" && (
            <Card title={tr("Review")}>
              <dl className="text-sm">
                <Row label={tr("Name")} problem={problems.details} go={() => setStep("details")} value={`${name || "—"}${where && vcs.many ? ` · ${where.label}` : ""}`} />
                <Row
                  label={tr("Source")}
                  problem={problems.source}
                  go={() => setStep("source")}
                  value={source === "blank" ? `${tr("New virtual machine")} · ${guestLabel(guestOs)} · ${firmware === "EFI" ? "UEFI" : "BIOS"}` : `${template?.name ?? "—"}${spec && template?.type === "vm-template" ? ` · ${tr("customized with {spec}", { spec })}` : ""}`}
                />
                <Row
                  label={tr("Size")}
                  problem={problems.size}
                  go={() => setStep("size")}
                  value={`${tr("{cpu} vCPUs · {mem}", { cpu, mem: mib(Math.round(mem * 1024)) })}${size !== "custom" ? ` (${SIZES.find((s) => s.id === size)?.label})` : ""}`}
                />
                <Row
                  label={tr("Placement")}
                  problem={problems.placement}
                  go={() => setStep("placement")}
                  value={[nameOf(clusters.data, "cluster", cluster), nameOf(folders.data, "folder", folder), nameOf(datastores.data, "datastore", datastore)].join(" · ")}
                />
                <Row
                  label={tr("Disks & media")}
                  problem={problems.storage}
                  go={() => setStep("storage")}
                  value={`${source === "template" ? tr("From the template") : disks.map((d) => `${d} GiB`).join(" + ")}${iso ? ` · ISO ${isos.find((i) => i.id === iso)?.name}` : ""}`}
                />
                <Row label={tr("Networks")} problem={problems.network} go={() => setStep("network")} value={nics.map((n) => nameOf(networks.data, "network", n)).join(", ")} />
              </dl>
              <div className="mt-4 flex items-center gap-3 border-t border-line pt-4">
                <Switch checked={powerOn} onChange={setPowerOn} label={tr("Power on after creation")} />
              </div>
              <ErrorNotice error={create.error} className="mt-4" />
            </Card>
          )}

          <div className="flex items-center gap-2">
            {problems[step] && step !== "review" && <p className="text-sm text-[#9a6412] dark:text-led-amber">{problems[step]}</p>}
            <div className="ml-auto flex gap-2">
              <Button onClick={() => setStep(STEPS[idx - 1].id)} disabled={idx === 0}>
                {tr("Back")}
              </Button>
              {step !== "review" ? (
                <Button variant="primary" onClick={() => setStep(STEPS[idx + 1].id)}>
                  {tr("Next")}
                </Button>
              ) : (
                <Button variant="primary" onClick={() => create.mutate()} busy={create.isPending} disabled={!ready}>
                  <Icon name="power" />
                  {tr("Create virtual machine")}
                </Button>
              )}
            </div>
          </div>
        </div>
      </div>
    </>
  );
}

const templateKind = (t: LibraryItem) => (t.type === "vm-template" ? tr("VM template") : tr("OVF template"));
// Header cells stay at the top of the scrolling list; the line under them is a shadow, as a
// border would scroll away with the rows.
const headCell = "sticky top-0 z-10 truncate bg-panel py-2 font-medium shadow-[inset_0_-1px_0_var(--color-line)]";

/** The templates to start from: a list with column headings, one picked with its radio button; a filter box when the list is long. */
function TemplatePicker({ templates, value, onChange }: { templates: LibraryItem[]; value: string; onChange: (id: string) => void }) {
  const [q, setQ] = useState("");
  const needle = q.trim().toLowerCase();
  const shown = needle ? templates.filter((t) => [t.name, t.description, templateKind(t)].some((x) => x?.toLowerCase().includes(needle))) : templates;
  return (
    <div className="overflow-hidden rounded-md border border-line">
      {templates.length > 7 && (
        <div className="border-b border-line p-3">
          <div className="relative sm:max-w-xs">
            <Icon name="search" className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted" />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={tr("Filter")} aria-label={tr("Filter")} className="h-9 pl-9" />
          </div>
        </div>
      )}
      <div className="max-h-[28rem] overflow-auto">
        <table className="w-full min-w-[26rem] table-fixed text-sm">
          <thead>
            <tr className="text-left text-muted">
              <th style={{ width: "2.75rem" }} className={cn(headCell, "pl-4")}>
                <span className="sr-only">{tr("Choose")}</span>
              </th>
              <th className={cn(headCell, "px-3")}>{tr("Name")}</th>
              <th style={{ width: "8.5rem" }} className={cn(headCell, "px-3")}>
                {tr("Type")}
              </th>
              <th style={{ width: "6rem" }} className={cn(headCell, "px-3 text-right")}>
                {tr("Size")}
              </th>
              <th style={{ width: "12.5rem" }} className={cn(headCell, "hidden pr-4 pl-3 md:table-cell")}>
                {tr("Updated")}
              </th>
            </tr>
          </thead>
          <tbody>
            {shown.map((t) => {
              const on = value === t.id;
              const id = `template-${t.id}`;
              const updated = fmtDate(t.last_modified_time ?? t.creation_time);
              return (
                <tr key={t.id} onClick={() => onChange(t.id)} className={cn("cursor-pointer border-b border-line last:border-0", on ? "bg-cable-soft/60" : "hover:bg-surface/60")}>
                  <td className="py-2.5 pl-4">
                    <input id={id} type="radio" name="template" checked={on} onChange={() => onChange(t.id)} className="accent-[var(--color-cable)]" />
                  </td>
                  <td className="px-3 py-2.5">
                    <label htmlFor={id} className="flex min-w-0 cursor-pointer items-center gap-2.5">
                      <Icon name="disc-3" className="text-muted" />
                      <span className="min-w-0">
                        <span className="block truncate font-medium" title={t.name}>
                          {t.name}
                        </span>
                        {t.description && (
                          <span className="block truncate text-xs text-muted" title={t.description}>
                            {t.description}
                          </span>
                        )}
                      </span>
                    </label>
                  </td>
                  <td className="px-3 py-2.5 text-muted">
                    <div className="truncate">{templateKind(t)}</div>
                  </td>
                  <td className="px-3 py-2.5 text-right text-muted tabular-nums">
                    <div className="truncate">{bytes(t.size)}</div>
                  </td>
                  <td className="hidden py-2.5 pr-4 pl-3 text-muted md:table-cell">
                    <div className="truncate" title={updated ?? undefined}>
                      {updated ?? "—"}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {shown.length === 0 && <p className="px-4 py-6 text-center text-sm text-muted">{tr("Nothing matches the filter.")}</p>}
      </div>
    </div>
  );
}

/** One line of the review: what was chosen, cut to one line with the full text on hover. */
function Row({ label, value, problem, go }: { label: string; value: string; problem?: string; go: () => void }) {
  return (
    <div className="grid grid-cols-[8.5rem_minmax(0,1fr)_auto] items-start gap-3 border-b border-line py-2.5 last:border-0">
      <dt className="truncate text-muted" title={label}>
        {label}
      </dt>
      <dd className="min-w-0">
        <span className="block truncate" title={value}>
          {value}
        </span>
        {problem && <span className="block text-xs text-[#9a6412] dark:text-led-amber">{problem}</span>}
      </dd>
      <button type="button" onClick={go} className="text-xs text-cable hover:underline">
        {tr("Change")}
      </button>
    </div>
  );
}
