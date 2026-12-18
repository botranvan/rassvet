// Glance: Rassvet's /image routes (lists by view, members, metadefs) and the passthrough the
// admin metadata definitions page uses. The metadefs catalog is the one bundled with the server.
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { I, imageMembers, images, iso, isAdmin, MiB, GiB, P, S, state, uuid } from "../data.mjs";
import { fail, newId, notFound } from "../rest.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../../..");
const dir = `${root}/crates/server/metadefs`;
const namespaces = readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => ({ visibility: "public", protected: true, owner: P.admin, created_at: iso(400 * 24 * 60), updated_at: iso(400 * 24 * 60), ...JSON.parse(readFileSync(join(dir, f), "utf8")) }));

// Instance snapshots (Nova sets image_type=snapshot).
const snap = (name, s, extra = {}) =>
  images.push({ ...I["ubuntu-24.04"], id: uuid(`image:${name}`), name, visibility: "private", owner: s.tenant_id, image_type: "snapshot", instance_uuid: s.id, base_image_ref: I["ubuntu-24.04"].id, user_id: s.user_id, size: 2.6 * GiB, virtual_size: 40 * GiB, min_disk: 40, description: null, tags: [], created_at: iso(12 * 24 * 60), updated_at: iso(12 * 24 * 60), checksum: uuid(`md5:${name}`).replace(/-/g, ""), os_hash_value: uuid(`sha:${name}`).replace(/-/g, "").repeat(4), self: `/v2/images/${uuid(`image:${name}`)}`, file: `/v2/images/${uuid(`image:${name}`)}/file`, ...extra });
snap("web-01-before-nginx-1.27", S.web01, { block_device_mapping: JSON.stringify([{ source_type: "snapshot", destination_type: "volume", device_name: "/dev/vda", boot_index: 0, volume_size: 40, delete_on_termination: true }]), root_device_name: "/dev/vda", bdm_v2: "True", size: 0, disk_format: "qcow2" });
snap("db-01-2026-12-01", S.db01, { created_at: iso(17 * 24 * 60), updated_at: iso(17 * 24 * 60) });
// Shared by the staging project with web-platform ("Shared with me").
snap("stg-web-01-golden", S.stg1, { visibility: "shared", description: "Golden image of the staging web server", created_at: iso(6 * 24 * 60), updated_at: iso(6 * 24 * 60) });
imageMembers[uuid("image:stg-web-01-golden")] = [{ member_id: P["web-platform"], status: "accepted" }];
snap("train-a100-01-checkpoint", S.gpu1, { owner: P["ml-research"], size: 31 * GiB, status: "saving" });
images.push({ ...I["cirros-0.6.3"], id: uuid("image:importing"), name: "rocky-10-upload", status: "importing", owner: P["web-platform"], visibility: "private", size: 210 * MiB, protected: false, description: "web-download import running", os_glance_import_task: uuid("task:import"), self: `/v2/images/${uuid("image:importing")}` });

const imgs = () => images;
/** What the signed-in project sees without filters (Glance's default list). */
const visible = (i) =>
  isAdmin() || i.owner === state.project || i.visibility === "public" || (i.visibility === "shared" && (imageMembers[i.id] ?? []).some((m) => m.member_id === state.project && m.status === "accepted"));

function list(q) {
  let rows = imgs();
  const hidden = q.get("hidden") === "true";
  rows = rows.filter((i) => !!i.os_hidden === hidden);
  const status = q.get("status");
  if (status) rows = rows.filter((i) => i.status === status);
  const t = q.get("image_type");
  if (t === "snapshot") rows = rows.filter((i) => i.image_type === "snapshot");
  if (t === "image") rows = rows.filter((i) => i.image_type !== "snapshot");
  switch (q.get("view") ?? "all") {
    case "project": rows = rows.filter((i) => i.owner === state.project); break;
    case "public": rows = rows.filter((i) => i.visibility === "public"); break;
    case "community": rows = rows.filter((i) => i.visibility === "community"); break;
    case "shared":
      rows = rows.flatMap((i) => {
        const m = i.visibility === "shared" && i.owner !== state.project && (imageMembers[i.id] ?? []).find((x) => x.member_id === state.project);
        return m ? [{ ...i, member_status: m.status }] : [];
      });
      break;
    case "all": {
      rows = rows.filter((i) => visible(i) && (isAdmin() || i.visibility !== "community"));
      const owner = q.get("owner");
      if (owner) rows = rows.filter((i) => i.owner === owner);
      break;
    }
    default: return fail(400, `unknown view '${q.get("view")}'`);
  }
  return { images: rows, truncated: false };
}
const member = (imageId, m) => ({ image_id: imageId, member_id: m.member_id, status: m.status, created_at: iso(30 * 24 * 60), updated_at: iso(20 * 24 * 60), schema: "/v2/schemas/member" });
const find = (id) => images.find((i) => i.id === id);
const CORE = new Set(["name", "visibility", "protected", "os_hidden", "min_disk", "min_ram", "tags", "disk_format", "container_format"]);

function normalize(ns, resourceType) {
  const assoc = (ns.resource_type_associations ?? []).find((r) => r.name === resourceType);
  const prefix = assoc?.prefix ?? "";
  const props = (o) => Object.fromEntries(Object.entries(o ?? {}).map(([k, v]) => [`${prefix}${k}`, v]));
  return { namespace: ns.namespace, display_name: ns.display_name, description: ns.description, properties: props(ns.properties), objects: (ns.objects ?? []).map((o) => ({ name: o.name, description: o.description, properties: props(o.properties) })), properties_target: assoc?.properties_target ?? null };
}

export default (r) => {
  r.get("/image/info", () => ({ import_methods: ["glance-direct", "web-download", "copy-image"], stores: [{ id: "ceph", description: "Ceph RBD (NVMe pool)", default: true }, { id: "ceph-hdd", description: "Ceph RBD (HDD pool, for archives)" }] }));
  r.get("/image/metadefs", ({ query: q }) => {
    const rt = q.get("resource_type") || "OS::Glance::Image";
    const target = q.get("target");
    const list = namespaces
      .filter((n) => rt === "OS::Glance::Image" ? (n.resource_type_associations ?? []).some((a) => a.name === rt) || n.namespace === "OS::Glance::CommonImageProperties" : (n.resource_type_associations ?? []).some((a) => a.name === rt))
      .map((n) => normalize(n, rt))
      .filter((n) => !target || n.properties_target === target)
      .sort((a, b) => (a.display_name ?? a.namespace).toLowerCase().localeCompare((b.display_name ?? b.namespace).toLowerCase()));
    return { source: "cloud", namespaces: list };
  });
  r.get("/image/images", ({ query: q }) => list(q));
  r.post("/image/images", ({ body: b }) => {
    if (!b?.name?.trim()) return fail(400, "an image needs a name");
    if (b.visibility === "public" && !isAdmin()) return fail(403, "the admin role is required");
    const id = newId("image");
    const i = { ...I["cirros-0.6.3"], id, name: b.name.trim(), disk_format: b.disk_format, container_format: b.container_format ?? "bare", visibility: b.visibility ?? "private", min_disk: b.min_disk ?? 0, min_ram: b.min_ram ?? 0, protected: !!b.protected, tags: b.tags ?? [], ...(b.properties ?? {}), owner: state.project, status: "queued", size: null, virtual_size: null, checksum: null, os_hash_value: null, created_at: iso(0), updated_at: iso(0), self: `/v2/images/${id}`, file: `/v2/images/${id}/file`, description: b.properties?.description ?? null, os_distro: b.properties?.os_distro, os_type: b.properties?.os_type };
    images.push(i);
    return { __status: 201, body: i };
  });
  r.get("/image/images/:id", ({ params }) => find(params.id) ?? notFound("Image", params.id));
  r.patch("/image/images/:id", ({ params, body }) => {
    const i = find(params.id);
    if (!i) return notFound("Image", params.id);
    if (body?.core?.visibility === "public" && !isAdmin()) return fail(403, "the admin role is required");
    Object.assign(i, body?.core ?? {}, body?.set ?? {}, { updated_at: iso(0) });
    for (const k of body?.unset ?? []) if (!CORE.has(k)) delete i[k];
    return i;
  });
  r.del("/image/images/:id", ({ params }) => {
    const i = find(params.id);
    if (!i) return notFound("Image", params.id);
    if (i.protected) return fail(403, `Image ${i.id} is protected and cannot be deleted.`);
    images.splice(images.indexOf(i), 1);
  });
  r.post("/image/images/:id/deactivate", ({ params }) => {
    const i = find(params.id);
    if (!i) return notFound("Image", params.id);
    i.status = "deactivated";
  });
  r.post("/image/images/:id/reactivate", ({ params }) => {
    const i = find(params.id);
    if (!i) return notFound("Image", params.id);
    i.status = "active";
  });
  r.put("/image/images/:id/file", ({ params, req }) => {
    const i = find(params.id);
    if (!i) return notFound("Image", params.id);
    Object.assign(i, { status: "active", size: Number(req.headers["content-length"] ?? 0) || 512 * MiB, virtual_size: 10 * GiB, checksum: uuid(`md5:${i.id}`).replace(/-/g, ""), updated_at: iso(0) });
  });
  r.get("/image/images/:id/file", ({ params, res }) => {
    const i = find(params.id);
    if (!i) return notFound("Image", params.id);
    res.writeHead(200, { "content-type": "application/octet-stream", "content-disposition": `attachment; filename="${i.name}.${i.disk_format}"` });
    res.end(Buffer.alloc(1024));
  });
  r.post("/image/images/:id/import", ({ params }) => {
    const i = find(params.id);
    if (!i) return notFound("Image", params.id);
    i.status = "importing";
    setTimeout(() => Object.assign(i, { status: "active", size: 600 * MiB, virtual_size: 10 * GiB }), 8000);
    return { __status: 202, body: undefined };
  });
  r.get("/image/images/:id/members", ({ params }) => ({ members: (imageMembers[params.id] ?? []).map((m) => member(params.id, m)), schema: "/v2/schemas/members" }));
  r.post("/image/images/:id/members", ({ params, body }) => {
    const list = (imageMembers[params.id] ??= []);
    if (list.some((m) => m.member_id === body?.member)) return fail(409, `Member ${body.member} already exists.`);
    const m = { member_id: body.member, status: "pending" };
    list.push(m);
    const i = find(params.id);
    if (i && i.visibility === "private") i.visibility = "shared";
    return member(params.id, m);
  });
  r.put("/image/images/:id/members/:member", ({ params, body }) => {
    const m = (imageMembers[params.id] ?? []).find((x) => x.member_id === params.member);
    if (!m) return notFound("Member", params.member);
    m.status = body?.status ?? m.status;
    return member(params.id, m);
  });
  r.del("/image/images/:id/members/:member", ({ params }) => {
    imageMembers[params.id] = (imageMembers[params.id] ?? []).filter((x) => x.member_id !== params.member);
  });

  // ------------------------------------------------------------------ passthrough (admin metadefs, v2 images)
  const G = "/os/image";
  r.get(`${G}/v2/images`, ({ query: q }) => ({ images: images.filter(visible).slice(0, Number(q.get("limit") ?? 1000)) }));
  r.get(`${G}/metadefs/resource_types`, () => ({ resource_types: [...new Set(namespaces.flatMap((n) => (n.resource_type_associations ?? []).map((a) => a.name)))].sort().map((name) => ({ name, created_at: iso(400 * 24 * 60) })) }));
  r.get(`${G}/metadefs/namespaces`, ({ query: q }) => {
    const rt = q.get("resource_types");
    return { namespaces: namespaces.filter((n) => !rt || (n.resource_type_associations ?? []).some((a) => rt.split(",").includes(a.name))).map(({ properties, objects, ...n }) => n), schema: "/v2/schemas/metadefs/namespaces", first: "/v2/metadefs/namespaces" };
  });
  const ns = (name) => namespaces.find((n) => n.namespace === name);
  r.post(`${G}/metadefs/namespaces`, ({ body }) => {
    if (ns(body?.namespace)) return fail(409, `Namespace ${body.namespace} already exists`);
    const n = { visibility: "private", protected: false, owner: state.project, created_at: iso(0), updated_at: iso(0), resource_type_associations: [], properties: {}, objects: [], ...body };
    namespaces.push(n);
    return { __status: 201, body: n };
  });
  r.get(`${G}/metadefs/namespaces/:ns`, ({ params }) => ns(params.ns) ?? notFound("Namespace", params.ns));
  r.put(`${G}/metadefs/namespaces/:ns`, ({ params, body }) => {
    const n = ns(params.ns);
    if (!n) return notFound("Namespace", params.ns);
    Object.assign(n, body, { updated_at: iso(0) });
    return n;
  });
  r.del(`${G}/metadefs/namespaces/:ns`, ({ params }) => {
    const n = ns(params.ns);
    if (!n) return notFound("Namespace", params.ns);
    if (n.protected) return fail(403, `Namespace ${n.namespace} is protected and cannot be deleted.`);
    namespaces.splice(namespaces.indexOf(n), 1);
  });
  for (const coll of ["properties", "objects"]) {
    r.post(`${G}/metadefs/namespaces/:ns/${coll}`, ({ params, body }) => {
      const n = ns(params.ns);
      if (!n) return notFound("Namespace", params.ns);
      if (coll === "properties") (n.properties ??= {})[body.name] = { ...body, name: undefined };
      else (n.objects ??= []).push(body);
      return { __status: 201, body };
    });
    r.put(`${G}/metadefs/namespaces/:ns/${coll}/:name`, ({ params, body }) => {
      const n = ns(params.ns);
      if (!n) return notFound("Namespace", params.ns);
      if (coll === "properties") {
        delete n.properties[params.name];
        n.properties[body.name] = { ...body, name: undefined };
      } else n.objects = n.objects.map((o) => (o.name === params.name ? body : o));
      return body;
    });
    r.del(`${G}/metadefs/namespaces/:ns/${coll}/:name`, ({ params }) => {
      const n = ns(params.ns);
      if (!n) return notFound("Namespace", params.ns);
      if (coll === "properties") delete n.properties[params.name];
      else n.objects = n.objects.filter((o) => o.name !== params.name);
    });
  }
  r.get(`${G}/metadefs/namespaces/:ns/resource_types`, ({ params }) => ({ resource_type_associations: ns(params.ns)?.resource_type_associations ?? [] }));
  r.post(`${G}/metadefs/namespaces/:ns/resource_types`, ({ params, body }) => {
    const n = ns(params.ns);
    if (!n) return notFound("Namespace", params.ns);
    (n.resource_type_associations ??= []).push({ ...body, created_at: iso(0) });
    return { __status: 201, body };
  });
  r.del(`${G}/metadefs/namespaces/:ns/resource_types/:name`, ({ params }) => {
    const n = ns(params.ns);
    if (n) n.resource_type_associations = (n.resource_type_associations ?? []).filter((a) => a.name !== params.name);
  });
};
