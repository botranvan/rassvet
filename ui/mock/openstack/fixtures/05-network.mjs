// Neutron: networks, subnets, ports, routers, floating IPs (and port forwardings), security
// groups, trunks, QoS, subnet pools, address scopes, RBAC, NDP proxies, agents, quotas.
import {
  addressScopes, agents, floatingIps, isAdmin, iso, mac, ndpProxies, networks, P, portForwardings, ports, qosPolicies, qosRules, rbacPolicies,
  routers, securityGroups, servers, state, subnetPools, subnets, trunks, uuid,
} from "../data.mjs";
import { crud, fail, filter, newId, notFound, page, scope } from "../rest.mjs";

const N = "/os/network";
const now = () => iso(0);
const base = (extra = {}) => ({ project_id: state.project, tenant_id: state.project, created_at: now(), updated_at: now(), revision_number: 0, tags: [], description: "", ...extra });

/** Neutron lists: every project for admins, else own + shared + external; equality filters; fixed_ips. */
/** Networks a project sees: its own, shared or external ones, and those shared with it by RBAC. */
const netVisible = (n) =>
  !!n && (isAdmin() || n.project_id === state.project || n.shared || n["router:external"] || rbacPolicies.some((r) => r.object_type === "network" && r.object_id === n.id && (r.target_tenant === "*" || r.target_tenant === state.project)));
/** Subnets follow their network: a project sees the subnets of every network it sees. */
const subnetVisible = (s) => s.project_id === state.project || netVisible(networks.find((n) => n.id === s.network_id));
function nList(items, q, visible) {
  let rows = visible ? items.filter(visible) : scope(items, q, "neutron");
  const fixed = q.getAll("fixed_ips");
  for (const f of fixed) {
    const [k, v] = f.split("=");
    rows = rows.filter((p) => (p.fixed_ips ?? []).some((x) => x[k] === v || (k === "ip_address_substr" && x.ip_address.includes(v))));
  }
  const q2 = new URLSearchParams([...q].filter(([k]) => k !== "fixed_ips"));
  // `device_id=` (empty) means "not attached".
  if (q.has("device_id") && q.get("device_id") === "") {
    rows = rows.filter((p) => !p.device_id);
    q2.delete("device_id");
  }
  rows = filter(rows, q2);
  return page(rows, q);
}
const one = (list, id) => list.find((x) => x.id === id);

/** A QoS policy with its rules, as Neutron shows it. */
const qosView = (p) => ({ ...p, rules: qosRules.filter((r) => r.qos_policy_id === p.id).map(({ qos_policy_id, ...r }) => ({ ...r, qos_policy_id })) });
/** A floating IP with fresh port details and forwardings. */
function fipView(f) {
  const p = f.port_id ? ports.find((x) => x.id === f.port_id) : null;
  return { ...f, port_details: p ? { name: p.name, network_id: p.network_id, mac_address: p.mac_address, admin_state_up: p.admin_state_up, status: p.status, device_id: p.device_id, device_owner: p.device_owner } : null, port_forwardings: (portForwardings[f.id] ?? []).map((x) => ({ protocol: x.protocol, internal_ip_address: x.internal_ip_address, internal_port: x.internal_port, external_port: x.external_port })) };
}
const sgView = (g) => g;

const RULE_PATHS = {
  bandwidth_limit_rules: "bandwidth_limit",
  dscp_marking_rules: "dscp_marking",
  minimum_bandwidth_rules: "minimum_bandwidth",
  minimum_packet_rate_rules: "minimum_packet_rate",
  packet_rate_limit_rules: "packet_rate_limit",
};
const ruleKey = (path) => path.replace(/_rules$/, "_rule");

const EXTENSIONS = [
  "address-group", "address-scope", "agent", "allowed-address-pairs", "auto-allocated-topology", "availability_zone", "availability_zone_filter", "default-subnetpools", "dhcp_agent_scheduler",
  "dns-domain-ports", "dns-integration", "dns-integration-domain-keywords", "empty-string-filtering", "expose-port-forwarding-in-fip", "external-net", "extra_dhcp_opt", "extraroute", "extraroute-atomic",
  "filter-validation", "fip-port-details", "flavors", "floating-ip-port-forwarding", "floating-ip-port-forwarding-description", "floating-ip-port-forwarding-port-ranges", "floatingip-pools", "ip-substring-filtering",
  "l3-flavors", "l3-ha", "l3-ndp-proxy", "l3_agent_scheduler", "multi-provider", "net-mtu", "net-mtu-writable", "network-ip-availability", "network_availability_zone", "pagination", "port-device-profile",
  "port-mac-address-regenerate", "port-resource-request", "port-security", "port-security-groups-filtering", "project-id", "provider", "qos", "qos-bw-limit-direction", "qos-bw-minimum-ingress", "qos-default",
  "qos-fip", "qos-gateway-ip", "qos-pps", "qos-pps-minimum", "qos-rule-type-details", "qos-rules-alias", "quota_details", "quotas", "rbac-address-scope", "rbac-policies", "rbac-security-groups", "rbac-subnetpool",
  "revision-if-match", "router", "router-admin-state-down-before-update", "router_availability_zone", "security-group", "security-groups-remote-address-group", "segment", "service-type", "sorting",
  "standard-attr-description", "standard-attr-revisions", "standard-attr-tag", "standard-attr-timestamp", "stateful-security-group", "subnet-service-types", "subnet_allocation", "subnetpool-prefix-ops",
  "tag-ports-during-bulk-creation", "trunk", "trunk-details", "uplink-status-propagation",
];

const quotaDefaults = { network: 100, subnet: 100, port: 500, router: 10, floatingip: 50, security_group: 10, security_group_rule: 100, rbac_policy: 10, subnetpool: -1, trunk: -1 };
// Neutron keeps routes as a set and lists them by destination and next hop (its table's key), not in the order they were sent.
const byKey = (routes) => [...routes].sort((a, b) => a.destination.localeCompare(b.destination) || a.nexthop.localeCompare(b.nexthop));

export const neutronQuotas = {};
const quotaOf = (pid) => (neutronQuotas[pid] ??= { ...quotaDefaults, ...(pid === P["web-platform"] ? { floatingip: 10, router: 5 } : {}) });
const used = (pid) => ({
  network: networks.filter((x) => x.project_id === pid).length, subnet: subnets.filter((x) => x.project_id === pid).length, port: ports.filter((x) => x.project_id === pid).length,
  router: routers.filter((x) => x.project_id === pid).length, floatingip: floatingIps.filter((x) => x.project_id === pid).length, security_group: securityGroups.filter((x) => x.project_id === pid).length,
  security_group_rule: securityGroups.filter((x) => x.project_id === pid).reduce((a, g) => a + g.security_group_rules.length, 0), rbac_policy: rbacPolicies.filter((x) => x.project_id === pid).length,
  subnetpool: subnetPools.filter((x) => x.project_id === pid).length, trunk: trunks.filter((x) => x.project_id === pid).length,
});

/** IPs used in a subnet: every port address in it. */
function ipAvailability(n) {
  const sub = subnets.filter((s) => s.network_id === n.id).map((s) => {
    const total = s.ip_version === 6 ? 18446744073709552000 : s.allocation_pools.reduce((a, p) => a + (Number(p.end.split(".").pop()) - Number(p.start.split(".").pop()) + 1) + (Number(p.end.split(".")[2]) - Number(p.start.split(".")[2])) * 256, 0);
    const usedIps = ports.filter((p) => p.fixed_ips.some((f) => f.subnet_id === s.id)).length;
    return { subnet_id: s.id, subnet_name: s.name, cidr: s.cidr, ip_version: s.ip_version, total_ips: total, used_ips: usedIps };
  });
  return { network_id: n.id, network_name: n.name, project_id: n.project_id, tenant_id: n.project_id, total_ips: sub.filter((s) => s.ip_version === 4).reduce((a, s) => a + s.total_ips, 0), used_ips: sub.reduce((a, s) => a + s.used_ips, 0), subnet_ip_availability: sub };
}

const agentRouters = {};
const agentNets = {};
for (const a of agents) {
  if (a.agent_type === "L3 agent") agentRouters[a.id] = routers.filter((r, i) => r.external_gateway_info && (a.host === "hn-net-01" || i % 2 === 0)).map((r) => r.id);
  if (a.agent_type === "DHCP agent") agentNets[a.id] = networks.filter((n) => subnets.some((s) => s.network_id === n.id && s.enable_dhcp)).map((n) => n.id);
}

function addInterface(r, b) {
  let p;
  if (b.port_id) {
    p = ports.find((x) => x.id === b.port_id);
    if (!p) return notFound("Port", b.port_id);
    if (p.device_id) return fail(409, `Port ${p.id} is already in use.`);
  } else {
    const s = subnets.find((x) => x.id === b.subnet_id);
    if (!s) return notFound("Subnet", b.subnet_id);
    if (ports.some((x) => x.device_id === r.id && x.fixed_ips.some((f) => f.subnet_id === s.id))) return fail(400, `Router already has a port on subnet ${s.id}.`);
    p = { ...ports[0], id: newId("port"), name: "", network_id: s.network_id, mac_address: mac(newId("mac")), fixed_ips: [{ subnet_id: s.id, ip_address: s.gateway_ip }], project_id: r.project_id, tenant_id: r.project_id, security_groups: [], port_security_enabled: false, created_at: now(), updated_at: now() };
    ports.push(p);
  }
  Object.assign(p, { device_id: r.id, device_owner: "network:router_interface", status: "ACTIVE", "binding:host_id": "hn-net-01" });
  return { id: r.id, tenant_id: r.project_id, project_id: r.project_id, port_id: p.id, network_id: p.network_id, subnet_id: p.fixed_ips[0]?.subnet_id, subnet_ids: p.fixed_ips.map((f) => f.subnet_id) };
}

export default (r) => {
  r.get(`${N}/extensions`, () => ({ extensions: EXTENSIONS.map((alias) => ({ alias, name: alias, description: "", updated: "2024-01-01T00:00:00-00:00", links: [] })) }));
  r.get(`${N}/availability_zones`, () => ({ availability_zones: [{ name: "nova", resource: "network", state: "available" }, { name: "nova", resource: "router", state: "available" }] }));

  // ------------------------------------------------------------------ networks
  r.get(`${N}/networks`, ({ query: q }) => ({ networks: nList(networks, q, netVisible) }));
  r.post(`${N}/networks`, ({ body }) => {
    const b = body?.network ?? {};
    const n = base({ id: newId("network"), name: b.name ?? "", status: "ACTIVE", admin_state_up: b.admin_state_up ?? true, shared: !!b.shared, "router:external": !!b["router:external"], subnets: [], mtu: Number(b.mtu ?? 1450), "provider:network_type": b["provider:network_type"] ?? "vxlan", "provider:segmentation_id": b["provider:segmentation_id"] ?? 1100 + networks.length, "provider:physical_network": b["provider:physical_network"] ?? null, port_security_enabled: b.port_security_enabled ?? true, availability_zones: ["nova"], availability_zone_hints: b.availability_zone_hints ?? [], qos_policy_id: b.qos_policy_id ?? null, is_default: false, dns_domain: b.dns_domain ?? "", description: b.description ?? "", ...(b.project_id ? { project_id: b.project_id, tenant_id: b.project_id } : {}) });
    networks.push(n);
    return { __status: 201, body: { network: n } };
  });
  r.get(`${N}/networks/:id`, ({ params }) => (one(networks, params.id) ? { network: one(networks, params.id) } : notFound("Network", params.id)));
  r.put(`${N}/networks/:id`, ({ params, body }) => {
    const n = one(networks, params.id);
    if (!n) return notFound("Network", params.id);
    Object.assign(n, body?.network ?? {}, { updated_at: now(), revision_number: n.revision_number + 1 });
    return { network: n };
  });
  r.del(`${N}/networks/:id`, ({ params }) => {
    const n = one(networks, params.id);
    if (!n) return notFound("Network", params.id);
    const busy = ports.filter((p) => p.network_id === n.id && p.device_owner !== "network:dhcp");
    if (busy.length) return fail(409, `Unable to complete operation on network ${n.id}. There are one or more ports still in use on the network.`);
    for (let i = ports.length - 1; i >= 0; i--) if (ports[i].network_id === n.id) ports.splice(i, 1);
    for (let i = subnets.length - 1; i >= 0; i--) if (subnets[i].network_id === n.id) subnets.splice(i, 1);
    networks.splice(networks.indexOf(n), 1);
  });
  r.get(`${N}/networks/:id/dhcp-agents`, ({ params }) => ({ agents: agents.filter((a) => (agentNets[a.id] ?? []).includes(params.id)) }));

  // ------------------------------------------------------------------ subnets
  r.get(`${N}/subnets`, ({ query: q }) => ({ subnets: nList(subnets, q, subnetVisible) }));
  r.post(`${N}/subnets`, ({ body }) => {
    const b = body?.subnet ?? {};
    const n = one(networks, b.network_id);
    if (!n) return notFound("Network", b.network_id);
    let cidr = b.cidr;
    if (!cidr && b.subnetpool_id) {
      const pool = one(subnetPools, b.subnetpool_id);
      const taken = subnets.filter((s) => s.subnetpool_id === pool?.id).length;
      cidr = pool ? pool.prefixes[0].replace(/\.\d+\.0\/\d+$/, `.${10 + taken}.0/${b.prefixlen ?? pool.default_prefixlen}`) : "10.200.0.0/24";
    }
    const v6 = Number(b.ip_version) === 6 || String(cidr).includes(":");
    const pre = String(cidr).replace(/\.0\/\d+$/, ".");
    const s = base({
      id: newId("subnet"), name: b.name ?? "", network_id: n.id, cidr, ip_version: v6 ? 6 : 4, gateway_ip: b.gateway_ip === null ? null : b.gateway_ip ?? (v6 ? cidr.replace(/::\/\d+$/, "::1") : `${pre}1`), enable_dhcp: b.enable_dhcp ?? true,
      dns_nameservers: b.dns_nameservers ?? [], allocation_pools: b.allocation_pools ?? (v6 ? [{ start: cidr.replace(/::\/\d+$/, "::2"), end: cidr.replace(/::\/\d+$/, "::ffff") }] : [{ start: `${pre}2`, end: `${pre}254` }]), host_routes: b.host_routes ?? [],
      ipv6_address_mode: b.ipv6_address_mode ?? null, ipv6_ra_mode: b.ipv6_ra_mode ?? null, subnetpool_id: b.subnetpool_id ?? null, dns_publish_fixed_ip: !!b.dns_publish_fixed_ip, service_types: b.service_types ?? [], segment_id: null, description: b.description ?? "",
      project_id: n.project_id, tenant_id: n.project_id,
    });
    subnets.push(s);
    n.subnets.push(s.id);
    return { __status: 201, body: { subnet: s } };
  });
  r.get(`${N}/subnets/:id`, ({ params }) => (one(subnets, params.id) ? { subnet: one(subnets, params.id) } : notFound("Subnet", params.id)));
  r.put(`${N}/subnets/:id`, ({ params, body }) => {
    const s = one(subnets, params.id);
    if (!s) return notFound("Subnet", params.id);
    Object.assign(s, body?.subnet ?? {}, { updated_at: now(), revision_number: s.revision_number + 1 });
    if (body?.subnet?.host_routes) s.host_routes = byKey(s.host_routes);
    return { subnet: s };
  });
  r.del(`${N}/subnets/:id`, ({ params }) => {
    const s = one(subnets, params.id);
    if (!s) return notFound("Subnet", params.id);
    if (ports.some((p) => p.device_owner !== "network:dhcp" && p.fixed_ips.some((f) => f.subnet_id === s.id))) return fail(409, `Unable to complete operation on subnet ${s.id}: One or more ports have an IP allocation from this subnet.`);
    subnets.splice(subnets.indexOf(s), 1);
    const n = one(networks, s.network_id);
    if (n) n.subnets = n.subnets.filter((x) => x !== s.id);
  });

  // ------------------------------------------------------------------ ports
  r.get(`${N}/ports`, ({ query: q }) => ({ ports: nList(ports, q) }));
  r.post(`${N}/ports`, ({ body }) => {
    const b = body?.port ?? {};
    const n = one(networks, b.network_id);
    if (!n) return notFound("Network", b.network_id);
    const sn = subnets.find((s) => s.network_id === n.id && s.ip_version === 4);
    const fixed = b.fixed_ips?.length ? b.fixed_ips.map((f) => ({ subnet_id: f.subnet_id ?? sn?.id, ip_address: f.ip_address ?? sn?.cidr.replace(/\.0\/\d+$/, `.${200 + (ports.length % 50)}`) })) : sn ? [{ subnet_id: sn.id, ip_address: sn.cidr.replace(/\.0\/\d+$/, `.${200 + (ports.length % 50)}`) }] : [];
    const p = { ...ports.find((x) => x.device_owner?.startsWith("compute:")), ...base(), id: newId("port"), name: b.name ?? "", network_id: n.id, mac_address: b.mac_address ?? mac(newId("mac")), fixed_ips: fixed, device_id: b.device_id ?? "", device_owner: b.device_owner ?? "", status: "DOWN", admin_state_up: b.admin_state_up ?? true, security_groups: b.security_groups ?? [], port_security_enabled: b.port_security_enabled ?? true, allowed_address_pairs: b.allowed_address_pairs ?? [], "binding:host_id": "", "binding:vnic_type": b["binding:vnic_type"] ?? "normal", description: b.description ?? "", qos_policy_id: b.qos_policy_id ?? null, dns_name: b.dns_name ?? "", dns_assignment: [], trunk_details: undefined };
    ports.push(p);
    return { __status: 201, body: { port: p } };
  });
  r.get(`${N}/ports/:id`, ({ params }) => (one(ports, params.id) ? { port: one(ports, params.id) } : notFound("Port", params.id)));
  r.put(`${N}/ports/:id`, ({ params, body }) => {
    const p = one(ports, params.id);
    if (!p) return notFound("Port", params.id);
    Object.assign(p, body?.port ?? {}, { updated_at: now(), revision_number: p.revision_number + 1 });
    return { port: p };
  });
  r.del(`${N}/ports/:id`, ({ params }) => {
    const p = one(ports, params.id);
    if (!p) return notFound("Port", params.id);
    if (p.device_owner === "network:router_interface") return fail(409, `Port ${p.id} cannot be deleted directly via the port API: has device owner network:router_interface.`);
    ports.splice(ports.indexOf(p), 1);
    for (const f of floatingIps.filter((x) => x.port_id === p.id)) Object.assign(f, { port_id: null, fixed_ip_address: null, router_id: null, status: "DOWN" });
    const s = servers.find((x) => x.id === p.device_id);
    if (s) for (const [net, list] of Object.entries(s.addresses)) {
      s.addresses[net] = list.filter((a) => a["OS-EXT-IPS-MAC:mac_addr"] !== p.mac_address);
      if (!s.addresses[net].length) delete s.addresses[net];
    }
  });

  // ------------------------------------------------------------------ routers
  r.get(`${N}/routers`, ({ query: q }) => ({ routers: nList(routers, q) }));
  r.post(`${N}/routers`, ({ body }) => {
    const b = body?.router ?? {};
    const rt = base({ id: newId("router"), name: b.name ?? "", status: "ACTIVE", admin_state_up: b.admin_state_up ?? true, external_gateway_info: null, routes: [], distributed: !!b.distributed, ha: b.ha ?? true, availability_zones: ["nova"], availability_zone_hints: b.availability_zone_hints ?? [], flavor_id: null, enable_ndp_proxy: !!b.enable_ndp_proxy, description: b.description ?? "" });
    if (b.external_gateway_info?.network_id) {
      const ext = subnets.find((s) => s.network_id === b.external_gateway_info.network_id && s.ip_version === 4);
      rt.external_gateway_info = { network_id: b.external_gateway_info.network_id, enable_snat: b.external_gateway_info.enable_snat ?? true, external_fixed_ips: ext ? [{ subnet_id: ext.id, ip_address: `203.0.113.${100 + routers.length}` }] : [], qos_policy_id: b.external_gateway_info.qos_policy_id ?? null };
    }
    routers.push(rt);
    return { __status: 201, body: { router: rt } };
  });
  r.get(`${N}/routers/:id`, ({ params }) => (one(routers, params.id) ? { router: one(routers, params.id) } : notFound("Router", params.id)));
  r.put(`${N}/routers/:id`, ({ params, body }) => {
    const rt = one(routers, params.id);
    if (!rt) return notFound("Router", params.id);
    const b = { ...(body?.router ?? {}) };
    if ("external_gateway_info" in b) {
      const g = b.external_gateway_info;
      if (!g || !g.network_id) rt.external_gateway_info = null;
      else {
        const ext = subnets.find((s) => s.network_id === g.network_id && s.ip_version === 4);
        rt.external_gateway_info = { network_id: g.network_id, enable_snat: g.enable_snat ?? true, external_fixed_ips: g.external_fixed_ips ?? (ext ? [{ subnet_id: ext.id, ip_address: `203.0.113.${100 + routers.indexOf(rt)}` }] : []), qos_policy_id: g.qos_policy_id ?? null };
      }
      delete b.external_gateway_info;
    }
    Object.assign(rt, b, { updated_at: now(), revision_number: rt.revision_number + 1 });
    if (b.routes) rt.routes = byKey(rt.routes);
    return { router: rt };
  });
  r.del(`${N}/routers/:id`, ({ params }) => {
    const rt = one(routers, params.id);
    if (!rt) return notFound("Router", params.id);
    if (ports.some((p) => p.device_id === rt.id && p.device_owner === "network:router_interface")) return fail(409, `Router ${rt.id} still has ports`);
    for (let i = ports.length - 1; i >= 0; i--) if (ports[i].device_id === rt.id) ports.splice(i, 1);
    routers.splice(routers.indexOf(rt), 1);
  });
  r.put(`${N}/routers/:id/add_router_interface`, ({ params, body }) => {
    const rt = one(routers, params.id);
    return rt ? addInterface(rt, body ?? {}) : notFound("Router", params.id);
  });
  r.put(`${N}/routers/:id/remove_router_interface`, ({ params, body }) => {
    const rt = one(routers, params.id);
    if (!rt) return notFound("Router", params.id);
    const p = ports.find((x) => x.device_id === rt.id && x.device_owner === "network:router_interface" && (x.id === body?.port_id || x.fixed_ips.some((f) => f.subnet_id === body?.subnet_id)));
    if (!p) return fail(404, `Router ${rt.id} does not have an interface with the given id.`);
    ports.splice(ports.indexOf(p), 1);
    return { id: rt.id, tenant_id: rt.project_id, port_id: p.id, subnet_id: p.fixed_ips[0]?.subnet_id, network_id: p.network_id };
  });
  r.put(`${N}/routers/:id/add_extraroutes`, ({ params, body }) => {
    const rt = one(routers, params.id);
    if (!rt) return notFound("Router", params.id);
    for (const x of body?.router?.routes ?? []) if (!rt.routes.some((y) => y.destination === x.destination && y.nexthop === x.nexthop)) rt.routes.push(x);
    rt.routes = byKey(rt.routes);
    return { router: rt };
  });
  r.put(`${N}/routers/:id/remove_extraroutes`, ({ params, body }) => {
    const rt = one(routers, params.id);
    if (!rt) return notFound("Router", params.id);
    rt.routes = rt.routes.filter((y) => !(body?.router?.routes ?? []).some((x) => x.destination === y.destination && x.nexthop === y.nexthop));
    return { router: rt };
  });
  r.get(`${N}/routers/:id/l3-agents`, ({ params }) => ({ agents: agents.filter((a) => (agentRouters[a.id] ?? []).includes(params.id)).map((a, i) => ({ ...a, ha_state: i === 0 ? "active" : "standby" })) }));

  // ------------------------------------------------------------------ floating IPs
  r.get(`${N}/floatingips`, ({ query: q }) => ({ floatingips: nList(floatingIps, q).map(fipView) }));
  r.post(`${N}/floatingips`, ({ body }) => {
    const b = body?.floatingip ?? {};
    const used = new Set(floatingIps.map((f) => f.floating_ip_address));
    let addr = b.floating_ip_address;
    for (let i = 100; !addr && i < 250; i++) if (!used.has(`203.0.113.${i}`)) addr = `203.0.113.${i}`;
    if (used.has(addr)) return fail(409, `IP address ${addr} already allocated in subnet.`);
    const f = base({ id: newId("fip"), floating_ip_address: addr, floating_network_id: b.floating_network_id, port_id: null, fixed_ip_address: null, router_id: null, status: "DOWN", port_forwardings: [], qos_policy_id: b.qos_policy_id ?? null, dns_name: b.dns_name ?? "", dns_domain: b.dns_domain ?? "", description: b.description ?? "", port_details: null });
    floatingIps.push(f);
    if (b.port_id) {
      const p = one(ports, b.port_id);
      Object.assign(f, { port_id: p?.id ?? null, fixed_ip_address: b.fixed_ip_address ?? p?.fixed_ips[0]?.ip_address ?? null, status: p ? "ACTIVE" : "DOWN" });
    }
    return { __status: 201, body: { floatingip: fipView(f) } };
  });
  r.get(`${N}/floatingips/:id`, ({ params }) => (one(floatingIps, params.id) ? { floatingip: fipView(one(floatingIps, params.id)) } : notFound("Floating IP", params.id)));
  r.put(`${N}/floatingips/:id`, ({ params, body }) => {
    const f = one(floatingIps, params.id);
    if (!f) return notFound("Floating IP", params.id);
    const b = { ...(body?.floatingip ?? {}) };
    if ("port_id" in b) {
      const p = b.port_id ? one(ports, b.port_id) : null;
      if (b.port_id && !p) return notFound("Port", b.port_id);
      const rt = p ? routers.find((x) => ports.some((y) => y.device_id === x.id && y.device_owner === "network:router_interface" && y.network_id === p.network_id)) : null;
      if (p && !rt) return fail(404, `External network ${f.floating_network_id} is not reachable from subnet ${p.fixed_ips[0]?.subnet_id}. Therefore, cannot associate Port ${p.id} with a Floating IP.`);
      Object.assign(f, { port_id: p?.id ?? null, fixed_ip_address: p ? b.fixed_ip_address ?? p.fixed_ips[0]?.ip_address : null, router_id: rt?.id ?? null, status: p ? "ACTIVE" : "DOWN" });
      delete b.port_id;
      delete b.fixed_ip_address;
    }
    Object.assign(f, b, { updated_at: now(), revision_number: f.revision_number + 1 });
    return { floatingip: fipView(f) };
  });
  r.del(`${N}/floatingips/:id`, ({ params }) => {
    const f = one(floatingIps, params.id);
    if (!f) return notFound("Floating IP", params.id);
    floatingIps.splice(floatingIps.indexOf(f), 1);
  });
  r.get(`${N}/floatingips/:id/port_forwardings`, ({ params }) => ({ port_forwardings: portForwardings[params.id] ?? [] }));
  r.post(`${N}/floatingips/:id/port_forwardings`, ({ params, body }) => {
    const pf = { id: newId("pf"), description: "", ...(body?.port_forwarding ?? {}) };
    (portForwardings[params.id] ??= []).push(pf);
    return { __status: 201, body: { port_forwarding: pf } };
  });
  r.put(`${N}/floatingips/:id/port_forwardings/:pf`, ({ params, body }) => {
    const pf = (portForwardings[params.id] ?? []).find((x) => x.id === params.pf);
    if (!pf) return notFound("Port forwarding", params.pf);
    Object.assign(pf, body?.port_forwarding ?? {});
    return { port_forwarding: pf };
  });
  r.del(`${N}/floatingips/:id/port_forwardings/:pf`, ({ params }) => {
    portForwardings[params.id] = (portForwardings[params.id] ?? []).filter((x) => x.id !== params.pf);
  });
  r.get(`${N}/floatingip_pools`, () => ({ floatingip_pools: subnets.filter((s) => networks.find((n) => n.id === s.network_id)?.["router:external"]).map((s) => ({ subnet_id: s.id, subnet_name: s.name, cidr: s.cidr, network_id: s.network_id, project_id: s.project_id })) }));

  // ------------------------------------------------------------------ security groups
  r.get(`${N}/security-groups`, ({ query: q }) => ({ security_groups: nList(securityGroups, q).map(sgView) }));
  r.post(`${N}/security-groups`, ({ body }) => {
    const b = body?.security_group ?? {};
    const id = newId("sg");
    const rules = ["IPv4", "IPv6"].map((e) => base({ id: newId("sgr"), security_group_id: id, direction: "egress", ethertype: e, protocol: null, port_range_min: null, port_range_max: null, remote_ip_prefix: null, remote_group_id: null, remote_address_group_id: null, normalized_cidr: null, belongs_to_default_sg: false }));
    const g = base({ id, name: b.name, description: b.description ?? "", security_group_rules: rules, stateful: b.stateful ?? true, shared: false });
    securityGroups.push(g);
    return { __status: 201, body: { security_group: g } };
  });
  r.get(`${N}/security-groups/:id`, ({ params }) => (one(securityGroups, params.id) ? { security_group: one(securityGroups, params.id) } : notFound("Security group", params.id)));
  r.put(`${N}/security-groups/:id`, ({ params, body }) => {
    const g = one(securityGroups, params.id);
    if (!g) return notFound("Security group", params.id);
    Object.assign(g, body?.security_group ?? {}, { updated_at: now() });
    return { security_group: g };
  });
  r.del(`${N}/security-groups/:id`, ({ params }) => {
    const g = one(securityGroups, params.id);
    if (!g) return notFound("Security group", params.id);
    if (g.name === "default") return fail(409, "Insufficient rights for removing default security group.");
    if (ports.some((p) => p.security_groups.includes(g.id))) return fail(409, `Security Group ${g.id} in use.`);
    securityGroups.splice(securityGroups.indexOf(g), 1);
  });
  r.get(`${N}/security-group-rules`, ({ query: q }) => ({ security_group_rules: nList(securityGroups.flatMap((g) => g.security_group_rules), q) }));
  r.post(`${N}/security-group-rules`, ({ body }) => {
    const b = body?.security_group_rule ?? {};
    const g = one(securityGroups, b.security_group_id);
    if (!g) return notFound("Security group", b.security_group_id);
    const dup = g.security_group_rules.find((x) => x.direction === b.direction && x.ethertype === (b.ethertype ?? "IPv4") && x.protocol === (b.protocol ?? null) && x.port_range_min === (b.port_range_min ?? null) && x.remote_ip_prefix === (b.remote_ip_prefix ?? null) && x.remote_group_id === (b.remote_group_id ?? null));
    if (dup) return fail(409, `Security group rule already exists. Rule id is ${dup.id}.`);
    const rule = base({ id: newId("sgr"), security_group_id: g.id, direction: b.direction ?? "ingress", ethertype: b.ethertype ?? "IPv4", protocol: b.protocol ?? null, port_range_min: b.port_range_min ?? null, port_range_max: b.port_range_max ?? null, remote_ip_prefix: b.remote_ip_prefix ?? null, remote_group_id: b.remote_group_id ?? null, remote_address_group_id: null, normalized_cidr: b.remote_ip_prefix ?? null, description: b.description ?? "", belongs_to_default_sg: g.name === "default", project_id: g.project_id, tenant_id: g.project_id });
    g.security_group_rules.push(rule);
    return { __status: 201, body: { security_group_rule: rule } };
  });
  r.get(`${N}/security-group-rules/:id`, ({ params }) => {
    const rule = securityGroups.flatMap((g) => g.security_group_rules).find((x) => x.id === params.id);
    return rule ? { security_group_rule: rule } : notFound("Security group rule", params.id);
  });
  r.del(`${N}/security-group-rules/:id`, ({ params }) => {
    const g = securityGroups.find((x) => x.security_group_rules.some((y) => y.id === params.id));
    if (!g) return notFound("Security group rule", params.id);
    g.security_group_rules = g.security_group_rules.filter((y) => y.id !== params.id);
  });

  // ------------------------------------------------------------------ trunks
  r.get(`${N}/trunks`, ({ query: q }) => ({ trunks: nList(trunks, q) }));
  r.post(`${N}/trunks`, ({ body }) => {
    const b = body?.trunk ?? {};
    const t = base({ id: newId("trunk"), name: b.name ?? "", port_id: b.port_id, status: "DOWN", admin_state_up: b.admin_state_up ?? true, sub_ports: b.sub_ports ?? [], description: b.description ?? "" });
    trunks.push(t);
    return { __status: 201, body: { trunk: t } };
  });
  r.get(`${N}/trunks/:id`, ({ params }) => (one(trunks, params.id) ? { trunk: one(trunks, params.id) } : notFound("Trunk", params.id)));
  r.put(`${N}/trunks/:id`, ({ params, body }) => {
    const t = one(trunks, params.id);
    if (!t) return notFound("Trunk", params.id);
    Object.assign(t, body?.trunk ?? {}, { updated_at: now() });
    return { trunk: t };
  });
  r.del(`${N}/trunks/:id`, ({ params }) => {
    const t = one(trunks, params.id);
    if (!t) return notFound("Trunk", params.id);
    if (t.status === "ACTIVE" && ports.find((p) => p.id === t.port_id)?.device_id) return fail(409, `Trunk ${t.id} is currently in use.`);
    trunks.splice(trunks.indexOf(t), 1);
  });
  r.get(`${N}/trunks/:id/get_subports`, ({ params }) => ({ sub_ports: one(trunks, params.id)?.sub_ports ?? [] }));
  r.put(`${N}/trunks/:id/add_subports`, ({ params, body }) => {
    const t = one(trunks, params.id);
    if (!t) return notFound("Trunk", params.id);
    t.sub_ports.push(...(body?.sub_ports ?? []));
    return t;
  });
  r.put(`${N}/trunks/:id/remove_subports`, ({ params, body }) => {
    const t = one(trunks, params.id);
    if (!t) return notFound("Trunk", params.id);
    const gone = new Set((body?.sub_ports ?? []).map((s) => s.port_id));
    t.sub_ports = t.sub_ports.filter((s) => !gone.has(s.port_id));
    return t;
  });

  // ------------------------------------------------------------------ QoS
  r.get(`${N}/qos/rule-types`, () => ({ rule_types: ["bandwidth_limit", "dscp_marking", "minimum_bandwidth", "packet_rate_limit", "minimum_packet_rate"].map((type) => ({ type })) }));
  r.get(`${N}/qos/rule-types/:type`, ({ params }) => ({ rule_type: { type: params.type, drivers: [{ name: "openvswitch", supported_parameters: [] }] } }));
  r.get(`${N}/qos/policies`, ({ query: q }) => ({ policies: nList(qosPolicies, q).map(qosView) }));
  r.post(`${N}/qos/policies`, ({ body }) => {
    const b = body?.policy ?? {};
    const p = base({ id: newId("qos-policy"), name: b.name, description: b.description ?? "", shared: !!b.shared, is_default: !!b.is_default, rules: [] });
    qosPolicies.push(p);
    return { __status: 201, body: { policy: qosView(p) } };
  });
  r.get(`${N}/qos/policies/:id`, ({ params }) => (one(qosPolicies, params.id) ? { policy: qosView(one(qosPolicies, params.id)) } : notFound("QoS policy", params.id)));
  r.put(`${N}/qos/policies/:id`, ({ params, body }) => {
    const p = one(qosPolicies, params.id);
    if (!p) return notFound("QoS policy", params.id);
    Object.assign(p, body?.policy ?? {}, { updated_at: now() });
    return { policy: qosView(p) };
  });
  r.del(`${N}/qos/policies/:id`, ({ params }) => {
    const p = one(qosPolicies, params.id);
    if (!p) return notFound("QoS policy", params.id);
    if (networks.some((n) => n.qos_policy_id === p.id) || ports.some((x) => x.qos_policy_id === p.id)) return fail(409, `QoS Policy ${p.id} is used by network or port.`);
    qosPolicies.splice(qosPolicies.indexOf(p), 1);
  });
  for (const [path, type] of Object.entries(RULE_PATHS)) {
    r.get(`${N}/qos/policies/:id/${path}`, ({ params }) => ({ [path]: qosRules.filter((x) => x.qos_policy_id === params.id && x.type === type) }));
    r.post(`${N}/qos/policies/:id/${path}`, ({ params, body }) => {
      const rule = { id: newId("qosrule"), type, qos_policy_id: params.id, ...(body?.[ruleKey(path)] ?? {}) };
      qosRules.push(rule);
      return { __status: 201, body: { [ruleKey(path)]: rule } };
    });
    r.put(`${N}/qos/policies/:id/${path}/:rid`, ({ params, body }) => {
      const rule = qosRules.find((x) => x.id === params.rid);
      if (!rule) return notFound("QoS rule", params.rid);
      Object.assign(rule, body?.[ruleKey(path)] ?? {});
      return { [ruleKey(path)]: rule };
    });
    r.del(`${N}/qos/policies/:id/${path}/:rid`, ({ params }) => {
      const i = qosRules.findIndex((x) => x.id === params.rid);
      if (i < 0) return notFound("QoS rule", params.rid);
      qosRules.splice(i, 1);
    });
  }

  // ------------------------------------------------------------------ pools, scopes, RBAC, NDP
  crud(r, `${N}/address-scopes`, { items: addressScopes, key: "address_scopes", one: "address_scope", scope: "neutron", what: "Address scope", make: (b) => base({ id: newId("ascope"), name: b.name, ip_version: Number(b.ip_version ?? 4), shared: !!b.shared }) });
  r.get(`${N}/subnetpools`, ({ query: q }) => ({ subnetpools: nList(subnetPools, q) }));
  r.post(`${N}/subnetpools`, ({ body }) => {
    const b = body?.subnetpool ?? {};
    const p = base({ id: newId("spool"), name: b.name, prefixes: b.prefixes ?? [], ip_version: String(b.prefixes?.[0] ?? "").includes(":") ? 6 : 4, default_prefixlen: Number(b.default_prefixlen ?? 24), min_prefixlen: Number(b.min_prefixlen ?? 8), max_prefixlen: Number(b.max_prefixlen ?? 32), default_quota: b.default_quota ?? null, shared: !!b.shared, is_default: !!b.is_default, address_scope_id: b.address_scope_id ?? null, description: b.description ?? "" });
    subnetPools.push(p);
    return { __status: 201, body: { subnetpool: p } };
  });
  r.get(`${N}/subnetpools/:id`, ({ params }) => (one(subnetPools, params.id) ? { subnetpool: one(subnetPools, params.id) } : notFound("Subnet pool", params.id)));
  r.put(`${N}/subnetpools/:id`, ({ params, body }) => {
    const p = one(subnetPools, params.id);
    if (!p) return notFound("Subnet pool", params.id);
    Object.assign(p, body?.subnetpool ?? {}, { updated_at: now() });
    return { subnetpool: p };
  });
  r.del(`${N}/subnetpools/:id`, ({ params }) => {
    const p = one(subnetPools, params.id);
    if (!p) return notFound("Subnet pool", params.id);
    if (subnets.some((s) => s.subnetpool_id === p.id)) return fail(409, `Unable to delete subnet pool: subnets allocated from it still exist.`);
    subnetPools.splice(subnetPools.indexOf(p), 1);
  });
  r.put(`${N}/subnetpools/:id/add_prefixes`, ({ params, body }) => {
    const p = one(subnetPools, params.id);
    if (!p) return notFound("Subnet pool", params.id);
    p.prefixes.push(...(body?.prefixes ?? []).filter((x) => !p.prefixes.includes(x)));
    return { prefixes: p.prefixes };
  });
  r.put(`${N}/subnetpools/:id/remove_prefixes`, ({ params, body }) => {
    const p = one(subnetPools, params.id);
    if (!p) return notFound("Subnet pool", params.id);
    p.prefixes = p.prefixes.filter((x) => !(body?.prefixes ?? []).includes(x));
    return { prefixes: p.prefixes };
  });
  r.put(`${N}/subnetpools/:id/onboard_network_subnets`, ({ params, body }) => {
    const p = one(subnetPools, params.id);
    if (!p) return notFound("Subnet pool", params.id);
    const moved = subnets.filter((s) => s.network_id === body?.network_id && s.ip_version === p.ip_version);
    for (const s of moved) s.subnetpool_id = p.id;
    return { network_id: body?.network_id, subnetpool_id: p.id, subnets: moved.map((s) => ({ id: s.id, cidr: s.cidr })) };
  });
  crud(r, `${N}/rbac-policies`, { items: rbacPolicies, key: "rbac_policies", one: "rbac_policy", scope: "neutron", what: "RBAC policy", make: (b) => ({ id: newId("rbac"), project_id: state.project, tenant_id: state.project, ...b }) });
  crud(r, `${N}/ndp-proxies`, { items: ndpProxies, key: "ndp_proxies", one: "ndp_proxy", scope: "neutron", what: "NDP proxy", make: (b) => base({ id: newId("ndp"), ...b, ip_address: b.ip_address ?? ports.find((p) => p.id === b.port_id)?.fixed_ips.find((f) => f.ip_address.includes(":"))?.ip_address ?? null }) });

  // ------------------------------------------------------------------ agents, availability, quotas
  r.get(`${N}/agents`, ({ query: q }) => (isAdmin() ? { agents: filter(agents, q) } : fail(403, "(rule:get_agent) is disallowed by policy")));
  r.get(`${N}/agents/:id`, ({ params }) => (one(agents, params.id) ? { agent: one(agents, params.id) } : notFound("Agent", params.id)));
  r.put(`${N}/agents/:id`, ({ params, body }) => {
    const a = one(agents, params.id);
    if (!a) return notFound("Agent", params.id);
    Object.assign(a, body?.agent ?? {});
    return { agent: a };
  });
  r.del(`${N}/agents/:id`, ({ params }) => {
    const a = one(agents, params.id);
    if (!a) return notFound("Agent", params.id);
    agents.splice(agents.indexOf(a), 1);
  });
  r.get(`${N}/agents/:id/l3-routers`, ({ params }) => ({ routers: routers.filter((x) => (agentRouters[params.id] ?? []).includes(x.id)) }));
  r.post(`${N}/agents/:id/l3-routers`, ({ params, body }) => {
    (agentRouters[params.id] ??= []).push(body?.router_id);
    return { __status: 201, body: null };
  });
  r.del(`${N}/agents/:id/l3-routers/:rid`, ({ params }) => {
    agentRouters[params.id] = (agentRouters[params.id] ?? []).filter((x) => x !== params.rid);
  });
  r.get(`${N}/agents/:id/dhcp-networks`, ({ params }) => ({ networks: networks.filter((x) => (agentNets[params.id] ?? []).includes(x.id)) }));
  r.post(`${N}/agents/:id/dhcp-networks`, ({ params, body }) => {
    (agentNets[params.id] ??= []).push(body?.network_id);
    return { __status: 201, body: null };
  });
  r.del(`${N}/agents/:id/dhcp-networks/:nid`, ({ params }) => {
    agentNets[params.id] = (agentNets[params.id] ?? []).filter((x) => x !== params.nid);
  });
  r.get(`${N}/network-ip-availabilities`, ({ query: q }) => ({ network_ip_availabilities: filter(networks.filter((n) => subnets.some((s) => s.network_id === n.id)), q).map(ipAvailability) }));
  r.get(`${N}/network-ip-availabilities/:id`, ({ params }) => (one(networks, params.id) ? { network_ip_availability: ipAvailability(one(networks, params.id)) } : notFound("Network", params.id)));
  r.get(`${N}/quotas`, () => ({ quotas: Object.entries(neutronQuotas).map(([pid, q]) => ({ project_id: pid, tenant_id: pid, ...q })) }));
  r.get(`${N}/quotas/:pid`, ({ params }) => ({ quota: quotaOf(params.pid) }));
  r.get(`${N}/quotas/:pid/default`, () => ({ quota: quotaDefaults }));
  r.get(`${N}/quotas/:pid/details`, ({ params }) => {
    const l = quotaOf(params.pid), u = used(params.pid);
    return { quota: Object.fromEntries(Object.entries(l).map(([k, v]) => [k, { limit: v, used: u[k] ?? 0, reserved: 0 }])) };
  });
  r.put(`${N}/quotas/:pid`, ({ params, body }) => {
    Object.assign(quotaOf(params.pid), Object.fromEntries(Object.entries(body?.quota ?? {}).map(([k, v]) => [k, Number(v)])));
    return { quota: quotaOf(params.pid) };
  });
  r.del(`${N}/quotas/:pid`, ({ params }) => {
    delete neutronQuotas[params.pid];
  });
  r.get(`${N}/service-providers`, () => ({ service_providers: [{ service_type: "L3_ROUTER_NAT", name: "ha", default: false }, { service_type: "L3_ROUTER_NAT", name: "single_node", default: true }] }));
  r.get(`${N}/segments`, () => ({ segments: networks.map((n) => ({ id: uuid(`segment:${n.id}`), network_id: n.id, name: null, network_type: n["provider:network_type"], physical_network: n["provider:physical_network"], segmentation_id: n["provider:segmentation_id"], description: "" })) }));
  r.get(`${N}/address-groups`, () => ({ address_groups: [] }));
  r.get(`${N}/auto-allocated-topology/:pid`, () => fail(404, "Deployment error: No default router:external network."));
};
