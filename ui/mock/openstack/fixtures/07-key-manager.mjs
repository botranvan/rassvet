// Barbican: secrets (payload through Rassvet's /key-manager route), metadata, ACLs, containers,
// orders and quotas.
import { isAdmin, iso, me, secretAcls, secretContainers, secretMeta, secrets, orders, state } from "../data.mjs";
import { fail, newId, notFound } from "../rest.mjs";

const B = "/os/key-manager";
const ref = (kind, id) => `https://barbican.hanoi.example.com:9311/v1/${kind}/${id}`;
const stamp = () => iso(0).replace("Z", "");
const pub = ({ project, payload, id, ...s }) => s;
const mine = (list) => list.filter((x) => x.project === state.project);

/** Barbican lists: limit/offset, `total`, name filter, sort=field:dir. */
function bList(rows, q, key) {
  const name = q.get("name");
  if (name) rows = rows.filter((x) => (x.name ?? "").toLowerCase().includes(name.toLowerCase()));
  for (const k of ["secret_type", "type", "status", "algorithm"]) if (q.get(k)) rows = rows.filter((x) => x[k] === q.get(k));
  const sort = q.get("sort");
  if (sort) {
    const [f, d] = sort.split(":");
    rows = [...rows].sort((a, b) => String(a[f] ?? "").localeCompare(String(b[f] ?? "")) * (d === "desc" ? -1 : 1));
  }
  const total = rows.length;
  const offset = Number(q.get("offset") ?? 0);
  const limit = q.get("all_pages") ? total : Number(q.get("limit") ?? 10);
  return { [key]: rows.slice(offset, offset + limit), total };
}

export const quotas = { defaults: { secrets: -1, orders: -1, containers: -1, consumers: -1, cas: -1 }, projects: {} };

export default (r) => {
  // ------------------------------------------------------------------ secrets
  r.get(`${B}/secrets`, ({ query: q }) => {
    const out = bList(mine(secrets), q, "secrets");
    return { ...out, secrets: out.secrets.map(pub) };
  });
  r.post(`${B}/secrets`, ({ body: b }) => {
    const id = newId("secret");
    const s = { id, project: state.project, secret_ref: ref("secrets", id), name: b?.name ?? null, status: "ACTIVE", secret_type: b?.secret_type ?? "opaque", algorithm: b?.algorithm ?? null, bit_length: b?.bit_length ?? null, mode: b?.mode ?? null, expiration: b?.expiration ?? null, created: stamp(), updated: stamp(), creator_id: me().id, content_types: b?.payload ? { default: b.payload_content_type ?? "text/plain" } : null, payload: b?.payload ?? null };
    secrets.push(s);
    return { __status: 201, body: { secret_ref: s.secret_ref } };
  });
  const find = (id) => mine(secrets).find((s) => s.id === id);
  r.get(`${B}/secrets/:id`, ({ params }) => (find(params.id) ? pub(find(params.id)) : notFound("Secret", params.id)));
  r.del(`${B}/secrets/:id`, ({ params }) => {
    const s = find(params.id);
    if (!s) return notFound("Secret", params.id);
    secrets.splice(secrets.indexOf(s), 1);
  });
  r.get(`${B}/secrets/:id/metadata`, ({ params }) => (find(params.id) ? { metadata: secretMeta[params.id] ?? {} } : notFound("Secret", params.id)));
  r.put(`${B}/secrets/:id/metadata`, ({ params, body }) => {
    secretMeta[params.id] = body?.metadata ?? {};
    return { metadata: secretMeta[params.id] };
  });
  r.get("/key-manager/secrets/:id/payload", ({ params }) => {
    const s = find(params.id);
    if (!s) return notFound("Secret", params.id);
    if (!s.payload) return fail(404, "No payload: this secret has no data yet.");
    const ct = s.content_types?.default ?? "text/plain";
    const text = ct.startsWith("text/") || ct.includes("json") || ct.includes("pkix") || ct.includes("pkcs8");
    return { content_type: ct, encoding: text ? "text" : "base64", payload: s.payload };
  });
  r.put("/key-manager/secrets/:id/payload", ({ params, body }) => {
    const s = find(params.id);
    if (!s) return notFound("Secret", params.id);
    if (s.payload) return fail(409, "Secret already has data, cannot modify it.");
    s.payload = body?.payload ?? "";
    s.content_types = { default: body?.content_type ?? "text/plain" };
    return undefined;
  });
  for (const kind of ["secrets", "containers"]) {
    r.get(`${B}/${kind}/:id/acl`, ({ params }) => secretAcls[params.id] ?? { read: { "project-access": true } });
    r.put(`${B}/${kind}/:id/acl`, ({ params, body }) => {
      secretAcls[params.id] = { read: { ...(body?.read ?? {}), created: stamp(), updated: stamp() } };
      return { acl_ref: ref(`${kind}/${params.id}`, "acl") };
    });
    r.patch(`${B}/${kind}/:id/acl`, ({ params, body }) => {
      secretAcls[params.id] = { read: { ...(secretAcls[params.id]?.read ?? {}), ...(body?.read ?? {}), updated: stamp() } };
      return { acl_ref: ref(`${kind}/${params.id}`, "acl") };
    });
    r.del(`${B}/${kind}/:id/acl`, ({ params }) => {
      delete secretAcls[params.id];
    });
  }

  // ------------------------------------------------------------------ containers
  const cview = ({ project, id, ...c }) => c;
  const cfind = (id) => mine(secretContainers).find((c) => c.id === id);
  r.get(`${B}/containers`, ({ query: q }) => {
    const out = bList(mine(secretContainers), q, "containers");
    return { ...out, containers: out.containers.map(cview) };
  });
  r.post(`${B}/containers`, ({ body: b }) => {
    const id = newId("container");
    const c = { id, project: state.project, container_ref: ref("containers", id), name: b?.name ?? null, type: b?.type ?? "generic", status: "ACTIVE", secret_refs: b?.secret_refs ?? [], consumers: [], created: stamp(), updated: stamp(), creator_id: me().id };
    secretContainers.push(c);
    return { __status: 201, body: { container_ref: c.container_ref } };
  });
  r.get(`${B}/containers/:id`, ({ params }) => (cfind(params.id) ? cview(cfind(params.id)) : notFound("Container", params.id)));
  r.del(`${B}/containers/:id`, ({ params }) => {
    const c = cfind(params.id);
    if (!c) return notFound("Container", params.id);
    secretContainers.splice(secretContainers.indexOf(c), 1);
  });
  r.post(`${B}/containers/:id/secrets`, ({ params, body }) => {
    const c = cfind(params.id);
    if (!c) return notFound("Container", params.id);
    if (c.type !== "generic") return fail(400, "Only generic containers can be modified.");
    c.secret_refs.push({ name: body?.name ?? null, secret_ref: body?.secret_ref });
    return { __status: 201, body: { container_ref: c.container_ref } };
  });
  r.del(`${B}/containers/:id/secrets`, ({ params, body }) => {
    const c = cfind(params.id);
    if (!c) return notFound("Container", params.id);
    c.secret_refs = c.secret_refs.filter((s) => !(s.secret_ref === body?.secret_ref && (body?.name == null || s.name === body.name)));
  });
  r.get(`${B}/containers/:id/consumers`, ({ params }) => ({ consumers: cfind(params.id)?.consumers ?? [], total: cfind(params.id)?.consumers?.length ?? 0 }));

  // ------------------------------------------------------------------ orders
  const ofind = (id) => mine(orders).find((o) => o.id === id);
  r.get(`${B}/orders`, ({ query: q }) => {
    const out = bList(mine(orders), q, "orders");
    return { ...out, orders: out.orders.map(({ project, id, ...o }) => o) };
  });
  r.post(`${B}/orders`, ({ body: b }) => {
    const id = newId("order");
    const m = b?.meta ?? {};
    const o = { id, project: state.project, order_ref: ref("orders", id), type: b?.type ?? "key", status: "PENDING", meta: m, created: stamp(), updated: stamp(), creator_id: me().id };
    orders.push(o);
    setTimeout(() => {
      if (o.type === "asymmetric" && Number(m.bit_length) < 2048) return Object.assign(o, { status: "ERROR", error_status_code: "400", error_reason: `Bit length ${m.bit_length} is below the minimum of 2048` });
      const sid = newId("secret");
      secrets.push({ id: sid, project: state.project, secret_ref: ref("secrets", sid), name: m.name ?? null, status: "ACTIVE", secret_type: o.type === "key" ? "symmetric" : "private", algorithm: m.algorithm ?? "aes", bit_length: m.bit_length ?? 256, mode: m.mode ?? null, expiration: m.expiration ?? null, created: stamp(), updated: stamp(), creator_id: me().id, content_types: { default: "application/octet-stream" }, payload: Buffer.from(newId("k")).toString("base64") });
      Object.assign(o, { status: "ACTIVE", secret_ref: ref("secrets", sid), updated: stamp() });
    }, 3000);
    return { __status: 202, body: { order_ref: o.order_ref } };
  });
  r.get(`${B}/orders/:id`, ({ params }) => {
    const o = ofind(params.id);
    if (!o) return notFound("Order", params.id);
    const { project, id, ...out } = o;
    return out;
  });
  r.del(`${B}/orders/:id`, ({ params }) => {
    const o = ofind(params.id);
    if (!o) return notFound("Order", params.id);
    orders.splice(orders.indexOf(o), 1);
  });

  // ------------------------------------------------------------------ quotas
  r.get(`${B}/quotas`, () => ({ quotas: { ...quotas.defaults, ...(quotas.projects[state.project] ?? {}) } }));
  r.get(`${B}/project-quotas`, ({ query: q }) => {
    if (!isAdmin()) return fail(403, "Barbican: policy does not allow project_quotas:get");
    const rows = Object.entries(quotas.projects).map(([project_id, project_quotas]) => ({ project_id, project_quotas }));
    return { project_quotas: q.get("all_pages") ? rows : rows.slice(Number(q.get("offset") ?? 0), Number(q.get("offset") ?? 0) + Number(q.get("limit") ?? 100)), total: rows.length };
  });
  r.get(`${B}/project-quotas/:pid`, ({ params }) => (quotas.projects[params.pid] ? { project_quotas: quotas.projects[params.pid] } : notFound("Project quotas", params.pid)));
  r.put(`${B}/project-quotas/:pid`, ({ params, body }) => {
    quotas.projects[params.pid] = body?.project_quotas ?? {};
    return undefined;
  });
  r.del(`${B}/project-quotas/:pid`, ({ params }) => {
    delete quotas.projects[params.pid];
  });
};
