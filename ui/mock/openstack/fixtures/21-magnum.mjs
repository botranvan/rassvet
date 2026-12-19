// Magnum (extension "magnum", gateway /ext/magnum/os/...): clusters, node groups, cluster
// templates, quotas, stats, services, kubeconfig and CA rotation.
import { controllers, isAdmin, iso, magnum, me, P, state } from "../data.mjs";
import { fail, newId, notFound } from "../rest.mjs";

const M = "/ext/magnum/os";
const MICROVERSION = "1.11";
const now = () => iso(0).replace("Z", "+00:00");
const mineOrAdmin = (x) => isAdmin() || x.project_id === state.project;
const find = (list, id) => list.find((x) => x.uuid === id || x.name === id);
const compactCluster = ({ uuid: id, name, status, health_status, cluster_template_id, master_count, node_count, keypair, stack_id, create_timeout, labels, project_id }) => ({ uuid: id, name, status, health_status, cluster_template_id, master_count, node_count, keypair, stack_id, create_timeout, labels, project_id, links: [] });

/** RFC 6902 patches, as Magnum takes them (`/node_count`, `/labels/x`…). */
function applyPatch(obj, ops) {
  for (const op of Array.isArray(ops) ? ops : []) {
    const keys = String(op.path).split("/").filter(Boolean);
    let tgt = obj;
    for (const k of keys.slice(0, -1)) tgt = tgt[k] ??= {};
    const last = keys.at(-1);
    if (op.op === "remove") delete tgt[last];
    else tgt[last] = op.value;
  }
}
function transition(c, status, then = "UPDATE_COMPLETE", ms = 6000) {
  c.status = status;
  c.updated_at = now();
  setTimeout(() => {
    c.status = then;
    for (const ng of magnum.nodegroups.filter((x) => x.cluster_id === c.uuid)) ng.status = then;
  }, ms);
}

const quotas = [
  { id: 1, project_id: P["web-platform"], resource: "Cluster", hard_limit: 5, created_at: iso(100 * 24 * 60), updated_at: null },
  { id: 2, project_id: P["data-lake"], resource: "Cluster", hard_limit: 2, created_at: iso(60 * 24 * 60), updated_at: null },
];
const mservices = controllers.map((h, i) => ({ id: i + 1, host: h, binary: "magnum-conductor", state: h === "hn-ctl-03" ? "down" : "up", disabled: false, disabled_reason: null, report_count: 120_000 + i * 77, created_at: iso(400 * 24 * 60), updated_at: iso(h === "hn-ctl-03" ? 40 : 0.3) }));

export default (r) => {
  r.get("/ext/magnum/info", () => ({ microversion: MICROVERSION }));
  r.post("/ext/magnum/clusters/:id/kubeconfig", ({ params }) => {
    const c = find(magnum.clusters, params.id);
    if (!c) return notFound("Cluster", params.id);
    if (!c.api_address) return fail(409, `Cluster ${c.name} has no API address yet.`);
    return {
      filename: `${c.name}.kubeconfig`,
      kubeconfig: `apiVersion: v1\nkind: Config\nclusters:\n- cluster:\n    certificate-authority-data: LS0tLS1CRUdJTi...mock\n    server: ${c.api_address}\n  name: ${c.name}\ncontexts:\n- context:\n    cluster: ${c.name}\n    user: admin\n  name: default\ncurrent-context: default\nusers:\n- name: admin\n  user:\n    client-certificate-data: LS0tLS1CRUdJTi...mock\n    client-key-data: LS0tLS1CRUdJTi...mock\n`,
    };
  });

  // ------------------------------------------------------------------ clusters
  r.get(`${M}/clusters/detail`, () => ({ clusters: magnum.clusters.filter(mineOrAdmin) }));
  r.get(`${M}/clusters`, () => ({ clusters: magnum.clusters.filter(mineOrAdmin).map(compactCluster) }));
  r.post(`${M}/clusters`, ({ body: b }) => {
    const t = find(magnum.templates, b?.cluster_template_id);
    if (!t) return notFound("ClusterTemplate", b?.cluster_template_id);
    if (magnum.clusters.some((c) => c.name === b.name && c.project_id === state.project)) return fail(409, `A cluster with name ${b.name} already exists.`);
    const c = {
      ...magnum.clusters[0], uuid: newId("cluster"), name: b.name, status: "CREATE_IN_PROGRESS", health_status: null, health_status_reason: {}, status_reason: null, cluster_template_id: t.uuid,
      master_count: b.master_count ?? 1, node_count: b.node_count ?? 1, keypair: b.keypair ?? t.keypair_id, flavor_id: b.flavor_id ?? t.flavor_id, master_flavor_id: b.master_flavor_id ?? t.master_flavor_id, create_timeout: b.create_timeout ?? 60,
      labels: { ...t.labels, ...(b.labels ?? {}) }, labels_overridden: {}, labels_added: b.labels ?? {}, labels_skipped: {}, api_address: null, master_addresses: [], node_addresses: [], coe_version: null, container_version: null,
      docker_volume_size: b.docker_volume_size ?? t.docker_volume_size, fixed_network: b.fixed_network ?? t.fixed_network, fixed_subnet: b.fixed_subnet ?? t.fixed_subnet, floating_ip_enabled: b.floating_ip_enabled ?? t.floating_ip_enabled, master_lb_enabled: b.master_lb_enabled ?? t.master_lb_enabled,
      project_id: state.project, user_id: me().id, stack_id: null, created_at: now(), updated_at: null, faults: {},
    };
    magnum.clusters.push(c);
    for (const role of ["master", "worker"]) magnum.nodegroups.push({ uuid: newId("ng"), name: `default-${role}`, cluster_id: c.uuid, project_id: c.project_id, flavor_id: role === "master" ? c.master_flavor_id : c.flavor_id, image_id: t.image_id, node_count: role === "master" ? c.master_count : c.node_count, min_node_count: 1, max_node_count: role === "master" ? null : 10, role, is_default: true, status: "CREATE_IN_PROGRESS", status_reason: null, labels: c.labels, node_addresses: [], docker_volume_size: c.docker_volume_size, version: null, stack_id: null, merge_labels: false, created_at: c.created_at, updated_at: null });
    setTimeout(() => {
      Object.assign(c, { status: "CREATE_COMPLETE", health_status: "HEALTHY", api_address: "https://203.0.113.90:6443", coe_version: c.labels.kube_tag ?? "v1.31.4", master_addresses: ["10.30.2.11"], node_addresses: Array.from({ length: c.node_count }, (_, i) => `10.30.2.${21 + i}`) });
      for (const ng of magnum.nodegroups.filter((x) => x.cluster_id === c.uuid)) ng.status = "CREATE_COMPLETE";
    }, 8000);
    return { __status: 202, body: { uuid: c.uuid } };
  });
  r.get(`${M}/clusters/:id`, ({ params }) => {
    const c = find(magnum.clusters, params.id);
    return c && mineOrAdmin(c) ? c : notFound("Cluster", params.id);
  });
  r.patch(`${M}/clusters/:id`, ({ params, body }) => {
    const c = find(magnum.clusters, params.id);
    if (!c) return notFound("Cluster", params.id);
    if (/_IN_PROGRESS$/.test(c.status)) return fail(409, `Cluster ${c.name} is in ${c.status} and cannot be updated.`);
    applyPatch(c, body);
    const w = magnum.nodegroups.find((x) => x.cluster_id === c.uuid && x.role === "worker" && x.is_default);
    if (w) w.node_count = c.node_count;
    transition(c, "UPDATE_IN_PROGRESS");
    return { __status: 202, body: { uuid: c.uuid } };
  });
  r.del(`${M}/clusters/:id`, ({ params }) => {
    const c = find(magnum.clusters, params.id);
    if (!c) return notFound("Cluster", params.id);
    c.status = "DELETE_IN_PROGRESS";
    setTimeout(() => {
      magnum.clusters.splice(magnum.clusters.indexOf(c), 1);
      magnum.nodegroups = magnum.nodegroups.filter((x) => x.cluster_id !== c.uuid);
    }, 5000);
    return { __status: 204, body: undefined };
  });
  r.post(`${M}/clusters/:id/actions/resize`, ({ params, body }) => {
    const c = find(magnum.clusters, params.id);
    if (!c) return notFound("Cluster", params.id);
    const ng = body?.nodegroup ? find(magnum.nodegroups, body.nodegroup) : magnum.nodegroups.find((x) => x.cluster_id === c.uuid && x.role === "worker" && x.is_default);
    if (ng) ng.node_count = Number(body?.node_count ?? ng.node_count);
    if (ng?.is_default && ng.role === "worker") c.node_count = ng.node_count;
    transition(c, "UPDATE_IN_PROGRESS");
    return { __status: 202, body: { uuid: c.uuid } };
  });
  r.post(`${M}/clusters/:id/actions/upgrade`, ({ params, body }) => {
    const c = find(magnum.clusters, params.id);
    if (!c) return notFound("Cluster", params.id);
    const t = find(magnum.templates, body?.cluster_template);
    if (!t) return notFound("ClusterTemplate", body?.cluster_template);
    c.cluster_template_id = t.uuid;
    transition(c, "UPDATE_IN_PROGRESS");
    setTimeout(() => (c.coe_version = t.labels?.kube_tag ?? c.coe_version), 6000);
    return { __status: 202, body: { uuid: c.uuid } };
  });
  r.patch(`${M}/credentials/:id`, ({ params }) => {
    const c = find(magnum.clusters, params.id);
    if (!c) return notFound("Cluster", params.id);
    transition(c, "UPDATE_IN_PROGRESS", "UPDATE_COMPLETE", 4000);
    return { __status: 202, body: { uuid: c.uuid } };
  });
  r.get(`${M}/certificates/:id`, ({ params }) => ({ cluster_uuid: params.id, pem: "-----BEGIN CERTIFICATE-----\nMIIC+zCCAeOgAwIBAgIQmock\n-----END CERTIFICATE-----\n", links: [] }));

  // ------------------------------------------------------------------ node groups
  const groups = (cid) => magnum.nodegroups.filter((x) => x.cluster_id === cid);
  r.get(`${M}/clusters/:id/nodegroups`, ({ params }) => {
    const c = find(magnum.clusters, params.id);
    return c ? { nodegroups: groups(c.uuid) } : notFound("Cluster", params.id);
  });
  r.post(`${M}/clusters/:id/nodegroups`, ({ params, body: b }) => {
    const c = find(magnum.clusters, params.id);
    if (!c) return notFound("Cluster", params.id);
    if (groups(c.uuid).some((x) => x.name === b?.name)) return fail(409, `A node group with name ${b.name} already exists in the cluster ${c.uuid}.`);
    const ng = { uuid: newId("ng"), name: b.name, cluster_id: c.uuid, project_id: c.project_id, flavor_id: b.flavor_id ?? c.flavor_id, image_id: b.image_id ?? groups(c.uuid)[0]?.image_id, node_count: b.node_count ?? 1, min_node_count: b.min_node_count ?? 0, max_node_count: b.max_node_count ?? null, role: b.role ?? "worker", is_default: false, status: "CREATE_IN_PROGRESS", status_reason: null, labels: b.labels ?? {}, node_addresses: [], docker_volume_size: b.docker_volume_size ?? null, version: null, stack_id: c.stack_id, merge_labels: !!b.merge_labels, created_at: now(), updated_at: null };
    magnum.nodegroups.push(ng);
    setTimeout(() => (ng.status = "CREATE_COMPLETE"), 6000);
    return { __status: 202, body: ng };
  });
  r.get(`${M}/clusters/:id/nodegroups/:ng`, ({ params }) => find(groups(find(magnum.clusters, params.id)?.uuid), params.ng) ?? notFound("NodeGroup", params.ng));
  r.patch(`${M}/clusters/:id/nodegroups/:ng`, ({ params, body }) => {
    const c = find(magnum.clusters, params.id);
    const ng = c && find(groups(c.uuid), params.ng);
    if (!ng) return notFound("NodeGroup", params.ng);
    applyPatch(ng, body);
    ng.status = "UPDATE_IN_PROGRESS";
    setTimeout(() => (ng.status = "UPDATE_COMPLETE"), 5000);
    return { __status: 202, body: ng };
  });
  r.del(`${M}/clusters/:id/nodegroups/:ng`, ({ params }) => {
    const c = find(magnum.clusters, params.id);
    const ng = c && find(groups(c.uuid), params.ng);
    if (!ng) return notFound("NodeGroup", params.ng);
    if (ng.is_default) return fail(400, "Deleting a default nodegroup is not supported.");
    ng.status = "DELETE_IN_PROGRESS";
    setTimeout(() => (magnum.nodegroups = magnum.nodegroups.filter((x) => x !== ng)), 4000);
    return { __status: 204, body: undefined };
  });

  // ------------------------------------------------------------------ templates
  const tVisible = (t) => isAdmin() || t.public || t.project_id === state.project;
  r.get(`${M}/clustertemplates/detail`, () => ({ clustertemplates: magnum.templates.filter(tVisible) }));
  r.get(`${M}/clustertemplates`, () => ({ clustertemplates: magnum.templates.filter(tVisible) }));
  r.post(`${M}/clustertemplates`, ({ body: b }) => {
    if (b?.public && !isAdmin()) return fail(403, "Policy doesn't allow clustertemplate:publish to be performed.");
    const t = { ...magnum.templates[0], uuid: newId("ct"), labels: {}, keypair_id: null, fixed_network: null, fixed_subnet: null, dns_nameserver: null, ...b, public: !!b?.public, hidden: !!b?.hidden, project_id: state.project, user_id: me().id, created_at: now(), updated_at: null };
    magnum.templates.push(t);
    return { __status: 201, body: t };
  });
  r.get(`${M}/clustertemplates/:id`, ({ params }) => find(magnum.templates, params.id) ?? notFound("ClusterTemplate", params.id));
  r.patch(`${M}/clustertemplates/:id`, ({ params, body }) => {
    const t = find(magnum.templates, params.id);
    if (!t) return notFound("ClusterTemplate", params.id);
    const users = magnum.clusters.filter((c) => c.cluster_template_id === t.uuid).length;
    if (users && (body ?? []).some((o) => !["/public", "/hidden", "/name"].includes(o.path))) return fail(400, `ClusterTemplate ${t.uuid} is referenced by ${users} clusters and can only change public, hidden and name.`);
    applyPatch(t, body);
    t.updated_at = now();
    return t;
  });
  r.del(`${M}/clustertemplates/:id`, ({ params }) => {
    const t = find(magnum.templates, params.id);
    if (!t) return notFound("ClusterTemplate", params.id);
    if (magnum.clusters.some((c) => c.cluster_template_id === t.uuid)) return fail(400, `ClusterTemplate ${t.uuid} is referenced by one or multiple clusters.`);
    magnum.templates.splice(magnum.templates.indexOf(t), 1);
  });

  // ------------------------------------------------------------------ quotas, stats, services
  r.get(`${M}/quotas`, () => (isAdmin() ? { quotas } : { quotas: quotas.filter((q) => q.project_id === state.project) }));
  r.post(`${M}/quotas`, ({ body }) => {
    if (!isAdmin()) return fail(403, "Policy doesn't allow quota:create to be performed.");
    const q = { id: quotas.length + 1, project_id: body.project_id, resource: body.resource ?? "Cluster", hard_limit: Number(body.hard_limit), created_at: now(), updated_at: null };
    quotas.push(q);
    return { __status: 201, body: q };
  });
  r.get(`${M}/quotas/:pid/:res`, ({ params }) => quotas.find((q) => q.project_id === params.pid && q.resource === params.res) ?? notFound("Quota", `${params.pid}/${params.res}`));
  r.patch(`${M}/quotas/:pid/:res`, ({ params, body }) => {
    const q = quotas.find((x) => x.project_id === params.pid && x.resource === params.res);
    if (!q) return notFound("Quota", params.pid);
    q.hard_limit = Number(body?.hard_limit ?? q.hard_limit);
    q.updated_at = now();
    return { __status: 202, body: q };
  });
  r.del(`${M}/quotas/:pid/:res`, ({ params }) => {
    const i = quotas.findIndex((x) => x.project_id === params.pid && x.resource === params.res);
    if (i < 0) return notFound("Quota", params.pid);
    quotas.splice(i, 1);
  });
  r.get(`${M}/stats`, ({ query: q }) => {
    const pid = q.get("project_id");
    const cs = magnum.clusters.filter((c) => (pid ? c.project_id === pid : isAdmin() || c.project_id === state.project));
    return { clusters: cs.length, nodes: cs.reduce((a, c) => a + c.master_count + c.node_count, 0) };
  });
  r.get(`${M}/mservices`, () => (isAdmin() ? { mservices } : fail(403, "Policy doesn't allow magnum-service:get_all to be performed.")));
  r.get(`${M}/`, () => ({ versions: [{ id: "v1", status: "CURRENT", max_version: MICROVERSION, min_version: "1.1" }] }));
};
