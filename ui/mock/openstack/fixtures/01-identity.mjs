// Keystone: the user's own account (profile, catalog, CLI, credentials) and the admin pages
// (domains, projects, users, groups, roles, assignments, catalog, regions, federation).
import {
  appCredentials, assignments, authUrl, cloud, currentProject, domainRef, domains, ec2Credentials, endpoints, groupMembers, groups, identityProviders,
  idpProtocols, isAdmin, ksid, ksRegions, mappings, me, projects, roles, serviceProviders, services, state, users,
} from "../data.mjs";
import { crud, fail, notFound, created } from "../rest.mjs";

let n = 0;
const newKsId = (kind) => ksid(`new:${kind}:${Date.now()}:${++n}`);
const named = (x, kind) => (x ? { id: x.id, name: x.name, ...(kind !== "role" || x.domain_id ? { domain: domainRef(x.domain_id) } : {}) } : null);

/** Keystone's role_assignments for these records (`names`: include_names). */
function format(a, names, via) {
  const role = roles.find((r) => r.id === a.role);
  const out = { role: names ? { id: role.id, name: role.name } : { id: a.role }, scope: {}, links: { assignment: `${authUrl}/assignments` } };
  if (a.user) out.user = names ? named(users.find((u) => u.id === a.user)) : { id: a.user };
  if (a.group) out.group = names ? named(groups.find((g) => g.id === a.group)) : { id: a.group };
  if (a.project) out.scope.project = names ? named(projects.find((p) => p.id === a.project)) : { id: a.project };
  if (a.domain) out.scope.domain = names ? domainRef(a.domain) : { id: a.domain };
  if (a.system) out.scope.system = { all: true };
  if (via) out.links.membership = `${authUrl}/groups/${via}/users/${a.user}`;
  return out;
}
function query(q) {
  const effective = q.has("effective");
  let rows = assignments.map((a) => ({ a, via: null }));
  if (effective) {
    rows = rows.flatMap(({ a }) => (a.group ? (groupMembers[a.group] ?? []).map((u) => ({ a: { ...a, group: undefined, user: u }, via: a.group })) : [{ a, via: null }]));
  }
  const eq = (k, f) => {
    const v = q.get(k);
    if (v) rows = rows.filter(({ a }) => f(a) === v);
  };
  eq("user.id", (a) => a.user);
  eq("group.id", (a) => a.group);
  eq("role.id", (a) => a.role);
  eq("scope.project.id", (a) => a.project);
  eq("scope.domain.id", (a) => a.domain);
  if (q.has("scope.system")) rows = rows.filter(({ a }) => a.system);
  return { role_assignments: rows.map(({ a, via }) => format(a, q.get("include_names") === "true" || q.get("include_names") === "1", via)), links: {} };
}
const byQ = (rows, q) => {
  const term = (q.get("q") ?? "").trim().toLowerCase();
  const dom = q.get("domain_id");
  return rows.filter((x) => (!term || x.name.toLowerCase().includes(term)) && (!dom || x.domain_id === dom));
};
const catalog = () =>
  services.map((s) => ({ id: s.id, type: s.type, name: s.name, endpoints: endpoints.filter((e) => e.service_id === s.id).map((e) => ({ id: e.id, interface: e.interface, region_id: e.region_id, region: e.region, url: e.url.replace("$(project_id)s", state.project) })) }))
    .filter((s) => s.endpoints.length);
const toggle = (list, key, rec, on) => {
  const i = list.findIndex((a) => Object.entries(rec).every(([k, v]) => a[k] === v));
  if (on && i < 0) list.push(rec);
  if (!on && i >= 0) list.splice(i, 1);
  return undefined;
};

export default (r) => {
  // ------------------------------------------------------------------ the signed-in user
  r.get("/identity/me", () => ({ user: { ...me(), links: {} } }));
  r.get("/identity/catalog", () => ({ catalog: catalog() }));
  r.get("/identity/cli", () => {
    const p = currentProject();
    return {
      cloud_id: cloud.id, cloud_name: cloud.name, auth_url: authUrl, region: state.region, interface: "public", user_name: me().name, user_domain_name: domainRef(me().domain_id)?.name ?? null,
      project_id: p.id, project_name: p.name, project_domain_id: p.domain_id, project_domain_name: domainRef(p.domain_id)?.name ?? null,
    };
  });
  r.post("/identity/password", ({ body }) => (body?.original_password === "wrong" ? fail(401, "Invalid password") : undefined));
  r.get("/identity/application-credentials", () => ({ application_credentials: appCredentials.filter((c) => c.user_id === me().id) }));
  r.post("/identity/application-credentials", ({ body }) => {
    const c = {
      id: newKsId("appcred"), name: body.name, description: body.description ?? null, user_id: me().id, project_id: state.project, expires_at: body.expires_at ?? null,
      unrestricted: !!body.unrestricted, access_rules: [], roles: (body.roles?.length ? body.roles : ["member"]).map((x) => roles.find((r) => r.id === x || r.name === x)).filter(Boolean).map((x) => ({ id: x.id, name: x.name })),
    };
    appCredentials.push(c);
    return created({ application_credential: { ...c, secret: "mock-secret-" + c.id.slice(0, 12) } });
  });
  const delCred = ({ params }) => {
    const i = appCredentials.findIndex((c) => c.id === params.id);
    if (i < 0) return notFound("Application credential", params.id);
    appCredentials.splice(i, 1);
  };
  r.del("/identity/application-credentials/:id", delCred);
  r.get("/identity/ec2-credentials", () => ({ credentials: ec2Credentials.filter((c) => c.user_id === me().id) }));
  r.post("/identity/ec2-credentials", () => {
    const c = { access: newKsId("ec2a"), secret: newKsId("ec2s"), tenant_id: state.project, user_id: me().id, trust_id: null };
    ec2Credentials.push(c);
    return created({ credential: c });
  });
  r.del("/identity/ec2-credentials/:access", ({ params }) => {
    const i = ec2Credentials.findIndex((c) => c.access === params.access);
    if (i < 0) return notFound("Credential", params.access);
    ec2Credentials.splice(i, 1);
  });

  // ------------------------------------------------------------------ admin (typed routes)
  const A = "/identity/admin";
  const adminOnly = (h) => (ctx) => (isAdmin() ? h(ctx) : fail(403, "You are not authorized to perform the requested action: identity:list_users."));
  r.get(`${A}/domains`, adminOnly(() => ({ domains })));
  r.get(`${A}/users`, adminOnly(({ query: q }) => ({ users: byQ(users, q), truncated: false })));
  r.post(`${A}/users`, adminOnly(({ body }) => {
    const u = { id: newKsId("user"), domain_id: "default", enabled: true, password_expires_at: null, options: {}, ...body, password: undefined };
    users.push(u);
    return created({ user: u });
  }));
  r.get(`${A}/users/:id`, adminOnly(({ params }) => {
    const u = users.find((x) => x.id === params.id);
    return u ? { user: u } : notFound("User", params.id);
  }));
  r.patch(`${A}/users/:id`, adminOnly(({ params, body }) => {
    const u = users.find((x) => x.id === params.id);
    if (!u) return notFound("User", params.id);
    Object.assign(u, body, { password: undefined });
    return { user: u };
  }));
  r.del(`${A}/users/:id`, adminOnly(({ params }) => {
    const i = users.findIndex((x) => x.id === params.id);
    if (i < 0) return notFound("User", params.id);
    users.splice(i, 1);
  }));
  r.get(`${A}/users/:id/assignments`, adminOnly(({ params }) => query(new URLSearchParams({ "user.id": params.id, include_names: "true" }))));
  r.get(`${A}/users/:id/application-credentials`, adminOnly(({ params }) => ({ application_credentials: appCredentials.filter((c) => c.user_id === params.id) })));
  r.del(`${A}/users/:uid/application-credentials/:id`, adminOnly(delCred));
  r.get(`${A}/projects`, adminOnly(({ query: q }) => ({ projects: byQ(projects, q), truncated: false })));
  r.post(`${A}/projects`, adminOnly(({ body }) => {
    const p = { id: newKsId("project"), domain_id: "default", enabled: true, is_domain: false, tags: [], options: {}, description: "", ...body };
    p.parent_id = p.parent_id ?? p.domain_id;
    projects.push(p);
    return created({ project: p });
  }));
  r.get(`${A}/projects/:id`, adminOnly(({ params }) => {
    const p = projects.find((x) => x.id === params.id);
    return p ? { project: p } : notFound("Project", params.id);
  }));
  r.patch(`${A}/projects/:id`, adminOnly(({ params, body }) => {
    const p = projects.find((x) => x.id === params.id);
    if (!p) return notFound("Project", params.id);
    Object.assign(p, body);
    return { project: p };
  }));
  r.del(`${A}/projects/:id`, adminOnly(({ params }) => {
    const i = projects.findIndex((x) => x.id === params.id);
    if (i < 0) return notFound("Project", params.id);
    if (projects[i].enabled) return fail(403, "Cannot delete an enabled project: disable it first.");
    projects.splice(i, 1);
  }));
  r.get(`${A}/projects/:id/assignments`, adminOnly(({ params }) => query(new URLSearchParams({ "scope.project.id": params.id, include_names: "true" }))));
  r.put(`${A}/projects/:pid/users/:uid/roles/:rid`, adminOnly(({ params: p }) => toggle(assignments, null, { role: p.rid, user: p.uid, project: p.pid }, true)));
  r.del(`${A}/projects/:pid/users/:uid/roles/:rid`, adminOnly(({ params: p }) => toggle(assignments, null, { role: p.rid, user: p.uid, project: p.pid }, false)));
  r.get(`${A}/roles`, adminOnly(() => ({ roles })));
  r.post(`${A}/roles`, adminOnly(({ body }) => {
    const x = { id: newKsId("role"), description: null, domain_id: null, options: {}, ...body };
    roles.push(x);
    return created({ role: x });
  }));
  r.patch(`${A}/roles/:id`, adminOnly(({ params, body }) => {
    const x = roles.find((y) => y.id === params.id);
    if (!x) return notFound("Role", params.id);
    Object.assign(x, body);
    return { role: x };
  }));
  r.del(`${A}/roles/:id`, adminOnly(({ params }) => {
    const i = roles.findIndex((y) => y.id === params.id);
    if (i < 0) return notFound("Role", params.id);
    roles.splice(i, 1);
  }));
  r.get(`${A}/catalog`, adminOnly(() => ({ services, endpoints, regions: ksRegions })));

  // ------------------------------------------------------------------ Keystone passthrough
  const K = "/os/identity";
  r.get(`${K}/role_assignments`, ({ query: q }) => query(q));
  crud(r, `${K}/domains`, { items: domains, key: "domains", one: "domain", scope: "none", make: (b) => ({ id: newKsId("domain"), enabled: true, description: "", ...b }) });
  crud(r, `${K}/groups`, { items: groups, key: "groups", one: "group", scope: "none", make: (b) => ({ id: newKsId("group"), domain_id: "default", description: "", ...b }) });
  r.get(`${K}/groups/:id/users`, ({ params }) => ({ users: users.filter((u) => (groupMembers[params.id] ?? []).includes(u.id)) }));
  r.put(`${K}/groups/:id/users/:uid`, ({ params }) => {
    (groupMembers[params.id] ??= []).includes(params.uid) || groupMembers[params.id].push(params.uid);
  });
  r.del(`${K}/groups/:id/users/:uid`, ({ params }) => {
    groupMembers[params.id] = (groupMembers[params.id] ?? []).filter((u) => u !== params.uid);
  });
  r.get(`${K}/users/:id/groups`, ({ params }) => ({ groups: groups.filter((g) => (groupMembers[g.id] ?? []).includes(params.id)) }));
  r.get(`${K}/users/:id/projects`, ({ params }) => ({ projects: projects.filter((p) => assignments.some((a) => a.user === params.id && a.project === p.id)) }));
  crud(r, `${K}/regions`, { items: ksRegions, key: "regions", one: "region", scope: "none", make: (b) => ({ id: b.id ?? newKsId("region"), description: "", parent_region_id: null, ...b }) });
  crud(r, `${K}/roles`, { items: roles, key: "roles", one: "role", scope: "none" });
  crud(r, `${K}/users`, { items: users, key: "users", one: "user", scope: "none" });
  crud(r, `${K}/projects`, { items: projects, key: "projects", one: "project", scope: "none" });
  r.get(`${K}/services`, () => ({ services }));
  r.get(`${K}/endpoints`, () => ({ endpoints }));
  for (const [kind, scopeKey] of [["projects", "project"], ["domains", "domain"]]) {
    for (const actor of ["users", "groups"]) {
      const who = actor === "users" ? "user" : "group";
      r.get(`${K}/${kind}/:sid/${actor}/:aid/roles`, ({ params: p }) => ({ roles: roles.filter((x) => assignments.some((a) => a.role === x.id && a[who] === p.aid && a[scopeKey] === p.sid)) }));
      r.put(`${K}/${kind}/:sid/${actor}/:aid/roles/:rid`, ({ params: p }) => toggle(assignments, null, { role: p.rid, [who]: p.aid, [scopeKey]: p.sid }, true));
      r.del(`${K}/${kind}/:sid/${actor}/:aid/roles/:rid`, ({ params: p }) => toggle(assignments, null, { role: p.rid, [who]: p.aid, [scopeKey]: p.sid }, false));
    }
  }
  for (const actor of ["users", "groups"]) {
    const who = actor === "users" ? "user" : "group";
    r.get(`${K}/system/${actor}/:aid/roles`, ({ params: p }) => ({ roles: roles.filter((x) => assignments.some((a) => a.role === x.id && a[who] === p.aid && a.system)) }));
    r.put(`${K}/system/${actor}/:aid/roles/:rid`, ({ params: p }) => toggle(assignments, null, { role: p.rid, [who]: p.aid, system: "all" }, true));
    r.del(`${K}/system/${actor}/:aid/roles/:rid`, ({ params: p }) => toggle(assignments, null, { role: p.rid, [who]: p.aid, system: "all" }, false));
  }

  // Federation
  const F = `${K}/OS-FEDERATION`;
  const upsert = (list, key) => ({ params, body }) => {
    const b = body?.[key] ?? {};
    const i = list.findIndex((x) => x.id === params.id);
    const x = { ...(i >= 0 ? list[i] : {}), ...b, id: params.id };
    if (i >= 0) list[i] = x;
    else list.push(x);
    return created({ [key]: x });
  };
  const patchOne = (list, key, what) => ({ params, body }) => {
    const x = list.find((y) => y.id === params.id);
    if (!x) return notFound(what, params.id);
    Object.assign(x, body?.[key] ?? {});
    return { [key]: x };
  };
  const delOne = (list, what) => ({ params }) => {
    const i = list.findIndex((y) => y.id === params.id);
    if (i < 0) return notFound(what, params.id);
    list.splice(i, 1);
  };
  for (const [path, list, key, what] of [
    ["identity_providers", identityProviders, "identity_provider", "Identity provider"],
    ["mappings", mappings, "mapping", "Mapping"],
    ["service_providers", serviceProviders, "service_provider", "Service provider"],
  ]) {
    r.get(`${F}/${path}`, () => ({ [path]: list }));
    r.get(`${F}/${path}/:id`, ({ params }) => {
      const x = list.find((y) => y.id === params.id);
      return x ? { [key]: x } : notFound(what, params.id);
    });
    r.put(`${F}/${path}/:id`, upsert(list, key));
    r.patch(`${F}/${path}/:id`, patchOne(list, key, what));
    r.del(`${F}/${path}/:id`, delOne(list, what));
  }
  r.get(`${F}/identity_providers/:id/protocols`, ({ params }) => ({ protocols: idpProtocols[params.id] ?? [] }));
  r.put(`${F}/identity_providers/:id/protocols/:pid`, ({ params, body }) => {
    const list = (idpProtocols[params.id] ??= []);
    const x = { id: params.pid, ...(body?.protocol ?? {}) };
    const i = list.findIndex((y) => y.id === params.pid);
    if (i >= 0) list[i] = x;
    else list.push(x);
    return created({ protocol: x });
  });
  r.del(`${F}/identity_providers/:id/protocols/:pid`, ({ params }) => {
    idpProtocols[params.id] = (idpProtocols[params.id] ?? []).filter((y) => y.id !== params.pid);
  });
};
