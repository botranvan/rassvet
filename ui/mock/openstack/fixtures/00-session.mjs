// Sign-in, session, project/region switch and the menu. The menu is read from the server's
// nav.rs and the extensions' lib.rs, so labels and paths stay in step with the real server.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { assignments, cloud, clouds, currentProject, domainRef, endpoints, groupMembers, iso, isAdmin, me, myProjects, R, regions, roles, services, state } from "../data.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../../..");
const VERSION = "0.9.0";

const EXTENSIONS = [
  { id: "octavia", service: "load-balancer" },
  { id: "magnum", service: "container-infra" },
  { id: "designate", service: "dns" },
  { id: "monitors", service: null },
];

function manifest(id, src) {
  const get = (k) => src.match(new RegExp(`${k}: "([^"]*)"`))?.[1] ?? "";
  const types = [...(src.match(/service_types: &\[([^\]]*)\]/)?.[1] ?? "").matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  return { id, name: get("name"), version: VERSION, description: get("description"), service_types: types };
}

function readNav() {
  const src = readFileSync(`${root}/crates/server/src/nav.rs`, "utf8");
  const core = [...src.matchAll(/entry\("([^"]+)", (Project|Admin), "([^"]+)", "([^"]+)", "([^"]+)", "([^"]+)", "([^"]+)", (None|admin)\)/g)].map(
    ([, service, sec, group, id, label, path, icon, role]) => ({ service, item: { id, group, label, path, icon, section: sec.toLowerCase(), role: role === "admin" ? "admin" : null } }),
  );
  const ext = EXTENSIONS.map(({ id, service }) => {
    const s = readFileSync(`${root}/extensions/${id}/src/lib.rs`, "utf8");
    const group = s.match(/group: "([^"]+)"\.into\(\)/)?.[1] ?? "Extensions";
    const items = [...s.matchAll(/item\(\s*"([^"]+)",\s*"([^"]+)",\s*&format!\("([^"]+)"\),\s*"([^"]+)",\s*NavSection::(\w+),?\s*\)/g)].map((m) => ({
      id: `${id}.${m[1]}`, group, label: m[2], path: m[3].replace("{ID}", id), icon: m[4], section: m[5].toLowerCase(), role: m[5] === "Admin" ? "admin" : null,
    }));
    return { id, service, manifest: manifest(id, s), items };
  });
  return { core, ext };
}
const NAV = readNav();

/** Service types with an endpoint in the current region. */
const regionServices = () => {
  const ids = new Set(endpoints.filter((e) => e.region_id === state.region).map((e) => e.service_id));
  return services.filter((s) => ids.has(s.id)).map((s) => s.type);
};

/** Roles of the signed-in user in the current project (direct and through groups). */
export function myRoles() {
  const uid = me().id;
  const groups = Object.entries(groupMembers).filter(([, m]) => m.includes(uid)).map(([g]) => g);
  const ids = new Set(assignments.filter((a) => a.project === state.project && (a.user === uid || groups.includes(a.group))).map((a) => a.role));
  if (isAdmin()) ids.add(R.admin);
  return roles.filter((r) => ids.has(r.id)).map((r) => ({ id: r.id, name: r.name }));
}

const ref = (x) => ({ id: x.id, name: x.name, domain: domainRef(x.domain_id) });

export function session() {
  const user = ref(me());
  const project = ref(currentProject());
  const expires = iso(-480);
  return {
    cloud: { id: cloud.id, name: cloud.name }, platform: "openstack", user, project, roles: myRoles(), is_admin: isAdmin(), system_admin: isAdmin(),
    expires_at: expires, region: state.region, regions, projects: myProjects().map(ref), services: regionServices(), can_switch_project: true,
    clouds: [{ id: cloud.id, name: cloud.name, platform: "openstack", user, project, expires_at: expires }], prefs: state.prefs, version: VERSION,
  };
}

export default (r, { fail }) => {
  r.get("/clouds", () => ({ clouds, version: VERSION }));
  r.post("/auth/login", ({ body }) => {
    if (body?.method === "password" && body.username && body.username !== "admin" && body.username !== "alice") return fail(401, "The request you have made requires authentication.");
    if (body?.username === "alice") state.role = "member";
    if (body?.username === "admin") state.role = "admin";
    return { __status: 200, body: session(), __headers: { "set-cookie": "mock_session=1; Path=/; HttpOnly" } };
  });
  r.post("/auth/logout", () => ({ __status: 204, body: undefined, __headers: { "set-cookie": "mock_session=; Path=/; Max-Age=0" } }));
  r.get("/session", ({ signedIn }) => (signedIn ? session() : fail(401, "Not signed in")));
  r.post("/session/project", ({ body }) => {
    const p = myProjects().find((x) => x.id === body?.project_id);
    if (!p) return fail(403, "You are not authorized for that project.");
    state.project = p.id;
    return session();
  });
  r.post("/session/region", ({ body }) => {
    if (!regions.includes(body?.region)) return fail(400, `Unknown region ${body?.region}`);
    state.region = body.region;
    return session();
  });
  r.post("/session/cloud", () => session());
  r.put("/session/prefs/:key", ({ params, body }) => {
    state.prefs[params.key] = body?.value ?? body;
    return undefined;
  });
  r.del("/session/prefs/:key", ({ params }) => {
    delete state.prefs[params.key];
    return undefined;
  });
  // Mock only: switch who is signed in (admin / member) without signing out.
  r.post("/__role/:role", ({ params }) => {
    state.role = params.role === "member" ? "member" : "admin";
    if (!myProjects().some((p) => p.id === state.project)) state.project = myProjects()[0].id;
    return session();
  });
  r.get("/nav", () => {
    const have = new Set(regionServices());
    const allowed = (i) => !i.role || isAdmin();
    const items = NAV.core.filter((c) => have.has(c.service) && allowed(c.item)).map((c) => c.item);
    const extensions = [];
    for (const e of NAV.ext) {
      if (e.service && !have.has(e.service)) continue;
      extensions.push(e.manifest);
      items.push(...e.items.filter(allowed));
    }
    return { items, extensions };
  });
};
