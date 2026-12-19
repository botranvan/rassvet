// Cinder: volumes, snapshots, backups, groups, transfers, limits/quotas, and the admin pages
// (types, encryption, QoS specs, group types, services, pools, manageable volumes).
import {
  backups, controllers, groupSnapshots, groupTypes, I, images, isAdmin, isoMicro, me, P, projects, qosSpecs, snapshots, state, transfers, uuid,
  volumeGroups, volumes, volumeTypeAccess, volumeTypeEncryption, volumeTypes,
} from "../data.mjs";
import { accepted, created, crud, fail, filter, newId, notFound, page, scope } from "../rest.mjs";

const V = "/os/volume";
const owner = (x) => x["os-vol-tenant-attr:tenant_id"] ?? x["os-extended-snapshot-attributes:project_id"] ?? x["os-backup-project-attr:project_id"] ?? x.project_id;

/** Cinder lists: project scope (all_tenants for admins), equality and `name~` filters, sort/marker/limit. */
function cinderList(items, q, opts = {}) {
  let rows = scope(items, q);
  for (const [k, v] of q) {
    if (k.endsWith("~") && v) rows = rows.filter((x) => String(x[k.slice(0, -1)] ?? "").toLowerCase().includes(v.toLowerCase()));
  }
  rows = filter(rows, q, opts);
  return page(rows, q);
}
const compact = (x) => ({ id: x.id, name: x.name, links: [] });
const byId = (list, id) => list.find((x) => x.id === id);

function volumeAction(v, body) {
  const [action, arg] = Object.entries(body ?? {})[0] ?? [];
  switch (action) {
    case "os-extend": {
      const size = Number(arg?.new_size);
      if (!(size > v.size)) return fail(400, `New size for extend must be greater than current size. (current: ${v.size}, extended: ${size}).`);
      v.size = size;
      v.status = v.attachments.length ? "in-use" : "available";
      break;
    }
    case "os-reset_status": Object.assign(v, arg?.status ? { status: arg.status } : {}, arg?.attach_status ? {} : {}, arg?.migration_status ? { migration_status: arg.migration_status } : {}); break;
    case "os-set_bootable": v.bootable = String(!!arg?.bootable); break;
    case "os-update_readonly_flag": v.metadata = { ...v.metadata, readonly: String(!!arg?.readonly) }; break;
    case "os-retype": {
      const t = volumeTypes.find((x) => x.id === arg?.new_type || x.name === arg?.new_type);
      if (!t) return fail(404, `Volume type ${arg?.new_type} could not be found.`);
      Object.assign(v, { volume_type: t.name, volume_type_id: t.id });
      break;
    }
    case "os-volume_upload_image": {
      const id = newId("image");
      images.push({ ...I["ubuntu-24.04"], id, name: arg?.image_name ?? `${v.name}-image`, visibility: arg?.visibility ?? "private", owner: owner(v), status: "queued", size: null, created_at: isoMicro(0), updated_at: isoMicro(0), protected: !!arg?.protected, tags: [], description: null });
      return accepted({ "os-volume_upload_image": { id: v.id, updated_at: isoMicro(0), status: "uploading", display_description: v.description, size: v.size, volume_type: v.volume_type, image_id: id, container_format: arg?.container_format ?? "bare", disk_format: arg?.disk_format ?? "raw", image_name: arg?.image_name } });
    }
    case "os-force_detach": case "os-detach": v.attachments = []; v.status = "available"; break;
    case "os-migrate_volume": v.migration_status = "success"; v["os-vol-host-attr:host"] = arg?.host ?? v["os-vol-host-attr:host"]; break;
    case "os-unmanage": volumes.splice(volumes.indexOf(v), 1); break;
    case "os-force_delete": volumes.splice(volumes.indexOf(v), 1); break;
    case "revert": break;
    case "os-set_image_metadata": v.volume_image_metadata = { ...(v.volume_image_metadata ?? {}), ...(arg?.metadata ?? {}) }; return { metadata: v.volume_image_metadata };
    case "os-unset_image_metadata": if (v.volume_image_metadata) delete v.volume_image_metadata[arg?.key]; break;
    case "os-show_image_metadata": return { metadata: v.volume_image_metadata ?? {} };
    case "os-reimage": break;
    default: return fail(400, `mock: volume action ${action} is not supported`);
  }
  return accepted(undefined);
}

export const cinderQuotas = {};
const defaultQuota = { volumes: 50, gigabytes: 5000, snapshots: 50, backups: 20, backup_gigabytes: 5000, groups: 10, per_volume_gigabytes: -1, ...Object.fromEntries(volumeTypes.flatMap((t) => [[`volumes_${t.name}`, -1], [`gigabytes_${t.name}`, -1], [`snapshots_${t.name}`, -1]])) };
const quotaOf = (pid) => (cinderQuotas[pid] ??= { ...defaultQuota, ...(pid === P["web-platform"] ? { gigabytes: 10000 } : {}) });
const usageOf = (pid) => {
  const vs = volumes.filter((v) => owner(v) === pid);
  const ss = snapshots.filter((s) => owner(s) === pid);
  const bs = backups.filter((b) => owner(b) === pid);
  const out = { volumes: vs.length, gigabytes: vs.reduce((a, v) => a + v.size, 0) + ss.reduce((a, s) => a + s.size, 0), snapshots: ss.length, backups: bs.length, backup_gigabytes: bs.reduce((a, b) => a + b.size, 0), groups: volumeGroups.filter((g) => g.project_id === pid).length, per_volume_gigabytes: 0 };
  for (const t of volumeTypes) {
    out[`volumes_${t.name}`] = vs.filter((v) => v.volume_type === t.name).length;
    out[`gigabytes_${t.name}`] = vs.filter((v) => v.volume_type === t.name).reduce((a, v) => a + v.size, 0);
    out[`snapshots_${t.name}`] = ss.filter((s) => volumes.find((v) => v.id === s.volume_id)?.volume_type === t.name).length;
  }
  return out;
};

const cinderServices = [
  ...controllers.map((h) => ({ binary: "cinder-scheduler", host: h, zone: "nova" })),
  ...controllers.map((h) => ({ binary: "cinder-backup", host: h, zone: "nova" })),
  { binary: "cinder-volume", host: "hn-ctl-01@ceph-ssd", zone: "nova" },
  { binary: "cinder-volume", host: "hn-ctl-02@ceph-hdd", zone: "nova" },
  { binary: "cinder-volume", host: "hn-ctl-03@netapp", zone: "nova", status: "disabled", disabled_reason: "Legacy backend: no new volumes" },
  { binary: "cinder-volume", host: "hn-ctl-03@lvm-test", zone: "nova", state: "down" },
].map((s) => ({ status: "enabled", state: "up", updated_at: isoMicro(s.state === "down" ? 600 : 0.2), disabled_reason: null, cluster: null, replication_status: s.binary === "cinder-volume" ? "disabled" : undefined, frozen: false, active_backend_id: null, backend_state: s.binary === "cinder-volume" ? (s.state === "down" ? "down" : "up") : undefined, ...s }));

const pools = [
  { name: "hn-ctl-01@ceph-ssd#ceph-ssd", capabilities: { volume_backend_name: "ceph-ssd", vendor_name: "Open Source", driver_version: "1.3.0", storage_protocol: "ceph", total_capacity_gb: 61440, free_capacity_gb: 38211.4, allocated_capacity_gb: 2240, provisioned_capacity_gb: 2240, max_over_subscription_ratio: "20.0", reserved_percentage: 0, thin_provisioning_support: true, thick_provisioning_support: false, multiattach: true, timestamp: isoMicro(0.5), location_info: "ceph:/etc/ceph/ceph.conf:a7f1:cinder:volumes-ssd", backend_state: "up", replication_enabled: false } },
  { name: "hn-ctl-02@ceph-hdd#ceph-hdd", capabilities: { volume_backend_name: "ceph-hdd", vendor_name: "Open Source", driver_version: "1.3.0", storage_protocol: "ceph", total_capacity_gb: 409600, free_capacity_gb: 301722.9, allocated_capacity_gb: 4720, provisioned_capacity_gb: 4720, max_over_subscription_ratio: "20.0", reserved_percentage: 5, thin_provisioning_support: true, thick_provisioning_support: false, multiattach: true, timestamp: isoMicro(0.5), backend_state: "up" } },
  { name: "hn-ctl-03@netapp#vol_gold", capabilities: { volume_backend_name: "netapp", vendor_name: "NetApp", driver_version: "3.0.0", storage_protocol: "nfs", total_capacity_gb: 20480, free_capacity_gb: 1180.5, allocated_capacity_gb: 18900, provisioned_capacity_gb: 19650, max_over_subscription_ratio: "1.0", reserved_percentage: 5, thin_provisioning_support: false, thick_provisioning_support: true, timestamp: isoMicro(0.5), netapp_raid_type: "raid_dp", netapp_disk_type: "SSD", backend_state: "up" } },
];
const manageable = [
  { reference: { "source-name": "volume-legacy-erp-archive" }, size: 300, safe_to_manage: true, reason_not_safe: null, cinder_id: null, extra_info: null },
  { reference: { "source-name": "volume-old-jenkins-home" }, size: 80, safe_to_manage: true, reason_not_safe: null, cinder_id: null, extra_info: null },
  { reference: { "source-name": `volume-${uuid("volume:x")}` }, size: 40, safe_to_manage: false, reason_not_safe: "already managed", cinder_id: uuid("volume:x"), extra_info: null },
];

// Cinder hides most of a transfer from other projects; keep the auth keys here.
const authKeys = { [transfers[0].id]: "9c1f0e2d7b3a5c4e" };

export default (r) => {
  // ------------------------------------------------------------------ volumes
  r.get(`${V}/volumes/detail`, ({ query: q }) => ({ volumes: cinderList(volumes, q), count: scope(volumes, q).length }));
  r.get(`${V}/volumes`, ({ query: q }) => ({ volumes: cinderList(volumes, q).map(compact) }));
  r.get(`${V}/volumes/summary`, ({ query: q }) => {
    const vs = scope(volumes, q);
    return { "volume-summary": { total_size: vs.reduce((a, v) => a + v.size, 0), total_count: vs.length, metadata: {} } };
  });
  r.post(`${V}/volumes`, ({ body }) => {
    const b = body?.volume ?? {};
    const t = volumeTypes.find((x) => x.id === b.volume_type || x.name === b.volume_type) ?? volumeTypes[0];
    const src = b.snapshot_id ? byId(snapshots, b.snapshot_id) : b.source_volid ? byId(volumes, b.source_volid) : null;
    const img = b.imageRef ? images.find((i) => i.id === b.imageRef) : null;
    const v = {
      ...volumes.find((x) => x.status === "available"), id: newId("volume"), name: b.name ?? "", description: b.description ?? null, size: Number(b.size ?? src?.size ?? 1), status: "creating", volume_type: t.name, volume_type_id: t.id,
      bootable: img ? "true" : "false", attachments: [], availability_zone: b.availability_zone ?? "nova", snapshot_id: b.snapshot_id ?? null, source_volid: b.source_volid ?? null, multiattach: !!t.extra_specs?.multiattach, encrypted: !!volumeTypeEncryption[t.id],
      metadata: b.metadata ?? {}, group_id: b.group_id ?? null, "os-vol-tenant-attr:tenant_id": state.project, user_id: me().id, created_at: isoMicro(0), updated_at: isoMicro(0), volume_image_metadata: img ? { image_id: img.id, image_name: img.name } : undefined,
    };
    volumes.push(v);
    setTimeout(() => (v.status = "available"), 4000);
    return accepted({ volume: v });
  });
  r.get(`${V}/volumes/:id`, ({ params }) => (byId(volumes, params.id) ? { volume: byId(volumes, params.id) } : notFound("Volume", params.id)));
  r.put(`${V}/volumes/:id`, ({ params, body }) => {
    const v = byId(volumes, params.id);
    if (!v) return notFound("Volume", params.id);
    for (const k of ["name", "description", "metadata"]) if (body?.volume?.[k] !== undefined) v[k] = body.volume[k];
    v.updated_at = isoMicro(0);
    return { volume: v };
  });
  r.del(`${V}/volumes/:id`, ({ params, query: q }) => {
    const v = byId(volumes, params.id);
    if (!v) return notFound("Volume", params.id);
    if (v.attachments.length) return fail(400, "Invalid volume: Volume status must be available or error or error_restoring or error_extending or error_managing and must not be migrating, attached, belong to a group, have snapshots, awaiting a transfer, or be disassociated from snapshots after volume transfer.");
    const snaps = snapshots.filter((s) => s.volume_id === v.id);
    if (snaps.length && q.get("cascade") !== "true") return fail(400, `Invalid volume: Volume ${v.id} still has ${snaps.length} dependent snapshots.`);
    for (const s of snaps) snapshots.splice(snapshots.indexOf(s), 1);
    volumes.splice(volumes.indexOf(v), 1);
    return accepted(undefined);
  });
  r.post(`${V}/volumes/:id/action`, ({ params, body }) => {
    const v = byId(volumes, params.id);
    return v ? volumeAction(v, body) : notFound("Volume", params.id);
  });
  r.get(`${V}/volumes/:id/metadata`, ({ params }) => ({ metadata: byId(volumes, params.id)?.metadata ?? {} }));
  r.put(`${V}/volumes/:id/metadata`, ({ params, body }) => {
    const v = byId(volumes, params.id);
    if (!v) return notFound("Volume", params.id);
    v.metadata = body?.metadata ?? {};
    return { metadata: v.metadata };
  });

  // ------------------------------------------------------------------ snapshots
  r.get(`${V}/snapshots/detail`, ({ query: q }) => ({ snapshots: cinderList(snapshots, q) }));
  r.get(`${V}/snapshots`, ({ query: q }) => ({ snapshots: cinderList(snapshots, q).map(compact) }));
  r.post(`${V}/snapshots`, ({ body }) => {
    const b = body?.snapshot ?? {};
    const v = byId(volumes, b.volume_id);
    if (!v) return notFound("Volume", b.volume_id);
    if (v.attachments.length && !b.force) return fail(400, "Invalid volume: Volume is in-use; use force to snapshot an attached volume.");
    const s = { ...snapshots[0], id: newId("snapshot"), name: b.name ?? null, description: b.description ?? null, status: "creating", size: v.size, volume_id: v.id, created_at: isoMicro(0), updated_at: isoMicro(0), metadata: b.metadata ?? {}, "os-extended-snapshot-attributes:project_id": owner(v), "os-extended-snapshot-attributes:progress": "0%", user_id: me().id };
    snapshots.push(s);
    setTimeout(() => Object.assign(s, { status: "available", "os-extended-snapshot-attributes:progress": "100%" }), 4000);
    return accepted({ snapshot: s });
  });
  r.get(`${V}/snapshots/:id`, ({ params }) => (byId(snapshots, params.id) ? { snapshot: byId(snapshots, params.id) } : notFound("Snapshot", params.id)));
  r.put(`${V}/snapshots/:id`, ({ params, body }) => {
    const s = byId(snapshots, params.id);
    if (!s) return notFound("Snapshot", params.id);
    Object.assign(s, body?.snapshot ?? {}, { updated_at: isoMicro(0) });
    return { snapshot: s };
  });
  r.del(`${V}/snapshots/:id`, ({ params }) => {
    const s = byId(snapshots, params.id);
    if (!s) return notFound("Snapshot", params.id);
    snapshots.splice(snapshots.indexOf(s), 1);
    return accepted(undefined);
  });
  r.post(`${V}/snapshots/:id/action`, ({ params, body }) => {
    const s = byId(snapshots, params.id);
    if (!s) return notFound("Snapshot", params.id);
    if (body?.["os-reset_status"]) s.status = body["os-reset_status"].status;
    if (body?.["os-force_delete"]) snapshots.splice(snapshots.indexOf(s), 1);
    return accepted(undefined);
  });

  // ------------------------------------------------------------------ backups
  r.get(`${V}/backups/detail`, ({ query: q }) => ({ backups: cinderList(backups, q) }));
  r.get(`${V}/backups`, ({ query: q }) => ({ backups: cinderList(backups, q).map(compact) }));
  r.post(`${V}/backups`, ({ body }) => {
    const b = body?.backup ?? {};
    const v = byId(volumes, b.volume_id);
    if (!v) return notFound("Volume", b.volume_id);
    const x = { ...backups[0], id: newId("backup"), name: b.name ?? null, description: b.description ?? null, status: "creating", size: v.size, volume_id: v.id, snapshot_id: b.snapshot_id ?? null, is_incremental: !!b.incremental, has_dependent_backups: false, container: b.container ?? "volumebackups", created_at: isoMicro(0), updated_at: isoMicro(0), data_timestamp: isoMicro(0), object_count: 0, fail_reason: null, "os-backup-project-attr:project_id": owner(v), user_id: me().id };
    backups.push(x);
    setTimeout(() => (x.status = "available"), 5000);
    return accepted({ backup: { id: x.id, name: x.name, links: [] } });
  });
  r.get(`${V}/backups/:id`, ({ params }) => (byId(backups, params.id) ? { backup: byId(backups, params.id) } : notFound("Backup", params.id)));
  r.put(`${V}/backups/:id`, ({ params, body }) => {
    const b = byId(backups, params.id);
    if (!b) return notFound("Backup", params.id);
    Object.assign(b, body?.backup ?? {}, { updated_at: isoMicro(0) });
    return { backup: b };
  });
  r.del(`${V}/backups/:id`, ({ params }) => {
    const b = byId(backups, params.id);
    if (!b) return notFound("Backup", params.id);
    if (b.has_dependent_backups) return fail(400, "Invalid backup: Incremental backups exist for this backup.");
    backups.splice(backups.indexOf(b), 1);
    return accepted(undefined);
  });
  r.post(`${V}/backups/:id/action`, ({ params, body }) => {
    const b = byId(backups, params.id);
    if (!b) return notFound("Backup", params.id);
    if (body?.["os-reset_status"]) b.status = body["os-reset_status"].status;
    if (body?.["os-force_delete"]) backups.splice(backups.indexOf(b), 1);
    return accepted(undefined);
  });
  r.post(`${V}/backups/:id/restore`, ({ params, body }) => {
    const b = byId(backups, params.id);
    if (!b) return notFound("Backup", params.id);
    const target = body?.restore?.volume_id ? byId(volumes, body.restore.volume_id) : null;
    const v = target ?? { ...byId(volumes, b.volume_id), id: newId("volume"), name: body?.restore?.name ?? `restore_backup_${b.id}`, status: "restoring-backup", attachments: [], created_at: isoMicro(0), "os-vol-tenant-attr:tenant_id": state.project };
    if (!target) volumes.push(v);
    setTimeout(() => (v.status = "available"), 5000);
    return accepted({ restore: { backup_id: b.id, volume_id: v.id, volume_name: v.name } });
  });

  // ------------------------------------------------------------------ groups
  const groupView = (g, q) => ({ ...g, volumes: q?.get?.("list_volume") ? volumes.filter((v) => v.group_id === g.id).map((v) => v.id) : undefined });
  r.get(`${V}/groups/detail`, ({ query: q }) => ({ groups: cinderList(volumeGroups, q).map((g) => groupView(g, q)) }));
  r.get(`${V}/groups`, ({ query: q }) => ({ groups: cinderList(volumeGroups, q).map(compact) }));
  r.post(`${V}/groups`, ({ body }) => {
    const b = body?.group ?? {};
    const g = { id: newId("vgroup"), name: b.name ?? null, description: b.description ?? null, status: "available", availability_zone: b.availability_zone ?? "nova", group_type: b.group_type, volume_types: b.volume_types ?? [], group_snapshot_id: null, source_group_id: null, created_at: isoMicro(0), project_id: state.project, replication_status: "disabled" };
    volumeGroups.push(g);
    return accepted({ group: { id: g.id, name: g.name } });
  });
  r.post(`${V}/groups/action`, ({ body }) => {
    const b = body?.["create-from-src"] ?? {};
    const g = { ...(byId(volumeGroups, b.source_group_id) ?? volumeGroups[0]), id: newId("vgroup"), name: b.name ?? null, description: b.description ?? null, status: "available", group_snapshot_id: b.group_snapshot_id ?? null, source_group_id: b.source_group_id ?? null, created_at: isoMicro(0), project_id: state.project };
    volumeGroups.push(g);
    return accepted({ group: { id: g.id, name: g.name } });
  });
  r.get(`${V}/groups/:id`, ({ params, query: q }) => (byId(volumeGroups, params.id) ? { group: groupView(byId(volumeGroups, params.id), q) } : notFound("Group", params.id)));
  r.put(`${V}/groups/:id`, ({ params, body }) => {
    const g = byId(volumeGroups, params.id);
    if (!g) return notFound("Group", params.id);
    const b = body?.group ?? {};
    for (const k of ["name", "description"]) if (b[k] !== undefined) g[k] = b[k];
    for (const id of (b.add_volumes ?? "").split(",").filter(Boolean)) { const v = byId(volumes, id); if (v) v.group_id = g.id; }
    for (const id of (b.remove_volumes ?? "").split(",").filter(Boolean)) { const v = byId(volumes, id); if (v) v.group_id = null; }
    return accepted(undefined);
  });
  r.post(`${V}/groups/:id/action`, ({ params, body }) => {
    const g = byId(volumeGroups, params.id);
    if (!g) return notFound("Group", params.id);
    if (body?.delete) {
      const vs = volumes.filter((v) => v.group_id === g.id);
      if (vs.length && !body.delete["delete-volumes"]) return fail(400, "Invalid group: group has volumes; delete them too or remove them first.");
      for (const v of vs) volumes.splice(volumes.indexOf(v), 1);
      volumeGroups.splice(volumeGroups.indexOf(g), 1);
    }
    if (body?.reset_status) g.status = body.reset_status.status;
    return accepted(undefined);
  });
  r.get(`${V}/group_snapshots/detail`, ({ query: q }) => ({ group_snapshots: cinderList(groupSnapshots, q) }));
  r.get(`${V}/group_snapshots`, ({ query: q }) => ({ group_snapshots: cinderList(groupSnapshots, q).map(compact) }));
  r.post(`${V}/group_snapshots`, ({ body }) => {
    const b = body?.group_snapshot ?? {};
    const g = byId(volumeGroups, b.group_id);
    if (!g) return notFound("Group", b.group_id);
    const s = { id: newId("gsnap"), name: b.name ?? null, description: b.description ?? null, status: "available", group_id: g.id, group_type_id: g.group_type, created_at: isoMicro(0), project_id: g.project_id };
    groupSnapshots.push(s);
    return accepted({ group_snapshot: { id: s.id, name: s.name } });
  });
  r.get(`${V}/group_snapshots/:id`, ({ params }) => (byId(groupSnapshots, params.id) ? { group_snapshot: byId(groupSnapshots, params.id) } : notFound("Group snapshot", params.id)));
  r.del(`${V}/group_snapshots/:id`, ({ params }) => {
    const s = byId(groupSnapshots, params.id);
    if (!s) return notFound("Group snapshot", params.id);
    groupSnapshots.splice(groupSnapshots.indexOf(s), 1);
    return accepted(undefined);
  });
  r.post(`${V}/group_snapshots/:id/action`, ({ params, body }) => {
    const s = byId(groupSnapshots, params.id);
    if (!s) return notFound("Group snapshot", params.id);
    if (body?.reset_status) s.status = body.reset_status.status;
    return accepted(undefined);
  });

  // ------------------------------------------------------------------ transfers
  r.get(`${V}/volume-transfers/detail`, ({ query: q }) => ({ transfers: scope(transfers.map((t) => ({ ...t, project_id: t.source_project_id })), q).map(({ project_id, ...t }) => t) }));
  r.get(`${V}/volume-transfers`, ({ query: q }) => ({ transfers: scope(transfers.map((t) => ({ ...t, project_id: t.source_project_id })), q).map((t) => ({ id: t.id, name: t.name, volume_id: t.volume_id })) }));
  r.post(`${V}/volume-transfers`, ({ body }) => {
    const b = body?.transfer ?? {};
    const v = byId(volumes, b.volume_id);
    if (!v) return notFound("Volume", b.volume_id);
    if (v.status !== "available") return fail(400, "Invalid volume: status must be available");
    const t = { id: newId("transfer"), name: b.name ?? null, volume_id: v.id, created_at: isoMicro(0), source_project_id: owner(v), destination_project_id: null, accepted: false, no_snapshots: !!b.no_snapshots };
    transfers.push(t);
    authKeys[t.id] = uuid(`key:${t.id}`).replace(/-/g, "").slice(0, 16);
    v.status = "awaiting-transfer";
    return accepted({ transfer: { ...t, auth_key: authKeys[t.id] } });
  });
  r.get(`${V}/volume-transfers/:id`, ({ params }) => (byId(transfers, params.id) ? { transfer: byId(transfers, params.id) } : notFound("Transfer", params.id)));
  r.del(`${V}/volume-transfers/:id`, ({ params }) => {
    const t = byId(transfers, params.id);
    if (!t) return notFound("Transfer", params.id);
    const v = byId(volumes, t.volume_id);
    if (v) v.status = "available";
    transfers.splice(transfers.indexOf(t), 1);
    return accepted(undefined);
  });
  r.post(`${V}/volume-transfers/:id/accept`, ({ params, body }) => {
    const t = byId(transfers, params.id);
    if (!t) return notFound("Transfer", params.id);
    if (body?.accept?.auth_key !== authKeys[t.id]) return fail(400, "Invalid auth key: Attempt to transfer with incorrect auth key.");
    const v = byId(volumes, t.volume_id);
    if (v) Object.assign(v, { status: "available", "os-vol-tenant-attr:tenant_id": state.project });
    transfers.splice(transfers.indexOf(t), 1);
    return accepted({ transfer: { id: t.id, name: t.name, volume_id: t.volume_id } });
  });

  // ------------------------------------------------------------------ limits, quotas, zones
  r.get(`${V}/limits`, ({ query: q }) => {
    const pid = (isAdmin() && q.get("project_id")) || state.project;
    const l = quotaOf(pid), u = usageOf(pid);
    return { limits: { rate: [], absolute: { maxTotalVolumes: l.volumes, totalVolumesUsed: u.volumes, maxTotalVolumeGigabytes: l.gigabytes, totalGigabytesUsed: u.gigabytes, maxTotalSnapshots: l.snapshots, totalSnapshotsUsed: u.snapshots, maxTotalBackups: l.backups, totalBackupsUsed: u.backups, maxTotalBackupGigabytes: l.backup_gigabytes, totalBackupGigabytesUsed: u.backup_gigabytes, maxTotalGroups: l.groups, totalGroupsUsed: u.groups } } };
  });
  r.get(`${V}/os-quota-sets/:pid`, ({ params, query: q }) => {
    const l = quotaOf(params.pid), u = usageOf(params.pid);
    return { quota_set: { id: params.pid, ...(q.get("usage") === "True" || q.get("usage") === "true" ? Object.fromEntries(Object.entries(l).map(([k, v]) => [k, { limit: v, in_use: u[k] ?? 0, reserved: 0, allocated: 0 }])) : l) } };
  });
  r.get(`${V}/os-quota-sets/:pid/defaults`, ({ params }) => ({ quota_set: { id: params.pid, ...defaultQuota } }));
  r.put(`${V}/os-quota-sets/:pid`, ({ params, body }) => {
    Object.assign(quotaOf(params.pid), Object.fromEntries(Object.entries(body?.quota_set ?? {}).map(([k, v]) => [k, Number(v)])));
    return { quota_set: quotaOf(params.pid) };
  });
  r.del(`${V}/os-quota-sets/:pid`, ({ params }) => {
    delete cinderQuotas[params.pid];
  });
  r.get(`${V}/os-quota-class-sets/:id`, () => ({ quota_class_set: { id: "default", ...defaultQuota } }));
  r.get(`${V}/os-availability-zone`, () => ({ availabilityZoneInfo: [{ zoneName: "nova", zoneState: { available: true } }] }));

  // ------------------------------------------------------------------ types, encryption, access
  const typeVisible = (t) => t.is_public || isAdmin() || (volumeTypeAccess[t.id] ?? []).includes(state.project);
  r.get(`${V}/types`, ({ query: q }) => {
    let rows = volumeTypes.filter(typeVisible);
    if (q.get("is_public") === "false") rows = rows.filter((t) => !t.is_public);
    return { volume_types: rows };
  });
  r.get(`${V}/types/default`, () => ({ volume_type: volumeTypes[0] }));
  r.post(`${V}/types`, ({ body }) => {
    const b = body?.volume_type ?? {};
    if (volumeTypes.some((t) => t.name === b.name)) return fail(409, `Volume Type ${b.name} already exists.`);
    const t = { id: newId("vtype"), name: b.name, description: b.description ?? null, is_public: b["os-volume-type-access:is_public"] ?? true, "os-volume-type-access:is_public": b["os-volume-type-access:is_public"] ?? true, extra_specs: b.extra_specs ?? {}, qos_specs_id: null };
    volumeTypes.push(t);
    return { volume_type: t };
  });
  r.get(`${V}/types/:id`, ({ params }) => {
    const t = volumeTypes.find((x) => x.id === params.id);
    return t ? { volume_type: t } : notFound("Volume type", params.id);
  });
  r.put(`${V}/types/:id`, ({ params, body }) => {
    const t = volumeTypes.find((x) => x.id === params.id);
    if (!t) return notFound("Volume type", params.id);
    const b = body?.volume_type ?? {};
    for (const k of ["name", "description"]) if (b[k] !== undefined) t[k] = b[k];
    if (b.is_public !== undefined) t.is_public = t["os-volume-type-access:is_public"] = b.is_public;
    return { volume_type: t };
  });
  r.del(`${V}/types/:id`, ({ params }) => {
    const t = volumeTypes.find((x) => x.id === params.id);
    if (!t) return notFound("Volume type", params.id);
    if (volumes.some((v) => v.volume_type_id === t.id)) return fail(400, `Target volume type is still in use. Volume Type ${t.id} deletion is not allowed with volumes present with the type.`);
    volumeTypes.splice(volumeTypes.indexOf(t), 1);
    return accepted(undefined);
  });
  r.get(`${V}/types/:id/extra_specs`, ({ params }) => ({ extra_specs: volumeTypes.find((x) => x.id === params.id)?.extra_specs ?? {} }));
  r.post(`${V}/types/:id/extra_specs`, ({ params, body }) => {
    const t = volumeTypes.find((x) => x.id === params.id);
    if (!t) return notFound("Volume type", params.id);
    Object.assign(t.extra_specs, body?.extra_specs ?? {});
    return { extra_specs: t.extra_specs };
  });
  r.del(`${V}/types/:id/extra_specs/:key`, ({ params }) => {
    const t = volumeTypes.find((x) => x.id === params.id);
    if (t) delete t.extra_specs[params.key];
  });
  r.get(`${V}/types/:id/encryption`, ({ params }) => volumeTypeEncryption[params.id] ?? {});
  r.post(`${V}/types/:id/encryption`, ({ params, body }) => {
    if (volumes.some((v) => v.volume_type_id === params.id)) return fail(400, "Cannot create encryption specs. Volume type in use.");
    volumeTypeEncryption[params.id] = { encryption_id: newId("enc"), volume_type_id: params.id, ...(body?.encryption ?? {}), created_at: isoMicro(0), deleted: false };
    return { encryption: volumeTypeEncryption[params.id] };
  });
  r.put(`${V}/types/:id/encryption/:eid`, ({ params, body }) => {
    Object.assign(volumeTypeEncryption[params.id] ?? {}, body?.encryption ?? {});
    return { encryption: body?.encryption ?? {} };
  });
  r.del(`${V}/types/:id/encryption/:eid`, ({ params }) => {
    if (volumes.some((v) => v.volume_type_id === params.id)) return fail(400, "Cannot delete encryption specs. Volume type in use.");
    delete volumeTypeEncryption[params.id];
    return accepted(undefined);
  });
  r.get(`${V}/types/:id/os-volume-type-access`, ({ params }) => {
    const t = volumeTypes.find((x) => x.id === params.id);
    if (t?.is_public) return fail(404, "Access list not available for public volume types.");
    return { volume_type_access: (volumeTypeAccess[params.id] ?? []).map((p) => ({ volume_type_id: params.id, project_id: p })) };
  });
  r.post(`${V}/types/:id/action`, ({ params, body }) => {
    const list = (volumeTypeAccess[params.id] ??= []);
    if (body?.addProjectAccess) list.push(body.addProjectAccess.project);
    if (body?.removeProjectAccess) volumeTypeAccess[params.id] = list.filter((p) => p !== body.removeProjectAccess.project);
    return accepted(undefined);
  });

  // ------------------------------------------------------------------ QoS specs
  r.get(`${V}/qos-specs`, () => ({ qos_specs: qosSpecs }));
  r.post(`${V}/qos-specs`, ({ body }) => {
    const { name, consumer = "back-end", ...specs } = body?.qos_specs ?? {};
    const q = { id: newId("qos"), name, consumer, specs };
    qosSpecs.push(q);
    return { qos_specs: q };
  });
  r.get(`${V}/qos-specs/:id`, ({ params }) => (byId(qosSpecs, params.id) ? { qos_specs: byId(qosSpecs, params.id) } : notFound("QoS spec", params.id)));
  r.put(`${V}/qos-specs/:id`, ({ params, body }) => {
    const q = byId(qosSpecs, params.id);
    if (!q) return notFound("QoS spec", params.id);
    const { consumer, ...specs } = body?.qos_specs ?? {};
    if (consumer) q.consumer = consumer;
    Object.assign(q.specs, specs);
    return { qos_specs: body?.qos_specs };
  });
  r.put(`${V}/qos-specs/:id/delete_keys`, ({ params, body }) => {
    const q = byId(qosSpecs, params.id);
    if (q) for (const k of body?.keys ?? []) delete q.specs[k];
  });
  r.del(`${V}/qos-specs/:id`, ({ params, query: qq }) => {
    const q = byId(qosSpecs, params.id);
    if (!q) return notFound("QoS spec", params.id);
    if (volumeTypes.some((t) => t.qos_specs_id === q.id) && qq.get("force") !== "true") return fail(400, `QoS Specs ${q.id} is still associated with entities.`);
    qosSpecs.splice(qosSpecs.indexOf(q), 1);
    return accepted(undefined);
  });
  r.get(`${V}/qos-specs/:id/associations`, ({ params }) => ({ qos_associations: volumeTypes.filter((t) => t.qos_specs_id === params.id).map((t) => ({ association_type: "volume_type", name: t.name, id: t.id })) }));
  r.get(`${V}/qos-specs/:id/associate`, ({ params, query: q }) => {
    const t = volumeTypes.find((x) => x.id === q.get("vol_type_id"));
    if (t) t.qos_specs_id = params.id;
    return accepted(undefined);
  });
  r.get(`${V}/qos-specs/:id/disassociate`, ({ query: q }) => {
    const t = volumeTypes.find((x) => x.id === q.get("vol_type_id"));
    if (t) t.qos_specs_id = null;
    return accepted(undefined);
  });
  r.get(`${V}/qos-specs/:id/disassociate_all`, ({ params }) => {
    for (const t of volumeTypes.filter((x) => x.qos_specs_id === params.id)) t.qos_specs_id = null;
    return accepted(undefined);
  });

  // ------------------------------------------------------------------ group types
  crud(r, `${V}/group_types`, { items: groupTypes, key: "group_types", one: "group_type", scope: "none", what: "Group type", created: 200, make: (b) => ({ id: newId("gtype"), name: b.name, description: b.description ?? null, is_public: b.is_public ?? true, group_specs: b.group_specs ?? {} }) });
  r.post(`${V}/group_types/:id/group_specs`, ({ params, body }) => {
    const t = byId(groupTypes, params.id);
    if (!t) return notFound("Group type", params.id);
    Object.assign(t.group_specs, body?.group_specs ?? {});
    return { group_specs: t.group_specs };
  });
  r.del(`${V}/group_types/:id/group_specs/:key`, ({ params }) => {
    const t = byId(groupTypes, params.id);
    if (t) delete t.group_specs[params.key];
  });

  // ------------------------------------------------------------------ services, pools, manage
  r.get(`${V}/os-services`, ({ query: q }) => ({ services: filter(cinderServices, q) }));
  const setSvc = (status) => ({ body }) => {
    const s = cinderServices.find((x) => x.host === body?.host && x.binary === body?.binary);
    if (!s) return notFound("Service", body?.host);
    s.status = status;
    s.disabled_reason = status === "disabled" ? body.disabled_reason ?? null : null;
    return { host: s.host, binary: s.binary, status: s.status, disabled: status === "disabled", disabled_reason: s.disabled_reason };
  };
  r.put(`${V}/os-services/enable`, setSvc("enabled"));
  r.put(`${V}/os-services/disable`, setSvc("disabled"));
  r.put(`${V}/os-services/disable-log-reason`, setSvc("disabled"));
  r.get(`${V}/scheduler-stats/get_pools`, ({ query: q }) => ({ pools: q.get("detail") === "true" || q.get("detail") === "True" ? pools : pools.map((p) => ({ name: p.name })) }));
  r.get(`${V}/manageable_volumes/detail`, () => ({ "manageable-volumes": manageable }));
  r.get(`${V}/manageable_volumes`, () => ({ "manageable-volumes": manageable.map(({ reference, size, safe_to_manage }) => ({ reference, size, safe_to_manage })) }));
  r.post(`${V}/manageable_volumes`, ({ body }) => {
    const b = body?.volume ?? {};
    const v = { ...volumes[0], id: newId("volume"), name: b.name ?? b.ref?.["source-name"], description: b.description ?? null, status: "available", size: manageable.find((m) => m.reference["source-name"] === b.ref?.["source-name"])?.size ?? 10, attachments: [], "os-vol-host-attr:host": b.host, "os-vol-tenant-attr:tenant_id": state.project, created_at: isoMicro(0), bootable: String(!!b.bootable) };
    volumes.push(v);
    const m = manageable.find((x) => x.reference["source-name"] === b.ref?.["source-name"]);
    if (m) Object.assign(m, { safe_to_manage: false, reason_not_safe: "already managed", cinder_id: v.id });
    return accepted({ volume: v });
  });
  r.get(`${V}/extensions`, () => ({ extensions: [] }));
};
