// Helpers shared by the fixtures: OpenStack-style lists (project scope, filters, paging) and
// CRUD routes over the arrays of data.mjs.
import { isAdmin, state, uuid } from "./data.mjs";

let seq = 0;
/** A fresh id for something created through the mock. */
export const newId = (kind = "x") => uuid(`new:${kind}:${Date.now()}:${++seq}`);

/** Rassvet's error shape (what the gateway turns OpenStack errors into). */
export const fail = (status, message) => ({ __status: status, body: { error: { message, code: status } } });
export const notFound = (what, id) => fail(404, `${what} ${id} could not be found.`);
export const accepted = (body) => ({ __status: 202, body });
export const created = (body) => ({ __status: 201, body });

/** The project an item belongs to, whatever the service calls it. */
export const ownerOf = (x) =>
  x.project_id ?? x.tenant_id ?? x["os-vol-tenant-attr:tenant_id"] ?? x["os-backup-project-attr:project_id"] ?? x["os-extended-snapshot-attributes:project_id"] ?? x.project ?? x.owner;

const truthy = (v) => v != null && ["1", "true", "yes"].includes(String(v).toLowerCase());
export const allProjects = (query) => isAdmin() && ["all_tenants", "all_projects"].some((k) => truthy(query.get(k)));

/**
 * What a list shows before filters. `nova` (also Cinder, Octavia, Magnum…): the current project,
 * or every project for an admin with all_tenants / all_projects. `neutron`: an admin sees
 * everything; others their own plus shared and external resources.
 */
export function scope(items, query, kind = "nova") {
  if (kind === "none") return items;
  if (kind === "neutron") {
    if (isAdmin()) return items;
    return items.filter((x) => ownerOf(x) === state.project || x.shared === true || x["router:external"] === true || ownerOf(x) === "");
  }
  if (allProjects(query)) return items;
  return items.filter((x) => ownerOf(x) === state.project);
}

const SKIP = new Set([
  "all_pages", "limit", "marker", "sort_key", "sort_dir", "sort", "fields", "all_tenants", "all_projects", "detailed", "with_count", "page_reverse",
  "offset", "include_names", "effective", "with_servers", "changes-since", "deleted", "is_public", "detail", "show_count", "global_project",
]);
const get = (o, path) => path.split(".").reduce((a, k) => (a == null ? undefined : a[k]), o);

/** Equality filters on the fields the items have (`name` can be a regex, as in Nova). */
export function filter(items, query, { regexName = false, aliases = {} } = {}) {
  const keys = [...new Set([...query.keys()])].filter((k) => !SKIP.has(k));
  let out = items;
  for (const k of keys) {
    const values = query.getAll(k).flatMap((v) => v.split(",")).map((v) => v.toLowerCase());
    if (!values.length || values.every((v) => v === "")) continue;
    if (k === "name" && regexName) {
      let re;
      try {
        re = new RegExp(query.get(k), "i");
      } catch {
        re = { test: (s) => s.toLowerCase().includes(query.get(k).toLowerCase()) };
      }
      out = out.filter((x) => re.test(x.name ?? ""));
      continue;
    }
    const field = aliases[k] ?? k;
    const read = (x) => (field === "project_id" || field === "tenant_id" ? ownerOf(x) : get(x, field));
    if (!out.some((x) => read(x) !== undefined)) continue; // a filter this list doesn't know: ignored
    out = out.filter((x) => {
      const v = read(x);
      if (Array.isArray(v)) return v.some((e) => values.includes(String(e?.id ?? e).toLowerCase()));
      return values.includes(String(v ?? "").toLowerCase());
    });
  }
  return out;
}

/** sort_key / sort_dir, marker and limit (a page), unless all_pages asks for everything. */
export function page(items, query, idOf = (x) => x.id) {
  let out = items;
  const sk = query.get("sort_key") ?? query.get("sort")?.split(":")[0];
  if (sk) {
    const dir = (query.get("sort_dir") ?? query.get("sort")?.split(":")[1] ?? "asc") === "desc" ? -1 : 1;
    out = [...out].sort((a, b) => (String(get(a, sk) ?? "") < String(get(b, sk) ?? "") ? -dir : String(get(a, sk) ?? "") > String(get(b, sk) ?? "") ? dir : 0));
  }
  const marker = query.get("marker");
  if (marker) out = out.slice(out.findIndex((x) => idOf(x) === marker) + 1);
  const limit = Number(query.get("limit") || 0);
  if (limit && !truthy(query.get("all_pages"))) out = out.slice(0, limit);
  return out;
}

/** scope + filter + page in one go. */
export const list = (items, query, opts = {}) => page(filter(scope(items, query, opts.scope ?? "nova"), query, opts), query, opts.idOf);

/**
 * GET/POST `base`, GET/PUT/PATCH/DELETE `base/:id` (and GET `base/detail` with `detail`) over
 * `items`. Responses wrap in `key` (list) and `one` (single item), as OpenStack does.
 */
export function crud(r, base, { items, key, one, scope: sc = "nova", detail = false, idOf = (x) => x.id, make, update, remove, what = one, regexName = false, extra = {}, created: createdStatus = 201 }) {
  const lister = ({ query }) => ({ [key]: list(typeof items === "function" ? items() : items, query, { scope: sc, idOf, regexName }), ...(typeof extra === "function" ? extra() : extra) });
  const arr = () => (typeof items === "function" ? items() : items);
  const find = (id) => arr().find((x) => String(idOf(x)) === id);
  r.get(base, lister);
  if (detail) r.get(`${base}/detail`, lister);
  r.get(`${base}/:id`, ({ params }) => {
    const x = find(params.id);
    return x ? { [one]: x } : notFound(what, params.id);
  });
  r.post(base, (ctx) => {
    const body = ctx.body?.[one] ?? ctx.body ?? {};
    const x = make ? make(body, ctx) : { id: newId(one), project_id: state.project, tenant_id: state.project, created_at: new Date().toISOString(), ...body };
    if (x?.__status) return x;
    arr().push(x);
    return { __status: createdStatus, body: { [one]: x } };
  });
  const patch = (ctx) => {
    const x = find(ctx.params.id);
    if (!x) return notFound(what, ctx.params.id);
    const body = ctx.body?.[one] ?? ctx.body ?? {};
    if (update) update(x, body, ctx);
    else Object.assign(x, body, { updated_at: new Date().toISOString() });
    return { [one]: x };
  };
  r.put(`${base}/:id`, patch);
  r.patch(`${base}/:id`, patch);
  r.del(`${base}/:id`, (ctx) => {
    const i = arr().findIndex((x) => String(idOf(x)) === ctx.params.id);
    if (i < 0) return notFound(what, ctx.params.id);
    if (remove) {
      const out = remove(arr()[i], ctx);
      if (out?.__status) return out;
    }
    arr().splice(i, 1);
    return undefined;
  });
  return { find, arr };
}
