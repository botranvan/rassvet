// Shared inventory of the mock OpenStack lab "Hanoi lab" (region RegionOne): Keystone, Nova,
// Glance, Cinder, Neutron, Swift and Barbican, plus the Octavia, Magnum and Designate
// extensions. Fixture modules read and change these objects, so a change made on one page
// (stop an instance, create a volume…) shows on the others.
//
// Who is signed in: MOCK_ROLE=admin (default; user "admin", admin role in web-platform) or
// MOCK_ROLE=member (user "alice", member role) — or POST /api/__role/<admin|member>.

const now = Date.now();
/** ISO time `minutesAgo` minutes ago (negative: in the future). */
export const iso = (minutesAgo = 0) => new Date(now - minutesAgo * 60_000).toISOString().replace(/\.\d+Z$/, "Z");
/** Cinder / Neutron style: no zone, microseconds. */
export const isoMicro = (minutesAgo = 0) => new Date(now - minutesAgo * 60_000).toISOString().replace(/\.(\d+)Z$/, ".$1000");
export const day = 24 * 60;
export const GiB = 1024 ** 3;
export const MiB = 1024 ** 2;

/** A stable UUID for a name, so ids don't change between runs. */
export function uuid(seed) {
  let h1 = 0x811c9dc5, h2 = 0x01000193, h3 = 0x9e3779b9, h4 = 0x85ebca6b;
  for (const c of String(seed)) {
    const k = c.charCodeAt(0);
    h1 = Math.imul(h1 ^ k, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ k, 0x5bd1e995) >>> 0;
    h3 = Math.imul(h3 ^ (k + 17), 0x27d4eb2d) >>> 0;
    h4 = Math.imul(h4 ^ (k + 31), 0x165667b1) >>> 0;
  }
  const hex = [h1, h2, h3, h4].map((x) => x.toString(16).padStart(8, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${"89ab"[h3 % 4]}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
/** Keystone-style ids: 32 hex characters. */
export const ksid = (seed) => uuid(seed).replace(/-/g, "");
export const mac = (seed) => `fa:16:3e:${uuid(seed).replace(/-/g, "").slice(0, 6).match(/../g).join(":")}`;

export const cloud = { id: "hanoi", name: "Hanoi lab", platform: "openstack", default_domain: "Default" };
export const clouds = [cloud];
export const regions = ["RegionOne", "RegionTwo"];
export const authUrl = "https://keystone.hanoi.example.com:5000/v3";

// ======================================================================== Keystone

export const domains = [
  { id: "default", name: "Default", enabled: true, description: "The default domain" },
  { id: ksid("domain:corp"), name: "corp", enabled: true, description: "Company directory (LDAP, read-only)" },
  { id: ksid("domain:partners"), name: "partners", enabled: false, description: "Partner accounts (disabled until the 2027 contracts)" },
];
const D = domains[0].id, CORP = domains[1].id, PARTNERS = domains[2].id;

const proj = (name, description, domain_id = D, extra = {}) => ({
  id: ksid(`project:${name}`), name, description, domain_id, enabled: true, parent_id: domain_id, is_domain: false, tags: [], options: {}, ...extra,
});
export const projects = [
  proj("admin", "Bootstrap project for initializing the cloud."),
  proj("service", "Service accounts of the OpenStack services."),
  proj("web-platform", "Public web shop: frontends, API and PostgreSQL.", D, { tags: ["prod", "team-web"] }),
  proj("data-lake", "Analytics: Spark workers and the object store.", D, { tags: ["prod", "team-data"] }),
  proj("ml-research", "GPU instances for model training.", D, { tags: ["gpu", "team-ml"] }),
  proj("staging", "Pre-production copies of web-platform.", D, { tags: ["staging", "team-web"] }),
  proj("sandbox", "Personal experiments; cleaned up every quarter.", CORP, { tags: ["dev"] }),
  proj("partner-x", "Integration tests with Partner X.", PARTNERS, { enabled: false }),
];
// A child project, to show the hierarchy.
projects.push({ ...proj("web-platform-ci", "CI runners of web-platform.", D), parent_id: projects[2].id });
export const P = Object.fromEntries(projects.map((p) => [p.name, p.id]));

const usr = (name, extra = {}) => ({
  id: ksid(`user:${name}`), name, domain_id: D, enabled: true, password_expires_at: null, options: {}, ...extra,
});
export const users = [
  usr("admin", { email: "cloud-admin@hanoi.example.com", description: "Cloud administrator", default_project_id: P["admin"] }),
  usr("alice", { email: "alice@example.com", description: "Web team lead", default_project_id: P["web-platform"] }),
  usr("bob", { email: "bob@example.com", description: "Backend developer", default_project_id: P["web-platform"] }),
  usr("dave", { email: "dave@example.com", description: "Data engineer", default_project_id: P["data-lake"] }),
  usr("erin", { email: "erin@example.com", description: "ML researcher", default_project_id: P["ml-research"], password_expires_at: iso(-12 * day) }),
  usr("ci-deploy", { description: "CI/CD service account", default_project_id: P["web-platform"] }),
  usr("frank", { email: "frank@example.com", description: "Left the company", enabled: false }),
  usr("carol", { domain_id: CORP, email: "carol@corp.example.com", description: "Auditor (LDAP)" }),
  usr("hung.nguyen", { domain_id: CORP, email: "hung.nguyen@corp.example.com", description: "Network engineer (LDAP)" }),
  ...["nova", "neutron", "glance", "cinder", "placement", "swift", "barbican", "octavia", "magnum", "designate"].map((s) =>
    usr(s, { description: `${s} service user`, default_project_id: P["service"] })),
];
export const U = Object.fromEntries(users.map((u) => [u.name, u.id]));

const role = (name, description = null, domain_id = null) => ({ id: ksid(`role:${name}`), name, description, domain_id, options: {} });
export const roles = [
  role("admin", "Full access to the cloud"),
  role("member", "Work inside a project"),
  role("reader", "Read-only access"),
  role("manager", "Manage a project's members"),
  role("service", "OpenStack service users"),
  role("load-balancer_member"),
  role("load-balancer_observer"),
  role("creator", "Barbican: create secrets"),
  role("heat_stack_owner"),
];
export const R = Object.fromEntries(roles.map((r) => [r.name, r.id]));

export const groups = [
  { id: ksid("group:ops-team"), name: "ops-team", domain_id: D, description: "Cloud operations (on call)" },
  { id: ksid("group:developers"), name: "developers", domain_id: D, description: "All developers" },
  { id: ksid("group:auditors"), name: "auditors", domain_id: CORP, description: "Read-only auditors (LDAP group)" },
];
export const G = Object.fromEntries(groups.map((g) => [g.name, g.id]));
export const groupMembers = {
  [G["ops-team"]]: [U.admin, U["hung.nguyen"]],
  [G.developers]: [U.alice, U.bob, U.dave, U.erin],
  [G.auditors]: [U.carol],
};

/** Role assignments: { role, user | group, project | domain | system }. */
export const assignments = [
  { role: R.admin, user: U.admin, project: P.admin },
  { role: R.admin, user: U.admin, project: P["web-platform"] },
  { role: R.admin, user: U.admin, system: "all" },
  { role: R.member, user: U.alice, project: P["web-platform"] },
  { role: R.manager, user: U.alice, project: P["web-platform"] },
  { role: R.member, user: U.alice, project: P.staging },
  { role: R["load-balancer_member"], user: U.alice, project: P["web-platform"] },
  { role: R.member, user: U.bob, project: P["web-platform"] },
  { role: R.member, user: U.bob, project: P.staging },
  { role: R.member, user: U.dave, project: P["data-lake"] },
  { role: R.reader, user: U.dave, project: P["web-platform"] },
  { role: R.member, user: U.erin, project: P["ml-research"] },
  { role: R.member, user: U["ci-deploy"], project: P["web-platform"] },
  { role: R.member, user: U["ci-deploy"], project: P["web-platform-ci"] },
  { role: R.member, user: U["hung.nguyen"], project: P.sandbox },
  { role: R.member, group: G.developers, project: P.sandbox },
  { role: R.admin, group: G["ops-team"], project: P.admin },
  { role: R.reader, group: G.auditors, domain: D },
  ...["nova", "neutron", "glance", "cinder", "placement", "swift", "barbican", "octavia", "magnum", "designate"].flatMap((s) => [
    { role: R.admin, user: U[s], project: P.service },
    { role: R.service, user: U[s], project: P.service },
  ]),
];

const svc = (type, name, description) => ({ id: ksid(`service:${type}`), type, name, description, enabled: true });
export const services = [
  svc("identity", "keystone", "OpenStack Identity"),
  svc("compute", "nova", "OpenStack Compute"),
  svc("placement", "placement", "Placement API"),
  svc("image", "glance", "OpenStack Image"),
  svc("block-storage", "cinderv3", "Cinder Volume Service V3"),
  svc("network", "neutron", "OpenStack Networking"),
  svc("object-store", "swift", "Ceph RGW Swift API"),
  svc("key-manager", "barbican", "Key Manager"),
  svc("load-balancer", "octavia", "Octavia Load Balancing"),
  svc("container-infra", "magnum", "Container Infrastructure Management"),
  svc("dns", "designate", "DNS as a Service"),
];
const svcUrl = {
  identity: ["https://keystone.hanoi.example.com:5000/v3", "http://keystone.int.hanoi:5000/v3"],
  compute: ["https://nova.hanoi.example.com:8774/v2.1", "http://nova.int.hanoi:8774/v2.1"],
  placement: ["https://placement.hanoi.example.com:8778", "http://placement.int.hanoi:8778"],
  image: ["https://glance.hanoi.example.com:9292", "http://glance.int.hanoi:9292"],
  "block-storage": ["https://cinder.hanoi.example.com:8776/v3/$(project_id)s", "http://cinder.int.hanoi:8776/v3/$(project_id)s"],
  network: ["https://neutron.hanoi.example.com:9696", "http://neutron.int.hanoi:9696"],
  "object-store": ["https://s3.hanoi.example.com/swift/v1/AUTH_$(project_id)s", "http://rgw.int.hanoi:8080/swift/v1/AUTH_$(project_id)s"],
  "key-manager": ["https://barbican.hanoi.example.com:9311", "http://barbican.int.hanoi:9311"],
  "load-balancer": ["https://octavia.hanoi.example.com:9876", "http://octavia.int.hanoi:9876"],
  "container-infra": ["https://magnum.hanoi.example.com:9511/v1", "http://magnum.int.hanoi:9511/v1"],
  dns: ["https://designate.hanoi.example.com:9001", "http://designate.int.hanoi:9001"],
};
export const endpoints = services.flatMap((s) =>
  regions.flatMap((region) => {
    // RegionTwo is a small edge site: compute, network, image, block storage and identity only.
    if (region === "RegionTwo" && !["identity", "compute", "placement", "image", "block-storage", "network"].includes(s.type)) return [];
    const [pub, int] = svcUrl[s.type].map((u) => (region === "RegionTwo" ? u.replace("hanoi", "haiphong") : u));
    return ["public", "internal", "admin"].map((iface) => ({
      id: ksid(`endpoint:${s.type}:${region}:${iface}`), service_id: s.id, interface: iface, region_id: region, region, url: iface === "public" ? pub : int, enabled: true,
    }));
  }),
);
export const ksRegions = [
  { id: "RegionOne", description: "Hanoi data centre", parent_region_id: null },
  { id: "RegionTwo", description: "Hai Phong edge site", parent_region_id: null },
];

export const identityProviders = [
  { id: "corp-sso", description: "Corporate Keycloak (OIDC)", enabled: true, domain_id: CORP, remote_ids: ["https://sso.corp.example.com/realms/corp"], authorization_ttl: null },
  { id: "partner-saml", description: "Partner X ADFS (SAML2)", enabled: false, domain_id: PARTNERS, remote_ids: ["https://adfs.partner-x.example/adfs/services/trust"], authorization_ttl: null },
];
export const idpProtocols = {
  "corp-sso": [{ id: "openid", mapping_id: "corp-oidc-mapping", remote_id_attribute: "HTTP_OIDC_ISS" }],
  "partner-saml": [{ id: "saml2", mapping_id: "partner-saml-mapping", remote_id_attribute: null }],
};
export const mappings = [
  { id: "corp-oidc-mapping", schema_version: "1.0", rules: [{ local: [{ user: { name: "{0}", email: "{1}" } }, { group: { name: "developers", domain: { name: "Default" } } }], remote: [{ type: "OIDC-preferred_username" }, { type: "OIDC-email" }] }] },
  { id: "partner-saml-mapping", schema_version: "1.0", rules: [{ local: [{ user: { name: "{0}" } }], remote: [{ type: "NameID" }] }] },
];
export const serviceProviders = [
  { id: "haiphong-keystone", description: "Keystone of the Hai Phong site", enabled: true, auth_url: "https://keystone.haiphong.example.com:5000/v3/OS-FEDERATION/identity_providers/hanoi/protocols/saml2/auth", sp_url: "https://keystone.haiphong.example.com:5000/Shibboleth.sso/SAML2/ECP", relay_state_prefix: "ss:mem:" },
];

export const appCredentials = [
  { id: ksid("appcred:gitlab-ci"), name: "gitlab-ci", description: "GitLab deploy job", user_id: U.admin, project_id: P["web-platform"], roles: [{ id: R.member, name: "member" }], expires_at: iso(-90 * day), unrestricted: false, access_rules: [] },
  { id: ksid("appcred:terraform"), name: "terraform", description: "Terraform state of web-platform", user_id: U.admin, project_id: P["web-platform"], roles: [{ id: R.member, name: "member" }, { id: R["load-balancer_member"], name: "load-balancer_member" }], expires_at: null, unrestricted: false, access_rules: [] },
  { id: ksid("appcred:backup-script"), name: "backup-script", description: "Nightly volume backups", user_id: U.alice, project_id: P["web-platform"], roles: [{ id: R.member, name: "member" }], expires_at: iso(-30 * day), unrestricted: false, access_rules: [] },
  { id: ksid("appcred:grafana"), name: "grafana", description: "Read-only for dashboards", user_id: U.admin, project_id: P.admin, roles: [{ id: R.reader, name: "reader" }], expires_at: null, unrestricted: false, access_rules: [] },
];
export const ec2Credentials = [
  { access: "5f2c0e7a9b1d4c3e8a6f0b2d4e6a8c1f", secret: "9d8c7b6a5f4e3d2c1b0a9f8e7d6c5b4a", tenant_id: P["web-platform"], user_id: U.admin, trust_id: null },
  { access: "a1b2c3d4e5f60718293a4b5c6d7e8f90", secret: "0f9e8d7c6b5a49382716a5b4c3d2e1f0", tenant_id: P["data-lake"], user_id: U.admin, trust_id: null },
  { access: "7c3e9a1f5b2d4e6a8c0f1e3d5b7a9c2e", secret: "3b5d7f9a1c2e4f6b8d0a2c4e6f8b0d1a", tenant_id: P["web-platform"], user_id: U.alice, trust_id: null },
];

// ======================================================================== session

export const state = {
  role: process.env.MOCK_ROLE === "member" ? "member" : "admin",
  project: P["web-platform"],
  region: "RegionOne",
  prefs: {},
};
export const me = () => (state.role === "admin" ? users.find((u) => u.name === "admin") : users.find((u) => u.name === "alice"));
export const isAdmin = () => state.role === "admin";
export const currentProject = () => projects.find((p) => p.id === state.project);
/** Projects the signed-in user has a role in (what the project picker lists). */
export const myProjects = () => {
  const uid = me().id;
  const mine = new Set(assignments.filter((a) => a.user === uid && a.project).map((a) => a.project));
  for (const [gid, members] of Object.entries(groupMembers)) if (members.includes(uid)) for (const a of assignments) if (a.group === gid && a.project) mine.add(a.project);
  return projects.filter((p) => mine.has(p.id) && p.enabled);
};
export const projectName = (id) => projects.find((p) => p.id === id)?.name ?? id;
export const domainRef = (id) => {
  const d = domains.find((x) => x.id === id);
  return d ? { id: d.id, name: d.name } : null;
};

// ======================================================================== Nova

const flv = (name, vcpus, ramGiB, disk, extra = {}, specs = {}) => ({
  id: extra.id ?? uuid(`flavor:${name}`), name, vcpus, ram: ramGiB * 1024, disk, swap: "", "OS-FLV-EXT-DATA:ephemeral": 0, "OS-FLV-DISABLED:disabled": false,
  "os-flavor-access:is_public": true, rxtx_factor: 1.0, description: null, extra_specs: specs, ...extra,
});
export const flavors = [
  flv("m1.tiny", 1, 0.5, 5, { id: "1" }),
  flv("m1.small", 1, 2, 20, { id: "2" }),
  flv("m1.medium", 2, 4, 40, { id: "3" }),
  flv("m1.large", 4, 8, 80, { id: "4" }),
  flv("m1.xlarge", 8, 16, 160, { id: "5" }),
  flv("bfv.2c4g", 2, 4, 0, { description: "Boot from volume only" }),
  flv("bfv.4c8g", 4, 8, 0, { description: "Boot from volume only" }),
  flv("c2.large", 4, 16, 80, { description: "CPU pinned, for databases" }, { "hw:cpu_policy": "dedicated", "hw:cpu_thread_policy": "prefer", "aggregate_instance_extra_specs:ssd": "true" }),
  flv("c2.xlarge", 8, 32, 160, { description: "CPU pinned, for databases" }, { "hw:cpu_policy": "dedicated", "aggregate_instance_extra_specs:ssd": "true" }),
  flv("g1.a100", 16, 128, 200, { description: "1× NVIDIA A100 40 GB (vGPU)", "os-flavor-access:is_public": false }, { "resources:VGPU": "1", "trait:CUSTOM_NVIDIA_A100": "required", "hw:cpu_policy": "dedicated" }),
  flv("cc.sev.4c8g", 4, 8, 40, { description: "AMD SEV confidential computing" }, { "hw:mem_encryption": "true", "hw:machine_type": "q35", "hw:firmware_type": "uefi" }),
  flv("vtpm.2c4g", 2, 4, 40, { description: "With a virtual TPM (Windows 11 / BitLocker)" }, { "hw:tpm_version": "2.0", "hw:tpm_model": "tpm-crb" }),
];
export const flavorAccess = { [flavors.find((f) => f.name === "g1.a100").id]: [P["ml-research"]] };
export const F = Object.fromEntries(flavors.map((f) => [f.name, f]));

export const azs = ["nova", "az-ssd"];
export const computeHosts = [
  ...[1, 2, 3, 4, 5, 6].map((n) => ({ host: `hn-cmp-0${n}`, az: "nova", ip: `10.0.10.${10 + n}`, cpus: 64, ramGiB: 512, diskGiB: 3600, gpu: false })),
  ...[7, 8].map((n) => ({ host: `hn-cmp-0${n}`, az: "az-ssd", ip: `10.0.10.${10 + n}`, cpus: 96, ramGiB: 768, diskGiB: 7200, gpu: false })),
  { host: "hn-gpu-01", az: "nova", ip: "10.0.10.31", cpus: 128, ramGiB: 1024, diskGiB: 3600, gpu: true },
];
export const controllers = ["hn-ctl-01", "hn-ctl-02", "hn-ctl-03"];
export const networkNodes = ["hn-net-01", "hn-net-02"];
/** Hosts that are down or disabled (shown in the admin pages). */
export const hostState = {
  "hn-cmp-05": { status: "disabled", state: "up", disabled_reason: "RAM replacement (ticket OPS-4821)" },
  "hn-cmp-06": { status: "enabled", state: "down", disabled_reason: null },
};

export const keypairs = [
  { name: "ops-team", user: "admin", type: "ssh", fingerprint: "3c:91:5e:a2:0f:7d:44:b8:19:c6:2e:d0:8a:55:f1:3b", public_key: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIK0b2l8bq7mF0aT1xQe5c4Vt3d1q8sJk2YwPzR7uHn9 ops-team@hanoi", created_at: isoMicro(200 * day) },
  { name: "ci-deploy", user: "admin", type: "ssh", fingerprint: "a7:02:6b:e9:31:c4:58:0d:9f:12:b3:47:6e:a8:d5:20", public_key: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIM4t7c2Qz9ndW8kPfJ3bV1xR6eYh0aLmS2uTg5wDq8c ci-deploy@gitlab", created_at: isoMicro(120 * day) },
  { name: "admin-rsa", user: "admin", type: "ssh", fingerprint: "1e:4d:9a:77:02:b5:c8:31:6f:e0:9d:2a:54:b7:c3:88", public_key: "ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABgQC7y3Lk2Vn admin@laptop", created_at: isoMicro(400 * day) },
  { name: "alice-laptop", user: "alice", type: "ssh", fingerprint: "6b:0c:f3:19:aa:5e:72:d4:08:91:3c:be:e2:47:1d:65", public_key: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIB9xK2mWq7sT4pVe1cR8nL3d alice@thinkpad", created_at: isoMicro(30 * day) },
];

// ======================================================================== Glance

const img = (name, extra = {}) => ({
  id: uuid(`image:${name}`), name, status: "active", visibility: "public", protected: false, os_hidden: false,
  disk_format: "qcow2", container_format: "bare", size: 650 * MiB, virtual_size: 3.5 * GiB, min_disk: 10, min_ram: 512,
  owner: P.admin, created_at: iso(90 * day), updated_at: iso(90 * day), tags: [], checksum: uuid(`md5:${name}`).replace(/-/g, ""),
  os_hash_algo: "sha512", os_hash_value: (uuid(`sha:${name}`) + uuid(`sha2:${name}`)).replace(/-/g, "").repeat(2), stores: "ceph",
  file: `/v2/images/${uuid(`image:${name}`)}/file`, schema: "/v2/schemas/image", self: `/v2/images/${uuid(`image:${name}`)}`,
  os_type: "linux", hw_disk_bus: "scsi", hw_scsi_model: "virtio-scsi", hw_qemu_guest_agent: "yes", ...extra,
});
export const images = [
  img("ubuntu-24.04", { os_distro: "ubuntu", os_version: "24.04", description: "Ubuntu 24.04 LTS (Noble Numbat), cloud image", tags: ["lts"], size: 612 * MiB }),
  img("ubuntu-22.04", { os_distro: "ubuntu", os_version: "22.04", description: "Ubuntu 22.04 LTS (Jammy Jellyfish)", tags: ["lts"], created_at: iso(400 * day), updated_at: iso(400 * day) }),
  img("debian-12", { os_distro: "debian", os_version: "12", description: "Debian 12 (bookworm) generic cloud", size: 402 * MiB }),
  img("rocky-9.5", { os_distro: "rocky", os_version: "9.5", description: "Rocky Linux 9.5 GenericCloud", size: 1.1 * GiB, virtual_size: 10 * GiB }),
  img("windows-server-2022", { os_type: "windows", os_distro: "windows", os_version: "2022", description: "Windows Server 2022 Standard (licence included)", size: 9.8 * GiB, virtual_size: 40 * GiB, min_disk: 40, min_ram: 4096, hw_firmware_type: "uefi", hw_machine_type: "q35", tags: ["licensed"] }),
  img("cirros-0.6.3", { os_distro: "cirros", description: "CirrOS test image", size: 21 * MiB, virtual_size: 112 * MiB, min_disk: 1, min_ram: 64, protected: true }),
  img("fedora-coreos-41", { os_distro: "fedora-coreos", description: "Magnum node image", size: 820 * MiB, virtual_size: 10 * GiB, owner: P.service, visibility: "public", tags: ["magnum"] }),
  img("amphora-x64-haproxy", { os_distro: "ubuntu", description: "Octavia amphora image", owner: P.service, visibility: "private", os_hidden: true, tags: ["amphora"], size: 330 * MiB }),
  img("web-golden-2026-11", { visibility: "private", owner: P["web-platform"], description: "Web frontend golden image (nginx, node 22)", os_distro: "ubuntu", os_version: "24.04", size: 1.9 * GiB, virtual_size: 20 * GiB, min_disk: 20, tags: ["golden"] }),
  img("ubuntu-24.04-cis", { visibility: "community", owner: P["data-lake"], description: "CIS Level 1 hardened Ubuntu 24.04", os_distro: "ubuntu", os_version: "24.04", size: 790 * MiB }),
  img("spark-worker-3.5", { visibility: "shared", owner: P["data-lake"], description: "Spark 3.5 worker image", os_distro: "ubuntu", size: 2.4 * GiB, virtual_size: 20 * GiB, min_disk: 20 }),
  img("pytorch-2.5-cuda", { visibility: "shared", owner: P["ml-research"], description: "PyTorch 2.5 with CUDA 12.4 drivers", os_distro: "ubuntu", size: 7.2 * GiB, virtual_size: 40 * GiB, min_disk: 40 }),
  img("rocky-9-old-kernel", { status: "deactivated", visibility: "public", description: "Deactivated: kernel with CVE-2026-1234", os_distro: "rocky", size: 1.0 * GiB }),
  img("debian-13-beta", { status: "queued", visibility: "private", owner: P["web-platform"], size: null, virtual_size: null, checksum: null, os_hash_value: null, description: "Upload not finished" }),
];
export const imageMembers = {
  [uuid("image:spark-worker-3.5")]: [
    { member_id: P["web-platform"], status: "pending" },
    { member_id: P["ml-research"], status: "accepted" },
  ],
  [uuid("image:pytorch-2.5-cuda")]: [{ member_id: P["web-platform"], status: "accepted" }],
};
export const I = Object.fromEntries(images.map((i) => [i.name, i]));

// ======================================================================== Neutron

const cidrBase = (cidr) => cidr.replace(/\.0\/\d+$/, ".");
export const networks = [];
export const subnets = [];
export const ports = [];
function net(name, project, cidr, extra = {}, subnetExtra = {}) {
  const id = uuid(`network:${name}`);
  const n = {
    id, name, status: "ACTIVE", admin_state_up: true, shared: false, "router:external": false, subnets: [], project_id: project, tenant_id: project,
    mtu: 1450, description: "", "provider:network_type": "vxlan", "provider:segmentation_id": 1000 + networks.length, "provider:physical_network": null,
    port_security_enabled: true, availability_zones: ["nova"], availability_zone_hints: [], created_at: iso(300 * day), updated_at: iso(30 * day),
    qos_policy_id: null, tags: [], revision_number: 4, is_default: false, ipv4_address_scope: null, ipv6_address_scope: null, "l2_adjacency": true, dns_domain: "",
    ...extra,
  };
  networks.push(n);
  if (cidr) addSubnet(n, `${name}-v4`, cidr, subnetExtra);
  return n;
}
function addSubnet(n, name, cidr, extra = {}) {
  const v6 = cidr.includes(":");
  const b = cidrBase(cidr);
  const s = {
    id: uuid(`subnet:${name}`), name, network_id: n.id, cidr, ip_version: v6 ? 6 : 4, gateway_ip: v6 ? cidr.replace(/::\/\d+$/, "::1") : `${b}1`, enable_dhcp: true,
    dns_nameservers: v6 ? [] : ["1.1.1.1", "8.8.8.8"], allocation_pools: v6 ? [{ start: cidr.replace(/::\/\d+$/, "::2"), end: cidr.replace(/::\/\d+$/, "::ffff") }] : [{ start: `${b}10`, end: `${b}250` }],
    host_routes: [], description: "", project_id: n.project_id, tenant_id: n.project_id, ipv6_address_mode: v6 ? "slaac" : null, ipv6_ra_mode: v6 ? "slaac" : null,
    subnetpool_id: null, dns_publish_fixed_ip: false, service_types: [], tags: [], created_at: n.created_at, updated_at: n.updated_at, revision_number: 1, segment_id: null,
    ...extra,
  };
  subnets.push(s);
  n.subnets.push(s.id);
  return s;
}
const ext = net("public", P.admin, "203.0.113.0/24", { "router:external": true, "provider:network_type": "flat", "provider:physical_network": "physnet1", "provider:segmentation_id": null, mtu: 1500, description: "Internet (203.0.113.0/24)", is_default: true }, { enable_dhcp: false, allocation_pools: [{ start: "203.0.113.20", end: "203.0.113.250" }], dns_nameservers: [] });
addSubnet(ext, "public-v6", "2001:db8:100::/64", { enable_dhcp: false, ipv6_address_mode: null, ipv6_ra_mode: null });
const provider = net("provider-vlan-120", P.admin, "10.120.0.0/22", { shared: true, "provider:network_type": "vlan", "provider:physical_network": "physnet2", "provider:segmentation_id": 120, mtu: 1500, description: "Data centre VLAN 120, shared with every project" });
export const N = {
  public: ext,
  provider,
  web: net("web-net", P["web-platform"], "10.10.0.0/24", { dns_domain: "web.example.com." }, { dns_publish_fixed_ip: true }),
  db: net("db-net", P["web-platform"], "10.20.0.0/24"),
  k8s: net("k8s-net", P["web-platform"], "10.30.0.0/22"),
  stagingNet: net("staging-net", P.staging, "10.40.0.0/24"),
  data: net("data-net", P["data-lake"], "172.20.0.0/20"),
  ml: net("ml-net", P["ml-research"], "172.30.0.0/24"),
  sandbox: net("sandbox-net", P.sandbox, "192.168.50.0/24"),
  orphan: net("old-test-net", P["web-platform"], null, { description: "No subnet: left over from a test" }),
  trunkNet: net("vlan-trunk-net", P["web-platform"], "10.50.0.0/24", { description: "Sub-port network of the router VM trunk" }),
};
addSubnet(N.web, "web-net-v6", "2001:db8:10::/64");

export const securityGroups = [];
function sg(name, project, description, rules) {
  const id = uuid(`sg:${project}:${name}`);
  const all = [
    { direction: "egress", ethertype: "IPv4" },
    { direction: "egress", ethertype: "IPv6" },
    ...rules,
  ].map((r, i) => ({
    id: uuid(`sgr:${id}:${i}`), security_group_id: id, direction: "ingress", ethertype: "IPv4", protocol: null, port_range_min: null, port_range_max: null,
    remote_ip_prefix: null, remote_group_id: null, remote_address_group_id: null, description: "", project_id: project, tenant_id: project,
    created_at: iso(300 * day), updated_at: iso(300 * day), revision_number: 0, tags: [], normalized_cidr: r.remote_ip_prefix ?? null, belongs_to_default_sg: name === "default",
    ...r,
  }));
  const g = { id, name, description, project_id: project, tenant_id: project, security_group_rules: all, stateful: true, shared: false, created_at: iso(300 * day), updated_at: iso(20 * day), revision_number: 3, tags: [] };
  securityGroups.push(g);
  return g;
}
for (const p of projects.filter((x) => !["partner-x"].includes(x.name))) {
  const def = uuid(`sg:${p.id}:default`);
  sg("default", p.id, "Default security group", [{ remote_group_id: def }, { ethertype: "IPv6", remote_group_id: def }]);
}
export const SG = {
  web: sg("web", P["web-platform"], "HTTP, HTTPS and SSH from the office", [
    { protocol: "tcp", port_range_min: 443, port_range_max: 443, remote_ip_prefix: "0.0.0.0/0", description: "HTTPS" },
    { protocol: "tcp", port_range_min: 80, port_range_max: 80, remote_ip_prefix: "0.0.0.0/0", description: "HTTP" },
    { protocol: "tcp", port_range_min: 22, port_range_max: 22, remote_ip_prefix: "198.51.100.0/24", description: "SSH from the office" },
    { protocol: "icmp", remote_ip_prefix: "0.0.0.0/0", description: "Ping" },
  ]),
  postgres: sg("postgres", P["web-platform"], "PostgreSQL from web-net", [{ protocol: "tcp", port_range_min: 5432, port_range_max: 5432, remote_ip_prefix: "10.10.0.0/24" }]),
  k8s: sg("k8s-nodes", P["web-platform"], "Kubernetes API and NodePorts", [
    { protocol: "tcp", port_range_min: 6443, port_range_max: 6443, remote_ip_prefix: "0.0.0.0/0" },
    { protocol: "tcp", port_range_min: 30000, port_range_max: 32767, remote_ip_prefix: "10.30.0.0/22" },
  ]),
  open: sg("allow-all-temp", P["web-platform"], "TEMPORARY: everything open, remove after the load test", [{ remote_ip_prefix: "0.0.0.0/0" }]),
  spark: sg("spark", P["data-lake"], "Spark master and workers", [{ protocol: "tcp", port_range_min: 7077, port_range_max: 7077, remote_ip_prefix: "172.20.0.0/20" }]),
  jupyter: sg("jupyter", P["ml-research"], "Jupyter over SSH tunnel only", [{ protocol: "tcp", port_range_min: 22, port_range_max: 22, remote_ip_prefix: "0.0.0.0/0" }]),
};
export const defaultSg = (project) => securityGroups.find((g) => g.project_id === project && g.name === "default");

export const routers = [];
function router(name, project, nets, extra = {}) {
  const id = uuid(`router:${name}`);
  const r = {
    id, name, status: "ACTIVE", admin_state_up: true, project_id: project, tenant_id: project, description: "", created_at: iso(300 * day), updated_at: iso(10 * day),
    external_gateway_info: null, routes: [], distributed: false, ha: true, availability_zones: ["nova"], availability_zone_hints: [], flavor_id: null, revision_number: 6,
    enable_ndp_proxy: false, tags: [], ...extra,
  };
  if (extra.gw !== false) {
    const ip = `203.0.113.${10 + routers.length}`;
    r.external_gateway_info = { network_id: ext.id, enable_snat: true, external_fixed_ips: [{ subnet_id: subnets.find((s) => s.network_id === ext.id).id, ip_address: ip }] };
    ports.push(port({ name: "", network_id: ext.id, device_id: id, device_owner: "network:router_gateway", project_id: "", fixed_ips: [{ subnet_id: subnets.find((s) => s.network_id === ext.id).id, ip_address: ip }], seed: `gw:${name}`, host: "hn-net-01" }));
  }
  delete r.gw;
  routers.push(r);
  for (const n of nets) for (const sid of n.subnets) {
    const s = subnets.find((x) => x.id === sid);
    ports.push(port({ name: "", network_id: n.id, device_id: id, device_owner: "network:router_interface", project_id: project, fixed_ips: [{ subnet_id: sid, ip_address: s.gateway_ip }], seed: `ri:${name}:${sid}`, host: "hn-net-01" }));
  }
  return r;
}
function port({ seed, host = "", ...p }) {
  return {
    id: uuid(`port:${seed}`), name: "", mac_address: mac(seed), status: "ACTIVE", admin_state_up: true, port_security_enabled: p.device_owner?.startsWith("compute:") ?? false,
    security_groups: [], allowed_address_pairs: [], extra_dhcp_opts: [], description: "", "binding:host_id": host, "binding:vnic_type": "normal", "binding:vif_type": "ovs",
    "binding:vif_details": {}, "binding:profile": {}, created_at: iso(200 * day), updated_at: iso(5 * day), qos_policy_id: null, revision_number: 5, tags: [], dns_name: "", dns_assignment: [],
    tenant_id: p.project_id, propagate_uplink_status: false, ip_allocation: "immediate",
    ...p,
  };
}
// DHCP ports of the project networks.
for (const s of subnets.filter((x) => x.enable_dhcp && x.ip_version === 4)) {
  const n = networks.find((x) => x.id === s.network_id);
  ports.push(port({ network_id: n.id, device_id: `dhcp${uuid(`dhcp:${n.id}`).slice(0, 8)}-${n.id}`, device_owner: "network:dhcp", project_id: n.project_id, fixed_ips: [{ subnet_id: s.id, ip_address: `${cidrBase(s.cidr)}2` }], seed: `dhcp:${s.id}`, host: "hn-net-02" }));
}
export const RT = {
  edge: router("edge-router", P["web-platform"], [N.web, N.db], { description: "Internet for web-net and db-net", routes: [{ destination: "10.99.0.0/16", nexthop: "10.10.0.254" }] }),
  k8s: router("k8s-router", P["web-platform"], [N.k8s]),
  staging: router("staging-router", P.staging, [N.stagingNet]),
  data: router("data-router", P["data-lake"], [N.data]),
  ml: router("ml-router", P["ml-research"], [N.ml]),
  isolated: router("lab-router", P.sandbox, [N.sandbox], { gw: false, ha: false }),
};

// ---------------------------------------------------------------- instances
export const servers = [];
export const volumes = [];
const nextIp = {};
function ipIn(n, last) {
  const s = subnets.find((x) => x.network_id === n.id && x.ip_version === 4);
  return { subnet_id: s.id, ip_address: `${cidrBase(s.cidr)}${last}` };
}
function server(name, project, { flavor, image = I["ubuntu-24.04"], bfv = false, nets, host = "hn-cmp-01", status = "ACTIVE", key = "ops-team", sgs = ["default"], az = "nova", age = 60, meta = {}, tags = [], user = "admin", extraVolumes = [], fault, lock = false, desc = null, groups = [] }) {
  const id = uuid(`server:${project}:${name}`);
  const addresses = {};
  const sgIds = sgs.map((n) => securityGroups.find((g) => g.project_id === project && g.name === n)?.id).filter(Boolean);
  for (const [n, last] of nets) {
    const fixed = ipIn(n, last);
    const p = port({ seed: `vm:${id}:${n.id}`, network_id: n.id, device_id: id, device_owner: `compute:${az}`, project_id: project, fixed_ips: [fixed], security_groups: sgIds, host, status: status === "ACTIVE" ? "ACTIVE" : "DOWN", dns_name: n.dns_domain ? name : "", dns_assignment: n.dns_domain ? [{ hostname: name, ip_address: fixed.ip_address, fqdn: `${name}.${n.dns_domain}` }] : [] });
    p.port_security_enabled = true;
    ports.push(p);
    const v6 = subnets.find((x) => x.network_id === n.id && x.ip_version === 6);
    if (v6) p.fixed_ips.push({ subnet_id: v6.id, ip_address: v6.cidr.replace(/::\/\d+$/, `::f816:3eff:fe${last.toString(16).padStart(2, "0")}:${(last * 7).toString(16)}`) });
    addresses[n.name] = p.fixed_ips.map((f) => ({ addr: f.ip_address, version: f.ip_address.includes(":") ? 6 : 4, "OS-EXT-IPS:type": "fixed", "OS-EXT-IPS-MAC:mac_addr": p.mac_address }));
  }
  const attached = [];
  if (bfv) {
    const v = vol(`${name}-root`, project, { size: bfv, type: "ceph-ssd", bootable: "true", image, attach: { server_id: id, device: "/dev/vda", host }, age });
    attached.push({ id: v.id, delete_on_termination: true });
  }
  extraVolumes.forEach(([vname, size, type], i) => {
    const v = vol(vname, project, { size, type, attach: { server_id: id, device: `/dev/vd${"bcdef"[i]}`, host }, age });
    attached.push({ id: v.id, delete_on_termination: false });
  });
  const f = F[flavor];
  const power = { ACTIVE: 1, SHUTOFF: 4, PAUSED: 3, SUSPENDED: 7, ERROR: 0, SHELVED_OFFLOADED: 4, VERIFY_RESIZE: 1, BUILD: 0, RESCUE: 1 }[status] ?? 0;
  const vmState = { ACTIVE: "active", SHUTOFF: "stopped", PAUSED: "paused", SUSPENDED: "suspended", ERROR: "error", SHELVED_OFFLOADED: "shelved_offloaded", VERIFY_RESIZE: "resized", BUILD: "building", RESCUE: "rescued" }[status];
  const offloaded = status === "SHELVED_OFFLOADED";
  const s = {
    id, name, status, description: desc, tenant_id: project, user_id: U[user] ?? U.admin, hostId: offloaded ? "" : uuid(`hostid:${project}:${host}`).replace(/-/g, "").slice(0, 56),
    host_status: offloaded ? "" : hostState[host]?.state === "down" ? "DOWN" : "UP", created: iso(age * day), updated: iso(Math.min(age * day, 3 * 60)), locked: lock, locked_reason: lock ? "Change freeze until the release" : null,
    key_name: key, metadata: meta, tags, config_drive: "", progress: status === "ACTIVE" ? 0 : undefined, accessIPv4: "", accessIPv6: "",
    flavor: { original_name: f.name, vcpus: f.vcpus, ram: f.ram, disk: f.disk, ephemeral: 0, swap: 0, extra_specs: f.extra_specs },
    image: bfv ? "" : { id: image.id }, addresses, security_groups: [...new Set(sgs)].map((n) => ({ name: n })),
    "os-extended-volumes:volumes_attached": attached, "OS-EXT-AZ:availability_zone": az, "OS-EXT-STS:vm_state": vmState, "OS-EXT-STS:power_state": power, "OS-EXT-STS:task_state": null,
    "OS-EXT-SRV-ATTR:host": offloaded ? null : host, "OS-EXT-SRV-ATTR:hypervisor_hostname": offloaded ? null : `${host}.hanoi.example.com`, "OS-EXT-SRV-ATTR:instance_name": `instance-${(servers.length + 0x2a0).toString(16).padStart(8, "0")}`,
    "OS-EXT-SRV-ATTR:hostname": name, "OS-EXT-SRV-ATTR:root_device_name": "/dev/vda", "OS-EXT-SRV-ATTR:launch_index": 0, "OS-EXT-SRV-ATTR:reservation_id": `r-${uuid(`res:${id}`).slice(0, 8)}`,
    "OS-EXT-SRV-ATTR:kernel_id": "", "OS-EXT-SRV-ATTR:ramdisk_id": "", "OS-EXT-SRV-ATTR:user_data": user === "admin" ? Buffer.from("#cloud-config\npackage_update: true\npackages: [nginx]\n").toString("base64") : null,
    "OS-SRV-USG:launched_at": iso(age * day - 2).replace("Z", ".000000"), "OS-SRV-USG:terminated_at": null, "OS-DCF:diskConfig": "MANUAL", pinned_availability_zone: null,
    server_groups: groups, trusted_image_certificates: null, links: [],
  };
  if (fault) s.fault = { code: 500, message: fault, created: iso(age * day - 1), details: "Traceback (most recent call last):\n  File \"/usr/lib/python3/dist-packages/nova/compute/manager.py\", line 2612, in _build_and_run_instance\n" };
  servers.push(s);
  return s;
}
function vol(name, project, { size, type = "ceph-ssd", bootable = "false", image, attach, status, age = 30, snapshot_id = null, desc = null, multiattach = false, encrypted = false, group_id = null, host = "hn-ctl-01@ceph-ssd#ceph-ssd" }) {
  const id = uuid(`volume:${project}:${name}`);
  const v = {
    id, name, status: status ?? (attach ? "in-use" : "available"), size, volume_type: type, bootable, attachments: [], availability_zone: "nova",
    created_at: isoMicro(age * day), updated_at: isoMicro(2 * day), description: desc, snapshot_id, source_volid: null, multiattach, encrypted, group_id,
    "os-vol-tenant-attr:tenant_id": project, "os-vol-host-attr:host": type === "ceph-hdd" ? "hn-ctl-02@ceph-hdd#ceph-hdd" : type === "netapp-nfs" ? "hn-ctl-03@netapp#vol_gold" : host,
    "os-vol-mig-status-attr:migstat": null, "os-vol-mig-status-attr:name_id": null, migration_status: null, replication_status: null, consistencygroup_id: null, metadata: {},
    user_id: U.admin, provider_id: null, service_uuid: uuid(`cinder-svc:${type}`), shared_targets: false, cluster_name: null, volume_type_id: uuid(`vtype:${type}`), "os-volume-replication:extended_status": null,
  };
  if (image) v.volume_image_metadata = { image_id: image.id, image_name: image.name, min_disk: String(image.min_disk), min_ram: String(image.min_ram), disk_format: image.disk_format, container_format: "bare", size: String(image.size), checksum: image.checksum };
  if (attach) v.attachments.push({ id, attachment_id: uuid(`attach:${id}:${attach.server_id}`), volume_id: id, server_id: attach.server_id, host_name: attach.host, device: attach.device, attached_at: isoMicro(age * day) });
  volumes.push(v);
  return v;
}

const W = P["web-platform"];
export const S = {
  web01: server("web-01", W, { flavor: "bfv.2c4g", bfv: 40, nets: [[N.web, 11]], sgs: ["web", "default"], meta: { role: "web", owner: "team-web" }, tags: ["prod"], host: "hn-cmp-01", groups: [uuid("sg-group:web-anti")] }),
  web02: server("web-02", W, { flavor: "bfv.2c4g", bfv: 40, nets: [[N.web, 12]], sgs: ["web", "default"], meta: { role: "web" }, tags: ["prod"], host: "hn-cmp-02", groups: [uuid("sg-group:web-anti")] }),
  web03: server("web-03", W, { flavor: "m1.medium", image: I["web-golden-2026-11"], nets: [[N.web, 13]], sgs: ["web", "default"], meta: { role: "web" }, tags: ["prod"], host: "hn-cmp-03", groups: [uuid("sg-group:web-anti")] }),
  api01: server("api-01", W, { flavor: "m1.medium", nets: [[N.web, 21]], sgs: ["web", "default"], meta: { role: "api" }, host: "hn-cmp-01" }),
  api02: server("api-02", W, { flavor: "m1.medium", nets: [[N.web, 22]], sgs: ["web", "default"], meta: { role: "api" }, host: "hn-cmp-04" }),
  db01: server("db-01", W, { flavor: "c2.large", az: "az-ssd", nets: [[N.db, 11]], sgs: ["postgres", "default"], host: "hn-cmp-07", extraVolumes: [["db-01-data", 200, "ceph-ssd"]], meta: { role: "db", backup: "nightly" }, lock: true, desc: "PostgreSQL 16 primary" }),
  db02: server("db-02", W, { flavor: "c2.large", az: "az-ssd", nets: [[N.db, 12]], sgs: ["postgres", "default"], host: "hn-cmp-08", extraVolumes: [["db-02-data", 200, "ceph-ssd"]], meta: { role: "db" }, desc: "PostgreSQL 16 replica" }),
  bastion: server("bastion", W, { flavor: "m1.small", image: I["debian-12"], nets: [[N.web, 5]], sgs: ["web"], key: "admin-rsa", host: "hn-cmp-02" }),
  router: server("vrouter-01", W, { flavor: "m1.small", image: I["debian-12"], nets: [[N.trunkNet, 10]], sgs: ["default"], host: "hn-cmp-03", desc: "Software router with a VLAN trunk" }),
  worker01: server("k8s-worker-01", W, { flavor: "m1.large", nets: [[N.k8s, 21]], sgs: ["k8s-nodes", "default"], host: "hn-cmp-04", key: "ci-deploy", user: "ci-deploy", meta: { "magnum-cluster": "prod-k8s" } }),
  worker02: server("k8s-worker-02", W, { flavor: "m1.large", nets: [[N.k8s, 22]], sgs: ["k8s-nodes", "default"], host: "hn-cmp-05", key: "ci-deploy", user: "ci-deploy", meta: { "magnum-cluster": "prod-k8s" } }),
  loadtest: server("loadtest-runner", W, { flavor: "m1.xlarge", nets: [[N.web, 90]], sgs: ["allow-all-temp"], host: "hn-cmp-06", status: "SHUTOFF", age: 45, desc: "Load test runner, stopped since November" }),
  failed: server("web-04", W, { flavor: "m1.medium", nets: [[N.web, 14]], sgs: ["web", "default"], status: "ERROR", host: "hn-cmp-03", age: 2, fault: "No valid host was found. There are not enough hosts available." }),
  shelved: server("batch-old", W, { flavor: "m1.small", nets: [[N.web, 95]], status: "SHELVED_OFFLOADED", age: 200, key: "ci-deploy" }),
  stg1: server("stg-web-01", P.staging, { flavor: "m1.small", nets: [[N.stagingNet, 11]], sgs: ["default"], host: "hn-cmp-02", user: "alice", key: "alice-laptop" }),
  stg2: server("stg-api-01", P.staging, { flavor: "m1.small", nets: [[N.stagingNet, 21]], sgs: ["default"], host: "hn-cmp-04", user: "alice", key: "alice-laptop", status: "PAUSED" }),
  spark1: server("spark-master", P["data-lake"], { flavor: "m1.xlarge", image: I["spark-worker-3.5"], nets: [[N.data, 10]], sgs: ["spark", "default"], host: "hn-cmp-01", user: "dave", key: null, extraVolumes: [["spark-scratch", 500, "ceph-hdd"]] }),
  spark2: server("spark-worker-01", P["data-lake"], { flavor: "m1.xlarge", image: I["spark-worker-3.5"], nets: [[N.data, 21], [N.provider, 77]], sgs: ["spark", "default"], host: "hn-cmp-02", user: "dave", key: null }),
  spark3: server("spark-worker-02", P["data-lake"], { flavor: "m1.xlarge", image: I["spark-worker-3.5"], nets: [[N.data, 22]], sgs: ["spark", "default"], host: "hn-cmp-03", user: "dave", key: null, status: "SUSPENDED" }),
  gpu1: server("train-a100-01", P["ml-research"], { flavor: "g1.a100", image: I["pytorch-2.5-cuda"], nets: [[N.ml, 11]], sgs: ["jupyter", "default"], host: "hn-gpu-01", user: "erin", key: null, extraVolumes: [["datasets", 2000, "ceph-hdd"]] }),
  gpu2: server("notebook-erin", P["ml-research"], { flavor: "m1.large", nets: [[N.ml, 12]], sgs: ["jupyter"], host: "hn-cmp-06", user: "erin", key: null }),
  sandbox: server("hung-test", P.sandbox, { flavor: "m1.tiny", image: I["cirros-0.6.3"], nets: [[N.sandbox, 11]], host: "hn-cmp-05", user: "admin", key: null }),
  win: server("win-jump-01", W, { flavor: "vtpm.2c4g", image: I["windows-server-2022"], nets: [[N.web, 40]], sgs: ["default"], host: "hn-cmp-06", key: null, desc: "Windows jump host" }),
};

// Volumes that are not attached.
export const V = {
  uploads: vol("shared-uploads", W, { size: 500, type: "ceph-hdd", age: 120, desc: "NFS export for user uploads (multi-attach)", multiattach: true }),
  backupStaging: vol("backup-staging", W, { size: 100, type: "ceph-hdd", age: 15 }),
  old: vol("old-test-data", W, { size: 120, type: "ceph-hdd", age: 400, desc: "Unused since 2025" }),
  extendErr: vol("bad-extend", W, { size: 30, status: "error_extending", age: 3 }),
  golden: vol("ubuntu-golden-root", W, { size: 20, bootable: "true", image: I["ubuntu-24.04"], age: 60, desc: "Bootable template volume" }),
  encrypted: vol("secrets-vault", W, { size: 10, type: "luks-ssd", age: 20, encrypted: true, desc: "LUKS encrypted" }),
  fromSnap: vol("db-01-data-restore-test", W, { size: 200, age: 5, snapshot_id: uuid("snapshot:db-01-data-nightly-2"), desc: "Restore drill of 2 December" }),
  creating: vol("scratch-new", W, { size: 50, status: "creating", age: 0 }),
  stg: vol("stg-db-data", P.staging, { size: 50, age: 40 }),
  lake: vol("lake-ingest", P["data-lake"], { size: 1000, type: "ceph-hdd", age: 90 }),
  netapp: vol("legacy-erp-share", P["data-lake"], { size: 750, type: "netapp-nfs", age: 500 }),
  maint: vol("maintenance-copy", P["ml-research"], { size: 80, status: "maintenance", age: 1 }),
};
// Volumes in a consistency group.
export const volumeGroups = [
  { id: uuid("vgroup:db-cg"), name: "db-consistency-group", description: "Data volumes of db-01 and db-02, snapshotted together", status: "available", availability_zone: "nova", group_type: uuid("gtype:consistent"), volume_types: [uuid("vtype:ceph-ssd")], group_snapshot_id: null, source_group_id: null, created_at: isoMicro(60 * day), project_id: W, replication_status: "disabled" },
  { id: uuid("vgroup:lake"), name: "lake-group", description: null, status: "available", availability_zone: "nova", group_type: uuid("gtype:default"), volume_types: [uuid("vtype:ceph-hdd")], group_snapshot_id: null, source_group_id: null, created_at: isoMicro(30 * day), project_id: P["data-lake"], replication_status: "disabled" },
];
for (const n of ["db-01-data", "db-02-data"]) volumes.find((v) => v.name === n).group_id = volumeGroups[0].id;
volumes.find((v) => v.name === "lake-ingest").group_id = volumeGroups[1].id;

export const volumeTypes = [
  { id: uuid("vtype:ceph-ssd"), name: "ceph-ssd", description: "Ceph RBD on NVMe (default)", is_public: true, extra_specs: { volume_backend_name: "ceph-ssd", "RESKEY:availability_zones": "nova" }, qos_specs_id: uuid("qos:gold"), "os-volume-type-access:is_public": true },
  { id: uuid("vtype:ceph-hdd"), name: "ceph-hdd", description: "Ceph RBD on HDD, for bulk data", is_public: true, extra_specs: { volume_backend_name: "ceph-hdd" }, qos_specs_id: uuid("qos:bronze"), "os-volume-type-access:is_public": true },
  { id: uuid("vtype:luks-ssd"), name: "luks-ssd", description: "Encrypted with LUKS (keys in Barbican)", is_public: true, extra_specs: { volume_backend_name: "ceph-ssd" }, qos_specs_id: null, "os-volume-type-access:is_public": true },
  { id: uuid("vtype:multiattach"), name: "multiattach", description: "Can be attached to several instances", is_public: true, extra_specs: { volume_backend_name: "ceph-ssd", multiattach: "<is> True" }, qos_specs_id: null, "os-volume-type-access:is_public": true },
  { id: uuid("vtype:netapp-nfs"), name: "netapp-nfs", description: "Legacy NetApp NFS (no new volumes)", is_public: false, extra_specs: { volume_backend_name: "netapp" }, qos_specs_id: null, "os-volume-type-access:is_public": false },
  { id: uuid("vtype:__DEFAULT__"), name: "__DEFAULT__", description: "Default Volume Type", is_public: true, extra_specs: {}, qos_specs_id: null, "os-volume-type-access:is_public": true },
];
export const volumeTypeAccess = { [uuid("vtype:netapp-nfs")]: [P["data-lake"]] };
export const volumeTypeEncryption = { [uuid("vtype:luks-ssd")]: { encryption_id: uuid("enc:luks"), volume_type_id: uuid("vtype:luks-ssd"), provider: "luks", cipher: "aes-xts-plain64", key_size: 256, control_location: "front-end", created_at: isoMicro(200 * day), deleted: false } };
export const qosSpecs = [
  { id: uuid("qos:gold"), name: "gold", consumer: "front-end", specs: { total_iops_sec: "20000", total_bytes_sec: "524288000" } },
  { id: uuid("qos:bronze"), name: "bronze", consumer: "front-end", specs: { total_iops_sec: "1000", total_bytes_sec: "104857600" } },
  { id: uuid("qos:backend-burst"), name: "backend-burst", consumer: "back-end", specs: { "netapp:maxIOPS": "5000" } },
];
export const groupTypes = [
  { id: uuid("gtype:default"), name: "default_group_type", description: "Default group type", is_public: true, group_specs: {} },
  { id: uuid("gtype:consistent"), name: "consistent-snapshots", description: "Snapshots of every volume at the same instant", is_public: true, group_specs: { consistent_group_snapshot_enabled: "<is> True" } },
];

const snap = (name, v, age, extra = {}) => ({
  id: uuid(`snapshot:${name}`), name, status: "available", size: v.size, volume_id: v.id, created_at: isoMicro(age * day), updated_at: isoMicro(age * day), description: null,
  metadata: {}, "os-extended-snapshot-attributes:project_id": v["os-vol-tenant-attr:tenant_id"], "os-extended-snapshot-attributes:progress": "100%", group_snapshot_id: null, user_id: U.admin, consumes_quota: true, ...extra,
});
const VB = (name) => volumes.find((v) => v.name === name);
export const snapshots = [
  snap("db-01-data-nightly-1", VB("db-01-data"), 1),
  snap("db-01-data-nightly-2", VB("db-01-data"), 16),
  snap("web-01-root-pre-upgrade", VB("web-01-root"), 40, { description: "Before the nginx 1.27 upgrade" }),
  snap("old-test-data-2025", VB("old-test-data"), 380),
  snap("lake-ingest-weekly", VB("lake-ingest"), 6),
  snap("stg-db-data-snap", VB("stg-db-data"), 8, { status: "error", description: "Ceph timeout" }),
];
export const groupSnapshots = [
  { id: uuid("gsnap:db-cg-1"), name: "db-cg-2026-12-01", description: "Monthly consistent snapshot", status: "available", group_id: volumeGroups[0].id, group_type_id: uuid("gtype:consistent"), created_at: isoMicro(17 * day), project_id: W },
];
export const backups = [
  { id: uuid("backup:db-01-weekly"), name: "db-01-data-weekly", description: "Sunday full backup", status: "available", size: 200, volume_id: VB("db-01-data").id, snapshot_id: null, is_incremental: false, has_dependent_backups: true, container: "volumebackups", availability_zone: "nova", created_at: isoMicro(4 * day), updated_at: isoMicro(4 * day), data_timestamp: isoMicro(4 * day), object_count: 3200, fail_reason: null, "os-backup-project-attr:project_id": W, user_id: U.admin, metadata: {} },
  { id: uuid("backup:db-01-incr"), name: "db-01-data-daily", description: "Incremental", status: "available", size: 200, volume_id: VB("db-01-data").id, snapshot_id: null, is_incremental: true, has_dependent_backups: false, container: "volumebackups", availability_zone: "nova", created_at: isoMicro(1 * day), updated_at: isoMicro(1 * day), data_timestamp: isoMicro(1 * day), object_count: 120, fail_reason: null, "os-backup-project-attr:project_id": W, user_id: U.admin, metadata: {} },
  { id: uuid("backup:web-01-root"), name: "web-01-root-backup", description: null, status: "available", size: 40, volume_id: VB("web-01-root").id, snapshot_id: null, is_incremental: false, has_dependent_backups: false, container: "volumebackups", availability_zone: "nova", created_at: isoMicro(20 * day), updated_at: isoMicro(20 * day), data_timestamp: isoMicro(20 * day), object_count: 640, fail_reason: null, "os-backup-project-attr:project_id": W, user_id: U.alice, metadata: {} },
  { id: uuid("backup:old-test"), name: "old-test-data-final", description: "Kept for the audit", status: "error", size: 120, volume_id: VB("old-test-data").id, snapshot_id: null, is_incremental: false, has_dependent_backups: false, container: "volumebackups", availability_zone: "nova", created_at: isoMicro(300 * day), updated_at: isoMicro(300 * day), data_timestamp: isoMicro(300 * day), object_count: 0, fail_reason: "Backup driver reported an error: Connection to the S3 endpoint timed out", "os-backup-project-attr:project_id": W, user_id: U.admin, metadata: {} },
  { id: uuid("backup:lake"), name: "lake-ingest-monthly", description: null, status: "creating", size: 1000, volume_id: VB("lake-ingest").id, snapshot_id: null, is_incremental: false, has_dependent_backups: false, container: "volumebackups", availability_zone: "nova", created_at: isoMicro(0.02 * day), updated_at: isoMicro(0.01 * day), data_timestamp: isoMicro(0.02 * day), object_count: 0, fail_reason: null, "os-backup-project-attr:project_id": P["data-lake"], user_id: U.dave, metadata: {} },
];
export const transfers = [
  { id: uuid("transfer:backup-staging"), name: "to-data-lake", volume_id: V.backupStaging.id, created_at: isoMicro(0.2 * day), source_project_id: W, destination_project_id: null, accepted: false, no_snapshots: false },
];

// ---------------------------------------------------------------- floating IPs, trunks, QoS…
const fip = (addr, project, target, extra = {}) => {
  const p = target ? ports.find((x) => x.device_id === target.id) : null;
  return {
    id: uuid(`fip:${addr}`), floating_ip_address: addr, floating_network_id: ext.id, port_id: p?.id ?? null, fixed_ip_address: p?.fixed_ips[0].ip_address ?? null,
    router_id: p ? routers.find((r) => ports.some((x) => x.device_id === r.id && x.network_id === p.network_id))?.id ?? null : null, status: p ? "ACTIVE" : "DOWN",
    description: "", project_id: project, tenant_id: project, created_at: iso(100 * day), updated_at: iso(10 * day), revision_number: 2, port_forwardings: [], tags: [],
    qos_policy_id: null, dns_name: "", dns_domain: "", port_details: p ? { name: p.name, network_id: p.network_id, mac_address: p.mac_address, admin_state_up: true, status: p.status, device_id: p.device_id, device_owner: p.device_owner } : null,
    ...extra,
  };
};
export const floatingIps = [
  fip("203.0.113.21", W, S.web01, { dns_name: "www", dns_domain: "web.example.com.", description: "Public web" }),
  fip("203.0.113.22", W, S.bastion, { description: "SSH bastion" }),
  fip("203.0.113.30", W, null, { description: "Port forwarding to db-01 for the DBA VPN", port_forwardings: [{ protocol: "tcp", external_port: 15432, internal_port: 5432 }] }),
  fip("203.0.113.40", W, null),
  fip("203.0.113.41", W, null, { description: "Reserved for the new API" }),
  fip("203.0.113.55", P.staging, S.stg1),
  fip("203.0.113.60", P["data-lake"], S.spark1),
  fip("203.0.113.70", P["ml-research"], S.gpu2),
];
export const portForwardings = {
  [uuid("fip:203.0.113.30")]: [{ id: uuid("pf:db"), protocol: "tcp", internal_ip_address: "10.20.0.11", internal_port: 5432, internal_port_id: ports.find((p) => p.device_id === S.db01.id).id, external_port: 15432, description: "PostgreSQL for the DBA VPN" }],
};
// A trunk on the virtual router VM, with two VLAN sub-ports.
const trunkParent = ports.find((p) => p.device_id === S.router.id);
const sub1 = port({ seed: "subport:110", network_id: N.web.id, device_id: S.router.id, device_owner: "trunk:subport", project_id: W, fixed_ips: [ipIn(N.web, 250)], host: "hn-cmp-03", name: "vlan110" });
const sub2 = port({ seed: "subport:120", network_id: N.db.id, device_id: S.router.id, device_owner: "trunk:subport", project_id: W, fixed_ips: [ipIn(N.db, 250)], host: "hn-cmp-03", name: "vlan120" });
ports.push(sub1, sub2);
export const trunks = [
  { id: uuid("trunk:vrouter"), name: "vrouter-trunk", description: "VLAN 110 and 120 to the software router", port_id: trunkParent.id, status: "ACTIVE", admin_state_up: true, project_id: W, tenant_id: W, sub_ports: [{ port_id: sub1.id, segmentation_type: "vlan", segmentation_id: 110 }, { port_id: sub2.id, segmentation_type: "vlan", segmentation_id: 120 }], created_at: iso(50 * day), updated_at: iso(50 * day), revision_number: 3, tags: [] },
];
trunkParent.trunk_details = { trunk_id: trunks[0].id, sub_ports: trunks[0].sub_ports.map((s, i) => ({ ...s, mac_address: [sub1, sub2][i].mac_address })) };
export const qosPolicies = [
  { id: uuid("qos-policy:100mbit"), name: "limit-100mbit", description: "Cap at 100 Mbit/s each way", shared: true, is_default: false, project_id: P.admin, tenant_id: P.admin, rules: [], created_at: iso(200 * day), updated_at: iso(200 * day), revision_number: 2, tags: [] },
  { id: uuid("qos-policy:db"), name: "db-priority", description: "DSCP AF41 for database traffic", shared: false, is_default: false, project_id: W, tenant_id: W, rules: [], created_at: iso(90 * day), updated_at: iso(90 * day), revision_number: 1, tags: [] },
  { id: uuid("qos-policy:guaranteed"), name: "guaranteed-1g", description: "Minimum 1 Gbit/s egress for the Spark shuffle", shared: false, is_default: false, project_id: P["data-lake"], tenant_id: P["data-lake"], rules: [], created_at: iso(60 * day), updated_at: iso(60 * day), revision_number: 1, tags: [] },
];
export const qosRules = [
  { id: uuid("qosrule:100-egress"), type: "bandwidth_limit", qos_policy_id: qosPolicies[0].id, max_kbps: 100000, max_burst_kbps: 80000, direction: "egress" },
  { id: uuid("qosrule:100-ingress"), type: "bandwidth_limit", qos_policy_id: qosPolicies[0].id, max_kbps: 100000, max_burst_kbps: 80000, direction: "ingress" },
  { id: uuid("qosrule:dscp"), type: "dscp_marking", qos_policy_id: qosPolicies[1].id, dscp_mark: 34 },
  { id: uuid("qosrule:min"), type: "minimum_bandwidth", qos_policy_id: qosPolicies[2].id, min_kbps: 1000000, direction: "egress" },
  { id: uuid("qosrule:pps"), type: "packet_rate_limit", qos_policy_id: qosPolicies[0].id, max_kpps: 200, max_burst_kpps: 50, direction: "egress" },
];
N.db.qos_policy_id = qosPolicies[1].id;
export const addressScopes = [
  { id: uuid("ascope:corp-v4"), name: "corp-v4", project_id: P.admin, tenant_id: P.admin, ip_version: 4, shared: true },
  { id: uuid("ascope:corp-v6"), name: "corp-v6", project_id: P.admin, tenant_id: P.admin, ip_version: 6, shared: true },
];
export const subnetPools = [
  { id: uuid("spool:shared-v4"), name: "shared-default-v4", description: "Default IPv4 pool for project networks", project_id: P.admin, tenant_id: P.admin, ip_version: 4, prefixes: ["10.100.0.0/14"], default_prefixlen: 24, min_prefixlen: 20, max_prefixlen: 28, default_quota: 2048, shared: true, is_default: true, address_scope_id: addressScopes[0].id, tags: [], created_at: iso(300 * day), updated_at: iso(300 * day), revision_number: 1 },
  { id: uuid("spool:v6"), name: "global-v6", description: "Routable IPv6 /64s", project_id: P.admin, tenant_id: P.admin, ip_version: 6, prefixes: ["2001:db8:1000::/48"], default_prefixlen: 64, min_prefixlen: 56, max_prefixlen: 64, default_quota: null, shared: true, is_default: true, address_scope_id: addressScopes[1].id, tags: [], created_at: iso(300 * day), updated_at: iso(300 * day), revision_number: 1 },
  { id: uuid("spool:web"), name: "web-platform-pool", description: "Private pool of web-platform", project_id: W, tenant_id: W, ip_version: 4, prefixes: ["10.60.0.0/16"], default_prefixlen: 24, min_prefixlen: 22, max_prefixlen: 28, default_quota: null, shared: false, is_default: false, address_scope_id: null, tags: [], created_at: iso(100 * day), updated_at: iso(100 * day), revision_number: 1 },
];
// One subnet allocated from the shared pool.
addSubnet(N.k8s, "k8s-pods-v4", "10.100.4.0/24", { subnetpool_id: subnetPools[0].id });
export const rbacPolicies = [
  { id: uuid("rbac:provider"), object_type: "network", object_id: provider.id, action: "access_as_shared", target_tenant: "*", project_id: P.admin, tenant_id: P.admin },
  { id: uuid("rbac:public"), object_type: "network", object_id: ext.id, action: "access_as_external", target_tenant: "*", project_id: P.admin, tenant_id: P.admin },
  { id: uuid("rbac:qos"), object_type: "qos_policy", object_id: qosPolicies[0].id, action: "access_as_shared", target_tenant: "*", project_id: P.admin, tenant_id: P.admin },
  { id: uuid("rbac:web-db-to-staging"), object_type: "network", object_id: N.db.id, action: "access_as_shared", target_tenant: P.staging, project_id: W, tenant_id: W },
  { id: uuid("rbac:sg-web"), object_type: "security_group", object_id: SG.web.id, action: "access_as_shared", target_tenant: P.staging, project_id: W, tenant_id: W },
  { id: uuid("rbac:spool"), object_type: "subnetpool", object_id: subnetPools[0].id, action: "access_as_shared", target_tenant: "*", project_id: P.admin, tenant_id: P.admin },
];
RT.edge.enable_ndp_proxy = true;
export const ndpProxies = [
  { id: uuid("ndp:web-01"), name: "web-01-v6", router_id: RT.edge.id, port_id: ports.find((p) => p.device_id === S.web01.id).id, ip_address: ports.find((p) => p.device_id === S.web01.id).fixed_ips.find((f) => f.ip_address.includes(":"))?.ip_address ?? "2001:db8:10::11", description: "Publish web-01 on IPv6", project_id: W, tenant_id: W, created_at: iso(20 * day), updated_at: iso(20 * day), revision_number: 0 },
];
const agent = (agent_type, binary, host, extra = {}) => ({
  id: uuid(`agent:${binary}:${host}`), agent_type, binary, host, alive: true, admin_state_up: true, availability_zone: null, heartbeat_timestamp: iso(0.3).replace("T", " ").replace("Z", ""),
  started_at: iso(20 * day).replace("T", " ").replace("Z", ""), created_at: iso(400 * day).replace("T", " ").replace("Z", ""), description: null, topic: "N/A", configurations: {}, resources_synced: null, ...extra,
});
export const agents = [
  ...networkNodes.map((h) => agent("L3 agent", "neutron-l3-agent", h, { availability_zone: "nova", topic: "l3_agent", configurations: { agent_mode: "legacy", routers: 3, ex_gw_ports: 3, interfaces: 4, floating_ips: 6, interface_driver: "openvswitch" }, ha_state: null })),
  ...networkNodes.map((h) => agent("DHCP agent", "neutron-dhcp-agent", h, { availability_zone: "nova", topic: "dhcp_agent", configurations: { networks: 9, subnets: 10, ports: 14, dhcp_driver: "neutron.agent.linux.dhcp.Dnsmasq" } })),
  ...networkNodes.map((h) => agent("Metadata agent", "neutron-metadata-agent", h)),
  ...[...networkNodes, ...computeHosts.map((c) => c.host)].map((h) => agent("Open vSwitch agent", "neutron-openvswitch-agent", h, { topic: "N/A", configurations: { bridge_mappings: { physnet1: "br-ex", physnet2: "br-vlan" }, tunnel_types: ["vxlan"], devices: 6 }, alive: h !== "hn-cmp-06" })),
];

// ======================================================================== Swift (Ceph RGW)

export const swift = {
  [W]: [
    { name: "static-assets", read_acl: ".r:*,.rlistings", write_acl: null, policy: "default", created: 200, objects: [
      ["index.html", 14_200, "text/html"], ["css/site.css", 48_300, "text/css"], ["css/print.css", 3_100, "text/css"], ["js/app.js", 412_000, "application/javascript"], ["js/vendor.js", 1_820_000, "application/javascript"],
      ["img/logo.svg", 6_400, "image/svg+xml"], ["img/hero.webp", 312_000, "image/webp"], ["img/products/kettle.webp", 88_000, "image/webp"], ["img/products/teapot.webp", 91_500, "image/webp"], ["robots.txt", 120, "text/plain"],
    ] },
    { name: "user-uploads", read_acl: null, write_acl: null, policy: "default", created: 150, quota: 500 * GiB, objects: Array.from({ length: 24 }, (_, i) => [`2026/12/${String(1 + (i % 17)).padStart(2, "0")}/upload-${1000 + i}.jpg`, 180_000 + i * 7_300, "image/jpeg"]) },
    { name: "db-dumps", read_acl: null, write_acl: null, policy: "cold", created: 300, versions: "db-dumps-versions", objects: [
      ["pg_dumpall-2026-12-14.sql.zst", 1.8 * GiB, "application/zstd"], ["pg_dumpall-2026-12-07.sql.zst", 1.7 * GiB, "application/zstd"], ["pg_dumpall-2026-11-30.sql.zst", 1.7 * GiB, "application/zstd"], ["README.txt", 900, "text/plain"],
    ] },
    { name: "db-dumps-versions", read_acl: null, write_acl: null, policy: "cold", created: 300, objects: [] },
    { name: "terraform-state", read_acl: null, write_acl: null, policy: "default", created: 90, objects: [["web-platform/terraform.tfstate", 182_000, "application/json"], ["web-platform/terraform.tfstate.backup", 179_500, "application/json"]] },
  ],
  [P["data-lake"]]: [
    { name: "raw-events", read_acl: null, write_acl: null, policy: "cold", created: 400, objects: Array.from({ length: 40 }, (_, i) => [`events/date=2026-12-${String(1 + (i % 18)).padStart(2, "0")}/part-${String(i).padStart(5, "0")}.parquet`, 128 * MiB + i * 1_000_000, "application/octet-stream"]) },
    { name: "notebooks", read_acl: null, write_acl: null, policy: "default", created: 120, objects: [["churn-model.ipynb", 420_000, "application/x-ipynb+json"]] },
  ],
};
export const swiftQuota = { [W]: 2048 * GiB, [P["data-lake"]]: 50 * 1024 * GiB };

// ======================================================================== Barbican

const bref = (kind, id) => `https://barbican.hanoi.example.com:9311/v1/${kind}/${id}`;
const secret = (name, project, extra = {}) => {
  const id = uuid(`secret:${name}`);
  return { id, project, secret_ref: bref("secrets", id), name, status: "ACTIVE", secret_type: "opaque", algorithm: null, bit_length: null, mode: null, expiration: null, created: iso(60 * day).replace("Z", ""), updated: iso(60 * day).replace("Z", ""), creator_id: U.admin, content_types: { default: "text/plain" }, ...extra };
};
export const secrets = [
  secret("web-tls-cert", W, { secret_type: "certificate", content_types: { default: "application/pkix-cert" }, expiration: iso(-200 * day).replace("Z", ""), payload: "-----BEGIN CERTIFICATE-----\nMIIDdzCCAl+gAwIBAgIUQ2Vy...mock...\n-----END CERTIFICATE-----\n" }),
  secret("web-tls-key", W, { secret_type: "private", content_types: { default: "application/pkcs8" }, algorithm: "RSA", bit_length: 2048, payload: "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC...mock...\n-----END PRIVATE KEY-----\n" }),
  secret("web-tls-intermediate", W, { secret_type: "certificate", content_types: { default: "application/pkix-cert" }, payload: "-----BEGIN CERTIFICATE-----\nMIIEkjCCA3qgAwIBAgIQCgFB...mock...\n-----END CERTIFICATE-----\n" }),
  secret("db-password", W, { secret_type: "passphrase", payload: "correct-horse-battery-staple" }),
  secret("stripe-api-key", W, { expiration: iso(-30 * day).replace("Z", ""), payload: "sk_live_mock_51NzX2EAbCdEfGh" }),
  secret("volume-luks-key", W, { secret_type: "symmetric", algorithm: "AES", bit_length: 256, mode: "XTS", content_types: { default: "application/octet-stream" }, creator_id: U.cinder, payload: "q0y8u2lM7hVn3k9b1Zr5cW4xT6aE0dJpYfQgHsNiOm8=" }),
  secret("old-api-token", W, { expiration: iso(10 * day).replace("Z", ""), payload: "expired-token" }),
  secret("spark-s3-keys", P["data-lake"], { payload: "{\"access\":\"AKIA-MOCK\",\"secret\":\"mock\"}", content_types: { default: "application/json" } }),
];
export const secretMeta = { [uuid("secret:stripe-api-key")]: { env: "prod", owner: "payments" } };
export const secretAcls = { [uuid("secret:db-password")]: { read: { users: [U.bob], "project-access": false, created: iso(10 * day), updated: iso(10 * day) } } };
export const secretContainers = [
  { id: uuid("container:web-tls"), project: W, container_ref: bref("containers", uuid("container:web-tls")), name: "web-tls", type: "certificate", status: "ACTIVE", secret_refs: [
    { name: "certificate", secret_ref: bref("secrets", uuid("secret:web-tls-cert")) }, { name: "private_key", secret_ref: bref("secrets", uuid("secret:web-tls-key")) }, { name: "intermediates", secret_ref: bref("secrets", uuid("secret:web-tls-intermediate")) },
  ], consumers: [{ name: "lbaas", URL: `https://octavia.hanoi.example.com:9876/v2/lbaas/listeners/${uuid("listener:https")}` }], created: iso(60 * day).replace("Z", ""), updated: iso(60 * day).replace("Z", ""), creator_id: U.admin },
  { id: uuid("container:app-config"), project: W, container_ref: bref("containers", uuid("container:app-config")), name: "app-config", type: "generic", status: "ACTIVE", secret_refs: [
    { name: "db", secret_ref: bref("secrets", uuid("secret:db-password")) }, { name: "stripe", secret_ref: bref("secrets", uuid("secret:stripe-api-key")) },
  ], consumers: [], created: iso(20 * day).replace("Z", ""), updated: iso(20 * day).replace("Z", ""), creator_id: U.alice },
];
export const orders = [
  { id: uuid("order:aes"), project: W, order_ref: bref("orders", uuid("order:aes")), type: "key", status: "ACTIVE", meta: { name: "backup-encryption-key", algorithm: "aes", bit_length: 256, mode: "cbc", expiration: null, payload_content_type: "application/octet-stream" }, secret_ref: bref("secrets", uuid("secret:volume-luks-key")), created: iso(30 * day).replace("Z", ""), updated: iso(30 * day).replace("Z", ""), creator_id: U.admin },
  { id: uuid("order:rsa"), project: W, order_ref: bref("orders", uuid("order:rsa")), type: "asymmetric", status: "ERROR", meta: { name: "signing-key", algorithm: "rsa", bit_length: 1024 }, error_status_code: "400", error_reason: "Bit length 1024 is below the minimum of 2048", created: iso(3 * day).replace("Z", ""), updated: iso(3 * day).replace("Z", ""), creator_id: U.alice },
];

// ======================================================================== Octavia

export const octavia = { loadbalancers: [], listeners: [], pools: [], members: [], healthmonitors: [], l7policies: [], l7rules: [], amphorae: [] };
function lb(name, project, n, last, { listeners = [], provider = "amphora", status = "ACTIVE", op = "ONLINE", fipAddr = null } = {}) {
  const id = uuid(`lb:${name}`);
  const vipPort = port({ seed: `vip:${name}`, network_id: n.id, device_id: `lb-${id}`, device_owner: "Octavia", project_id: project, fixed_ips: [ipIn(n, last)], name: `octavia-lb-${id}` });
  ports.push(vipPort);
  const L = {
    id, name, description: "", project_id: project, tenant_id: project, provisioning_status: status, operating_status: op, admin_state_up: true, provider, flavor_id: null, availability_zone: null,
    vip_address: vipPort.fixed_ips[0].ip_address, vip_port_id: vipPort.id, vip_subnet_id: vipPort.fixed_ips[0].subnet_id, vip_network_id: n.id, vip_qos_policy_id: null,
    listeners: [], pools: [], created_at: iso(80 * day), updated_at: iso(2 * day), tags: [], additional_vips: [], vip_vnic_type: "normal",
  };
  octavia.loadbalancers.push(L);
  if (fipAddr) floatingIps.push({ ...fip(fipAddr, project, null), port_id: vipPort.id, fixed_ip_address: L.vip_address, router_id: RT.edge.id, status: "ACTIVE", description: `VIP of ${name}` });
  for (const spec of listeners) {
    const lid = uuid(`listener:${spec.name}`);
    const pid = uuid(`pool:${spec.pool}`);
    let pool = octavia.pools.find((p) => p.id === pid);
    if (!pool) {
      pool = { id: pid, name: spec.pool, description: "", project_id: project, tenant_id: project, protocol: spec.poolProtocol ?? "HTTP", lb_algorithm: spec.algo ?? "ROUND_ROBIN", session_persistence: spec.sticky ? { type: "APP_COOKIE", cookie_name: "SESSION" } : null, loadbalancers: [{ id }], listeners: [], members: [], healthmonitor_id: null, admin_state_up: true, provisioning_status: "ACTIVE", operating_status: spec.poolOp ?? "ONLINE", created_at: iso(80 * day), updated_at: iso(2 * day), tags: [], tls_enabled: false, tls_container_ref: null, ca_tls_container_ref: null, crl_container_ref: null, tls_versions: null, tls_ciphers: null, alpn_protocols: null };
      octavia.pools.push(pool);
      L.pools.push({ id: pid });
      spec.members.forEach(([sname, port, opst], i) => {
        const srv = servers.find((s) => s.name === sname);
        const addr = srv ? Object.values(srv.addresses)[0][0].addr : sname;
        const m = { id: uuid(`member:${spec.pool}:${sname}`), name: sname, address: addr, protocol_port: port, weight: 1, subnet_id: vipPort.fixed_ips[0].subnet_id, admin_state_up: true, backup: false, monitor_address: null, monitor_port: null, provisioning_status: "ACTIVE", operating_status: opst ?? "ONLINE", project_id: project, tenant_id: project, created_at: iso(80 * day), updated_at: iso(2 * day), tags: [], pool_id: pid, vnic_type: "normal" };
        octavia.members.push(m);
        pool.members.push({ id: m.id });
      });
      if (spec.monitor) {
        const h = { id: uuid(`hm:${spec.pool}`), name: `${spec.pool}-health`, type: spec.monitor, delay: 5, timeout: 3, max_retries: 3, max_retries_down: 3, http_method: spec.monitor.startsWith("HTTP") ? "GET" : null, url_path: spec.monitor.startsWith("HTTP") ? "/healthz" : null, expected_codes: spec.monitor.startsWith("HTTP") ? "200" : null, http_version: spec.monitor.startsWith("HTTP") ? 1.1 : null, domain_name: null, pools: [{ id: pid }], project_id: project, tenant_id: project, admin_state_up: true, provisioning_status: "ACTIVE", operating_status: "ONLINE", created_at: iso(80 * day), updated_at: iso(2 * day), tags: [] };
        octavia.healthmonitors.push(h);
        pool.healthmonitor_id = h.id;
      }
    }
    pool.listeners.push({ id: lid });
    const listener = {
      id: lid, name: spec.name, description: "", project_id: project, tenant_id: project, protocol: spec.protocol, protocol_port: spec.port, default_pool_id: pid, loadbalancers: [{ id }],
      admin_state_up: true, connection_limit: -1, default_tls_container_ref: spec.tls ? secretContainers[0].container_ref : null, sni_container_refs: [], insert_headers: spec.protocol.startsWith("HTTP") || spec.protocol === "TERMINATED_HTTPS" ? { "X-Forwarded-For": "true" } : {},
      l7policies: [], provisioning_status: "ACTIVE", operating_status: "ONLINE", created_at: iso(80 * day), updated_at: iso(2 * day), timeout_client_data: 50000, timeout_member_connect: 5000, timeout_member_data: 50000, timeout_tcp_inspect: 0,
      tags: [], client_ca_tls_container_ref: null, client_authentication: "NONE", client_crl_container_ref: null, allowed_cidrs: spec.allowed ?? null, tls_ciphers: spec.tls ? "ECDHE-ECDSA-AES256-GCM-SHA384:ECDHE-RSA-AES256-GCM-SHA384" : null, tls_versions: spec.tls ? ["TLSv1.2", "TLSv1.3"] : null, alpn_protocols: spec.tls ? ["h2", "http/1.1"] : null, hsts_max_age: null, hsts_include_subdomains: false, hsts_preload: false,
    };
    octavia.listeners.push(listener);
    L.listeners.push({ id: lid });
  }
  for (const n2 of [1, 2]) {
    if (provider !== "amphora") break;
    octavia.amphorae.push({
      id: uuid(`amp:${name}:${n2}`), loadbalancer_id: id, compute_id: uuid(`amp-vm:${name}:${n2}`), lb_network_ip: `172.31.0.${octavia.amphorae.length + 10}`, vrrp_ip: `${vipPort.fixed_ips[0].ip_address.replace(/\.\d+$/, "")}.${200 + octavia.amphorae.length}`, ha_ip: L.vip_address,
      vrrp_port_id: uuid(`amp-vrrp:${name}:${n2}`), ha_port_id: vipPort.id, cert_expiration: iso(-700 * day), cert_busy: false, role: n2 === 1 ? "MASTER" : "BACKUP", status: status === "ERROR" ? "ERROR" : "ALLOCATED", vrrp_interface: "eth1", vrrp_id: 1, vrrp_priority: n2 === 1 ? 100 : 90,
      cached_zone: "nova", created_at: iso(80 * day), updated_at: iso(2 * day), image_id: I["amphora-x64-haproxy"].id, compute_flavor: "amphora-1c1g",
    });
  }
  return L;
}
lb("web-lb", W, N.web, 50, {
  fipAddr: "203.0.113.25",
  listeners: [
    { name: "https", protocol: "TERMINATED_HTTPS", port: 443, tls: true, pool: "web-pool", monitor: "HTTP", sticky: true, members: [["web-01", 80], ["web-02", 80], ["web-03", 80, "ERROR"]] },
    { name: "http", protocol: "HTTP", port: 80, pool: "web-pool", members: [] },
  ],
});
lb("api-lb", W, N.web, 60, { listeners: [{ name: "api", protocol: "HTTP", port: 8080, pool: "api-pool", algo: "LEAST_CONNECTIONS", members: [["api-01", 8080], ["api-02", 8080]], monitor: "TCP", allowed: ["10.0.0.0/8"] }] });
lb("db-lb", W, N.db, 70, { provider: "ovn", listeners: [{ name: "postgres", protocol: "TCP", port: 5432, pool: "db-pool", poolProtocol: "TCP", algo: "SOURCE_IP_PORT", members: [["db-01", 5432], ["db-02", 5432, "OFFLINE"]] }], op: "DEGRADED" });
lb("stg-lb", P.staging, N.stagingNet, 80, { status: "ERROR", op: "OFFLINE", listeners: [] });
// An L7 policy on the https listener: /api/* goes to api-pool.
octavia.l7policies.push({ id: uuid("l7:api"), name: "api-to-api-pool", description: "", listener_id: uuid("listener:https"), action: "REDIRECT_TO_POOL", position: 1, redirect_pool_id: uuid("pool:api-pool"), redirect_url: null, redirect_prefix: null, redirect_http_code: null, rules: [{ id: uuid("l7rule:api") }], admin_state_up: true, provisioning_status: "ACTIVE", operating_status: "ONLINE", project_id: W, tenant_id: W, created_at: iso(30 * day), updated_at: iso(30 * day), tags: [] });
octavia.l7rules.push({ id: uuid("l7rule:api"), type: "PATH", compare_type: "STARTS_WITH", key: null, value: "/api/", invert: false, admin_state_up: true, provisioning_status: "ACTIVE", operating_status: "ONLINE", project_id: W, tenant_id: W, created_at: iso(30 * day), updated_at: iso(30 * day), tags: [], l7policy_id: uuid("l7:api") });
octavia.listeners.find((l) => l.name === "https").l7policies.push({ id: uuid("l7:api") });
export const octaviaFlavors = {
  profiles: [
    { id: uuid("fp:single"), name: "amphora-single", provider_name: "amphora", flavor_data: "{\"loadbalancer_topology\": \"SINGLE\"}" },
    { id: uuid("fp:ha"), name: "amphora-active-standby", provider_name: "amphora", flavor_data: "{\"loadbalancer_topology\": \"ACTIVE_STANDBY\", \"compute_flavor\": \"amphora-2c2g\"}" },
  ],
  flavors: [
    { id: uuid("lbflavor:small"), name: "small", description: "One amphora, for test environments", enabled: true, flavor_profile_id: uuid("fp:single") },
    { id: uuid("lbflavor:ha"), name: "ha", description: "Active/standby amphorae", enabled: true, flavor_profile_id: uuid("fp:ha") },
  ],
  azProfiles: [{ id: uuid("azp:nova"), name: "nova-az", provider_name: "amphora", availability_zone_data: "{\"compute_zone\": \"nova\", \"management_network\": \"lb-mgmt-net\"}" }],
  azs: [{ name: "nova", description: "Default zone", enabled: true, availability_zone_profile_id: uuid("azp:nova") }],
  providers: [{ name: "amphora", description: "The Octavia Amphora driver." }, { name: "octavia", description: "Deprecated alias of the Octavia Amphora driver." }, { name: "ovn", description: "Octavia OVN driver." }],
};

// ======================================================================== Magnum

export const magnum = {
  templates: [
    { uuid: uuid("ct:k8s-1.31"), name: "k8s-1.31-calico", coe: "kubernetes", driver: "k8s_capi_helm_v1", network_driver: "calico", volume_driver: "cinder", image_id: I["ubuntu-24.04"].id, keypair_id: "ops-team", external_network_id: ext.id, fixed_network: null, fixed_subnet: null, flavor_id: "m1.medium", master_flavor_id: "m1.medium", docker_volume_size: 50, docker_storage_driver: null, dns_nameserver: "1.1.1.1", labels: { kube_tag: "v1.31.4", cinder_csi_enabled: "true", octavia_provider: "amphora" }, public: true, hidden: false, master_lb_enabled: true, floating_ip_enabled: false, registry_enabled: false, tls_disabled: false, server_type: "vm", cluster_distro: "ubuntu", http_proxy: null, https_proxy: null, no_proxy: null, insecure_registry: null, apiserver_port: null, project_id: P.admin, user_id: U.admin, created_at: iso(120 * day), updated_at: iso(30 * day), tags: null },
    { uuid: uuid("ct:k8s-1.30"), name: "k8s-1.30-calico", coe: "kubernetes", driver: "k8s_capi_helm_v1", network_driver: "calico", volume_driver: "cinder", image_id: I["ubuntu-22.04"].id, keypair_id: null, external_network_id: ext.id, fixed_network: null, fixed_subnet: null, flavor_id: "m1.medium", master_flavor_id: "m1.medium", docker_volume_size: 50, docker_storage_driver: null, dns_nameserver: "1.1.1.1", labels: { kube_tag: "v1.30.8" }, public: true, hidden: true, master_lb_enabled: true, floating_ip_enabled: false, registry_enabled: false, tls_disabled: false, server_type: "vm", cluster_distro: "ubuntu", project_id: P.admin, user_id: U.admin, created_at: iso(300 * day), updated_at: iso(120 * day), tags: null },
    { uuid: uuid("ct:web-dev"), name: "web-dev-small", coe: "kubernetes", driver: "k8s_capi_helm_v1", network_driver: "cilium", volume_driver: "cinder", image_id: I["ubuntu-24.04"].id, keypair_id: "ci-deploy", external_network_id: ext.id, fixed_network: N.k8s.id, fixed_subnet: N.k8s.subnets[0], flavor_id: "m1.small", master_flavor_id: "m1.medium", docker_volume_size: 20, labels: { kube_tag: "v1.31.4" }, public: false, hidden: false, master_lb_enabled: false, floating_ip_enabled: true, registry_enabled: false, tls_disabled: false, server_type: "vm", cluster_distro: "ubuntu", project_id: W, user_id: U.alice, created_at: iso(40 * day), updated_at: iso(40 * day), tags: null },
  ],
  clusters: [
    { uuid: uuid("cluster:prod-k8s"), name: "prod-k8s", status: "CREATE_COMPLETE", health_status: "HEALTHY", health_status_reason: { "api": "ok" }, status_reason: null, cluster_template_id: uuid("ct:k8s-1.31"), master_count: 3, node_count: 5, keypair: "ops-team", flavor_id: "m1.large", master_flavor_id: "m1.medium", create_timeout: 60, labels: { kube_tag: "v1.31.4", cinder_csi_enabled: "true" }, labels_overridden: {}, labels_added: {}, labels_skipped: {}, api_address: "https://203.0.113.80:6443", master_addresses: ["10.30.0.11", "10.30.0.12", "10.30.0.13"], node_addresses: ["10.30.0.21", "10.30.0.22", "10.30.0.23", "10.30.0.24", "10.30.0.25"], coe_version: "v1.31.4", container_version: "containerd 1.7", discovery_url: null, docker_volume_size: 50, fixed_network: N.k8s.id, fixed_subnet: N.k8s.subnets[0], floating_ip_enabled: false, master_lb_enabled: true, project_id: W, user_id: U.alice, stack_id: "prod-k8s-x7k2p", created_at: iso(90 * day), updated_at: iso(1 * day), faults: {} },
    { uuid: uuid("cluster:dev-k8s"), name: "dev-k8s", status: "UPDATE_IN_PROGRESS", health_status: "UNKNOWN", health_status_reason: {}, status_reason: "Scaling node group default-worker to 3", cluster_template_id: uuid("ct:web-dev"), master_count: 1, node_count: 3, keypair: "ci-deploy", flavor_id: "m1.small", master_flavor_id: "m1.medium", create_timeout: 60, labels: { kube_tag: "v1.31.4" }, labels_overridden: {}, labels_added: {}, labels_skipped: {}, api_address: "https://203.0.113.81:6443", master_addresses: ["10.30.1.11"], node_addresses: ["10.30.1.21", "10.30.1.22"], coe_version: "v1.31.4", container_version: "containerd 1.7", discovery_url: null, docker_volume_size: 20, fixed_network: N.k8s.id, fixed_subnet: N.k8s.subnets[0], floating_ip_enabled: true, master_lb_enabled: false, project_id: W, user_id: U["ci-deploy"], stack_id: "dev-k8s-p2m9q", created_at: iso(20 * day), updated_at: iso(0.1 * day), faults: {} },
    { uuid: uuid("cluster:old-k8s"), name: "old-1.30", status: "CREATE_FAILED", health_status: null, health_status_reason: {}, status_reason: "Timed out waiting for the control plane (60 minutes)", cluster_template_id: uuid("ct:k8s-1.30"), master_count: 1, node_count: 1, keypair: "ops-team", flavor_id: "m1.medium", master_flavor_id: "m1.medium", create_timeout: 60, labels: { kube_tag: "v1.30.8" }, labels_overridden: {}, labels_added: {}, labels_skipped: {}, api_address: null, master_addresses: [], node_addresses: [], coe_version: null, container_version: null, discovery_url: null, docker_volume_size: 50, fixed_network: null, fixed_subnet: null, floating_ip_enabled: false, master_lb_enabled: true, project_id: W, user_id: U.admin, stack_id: null, created_at: iso(10 * day), updated_at: iso(10 * day), faults: { "control-plane": "Timed out waiting for the control plane (60 minutes)" } },
    { uuid: uuid("cluster:lake-k8s"), name: "spark-on-k8s", status: "CREATE_COMPLETE", health_status: "HEALTHY", health_status_reason: {}, status_reason: null, cluster_template_id: uuid("ct:k8s-1.31"), master_count: 1, node_count: 4, keypair: null, flavor_id: "m1.xlarge", master_flavor_id: "m1.medium", create_timeout: 60, labels: { kube_tag: "v1.31.4" }, labels_overridden: {}, labels_added: {}, labels_skipped: {}, api_address: "https://203.0.113.82:6443", master_addresses: ["172.20.8.11"], node_addresses: ["172.20.8.21", "172.20.8.22", "172.20.8.23", "172.20.8.24"], coe_version: "v1.31.4", container_version: "containerd 1.7", discovery_url: null, docker_volume_size: 100, fixed_network: N.data.id, fixed_subnet: N.data.subnets[0], floating_ip_enabled: false, master_lb_enabled: true, project_id: P["data-lake"], user_id: U.dave, stack_id: "spark-k8s-a1b2c", created_at: iso(60 * day), updated_at: iso(5 * day), faults: {} },
  ],
};
magnum.nodegroups = magnum.clusters.flatMap((c) => [
  { uuid: uuid(`ng:${c.name}:master`), name: "default-master", cluster_id: c.uuid, project_id: c.project_id, flavor_id: c.master_flavor_id, image_id: magnum.templates.find((t) => t.uuid === c.cluster_template_id).image_id, node_count: c.master_count, min_node_count: 1, max_node_count: null, role: "master", is_default: true, status: c.status, status_reason: null, labels: c.labels, node_addresses: c.master_addresses, docker_volume_size: c.docker_volume_size, version: null, stack_id: c.stack_id, merge_labels: false, created_at: c.created_at, updated_at: c.updated_at },
  { uuid: uuid(`ng:${c.name}:worker`), name: "default-worker", cluster_id: c.uuid, project_id: c.project_id, flavor_id: c.flavor_id, image_id: magnum.templates.find((t) => t.uuid === c.cluster_template_id).image_id, node_count: c.node_count, min_node_count: 1, max_node_count: 10, role: "worker", is_default: true, status: c.status, status_reason: c.status_reason, labels: c.labels, node_addresses: c.node_addresses, docker_volume_size: c.docker_volume_size, version: null, stack_id: c.stack_id, merge_labels: false, created_at: c.created_at, updated_at: c.updated_at },
  ...(c.name === "prod-k8s" ? [{ uuid: uuid("ng:prod-k8s:gpu"), name: "gpu-pool", cluster_id: c.uuid, project_id: c.project_id, flavor_id: "g1.a100", image_id: I["ubuntu-24.04"].id, node_count: 0, min_node_count: 0, max_node_count: 2, role: "gpu", is_default: false, status: "CREATE_COMPLETE", status_reason: null, labels: { "nvidia.com/gpu": "true" }, node_addresses: [], docker_volume_size: 100, version: null, stack_id: c.stack_id, merge_labels: true, created_at: c.created_at, updated_at: c.updated_at }] : []),
]);

// ======================================================================== Designate

export const designate = { zones: [], recordsets: [], tlds: [], blacklists: [], tsigkeys: [], pools: [], ptrs: [], transferRequests: [], imports: [], exports: [], shares: [] };
const zone = (name, project, extra = {}) => {
  const z = { id: uuid(`zone:${name}`), pool_id: uuid("dnspool:default"), project_id: project, name, email: "hostmaster@example.com", description: extra.description ?? null, ttl: 3600, serial: 1765900000 + designate.zones.length * 17, status: "ACTIVE", action: "NONE", version: 12, attributes: {}, type: "PRIMARY", masters: [], created_at: isoMicro(200 * day), updated_at: isoMicro(2 * day), transferred_at: null, shared: false, links: {}, ...extra };
  designate.zones.push(z);
  const rs = (n, type, records, ttl = null) => designate.recordsets.push({ id: uuid(`rs:${name}:${n}:${type}`), zone_id: z.id, zone_name: name, project_id: project, name: n, type, records, ttl, status: "ACTIVE", action: "NONE", description: null, version: 1, created_at: z.created_at, updated_at: z.updated_at, links: {} });
  rs(name, "SOA", [`ns1.hanoi.example.com. hostmaster.example.com. ${z.serial} 3600 600 86400 3600`]);
  rs(name, "NS", ["ns1.hanoi.example.com.", "ns2.hanoi.example.com."]);
  return { z, rs };
};
{
  const { rs } = zone("web.example.com.", W, { description: "Public zone of the web shop" });
  rs("www.web.example.com.", "A", ["203.0.113.21"], 300);
  rs("www.web.example.com.", "AAAA", ["2001:db8:10::11"], 300);
  rs("api.web.example.com.", "CNAME", ["www.web.example.com."], 300);
  rs("shop.web.example.com.", "A", ["203.0.113.25"], 60);
  rs("web.example.com.", "MX", ["10 mx1.mail.example.net.", "20 mx2.mail.example.net."]);
  rs("web.example.com.", "TXT", ["\"v=spf1 include:_spf.mail.example.net ~all\"", "\"google-site-verification=mock\""]);
  rs("_acme-challenge.web.example.com.", "TXT", ["\"Rm9vQmFyQmF6\""], 60);
  rs("web-01.web.example.com.", "A", ["10.10.0.11"]);
  rs("web-02.web.example.com.", "A", ["10.10.0.12"]);
}
{
  const { rs } = zone("internal.example.com.", W, { ttl: 300 });
  rs("db.internal.example.com.", "A", ["10.20.0.11", "10.20.0.12"], 60);
  rs("_postgresql._tcp.internal.example.com.", "SRV", ["10 60 5432 db.internal.example.com."]);
}
zone("staging.example.com.", P.staging, { status: "PENDING", action: "UPDATE" });
zone("lake.example.org.", P["data-lake"]);
zone("partner.example.net.", W, { type: "SECONDARY", masters: ["198.51.100.53"], email: "hostmaster@partner.example.net", status: "ERROR", action: "CREATE", description: "Secondary of Partner X's zone (transfer failing)" });
designate.tlds = [
  { id: uuid("tld:com"), name: "com", description: "Commercial", created_at: isoMicro(400 * day), updated_at: null },
  { id: uuid("tld:org"), name: "org", description: null, created_at: isoMicro(400 * day), updated_at: null },
  { id: uuid("tld:net"), name: "net", description: null, created_at: isoMicro(400 * day), updated_at: null },
  { id: uuid("tld:vn"), name: "vn", description: "Vietnam", created_at: isoMicro(100 * day), updated_at: null },
];
designate.blacklists = [
  { id: uuid("bl:example"), pattern: "^([A-Za-z0-9_\\-]+\\.)*example\\.com\\.$", description: "Only the web team may use example.com (created by an admin)", created_at: isoMicro(300 * day), updated_at: null },
  { id: uuid("bl:gov"), pattern: "^([A-Za-z0-9_\\-]+\\.)*gov\\.vn\\.$", description: "Government domains", created_at: isoMicro(100 * day), updated_at: null },
];
designate.tsigkeys = [
  { id: uuid("tsig:transfer"), name: "partner-x-transfer", algorithm: "hmac-sha256", secret: "c2VjcmV0LWtleS1mb3ItcGFydG5lci14", scope: "ZONE", resource_id: uuid("zone:partner.example.net."), created_at: isoMicro(50 * day), updated_at: null },
  { id: uuid("tsig:pool"), name: "bind-pool", algorithm: "hmac-sha512", secret: "YmluZC1wb29sLXNlY3JldA==", scope: "POOL", resource_id: uuid("dnspool:default"), created_at: isoMicro(400 * day), updated_at: null },
];
designate.pools = [{ id: uuid("dnspool:default"), name: "default", description: "BIND 9 on ns1/ns2", attributes: {}, ns_records: [{ hostname: "ns1.hanoi.example.com.", priority: 1 }, { hostname: "ns2.hanoi.example.com.", priority: 2 }], project_id: P.admin, created_at: isoMicro(400 * day), updated_at: null }];
designate.ptrs = [
  { id: `RegionOne:${uuid("fip:203.0.113.21")}`, ptrdname: "www.web.example.com.", description: "Public web", ttl: 3600, address: "203.0.113.21", status: "ACTIVE", action: "NONE" },
  { id: `RegionOne:${uuid("fip:203.0.113.22")}`, ptrdname: null, description: null, ttl: null, address: "203.0.113.22", status: "ACTIVE", action: "NONE" },
];
designate.serviceStatuses = [
  ...["designate-api", "designate-central", "designate-worker", "designate-producer", "designate-mdns"].flatMap((s) => controllers.map((h) => ({ id: uuid(`dsvc:${s}:${h}`), hostname: h, service_name: s.replace("designate-", ""), status: s === "designate-producer" && h === "hn-ctl-03" ? "DOWN" : "UP", stats: {}, capabilities: {}, heartbeated_at: isoMicro(0.01 * day), created_at: isoMicro(400 * day), updated_at: isoMicro(0.01 * day) }))),
];

// ======================================================================== server groups

export const serverGroups = [
  { id: uuid("sg-group:web-anti"), name: "web-anti-affinity", policy: "anti-affinity", rules: {}, members: [S.web01.id, S.web02.id, S.web03.id], project_id: W, user_id: U.admin },
  { id: uuid("sg-group:db-soft"), name: "db-soft-anti", policy: "soft-anti-affinity", rules: {}, members: [], project_id: W, user_id: U.admin },
  { id: uuid("sg-group:spark"), name: "spark-affinity", policy: "affinity", rules: {}, members: [], project_id: P["data-lake"], user_id: U.dave },
];
