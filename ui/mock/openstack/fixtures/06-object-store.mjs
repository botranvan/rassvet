// Swift (Ceph RGW) through Rassvet's /object-store routes: account, containers, objects with
// pseudo-folders, metadata, temp URLs, copy/move, account quotas (admin).
import { GiB, isAdmin, iso, state, swift, swiftQuota, uuid } from "../data.mjs";
import { fail, notFound } from "../rest.mjs";

// Objects as records: { name, bytes, content_type, last_modified, hash, metadata, delete_at }.
const store = {};
function account(pid = state.project) {
  if (!store[pid]) {
    store[pid] = (swift[pid] ?? []).map((c) => ({
      name: c.name, read_acl: c.read_acl, write_acl: c.write_acl, policy: c.policy, created: iso(c.created * 24 * 60), quota_bytes: c.quota ?? null, quota_count: null, versions_location: null, history_location: c.versions ?? null, metadata: c.name === "static-assets" ? { "web-index": "index.html" } : {},
      objects: c.objects.map(([name, bytes, type], i) => ({ name, bytes: Math.round(bytes), content_type: type, last_modified: iso((c.created - 1) * 24 * 60 * ((i % 7) + 1) / 7).replace("Z", ".000000"), hash: uuid(`etag:${c.name}/${name}`).replace(/-/g, ""), metadata: name.endsWith(".zst") ? { "pg-version": "16.4" } : {}, delete_at: name.includes("2026-11-30") ? Math.floor(Date.now() / 1000) + 9 * 86400 : null })),
    }));
  }
  return store[pid];
}
const stats = (pid = state.project) => {
  const cs = account(pid);
  const by = {};
  for (const c of cs) by[c.policy] = (by[c.policy] ?? 0) + c.objects.reduce((a, o) => a + o.bytes, 0);
  return { containers: cs.length, objects: cs.reduce((a, c) => a + c.objects.length, 0), bytes: Object.values(by).reduce((a, b) => a + b, 0), quota_bytes: swiftQuota[pid] ?? null, has_temp_url_key: true, bytes_by_policy: by, metadata: {} };
};
const cont = (name) => account().find((c) => c.name === name);
const sizeOf = (c) => c.objects.reduce((a, o) => a + o.bytes, 0);
const meta = (c) => ({
  name: c.name, objects: c.objects.length, bytes: sizeOf(c), read_acl: c.read_acl, write_acl: c.write_acl, storage_policy: c.policy, history_location: c.history_location, versions_location: c.versions_location,
  quota_bytes: c.quota_bytes, quota_count: c.quota_count, has_temp_url_key: true, last_modified: c.created, metadata: c.metadata,
});

export default (r) => {
  r.get("/object-store/info", () => ({
    endpoint: `https://s3.hanoi.example.com/swift/v1/AUTH_${state.project}`, account: stats(),
    capabilities: { swift: { version: "18.2.4 (Ceph RGW)", policies: [{ name: "default", default: true }, { name: "cold", aliases: "cold, archive" }], max_file_size: 5 * GiB, container_listing_limit: 10000, max_object_name_length: 1024 }, tempurl: { methods: ["GET", "HEAD", "PUT", "POST", "DELETE"] }, bulk_delete: { max_deletes_per_request: 10000 }, slo: { max_manifest_segments: 1000 }, versioned_writes: {}, account_quotas: {}, container_quotas: {} },
  }));
  r.get("/object-store/containers", ({ query: q }) => {
    let list = account().map((c) => ({ name: c.name, count: c.objects.length, bytes: sizeOf(c), last_modified: c.created.replace("Z", ".000000") })).sort((a, b) => a.name.localeCompare(b.name));
    const marker = q.get("marker");
    if (marker) list = list.filter((c) => c.name > marker);
    const prefix = q.get("prefix");
    if (prefix) list = list.filter((c) => c.name.startsWith(prefix));
    return { containers: list.slice(0, Number(q.get("limit") ?? 10000)) };
  });
  r.get("/object-store/containers/:c", ({ params }) => (cont(params.c) ? meta(cont(params.c)) : notFound("Container", params.c)));
  r.put("/object-store/containers/:c", ({ params, body }) => {
    if (cont(params.c)) return fail(409, `Container ${params.c} already exists`);
    account().push({ name: params.c, read_acl: body?.public ? ".r:*,.rlistings" : null, write_acl: null, policy: body?.storage_policy ?? "default", created: iso(0), quota_bytes: null, quota_count: null, versions_location: null, history_location: body?.history_location ?? null, metadata: body?.metadata ?? {}, objects: [] });
    return { __status: 201, body: undefined };
  });
  r.post("/object-store/containers/:c", ({ params, body }) => {
    const c = cont(params.c);
    if (!c) return notFound("Container", params.c);
    const b = body ?? {};
    if ("public" in b) c.read_acl = b.public ? ".r:*,.rlistings" : null;
    for (const k of ["read_acl", "write_acl", "quota_bytes", "quota_count", "history_location", "versions_location"]) if (k in b) c[k] = b[k];
    if (b.metadata) c.metadata = { ...c.metadata, ...b.metadata };
    for (const k of b.remove_metadata ?? []) delete c.metadata[k];
    return undefined;
  });
  r.del("/object-store/containers/:c", ({ params, query: q }) => {
    const c = cont(params.c);
    if (!c) return notFound("Container", params.c);
    if (c.objects.length && q.get("recursive") !== "true") return fail(409, "There was a conflict when trying to complete your request: the container is not empty.");
    const n = c.objects.length;
    account().splice(account().indexOf(c), 1);
    return { deleted_objects: n };
  });
  r.get("/object-store/containers/:c/objects", ({ params, query: q }) => {
    const c = cont(params.c);
    if (!c) return notFound("Container", params.c);
    const prefix = q.get("prefix") ?? "";
    const delim = q.get("delimiter");
    const marker = q.get("marker") ?? "";
    const out = [];
    const seen = new Set();
    for (const o of [...c.objects].sort((a, b) => a.name.localeCompare(b.name))) {
      if (!o.name.startsWith(prefix)) continue;
      const rest = o.name.slice(prefix.length);
      if (delim && rest.includes(delim)) {
        const sub = prefix + rest.slice(0, rest.indexOf(delim) + 1);
        if (!seen.has(sub)) {
          seen.add(sub);
          out.push({ subdir: sub });
        }
        continue;
      }
      out.push({ name: o.name, bytes: o.bytes, content_type: o.content_type, last_modified: o.last_modified, hash: o.hash });
    }
    const key = (e) => e.subdir ?? e.name;
    return { objects: out.sort((a, b) => key(a).localeCompare(key(b))).filter((e) => key(e) > marker).slice(0, Number(q.get("limit") ?? 10000)) };
  });
  r.get("/object-store/containers/:c/objects/*", ({ params, res }) => {
    const c = cont(params.c);
    const o = c?.objects.find((x) => x.name === params.rest);
    if (!o) return notFound("Object", params.rest);
    res.writeHead(200, { "content-type": o.content_type, "content-disposition": `attachment; filename="${o.name.split("/").pop()}"` });
    res.end(o.content_type.startsWith("text/") ? `mock content of ${o.name}\n` : Buffer.alloc(256));
  });
  r.put("/object-store/containers/:c/objects/*", ({ params, req, body }) => {
    const c = cont(params.c);
    if (!c) return notFound("Container", params.c);
    const len = Number(req.headers["content-length"] ?? (typeof body === "string" ? body.length : 0));
    const o = { name: params.rest, bytes: len, content_type: req.headers["content-type"] ?? "application/octet-stream", last_modified: iso(0).replace("Z", ".000000"), hash: uuid(`etag:${params.rest}:${Date.now()}`).replace(/-/g, ""), metadata: {}, delete_at: null };
    c.objects = c.objects.filter((x) => x.name !== o.name);
    c.objects.push(o);
    return { __status: 201, body: undefined };
  });
  r.del("/object-store/containers/:c/objects/*", ({ params }) => {
    const c = cont(params.c);
    if (!c?.objects.some((x) => x.name === params.rest)) return notFound("Object", params.rest);
    c.objects = c.objects.filter((x) => x.name !== params.rest);
  });
  r.post("/object-store/containers/:c/folders", ({ params, body }) => {
    const c = cont(params.c);
    if (!c) return notFound("Container", params.c);
    const p = String(body?.path ?? "").replace(/\/?$/, "/");
    c.objects.push({ name: p, bytes: 0, content_type: "application/directory", last_modified: iso(0).replace("Z", ".000000"), hash: "d41d8cd98f00b204e9800998ecf8427e", metadata: {}, delete_at: null });
    return { __status: 201, body: undefined };
  });
  r.post("/object-store/containers/:c/delete-prefix", ({ params, body }) => {
    const c = cont(params.c);
    if (!c) return notFound("Container", params.c);
    const before = c.objects.length;
    c.objects = c.objects.filter((x) => !x.name.startsWith(body?.prefix ?? "\u0000"));
    return { deleted_objects: before - c.objects.length };
  });
  r.get("/object-store/containers/:c/meta/*", ({ params }) => {
    const o = cont(params.c)?.objects.find((x) => x.name === params.rest);
    if (!o) return notFound("Object", params.rest);
    return { name: o.name, content_type: o.content_type, bytes: o.bytes, etag: o.hash, last_modified: new Date(o.last_modified.replace(/\.\d+$/, "Z")).toUTCString(), delete_at: o.delete_at, static_large_object: false, manifest: null, metadata: o.metadata };
  });
  r.post("/object-store/containers/:c/meta/*", ({ params, body }) => {
    const o = cont(params.c)?.objects.find((x) => x.name === params.rest);
    if (!o) return notFound("Object", params.rest);
    if (body?.content_type) o.content_type = body.content_type;
    if (body?.metadata) o.metadata = body.metadata;
    if ("delete_at" in (body ?? {})) o.delete_at = body.delete_at;
    return undefined;
  });
  r.post("/object-store/containers/:c/tempurl/*", ({ params, body }) => {
    const expires = Math.floor(Date.now() / 1000) + Number(body?.seconds ?? 3600);
    return { url: `https://s3.hanoi.example.com/swift/v1/AUTH_${state.project}/${encodeURIComponent(params.c)}/${params.rest.split("/").map(encodeURIComponent).join("/")}?temp_url_sig=${uuid(`sig:${params.rest}:${expires}`).replace(/-/g, "")}&temp_url_expires=${expires}`, expires };
  });
  r.post("/object-store/copy", ({ body }) => {
    const from = cont(body?.from?.container);
    const to = cont(body?.to?.container);
    const o = from?.objects.find((x) => x.name === body?.from?.object);
    if (!o || !to) return notFound("Object", body?.from?.object);
    to.objects = to.objects.filter((x) => x.name !== body.to.object);
    to.objects.push({ ...o, name: body.to.object, last_modified: iso(0).replace("Z", ".000000") });
    if (body.move) from.objects = from.objects.filter((x) => x !== o);
    return undefined;
  });
  r.get("/object-store/accounts/:project", ({ params }) => (isAdmin() ? { project_id: params.project, account: swift[params.project] || store[params.project] ? stats(params.project) : { ...stats(params.project), containers: 0, objects: 0, bytes: 0 } } : fail(403, "the admin role is required")));
  r.post("/object-store/accounts/:project", ({ params, body }) => {
    if (!isAdmin()) return fail(403, "the admin role is required");
    swiftQuota[params.project] = body?.quota_bytes ?? null;
    return undefined;
  });
};
