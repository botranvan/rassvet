// Sign-in, session, menu, preferences.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cloud, clouds, iso, user } from "../data.mjs";

const here = dirname(fileURLToPath(import.meta.url));

const ext = [
  { id: "vks.supervisors", group: "Kubernetes", label: "Supervisors", path: "/ext/vks/supervisors", icon: "container", section: "project", role: null },
  { id: "vks.namespaces", group: "Kubernetes", label: "vSphere Namespaces", path: "/ext/vks/namespaces", icon: "boxes", section: "project", role: null },
  { id: "vcf-operations.alerts", group: "Operations", label: "VCF Operations", path: "/ext/vcf-operations/alerts", icon: "gauge", section: "project", role: null },
];

/** The VCF menu, read from the server's own nav.rs so labels stay in step: user screens in the
 *  project section, infrastructure in the admin section under /admin (for admins only). */
function navItems() {
  const src = readFileSync(join(here, "../../../../crates/server/src/nav.rs"), "utf8");
  const fn = src.slice(src.indexOf("pub fn platform("));
  const block = (from, to) => fn.slice(fn.indexOf(from), fn.indexOf(to, fn.indexOf(from)));
  const items = (text) =>
    [...text.matchAll(/(user|admin)\("([^"]+)", "([^"]+)", "([^"]+)", "([^"]+)", "([^"]+)"\)/g)].map(([, kind, group, id, label, path, icon]) => ({
      id, group, label, path: kind === "admin" ? `/admin${path}` : path, icon,
      section: kind === "admin" ? "admin" : "project", role: null,
    }));
  // The user screens (shared with vCenter clouds), then the VCF cloud's admin screens.
  const all = [...items(block("let vsphere =", "match p")), ...items(block("Platform::Vcf =>", "_ =>")), ...ext];
  return all.filter((i) => isAdmin() || i.section !== "admin");
}

// "admin" (an SDDC Manager ADMIN) or "user" (no admin role on the platform).
export const state = { role: process.env.MOCK_ROLE || "admin", prefs: {} };
const isAdmin = () => state.role === "admin";
const who = () => (isAdmin() ? user : { ...user, id: "vm-user@vsphere.local", name: "vm-user@vsphere.local" });

const session = () => ({
  cloud: { id: cloud.id, name: cloud.name },
  platform: "vcf",
  user: who(),
  project: null,
  roles: [],
  is_admin: isAdmin(),
  expires_at: iso(-480),
  region: null,
  regions: [],
  projects: [],
  services: [],
  can_switch_project: false,
  clouds: [{ id: cloud.id, name: cloud.name, platform: "vcf", user: who(), project: null, expires_at: iso(-480) }],
  prefs: state.prefs,
  version: "0.9.0",
  platform_role: isAdmin() ? "SDDC Manager ADMIN" : "VCF user",
});

export default (r, { fail }) => {
  r.get("/clouds", () => ({ clouds, version: "0.9.0" }));
  r.post("/auth/login", ({ body }) => {
    if (body?.cloud !== cloud.id) return fail(400, "mock: only the VCF Lab cloud can be signed in to");
    return { __status: 200, body: session(), __headers: { "set-cookie": "mock_session=1; Path=/; HttpOnly" } };
  });
  r.post("/auth/logout", () => ({ __status: 204, body: undefined, __headers: { "set-cookie": "mock_session=; Path=/; Max-Age=0" } }));
  r.get("/session", ({ signedIn }) => (signedIn ? session() : fail(401, "Not signed in")));
  r.put("/session/prefs/:key", ({ params, body }) => {
    state.prefs[params.key] = body;
    return undefined;
  });
  r.get("/nav", () => ({
    items: navItems(),
    extensions: [
      { id: "vks", name: "vSphere Kubernetes Service", version: "0.9.0", description: "Supervisors and vSphere Namespaces of the vCenter Servers", service_types: [] },
      { id: "vcf-operations", name: "VCF Operations", version: "0.9.0", description: "VCF Operations alerts and resource health", service_types: [] },
    ],
  }));
  // Mock-only switch used by the screenshot script: /api/__role/user
  r.post("/__role/:role", ({ params }) => {
    state.role = params.role;
    return session();
  });
};
