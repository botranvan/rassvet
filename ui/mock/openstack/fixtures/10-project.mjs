// Project "web-platform": instances, volumes, networks, routers, security groups, floating IPs,
// key pairs and images, plus Octavia load balancers, Magnum clusters and Designate zones.
// Enough for Export to Terraform (shots/terraform.mjs); add fixtures for other pages as needed.
const P = "p-demo";
const u = (n) => `${n.toString(16).padStart(8, "0")}-7c1e-4a2b-9f3d-${(n * 7919).toString(16).padStart(12, "0")}`;
const T = "2026-12-10T08:00:00Z";
const ext = { id: u(1), name: "public", status: "ACTIVE", admin_state_up: true, shared: false, "router:external": true, subnets: [u(2)], project_id: "p-admin", mtu: 1500 };
const extSub = { id: u(2), name: "public-v4", network_id: ext.id, cidr: "203.0.113.0/24", ip_version: 4, gateway_ip: "203.0.113.1", enable_dhcp: false, project_id: "p-admin" };
const nets = [
  { id: u(10), name: "web-net", subnets: [u(11)], cidr: "10.10.0.0/24", gw: "10.10.0.1" },
  { id: u(12), name: "db-net", subnets: [u(13)], cidr: "10.20.0.0/24", gw: "10.20.0.1" },
  { id: u(14), name: "k8s-net", subnets: [u(15)], cidr: "10.30.0.0/22", gw: "10.30.0.1" },
];
const networks = [ext, ...nets.map((n) => ({ id: n.id, name: n.name, status: "ACTIVE", admin_state_up: true, shared: false, "router:external": false, subnets: n.subnets, project_id: P, mtu: 1450, port_security_enabled: true, dns_domain: "web.example.com." }))];
const subnets = [extSub, ...nets.map((n) => ({ id: n.subnets[0], name: `${n.name}-v4`, network_id: n.id, cidr: n.cidr, ip_version: 4, gateway_ip: n.gw, enable_dhcp: true, dns_nameservers: ["1.1.1.1", "8.8.8.8"], allocation_pools: [{ start: n.cidr.replace(/0\/\d+$/, "10"), end: n.cidr.replace(/0\/\d+$/, "200") }], project_id: P }))];
const sgs = [
  { id: u(20), name: "default", description: "Default security group", project_id: P, security_group_rules: [
    { id: u(21), security_group_id: u(20), direction: "egress", ethertype: "IPv4", protocol: null, port_range_min: null, port_range_max: null, remote_ip_prefix: null, remote_group_id: null },
    { id: u(22), security_group_id: u(20), direction: "ingress", ethertype: "IPv4", protocol: null, port_range_min: null, port_range_max: null, remote_ip_prefix: null, remote_group_id: u(20) } ] },
  { id: u(23), name: "web", description: "HTTP, HTTPS and SSH", project_id: P, security_group_rules: [
    { id: u(24), security_group_id: u(23), direction: "ingress", ethertype: "IPv4", protocol: "tcp", port_range_min: 443, port_range_max: 443, remote_ip_prefix: "0.0.0.0/0", remote_group_id: null, description: "HTTPS" },
    { id: u(25), security_group_id: u(23), direction: "ingress", ethertype: "IPv4", protocol: "tcp", port_range_min: 80, port_range_max: 80, remote_ip_prefix: "0.0.0.0/0", remote_group_id: null, description: "HTTP" },
    { id: u(26), security_group_id: u(23), direction: "ingress", ethertype: "IPv4", protocol: "tcp", port_range_min: 22, port_range_max: 22, remote_ip_prefix: "198.51.100.0/24", remote_group_id: null, description: "SSH from the office" } ] },
  { id: u(27), name: "postgres", description: "PostgreSQL from web-net", project_id: P, security_group_rules: [
    { id: u(28), security_group_id: u(27), direction: "ingress", ethertype: "IPv4", protocol: "tcp", port_range_min: 5432, port_range_max: 5432, remote_ip_prefix: "10.10.0.0/24", remote_group_id: null } ] },
];
const flavors = { "m1.small": 1, "m1.medium": 2, "c2.large": 4, "bfv.2c4g": 2 };
const img = { id: u(30), name: "ubuntu-24.04", status: "active", visibility: "public", protected: false, disk_format: "qcow2", container_format: "bare", size: 612368384, virtual_size: 3758096384, min_disk: 10, min_ram: 512, owner: "p-admin", created_at: T, updated_at: T, tags: [] };
const img2 = { ...img, id: u(31), name: "debian-12", size: 402653184 };
const vms = [
  ["web-01", "ACTIVE", "bfv.2c4g", 0, 11, ["web", "default"], true],
  ["web-02", "ACTIVE", "bfv.2c4g", 0, 12, ["web", "default"], true],
  ["web-03", "ACTIVE", "m1.medium", 0, 13, ["web", "default"], false],
  ["api-01", "ACTIVE", "m1.medium", 0, 21, ["web", "default"], false],
  ["api-02", "ACTIVE", "m1.medium", 0, 22, ["web", "default"], false],
  ["db-01", "ACTIVE", "c2.large", 1, 11, ["postgres", "default"], false],
  ["db-02", "SHUTOFF", "c2.large", 1, 12, ["postgres", "default"], false],
  ["bastion", "ACTIVE", "m1.small", 0, 5, ["web"], false],
  ["worker-01", "ACTIVE", "m1.medium", 2, 11, ["default"], false],
  ["worker-02", "ACTIVE", "m1.medium", 2, 12, ["default"], false],
  ["batch-old", "SHUTOFF", "m1.small", 2, 99, ["default"], false],
];
const ports = [], servers = [], volumes = [];
vms.forEach(([name, status, flavor, ni, host, groups, bfv], i) => {
  const id = u(100 + i), n = nets[ni], addr = n.cidr.replace(/0\/\d+$/, String(host));
  const port = { id: u(200 + i), name: "", network_id: n.id, device_id: id, device_owner: "compute:nova", mac_address: `fa:16:3e:00:00:${(16 + i).toString(16)}`, status: "ACTIVE", fixed_ips: [{ subnet_id: n.subnets[0], ip_address: addr }], security_groups: groups.map((g) => sgs.find((s) => s.name === g).id), project_id: P, admin_state_up: true };
  ports.push(port);
  const vols = [];
  if (bfv) { const v = { id: u(300 + i), name: `${name}-root`, status: "in-use", size: 40, volume_type: "ceph-ssd", bootable: "true", attachments: [{ server_id: id, device: "/dev/vda", attachment_id: u(400 + i) }], availability_zone: "nova", created_at: T, volume_image_metadata: { image_id: img.id, image_name: img.name } }; volumes.push(v); vols.push(v.id); }
  if (name.startsWith("db")) { const v = { id: u(320 + i), name: `${name}-data`, status: "in-use", size: 200, volume_type: "ceph-ssd", bootable: "false", attachments: [{ server_id: id, device: "/dev/vdb", attachment_id: u(420 + i) }], availability_zone: "nova", created_at: T }; volumes.push(v); vols.push(v.id); }
  servers.push({
    id, name, status, created: T, updated: T, tenant_id: P, user_id: "u-admin", key_name: i < 8 ? "ops-team" : "ci-deploy", metadata: { role: name.split("-")[0] },
    flavor: { original_name: flavor, vcpus: flavors[flavor], ram: flavors[flavor] * 2048, disk: bfv ? 0 : 20 },
    image: bfv ? "" : { id: i % 3 ? img.id : img2.id },
    addresses: { [n.name]: [{ addr, version: 4, "OS-EXT-IPS:type": "fixed", "OS-EXT-IPS-MAC:mac_addr": port.mac_address }] },
    security_groups: groups.map((g) => ({ name: g })), "os-extended-volumes:volumes_attached": vols.map((v) => ({ id: v, delete_on_termination: false })),
    "OS-EXT-AZ:availability_zone": "nova", "OS-EXT-STS:vm_state": status === "ACTIVE" ? "active" : "stopped", "OS-EXT-STS:power_state": status === "ACTIVE" ? 1 : 4, tags: [],
  });
});
volumes.push({ id: u(350), name: "shared-uploads", status: "available", size: 500, volume_type: "ceph-hdd", bootable: "false", attachments: [], availability_zone: "nova", created_at: T });
volumes.push({ id: u(351), name: "backup-staging", status: "available", size: 100, volume_type: "ceph-hdd", bootable: "false", attachments: [], availability_zone: "nova", created_at: T });
const routers = [
  { id: u(40), name: "edge-router", status: "ACTIVE", admin_state_up: true, project_id: P, external_gateway_info: { network_id: ext.id, enable_snat: true, external_fixed_ips: [{ subnet_id: extSub.id, ip_address: "203.0.113.10" }] } },
  { id: u(41), name: "k8s-router", status: "ACTIVE", admin_state_up: true, project_id: P, external_gateway_info: { network_id: ext.id, enable_snat: true, external_fixed_ips: [{ subnet_id: extSub.id, ip_address: "203.0.113.11" }] } },
];
nets.forEach((n, i) => ports.push({ id: u(500 + i), name: "", network_id: n.id, device_id: i < 2 ? routers[0].id : routers[1].id, device_owner: "network:router_interface", mac_address: `fa:16:3e:00:01:0${i}`, status: "ACTIVE", fixed_ips: [{ subnet_id: n.subnets[0], ip_address: n.gw }], project_id: P }));
const fips = [
  { id: u(60), floating_ip_address: "203.0.113.21", floating_network_id: ext.id, port_id: ports[0].id, fixed_ip_address: "10.10.0.11", router_id: routers[0].id, status: "ACTIVE", project_id: P, dns_name: "web-01", dns_domain: "web.example.com." },
  { id: u(61), floating_ip_address: "203.0.113.22", floating_network_id: ext.id, port_id: ports[7].id, fixed_ip_address: "10.10.0.5", router_id: routers[0].id, status: "ACTIVE", project_id: P },
  { id: u(62), floating_ip_address: "203.0.113.40", floating_network_id: ext.id, port_id: null, fixed_ip_address: null, router_id: null, status: "DOWN", project_id: P },
];
const keypairs = [
  { keypair: { name: "ops-team", fingerprint: "3c:91:5e:a2:0f:7d:44:b8:19:c6:2e:d0:8a:55:f1:3b", type: "ssh", public_key: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIK0b2l8bq7mF0aT1x ops-team" } },
  { keypair: { name: "ci-deploy", fingerprint: "a7:02:6b:e9:31:c4:58:0d:9f:12:b3:47:6e:a8:d5:20", type: "ssh", public_key: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIM4t7c2Qz9ndW8kP ci-deploy" } },
];
// Octavia
const lbs = [
  { id: u(70), name: "web-lb", vip_address: "10.10.0.50", vip_subnet_id: nets[0].subnets[0], vip_network_id: nets[0].id, vip_port_id: u(71), provisioning_status: "ACTIVE", operating_status: "ONLINE", project_id: P, listeners: [{ id: u(72) }, { id: u(73) }], pools: [{ id: u(74) }], admin_state_up: true, provider: "amphora" },
  { id: u(75), name: "api-lb", vip_address: "10.10.0.60", vip_subnet_id: nets[0].subnets[0], vip_network_id: nets[0].id, vip_port_id: u(76), provisioning_status: "ACTIVE", operating_status: "ONLINE", project_id: P, listeners: [{ id: u(77) }], pools: [{ id: u(78) }], admin_state_up: true, provider: "amphora" },
];
const listeners = [
  { id: u(72), name: "https", protocol: "TERMINATED_HTTPS", protocol_port: 443, default_pool_id: u(74), loadbalancers: [{ id: u(70) }], project_id: P, admin_state_up: true, l7policies: [], tags: [], sni_container_refs: [], allowed_cidrs: null, connection_limit: -1, default_tls_container_ref: "https://kms.example.com:9311/v1/containers/web-cert" },
  { id: u(73), name: "http", protocol: "HTTP", protocol_port: 80, default_pool_id: u(74), loadbalancers: [{ id: u(70) }], project_id: P, admin_state_up: true, l7policies: [], tags: [], sni_container_refs: [], allowed_cidrs: null, connection_limit: -1 },
  { id: u(77), name: "api", protocol: "HTTP", protocol_port: 8080, default_pool_id: u(78), loadbalancers: [{ id: u(75) }], project_id: P, admin_state_up: true, l7policies: [], tags: [], sni_container_refs: [], allowed_cidrs: null, connection_limit: -1 },
];
const pools = [
  { id: u(74), name: "web-pool", protocol: "HTTP", lb_algorithm: "ROUND_ROBIN", loadbalancers: [{ id: u(70) }], listeners: [{ id: u(72) }, { id: u(73) }], members: [{ id: u(80) }, { id: u(81) }, { id: u(82) }], healthmonitor_id: u(85), project_id: P, admin_state_up: true },
  { id: u(78), name: "api-pool", protocol: "HTTP", lb_algorithm: "LEAST_CONNECTIONS", loadbalancers: [{ id: u(75) }], listeners: [{ id: u(77) }], members: [{ id: u(83) }, { id: u(84) }], healthmonitor_id: null, project_id: P, admin_state_up: true },
];
const members = {
  [u(74)]: [["web-01", "10.10.0.11"], ["web-02", "10.10.0.12"], ["web-03", "10.10.0.13"]].map(([name, a], i) => ({ id: u(80 + i), name, address: a, protocol_port: 80, weight: 1, subnet_id: nets[0].subnets[0], admin_state_up: true, operating_status: "ONLINE" })),
  [u(78)]: [["api-01", "10.10.0.21"], ["api-02", "10.10.0.22"]].map(([name, a], i) => ({ id: u(83 + i), name, address: a, protocol_port: 8080, weight: 1, subnet_id: nets[0].subnets[0], admin_state_up: true, operating_status: "ONLINE" })),
};
const monitors = [{ id: u(85), name: "web-health", type: "HTTP", delay: 5, timeout: 3, max_retries: 3, max_retries_down: 3, http_method: "GET", url_path: "/healthz", expected_codes: "200", pools: [{ id: u(74) }], project_id: P, admin_state_up: true }];
// Magnum
const templates = [{ uuid: u(90), name: "k8s-1.31-calico", coe: "kubernetes", driver: "k8s_capi_helm_v1", network_driver: "calico", image_id: img.id, keypair_id: "ops-team", external_network_id: ext.id, flavor_id: "m1.medium", master_flavor_id: "m1.medium", docker_volume_size: 50, labels: { kube_tag: "v1.31.4" }, public: false, project_id: P }];
const clusters = [{ uuid: u(91), name: "prod-k8s", status: "CREATE_COMPLETE", cluster_template_id: u(90), master_count: 3, node_count: 5, keypair: "ops-team", flavor_id: "m1.medium", master_flavor_id: "m1.medium", create_timeout: 60, labels: { kube_tag: "v1.31.4" }, project_id: P, fixed_network: nets[2].id, fixed_subnet: nets[2].subnets[0] }];
// Designate
const zones = [
  { id: u(95), name: "web.example.com.", email: "dns@example.com", ttl: 3600, type: "PRIMARY", status: "ACTIVE", project_id: P, description: "Public zone of the web platform" },
  { id: u(96), name: "internal.example.com.", email: "dns@example.com", ttl: 300, type: "PRIMARY", status: "ACTIVE", project_id: P },
];
const rr = (id, zone, name, type, records, ttl = null) => ({ id: u(id), zone_id: zone.id, zone_name: zone.name, name, type, records, ttl, status: "ACTIVE", project_id: P });
const recordsets = [
  rr(97, zones[0], "web.example.com.", "SOA", ["ns1.example.com. dns.example.com. 1765353600 3584 600 86400 3600"]),
  rr(98, zones[0], "web.example.com.", "NS", ["ns1.example.com.", "ns2.example.com."]),
  rr(99, zones[0], "www.web.example.com.", "A", ["203.0.113.21"], 300),
  rr(100, zones[0], "api.web.example.com.", "CNAME", ["www.web.example.com."], 300),
  rr(101, zones[1], "internal.example.com.", "SOA", ["ns1.example.com. dns.example.com. 1765353600 3584 600 86400 3600"]),
  rr(102, zones[1], "internal.example.com.", "NS", ["ns1.example.com."]),
  rr(103, zones[1], "db.internal.example.com.", "A", ["10.20.0.11", "10.20.0.12"], 60),
];

const list = (key, arr) => ({ query }) => {
  const pid = query.get("project_id");
  const lim = Number(query.get("limit") || 0);
  let a = pid ? arr.filter((x) => (x.project_id ?? x.tenant_id) === pid) : arr;
  if (lim) a = a.slice(0, lim);
  return { [key]: a };
};
export default (r) => {
  r.get("/identity/cli", () => ({ cloud_id: "hanoi", cloud_name: "Hanoi lab", auth_url: "https://keystone.hanoi.example.com:5000/v3", region: "RegionOne", project_id: P, project_name: "web-platform", user_name: "admin", user_domain: "Default", project_domain: "Default", interface: "public", identity_api_version: 3 }));
  r.get("/os/compute/servers/detail", list("servers", servers));
  r.get("/os/volume/volumes/detail", list("volumes", volumes));
  r.get("/os/network/networks", list("networks", networks));
  r.get("/os/network/subnets", list("subnets", subnets));
  r.get("/os/network/ports", list("ports", ports));
  r.get("/os/network/routers", list("routers", routers));
  r.get("/os/network/security-groups", list("security_groups", sgs));
  r.get("/os/network/floatingips", list("floatingips", fips));
  r.get("/os/compute/os-keypairs", () => ({ keypairs }));
  r.get("/image/images", () => ({ images: [img, img2], truncated: false }));
  r.get("/ext/octavia/os/lbaas/loadbalancers", list("loadbalancers", lbs));
  r.get("/ext/octavia/os/lbaas/listeners", list("listeners", listeners));
  r.get("/ext/octavia/os/lbaas/pools", list("pools", pools));
  r.get("/ext/octavia/os/lbaas/healthmonitors", list("healthmonitors", monitors));
  r.get("/ext/octavia/os/lbaas/pools/:id/members", ({ params }) => ({ members: members[params.id] ?? [] }));
  r.get("/ext/magnum/os/clustertemplates", () => ({ clustertemplates: templates }));
  r.get("/ext/magnum/os/clusters/detail", () => ({ clusters }));
  r.get("/ext/designate/os/zones", () => ({ zones }));
  r.get("/ext/designate/os/recordsets", () => ({ recordsets }));
};
