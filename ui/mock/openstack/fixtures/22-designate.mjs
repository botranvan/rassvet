// Designate (extension "designate", gateway /ext/designate/os/...): zones, record sets, shares,
// imports/exports, transfers, reverse DNS of floating IPs, and the admin settings (TLDs, TSIG
// keys, blacklists, pools, quotas, service status). `all_projects=1` is the admin view;
// `sudo_project_id` creates for another project.
import { designate, floatingIps, isAdmin, isoMicro, P, projects, state, uuid } from "../data.mjs";
import { fail, newId, notFound } from "../rest.mjs";

const D = "/ext/designate/os";
const now = () => isoMicro(0);
const later = (ms, fn) => setTimeout(fn, ms);
const DEFAULT_QUOTA = { zones: 10, zone_recordsets: 500, zone_records: 500, recordset_records: 20, api_export_size: 1000 };
const quotas = { [P["web-platform"]]: { ...DEFAULT_QUOTA, zones: 20 } };
const keys = new Map(); // transfer request id → key

// ------------------------------------------------------------------ helpers
const all = (q) => q.get("all_projects") === "1" || q.get("all_projects") === "true";
function guardAll(q) {
  if (all(q) && !isAdmin()) return fail(403, "You are not authorized to use the all_projects parameter.");
}
const sharedWith = (z, pid) => designate.shares.some((s) => s.zone_id === z.id && s.target_project_id === pid);
const visibleZone = (z, q) => all(q) || z.project_id === state.project || sharedWith(z, state.project);
function zoneOr404(id, q) {
  const z = designate.zones.find((x) => x.id === id || x.name === id);
  return z && visibleZone(z, q) ? z : null;
}
/** Designate's name filter: `*` is a wildcard, the rest is exact (case-insensitive). */
const wild = (pat) => new RegExp(`^${pat.split("*").map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`, "i");
function filtered(rows, q, fields) {
  let out = rows;
  for (const f of fields) {
    const v = q.get(f);
    if (v === null || v === "") continue;
    out = f === "name" || f === "data" || f === "description" || f === "email" ? out.filter((r) => wild(v).test(f === "data" ? (r.records ?? []).join(" ") : (r[f] ?? ""))) : out.filter((r) => String(r[f]) === v);
  }
  const sk = q.get("sort_key");
  if (sk) {
    const dir = q.get("sort_dir") === "desc" ? -1 : 1;
    out = [...out].sort((a, b) => (String(a[sk] ?? "") < String(b[sk] ?? "") ? -dir : String(a[sk] ?? "") > String(b[sk] ?? "") ? dir : 0));
  }
  const marker = q.get("marker");
  if (marker) out = out.slice(out.findIndex((r) => r.id === marker) + 1);
  const limit = Number(q.get("limit"));
  const more = limit > 0 && out.length > limit && !q.get("all_pages");
  if (limit > 0 && !q.get("all_pages")) out = out.slice(0, limit);
  return { rows: out, more };
}
const coll = (key, rows, more, base) => ({ [key]: rows, links: { self: base, ...(more ? { next: `${base}?marker=${rows.at(-1)?.id}` } : {}) }, metadata: { total_count: rows.length } });
const zoneView = (z) => ({ ...z, shared: designate.shares.some((s) => s.zone_id === z.id), links: { self: `/v2/zones/${z.id}` } });
const bumpSerial = (z) => {
  z.serial += 1;
  z.version += 1;
  z.updated_at = now();
  const soa = designate.recordsets.find((r) => r.zone_id === z.id && r.type === "SOA");
  if (soa) soa.records = [soa.records[0].replace(/ \d+ (\d+ \d+ \d+ \d+)$/, ` ${z.serial} $1`)];
};
function pendingThen(obj, action, done, ms = 2500) {
  obj.status = "PENDING";
  obj.action = action;
  obj.updated_at = now();
  later(ms, () => {
    obj.status = "ACTIVE";
    obj.action = "NONE";
    done?.();
  });
}
const pool = () => designate.pools[0];
function newZone({ name, email, ttl, description, type = "PRIMARY", masters = [], project }) {
  const z = { id: newId("zone"), pool_id: pool().id, project_id: project, name, email: email ?? (type === "SECONDARY" ? `hostmaster@${name.replace(/\.$/, "")}` : null), description: description ?? null, ttl: ttl ?? 3600, serial: Math.floor(Date.now() / 1000), status: "PENDING", action: "CREATE", version: 1, attributes: {}, type, masters, created_at: now(), updated_at: null, transferred_at: null, shared: false };
  designate.zones.push(z);
  const rs = (n, t, records) => designate.recordsets.push({ id: newId("rs"), zone_id: z.id, zone_name: name, project_id: project, name: n, type: t, records, ttl: null, status: "ACTIVE", action: "NONE", description: null, version: 1, created_at: now(), updated_at: null });
  rs(name, "SOA", [`ns1.hanoi.example.com. ${(z.email ?? "hostmaster.example.com").replace("@", ".")}. ${z.serial} 3600 600 86400 3600`]);
  rs(name, "NS", pool().ns_records.map((n) => n.hostname));
  later(type === "SECONDARY" ? 5000 : 2500, () => {
    z.status = type === "SECONDARY" && masters.some((m) => m.startsWith("198.51.100.")) ? "ERROR" : "ACTIVE";
    z.action = z.status === "ERROR" ? "CREATE" : "NONE";
    z.updated_at = now();
  });
  return z;
}
function checkZoneName(name, project) {
  if (!/^([a-z0-9_]([a-z0-9-]{0,61}[a-z0-9])?\.)+$/i.test(name)) return fail(400, `Invalid zone name ${name}: zones are fully qualified (end with a dot).`);
  if (designate.zones.some((z) => z.name === name)) return fail(409, "Duplicate Zone");
  const tld = name.replace(/\.$/, "").split(".").at(-1);
  if (designate.tlds.length && !designate.tlds.some((t) => t.name === tld)) return fail(400, "Invalid TLD");
  if (name.split(".").filter(Boolean).length < 2) return fail(400, "More than one label is required");
  if (!isAdmin() && designate.blacklists.some((b) => new RegExp(b.pattern).test(name)) && project !== P["web-platform"]) return fail(400, "Blacklisted zone name");
  const owned = designate.zones.filter((z) => z.project_id === project).length;
  if (owned >= (quotas[project] ?? DEFAULT_QUOTA).zones) return fail(413, "Quota exceeded for zones.");
}

// ------------------------------------------------------------------ zone files
function zonefileOf(z) {
  const rel = (n) => (n === z.name ? "@" : n.endsWith(`.${z.name}`) ? n.slice(0, -z.name.length - 1) : n);
  const lines = [`$ORIGIN ${z.name}`, `$TTL ${z.ttl}`, ""];
  for (const rs of designate.recordsets.filter((r) => r.zone_id === z.id)) for (const v of rs.records) lines.push(`${rel(rs.name).padEnd(24)} ${String(rs.ttl ?? "").padEnd(6)} IN ${rs.type.padEnd(6)} ${v}`);
  return `${lines.join("\n")}\n`;
}
function parseZonefile(text) {
  let origin = null;
  let ttl = 3600;
  const recs = [];
  let last = null;
  for (const raw of text.split("\n")) {
    const line = raw.replace(/;.*$/, "").trimEnd();
    if (!line.trim()) continue;
    const m = line.match(/^\$(ORIGIN|TTL)\s+(\S+)/i);
    if (m) {
      if (m[1].toUpperCase() === "ORIGIN") origin = m[2].endsWith(".") ? m[2] : `${m[2]}.`;
      else ttl = Number(m[2]) || ttl;
      continue;
    }
    const parts = line.trim().split(/\s+/);
    let name = /^\s/.test(line) ? last : parts.shift();
    if (parts[0] && /^\d+$/.test(parts[0])) parts.shift();
    if (parts[0]?.toUpperCase() === "IN") parts.shift();
    const type = parts.shift()?.toUpperCase();
    if (!type) continue;
    last = name;
    recs.push({ name, type, data: parts.join(" ") });
  }
  const soa = recs.find((r) => r.type === "SOA");
  if (!soa) throw new Error("An SOA record is required.");
  origin ??= soa.name === "@" ? null : soa.name;
  if (!origin) throw new Error("The zone file has no $ORIGIN and the SOA has no name.");
  const fq = (n) => (!n || n === "@" ? origin : n.endsWith(".") ? n : `${n}.${origin}`);
  return { origin, ttl, recs: recs.map((r) => ({ ...r, name: fq(r.name) })) };
}

export default (r) => {
  // ---------------------------------------------------------------- typed routes
  r.post("/ext/designate/zones/import", ({ body, query }) => {
    const text = String(body?.zonefile ?? "").trim();
    if (!text) return fail(400, "the zone file is empty");
    const project = (isAdmin() && query.get("sudo_project_id")) || state.project;
    const imp = { id: newId("import"), status: "PENDING", message: null, zone_id: null, project_id: project, version: 1, created_at: now(), updated_at: null, links: {} };
    designate.imports.push(imp);
    later(3000, () => {
      try {
        const { origin, ttl, recs } = parseZonefile(text);
        const problem = checkZoneName(origin, project);
        if (problem) throw new Error(problem.body.error.message);
        const soa = recs.find((x) => x.type === "SOA").data.split(/\s+/);
        const z = newZone({ name: origin, ttl, email: soa[1]?.replace(/\./, "@").replace(/\.$/, ""), project });
        const groups = new Map();
        for (const x of recs.filter((x) => x.type !== "SOA" && !(x.type === "NS" && x.name === origin))) {
          const k = `${x.name} ${x.type}`;
          if (!groups.has(k)) groups.set(k, { name: x.name, type: x.type, records: [] });
          groups.get(k).records.push(x.data);
        }
        for (const g of groups.values()) designate.recordsets.push({ id: newId("rs"), zone_id: z.id, zone_name: origin, project_id: project, ...g, ttl: null, status: "ACTIVE", action: "NONE", description: null, version: 1, created_at: now(), updated_at: null });
        Object.assign(imp, { status: "COMPLETE", zone_id: z.id, message: `${origin} imported`, updated_at: now() });
      } catch (e) {
        Object.assign(imp, { status: "ERROR", message: e.message, updated_at: now() });
      }
    });
    return { __status: 202, body: imp };
  });
  r.get("/ext/designate/exports/:id/zonefile", ({ params }) => {
    const e = designate.exports.find((x) => x.id === params.id);
    if (!e) return notFound("ZoneExport", params.id);
    if (e.status !== "COMPLETE") return fail(409, "The export has not finished yet.");
    const z = designate.zones.find((x) => x.id === e.zone_id);
    return { zonefile: z ? zonefileOf(z) : e.zonefile ?? "" };
  });

  // ---------------------------------------------------------------- zones
  r.get(`${D}/zones`, ({ query }) => {
    const bad = guardAll(query);
    if (bad) return bad;
    const { rows, more } = filtered(designate.zones.filter((z) => visibleZone(z, query)), query, ["name", "type", "status", "email", "ttl", "description"]);
    return coll("zones", rows.map(zoneView), more, "/v2/zones");
  });
  r.post(`${D}/zones`, ({ body: b, query }) => {
    const project = (isAdmin() && query.get("sudo_project_id")) || state.project;
    const type = b?.type ?? "PRIMARY";
    if (type === "PRIMARY" && !b?.email) return fail(400, "Provided object does not match schema 'zone': 'email' is a required property");
    if (type === "SECONDARY" && !b?.masters?.length) return fail(400, "Secondary zones need at least one master.");
    const problem = checkZoneName(String(b?.name ?? ""), project);
    if (problem) return problem;
    return { __status: 202, body: zoneView(newZone({ ...b, type, project })) };
  });
  r.get(`${D}/zones/tasks/imports`, ({ query }) => coll("imports", designate.imports.filter((i) => all(query) || i.project_id === state.project), false, "/v2/zones/tasks/imports"));
  r.get(`${D}/zones/tasks/imports/:id`, ({ params }) => designate.imports.find((i) => i.id === params.id) ?? notFound("ZoneImport", params.id));
  r.del(`${D}/zones/tasks/imports/:id`, ({ params }) => {
    const i = designate.imports.findIndex((x) => x.id === params.id);
    if (i < 0) return notFound("ZoneImport", params.id);
    designate.imports.splice(i, 1);
  });
  r.get(`${D}/zones/tasks/exports`, ({ query }) => coll("exports", designate.exports.filter((e) => all(query) || e.project_id === state.project), false, "/v2/zones/tasks/exports"));
  r.get(`${D}/zones/tasks/exports/:id`, ({ params }) => designate.exports.find((e) => e.id === params.id) ?? notFound("ZoneExport", params.id));
  r.del(`${D}/zones/tasks/exports/:id`, ({ params }) => {
    const i = designate.exports.findIndex((x) => x.id === params.id);
    if (i < 0) return notFound("ZoneExport", params.id);
    designate.exports.splice(i, 1);
  });
  const trView = (t) => (t.project_id === state.project || isAdmin() ? { ...t, key: keys.get(t.id) } : t);
  r.get(`${D}/zones/tasks/transfer_requests`, ({ query }) => coll("transfer_requests", designate.transferRequests.filter((t) => all(query) || t.project_id === state.project || t.target_project_id === state.project || !t.target_project_id).map(trView), false, "/v2/zones/tasks/transfer_requests"));
  r.get(`${D}/zones/tasks/transfer_requests/:id`, ({ params }) => {
    const t = designate.transferRequests.find((x) => x.id === params.id);
    return t ? trView(t) : notFound("ZoneTransferRequest", params.id);
  });
  r.patch(`${D}/zones/tasks/transfer_requests/:id`, ({ params, body }) => {
    const t = designate.transferRequests.find((x) => x.id === params.id);
    if (!t) return notFound("ZoneTransferRequest", params.id);
    Object.assign(t, { description: body?.description ?? t.description, target_project_id: body?.target_project_id ?? t.target_project_id, updated_at: now() });
    return trView(t);
  });
  r.del(`${D}/zones/tasks/transfer_requests/:id`, ({ params }) => {
    const i = designate.transferRequests.findIndex((x) => x.id === params.id);
    if (i < 0) return notFound("ZoneTransferRequest", params.id);
    designate.transferRequests.splice(i, 1);
  });
  const accepts = [];
  r.get(`${D}/zones/tasks/transfer_accepts`, () => ({ transfer_accepts: accepts.filter((a) => isAdmin() || a.project_id === state.project), links: {} }));
  r.post(`${D}/zones/tasks/transfer_accepts`, ({ body }) => {
    const t = designate.transferRequests.find((x) => x.id === body?.zone_transfer_request_id);
    if (!t) return notFound("ZoneTransferRequest", body?.zone_transfer_request_id);
    if (keys.get(t.id) !== body?.key) return fail(403, "Incorrect transfer key");
    if (t.target_project_id && t.target_project_id !== state.project) return fail(403, "This transfer is meant for another project.");
    if (t.project_id === state.project) return fail(400, "A zone can't be transferred to the project that owns it.");
    const z = designate.zones.find((x) => x.id === t.zone_id);
    if (z) {
      z.project_id = state.project;
      z.transferred_at = now();
      for (const rs of designate.recordsets.filter((x) => x.zone_id === z.id)) rs.project_id = state.project;
    }
    t.status = "COMPLETE";
    const a = { id: newId("accept"), zone_transfer_request_id: t.id, zone_id: t.zone_id, status: "COMPLETE", project_id: state.project, key: body.key, created_at: now(), updated_at: null, links: {} };
    accepts.push(a);
    later(500, () => designate.transferRequests.splice(designate.transferRequests.indexOf(t), 1));
    return { __status: 201, body: a };
  });

  r.get(`${D}/zones/:id`, ({ params, query }) => {
    const bad = guardAll(query);
    if (bad) return bad;
    const z = zoneOr404(params.id, query);
    return z ? zoneView(z) : notFound("Zone", params.id);
  });
  r.patch(`${D}/zones/:id`, ({ params, query, body: b }) => {
    const z = zoneOr404(params.id, query);
    if (!z) return notFound("Zone", params.id);
    if (z.project_id !== state.project && !all(query)) return fail(403, "Only the project that owns a shared zone can change it.");
    if (z.status === "PENDING" && z.action === "DELETE") return fail(400, "Zone is being deleted");
    for (const k of ["email", "ttl", "description", "masters"]) if (b?.[k] !== undefined) z[k] = b[k];
    bumpSerial(z);
    pendingThen(z, "UPDATE");
    return { __status: 202, body: zoneView(z) };
  });
  r.del(`${D}/zones/:id`, ({ params, query }) => {
    const z = zoneOr404(params.id, query);
    if (!z) return notFound("Zone", params.id);
    if (z.project_id !== state.project && !all(query)) return fail(403, "Only the project that owns a shared zone can delete it.");
    if (designate.shares.some((s) => s.zone_id === z.id) && query.get("delete_shares") !== "true") return fail(400, "This zone is shared with other projects; stop sharing it first.");
    z.status = "PENDING";
    z.action = "DELETE";
    later(2500, () => {
      designate.zones.splice(designate.zones.indexOf(z), 1);
      designate.recordsets = designate.recordsets.filter((x) => x.zone_id !== z.id);
      designate.shares = designate.shares.filter((x) => x.zone_id !== z.id);
    });
    return { __status: 202, body: zoneView(z) };
  });
  r.post(`${D}/zones/:id/tasks/xfr`, ({ params, query }) => {
    const z = zoneOr404(params.id, query);
    if (!z) return notFound("Zone", params.id);
    if (z.type !== "SECONDARY") return fail(400, "Only secondary zones can be transferred from their masters.");
    pendingThen(z, "UPDATE", () => z.masters.some((m) => m.startsWith("198.51.100.")) && Object.assign(z, { status: "ERROR", action: "UPDATE" }), 3000);
    return { __status: 202, body: undefined };
  });
  r.post(`${D}/zones/:id/tasks/abandon`, ({ params, query }) => {
    if (!isAdmin()) return fail(403, "Policy doesn't allow abandon_zone to be performed.");
    const z = zoneOr404(params.id, query);
    if (!z) return notFound("Zone", params.id);
    designate.zones.splice(designate.zones.indexOf(z), 1);
    designate.recordsets = designate.recordsets.filter((x) => x.zone_id !== z.id);
    return { __status: 204, body: undefined };
  });
  r.post(`${D}/zones/:id/tasks/export`, ({ params, query }) => {
    const z = zoneOr404(params.id, query);
    if (!z) return notFound("Zone", params.id);
    const e = { id: newId("export"), status: "PENDING", message: null, zone_id: z.id, location: null, project_id: z.project_id, version: 1, created_at: now(), updated_at: null, links: {} };
    designate.exports.push(e);
    later(2000, () => Object.assign(e, { status: "COMPLETE", location: `designate://v2/zones/tasks/exports/${e.id}/export`, zonefile: zonefileOf(z), updated_at: now() }));
    return { __status: 202, body: e };
  });
  r.post(`${D}/zones/:id/tasks/transfer_requests`, ({ params, query, body }) => {
    const z = zoneOr404(params.id, query);
    if (!z) return notFound("Zone", params.id);
    if (designate.transferRequests.some((t) => t.zone_id === z.id && t.status === "ACTIVE")) return fail(409, "Duplicate ZoneTransferRequest");
    const t = { id: newId("transfer"), zone_id: z.id, zone_name: z.name, target_project_id: body?.target_project_id ?? null, description: body?.description ?? null, status: "ACTIVE", project_id: z.project_id, created_at: now(), updated_at: null, links: {} };
    keys.set(t.id, Math.random().toString(36).slice(2, 10).toUpperCase());
    designate.transferRequests.push(t);
    return { __status: 201, body: trView(t) };
  });
  r.get(`${D}/zones/:id/nameservers`, ({ params, query }) => (zoneOr404(params.id, query) ? { nameservers: pool().ns_records } : notFound("Zone", params.id)));
  r.get(`${D}/zones/:id/shares`, ({ params, query }) => {
    const z = zoneOr404(params.id, query);
    return z ? { shared_zones: designate.shares.filter((s) => s.zone_id === z.id), links: {} } : notFound("Zone", params.id);
  });
  r.post(`${D}/zones/:id/shares`, ({ params, query, body }) => {
    const z = zoneOr404(params.id, query);
    if (!z) return notFound("Zone", params.id);
    const target = String(body?.target_project_id ?? "").trim();
    if (!projects.some((p) => p.id === target)) return fail(400, `Project ${target} was not found.`);
    if (target === z.project_id) return fail(400, "A zone cannot be shared with the project that owns it.");
    if (designate.shares.some((s) => s.zone_id === z.id && s.target_project_id === target)) return fail(409, "Duplicate SharedZone");
    const s = { id: newId("share"), zone_id: z.id, project_id: z.project_id, target_project_id: target, created_at: now(), updated_at: null, links: {} };
    designate.shares.push(s);
    return { __status: 201, body: s };
  });
  r.del(`${D}/zones/:id/shares/:sid`, ({ params }) => {
    const i = designate.shares.findIndex((s) => s.id === params.sid);
    if (i < 0) return notFound("SharedZone", params.sid);
    if (designate.recordsets.some((x) => x.zone_id === params.id && x.project_id === designate.shares[i].target_project_id)) return fail(400, "The project still owns record sets in this zone.");
    designate.shares.splice(i, 1);
  });

  // ---------------------------------------------------------------- record sets
  const rsOf = (z) => designate.recordsets.filter((x) => x.zone_id === z.id);
  r.get(`${D}/zones/:id/recordsets`, ({ params, query }) => {
    const z = zoneOr404(params.id, query);
    if (!z) return notFound("Zone", params.id);
    const { rows, more } = filtered(rsOf(z), query, ["name", "type", "status", "data", "ttl", "description"]);
    return coll("recordsets", rows, more, `/v2/zones/${z.id}/recordsets`);
  });
  r.post(`${D}/zones/:id/recordsets`, ({ params, query, body: b }) => {
    const z = zoneOr404(params.id, query);
    if (!z) return notFound("Zone", params.id);
    if (z.type === "SECONDARY") return fail(400, "Record sets of a secondary zone come from its masters.");
    const name = String(b?.name ?? "");
    if (!(name === z.name || name.endsWith(`.${z.name}`))) return fail(400, "RecordSet is not contained within it's parent zone");
    if (!b?.records?.length) return fail(400, "Provided object does not match schema 'recordset': 'records' is too short");
    if (rsOf(z).some((x) => x.name === name && x.type === b.type)) return fail(409, "Duplicate RecordSet");
    if (b.type === "CNAME" && rsOf(z).some((x) => x.name === name)) return fail(400, "CNAME recordsets may not share a name with any other records");
    if (rsOf(z).some((x) => x.name === name && x.type === "CNAME")) return fail(400, "CNAME recordsets may not share a name with any other records");
    if (b.records.length > (quotas[z.project_id] ?? DEFAULT_QUOTA).recordset_records) return fail(413, "Quota exceeded for recordset_records.");
    const rs = { id: newId("rs"), zone_id: z.id, zone_name: z.name, project_id: state.project, name, type: b.type, records: b.records, ttl: b.ttl ?? null, status: "PENDING", action: "CREATE", description: b.description ?? null, version: 1, created_at: now(), updated_at: null, links: {} };
    designate.recordsets.push(rs);
    bumpSerial(z);
    pendingThen(rs, "CREATE");
    return { __status: 202, body: rs };
  });
  r.get(`${D}/zones/:id/recordsets/:rid`, ({ params, query }) => {
    const z = zoneOr404(params.id, query);
    return (z && rsOf(z).find((x) => x.id === params.rid)) ?? notFound("RecordSet", params.rid);
  });
  r.put(`${D}/zones/:id/recordsets/:rid`, ({ params, query, body: b }) => {
    const z = zoneOr404(params.id, query);
    const rs = z && rsOf(z).find((x) => x.id === params.rid);
    if (!rs) return notFound("RecordSet", params.rid);
    if (rs.type === "SOA" || (rs.type === "NS" && rs.name === z.name)) return fail(403, "Managed records may not be updated");
    for (const k of ["records", "ttl", "description"]) if (b?.[k] !== undefined) rs[k] = b[k];
    rs.version += 1;
    bumpSerial(z);
    pendingThen(rs, "UPDATE");
    return { __status: 202, body: rs };
  });
  r.del(`${D}/zones/:id/recordsets/:rid`, ({ params, query }) => {
    const z = zoneOr404(params.id, query);
    const rs = z && rsOf(z).find((x) => x.id === params.rid);
    if (!rs) return notFound("RecordSet", params.rid);
    if (rs.type === "SOA" || (rs.type === "NS" && rs.name === z.name)) return fail(403, "Managed records may not be deleted");
    rs.status = "PENDING";
    rs.action = "DELETE";
    later(2000, () => (designate.recordsets = designate.recordsets.filter((x) => x !== rs)));
    bumpSerial(z);
    return { __status: 202, body: rs };
  });
  r.get(`${D}/recordsets`, ({ query }) => {
    const zones = new Set(designate.zones.filter((z) => visibleZone(z, query)).map((z) => z.id));
    const { rows, more } = filtered(designate.recordsets.filter((x) => zones.has(x.zone_id)), query, ["name", "type", "status", "data", "zone_id"]);
    return coll("recordsets", rows, more, "/v2/recordsets");
  });

  // ---------------------------------------------------------------- reverse DNS of floating IPs
  const ptrOf = (f) => {
    const id = `${state.region}:${f.id}`;
    const p = designate.ptrs.find((x) => x.id === id);
    return { id, address: f.floating_ip_address, ptrdname: p?.ptrdname ?? null, ttl: p?.ttl ?? null, description: p?.description ?? null, status: p?.status ?? "ACTIVE", action: p?.action ?? "NONE", links: { self: `/v2/reverse/floatingips/${id}` } };
  };
  const myFips = () => floatingIps.filter((f) => f.project_id === state.project);
  r.get(`${D}/reverse/floatingips`, () => ({ floatingips: myFips().map(ptrOf), links: {} }));
  r.get(`${D}/reverse/floatingips/:id`, ({ params }) => {
    const f = myFips().find((x) => `${state.region}:${x.id}` === params.id);
    return f ? ptrOf(f) : notFound("FloatingIP", params.id);
  });
  r.patch(`${D}/reverse/floatingips/:id`, ({ params, body: b }) => {
    const f = myFips().find((x) => `${state.region}:${x.id}` === params.id);
    if (!f) return notFound("FloatingIP", params.id);
    if (b?.ptrdname && !String(b.ptrdname).endsWith(".")) return fail(400, "ptrdname must be a fully qualified name (end with a dot).");
    let p = designate.ptrs.find((x) => x.id === params.id);
    if (!p) designate.ptrs.push((p = { id: params.id, address: f.floating_ip_address }));
    Object.assign(p, { ptrdname: b?.ptrdname ?? null, ttl: b?.ptrdname ? b.ttl ?? p.ttl ?? 3600 : null, description: b?.ptrdname ? b.description ?? p.description ?? null : null });
    pendingThen(p, b?.ptrdname ? "UPDATE" : "DELETE", null, 2000);
    return { __status: 202, body: ptrOf(f) };
  });

  // ---------------------------------------------------------------- admin settings
  const adminOnly = (what) => fail(403, `Policy doesn't allow ${what} to be performed.`);
  const simple = (path, key, store, { what, make, check }) => {
    r.get(`${D}/${path}`, ({ query }) => {
      if (!isAdmin()) return adminOnly(`find_${path}`);
      const { rows, more } = filtered(designate[store], query, ["name", "pattern", "algorithm", "scope"]);
      return coll(key, rows, more, `/v2/${path}`);
    });
    r.get(`${D}/${path}/:id`, ({ params }) => (isAdmin() ? designate[store].find((x) => x.id === params.id) ?? notFound(what, params.id) : adminOnly(`get_${what}`)));
    if (!make) return;
    r.post(`${D}/${path}`, ({ body }) => {
      if (!isAdmin()) return adminOnly(`create_${what}`);
      const bad = check?.(body, null);
      if (bad) return bad;
      const x = { id: newId(what), ...make(body), created_at: now(), updated_at: null, links: {} };
      designate[store].push(x);
      return { __status: 201, body: x };
    });
    r.patch(`${D}/${path}/:id`, ({ params, body }) => {
      if (!isAdmin()) return adminOnly(`update_${what}`);
      const x = designate[store].find((y) => y.id === params.id);
      if (!x) return notFound(what, params.id);
      const bad = check?.(body, x);
      if (bad) return bad;
      Object.assign(x, body, { updated_at: now() });
      return x;
    });
    r.del(`${D}/${path}/:id`, ({ params }) => {
      if (!isAdmin()) return adminOnly(`delete_${what}`);
      const i = designate[store].findIndex((y) => y.id === params.id);
      if (i < 0) return notFound(what, params.id);
      designate[store].splice(i, 1);
    });
  };
  simple("tlds", "tlds", "tlds", {
    what: "tld",
    make: (b) => ({ name: b.name, description: b.description ?? null }),
    check: (b, x) => (b?.name && designate.tlds.some((t) => t.name === b.name && t !== x) ? fail(409, "Duplicate Tld") : b?.name !== undefined && !/^[a-z0-9-]+(\.[a-z0-9-]+)*$/i.test(b.name) ? fail(400, "Invalid TLD name") : null),
  });
  simple("tsigkeys", "tsigkeys", "tsigkeys", {
    what: "tsigkey",
    make: (b) => ({ name: b.name, algorithm: b.algorithm, secret: b.secret, scope: b.scope, resource_id: b.resource_id }),
    check: (b, x) => (b?.name && designate.tsigkeys.some((t) => t.name === b.name && t !== x) ? fail(409, "Duplicate TsigKey") : null),
  });
  simple("blacklists", "blacklists", "blacklists", {
    what: "blacklist",
    make: (b) => ({ pattern: b.pattern, description: b.description ?? null }),
    check: (b) => {
      try {
        if (b?.pattern !== undefined) new RegExp(b.pattern);
      } catch {
        return fail(400, "Invalid regular expression");
      }
      return null;
    },
  });
  simple("pools", "pools", "pools", { what: "pool" });
  r.get(`${D}/service_statuses`, () => (isAdmin() ? { service_statuses: designate.serviceStatuses, links: {} } : adminOnly("find_service_statuses")));
  r.get(`${D}/quotas/:pid`, ({ params }) => (isAdmin() || params.pid === state.project ? { ...DEFAULT_QUOTA, ...(quotas[params.pid] ?? {}) } : adminOnly("get_quotas")));
  r.patch(`${D}/quotas/:pid`, ({ params, body }) => {
    if (!isAdmin()) return adminOnly("set_quota");
    for (const [k, v] of Object.entries(body ?? {})) if (!(k in DEFAULT_QUOTA) || !Number.isInteger(Number(v)) || Number(v) < -1) return fail(400, `Invalid quota ${k}=${v}`);
    quotas[params.pid] = { ...DEFAULT_QUOTA, ...(quotas[params.pid] ?? {}), ...Object.fromEntries(Object.entries(body ?? {}).map(([k, v]) => [k, Number(v)])) };
    return quotas[params.pid];
  });
  r.del(`${D}/quotas/:pid`, ({ params }) => {
    if (!isAdmin()) return adminOnly("reset_quotas");
    delete quotas[params.pid];
  });
};

// ------------------------------------------------------------------ seed: a share, an import, an export, a transfer
{
  const web = designate.zones.find((z) => z.name === "web.example.com.");
  const internal = designate.zones.find((z) => z.name === "internal.example.com.");
  if (web && !designate.shares.length) designate.shares.push({ id: uuid("share:web-staging"), zone_id: web.id, project_id: web.project_id, target_project_id: P.staging, created_at: isoMicro(20 * 1440), updated_at: null, links: {} });
  if (!designate.imports.length) {
    designate.imports.push({ id: uuid("import:legacy"), status: "COMPLETE", message: "internal.example.com. imported", zone_id: internal?.id ?? null, project_id: P["web-platform"], version: 2, created_at: isoMicro(180 * 1440), updated_at: isoMicro(180 * 1440), links: {} });
    designate.imports.push({ id: uuid("import:broken"), status: "ERROR", message: "An SOA record is required.", zone_id: null, project_id: P["web-platform"], version: 2, created_at: isoMicro(3 * 1440), updated_at: isoMicro(3 * 1440), links: {} });
  }
  if (!designate.exports.length && web) designate.exports.push({ id: uuid("export:web"), status: "COMPLETE", message: null, zone_id: web.id, location: `designate://v2/zones/tasks/exports/${uuid("export:web")}/export`, project_id: web.project_id, version: 2, created_at: isoMicro(1440), updated_at: isoMicro(1440), links: {} });
  const lake = designate.zones.find((z) => z.name === "lake.example.org.");
  if (!designate.transferRequests.length && lake) {
    const t = { id: uuid("transfer:lake"), zone_id: lake.id, zone_name: lake.name, target_project_id: P["web-platform"], description: "Hand lake.example.org over to the web team", status: "ACTIVE", project_id: lake.project_id, created_at: isoMicro(0.5 * 1440), updated_at: null, links: {} };
    designate.transferRequests.push(t);
    keys.set(t.id, "K7Q2M9XD");
  }
}
