// Sign-in, session and menu. The menu is read from the server's nav.rs and the extensions' lib.rs so labels stay in step.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const root = join(dirname(fileURLToPath(import.meta.url)), "../../../..");
const iso = (min) => new Date(Date.now() - min * 60000).toISOString();
const user = { id: "u-admin", name: "admin", domain: "Default" };
const project = { id: "p-demo", name: "web-platform", domain: "Default" };
const cloud = { id: "hanoi", name: "Hanoi lab" };

function navItems() {
  const src = readFileSync(`${root}/crates/server/src/nav.rs`, "utf8");
  const core = [...src.matchAll(/entry\("([^"]+)", (Project|Admin), "([^"]+)", "([^"]+)", "([^"]+)", "([^"]+)", "([^"]+)", (None|admin)\)/g)]
    .map(([, , sec, group, id, label, path, icon, role]) => ({ id, group, label, path, icon, section: sec.toLowerCase(), role: role === "admin" ? "admin" : null }));
  const ext = [];
  for (const id of ["octavia", "magnum", "designate"]) {
    const s = readFileSync(`${root}/extensions/${id}/src/lib.rs`, "utf8");
    const group = s.match(/group: "([^"]+)"\.into\(\)/)?.[1] ?? "Extensions";
    for (const m of s.matchAll(/item\(\s*"([^"]+)",\s*"([^"]+)",\s*&format!\("([^"]+)"\),\s*"([^"]+)",\s*NavSection::(\w+),?\s*\)/g)) {
      ext.push({ id: `${id}.${m[1]}`, group, label: m[2], path: m[3].replace("{ID}", id), icon: m[4], section: m[5].toLowerCase(), role: m[5] === "Admin" ? "admin" : null });
    }
  }
  return [...core, ...ext];
}

const session = () => ({
  cloud, platform: "openstack", user, project,
  roles: [{ id: "r-admin", name: "admin" }, { id: "r-member", name: "member" }],
  is_admin: true, expires_at: iso(-480), region: "RegionOne", regions: ["RegionOne"],
  projects: [project, { id: "p-admin", name: "admin", domain: "Default" }],
  services: ["compute", "image", "block-storage", "volumev3", "network", "identity", "load-balancer", "container-infra", "dns", "object-store", "key-manager"],
  can_switch_project: true,
  clouds: [{ ...cloud, platform: "openstack", user, project, expires_at: iso(-480) }],
  prefs: {}, version: "0.9.0",
});

export default (r, { fail }) => {
  r.get("/clouds", () => ({ clouds: [{ ...cloud, platform: "openstack" }], version: "0.9.0" }));
  r.post("/auth/login", () => ({ __status: 200, body: session(), __headers: { "set-cookie": "mock_session=1; Path=/; HttpOnly" } }));
  r.post("/auth/logout", () => ({ __status: 204, body: undefined, __headers: { "set-cookie": "mock_session=; Path=/; Max-Age=0" } }));
  r.get("/session", ({ signedIn }) => (signedIn ? session() : fail(401, "Not signed in")));
  r.put("/session/prefs/:key", () => undefined);
  r.get("/nav", () => ({
    items: navItems(),
    extensions: [
      { id: "octavia", name: "Load Balancers", version: "0.9.0", description: "", service_types: ["load-balancer"] },
      { id: "magnum", name: "Kubernetes", version: "0.9.0", description: "", service_types: ["container-infra"] },
      { id: "designate", name: "DNS", version: "0.9.0", description: "", service_types: ["dns"] },
    ],
  }));
};
