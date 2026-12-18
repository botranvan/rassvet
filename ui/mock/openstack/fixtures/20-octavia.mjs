// Octavia (extension "octavia", gateway /ext/octavia/os/...): load balancers and everything
// under them, status trees and stats, amphorae, flavors, availability zones, providers, quotas.
import { isAdmin, iso, mac, octavia, octaviaFlavors, P, ports, state, subnets, uuid } from "../data.mjs";
import { fail, filter, newId, notFound, page } from "../rest.mjs";

const O = "/ext/octavia/os";
const now = () => iso(0);
/** Octavia: admins see every project (filter with project_id), others their own. */
const scoped = (items, q) => page(filter(isAdmin() ? items : items.filter((x) => x.project_id === state.project), q), q);
const one = (list, id) => list.find((x) => x.id === id);
/** Changes go through PENDING_UPDATE for a moment, as on a real cloud. */
function pend(x, status = "PENDING_UPDATE", lb = null) {
  x.provisioning_status = status;
  if (lb) lb.provisioning_status = "PENDING_UPDATE";
  setTimeout(() => {
    x.provisioning_status = "ACTIVE";
    if (lb) lb.provisioning_status = "ACTIVE";
  }, 2500);
}
const lbOfPool = (p) => one(octavia.loadbalancers, p.loadbalancers[0]?.id);
const lbOfListener = (l) => one(octavia.loadbalancers, l.loadbalancers[0]?.id);
const common = (b) => ({ id: newId("oct"), name: b.name ?? "", description: b.description ?? "", project_id: state.project, tenant_id: state.project, provisioning_status: "PENDING_CREATE", operating_status: "OFFLINE", admin_state_up: b.admin_state_up ?? true, tags: b.tags ?? [], created_at: now(), updated_at: null });

function statusTree(lb) {
  const pool = (pid) => {
    const p = one(octavia.pools, pid);
    if (!p) return null;
    const hm = p.healthmonitor_id && one(octavia.healthmonitors, p.healthmonitor_id);
    return { id: p.id, name: p.name, provisioning_status: p.provisioning_status, operating_status: p.operating_status, ...(hm ? { health_monitor: { id: hm.id, name: hm.name, type: hm.type, provisioning_status: hm.provisioning_status, operating_status: hm.operating_status } } : {}), members: p.members.map((m) => one(octavia.members, m.id)).filter(Boolean).map((m) => ({ id: m.id, name: m.name, address: m.address, protocol_port: m.protocol_port, provisioning_status: m.provisioning_status, operating_status: m.operating_status })) };
  };
  return {
    id: lb.id, name: lb.name, provisioning_status: lb.provisioning_status, operating_status: lb.operating_status,
    listeners: lb.listeners.map((x) => one(octavia.listeners, x.id)).filter(Boolean).map((l) => ({
      id: l.id, name: l.name, provisioning_status: l.provisioning_status, operating_status: l.operating_status,
      l7policies: l.l7policies.map((x) => one(octavia.l7policies, x.id)).filter(Boolean).map((p) => ({ id: p.id, name: p.name, action: p.action, provisioning_status: p.provisioning_status, operating_status: p.operating_status, rules: p.rules.map((x) => one(octavia.l7rules, x.id)).filter(Boolean).map((r) => ({ id: r.id, type: r.type, provisioning_status: r.provisioning_status, operating_status: r.operating_status })) })),
      pools: [...new Set([l.default_pool_id, ...l.l7policies.map((x) => one(octavia.l7policies, x.id)?.redirect_pool_id)].filter(Boolean))].map(pool).filter(Boolean),
    })),
    pools: lb.pools.map((x) => pool(x.id)).filter(Boolean),
  };
}
const stats = (seed) => {
  const n = parseInt(uuid(`stats:${seed}`).slice(0, 6), 16);
  return { active_connections: n % 300, bytes_in: n * 913, bytes_out: n * 7_411, request_errors: n % 17, total_connections: n * 3 };
};

const quotaDefaults = { load_balancer: 10, listener: -1, member: -1, pool: -1, health_monitor: -1, l7policy: -1, l7rule: -1 };
const quotas = { [P["web-platform"]]: { load_balancer: 20, listener: 100, member: 500, pool: 100, health_monitor: 100, l7policy: 50, l7rule: 200 }, [P.staging]: { ...quotaDefaults, load_balancer: 2 } };
const capabilities = {
  amphora: {
    flavor_capabilities: [
      { name: "loadbalancer_topology", description: "The load balancer topology. One of: SINGLE - One amphora per load balancer. ACTIVE_STANDBY - Two amphora per load balancer." },
      { name: "compute_flavor", description: "The compute driver flavor ID." },
      { name: "amp_image_tag", description: "The amphora image tag." },
      { name: "sriov_vip", description: "When true, the VIP port will be created using an SR-IOV VF port." },
    ],
    availability_zone_capabilities: [
      { name: "compute_zone", description: "The compute availability zone." },
      { name: "management_network", description: "The management network ID for the amphora." },
      { name: "valid_vip_networks", description: "List of network IDs that are allowed for VIP use." },
    ],
  },
  ovn: { flavor_capabilities: [], availability_zone_capabilities: [] },
};
capabilities.octavia = capabilities.amphora; // the deprecated alias answers like amphora

export default (r) => {
  // ------------------------------------------------------------------ load balancers
  r.get(`${O}/lbaas/loadbalancers`, ({ query: q }) => ({ loadbalancers: scoped(octavia.loadbalancers, q) }));
  r.post(`${O}/lbaas/loadbalancers`, ({ body }) => {
    const b = body?.loadbalancer ?? {};
    const sn = subnets.find((s) => s.id === b.vip_subnet_id) ?? subnets.find((s) => s.network_id === b.vip_network_id && s.ip_version === 4);
    if (!sn) return fail(400, "Validation failure: VIP must contain one of: vip_port_id, vip_network_id, vip_subnet_id.");
    const vipPort = { ...ports.find((p) => p.device_owner === "Octavia"), id: newId("port"), name: "octavia-lb-new", network_id: sn.network_id, mac_address: mac(newId("mac")), fixed_ips: [{ subnet_id: sn.id, ip_address: b.vip_address ?? sn.cidr.replace(/\.0\/\d+$/, `.${70 + octavia.loadbalancers.length}`) }], project_id: state.project, tenant_id: state.project };
    ports.push(vipPort);
    const lb = { ...common(b), vip_address: vipPort.fixed_ips[0].ip_address, vip_port_id: vipPort.id, vip_subnet_id: sn.id, vip_network_id: sn.network_id, vip_qos_policy_id: b.vip_qos_policy_id ?? null, provider: b.provider ?? "amphora", flavor_id: b.flavor_id ?? null, availability_zone: b.availability_zone ?? null, listeners: [], pools: [], additional_vips: [], vip_vnic_type: "normal" };
    vipPort.device_id = `lb-${lb.id}`;
    octavia.loadbalancers.push(lb);
    setTimeout(() => Object.assign(lb, { provisioning_status: "ACTIVE", operating_status: "ONLINE" }), 6000);
    return { __status: 201, body: { loadbalancer: lb } };
  });
  r.get(`${O}/lbaas/loadbalancers/:id`, ({ params }) => (one(octavia.loadbalancers, params.id) ? { loadbalancer: one(octavia.loadbalancers, params.id) } : notFound("Load Balancer", params.id)));
  r.put(`${O}/lbaas/loadbalancers/:id`, ({ params, body }) => {
    const lb = one(octavia.loadbalancers, params.id);
    if (!lb) return notFound("Load Balancer", params.id);
    if (/^PENDING_/.test(lb.provisioning_status)) return fail(409, `Invalid state ${lb.provisioning_status} of loadbalancer resource ${lb.id}`);
    Object.assign(lb, body?.loadbalancer ?? {}, { updated_at: now() });
    pend(lb);
    return { loadbalancer: lb };
  });
  r.del(`${O}/lbaas/loadbalancers/:id`, ({ params, query: q }) => {
    const lb = one(octavia.loadbalancers, params.id);
    if (!lb) return notFound("Load Balancer", params.id);
    if ((lb.listeners.length || lb.pools.length) && q.get("cascade") !== "true") return fail(400, `Validation failure: Cannot delete Load Balancer ${lb.id} - it has children`);
    lb.provisioning_status = "PENDING_DELETE";
    setTimeout(() => {
      const ids = new Set([lb.id]);
      for (const k of ["listeners", "pools"]) octavia[k] = octavia[k].filter((x) => !x.loadbalancers.some((y) => ids.has(y.id)));
      octavia.loadbalancers.splice(octavia.loadbalancers.indexOf(lb), 1);
      octavia.amphorae = octavia.amphorae.filter((a) => a.loadbalancer_id !== lb.id);
    }, 3000);
    return { __status: 204, body: undefined };
  });
  r.get(`${O}/lbaas/loadbalancers/:id/status`, ({ params }) => {
    const lb = one(octavia.loadbalancers, params.id);
    return lb ? { statuses: { loadbalancer: statusTree(lb) } } : notFound("Load Balancer", params.id);
  });
  r.get(`${O}/lbaas/loadbalancers/:id/stats`, ({ params }) => ({ stats: stats(params.id) }));
  r.put(`${O}/lbaas/loadbalancers/:id/failover`, ({ params }) => {
    const lb = one(octavia.loadbalancers, params.id);
    if (!lb) return notFound("Load Balancer", params.id);
    pend(lb);
    return { __status: 202, body: undefined };
  });

  // ------------------------------------------------------------------ listeners
  r.get(`${O}/lbaas/listeners`, ({ query: q }) => ({ listeners: scoped(octavia.listeners, q) }));
  r.post(`${O}/lbaas/listeners`, ({ body }) => {
    const b = body?.listener ?? {};
    const lb = one(octavia.loadbalancers, b.loadbalancer_id);
    if (!lb) return notFound("Load Balancer", b.loadbalancer_id);
    if (octavia.listeners.some((l) => l.loadbalancers[0].id === lb.id && l.protocol_port === Number(b.protocol_port) && l.protocol === b.protocol)) return fail(409, `Another Listener on this Load Balancer is already using protocol_port ${b.protocol_port}`);
    const l = { ...common(b), protocol: b.protocol, protocol_port: Number(b.protocol_port), default_pool_id: b.default_pool_id ?? null, loadbalancers: [{ id: lb.id }], connection_limit: b.connection_limit ?? -1, default_tls_container_ref: b.default_tls_container_ref ?? null, sni_container_refs: b.sni_container_refs ?? [], insert_headers: b.insert_headers ?? {}, l7policies: [], timeout_client_data: b.timeout_client_data ?? 50000, timeout_member_connect: b.timeout_member_connect ?? 5000, timeout_member_data: b.timeout_member_data ?? 50000, timeout_tcp_inspect: b.timeout_tcp_inspect ?? 0, allowed_cidrs: b.allowed_cidrs ?? null, tls_ciphers: b.tls_ciphers ?? null, tls_versions: b.tls_versions ?? null, alpn_protocols: b.alpn_protocols ?? null, client_ca_tls_container_ref: null, client_authentication: b.client_authentication ?? "NONE", client_crl_container_ref: null, hsts_max_age: b.hsts_max_age ?? null, hsts_include_subdomains: !!b.hsts_include_subdomains, hsts_preload: !!b.hsts_preload, project_id: lb.project_id, tenant_id: lb.project_id };
    octavia.listeners.push(l);
    lb.listeners.push({ id: l.id });
    if (l.default_pool_id) one(octavia.pools, l.default_pool_id)?.listeners.push({ id: l.id });
    pend(l, "PENDING_CREATE", lb);
    setTimeout(() => (l.operating_status = "ONLINE"), 2600);
    return { __status: 201, body: { listener: l } };
  });
  r.get(`${O}/lbaas/listeners/:id`, ({ params }) => (one(octavia.listeners, params.id) ? { listener: one(octavia.listeners, params.id) } : notFound("Listener", params.id)));
  r.put(`${O}/lbaas/listeners/:id`, ({ params, body }) => {
    const l = one(octavia.listeners, params.id);
    if (!l) return notFound("Listener", params.id);
    Object.assign(l, body?.listener ?? {}, { updated_at: now() });
    pend(l, "PENDING_UPDATE", lbOfListener(l));
    return { listener: l };
  });
  r.del(`${O}/lbaas/listeners/:id`, ({ params }) => {
    const l = one(octavia.listeners, params.id);
    if (!l) return notFound("Listener", params.id);
    const lb = lbOfListener(l);
    if (lb) lb.listeners = lb.listeners.filter((x) => x.id !== l.id);
    for (const p of octavia.pools) p.listeners = p.listeners.filter((x) => x.id !== l.id);
    octavia.listeners.splice(octavia.listeners.indexOf(l), 1);
  });
  r.get(`${O}/lbaas/listeners/:id/stats`, ({ params }) => ({ stats: stats(params.id) }));

  // ------------------------------------------------------------------ pools and members
  r.get(`${O}/lbaas/pools`, ({ query: q }) => ({ pools: scoped(octavia.pools, q) }));
  r.post(`${O}/lbaas/pools`, ({ body }) => {
    const b = body?.pool ?? {};
    const l = b.listener_id && one(octavia.listeners, b.listener_id);
    const lb = one(octavia.loadbalancers, b.loadbalancer_id ?? l?.loadbalancers[0].id);
    if (!lb) return fail(400, "Validation failure: loadbalancer_id or listener_id is required.");
    const p = { ...common(b), protocol: b.protocol, lb_algorithm: b.lb_algorithm, session_persistence: b.session_persistence ?? null, loadbalancers: [{ id: lb.id }], listeners: l ? [{ id: l.id }] : [], members: [], healthmonitor_id: null, tls_enabled: !!b.tls_enabled, tls_container_ref: b.tls_container_ref ?? null, ca_tls_container_ref: b.ca_tls_container_ref ?? null, crl_container_ref: null, tls_versions: b.tls_versions ?? null, tls_ciphers: b.tls_ciphers ?? null, alpn_protocols: b.alpn_protocols ?? null, project_id: lb.project_id, tenant_id: lb.project_id };
    octavia.pools.push(p);
    lb.pools.push({ id: p.id });
    if (l) l.default_pool_id = p.id;
    pend(p, "PENDING_CREATE", lb);
    setTimeout(() => (p.operating_status = "ONLINE"), 2600);
    return { __status: 201, body: { pool: p } };
  });
  r.get(`${O}/lbaas/pools/:id`, ({ params }) => (one(octavia.pools, params.id) ? { pool: one(octavia.pools, params.id) } : notFound("Pool", params.id)));
  r.put(`${O}/lbaas/pools/:id`, ({ params, body }) => {
    const p = one(octavia.pools, params.id);
    if (!p) return notFound("Pool", params.id);
    Object.assign(p, body?.pool ?? {}, { updated_at: now() });
    pend(p, "PENDING_UPDATE", lbOfPool(p));
    return { pool: p };
  });
  r.del(`${O}/lbaas/pools/:id`, ({ params }) => {
    const p = one(octavia.pools, params.id);
    if (!p) return notFound("Pool", params.id);
    const lb = lbOfPool(p);
    if (lb) lb.pools = lb.pools.filter((x) => x.id !== p.id);
    for (const l of octavia.listeners) if (l.default_pool_id === p.id) l.default_pool_id = null;
    octavia.members = octavia.members.filter((m) => m.pool_id !== p.id);
    octavia.pools.splice(octavia.pools.indexOf(p), 1);
  });
  const members = (pid) => octavia.members.filter((m) => m.pool_id === pid);
  r.get(`${O}/lbaas/pools/:id/members`, ({ params, query: q }) => (one(octavia.pools, params.id) ? { members: page(filter(members(params.id), q), q) } : notFound("Pool", params.id)));
  const newMember = (p, b) => ({ ...common(b), address: b.address, protocol_port: Number(b.protocol_port), weight: b.weight ?? 1, backup: !!b.backup, subnet_id: b.subnet_id ?? null, monitor_address: b.monitor_address ?? null, monitor_port: b.monitor_port ?? null, pool_id: p.id, project_id: p.project_id, tenant_id: p.project_id, vnic_type: "normal", operating_status: p.healthmonitor_id ? "ONLINE" : "NO_MONITOR" });
  r.post(`${O}/lbaas/pools/:id/members`, ({ params, body }) => {
    const p = one(octavia.pools, params.id);
    if (!p) return notFound("Pool", params.id);
    const m = newMember(p, body?.member ?? {});
    octavia.members.push(m);
    p.members.push({ id: m.id });
    pend(m, "PENDING_CREATE", lbOfPool(p));
    return { __status: 201, body: { member: m } };
  });
  r.put(`${O}/lbaas/pools/:id/members`, ({ params, body }) => {
    const p = one(octavia.pools, params.id);
    if (!p) return notFound("Pool", params.id);
    const want = body?.members ?? [];
    const keep = [];
    for (const w of want) {
      const m = members(p.id).find((x) => x.address === w.address && x.protocol_port === Number(w.protocol_port));
      if (m) {
        Object.assign(m, w);
        keep.push(m);
      } else keep.push(newMember(p, w));
    }
    octavia.members = [...octavia.members.filter((m) => m.pool_id !== p.id), ...keep];
    p.members = keep.map((m) => ({ id: m.id }));
    pend(p, "PENDING_UPDATE", lbOfPool(p));
    return { __status: 202, body: undefined };
  });
  r.get(`${O}/lbaas/pools/:id/members/:mid`, ({ params }) => (one(octavia.members, params.mid) ? { member: one(octavia.members, params.mid) } : notFound("Member", params.mid)));
  r.put(`${O}/lbaas/pools/:id/members/:mid`, ({ params, body }) => {
    const m = one(octavia.members, params.mid);
    if (!m) return notFound("Member", params.mid);
    Object.assign(m, body?.member ?? {}, { updated_at: now() });
    pend(m, "PENDING_UPDATE", lbOfPool(one(octavia.pools, params.id)));
    return { member: m };
  });
  r.del(`${O}/lbaas/pools/:id/members/:mid`, ({ params }) => {
    const m = one(octavia.members, params.mid);
    if (!m) return notFound("Member", params.mid);
    octavia.members.splice(octavia.members.indexOf(m), 1);
    const p = one(octavia.pools, params.id);
    if (p) p.members = p.members.filter((x) => x.id !== m.id);
  });

  // ------------------------------------------------------------------ health monitors
  r.get(`${O}/lbaas/healthmonitors`, ({ query: q }) => ({ healthmonitors: scoped(octavia.healthmonitors, q) }));
  r.post(`${O}/lbaas/healthmonitors`, ({ body }) => {
    const b = body?.healthmonitor ?? {};
    const p = one(octavia.pools, b.pool_id);
    if (!p) return notFound("Pool", b.pool_id);
    if (p.healthmonitor_id) return fail(409, `Pool ${p.id} already has a health monitor.`);
    const h = { ...common(b), type: b.type, delay: Number(b.delay), timeout: Number(b.timeout), max_retries: Number(b.max_retries), max_retries_down: Number(b.max_retries_down ?? 3), http_method: b.http_method ?? null, url_path: b.url_path ?? null, expected_codes: b.expected_codes ?? null, http_version: b.http_version ?? null, domain_name: b.domain_name ?? null, pools: [{ id: p.id }], project_id: p.project_id, tenant_id: p.project_id };
    octavia.healthmonitors.push(h);
    p.healthmonitor_id = h.id;
    pend(h, "PENDING_CREATE", lbOfPool(p));
    setTimeout(() => (h.operating_status = "ONLINE"), 2600);
    return { __status: 201, body: { healthmonitor: h } };
  });
  r.get(`${O}/lbaas/healthmonitors/:id`, ({ params }) => (one(octavia.healthmonitors, params.id) ? { healthmonitor: one(octavia.healthmonitors, params.id) } : notFound("Health Monitor", params.id)));
  r.put(`${O}/lbaas/healthmonitors/:id`, ({ params, body }) => {
    const h = one(octavia.healthmonitors, params.id);
    if (!h) return notFound("Health Monitor", params.id);
    Object.assign(h, body?.healthmonitor ?? {}, { updated_at: now() });
    pend(h);
    return { healthmonitor: h };
  });
  r.del(`${O}/lbaas/healthmonitors/:id`, ({ params }) => {
    const h = one(octavia.healthmonitors, params.id);
    if (!h) return notFound("Health Monitor", params.id);
    for (const p of octavia.pools) if (p.healthmonitor_id === h.id) p.healthmonitor_id = null;
    octavia.healthmonitors.splice(octavia.healthmonitors.indexOf(h), 1);
  });

  // ------------------------------------------------------------------ L7 policies and rules
  r.get(`${O}/lbaas/l7policies`, ({ query: q }) => ({ l7policies: scoped(octavia.l7policies, q) }));
  r.post(`${O}/lbaas/l7policies`, ({ body }) => {
    const b = body?.l7policy ?? {};
    const l = one(octavia.listeners, b.listener_id);
    if (!l) return notFound("Listener", b.listener_id);
    const p = { ...common(b), listener_id: l.id, action: b.action, position: Number(b.position ?? l.l7policies.length + 1), redirect_pool_id: b.redirect_pool_id ?? null, redirect_url: b.redirect_url ?? null, redirect_prefix: b.redirect_prefix ?? null, redirect_http_code: b.redirect_http_code ?? null, rules: [], project_id: l.project_id, tenant_id: l.project_id };
    octavia.l7policies.push(p);
    l.l7policies.push({ id: p.id });
    pend(p, "PENDING_CREATE", lbOfListener(l));
    setTimeout(() => (p.operating_status = "ONLINE"), 2600);
    return { __status: 201, body: { l7policy: p } };
  });
  r.get(`${O}/lbaas/l7policies/:id`, ({ params }) => (one(octavia.l7policies, params.id) ? { l7policy: one(octavia.l7policies, params.id) } : notFound("L7 Policy", params.id)));
  r.put(`${O}/lbaas/l7policies/:id`, ({ params, body }) => {
    const p = one(octavia.l7policies, params.id);
    if (!p) return notFound("L7 Policy", params.id);
    Object.assign(p, body?.l7policy ?? {}, { updated_at: now() });
    pend(p);
    return { l7policy: p };
  });
  r.del(`${O}/lbaas/l7policies/:id`, ({ params }) => {
    const p = one(octavia.l7policies, params.id);
    if (!p) return notFound("L7 Policy", params.id);
    const l = one(octavia.listeners, p.listener_id);
    if (l) l.l7policies = l.l7policies.filter((x) => x.id !== p.id);
    octavia.l7rules = octavia.l7rules.filter((x) => x.l7policy_id !== p.id);
    octavia.l7policies.splice(octavia.l7policies.indexOf(p), 1);
  });
  r.get(`${O}/lbaas/l7policies/:id/rules`, ({ params }) => ({ rules: octavia.l7rules.filter((x) => x.l7policy_id === params.id) }));
  r.post(`${O}/lbaas/l7policies/:id/rules`, ({ params, body }) => {
    const p = one(octavia.l7policies, params.id);
    if (!p) return notFound("L7 Policy", params.id);
    const b = body?.rule ?? {};
    const x = { ...common(b), type: b.type, compare_type: b.compare_type, key: b.key ?? null, value: b.value, invert: !!b.invert, l7policy_id: p.id, project_id: p.project_id, tenant_id: p.project_id };
    delete x.name;
    delete x.description;
    octavia.l7rules.push(x);
    p.rules.push({ id: x.id });
    pend(x, "PENDING_CREATE");
    setTimeout(() => (x.operating_status = "ONLINE"), 2600);
    return { __status: 201, body: { rule: x } };
  });
  r.get(`${O}/lbaas/l7policies/:id/rules/:rid`, ({ params }) => (one(octavia.l7rules, params.rid) ? { rule: one(octavia.l7rules, params.rid) } : notFound("L7 Rule", params.rid)));
  r.put(`${O}/lbaas/l7policies/:id/rules/:rid`, ({ params, body }) => {
    const x = one(octavia.l7rules, params.rid);
    if (!x) return notFound("L7 Rule", params.rid);
    Object.assign(x, body?.rule ?? {}, { updated_at: now() });
    pend(x);
    return { rule: x };
  });
  r.del(`${O}/lbaas/l7policies/:id/rules/:rid`, ({ params }) => {
    const x = one(octavia.l7rules, params.rid);
    if (!x) return notFound("L7 Rule", params.rid);
    octavia.l7rules.splice(octavia.l7rules.indexOf(x), 1);
    const p = one(octavia.l7policies, params.id);
    if (p) p.rules = p.rules.filter((y) => y.id !== x.id);
  });

  // ------------------------------------------------------------------ amphorae (admin)
  const adminOnly = (h) => (ctx) => (isAdmin() ? h(ctx) : fail(403, "Policy does not allow this request to be performed."));
  r.get(`${O}/octavia/amphorae`, adminOnly(({ query: q }) => ({ amphorae: page(filter(octavia.amphorae, q), q) })));
  r.get(`${O}/octavia/amphorae/:id`, adminOnly(({ params }) => (one(octavia.amphorae, params.id) ? { amphora: one(octavia.amphorae, params.id) } : notFound("Amphora", params.id))));
  r.del(`${O}/octavia/amphorae/:id`, adminOnly(({ params }) => {
    const a = one(octavia.amphorae, params.id);
    if (!a) return notFound("Amphora", params.id);
    if (a.status !== "ERROR") return fail(409, `Amphora ${a.id} is not in ERROR status and cannot be deleted.`);
    octavia.amphorae.splice(octavia.amphorae.indexOf(a), 1);
  }));
  r.put(`${O}/octavia/amphorae/:id/failover`, adminOnly(({ params }) => {
    const a = one(octavia.amphorae, params.id);
    if (!a) return notFound("Amphora", params.id);
    a.status = "PENDING_UPDATE";
    setTimeout(() => Object.assign(a, { status: "ALLOCATED", id: a.id, compute_id: newId("amp-vm"), updated_at: now() }), 4000);
    return { __status: 202, body: undefined };
  }));
  r.put(`${O}/octavia/amphorae/:id/config`, adminOnly(() => ({ __status: 202, body: undefined })));
  r.get(`${O}/octavia/amphorae/:id/stats`, adminOnly(({ params }) => {
    const a = one(octavia.amphorae, params.id);
    if (!a) return notFound("Amphora", params.id);
    const lb = one(octavia.loadbalancers, a.loadbalancer_id);
    return { amphora_stats: (lb?.listeners ?? []).map((l) => ({ ...stats(`${a.id}:${l.id}`), id: a.id, listener_id: l.id, loadbalancer_id: lb.id })) };
  }));

  // ------------------------------------------------------------------ flavors, zones, providers
  const crudList = (path, list, key, oneKey, idKey = "id") => {
    r.get(`${O}/lbaas/${path}`, ({ query: q }) => ({ [key]: filter(list, q) }));
    r.post(`${O}/lbaas/${path}`, adminOnly(({ body }) => {
      const x = { ...(idKey === "id" ? { id: newId(path) } : {}), ...(body?.[oneKey] ?? {}) };
      list.push(x);
      return { __status: 201, body: { [oneKey]: x } };
    }));
    r.get(`${O}/lbaas/${path}/:id`, ({ params }) => {
      const x = list.find((y) => y[idKey] === params.id);
      return x ? { [oneKey]: x } : notFound(oneKey, params.id);
    });
    r.put(`${O}/lbaas/${path}/:id`, adminOnly(({ params, body }) => {
      const x = list.find((y) => y[idKey] === params.id);
      if (!x) return notFound(oneKey, params.id);
      Object.assign(x, body?.[oneKey] ?? {});
      return { [oneKey]: x };
    }));
    r.del(`${O}/lbaas/${path}/:id`, adminOnly(({ params }) => {
      const i = list.findIndex((y) => y[idKey] === params.id);
      if (i < 0) return notFound(oneKey, params.id);
      list.splice(i, 1);
    }));
  };
  crudList("flavors", octaviaFlavors.flavors, "flavors", "flavor");
  crudList("flavorprofiles", octaviaFlavors.profiles, "flavorprofiles", "flavorprofile");
  crudList("availabilityzones", octaviaFlavors.azs, "availability_zones", "availability_zone", "name");
  crudList("availabilityzoneprofiles", octaviaFlavors.azProfiles, "availability_zone_profiles", "availability_zone_profile");
  r.get(`${O}/lbaas/providers`, () => ({ providers: octaviaFlavors.providers }));
  r.get(`${O}/lbaas/providers/:name/flavor_capabilities`, ({ params }) => (capabilities[params.name] ? { flavor_capabilities: capabilities[params.name].flavor_capabilities } : fail(501, `Provider '${params.name}' does not support a requested option: flavor capabilities`)));
  r.get(`${O}/lbaas/providers/:name/availability_zone_capabilities`, ({ params }) => (capabilities[params.name] ? { availability_zone_capabilities: capabilities[params.name].availability_zone_capabilities } : fail(501, `Provider '${params.name}' does not support a requested option: availability zone capabilities`)));

  // ------------------------------------------------------------------ quotas
  r.get(`${O}/lbaas/quotas`, adminOnly(() => ({ quotas: Object.entries(quotas).map(([project_id, q]) => ({ project_id, tenant_id: project_id, ...q })) })));
  r.get(`${O}/lbaas/quotas/defaults`, () => ({ quota: quotaDefaults }));
  r.get(`${O}/lbaas/quotas/:pid`, ({ params }) => ({ quota: { ...quotaDefaults, ...(quotas[params.pid] ?? {}) } }));
  r.put(`${O}/lbaas/quotas/:pid`, adminOnly(({ params, body }) => {
    quotas[params.pid] = { ...quotaDefaults, ...(quotas[params.pid] ?? {}), ...(body?.quota ?? {}) };
    return { quota: quotas[params.pid] };
  }));
  r.del(`${O}/lbaas/quotas/:pid`, adminOnly(({ params }) => {
    delete quotas[params.pid];
  }));
};
