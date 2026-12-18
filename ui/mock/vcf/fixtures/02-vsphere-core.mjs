// vSphere Automation REST lists of each vCenter (/api/platform/vsphere/<vc>/vcenter/...).
import { inv } from "../data.mjs";

const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o[k] !== undefined).map((k) => [k, o[k]]));

/** vCenter's `?names=a&names=b`, `?clusters=…`, `?hosts=…`, `?vms=…` style filters. */
function filtered(rows, query, map) {
  let out = rows;
  for (const [param, field] of Object.entries(map)) {
    const want = query.getAll(param).concat(query.getAll(`filter.${param}`)).flatMap((v) => v.split(","));
    if (want.length) out = out.filter((x) => want.includes(x[field]));
  }
  return out;
}

export default (r, { fail }) => {
  const at = (vc) => inv[vc] ?? null;
  r.get("/platform/vsphere/:vc/vcenter/vm", ({ params, query }) => {
    const i = at(params.vc);
    if (!i) return fail(404, "unknown vCenter");
    const hostsOfCluster = (c) => i.hosts.filter((h) => h.cluster === c).map((h) => h.host);
    let rows = filtered(i.vms, query, { names: "name", vms: "vm", hosts: "host", folders: "folder", power_states: "power_state" });
    const cl = query.getAll("clusters");
    if (cl.length) rows = rows.filter((v) => cl.some((c) => hostsOfCluster(c).includes(v.host)));
    return rows.map((v) => pick(v, ["vm", "name", "power_state", "cpu_count", "memory_size_MiB"]));
  });
  r.get("/platform/vsphere/:vc/vcenter/host", ({ params, query }) => {
    const i = at(params.vc);
    let rows = filtered(i.hosts, query, { names: "name", hosts: "host", clusters: "cluster", connection_states: "connection_state" });
    return rows.map((h) => pick(h, ["host", "name", "connection_state", "power_state"]));
  });
  r.get("/platform/vsphere/:vc/vcenter/cluster", ({ params, query }) => filtered(at(params.vc).clusters, query, { names: "name", clusters: "cluster" }));
  r.get("/platform/vsphere/:vc/vcenter/datacenter", ({ params }) => at(params.vc).datacenters);
  r.get("/platform/vsphere/:vc/vcenter/datastore", ({ params, query }) => filtered(at(params.vc).datastores, query, { names: "name", datastores: "datastore", types: "type" }));
  r.get("/platform/vsphere/:vc/vcenter/datastore/:id", ({ params }) => {
    const d = at(params.vc).datastores.find((x) => x.datastore === params.id);
    return d ? { name: d.name, type: d.type, accessible: true, free_space: d.free_space, multiple_host_access: true, thin_provisioning_supported: true } : fail(404, "not found");
  });
  r.get("/platform/vsphere/:vc/vcenter/network", ({ params, query }) => filtered(at(params.vc).networks, query, { names: "name", networks: "network", types: "type" }));
};
