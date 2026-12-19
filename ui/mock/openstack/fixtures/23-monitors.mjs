// Monitors (extension "monitors", /ext/monitors/...): the dashboards of the repo's
// extensions/monitors/panels/default.yaml, the instances / physical servers to pick, and
// synthetic, deterministic metrics for every panel (smooth waves seeded by target and series).
import { readFileSync } from "node:fs";
import { computeHosts, hostState, isAdmin, ports, projectName, servers, state, uuid, volumes } from "../data.mjs";
import { fail } from "../rest.mjs";

// ------------------------------------------------------------------ a small YAML reader
// Enough for panel files: block maps and lists, plain / quoted scalars, folded (>, >-) and
// literal (|) blocks, comments.
function parseYaml(text) {
  const lines = text.split("\n").map((l) => l.replace(/\r$/, ""));
  let i = 0;
  const ind = (l) => l.match(/^ */)[0].length;
  const blank = (l) => !l.trim() || l.trim().startsWith("#");
  const skip = () => {
    while (i < lines.length && blank(lines[i])) i++;
  };
  const scalar = (raw) => {
    let s = raw.trim();
    if (s.startsWith('"')) return JSON.parse(s);
    if (s.startsWith("'")) return s.slice(1, -1).replace(/''/g, "'");
    s = s.replace(/\s+#.*$/, "");
    if (s === "true" || s === "false") return s === "true";
    if (s === "" || s === "null" || s === "~") return null;
    if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
    return s;
  };
  const block = (indent, style) => {
    const out = [];
    while (i < lines.length && (!lines[i].trim() || ind(lines[i]) > indent)) out.push(lines[i++]);
    while (out.length && !out.at(-1).trim()) out.pop();
    const min = Math.min(...out.filter((l) => l.trim()).map(ind));
    const body = out.map((l) => l.slice(min));
    return style.startsWith(">") ? body.join(" ").replace(/\s+/g, " ").trim() : body.join("\n");
  };
  const isItem = (l) => /^\s*-(\s|$)/.test(l);
  function node(indent) {
    skip();
    return isItem(lines[i]) ? seq(ind(lines[i])) : map(ind(lines[i]));
  }
  function value(rest, indent) {
    const r = rest.trim();
    if (/^[>|][-+]?$/.test(r)) return block(indent, r);
    if (r && !r.startsWith("#")) return scalar(r);
    skip();
    if (i < lines.length && (ind(lines[i]) > indent || (ind(lines[i]) === indent && isItem(lines[i])))) return node(indent);
    return null;
  }
  function seq(indent) {
    const out = [];
    for (;;) {
      skip();
      if (i >= lines.length || ind(lines[i]) !== indent || !isItem(lines[i])) return out;
      const content = lines[i].trim().slice(1).trim();
      if (!content) {
        i++;
        out.push(node(indent + 2));
      } else if (/^[^"'\s][^:]*:(\s|$)/.test(content)) {
        lines[i] = " ".repeat(indent + 2) + content;
        out.push(map(indent + 2));
      } else {
        i++;
        out.push(scalar(content));
      }
    }
  }
  function map(indent) {
    const out = {};
    for (;;) {
      skip();
      if (i >= lines.length || ind(lines[i]) !== indent || isItem(lines[i])) return out;
      const m = lines[i].trim().match(/^("[^"]*"|'[^']*'|[^:]+?):(?:\s+(.*))?$/);
      if (!m) throw new Error(`panels yaml, line ${i + 1}: ${lines[i]}`);
      i++;
      out[scalar(m[1])] = value(m[2] ?? "", indent);
    }
  }
  return node(0);
}

// ------------------------------------------------------------------ dashboards
const yamlPath = new URL("../../../../extensions/monitors/panels/default.yaml", import.meta.url);
const entries = parseYaml(readFileSync(yamlPath, "utf8"));
const pairs = (v) => (Array.isArray(v) ? v.flatMap((o) => Object.entries(o)) : Object.entries(v ?? {}));
const dashboards = [];
for (const e of entries) {
  let d = dashboards.find((x) => x.id === e.dashboard);
  if (!d) {
    const kind = e.kind ?? (String(e.dashboard).startsWith("physical") ? "physical" : "instance");
    d = { id: e.dashboard, title: e.title ?? e.dashboard, kind, variables: [], server_picker: true, graph_tooltip: e.graph_tooltip ?? "default", panels: [], legendRows: e.legend_rows, vars: {} };
    dashboards.push(d);
  }
  if (e.title) d.title = e.title;
  if (e.graph_tooltip) d.graph_tooltip = e.graph_tooltip;
  if (e.legend_rows) d.legendRows = e.legend_rows;
  for (const [name, v] of pairs(e.variables)) {
    d.vars[name] = String(v);
    d.variables.push({ name, query: /^label_values\(/.test(String(v)) });
  }
  for (const p of e.panels ?? []) {
    const queries = (p.queries ?? []).map((q) => ({ type: q.type ?? "time_series", unit: q.unit ?? p.unit, expr: String(q.query ?? q.expr ?? ""), legend: q.legend ?? null }));
    const targetVar = d.kind === "instance" ? /\$guest_id\b/ : /\$(compute_node_id|hostname)\b/;
    const panel = { name: p.name, title: p.title ?? p.name, ...(p.description ? { description: p.description } : {}), unit: p.unit ?? "count", width: p.width ?? "half", ...(p.min !== undefined && p.min !== null ? { min: p.min } : {}), ...(p.max !== undefined && p.max !== null ? { max: p.max } : {}), scope: queries.some((q) => targetVar.test(q.expr)) ? "target" : "overview", queries, legendRows: p.legend_rows, maxSeries: p.max_series ?? 8 };
    const at = d.panels.findIndex((x) => x.name === panel.name);
    if (at >= 0) d.panels[at] = panel;
    else d.panels.push(panel);
  }
}
for (const d of dashboards) d.server_picker = d.kind === "instance" || !("compute_node_id" in d.vars || "hostname" in d.vars);
const dashJson = (d) => ({
  id: d.id, title: d.title, kind: d.kind, variables: d.variables, server_picker: d.server_picker, graph_tooltip: d.graph_tooltip,
  panels: d.panels.map(({ queries, legendRows, maxSeries, ...p }) => ({ ...p, queries: queries.map(({ type, unit }) => ({ type, unit })), legend_rows: legendRows ?? d.legendRows ?? 4 })),
});

// ------------------------------------------------------------------ what is monitored
const RUNNING = new Set(["ACTIVE", "PAUSED", "RESCUE", "VERIFY_RESIZE", "SUSPENDED"]);
const running = () => servers.filter((s) => RUNNING.has(s.status) && s["OS-EXT-SRV-ATTR:host"]);
const nodeId = (host) => uuid(`rp:${host}`);
const hostOf = (q) => computeHosts.find((c) => nodeId(c.host) === q.get("compute_node_id") || c.host === q.get("hostname"));
const onHost = (h) => running().filter((s) => s["OS-EXT-SRV-ATTR:host"] === h);
const BUSY = [[/loadtest/, 0.92], [/gpu|train/, 0.85], [/spark/, 0.75], [/worker/, 0.6], [/api/, 0.55], [/web/, 0.42], [/db/, 0.35], [/stg/, 0.2], [/bastion|router/, 0.06]];
const busy = (name) => BUSY.find(([re]) => re.test(name))?.[1] ?? 0.25;
const disks = (s) => [
  { device: "vda", gib: s.flavor.disk || volumes.find((v) => v.attachments.some((a) => a.server_id === s.id && a.device === "/dev/vda"))?.size || 20 },
  ...volumes.flatMap((v) => v.attachments.filter((a) => a.server_id === s.id && a.device !== "/dev/vda").map((a) => ({ device: a.device.replace("/dev/", ""), gib: v.size }))),
];
const nics = (s) => ports.filter((p) => p.device_id === s.id).map((p) => `tap${p.id.slice(0, 11)}`);

// ------------------------------------------------------------------ deterministic signals
const h32 = (s) => {
  let h = 2166136261;
  for (let k = 0; k < s.length; k++) h = Math.imul(h ^ s.charCodeAt(k), 16777619);
  return h >>> 0;
};
const rnd = (s) => h32(s) / 4294967296;
/** A smooth wave in [0, 1] (day, two-hour and quarter-hour cycles plus a little noise). */
function wave(seed, t) {
  const p = rnd(seed) * Math.PI * 2;
  const v = 0.5 + 0.22 * Math.sin((t / 86400) * 2 * Math.PI + p) + 0.12 * Math.sin((t / 7200) * 2 * Math.PI + 3 * p) + 0.06 * Math.sin((t / 900) * 2 * Math.PI + 7 * p) + 0.14 * (rnd(`${seed}:${Math.floor(t / 60)}`) - 0.5);
  return Math.min(1, Math.max(0, v));
}
const GiB = 1024 ** 3;
const MiB = 1024 ** 2;
const cpuPct = (key, t) => Math.min(100, busy(key) * 100 * (0.45 + 0.75 * wave(`cpu:${key}`, t)));
const memFrac = (key, t) => Math.min(0.97, 0.3 + 0.45 * busy(key) + 0.12 * wave(`mem:${key}`, t));

// Instance metrics: [pattern, labels of the series, value(label, t)] for one server.
function instanceModel(expr, s) {
  const n = s.name;
  const ram = s.flavor.ram * MiB;
  const io = (kind, scale) => (dev, t) => scale * busy(n) * (dev === "vda" ? 1 : 1.8) * (0.15 + wave(`${kind}:${n}:${dev}`, t) ** 2 * 1.6);
  const net = (kind, scale) => (dev, t) => scale * busy(n) * (0.2 + 1.4 * wave(`${kind}:${n}:${dev}`, t));
  const table = [
    [/libvirt_cpu_user.*libvirt_cpu_system/s, null, (_, t) => cpuPct(n, t)],
    [/libvirt_cpu_user/, null, (_, t) => cpuPct(n, t) * 0.72],
    [/libvirt_cpu_system/, null, (_, t) => cpuPct(n, t) * 0.26],
    [/libvirt_memory_used_percent/, null, (_, t) => memFrac(n, t) * 100],
    [/libvirt_memory_used\b/, null, (_, t) => memFrac(n, t) * ram],
    [/libvirt_memory_resident/, null, (_, t) => memFrac(n, t) * ram * 0.93],
    [/libvirt_memory_total/, null, () => ram],
    [/libvirt_disk_rd_total_times/, "disk", (d, t) => 0.0006 + 0.004 * wave(`rdlat:${n}:${d}`, t)],
    [/libvirt_disk_wr_total_times/, "disk", (d, t) => 0.0012 + 0.009 * wave(`wrlat:${n}:${d}`, t)],
    [/libvirt_disk_read_bytes/, "disk", io("rb", 12 * MiB)],
    [/libvirt_disk_write_bytes/, "disk", io("wb", 18 * MiB)],
    [/libvirt_disk_read_requests/, "disk", io("rr", 320)],
    [/libvirt_disk_write_requests/, "disk", io("wr", 540)],
    [/libvirt_disk_allocation/, "disk", (d) => disks(s).find((x) => x.device === d).gib * GiB * (0.25 + 0.6 * rnd(`alloc:${n}:${d}`))],
    [/libvirt_disk_capacity/, "disk", (d) => disks(s).find((x) => x.device === d).gib * GiB],
    [/libvirt_net_read_bytes/, "nic", net("rx", 8 * 6 * MiB)],
    [/libvirt_net_write_bytes/, "nic", net("tx", 8 * 3.5 * MiB)],
    [/libvirt_net_read_packets/, "nic", net("rxp", 5200)],
    [/libvirt_net_write_packets/, "nic", net("txp", 3900)],
    [/libvirt_net_(read|write)_(errors|drops)/, null, (_, t) => (rnd(`err:${n}:${expr.length}:${Math.floor(t / 300)}`) > 0.93 ? 0.2 + 2 * rnd(`e2:${n}:${t}`) : 0)],
  ];
  const hit = table.find(([re]) => re.test(expr));
  if (!hit) return null;
  const [, labels, fn] = hit;
  const keys = labels === "disk" ? disks(s).map((d) => d.device) : labels === "nic" ? nics(s) : [null];
  return keys.map((k) => ({ labels: k ? { device: k } : {}, fn: (t) => fn(k, t) }));
}

// Project-wide instance panels.
function projectModel(expr, pid) {
  const mine = running().filter((s) => s.tenant_id === pid);
  if (/count\(count by \(guest_id\)/.test(expr)) return [{ labels: {}, fn: () => mine.length }];
  if (/libvirt_cpu_number/.test(expr) && /^sum\(/.test(expr)) return [{ labels: {}, fn: () => mine.reduce((a, s) => a + s.flavor.vcpus, 0) }];
  if (/libvirt_memory_total/.test(expr) && /^1024 \* sum\(max/.test(expr)) return [{ labels: {}, fn: () => mine.reduce((a, s) => a + s.flavor.ram * MiB, 0) }];
  if (/by \(guest_name\)/.test(expr) && /libvirt_cpu_user/.test(expr)) return mine.map((s) => ({ labels: { guest_name: s.name }, fn: (t) => cpuPct(s.name, t) }));
  if (/by \(guest_name\)/.test(expr) && /libvirt_memory_total/.test(expr)) return mine.map((s) => ({ labels: { guest_name: s.name }, fn: () => s.flavor.ram * MiB }));
  return null;
}

// Physical servers.
const hostCpu = (h, t) => {
  const vms = onHost(h.host);
  const load = vms.reduce((a, s) => a + s.flavor.vcpus * busy(s.name), 0) / h.cpus;
  return Math.min(100, 4 + 100 * load * (0.6 + 0.6 * wave(`hcpu:${h.host}`, t)));
};
const novaVcpus = (h) => onHost(h.host).reduce((a, s) => a + s.flavor.vcpus, 0);
const novaRamMb = (h) => 4096 + onHost(h.host).reduce((a, s) => a + s.flavor.ram, 0);
const hostMem = (h, t) => Math.min(0.95, (novaRamMb(h) * MiB) / (h.ramGiB * GiB) * 0.85 + 0.05 + 0.04 * wave(`hmem:${h.host}`, t));
function hostModel(expr, h) {
  const io = (kind, scale) => (k, t) => scale * (0.2 + 1.5 * wave(`${kind}:${h.host}:${k}`, t) ** 2);
  const table = [
    [/100 - avg\(cpu_usage_idle/, null, (_, t) => hostCpu(h, t)],
    [/cpu_usage_user/, null, (_, t) => hostCpu(h, t) * 0.7],
    [/cpu_usage_system/, null, (_, t) => hostCpu(h, t) * 0.22],
    [/cpu_usage_iowait/, null, (_, t) => hostCpu(h, t) * 0.05],
    [/mem_used_percent/, null, (_, t) => hostMem(h, t) * 100],
    [/system_load1\b/, null, (_, t) => (hostCpu(h, t) / 100) * h.cpus * (0.8 + 0.5 * wave(`l1:${h.host}`, t))],
    [/system_load5\b/, null, (_, t) => (hostCpu(h, t - 150) / 100) * h.cpus * 0.95],
    [/system_load15\b/, null, (_, t) => (hostCpu(h, t - 450) / 100) * h.cpus * 0.9],
    [/mem_used\b/, null, (_, t) => hostMem(h, t) * h.ramGiB * GiB],
    [/mem_available/, null, (_, t) => (1 - hostMem(h, t)) * h.ramGiB * GiB],
    [/mem_total/, null, () => h.ramGiB * GiB],
    [/disk_used_percent/, ["path", ["/", "/var/lib/nova/instances"]], (k) => (k === "/" ? 31 + 8 * rnd(`root:${h.host}`) : 40 + 45 * rnd(`nova:${h.host}`))],
    [/diskio_read_bytes/, ["name", ["sda", "nvme0n1"]], io("hrb", 60 * MiB)],
    [/diskio_write_bytes/, ["name", ["sda", "nvme0n1"]], io("hwb", 90 * MiB)],
    [/net_bytes_recv/, ["interface", ["eno1", "eno2"]], io("hrx", 8 * 80 * MiB)],
    [/net_bytes_sent/, ["interface", ["eno1", "eno2"]], io("htx", 8 * 55 * MiB)],
    [/openstack_compute_node_usage_vcpus_used/, null, () => novaVcpus(h)],
    [/openstack_compute_node_usage_vcpus_total/, null, () => h.cpus],
    [/openstack_compute_node_usage_memory_mb_used/, null, () => novaRamMb(h) * MiB],
    [/openstack_compute_node_usage_memory_mb_total/, null, () => h.ramGiB * GiB],
    [/openstack_compute_node_usage_running_vms/, null, () => onHost(h.host).filter((s) => s.status === "ACTIVE").length],
  ];
  const hit = table.find(([re]) => re.test(expr));
  if (!hit) return null;
  const [, labels, fn] = hit;
  if (!labels) return [{ labels: {}, fn: (t) => fn(null, t) }];
  return labels[1].map((k) => ({ labels: { [labels[0]]: k }, fn: (t) => fn(k, t) }));
}
const hostDown = (h) => hostState[h.host]?.state === "down";
function fleetModel(expr) {
  const hosts = computeHosts.filter((h) => !hostDown(h));
  if (/count\(count by \(compute_node_id\)/.test(expr)) return [{ labels: {}, fn: () => hosts.length }];
  const per = (fn) => hosts.map((h) => ({ labels: { hostname: h.host }, fn: (t) => fn(h, t) }));
  if (/^sum\(max by \(compute_node_id\)/.test(expr)) {
    const one = hostModel(expr.replace(/^sum\(max by \(compute_node_id\) \((.*)\)\)$/s, "max($1)"), hosts[0]);
    if (!one) return null;
    return [{ labels: {}, fn: (t) => hosts.reduce((a, h) => a + hostModel(expr.replace(/^sum\(max by \(compute_node_id\) \((.*)\)\)$/s, "max($1)"), h)[0].fn(t), 0) }];
  }
  if (/by \(hostname\)/.test(expr) && /cpu_usage_idle/.test(expr)) return per(hostCpu);
  if (/by \(hostname\)/.test(expr) && /running_vms/.test(expr)) return per((h) => onHost(h.host).filter((s) => s.status === "ACTIVE").length);
  return null;
}

/** Any other query: a wave scaled by the panel's unit. */
function fallbackModel(unit, seed) {
  const scale = { percent: 100, percent_unit: 1, bytes: 8 * GiB, bytes_per_sec: 20 * MiB, bits_per_sec: 8 * 20 * MiB, ops_per_sec: 400, packets_per_sec: 3000, seconds: 0.01, count: 12 }[unit] ?? 1;
  return [{ labels: {}, fn: (t) => scale * wave(seed, t) }];
}

// ------------------------------------------------------------------ windows and naming
const MAX_POINTS = 300;
const STEPS = [15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 10800, 21600, 43200, 86400];
const maxDays = () => (isAdmin() ? 365 : 60);
function window(q) {
  const now = Math.floor(Date.now() / 1000);
  const end = Math.min(Number(q.get("end") ?? now) || now, now);
  const start = Number(q.get("start") ?? end - 3600) || end - 3600;
  if (start >= end) return { error: fail(400, "the time range must end after it starts") };
  if (start < now - maxDays() * 86400 - 60) return { error: fail(400, `you can look back at most ${maxDays()} days`) };
  const raw = Math.ceil((end - start) / MAX_POINTS);
  const step = STEPS.find((s) => s >= raw) ?? Math.ceil(raw / 86400) * 86400;
  return { now, start: Math.floor(start / step) * step, end: Math.floor(end / step) * step + (end % step ? step : 0), step };
}
function nameSeries(legend, fallback, series) {
  if (legend) return series.map((s) => legend.replace(/\{\{\s*([^}]+?)\s*\}\}/g, (_, k) => s.labels[k] ?? ""));
  const keys = [...new Set(series.flatMap((s) => Object.keys(s.labels)))].sort();
  const varying = keys.filter((k) => series.some((s) => s.labels[k] !== series[0].labels[k]));
  return series.map((s) => varying.map((k) => s.labels[k]).filter(Boolean).join(" ") || fallback);
}
const labelKey = (l) => JSON.stringify(Object.entries(l).sort());

function dashOr(q) {
  const d = dashboards.find((x) => x.id === q.get("dashboard"));
  if (!d) return { error: fail(404, `unknown dashboard ${JSON.stringify(q.get("dashboard"))}`) };
  if (d.kind === "physical" && !isAdmin()) return { error: fail(403, "only admins can see physical servers") };
  return { d };
}

export default (r) => {
  r.get("/ext/monitors/info", () => ({ admin: isAdmin(), max_range_days: maxDays(), project: { id: state.project, name: projectName(state.project) }, region: state.region }));
  r.get("/ext/monitors/dashboards", ({ query }) => {
    const kind = query.get("kind");
    if (kind !== "instance" && kind !== "physical") return fail(400, "Failed to deserialize query string: unknown variant");
    if (kind === "physical" && !isAdmin()) return fail(403, "only admins can see physical servers");
    return dashboards.filter((d) => d.kind === kind).map(dashJson);
  });
  r.get("/ext/monitors/targets", ({ query }) => {
    const { d, error } = dashOr(query);
    if (error) return error;
    const w = window(query);
    if (w.error) return w.error;
    if (d.kind === "instance") {
      const guests = running()
        .filter((s) => isAdmin() || s.tenant_id === state.project)
        .map((s) => ({ guest_name: s.name, guest_id: s.id, project_id: s.tenant_id, project_name: projectName(s.tenant_id) }))
        .sort((a, b) => a.guest_name.localeCompare(b.guest_name) || a.guest_id.localeCompare(b.guest_id));
      return { kind: "instance", guests };
    }
    const hosts = computeHosts
      .filter((h) => !hostDown(h) || w.start < w.now - 45 * 60)
      .map((h) => ({ hostname: h.host, compute_node_id: nodeId(h.host), region: state.region }));
    return { kind: "physical", hosts };
  });
  r.get("/ext/monitors/variables", ({ query }) => {
    const { d, error } = dashOr(query);
    if (error) return error;
    return d.variables.filter((v) => v.query).map((v) => {
      const values = ["all"];
      const picked = query.get(`var-${v.name}`);
      return { name: v.name, values, value: picked && values.includes(picked) ? picked : values[0] };
    });
  });
  r.get("/ext/monitors/query", ({ query }) => {
    const { d, error } = dashOr(query);
    if (error) return error;
    const p = d.panels.find((x) => x.name === query.get("panel"));
    if (!p) return fail(404, `unknown panel ${JSON.stringify(query.get("panel"))}`);
    const w = window(query);
    if (w.error) return w.error;
    let ctx;
    if (d.kind === "instance") {
      const pid = isAdmin() ? query.get("project_id") : state.project;
      if (!pid) return fail(400, "project_id is required");
      ctx = { pid };
      if (p.scope === "target") {
        const gid = query.get("guest_id");
        if (!gid) return fail(400, "guest_id is required");
        ctx.server = running().find((s) => s.id === gid && s.tenant_id === pid);
      }
    } else if (p.scope === "target") {
      if (!query.get("compute_node_id") && !query.get("hostname")) return fail(400, "compute_node_id is required");
      ctx = { host: hostOf(query) };
    }
    const at = Math.min(w.end, w.now);
    const results = [];
    let hidden = 0;
    let shown = 0;
    p.queries.forEach((qd, i) => {
      let models;
      if (d.kind === "instance") models = ctx.server ? instanceModel(qd.expr, ctx.server) : p.scope === "target" ? [] : projectModel(qd.expr, ctx.pid);
      else models = ctx?.host ? hostModel(qd.expr, ctx.host) : p.scope === "target" ? [] : fleetModel(qd.expr);
      models ??= fallbackModel(qd.unit, `${d.id}:${p.name}:${i}:${ctx?.server?.id ?? ctx?.host?.host ?? ctx?.pid ?? "all"}`);
      const down = ctx?.host && hostDown(ctx.host);
      const until = down ? w.now - 45 * 60 : w.now;
      let series = models
        .map((m) => {
          const values = [];
          if (qd.type === "time_series") {
            for (let t = w.start; t <= Math.min(w.end, until); t += w.step) values.push([t, Math.round(m.fn(t) * 1000) / 1000]);
          } else if (at <= until) values.push([at, Math.round(m.fn(at) * 1000) / 1000]);
          return { labels: m.labels, values };
        })
        .filter((s) => s.values.length)
        .sort((a, b) => (labelKey(a.labels) < labelKey(b.labels) ? -1 : labelKey(a.labels) > labelKey(b.labels) ? 1 : 0));
      if (/^topk\((\d+),/.test(qd.expr)) {
        const k = Number(qd.expr.match(/^topk\((\d+),/)[1]);
        const mean = (s) => s.values.reduce((a, [, v]) => a + v, 0) / s.values.length;
        const keep = new Set([...series].sort((a, b) => mean(b) - mean(a)).slice(0, k));
        series = series.filter((s) => keep.has(s));
      }
      const names = nameSeries(qd.legend, p.queries.length === 1 ? p.title : `Query ${String.fromCharCode(65 + (i % 26))}`, series);
      let out = series.map((s, j) => ({ name: names[j], labels: s.labels, values: s.values }));
      if (qd.type === "time_series") {
        const room = Math.max(0, p.maxSeries - shown);
        if (out.length > room) {
          const mean = (s) => s.values.reduce((a, [, v]) => a + v, 0) / s.values.length;
          const keep = new Set([...out].sort((a, b) => mean(b) - mean(a)).slice(0, room));
          hidden += out.length - room;
          out = out.filter((s) => keep.has(s));
        }
        shown += out.length;
      }
      results.push({ type: qd.type, unit: qd.unit, series: out });
    });
    return { start: w.start, end: w.end, step: w.step, results, hidden };
  });
};
