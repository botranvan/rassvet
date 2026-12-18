# Magnum integration plan (Kubernetes clusters)

The `magnum` extension for Rassvet: manage the cluster templates, clusters, node groups, certificates /
kubeconfig, quotas and services of OpenStack Magnum (catalog service type `container-infra`, API v1, microversion
`OpenStack-API-Version: container-infra 1.x`).

Status: `[ ]` not started · `[~]` in progress · `[x]` done

## Architecture context

- Extension = crate `extensions/<id>/` implementing `rassvet_ext_api::Extension` + UI `extensions/<id>/ui/index.tsx`.
- The backend is an allowlisted gateway at `/api/ext/<id>/os/{*path}`; the UI calls it through the SDK with service `ext:<id>`.
- Registration: workspace `Cargo.toml`, feature `ext-<id>` in `crates/server/Cargo.toml`,
  `crates/server/src/extensions.rs`, log filter in `crates/server/src/logging.rs`.
- Reference: `extensions/octavia`.

## PR 1 — Shared infrastructure (Phase 0) ✅

- [x] Module `rassvet_ext_api::gateway`: `Rule`, `find_rule`, `valid_id`, `valid_name`, `encode`,
      `call`, `call_all` (following `<key>_links` or `next`) shared by the extensions.
- [x] Microversion negotiation + cache for extensions (`gateway::microversion(ctx, service_type, target)`),
      based on `os_client::microversion::discover` / `Microversion::negotiate`.
- [x] Octavia moved to the shared module (no behaviour change, the existing tests still pass).
- [x] SDK (`@rassvet/sdk`): exports image, flavor and key pair hooks for extensions.

## PR 2 — Backend `extensions/magnum` ✅

- [x] Crate `rassvet-ext-magnum`, manifest `id = "magnum"`, `service_types = ["container-infra"]`, nav
      (Project: Kubernetes clusters, Cluster templates; Admin: All clusters, Magnum settings).
- [x] Feature `ext-magnum` registered (on by default), workspace, registry, log filter.
- [x] API v1 allowlist:
  - `clustertemplates`, `clustertemplates/{id}` — GET/POST/PATCH/DELETE
  - `clusters`, `clusters/{id}` — GET/POST/PATCH/DELETE
  - `clusters/{id}/actions/resize`, `clusters/{id}/actions/upgrade` — POST
  - `clusters/{id}/nodegroups`, `clusters/{id}/nodegroups/{id}` — GET/POST/PATCH/DELETE
  - `certificates/{id}` — GET (CA), PATCH (rotate CA); `certificates` — POST (sign a CSR)
  - `stats` — GET; `quotas` (admin) GET/POST, `quotas/{id}/{name}` GET (own) / PATCH, DELETE (admin)
  - `mservices` — GET (admin)
- [x] JSON-Patch body check (an array of `{op, path, value}`, only `add|replace|remove`).
- [x] `POST certificates` is not opened through the gateway; only the kubeconfig route signs CSRs.
- [x] Endpoint `POST /api/ext/magnum/clusters/{id}/kubeconfig` (`auth: cert | keystone`): generates a key + CSR
      (`rcgen`), signs it through `POST /certificates`, fetches the CA, builds the kubeconfig; the key is not kept
      on the server.
- [x] Unit tests: allowlist, base URL, JSON-Patch, kubeconfig; integration tests (wiremock):
      microversion, `next` paging, CSR signing, keystone kubeconfig.

## PR 3 — Basic cluster template & cluster UI ✅

- [x] `ui/api.ts`: types `ClusterTemplate`, `Cluster`, `NodeGroup`, constants, hooks, status labels.
- [x] Cluster templates page: list, create / edit (JSON-Patch) / clone (image, key pair, external network,
      fixed network, flavors, network/volume driver, master LB, floating IP, public/hidden, labels), delete.
- [x] Clusters page: list (status, health, auto-refresh while `*_IN_PROGRESS`), create, delete.
- [x] Cluster detail page: overview, labels, status reason, kubeconfig download.

## PR 4 — Node groups & advanced actions ✅

- [x] Node groups tab: create, resize (pick the servers to remove), edit min/max (JSON-Patch), delete.
- [x] Resize the cluster, upgrade (change template), rotate CA.
- [x] Cross-links ("OpenStack resources" card): Nova servers (by node address), the API's Octavia load
      balancer (by VIP / floating IP), Neutron network, stack / Cluster API id.

## PR 5 — Admin ✅

- [x] All clusters / templates (every project, Project column), Settings page (`/admin/ext/magnum/settings`):
      quotas (set / edit / reset), usage per project + `stats`, Magnum services (`mservices`).
- [x] Mark templates public / hidden (admin) in the template dialog.

## PR 6 — Cleanup & Terraform ✅

- [x] Cleanup: "Failed Kubernetes clusters" (`*_FAILED`) and "Unused cluster templates" finders; only enabled when
      `/nav` reports the `magnum` extension.
- [x] Terraform: exports `openstack_containerinfra_clustertemplate_v1`, `openstack_containerinfra_cluster_v1`
      (a cluster brings its template + key pair; image / network looked up by name; import blocks).

## PR 7 — Documentation ✅

- [x] `docs/openstack/project/15-kubernetes-clusters.md`, `docs/openstack/admin/09-kubernetes-service.md`, `docs/openstack/README.md` updated,
      Cleanup / Terraform docs, root README, i18n `vi.ts` (221 strings).
- [ ] Screenshots for the docs (needs a cloud with Magnum).

## PR 8 — CAPI only (magnum-capi-helm, driver `k8s_capi_helm_v1`) ✅

- [x] Backend: dropped `PATCH certificates/{id}` (the driver can't rotate the CA), added `PATCH credentials/{id}`
  (1.12, renews the application credential); `check_body` skips `credentials/`.
- [x] `api.ts`: constant `CAPI_DRIVER`, minimum flavor 2048 MB / 2 vCPUs, image checks (`os_distro`
  ubuntu|flatcar, `kube_version`), upgrade checks (no downgrade, no minor-version skip), CAPI labels,
  CNI calico|cilium, `useTemplateVersion`, `rotateCredentials`.
- [x] Templates: CAPI images only, Kubernetes version shown from the image, removed the master LB / floating IP
  switches, volume driver and docker volume; added CNI, Octavia provider, "Public address for the API"; badge
  "Not Cluster API".
- [x] Clusters: version from `coe_version` / image; removed Rotate CA, added "Renew cloud credentials"; upgrade
  warns according to `upgradeProblem`; clusters are only created from CAPI templates, always with
  `master_lb_enabled: true`; warning that certificate kubeconfigs can't be revoked.
- [x] Node groups: removed choosing the servers to delete and the image; check min ≤ node_count; flavors that are
  too small are filtered out.
- [x] Cluster detail: version, the Load balancer row shows public / internal; removed "Container volume".
- [x] Vietnamese translation (61 new strings, 42 unused ones removed); project/admin docs rewritten for CAPI.

## Not verified yet

- Not run against a real Magnum: the backend is tested with mocks (wiremock), the UI passes `tsc` + `vite build`
  but hasn't been tried in a browser against a real cloud. Smoke test needed: create a template → cluster →
  kubeconfig → `kubectl get nodes`, resize, upgrade, renew credentials, node group, with the `magnum-capi-helm`
  driver.

## Risks / open points

- Only the `magnum-capi-helm` driver is supported (PR 8). Heat / `magnum-cluster-api` (Vexxhost) templates are
  marked "Not Cluster API" and can't be chosen when creating a cluster. Old Magnum versions don't return
  `driver` → treated as CAPI.
- Certificate kubeconfigs can't be revoked (CAPI doesn't rotate the CA) — `keystone_auth_enabled` is recommended.
- The target cloud's maximum microversion (node groups / resize need ≥ 1.7–1.10).
- The kubeconfig certificate has `O=system:masters` (cluster-admin) — stated clearly in the UI.

## Log

- 2026-10-29: plan created, branch `feat/magnum`.
- 2026-10-29: PR 1 done — `crates/ext-api/src/gateway.rs` (Service, Rule, proxy, call_all supporting Magnum-style
  `next`, microversion cache), Octavia uses the shared module, SDK exports `useFlavors`, `useKeypairs`,
  `useBootImages`. `cargo test`, `clippy`, `tsc -b` pass.
- 2026-10-29: PR 2 done — `extensions/magnum` (gateway, kubeconfig with `rcgen`, ECDSA P-256),
  feature `ext-magnum` on by default. 11 tests pass, clippy clean.
- 2026-10-29: PR 3 done — `extensions/magnum/ui` (api.ts, Templates, Clusters, ClusterDetail, index), SDK
  exports `downloadText`. `pnpm build` (tsc + vite) passes.
- 2026-10-29: PR 4 done — `NodeGroups.tsx`, Resize / Upgrade / Rotate CA dialogs. `tsc` passes.
- 2026-10-29: PR 5 done — `Settings.tsx` (Quotas, Usage, Services). `tsc` passes.
- 2026-10-29: PR 6 done — `Cleanup.tsx`, `Terraform.tsx`, `lib/terraform.ts`; the HCL generator tried with sample data.
- 2026-10-29: PR 7 done — documentation and Vietnamese translation. `cargo test` / `clippy` / `--no-default-features`,
  `pnpm build` all pass.
- 2026-10-29: PR 8 done — CAPI only (`magnum-capi-helm`). `cargo test` / `clippy`, `tsc` + `vite build` pass.
- 2026-10-29: fixes after testing on STG — (1) right after `POST clusters`, Magnum answers every cluster GET with
  the error `master_count ... '0'` until the conductor has created the node groups: the UI retries 10 times,
  3 s apart (`useOsGet` / `useOsList` take `retry`); (2) the CAPI driver doesn't fill `node_addresses`:
  servers are found by the name prefix `<stack_id>-`; "Driver resource" renamed "Cluster API name".
- 2026-10-29: the Kubernetes menu moved to the "Container" group; Ctrl+K finds clusters / templates by name or UUID
  and has the actions "Create Kubernetes cluster" / "Create cluster template" (`?new=1`, a template opens with
  `?edit=<uuid>`).
- 2026-10-29: servers moved from the "OpenStack resources" card to the Node groups tab: a "Servers" column and an
  expanded row (`DataTable` gained an `expand` prop) list each group's servers (named `<release>-control-plane-…` /
  `<release>-<group>-…`, longest prefix wins); SDK exports `serverStatus`, `serverLabel`.
- 2026-10-29: STG1 / STG2 run Magnum with max microversion 1.11 → `PATCH credentials/{id}` answers 405. Added
  `GET /api/ext/magnum/info` (the negotiated microversion); the UI disables "Renew cloud credentials" below 1.12.
- 2026-10-29: the CAPI driver ignores node group labels → removed the Labels field from the create node group
  dialog; the group's server list shows `fault.message` of servers in ERROR.
- 2026-10-29: node group `test-group2` on STG had no servers: Rassvet sent the flavor as a UUID, the driver passed
  it as-is into `machineFlavor`, and CAPO looks flavors up by **name** → no machine could be created (Magnum still
  accepted it because `_validate_allowed_flavor` accepts ids too). Every flavor picker (template, cluster, node
  group) now sends the name; old templates that stored an id still display correctly and aren't patched when
  unchanged; the Node groups tab warns about groups that stored an id.
