// Nova and Placement: instances and their actions, flavors, key pairs, server groups,
// limits/quotas/usage, and the admin pages (hypervisors, services, aggregates, zones,
// migrations, capacity). Rassvet's own /compute and /placement routes too.
import {
  azs, computeHosts, controllers, flavorAccess, flavors, floatingIps, hostState, I, images, iso, isAdmin, isoMicro, keypairs, me, mac, networks,
  ports, projects, securityGroups, serverGroups, servers, state, subnets, U, uuid, volumes,
} from "../data.mjs";
import { accepted, crud, fail, filter, newId, notFound, page, scope } from "../rest.mjs";

const C = "/os/compute";
const hostOf = (h) => computeHosts.find((c) => c.host === h);
const hvId = (h) => uuid(`rp:${h}`);

/** A server as Nova returns it now: floating IPs in `addresses`, attachments from Cinder. */
function view(s) {
  const out = { ...s, addresses: {} };
  for (const [net, list] of Object.entries(s.addresses)) out.addresses[net] = list.map((a) => ({ ...a }));
  for (const f of floatingIps.filter((x) => x.port_id)) {
    const p = ports.find((x) => x.id === f.port_id && x.device_id === s.id);
    if (!p) continue;
    const n = networks.find((x) => x.id === p.network_id);
    (out.addresses[n.name] ??= []).push({ addr: f.floating_ip_address, version: 4, "OS-EXT-IPS:type": "floating", "OS-EXT-IPS-MAC:mac_addr": p.mac_address });
  }
  out["os-extended-volumes:volumes_attached"] = volumes
    .filter((v) => v.attachments.some((a) => a.server_id === s.id))
    .map((v) => ({ id: v.id, delete_on_termination: s["os-extended-volumes:volumes_attached"].find((x) => x.id === v.id)?.delete_on_termination ?? false }));
  return out;
}
const find = (id) => servers.find((s) => s.id === id);

/** Nova's server filters: name (regex), status, host, flavor, image, ip, tags, project. */
function serverList(q) {
  let rows = scope(servers, q);
  const name = q.get("name");
  if (name) {
    let re;
    try {
      re = new RegExp(name, "i");
    } catch {
      re = null;
    }
    rows = rows.filter((s) => (re ? re.test(s.name) : s.name.includes(name)));
  }
  const eq = (k, f) => {
    const v = q.get(k);
    if (v) rows = rows.filter((s) => String(f(s) ?? "").toLowerCase() === v.toLowerCase());
  };
  eq("status", (s) => s.status);
  eq("host", (s) => s["OS-EXT-SRV-ATTR:host"]);
  eq("node", (s) => s["OS-EXT-SRV-ATTR:hypervisor_hostname"]);
  eq("availability_zone", (s) => s["OS-EXT-AZ:availability_zone"]);
  eq("key_name", (s) => s.key_name);
  eq("user_id", (s) => s.user_id);
  eq("image", (s) => s.image?.id);
  eq("vm_state", (s) => s["OS-EXT-STS:vm_state"]);
  eq("locked", (s) => s.locked);
  const flavor = q.get("flavor");
  if (flavor) rows = rows.filter((s) => flavors.find((f) => f.id === flavor)?.name === s.flavor.original_name);
  const pid = q.get("project_id") ?? q.get("tenant_id");
  if (pid) rows = rows.filter((s) => s.tenant_id === pid);
  const ip = q.get("ip") ?? q.get("ip6");
  if (ip) rows = rows.filter((s) => Object.values(view(s).addresses).flat().some((a) => new RegExp(ip.replace(/\./g, "\\.")).test(a.addr)));
  for (const k of ["tags", "tags-any"]) {
    const v = q.get(k);
    if (v) {
      const want = v.split(",");
      rows = rows.filter((s) => (k === "tags" ? want.every((t) => s.tags.includes(t)) : want.some((t) => s.tags.includes(t))));
    }
  }
  const since = q.get("changes-since");
  if (since) rows = rows.filter((s) => s.updated >= since);
  return page(rows, q).map(view);
}

function setState(s, status, vm, power, task = null) {
  Object.assign(s, { status, updated: iso(0), "OS-EXT-STS:vm_state": vm, "OS-EXT-STS:power_state": power, "OS-EXT-STS:task_state": task });
}

/** POST servers/{id}/action. */
function serverAction(s, body) {
  const [action, arg] = Object.entries(body ?? {})[0] ?? [];
  if (s.locked && !isAdmin() && !["unlock", "os-getConsoleOutput", "os-getVNCConsole", "createImage", "createBackup"].includes(action)) return fail(409, `Instance ${s.id} is locked`);
  switch (action) {
    case "os-start": if (s.status !== "SHUTOFF") return fail(409, `Cannot 'start' instance ${s.id} while it is in vm_state ${s["OS-EXT-STS:vm_state"]}`); setState(s, "ACTIVE", "active", 1); break;
    case "os-stop": setState(s, "SHUTOFF", "stopped", 4); break;
    case "reboot": setState(s, "ACTIVE", "active", 1); break;
    case "pause": setState(s, "PAUSED", "paused", 3); break;
    case "unpause": case "resume": case "unrescue": setState(s, "ACTIVE", "active", 1); break;
    case "suspend": setState(s, "SUSPENDED", "suspended", 7); break;
    case "rescue": setState(s, "RESCUE", "rescued", 1); return { adminPass: "mock-rescue-pass" };
    case "shelve": case "shelveOffload": setState(s, "SHELVED_OFFLOADED", "shelved_offloaded", 4); s["OS-EXT-SRV-ATTR:host"] = null; break;
    case "unshelve": setState(s, "ACTIVE", "active", 1); s["OS-EXT-SRV-ATTR:host"] = s["OS-EXT-SRV-ATTR:host"] ?? "hn-cmp-01"; break;
    case "lock": s.locked = true; s.locked_reason = arg?.locked_reason ?? null; break;
    case "unlock": s.locked = false; s.locked_reason = null; break;
    case "resize": {
      const f = flavors.find((x) => x.id === arg?.flavorRef);
      if (!f) return fail(400, "Invalid flavorRef provided.");
      s.flavor = { original_name: f.name, vcpus: f.vcpus, ram: f.ram, disk: f.disk, ephemeral: 0, swap: 0, extra_specs: f.extra_specs };
      setState(s, "VERIFY_RESIZE", "resized", 1);
      break;
    }
    case "confirmResize": case "revertResize": setState(s, "ACTIVE", "active", 1); break;
    case "rebuild": setState(s, "ACTIVE", "active", 1); if (arg?.imageRef) s.image = { id: arg.imageRef }; if (arg?.name) s.name = arg.name; return { server: view(s) };
    case "createImage": case "createBackup": {
      const id = newId("image");
      images.push({ ...I["ubuntu-24.04"], id, name: arg?.name ?? `${s.name}-snapshot`, visibility: "private", owner: s.tenant_id, image_type: "snapshot", instance_uuid: s.id, created_at: iso(0), updated_at: iso(0), status: "active", tags: [], description: null, base_image_ref: s.image?.id ?? "" });
      return { image_id: id };
    }
    case "os-getConsoleOutput": {
      const lines = [
        `[    0.000000] Linux version 6.8.0-49-generic (buildd@lcy02-amd64-103) (x86_64-linux-gnu-gcc-13) #49-Ubuntu SMP`,
        `[    0.000000] Command line: BOOT_IMAGE=/vmlinuz-6.8.0-49-generic root=LABEL=cloudimg-rootfs ro console=tty1 console=ttyS0`,
        `[    1.204511] systemd[1]: Detected virtualization kvm.`,
        `[    3.881042] cloud-init[612]: Cloud-init v. 24.3.1 running 'init' at ${new Date().toUTCString()}.`,
        `ci-info: +++++++++++++++++++++++++++Net device info++++++++++++++++++++++++++++`,
        ...Object.values(s.addresses).flat().map((a) => `ci-info: | ens3   | True |  ${a.addr}  | ${a["OS-EXT-IPS-MAC:mac_addr"]} |`),
        `[   12.004001] cloud-init[1033]: Cloud-init v. 24.3.1 finished. Datasource DataSourceOpenStackLocal.  Up 12.00 seconds`,
        "",
        `Ubuntu 24.04.1 LTS ${s.name} ttyS0`,
        "",
        `${s.name} login:`,
      ];
      const n = Number(arg?.length ?? 0);
      return { output: (n > 0 ? lines.slice(-n) : lines).join("\n") };
    }
    case "os-getVNCConsole": case "os-getSPICEConsole": case "os-getSerialConsole":
      return { console: { type: arg?.type ?? "novnc", url: `https://nova.hanoi.example.com:6080/vnc_auto.html?path=%3Ftoken%3D${uuid(`vnc:${s.id}`)}` } };
    case "addSecurityGroup": {
      if (!s.security_groups.some((g) => g.name === arg.name)) s.security_groups.push({ name: arg.name });
      const g = securityGroups.find((x) => x.name === arg.name && x.project_id === s.tenant_id);
      for (const p of ports.filter((x) => x.device_id === s.id && g)) if (!p.security_groups.includes(g.id)) p.security_groups.push(g.id);
      break;
    }
    case "removeSecurityGroup": {
      s.security_groups = s.security_groups.filter((g) => g.name !== arg.name);
      const g = securityGroups.find((x) => x.name === arg.name && x.project_id === s.tenant_id);
      for (const p of ports.filter((x) => x.device_id === s.id && g)) p.security_groups = p.security_groups.filter((y) => y !== g.id);
      break;
    }
    case "os-migrateLive": case "migrate": case "evacuate": {
      const to = arg?.host ?? computeHosts.find((h) => h.host !== s["OS-EXT-SRV-ATTR:host"] && !hostState[h.host])?.host;
      migrations.push(migration(s, to, action === "os-migrateLive" ? "live-migration" : action === "evacuate" ? "evacuation" : "migration", "completed"));
      s["OS-EXT-SRV-ATTR:host"] = to;
      s["OS-EXT-SRV-ATTR:hypervisor_hostname"] = `${to}.hanoi.example.com`;
      if (action === "migrate") setState(s, "VERIFY_RESIZE", "resized", 1);
      return action === "evacuate" ? { adminPass: "mock-evacuate-pass" } : undefined;
    }
    case "os-resetState": setState(s, arg?.state === "error" ? "ERROR" : "ACTIVE", arg?.state ?? "active", arg?.state === "error" ? 0 : 1); break;
    case "changePassword": case "trigger_crash_dump": case "restore": case "os-resetNetwork": case "injectNetworkInfo": break;
    case "forceDelete": servers.splice(servers.indexOf(s), 1); break;
    default: return fail(400, `mock: action ${action} is not supported`);
  }
  return accepted(undefined);
}

let migSeq = 400;
function migration(s, dest, type, status = "completed", age = 0) {
  return {
    id: ++migSeq, uuid: uuid(`mig:${migSeq}`), instance_uuid: s.id, migration_type: type, status, source_compute: s["OS-EXT-SRV-ATTR:host"], dest_compute: dest, source_node: `${s["OS-EXT-SRV-ATTR:host"]}.hanoi.example.com`,
    dest_node: `${dest}.hanoi.example.com`, dest_host: hostOf(dest)?.ip ?? null, old_instance_type_id: 3, new_instance_type_id: 3, project_id: s.tenant_id, user_id: s.user_id,
    created_at: iso(age).replace("Z", ".000000"), updated_at: iso(age).replace("Z", ".000000"), memory_total_bytes: null, memory_processed_bytes: null, memory_remaining_bytes: null, disk_total_bytes: null, disk_processed_bytes: null, disk_remaining_bytes: null,
  };
}
const SV = (name) => servers.find((s) => s.name === name);
export const migrations = [
  migration(SV("db-02"), "hn-cmp-08", "live-migration", "completed", 6 * 24 * 60),
  migration(SV("k8s-worker-02"), "hn-cmp-05", "migration", "confirmed", 3 * 24 * 60),
  migration(SV("notebook-erin"), "hn-cmp-02", "live-migration", "error", 90),
];
migrations[0].source_compute = "hn-cmp-07";
migrations[2].source_compute = "hn-cmp-06";

const instanceActions = (s) => {
  const base = [{ action: "create", request_id: `req-${uuid(`req:create:${s.id}`)}`, user_id: s.user_id, project_id: s.tenant_id, start_time: s.created.replace("Z", ".000000"), updated_at: s.created.replace("Z", ".000000"), message: s.status === "ERROR" ? "Error" : null, instance_uuid: s.id }];
  if (s.status === "SHUTOFF") base.unshift({ ...base[0], action: "stop", request_id: `req-${uuid(`req:stop:${s.id}`)}`, start_time: iso(40 * 24 * 60).replace("Z", ".000000"), message: null });
  if (s.locked) base.unshift({ ...base[0], action: "lock", request_id: `req-${uuid(`req:lock:${s.id}`)}`, start_time: iso(5 * 24 * 60).replace("Z", ".000000"), message: null });
  if (s.name === "db-02") base.unshift({ ...base[0], action: "live-migration", request_id: `req-${uuid(`req:lm:${s.id}`)}`, start_time: iso(6 * 24 * 60).replace("Z", ".000000"), message: null, user_id: U.admin });
  return base;
};

// ------------------------------------------------------------------ hypervisors / services
const hostVms = (h) => servers.filter((s) => s["OS-EXT-SRV-ATTR:host"] === h);
const used = (h) => hostVms(h).reduce((a, s) => ({ vcpus: a.vcpus + s.flavor.vcpus, ram: a.ram + s.flavor.ram, disk: a.disk + (s.flavor.disk || 0) }), { vcpus: 0, ram: 0, disk: 0 });
function hypervisor(c, detail = true) {
  const st = hostState[c.host] ?? { status: "enabled", state: "up", disabled_reason: null };
  const base = { id: hvId(c.host), hypervisor_hostname: `${c.host}.hanoi.example.com`, state: st.state, status: st.status };
  if (!detail) return base;
  const u = used(c.host);
  return {
    ...base, hypervisor_type: "QEMU", hypervisor_version: 8002002, host_ip: c.ip, service: { id: uuid(`svc:nova-compute:${c.host}`), host: c.host, disabled_reason: st.disabled_reason },
    uptime: ` 10:42:01 up 41 days,  3:12,  0 users,  load average: 1.${u.vcpus % 9}0, 1.21, 1.18`,
    // < 2.88 fields, kept for older pages.
    vcpus: c.cpus, vcpus_used: u.vcpus, memory_mb: c.ramGiB * 1024, memory_mb_used: u.ram + 8192, local_gb: c.diskGiB, local_gb_used: u.disk, running_vms: hostVms(c.host).length,
    servers: hostVms(c.host).map((s) => ({ uuid: s.id, name: s["OS-EXT-SRV-ATTR:instance_name"] })),
  };
}
const computeServices = [
  ...controllers.flatMap((h) => ["nova-scheduler", "nova-conductor"].map((b) => ({ binary: b, host: h, zone: "internal" }))),
  ...computeHosts.map((c) => ({ binary: "nova-compute", host: c.host, zone: c.az })),
].map((s) => {
  const st = s.binary === "nova-compute" ? hostState[s.host] : null;
  return { id: uuid(`svc:${s.binary}:${s.host}`), ...s, status: st?.status ?? "enabled", state: st?.state ?? "up", updated_at: iso(st?.state === "down" ? 95 : 0.2).replace("Z", ".000000"), disabled_reason: st?.disabled_reason ?? null, forced_down: false };
});

export const aggregates = [
  { id: 1, uuid: uuid("agg:ssd"), name: "ssd-hosts", availability_zone: "az-ssd", hosts: ["hn-cmp-07", "hn-cmp-08"], metadata: { ssd: "true", availability_zone: "az-ssd" }, created_at: isoMicro(300 * 24 * 60), updated_at: null, deleted: false, deleted_at: null },
  { id: 2, uuid: uuid("agg:gpu"), name: "gpu-a100", availability_zone: null, hosts: ["hn-gpu-01"], metadata: { gpu: "a100", filter_tenant_id: projects.find((p) => p.name === "ml-research").id }, created_at: isoMicro(200 * 24 * 60), updated_at: null, deleted: false, deleted_at: null },
  { id: 3, uuid: uuid("agg:pinned"), name: "cpu-pinned", availability_zone: null, hosts: ["hn-cmp-07", "hn-cmp-08"], metadata: { pinned: "true" }, created_at: isoMicro(200 * 24 * 60), updated_at: null, deleted: false, deleted_at: null },
  { id: 4, uuid: uuid("agg:maint"), name: "maintenance-2026-12", availability_zone: null, hosts: ["hn-cmp-05"], metadata: { note: "RAM replacement" }, created_at: isoMicro(3 * 24 * 60), updated_at: null, deleted: false, deleted_at: null },
];

// ------------------------------------------------------------------ quotas
export const computeQuotas = {};
const defaultCompute = { instances: 20, cores: 40, ram: 102400, key_pairs: 100, metadata_items: 128, server_groups: 10, server_group_members: 10, injected_files: 5, injected_file_content_bytes: 10240, injected_file_path_bytes: 255 };
const quotaOf = (pid) => (computeQuotas[pid] ??= { ...defaultCompute, ...(pid === projects.find((p) => p.name === "web-platform").id ? { instances: 30, cores: 80, ram: 204800 } : {}), ...(pid === projects.find((p) => p.name === "ml-research").id ? { cores: 128, ram: 524288 } : {}) });
const usageOf = (pid) => {
  const vms = servers.filter((s) => s.tenant_id === pid);
  return { instances: vms.length, cores: vms.reduce((a, s) => a + s.flavor.vcpus, 0), ram: vms.reduce((a, s) => a + s.flavor.ram, 0), key_pairs: keypairs.length, server_groups: serverGroups.filter((g) => g.project_id === pid).length };
};

// ------------------------------------------------------------------ placement
const rps = computeHosts.map((c) => ({ uuid: hvId(c.host), name: `${c.host}.hanoi.example.com`, generation: 40, parent_provider_uuid: null, root_provider_uuid: hvId(c.host), links: [] }));
const gpuChild = { uuid: uuid("rp:hn-gpu-01:pgpu"), name: "hn-gpu-01.hanoi.example.com_pci_0000_3b_00_0", generation: 3, parent_provider_uuid: hvId("hn-gpu-01"), root_provider_uuid: hvId("hn-gpu-01"), links: [] };
rps.push(gpuChild);
const inventories = (rp) => {
  if (rp.uuid === gpuChild.uuid) return { VGPU: { total: 4, reserved: 0, min_unit: 1, max_unit: 1, step_size: 1, allocation_ratio: 1.0 } };
  const c = computeHosts.find((h) => hvId(h.host) === rp.uuid);
  return {
    VCPU: { total: c.cpus, reserved: 4, min_unit: 1, max_unit: c.cpus, step_size: 1, allocation_ratio: 4.0 },
    MEMORY_MB: { total: c.ramGiB * 1024, reserved: 16384, min_unit: 1, max_unit: c.ramGiB * 1024, step_size: 1, allocation_ratio: 1.0 },
    DISK_GB: { total: c.diskGiB, reserved: 100, min_unit: 1, max_unit: c.diskGiB, step_size: 1, allocation_ratio: 1.0 },
  };
};
const usages = (rp) => {
  if (rp.uuid === gpuChild.uuid) return { VGPU: servers.filter((s) => s.flavor.extra_specs?.["resources:VGPU"]).length };
  const c = computeHosts.find((h) => hvId(h.host) === rp.uuid);
  const u = used(c.host);
  return { VCPU: u.vcpus, MEMORY_MB: u.ram, DISK_GB: u.disk };
};
const traits = (rp) => (rp.uuid === gpuChild.uuid ? ["CUSTOM_NVIDIA_A100"] : ["HW_CPU_X86_AVX2", "HW_CPU_X86_AVX512F", "COMPUTE_NET_ATTACH_INTERFACE", "COMPUTE_VOLUME_MULTI_ATTACH", "COMPUTE_IMAGE_TYPE_QCOW2", "COMPUTE_IMAGE_TYPE_RAW", ...(computeHosts.find((h) => hvId(h.host) === rp.uuid)?.az === "az-ssd" ? ["CUSTOM_SSD"] : [])]);

export default (r) => {
  // ------------------------------------------------------------------ servers
  r.get(`${C}/servers/detail`, ({ query: q }) => ({ servers: serverList(q) }));
  r.get(`${C}/servers`, ({ query: q }) => ({ servers: serverList(q).map((s) => ({ id: s.id, name: s.name, links: [] })) }));
  r.get(`${C}/servers/:id`, ({ params }) => {
    const s = find(params.id);
    return s ? { server: view(s) } : notFound("Instance", params.id);
  });
  r.put(`${C}/servers/:id`, ({ params, body }) => {
    const s = find(params.id);
    if (!s) return notFound("Instance", params.id);
    for (const k of ["name", "description"]) if (body?.server?.[k] !== undefined) s[k] = body.server[k];
    s.updated = iso(0);
    return { server: view(s) };
  });
  const delServer = ({ params }) => {
    const s = find(params.id);
    if (!s) return notFound("Instance", params.id);
    if (s.locked && !isAdmin()) return fail(409, `Instance ${s.id} is locked`);
    servers.splice(servers.indexOf(s), 1);
    for (const v of volumes) v.attachments = v.attachments.filter((a) => a.server_id !== s.id);
    for (const v of volumes.filter((x) => x.attachments.length === 0 && x.status === "in-use")) v.status = "available";
    for (let i = ports.length - 1; i >= 0; i--) if (ports[i].device_id === s.id && ports[i].device_owner.startsWith("compute:")) ports.splice(i, 1);
    for (const f of floatingIps) if (f.port_id && !ports.some((p) => p.id === f.port_id)) Object.assign(f, { port_id: null, fixed_ip_address: null, status: "DOWN", port_details: null });
    return { __status: 204, body: undefined };
  };
  r.del(`${C}/servers/:id`, delServer);
  r.del("/compute/servers/:id", delServer);
  r.post(`${C}/servers/:id/action`, ({ params, body }) => {
    const s = find(params.id);
    return s ? serverAction(s, body) : notFound("Instance", params.id);
  });
  r.post(`${C}/servers/:id/remote-consoles`, ({ params, body }) => ({ remote_console: { protocol: body?.remote_console?.protocol ?? "vnc", type: body?.remote_console?.type ?? "novnc", url: `https://nova.hanoi.example.com:6080/vnc_auto.html?path=%3Ftoken%3D${uuid(`vnc:${params.id}`)}` } }));
  r.get(`${C}/servers/:id/os-instance-actions`, ({ params }) => {
    const s = find(params.id);
    return s ? { instanceActions: instanceActions(s) } : notFound("Instance", params.id);
  });
  r.get(`${C}/servers/:id/os-instance-actions/:req`, ({ params }) => {
    const s = find(params.id);
    const a = s && instanceActions(s).find((x) => x.request_id === params.req);
    if (!a) return notFound("Action", params.req);
    const ok = a.message === null;
    return { instanceAction: { ...a, events: [{ event: `compute_${a.action === "create" ? "build_and_run_instance" : a.action.replace("-", "_") + "_instance"}`, start_time: a.start_time, finish_time: a.start_time, result: ok ? "Success" : "Error", host: s["OS-EXT-SRV-ATTR:host"], hostId: s.hostId, traceback: ok ? null : s.fault?.details ?? null, details: ok ? null : s.fault?.message ?? null }] } };
  });
  r.get(`${C}/servers/:id/migrations`, ({ params }) => ({ migrations: migrations.filter((m) => m.instance_uuid === params.id && m.status === "running") }));
  r.del(`${C}/servers/:id/migrations/:mid`, () => accepted(undefined));
  r.post(`${C}/servers/:id/migrations/:mid/action`, () => accepted(undefined));
  r.get(`${C}/servers/:id/os-interface`, ({ params }) => ({
    interfaceAttachments: ports.filter((p) => p.device_id === params.id && p.device_owner.startsWith("compute:")).map((p) => ({ port_id: p.id, net_id: p.network_id, mac_addr: p.mac_address, port_state: p.status, fixed_ips: p.fixed_ips, tag: null })),
  }));
  r.post(`${C}/servers/:id/os-interface`, ({ params, body }) => {
    const s = find(params.id);
    if (!s) return notFound("Instance", params.id);
    const a = body?.interfaceAttachment ?? {};
    let p = a.port_id && ports.find((x) => x.id === a.port_id);
    if (!p) {
      const n = networks.find((x) => x.id === a.net_id);
      if (!n) return fail(400, "Network not found");
      const sn = subnets.find((x) => x.network_id === n.id && x.ip_version === 4);
      const ip = a.fixed_ips?.[0]?.ip_address ?? (sn ? sn.cidr.replace(/\.0\/\d+$/, `.${100 + ports.length % 100}`) : null);
      p = { ...ports.find((x) => x.device_owner?.startsWith("compute:")), id: newId("port"), name: "", network_id: n.id, mac_address: mac(newId("mac")), fixed_ips: sn ? [{ subnet_id: sn.id, ip_address: ip }] : [], project_id: s.tenant_id, tenant_id: s.tenant_id, security_groups: [], description: "", dns_assignment: [], dns_name: "" };
      ports.push(p);
    }
    Object.assign(p, { device_id: s.id, device_owner: `compute:${s["OS-EXT-AZ:availability_zone"]}`, status: "ACTIVE", "binding:host_id": s["OS-EXT-SRV-ATTR:host"] ?? "" });
    const n = networks.find((x) => x.id === p.network_id);
    s.addresses[n.name] = [...(s.addresses[n.name] ?? []), ...p.fixed_ips.map((f) => ({ addr: f.ip_address, version: f.ip_address.includes(":") ? 6 : 4, "OS-EXT-IPS:type": "fixed", "OS-EXT-IPS-MAC:mac_addr": p.mac_address }))];
    return { interfaceAttachment: { port_id: p.id, net_id: p.network_id, mac_addr: p.mac_address, port_state: "ACTIVE", fixed_ips: p.fixed_ips } };
  });
  r.del(`${C}/servers/:id/os-interface/:pid`, ({ params }) => {
    const s = find(params.id);
    const p = ports.find((x) => x.id === params.pid);
    if (!s || !p) return notFound("Port", params.pid);
    const n = networks.find((x) => x.id === p.network_id);
    if (s.addresses[n.name]) {
      s.addresses[n.name] = s.addresses[n.name].filter((a) => a["OS-EXT-IPS-MAC:mac_addr"] !== p.mac_address);
      if (!s.addresses[n.name].length) delete s.addresses[n.name];
    }
    ports.splice(ports.indexOf(p), 1);
    return accepted(undefined);
  });
  r.get(`${C}/servers/:id/os-volume_attachments`, ({ params }) => ({
    volumeAttachments: volumes.flatMap((v) => v.attachments.filter((a) => a.server_id === params.id).map((a) => ({ id: v.id, volumeId: v.id, serverId: params.id, device: a.device, tag: null, delete_on_termination: false, attachment_id: a.attachment_id }))),
  }));
  r.post(`${C}/servers/:id/os-volume_attachments`, ({ params, body }) => {
    const s = find(params.id);
    const v = volumes.find((x) => x.id === body?.volumeAttachment?.volumeId);
    if (!s || !v) return notFound("Volume", body?.volumeAttachment?.volumeId);
    if (v.attachments.length && !v.multiattach) return fail(400, `Invalid volume: volume ${v.id} status must be available or downloading`);
    const used = volumes.flatMap((x) => x.attachments.filter((a) => a.server_id === s.id).map((a) => a.device));
    const device = body.volumeAttachment.device ?? `/dev/vd${"bcdefghij".split("").find((l) => !used.includes(`/dev/vd${l}`))}`;
    v.attachments.push({ id: v.id, attachment_id: newId("attach"), volume_id: v.id, server_id: s.id, host_name: s["OS-EXT-SRV-ATTR:host"], device, attached_at: isoMicro(0) });
    v.status = "in-use";
    return { volumeAttachment: { id: v.id, volumeId: v.id, serverId: s.id, device } };
  });
  r.del(`${C}/servers/:id/os-volume_attachments/:vid`, ({ params }) => {
    const v = volumes.find((x) => x.id === params.vid);
    if (!v) return notFound("Volume", params.vid);
    v.attachments = v.attachments.filter((a) => a.server_id !== params.id);
    if (!v.attachments.length) v.status = "available";
    return accepted(undefined);
  });
  r.get(`${C}/servers/:id/metadata`, ({ params }) => ({ metadata: find(params.id)?.metadata ?? {} }));
  r.put(`${C}/servers/:id/metadata`, ({ params, body }) => {
    const s = find(params.id);
    if (!s) return notFound("Instance", params.id);
    s.metadata = body?.metadata ?? {};
    return { metadata: s.metadata };
  });
  r.post(`${C}/servers/:id/metadata`, ({ params, body }) => {
    const s = find(params.id);
    if (!s) return notFound("Instance", params.id);
    Object.assign(s.metadata, body?.metadata ?? {});
    return { metadata: s.metadata };
  });
  r.get(`${C}/servers/:id/tags`, ({ params }) => ({ tags: find(params.id)?.tags ?? [] }));
  r.put(`${C}/servers/:id/tags`, ({ params, body }) => {
    const s = find(params.id);
    if (!s) return notFound("Instance", params.id);
    s.tags = body?.tags ?? [];
    return { tags: s.tags };
  });
  r.get(`${C}/servers/:id/os-security-groups`, ({ params }) => {
    const s = find(params.id);
    return { security_groups: (s?.security_groups ?? []).map((g) => securityGroups.find((x) => x.name === g.name && x.project_id === s.tenant_id)).filter(Boolean).map((g) => ({ id: g.id, name: g.name, description: g.description, tenant_id: g.project_id, rules: [] })) };
  });
  r.get(`${C}/servers/:id/diagnostics`, ({ params }) => {
    const s = find(params.id);
    if (!s) return notFound("Instance", params.id);
    return { state: s["OS-EXT-STS:vm_state"] === "active" ? "running" : "shutdown", driver: "libvirt", hypervisor: "kvm", hypervisor_os: "ubuntu", uptime: 3_500_000, config_drive: false, num_cpus: s.flavor.vcpus, num_nics: 1, num_disks: 1, memory_details: { maximum: s.flavor.ram, used: Math.round(s.flavor.ram * 0.62) }, cpu_details: [], nic_details: [], disk_details: [] };
  });

  // Rassvet's launch: one server per `count`, ports on the chosen networks.
  r.post("/compute/launch", ({ body: b }) => {
    const f = flavors.find((x) => x.id === b.flavor_id);
    if (!f) return fail(400, "Flavor not found");
    const created = [];
    const count = Math.max(1, Number(b.count) || 1);
    for (let i = 0; i < count; i++) {
      const name = count > 1 ? `${b.name}-${i + 1}` : b.name;
      const id = newId("server");
      const addresses = {};
      const nics = [...(b.nics ?? []), ...(b.networks ?? []).map((n) => ({ network_id: n }))];
      for (const nic of nics) {
        const n = networks.find((x) => x.id === (nic.network_id ?? ports.find((p) => p.id === nic.port_id)?.network_id));
        if (!n) continue;
        const sn = subnets.find((x) => x.network_id === n.id && x.ip_version === 4);
        const ip = nic.fixed_ip ?? (sn ? sn.cidr.replace(/\.0\/\d+$/, `.${150 + ((servers.length + i) % 90)}`) : null);
        const p = { ...ports.find((x) => x.device_owner?.startsWith("compute:")), id: nic.port_id ?? newId("port"), name: "", network_id: n.id, mac_address: mac(newId("mac")), device_id: id, device_owner: `compute:${b.availability_zone || "nova"}`, fixed_ips: sn ? [{ subnet_id: sn.id, ip_address: ip }] : [], project_id: state.project, tenant_id: state.project, security_groups: [], status: "BUILD", dns_assignment: [], dns_name: "", description: "" };
        if (!nic.port_id) ports.push(p);
        addresses[n.name] = p.fixed_ips.map((x) => ({ addr: x.ip_address, version: 4, "OS-EXT-IPS:type": "fixed", "OS-EXT-IPS-MAC:mac_addr": p.mac_address }));
      }
      const s = {
        ...servers[0], id, name, description: b.description ?? null, status: "BUILD", tenant_id: state.project, user_id: me().id, created: iso(0), updated: iso(0), locked: false, locked_reason: null,
        key_name: b.key_name ?? null, metadata: b.metadata ?? {}, tags: [], flavor: { original_name: f.name, vcpus: f.vcpus, ram: f.ram, disk: f.disk, ephemeral: 0, swap: 0, extra_specs: f.extra_specs },
        image: b.boot_from_volume || b.source !== "image" ? "" : { id: b.source_id }, addresses, security_groups: (b.security_groups?.length ? b.security_groups : ["default"]).map((x) => ({ name: securityGroups.find((g) => g.id === x)?.name ?? x })),
        "os-extended-volumes:volumes_attached": [], "OS-EXT-AZ:availability_zone": b.availability_zone || "nova", "OS-EXT-STS:vm_state": "building", "OS-EXT-STS:power_state": 0, "OS-EXT-STS:task_state": "spawning",
        "OS-EXT-SRV-ATTR:host": "hn-cmp-02", "OS-EXT-SRV-ATTR:hypervisor_hostname": "hn-cmp-02.hanoi.example.com", "OS-EXT-SRV-ATTR:hostname": name, "OS-EXT-SRV-ATTR:instance_name": `instance-${(0x400 + servers.length).toString(16).padStart(8, "0")}`,
        "OS-EXT-SRV-ATTR:user_data": b.user_data ? Buffer.from(b.user_data).toString("base64") : null, server_groups: b.server_group ? [b.server_group] : [], fault: undefined,
      };
      servers.push(s);
      created.push(s);
      // Ready after a few seconds, as a real build.
      setTimeout(() => Object.assign(s, { status: "ACTIVE", "OS-EXT-STS:vm_state": "active", "OS-EXT-STS:power_state": 1, "OS-EXT-STS:task_state": null, "OS-SRV-USG:launched_at": iso(0).replace("Z", ".000000") }), 6000);
      for (const p of ports.filter((x) => x.device_id === id)) setTimeout(() => (p.status = "ACTIVE"), 6000);
    }
    return { __status: 202, body: count > 1 ? { reservation_id: `r-${uuid(`res:${Date.now()}`).slice(0, 8)}` } : { server: { id: created[0].id, links: [], adminPass: "mock-admin-pass", security_groups: created[0].security_groups, "OS-DCF:diskConfig": "MANUAL" } } };
  });

  // ------------------------------------------------------------------ flavors
  const flavorVisible = (f) => f["os-flavor-access:is_public"] || isAdmin() || (flavorAccess[f.id] ?? []).includes(state.project);
  const flavorList = ({ query: q }) => {
    let rows = flavors.filter(flavorVisible);
    const pub = q.get("is_public");
    if (pub === "false" && isAdmin()) rows = rows.filter((f) => !f["os-flavor-access:is_public"]);
    else if (pub !== "none" && pub !== "None" && !isAdmin()) rows = rows.filter((f) => f["os-flavor-access:is_public"] || (flavorAccess[f.id] ?? []).includes(state.project));
    const minRam = Number(q.get("minRam") ?? 0), minDisk = Number(q.get("minDisk") ?? 0);
    rows = rows.filter((f) => f.ram >= minRam && f.disk >= minDisk);
    return { flavors: page(rows, q) };
  };
  r.get(`${C}/flavors/detail`, flavorList);
  r.get(`${C}/flavors`, (ctx) => ({ flavors: flavorList(ctx).flavors.map((f) => ({ id: f.id, name: f.name, description: f.description, links: [] })) }));
  r.get(`${C}/flavors/:id`, ({ params }) => {
    const f = flavors.find((x) => x.id === params.id);
    return f ? { flavor: f } : notFound("Flavor", params.id);
  });
  r.post(`${C}/flavors`, ({ body }) => {
    const b = body?.flavor ?? {};
    if (flavors.some((f) => f.name === b.name)) return fail(409, `Flavor with name ${b.name} already exists.`);
    const f = { id: b.id && b.id !== "auto" ? b.id : newId("flavor"), name: b.name, vcpus: Number(b.vcpus), ram: Number(b.ram), disk: Number(b.disk ?? 0), swap: b.swap || "", "OS-FLV-EXT-DATA:ephemeral": Number(b["OS-FLV-EXT-DATA:ephemeral"] ?? 0), "OS-FLV-DISABLED:disabled": false, "os-flavor-access:is_public": b["os-flavor-access:is_public"] ?? true, rxtx_factor: Number(b.rxtx_factor ?? 1), description: b.description ?? null, extra_specs: {} };
    flavors.push(f);
    return { flavor: f };
  });
  r.put(`${C}/flavors/:id`, ({ params, body }) => {
    const f = flavors.find((x) => x.id === params.id);
    if (!f) return notFound("Flavor", params.id);
    f.description = body?.flavor?.description ?? f.description;
    return { flavor: f };
  });
  r.del(`${C}/flavors/:id`, ({ params }) => {
    const i = flavors.findIndex((x) => x.id === params.id);
    if (i < 0) return notFound("Flavor", params.id);
    flavors.splice(i, 1);
    return accepted(undefined);
  });
  r.get(`${C}/flavors/:id/os-extra_specs`, ({ params }) => ({ extra_specs: flavors.find((x) => x.id === params.id)?.extra_specs ?? {} }));
  r.post(`${C}/flavors/:id/os-extra_specs`, ({ params, body }) => {
    const f = flavors.find((x) => x.id === params.id);
    if (!f) return notFound("Flavor", params.id);
    Object.assign(f.extra_specs, body?.extra_specs ?? {});
    return { extra_specs: f.extra_specs };
  });
  r.del(`${C}/flavors/:id/os-extra_specs/:key`, ({ params }) => {
    const f = flavors.find((x) => x.id === params.id);
    if (f) delete f.extra_specs[params.key];
  });
  const access = (id) => ({ flavor_access: (flavorAccess[id] ?? []).map((t) => ({ flavor_id: id, tenant_id: t })) });
  r.get(`${C}/flavors/:id/os-flavor-access`, ({ params }) => {
    const f = flavors.find((x) => x.id === params.id);
    if (!f) return notFound("Flavor", params.id);
    if (f["os-flavor-access:is_public"]) return fail(404, "Access list not available for public flavors.");
    return access(params.id);
  });
  r.post(`${C}/flavors/:id/action`, ({ params, body }) => {
    const list = (flavorAccess[params.id] ??= []);
    if (body?.addTenantAccess) list.push(body.addTenantAccess.tenant);
    if (body?.removeTenantAccess) flavorAccess[params.id] = list.filter((t) => t !== body.removeTenantAccess.tenant);
    return access(params.id);
  });

  // ------------------------------------------------------------------ key pairs
  const myKeys = () => keypairs.filter((k) => k.user === me().name);
  const kp = (k) => ({ name: k.name, public_key: k.public_key, fingerprint: k.fingerprint, type: k.type, user_id: U[k.user], created_at: k.created_at, id: 0, deleted: false, deleted_at: null, updated_at: null });
  r.get(`${C}/os-keypairs`, ({ query: q }) => ({ keypairs: (q.get("user_id") && isAdmin() ? keypairs.filter((k) => U[k.user] === q.get("user_id")) : myKeys()).map((k) => ({ keypair: { name: k.name, public_key: k.public_key, fingerprint: k.fingerprint, type: k.type } })) }));
  r.get(`${C}/os-keypairs/:name`, ({ params }) => {
    const k = myKeys().find((x) => x.name === params.name);
    return k ? { keypair: kp(k) } : notFound("Keypair", params.name);
  });
  const addKey = (name, publicKey, type = "ssh") => {
    if (myKeys().some((k) => k.name === name)) return fail(409, `Key pair '${name}' already exists.`);
    const k = { name, user: me().name, type, public_key: publicKey, fingerprint: uuid(`fp:${name}:${publicKey}`).replace(/-/g, "").slice(0, 32).match(/../g).join(":"), created_at: isoMicro(0) };
    keypairs.push(k);
    return k;
  };
  r.post(`${C}/os-keypairs`, ({ body }) => {
    const b = body?.keypair ?? {};
    const k = addKey(b.name, b.public_key ?? "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIMockGeneratedKey mock@rassvet", b.type);
    return k.__status ? k : { keypair: { ...kp(k), ...(b.public_key ? {} : { private_key: "-----BEGIN OPENSSH PRIVATE KEY-----\nmock\n-----END OPENSSH PRIVATE KEY-----\n" }) } };
  });
  r.post("/compute/keypairs", ({ body }) => {
    const k = addKey(body?.name, `ssh-${body?.algorithm === "rsa" ? "rsa AAAAB3NzaC1yc2EAAAADAQABAAABAQMock" : "ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIMock"} ${body?.name}@rassvet`);
    if (k.__status) return k;
    return { __status: 201, body: { keypair: kp(k), private_key: "-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtzc2gtZW\nmock-private-key-for-the-screenshots\n-----END OPENSSH PRIVATE KEY-----\n", fingerprint: k.fingerprint } };
  });
  r.del(`${C}/os-keypairs/:name`, ({ params }) => {
    const i = keypairs.findIndex((k) => k.name === params.name && k.user === me().name);
    if (i < 0) return notFound("Keypair", params.name);
    keypairs.splice(i, 1);
    return accepted(undefined);
  });

  // ------------------------------------------------------------------ server groups
  crud(r, `${C}/os-server-groups`, {
    items: serverGroups, key: "server_groups", one: "server_group", what: "Server group",
    make: (b) => ({ id: newId("sgroup"), name: b.name, policy: b.policy ?? b.policies?.[0], rules: b.rules ?? {}, members: [], project_id: state.project, user_id: me().id }),
  });

  // ------------------------------------------------------------------ limits, quotas, usage
  r.get(`${C}/limits`, ({ query: q }) => {
    const pid = (isAdmin() && q.get("tenant_id")) || state.project;
    const l = quotaOf(pid), u = usageOf(pid);
    return { limits: { rate: [], absolute: {
      maxTotalInstances: l.instances, totalInstancesUsed: u.instances, maxTotalCores: l.cores, totalCoresUsed: u.cores, maxTotalRAMSize: l.ram, totalRAMUsed: u.ram,
      maxServerMeta: l.metadata_items, maxTotalKeypairs: l.key_pairs, maxServerGroups: l.server_groups, maxServerGroupMembers: l.server_group_members, totalServerGroupsUsed: u.server_groups,
      maxPersonality: 5, maxPersonalitySize: 10240, maxImageMeta: 128, maxSecurityGroups: -1, maxSecurityGroupRules: -1, maxTotalFloatingIps: -1, totalFloatingIpsUsed: 0, totalSecurityGroupsUsed: 0,
    } } };
  });
  r.get(`${C}/os-quota-sets/:pid`, ({ params }) => ({ quota_set: { id: params.pid, ...quotaOf(params.pid) } }));
  r.get(`${C}/os-quota-sets/:pid/defaults`, ({ params }) => ({ quota_set: { id: params.pid, ...defaultCompute } }));
  r.get(`${C}/os-quota-sets/:pid/detail`, ({ params }) => {
    const l = quotaOf(params.pid), u = usageOf(params.pid);
    return { quota_set: { id: params.pid, ...Object.fromEntries(Object.entries(l).map(([k, v]) => [k, { limit: v, in_use: u[k] ?? 0, reserved: 0 }])) } };
  });
  r.put(`${C}/os-quota-sets/:pid`, ({ params, body }) => {
    Object.assign(quotaOf(params.pid), Object.fromEntries(Object.entries(body?.quota_set ?? {}).filter(([k]) => k !== "force").map(([k, v]) => [k, Number(v)])));
    return { quota_set: quotaOf(params.pid) };
  });
  r.del(`${C}/os-quota-sets/:pid`, ({ params }) => {
    delete computeQuotas[params.pid];
    return accepted(undefined);
  });
  r.get(`${C}/os-quota-class-sets/:id`, () => ({ quota_class_set: { id: "default", ...defaultCompute } }));
  const usageFor = (pid, q) => {
    const start = q.get("start") ?? iso(30 * 24 * 60);
    const end = q.get("end") ?? iso(0);
    const hours = Math.max(1, (Date.parse(end + (end.endsWith("Z") ? "" : "Z")) - Date.parse(start + (start.endsWith("Z") ? "" : "Z"))) / 3_600_000);
    const vms = servers.filter((s) => s.tenant_id === pid);
    const server_usages = vms.map((s) => {
      const h = s.status === "ACTIVE" ? hours : hours * 0.4;
      return { instance_id: s.id, name: s.name, hours: h, memory_mb: s.flavor.ram, local_gb: s.flavor.disk, vcpus: s.flavor.vcpus, flavor: s.flavor.original_name, started_at: s.created.replace("Z", ".000000"), ended_at: null, state: s["OS-EXT-STS:vm_state"], uptime: Math.round(h * 3600), tenant_id: pid };
    });
    const sum = (f) => server_usages.reduce((a, u) => a + f(u), 0);
    return { tenant_id: pid, start, stop: end, total_hours: sum((u) => u.hours), total_vcpus_usage: sum((u) => u.hours * u.vcpus), total_memory_mb_usage: sum((u) => u.hours * u.memory_mb), total_local_gb_usage: sum((u) => u.hours * u.local_gb), server_usages };
  };
  r.get(`${C}/os-simple-tenant-usage`, ({ query: q }) => {
    if (!isAdmin()) return fail(403, "Policy doesn't allow os_compute_api:os-simple-tenant-usage:list to be performed.");
    const pids = [...new Set(servers.map((s) => s.tenant_id))];
    return { tenant_usages: pids.map((p) => { const u = usageFor(p, q); return q.get("detailed") === "1" ? u : { ...u, server_usages: undefined }; }) };
  });
  r.get(`${C}/os-simple-tenant-usage/:pid`, ({ params, query: q }) => ({ tenant_usage: usageFor(params.pid, q) }));

  // ------------------------------------------------------------------ admin
  r.get(`${C}/os-availability-zone`, () => ({ availabilityZoneInfo: azs.map((z) => ({ zoneName: z, zoneState: { available: true }, hosts: null })) }));
  r.get(`${C}/os-availability-zone/detail`, () => ({
    availabilityZoneInfo: [
      { zoneName: "internal", zoneState: { available: true }, hosts: Object.fromEntries(controllers.map((h) => [h, { "nova-scheduler": { available: true, active: true, updated_at: iso(0.2) }, "nova-conductor": { available: true, active: true, updated_at: iso(0.2) } }])) },
      ...azs.map((z) => ({ zoneName: z, zoneState: { available: true }, hosts: Object.fromEntries(computeHosts.filter((c) => c.az === z).map((c) => [c.host, { "nova-compute": { available: hostState[c.host]?.state !== "down", active: hostState[c.host]?.status !== "disabled", updated_at: iso(hostState[c.host]?.state === "down" ? 95 : 0.2) } }])) })),
    ],
  }));
  r.get(`${C}/os-hypervisors`, ({ query: q }) => {
    const pat = q.get("hypervisor_hostname_pattern");
    return { hypervisors: computeHosts.filter((c) => !pat || `${c.host}.hanoi.example.com`.includes(pat)).map((c) => hypervisor(c, false)) };
  });
  r.get(`${C}/os-hypervisors/detail`, ({ query: q }) => {
    const pat = q.get("hypervisor_hostname_pattern");
    return { hypervisors: computeHosts.filter((c) => !pat || `${c.host}.hanoi.example.com`.includes(pat)).map((c) => hypervisor(c)) };
  });
  r.get(`${C}/os-hypervisors/statistics`, () => {
    const all = computeHosts.map((c) => hypervisor(c));
    const s = (k) => all.reduce((a, h) => a + h[k], 0);
    return { hypervisor_statistics: { count: all.length, vcpus: s("vcpus"), vcpus_used: s("vcpus_used"), memory_mb: s("memory_mb"), memory_mb_used: s("memory_mb_used"), local_gb: s("local_gb"), local_gb_used: s("local_gb_used"), running_vms: s("running_vms") } };
  });
  r.get(`${C}/os-hypervisors/:id`, ({ params }) => {
    const c = computeHosts.find((x) => hvId(x.host) === params.id);
    return c ? { hypervisor: hypervisor(c) } : notFound("Hypervisor", params.id);
  });
  r.get(`${C}/os-hypervisors/:id/uptime`, ({ params }) => {
    const c = computeHosts.find((x) => hvId(x.host) === params.id);
    return c ? { hypervisor: hypervisor(c) } : notFound("Hypervisor", params.id);
  });
  r.get(`${C}/os-services`, ({ query: q }) => ({ services: filter(computeServices, q) }));
  r.put(`${C}/os-services/:id`, ({ params, body }) => {
    const s = computeServices.find((x) => x.id === params.id);
    if (!s) return notFound("Service", params.id);
    Object.assign(s, body ?? {});
    if (s.status === "enabled") s.disabled_reason = null;
    if (s.binary === "nova-compute") hostState[s.host] = { ...(hostState[s.host] ?? { state: "up" }), status: s.status, disabled_reason: s.disabled_reason };
    return { service: s };
  });
  r.del(`${C}/os-services/:id`, ({ params }) => {
    const i = computeServices.findIndex((x) => x.id === params.id);
    if (i < 0) return notFound("Service", params.id);
    computeServices.splice(i, 1);
  });
  r.get(`${C}/os-aggregates`, () => ({ aggregates }));
  r.post(`${C}/os-aggregates`, ({ body }) => {
    const b = body?.aggregate ?? {};
    const a = { id: Math.max(...aggregates.map((x) => x.id), 0) + 1, uuid: newId("agg"), name: b.name, availability_zone: b.availability_zone ?? null, hosts: [], metadata: b.availability_zone ? { availability_zone: b.availability_zone } : {}, created_at: isoMicro(0), updated_at: null, deleted: false, deleted_at: null };
    aggregates.push(a);
    return { aggregate: a };
  });
  const agg = (id) => aggregates.find((a) => String(a.id) === id);
  r.get(`${C}/os-aggregates/:id`, ({ params }) => (agg(params.id) ? { aggregate: agg(params.id) } : notFound("Aggregate", params.id)));
  r.put(`${C}/os-aggregates/:id`, ({ params, body }) => {
    const a = agg(params.id);
    if (!a) return notFound("Aggregate", params.id);
    Object.assign(a, body?.aggregate ?? {});
    if ("availability_zone" in (body?.aggregate ?? {})) a.metadata.availability_zone = a.availability_zone ?? undefined;
    return { aggregate: a };
  });
  r.del(`${C}/os-aggregates/:id`, ({ params }) => {
    const a = agg(params.id);
    if (!a) return notFound("Aggregate", params.id);
    if (a.hosts.length) return fail(400, "Cannot remove aggregate: it still has hosts.");
    aggregates.splice(aggregates.indexOf(a), 1);
  });
  r.post(`${C}/os-aggregates/:id/action`, ({ params, body }) => {
    const a = agg(params.id);
    if (!a) return notFound("Aggregate", params.id);
    if (body?.add_host) a.hosts.push(body.add_host.host);
    if (body?.remove_host) a.hosts = a.hosts.filter((h) => h !== body.remove_host.host);
    if (body?.set_metadata) for (const [k, v] of Object.entries(body.set_metadata.metadata ?? {})) v === null ? delete a.metadata[k] : (a.metadata[k] = v);
    return { aggregate: a };
  });
  r.get(`${C}/os-migrations`, ({ query: q }) => ({ migrations: filter(migrations, q) }));
  r.get(`${C}/os-instance_usage_audit_log`, () => ({ instance_usage_audit_logs: { hosts_not_run: [], log: {}, num_hosts: computeHosts.length, num_hosts_done: computeHosts.length, num_hosts_not_run: 0, num_hosts_running: 0, overall_status: "ALL hosts done. 0 errors.", period_beginning: iso(30 * 24 * 60), period_ending: iso(0), total_errors: 0, total_instances: servers.length } }));
  r.get(`${C}/os-server-external-events`, () => ({ events: [] }));
  r.get(`${C}`, () => ({ version: { id: "v2.1", status: "CURRENT", version: "2.96", min_version: "2.1" } }));
  r.get(`${C}/`, () => ({ version: { id: "v2.1", status: "CURRENT", version: "2.96", min_version: "2.1" } }));

  // ------------------------------------------------------------------ placement
  const P = "/os/placement";
  r.get("/placement/capacity", () => (isAdmin() ? { resource_providers: rps.map((rp) => ({ ...rp, inventories: inventories(rp), usages: usages(rp) })) } : fail(403, "the admin role is required to view capacity")));
  r.get(`${P}/resource_providers`, ({ query: q }) => {
    const name = q.get("name");
    return { resource_providers: rps.filter((rp) => !name || rp.name === name) };
  });
  r.get(`${P}/resource_providers/:id`, ({ params }) => {
    const rp = rps.find((x) => x.uuid === params.id);
    return rp ?? notFound("Resource provider", params.id);
  });
  r.get(`${P}/resource_providers/:id/inventories`, ({ params }) => {
    const rp = rps.find((x) => x.uuid === params.id);
    return rp ? { inventories: inventories(rp), resource_provider_generation: rp.generation } : notFound("Resource provider", params.id);
  });
  r.get(`${P}/resource_providers/:id/usages`, ({ params }) => {
    const rp = rps.find((x) => x.uuid === params.id);
    return rp ? { usages: usages(rp), resource_provider_generation: rp.generation } : notFound("Resource provider", params.id);
  });
  r.get(`${P}/resource_providers/:id/traits`, ({ params }) => {
    const rp = rps.find((x) => x.uuid === params.id);
    return rp ? { traits: traits(rp), resource_provider_generation: rp.generation } : notFound("Resource provider", params.id);
  });
  r.get(`${P}/resource_providers/:id/aggregates`, ({ params }) => ({ aggregates: aggregates.filter((a) => a.hosts.some((h) => hvId(h) === params.id)).map((a) => a.uuid), resource_provider_generation: 40 }));
  r.get(`${P}/resource_providers/:id/allocations`, ({ params }) => {
    const c = computeHosts.find((x) => hvId(x.host) === params.id);
    return { allocations: Object.fromEntries((c ? hostVms(c.host) : []).map((s) => [s.id, { resources: { VCPU: s.flavor.vcpus, MEMORY_MB: s.flavor.ram, DISK_GB: s.flavor.disk } }])), resource_provider_generation: 40 };
  });
  r.get(`${P}/allocations/:id`, ({ params }) => {
    const s = find(params.id);
    const host = s?.["OS-EXT-SRV-ATTR:host"];
    return { allocations: host ? { [hvId(host)]: { generation: 40, resources: { VCPU: s.flavor.vcpus, MEMORY_MB: s.flavor.ram, ...(s.flavor.disk ? { DISK_GB: s.flavor.disk } : {}) } } } : {}, consumer_generation: 1, project_id: s?.tenant_id, user_id: s?.user_id };
  });
  r.get(`${P}/traits`, () => ({ traits: [...new Set(rps.flatMap(traits))].sort() }));
  r.get(`${P}/resource_classes`, () => ({ resource_classes: ["VCPU", "MEMORY_MB", "DISK_GB", "VGPU", "PCI_DEVICE", "SRIOV_NET_VF", "CUSTOM_BAREMETAL_GOLD"].map((name) => ({ name, links: [] })) }));
  r.get(`${P}/usages`, ({ query: q }) => {
    const u = usageOf(q.get("project_id") ?? state.project);
    return { usages: { VCPU: u.cores, MEMORY_MB: u.ram, DISK_GB: servers.filter((s) => s.tenant_id === (q.get("project_id") ?? state.project)).reduce((a, s) => a + (s.flavor.disk || 0), 0) } };
  });
};
