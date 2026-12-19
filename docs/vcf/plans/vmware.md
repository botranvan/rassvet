# VMware Cloud Foundation in Rassvet — Phase 0

Status: Phase 0 (analysis) and Phase 1 (safety) are done; see "Phase log" at the end. Nothing
else in this file is implemented unless it says so under "Existing feature inventory".

## 1. Architecture assessment

### What Rassvet already has for VMware

| Layer | Where | Notes |
|---|---|---|
| Platform model | `crates/server/src/config.rs` (`Platform`), `state.rs` (`Client`) | Each `[[cloud]]` is one environment: `openstack`, `vcenter`, `esxi` or `vcf`. Nothing else in Rassvet needs a second "connection" model. A VMware environment is one `[[cloud]]`. |
| Clients | `crates/clients/vsphere` (vCenter Automation REST + ESXi vim25 SOAP sign-in), `crates/clients/vcf` (SDDC Manager `/v1`, JWT access + refresh tokens) | One client per product. The shared `reqwest` builder (`rassvet_os_client::http_client`) gives a 10 s connect / 120 s total timeout, same-origin redirects only, a CA file and `insecure_tls` (off by default). |
| Sign-in | `platform/mod.rs::authenticate` | The user's own credentials. Nothing is stored in config. Sessions hold the vCenter session id or the VCF tokens server-side (memory, or memcached encrypted). The browser only gets the `rassvet_sid` cookie. A VCF sign-in also signs in to every vCenter `/v1/vcenters` lists, with the same account (`LinkedVcenter`). |
| Gateways | `platform/vcf.rs::gateway` (`/api/platform/vcf/{*path}` → `/v1/…`), `platform/vcenter.rs::gateway` (`/api/platform/vsphere/{vc}/{*path}` → `/api/…`) | Allowlisted by first path segment only. Any HTTP method is forwarded (see risks R1, R2). |
| Overview | `platform/vsphere.rs`, `platform/vcf.rs` → `/api/platform/summary` | Tiles plus warnings. Shared `ui/src/platforms/Overview.tsx`. |
| Navigation | `nav.rs::platform(p)` | The server sends nav items per platform. The sidebar groups them like the OpenStack ones. `platform::allowed_path` keeps non-OpenStack clouds away from OpenStack routes. |
| UI | `ui/src/platforms/{vcf,vsphere}/` | Uses the shared DataTable, Picker, Dialog, Detail, Tabs and ActionMenu components. No separate design system. |
| Extensions | `crates/ext-api` (`Extension`, `RequestContext`) | **OpenStack-only today.** `RequestContext` carries a Keystone token and catalog. `is_available*` takes a Keystone `Catalog`. A VMware extension (VKS, HCX, …) cannot be written against this contract yet (see R3). |

### Fit with the requested design
- The "connection management" asked for maps onto `[[cloud]]` entries plus per-user sign-in. Rassvet keeps no stored service-account passwords. This meets "reuse existing Rassvet authentication" and "never expose credentials" without a new credential store.
- "Core vs extensions" maps onto the existing split:
  - Core is `crates/clients/*` plus `crates/server/src/platform/*` plus `ui/src/platforms/*`.
  - Extensions are `extensions/<id>/` crates behind `ext-<id>` features.
  - The missing piece is a platform-aware extension context.
- "Capability discovery" has a natural home: `/api/platform/summary` already reports partial failures as warnings. It needs structured states instead of strings.

## 2. Existing feature inventory (implemented and tested against mocks)

**OpenStack:** unchanged by any VMware work so far. The OpenStack routes, gateway and extensions are untouched.

**Sign-in**
- vCenter (REST session).
- ESXi (SOAP `SessionManager.Login`, overview only).
- VCF (SDDC Manager tokens, plus automatic sign-in to linked vCenters, with `vcenter_urls` overrides).

**VCF pages** (SDDC Manager `/v1`). Change actions: delete a workload domain, commission or
decommission hosts, create or delete network pools, download bundles, retry or cancel tasks.
Pages:
- workload domains, clusters, hosts
- network pools, edge clusters
- vCenter Servers, NSX Managers
- bundles
- tasks

**vCenter compute** (vCenter, or each linked vCenter of a VCF), vSphere Automation REST `/api`:
- **Virtual machines:**
  - list across vCenters
  - detail
  - create: blank, ISO, or content-library template (VM template or OVF)
  - power and guest power
  - resize CPU and memory
  - VMRC console ticket
  - delete
- **Read-only lists:** templates (content library items), datastores, networks.

**Not real-environment tested:** everything above has only run against the mocks in the scratchpad (`mock.js`, `vcmock.js`), not a real VCF.

## 3. Proposed changes

1. **Make it safe first.**
   - Replace the segment allowlists with method plus path rules, like `gateway.rs` `RULES`.
   - Add a per-cloud `read_only` switch:
     - the default is **read-only**;
     - VM changes need `read_only = false`;
     - see open question Q1.
   - Add audit log lines for every state-changing call.
   - Cap response body size.
   - Restrict the hosts Rassvet will sign in to: only FQDNs under configured suffixes or listed in `vcenter_urls` (R4).
2. **Capability discovery.**
   - Add `/api/platform/capabilities`. It returns, per module (vCenter, ESXi via vCenter, vSAN, NSX, SDDC Manager, Operations, Automation, and each VMware extension), one of: `ok | not_configured | not_installed | unsupported | unauthorized | connection_failed`, plus product version.
   - The nav and overview use it. A module that isn't `ok` shows the reason, never empty pages.
3. **Unified VMware overview.**
   - Extend `Summary` with:
     - health per module;
     - capacity (CPU, memory, storage) from vCenter cluster and host data and SDDC Manager;
     - recent tasks and alarms;
     - a topology built only from relationships the APIs return (domain → vCenter → cluster → host, domain → NSX cluster).
   - Reuse the OpenStack overview's cards and the existing topology component where they fit.
4. **Core modules**, read-only first, one per phase:
   - vSphere inventory: clusters, hosts, resource pools, folders.
   - vSAN.
   - NSX: segments, tier-0/1 gateways, edge nodes, through the NSX Manager the SDDC Manager lists. Sign-in method to be verified.
   - VCF Operations: alerts and health.
   - VCF Automation.
5. **Extension contract for VMware.**
   - Add a platform context to `rassvet-ext-api`, so that `extensions/vks`, `extensions/hcx`, … get the cloud, platform, a scoped vCenter or NSX gateway handle, and a capability check.
   - The context never gets raw tokens.
   - Keep the OpenStack `RequestContext` unchanged.

## 4. File-level implementation plan

| Phase | Files | Change |
|---|---|---|
| 1 (safety) | `crates/server/src/platform/vcf.rs`, `vcenter.rs` | Method plus path `Rule` tables; reject anything else with 404; tests per rule. |
| 1 | `crates/server/src/config.rs`, `state.rs`, `README.md`, `rassvet.example.toml` | `read_only: bool` (default `true`) on `[[cloud]]` for VMware platforms; `vcenter_domains` suffix list for linked vCenter sign-in. |
| 1 | `crates/server/src/platform/mod.rs` | `audit()` helper (`tracing` target `rassvet::audit`, user, cloud, method, path, status; no bodies); body size limit on forwarded answers. |
| 1 | `crates/clients/{vsphere,vcf}/src/lib.rs` | Read the response with a size cap (bytes stream, stop at N MiB). |
| 1 | `ui/src/platforms/vsphere/*` | Hide or disable change actions with the reason "This cloud is read-only in Rassvet" when `read_only`. |
| 2 (discovery) | `crates/server/src/platform/capabilities.rs` (new), `nav.rs`, `api.rs` | Probe each module once per session (cached); nav items carry a capability id; disabled items show the reason. |
| 2 | `ui/src/platforms/Overview.tsx`, `ui/src/platforms/common` | Module health cards (states listed above). |
| 3 (overview) | `platform/vcf.rs`, `platform/vsphere.rs`, new `platform/topology.rs`; `ui/src/platforms/Topology.tsx` | Capacity, tasks/alarms, discovered topology. |
| 4 (core modules) | `platform/vcenter.rs` rules; `ui/src/platforms/vsphere/{Clusters,Hosts,…}.tsx`; `crates/clients/nsx` (new) + `platform/nsx.rs` | Read-only inventory pages; NSX client only after its auth API is verified. |
| 5 (extensions) | `crates/ext-api/src/lib.rs` (`PlatformContext`), `crates/server/src/extensions.rs`; `extensions/<id>/` | VMware-aware extension contract, then VKS / HCX / … as separate crates. |

After every phase:
- rustfmt (only the touched files; see R6), cargo test, cargo clippy, `pnpm typecheck`, `pnpm build`;
- mock and screenshot checks;
- update `PROJECT_CONTEXT.md`.

## 5. Compatibility and security risks

- **R1 – VCF gateway forwards any method.**
  - `DELETE /api/platform/vcf/domains/{id}` would reach the SDDC Manager if the user's role allows it.
  - The UI never sends it, but the gateway must not allow it.
  - Fixed in Phase 1 by method rules.
- **R2 – vCenter gateway forwards any method under `vcenter/*` and `content/*`.**
  - Same issue, e.g. host removal.
  - The VM create, power, resize and delete calls the UI uses need explicit rules.
- **R3 – the extension contract is Keystone-shaped.**
  - Adding fields to `RequestContext` would break the existing extensions (octavia, magnum, designate, monitors).
  - So VMware gets a separate context type, and those crates are untouched.
- **R4 – linked vCenter sign-in sends the user's password to hosts the SDDC Manager reports.**
  - The SDDC Manager is trusted config, but a compromised or misconfigured one could redirect credentials.
  - Phase 1 limits it to configured domain suffixes or `vcenter_urls`, keeps TLS verification on, and never follows cross-host redirects (already the case).
- **R5 – read-only default vs the existing VM actions.**
  - VM create and delete were asked for earlier and work today.
  - Making `read_only` default to `true` hides them until a cloud sets `read_only = false` (Q1).
- **R6 – `cargo fmt --check` already fails on master** (`crates/clients/openstack/src/lib.rs`, `crates/server/src/throttle.rs`). These are not ours, so we only format the files we change.
- **R7 – API versions.**
  - SDDC Manager endpoints follow the VCF API reference (developer.broadcom.com, "latest").
  - vCenter calls follow the vSphere Automation REST API (`/api`, vSphere 7.0 U2+).
  - Neither has been run against a real VCF yet.
  - NSX, Operations and Automation endpoints are **not** assumed. Each is checked against Broadcom's reference for the product version before code is written.
- **R8 – sessions in memcached grow.** Every linked vCenter session id is stored in the VCF login. This is fine for tens of vCenters. A size check is needed before NSX and Operations tokens are added too.

## 6. Open questions for the user

- **Q1:** should `read_only` default to `true` for every VMware cloud? The VM create and delete actions you asked for would then need `read_only = false` in `rassvet.toml`. Or should it default to `false` only for `vcenter` and `vcf`?
- **Q2:** are NSX Manager and VCF Operations reachable with the same SSO account as vCenter in your environment? That decides whether a VCF sign-in can cascade to them like it does to vCenters.
- **Q3:** which VCF version do you run (5.2 or 9.x)? VCF 9 moves some functions from SDDC Manager to VCF Operations.

## Phase log

### Phase 1 — safety (done)
- **Gateway rules** (`platform/rules.rs`): method + path rules, where `{id}` is one id-like
  segment and the allowed `?action=` values are listed per rule. `platform/vcf.rs` and
  `platform/vcenter.rs` forward only the calls in their `RULES` (the calls the pages make).
  Anything else gets a 404 before any upstream request. Fixes R1 and R2.
- **`[[cloud]] read_only`** (later removed at the user's request, see Phase 1b), default `true` for VMware clouds:
  - every non-GET call is refused with 403;
  - `/api/session` reports `read_only`, and the UI disables change actions with the reason
    (VM menus, bulk actions, create wizard, console, VCF domain/host/pool/bundle/task actions);
  - Q1 was decided from the spec (read-only first release): set `read_only = false` to get
    the VM create, power and delete actions back.
- **Audit**: each change through a gateway is logged on target `rassvet::audit` (cloud, user,
  method, path with query, status, error), inside the request's span (request id). No bodies.
- **Size cap**: both clients read at most 32 MiB per answer (64 KiB for error bodies; SOAP
  too). Larger answers become a 502.
- **Linked vCenter sign-in (R4)**: only to FQDNs in `vcenter_domains` (default: the SDDC
  Manager's own DNS domain) or listed in `vcenter_urls`. Others are listed with the reason.
  `vcenter_urls` and `vcenter_domains` are validated when the config loads.
- **Tests**:
  - unit: rules (method, path, action, traversal), gateway rule tables, read-only default,
    sign-in domain checks, size cap (wiremock);
  - mock end-to-end: read-only refusals (403 / 404); with `read_only = false`, power, resize
    and create-VM through the wizard; audit lines.
- **Still open**: Q2 (NSX / Operations sign-in), Q3 (VCF version). Not tested against a real VCF.

### Phase 1b — no read-only switch (user decision)
- The user asked to remove the `read_only` option: VMware clouds allow the change actions the
  pages offer (still limited by the gateway rules, each behind a confirmation dialog, and
  audited). `read_only`, `SessionInfo.read_only` and `ui/src/platforms/readOnly.tsx` are gone.
  Q1 and R5 are closed by this decision. Read-only stays the rule for new modules (Phases 2–4
  add reads only).

### Phase 2 — capability discovery (done)
- `GET /api/platform/capabilities` (`platform/capabilities.rs`): one module per component with
  a state `ok | not_configured | not_installed | unsupported | unauthorized | connection_failed`,
  a version and a detail, plus instances (each vCenter, each NSX Manager cluster).
  - VCF: SDDC Manager (`/v1/sddc-managers`), vCenter (each linked vCenter; why a sign-in failed is
    kept in `LinkedVcenter.error_kind`), vSAN (a `VSAN` datastore on any vCenter), NSX
    (`/v1/nsxt-clusters`: listed, `not_configured` because Rassvet has no NSX client yet),
    VCF Operations / Automation (`not_configured`: no connection settings exist).
  - vCenter cloud: vCenter, vSAN, NSX (`not_configured`), SDDC Manager (`unsupported`).
  - ESXi: ESXi host; the rest `unsupported`.
  - HTTP status → state: 401/403 unauthorized, 404/501 unsupported, no answer / 5xx
    connection failed. An SDDC Manager 401 signs the cloud out like other platform calls.
- UI: "Components" card on the overview (`ui/src/platforms/Components.tsx`, `useCapabilities`,
  5-minute cache). No horizontal overflow at 390 px.
- Tests: state mapping unit test; mock end-to-end (all modules; a vCenter outside
  `vcenter_domains` shows `not_configured` with the reason).

### Phase 3 — unified overview (done)
- `ui/src/platforms/Dashboard.tsx` on the vCenter / VCF overview. It reads only through the
  existing gateway rules (no new upstream endpoints):
  - **Capacity:** host CPU, memory and storage summed from SDDC Manager `/v1/hosts` (VCF), plus
    datastore capacity / free from every vCenter (`/api/vcenter/datastore`). A vCenter cloud
    shows datastores only: the vCenter REST API has no host CPU / memory usage.
  - **Health:** one vocabulary (Healthy, Warning, Critical, Disconnected, Unknown):
    - workload domains from their SDDC Manager status;
    - vCenter hosts from `connection_state` (CONNECTED / DISCONNECTED / NOT_RESPONDING);
    - VMs by power state.
  - **Recent tasks** (VCF): the 8 newest SDDC Manager tasks and the failed count.
  - **Topology** (VCF): domain → vCenter, NSX Manager cluster, clusters (hosts, primary
    datastore type), only as the SDDC Manager links them (`domain.id`, `nsxtCluster.id`,
    `domain.clusters`).
- Not shown, because the APIs Rassvet uses don't provide them: vCenter alarms and events
  (vim25 only, not the Automation REST API), and VCF Operations alerts (no connection yet).
- `useVcfList` takes `enabled`. No horizontal overflow at 390 px.

### Phase 4 — core read-only inventory (done)
- `ui/src/platforms/vsphere/Inventory.tsx`, all read-only and across every reachable vCenter:
  - **Clusters** (`vcenter/cluster`: HA, DRS);
  - **ESXi hosts** (`vcenter/host`: connection and power state, with a state filter);
  - **Resource pools** (`vcenter/resource-pool`).
- Datastores gain a type filter (VSAN, VMFS, NFS, VVOL), so vSAN storage can be listed alone.
- **Nav:**
  - vCenter clouds: an Inventory group with Clusters, ESXi hosts and Resource pools;
  - VCF: "vCenter hosts" and "Resource pools" next to the SDDC Manager's Hosts and Clusters.
- All calls were already in the vCenter gateway `RULES` (GET only). No new upstream endpoint.
- **Not done, because there is no verified client or connection:** NSX segments and gateways
  (needs an NSX Manager client and sign-in, Q2), vSAN health (vSAN Management API, not
  vCenter Automation REST), storage policies.

### Phase 5 — VMware extensions (done, first extension: VKS)
- **Contract** (`crates/ext-api/src/vmware.rs`, default methods on `Extension`, so existing
  OpenStack extensions are unchanged):
  - `target()`: `Target::Openstack` (default) or `Target::Vmware`. VMware extensions are shown
    only on vCenter / VCF clouds, OpenStack ones only on OpenStack clouds.
  - `vcenter_paths()`: the vCenter Automation API paths the extension may read. The server puts
    them in a `VcenterScope` layer on the extension's router; `VmwareContext` answers 403 for
    any other path (Phase 6: changes allowed too, through `vcenter_send`, audited).
  - `vcenter_probe()`: the path whose answer says whether the feature is enabled on a vCenter
    (404 → not enabled). Used by the Components card ("Enabled on n of m vCenter Servers").
  - `VmwareContext` (extractor): `vcenters()`, `vcenter_get(vc, path)`, `vcenter_get_all(path)`.
    The vCenter sessions and tokens stay in the server (`platform/ext.rs`); a 401 signs out.
- **`extensions/vks`** (feature `ext-vks`, on by default): read-only pages
  - Supervisors: `GET /api/vcenter/namespace-management/clusters`;
  - vSphere Namespaces: `GET /api/vcenter/namespaces/instances`;
  merged across vCenters, a vCenter without Workload Management (404) is skipped, other errors
  are listed per vCenter.
- The two endpoints are from the vSphere Automation REST API (7.0 U2+, `/api`). Tested only
  against the mock; still to check against a real vCenter with Workload Management.
- The platform catch-all route now waits for nav and extension routes before redirecting home.
- **Not built:** NSX, HCX, VCF Operations, VCF Automation extensions (no verified client or SSO
  flow, Q2); VKS cluster (TanzuKubernetesCluster) listing needs the Supervisor's Kubernetes API,
  not vCenter.

### Phase 6 — no read-only parts: manage the resources VMs need (user decision)
- The user asked to remove everything read-only and manage all VCF resources needed for
  virtual machines. New vCenter gateway `RULES` (vSphere Automation REST, 7.0 U2+ `/api`):
  - **VM:** `POST vcenter/vm?action=clone`, `POST vcenter/vm/{vm}?action=relocate`
    (migrate compute and / or storage), `POST vcenter/vm-template/library-items` (save as
    template in a local content library).
  - **Hardware:** `POST` / `DELETE vcenter/vm/{vm}/hardware/{disk|ethernet|cdrom}[/{id}]`,
    `PATCH .../ethernet/{nic}` (change network), `POST .../{ethernet|cdrom}/{id}?action=connect|disconnect`,
    `POST vcenter/iso/image?action=mount`. Removing a disk detaches it: the VMDK file stays.
  - **Resource pools:** `POST`, `PATCH` (rename), `DELETE vcenter/resource-pool[/{id}]`.
  - **Hosts:** `POST vcenter/host/{host}?action=connect|disconnect`. Adding / removing hosts
    stays with SDDC Manager (VCF commission / decommission) or vCenter.
  - **Content libraries:** `POST content/local-library`, `DELETE content/library/item/{id}`.
- **UI:** VM menu Clone, Migrate, Save as template; VM detail tabs Disks / Network adapters /
  CD-DVD drives with add, remove, connect / disconnect, change network, mount ISO; Resource
  pools create (also as a child pool), rename, delete; ESXi hosts connect / disconnect;
  Templates: create content library, delete item. Every change is behind a confirmation dialog
  and audited on `rassvet::audit`.
- **Extensions:** `VmwareApi::vcenter_send` / `VmwareContext::vcenter_send` (any method,
  still limited to the extension's declared paths, audited). VKS: create
  (`POST vcenter/namespaces/instances`) and delete (`DELETE vcenter/namespaces/instances/{ns}`)
  vSphere Namespaces; names checked as DNS-1123 labels on the server.
- Not in the vSphere Automation REST API, so not offered: VM rename, disk resize, VM
  snapshots, folder / cluster / datastore / port group creation (vim25 or NSX only).
- Tested against the mock vCenter (every action above went through the gateway and was
  audited); still to check against a real vCenter.

### Phase 7 — tags, VMware Tools, storage policies, guest customization
- New vCenter gateway `RULES` (vSphere Automation REST, 7.0 U2+ `/api`):
  - **Tags:** `GET cis/tagging/category[/{id}]`, `GET cis/tagging/tag[/{id}]`,
    `POST` / `DELETE` of both, `POST cis/tagging/tag-association/{tag}?action=attach|detach`,
    and `POST cis/tagging/tag-association?action=list-attached-tags` — a POST that only
    reads: `Rule::reads_only()` keeps it out of the audit log.
  - **VMware Tools:** `GET vcenter/vm/{vm}/tools`, `POST .../tools?action=upgrade`.
  - **Compatibility:** `POST vcenter/vm/{vm}/hardware?action=upgrade` (VM powered off).
  - **Storage policies:** `GET vcenter/storage/policies`, `GET` / `PATCH
    vcenter/vm/{vm}/storage/policy` (VM home and disks, `USE_SPECIFIED_POLICY`).
  - **Guest customization:** `GET vcenter/guest/customization-specs`; VM template deploy sends
    `guest_customization: {name}`.
- **UI:** pages Tags (tags and categories, create / delete), Storage policies, Customization
  specs; VM page cards VMware Tools (status, upgrade), Tags (assign / remove), Storage policy
  (VM home and disks, change); VM menu "Upgrade compatibility"; create VM from a VM template
  picks a customization spec.
- Tested against the mock vCenter; to check on a real vCenter: the tagging object type
  `VirtualMachine`, and that `list-attached-tags` answers a list of tag ids.
- Still not offered (not in the Automation REST API): VM rename, disk resize, snapshots,
  customization spec create / edit (the spec body is large; specs are managed in vCenter).

### Phase 8 — snapshots, rename, disk extend (vim25 SOAP)
- The vCenter Automation REST API has no VM snapshots, rename or disk extend, so these use the
  vSphere Web Services API (vim25 SOAP, `<vcenter>/sdk`).
- **Session:** vCenter sign-in also calls `SessionManager.Login` (best effort) while the
  password is in hand; the `vmware_soap_session` cookie, the PropertyCollector id and the
  endpoint's `apiVersion` (sent as `SOAPAction: urn:vim25/<version>`) are kept in the
  server-side session (`Session.vim`), never sent to the browser, and logged out with it.
  Without it only these features are missing (501 with a "sign in again" message).
- **Client** (`crates/clients/vsphere/src/vim.rs`, small XML tree in `xml.rs`):
  `RetrievePropertiesEx` (VM `snapshot`, VM `config.hardware.device`, Task `info`),
  `CreateSnapshot_Task`, `RevertToSnapshot_Task`, `RemoveSnapshot_Task` (`consolidate=true`),
  `RemoveAllSnapshots_Task`, `Rename_Task`, `ReconfigVM_Task`. Disk extend sends the disk back
  as vCenter described it with only `capacityInKB` / `capacityInBytes` changed (what govmomi
  and PowerCLI do); shrinking is refused. All values are XML-escaped; ids are checked.
- **Server** (`platform/vim.rs`): fixed routes under `/api/platform/vim/{vc}/...` (no
  pass-through), name and size checks, each change audited (`vCenter <vc> vim25 <method> …`);
  a NotAuthenticated fault signs the cloud out like a REST 401.
- **UI:** VM tab Snapshots (tree, "You are here", take with memory / quiesce, revert, delete
  with or without children, delete all), VM menu Rename, disk menu Extend disk. Dialogs follow
  the vCenter task (`GET .../tasks/{task}`) until it ends, or say it is still running.
- Tested against the mock vCenter (SOAP); to check on a real vCenter: the edit spec accepted
  as sent, and the task errors (e.g. extending a disk with snapshots) shown as written.

### Phase 9 — alarms, host maintenance mode, snapshot report (vim25)
- **Client** (`vim.rs`): `properties_many` reads several objects in one `RetrievePropertiesEx`
  (500 per request, `maxObjects`) and follows `token` with `ContinueRetrievePropertiesEx`
  (bounded); unreadable objects come back without properties. ServiceContent now also gives
  `rootFolder` and `alarmManager` (kept in `Session.vim`, serde defaults for older sessions).
  - Alarms: root folder `triggeredAlarmState` (`AlarmState`: key, entity, alarm,
    overallStatus, time, acknowledged, acknowledgedByUser); alarm `info.name` and entity
    `name` resolved in one more call. `AlarmManager.AcknowledgeAlarm(alarm, entity)`, entity
    type checked against a list of ManagedEntity types.
  - Hosts: `runtime.inMaintenanceMode`; `EnterMaintenanceMode_Task(timeout=0,
    evacuatePoweredOffVms)`, `ExitMaintenanceMode_Task(timeout=0)`.
  - Snapshot summary: VM `name` + `snapshot` of every VM the REST list returns (REST lists at
    most 4000 VMs per vCenter), count / oldest / newest.
- **Server** (`platform/vim.rs`): `GET alarms`, `POST alarms/acknowledge`,
  `GET hosts/maintenance` (`[{host, maintenance}]`), `POST hosts/{host}/maintenance`
  `{enter, evacuate_powered_off}` (task), `GET snapshots`. Changes audited.
- **UI:** `/vsphere/alarms` (Inventory menu: severity, object with link, acknowledge,
  filter), Alarms card on the overview, Maintenance column + Enter / Exit maintenance mode on
  the hosts page, `/vsphere/snapshots` Snapshot report (Compute menu: age, old ones flagged at
  3 / 7 / 30 days, delete all snapshots of a VM).
- Tested against the mock vCenter; to check on a real vCenter: the root folder's
  `triggeredAlarmState` covering descendants as documented, and maintenance tasks on a
  DRS cluster.

### Phase 10 — VM folders, vCenter tasks, VM events (vim25)
- **Client** (`vim.rs`): ServiceContent also gives `taskManager` and `eventManager`.
  - Folders: `parent` and `childEntity` of the REST VM folders (one batched call);
    `CreateFolder`, `Rename_Task`, `Destroy_Task` only when `childEntity` is empty (on a
    folder, Destroy would also delete the VMs in it: refused with 409), `MoveIntoFolder_Task`.
  - Recent tasks: `TaskManager.recentTask`, then `Task.info` of each (method, entity, state,
    progress, error, initiator `reason.userName`, times).
  - Events: `EventManager.QueryEvents` with `EventFilterSpec{entity{entity, recursion=self},
    maxCount=200}` (fields in WSDL order); event class from `xsi:type`,
    `fullFormattedMessage`, `userName`, `createdTime`.
  - `xml::Element::attr` now prefers the exact attribute (`type`) over a prefixed one
    (`xsi:type`): managed object references carry both.
- **Server** (`platform/vim.rs`): `GET/POST folders`, `POST folders/{f}/rename`,
  `DELETE folders/{f}`, `POST folders/{f}/move` `{vms}` (1–100), `GET recent-tasks`,
  `GET events/{type}/{entity}` (type from a list). Folder names: 1–80 characters, no
  control characters, no `/ \ %`. Changes audited.
- **UI:** `/vsphere/folders` VM folders (Compute menu: tree with VM / subfolder counts, create,
  create subfolder, rename, delete empty folders; datacenter root folders locked),
  `/vsphere/tasks` vCenter tasks (Inventory menu: running / failed filter, error under the
  task, initiator), VM page: Events tab and "Move to folder" in Actions.
- Tested against the mock vCenter, including the server refusing a non-empty folder delete,
  a bad folder name, an unknown event entity type and a bad VM id.

### Phase 11 — performance, cluster HA / DRS, host power, datastore browser (vim25)
- **Client** (`vim.rs`; ServiceContent also gives `perfManager`; `tokio` is now a normal
  dependency of the client for task waits):
  - Performance: `QueryPerfCounterByLevel(level=1)` to find the counter ids by name
    (`cpu.usage.average`, `mem.usage.average`, `net.usage.average`, `disk.usage.average`;
    ids differ between vCenters), then `QueryPerf` for the entity's aggregate instance
    (`instance=""`), `intervalId=20`, `maxSample=180` (the last hour). Percent counters are
    divided by 100; `-1` samples are gaps.
  - Cluster settings: `configurationEx` (`dasConfig.enabled`, `drsConfig.enabled`,
    `drsConfig.defaultVmBehavior`); `ReconfigureComputeResource_Task` with a partial
    `ClusterConfigSpecEx` and `modify=true`, so other settings are kept.
  - Host power: `RebootHost_Task` / `ShutdownHost_Task` with `force=false` (vCenter refuses
    a host not in maintenance mode; the UI also only offers it then).
  - Datastore browser: datastore `name` + `browser`, `SearchDatastore_Task` with typed file
    queries and `details` (type, size, modification), waited for (about 30 s at most), its
    `info.result` read; at most 2000 entries. Paths are checked (relative, no `..`, no
    brackets or backslashes, no control characters, 512 bytes).
- **Server** (`platform/vim.rs`): `GET perf/{type}/{entity}` (VM or host),
  `GET/POST clusters/{cluster}/settings`, `POST hosts/{host}/power {action}`,
  `GET datastores/{ds}/files?path=`. Changes audited.
- **UI:** `Performance.tsx` (four small charts, one series and one y-axis each, hover
  crosshair and readout, average / peak, table view; chart color token `--color-chart`
  checked with the dataviz palette validator in light and dark), VM tab Performance, host
  row action Performance, Reboot / Shut down host (maintenance mode only), cluster row action
  Edit HA and DRS, datastore row action Browse files (`vimInventory.tsx`).
- Tested against the mock vCenter. To check on a real vCenter: statistics level 1 counters
  present, the browser's typed queries, and HA / DRS reconfiguration on a real cluster.

### Phase 12 — image import from a URL, guest networking and file systems (REST)
- **Client** (`library.rs`): content library import that vCenter downloads itself (PULL).
  `POST content/library/item` (type `ovf` for `.ova`, `iso` for `.iso`) →
  `POST content/library/item/update-session` →
  `POST content/library/item/updatesession/file/{session}?action=add` (`source_type: PULL`,
  `source_endpoint.uri`) → `?action=complete`. If a step fails, the session is cancelled
  and the empty item deleted. Status from `GET update-session/{id}` (`state`,
  `client_progress`, `error_message`); cancel with `?action=cancel`. URLs are checked:
  http(s) only, a host, no user name or password, at most 2048 bytes, path ending in
  `.ova` or `.iso`. A bare `.ovf` is not offered: it needs its disk files too.
- **Server** (`platform/vim.rs`): `POST library/imports {library,name,description,url}`,
  `GET` / `DELETE library/imports/{session}`. Audited; the audit line keeps the URL
  without its query string or fragment, so a pre-signed URL's signature is never logged.
  vCenter REST gateway rules: `GET vcenter/vm/{id}/guest/networking/interfaces` and
  `GET vcenter/vm/{id}/guest/local-filesystem`.
- **UI:** Templates page “Import from URL” (vCenter, local library, URL, name defaulted
  from the file name, description) and an Imports card that follows each import (progress,
  error, cancel; kept in sessionStorage for the tab, no URL stored). VM overview “Guest
  networking and storage” card (VMware Tools: IP addresses per adapter, mount points with
  usage) while the guest reports its identity.
- Tested against the mock vCenter. To check on a real vCenter: the update session's state
  sequence after `complete` (ACTIVE → DONE / ERROR), an `.ova` landing as an OVF template,
  and whether vCenter error messages echo the source URL (the audit stores error text).

### Phase 13 — DRS VM rules, VM resource allocation and notes (vim25), boot options (REST)
- **Client** (`vim.rs`):
  - DRS rules: read from the cluster's `configurationEx.rule` (affinity, anti-affinity,
    VM-host and dependency rules; VM names filled in). Changed with
    `ReconfigureComputeResource_Task`, a `ClusterConfigSpecEx` holding only `rulesSpec`, and
    `modify=true`: `add` / `edit` of a `ClusterAffinityRuleSpec` or
    `ClusterAntiAffinityRuleSpec` (name, enabled, 2–100 distinct VMs), `remove` by key
    (`removeKey` as `xsd:int`). Only VM-VM rules are created or edited; other kinds made in
    vSphere are listed and can be deleted.
  - VM resources: `config.cpuAllocation` / `config.memoryAllocation` (reservation, limit,
    shares level and value), set with `ReconfigVM_Task`. Checked: reservation ≥ 0, limit
    unlimited (-1) or ≥ reservation, shares level low / normal / high / custom, custom
    shares 1–1,000,000.
  - VM notes: `config.annotation`, set with `ReconfigVM_Task`, at most 4096 characters,
    no control characters except newline and tab.
- **Server** (`platform/vim.rs`): `GET/POST clusters/{c}/rules`,
  `POST/DELETE clusters/{c}/rules/{key}`, `GET/POST vms/{vm}/resources`,
  `GET/POST vms/{vm}/notes`. All changes audited (rule kind, name, state and VMs; allocation
  values; notes length only, not their text). Gateway rules (new `Rule::put`):
  `GET/PATCH vcenter/vm/{id}/hardware/boot`, `GET/PUT vcenter/vm/{id}/hardware/boot/device`.
- **UI:** cluster row action “DRS rules” (`DrsRules.tsx`: list with kind, VMs, enabled /
  compliance; add, edit, enable / disable, delete, each confirmed). VM overview cards
  (`VmSettings.tsx`): Resource allocation (edit CPU MHz / memory MB reservation, limit,
  shares; memory reservation capped at the VM's memory), Boot options (firmware, only while
  powered off and with a warning; boot delay; enter setup at the next boot; boot order of
  hard disks, CD/DVD and network adapters), Notes.
- Tested against the mock vCenter. To check on a real vCenter: rule compliance reporting,
  editing a rule's VM list, and the boot device PUT with several disks.

### Phase 14 — distributed port groups (vim25), resource pool allocation (REST)
- **Client** (`dvs.rs`; the vim helpers it shares are `pub(crate)` in `vim.rs`):
  - List: port group ids from `GET /api/vcenter/network?types=DISTRIBUTED_PORTGROUP` (type
    checked again), then `RetrievePropertiesEx` of `name`, `config.distributedVirtualSwitch`,
    `config.numPorts`, `config.defaultPortConfig` (VLAN), `config.uplink`,
    `config.description`, `config.type` and `vm` (connected VMs); switch names read too.
  - VLAN modes: none (VLAN id 0), one VLAN 1–4094
    (`VmwareDistributedVirtualSwitchVlanIdSpec`), trunk ranges within 0–4094, at most 64
    (`VmwareDistributedVirtualSwitchTrunkVlanSpec`). Private VLANs are shown, not set.
  - Create: `CreateDVPortgroup_Task` on the switch (`DVPortgroupConfigSpec`: name, numPorts
    1–8192, `VMwareDVSPortSetting.vlan`, description, static binding with `autoExpand`).
    Edit: `ReconfigureDVPortgroup_Task` with the current `config.configVersion`. Delete:
    `Destroy_Task` (vCenter refuses a port group VMs use). Uplink port groups are refused
    (409) for edit and delete.
- **Server** (`platform/vim.rs`): `GET port-groups`, `POST switches/{switch}/port-groups`,
  `POST/DELETE port-groups/{pg}`. Audited with name, VLAN and ports.
- **UI:** VM networks page: switch, VLAN and connected-VM columns; “Create port group”;
  row actions Edit / Delete (delete disabled while VMs are connected; uplink, NSX and
  standard port groups say where they are managed). Resource pools: “Edit resource
  allocation” (CPU / memory reservation, limit, shares, expandable reservation) through
  `PATCH vcenter/resource-pool/{id}` (`cpu_allocation`, `memory_allocation`, vSphere 7.0 U1+;
  older vCenters say so).
- Tested against the mock vCenter. To check on a real vCenter: the REST network list's
  `types` filter, port group creation on a VDS with several hosts, and the pool allocation
  fields on 7.0 U1 and 8.0.

### Phase 15 — host detail page and services, DRS groups and VM-host rules (vim25)
- **Client:**
  - `host.rs`: host details from one `RetrievePropertiesEx` (`summary.hardware`,
    `summary.config.product`, `summary.quickStats`, `runtime.connectionState`,
    `runtime.powerState`, `runtime.inMaintenanceMode`, `runtime.bootTime`,
    `config.network.pnic`, `config.service`). Services through the host's
    `configManager.serviceSystem`: `StartService`, `StopService`, `RestartService`,
    `UpdateServicePolicy` (`on`, `off`, `automatic`); service keys checked
    (`[A-Za-z0-9._-]{1,64}`).
  - `drs_groups.rs`: `configurationEx.group` (`ClusterVmGroup`, `ClusterHostGroup`, member
    names read); `groupSpec` add / edit (members, at most 500) / remove (`removeKey` as
    `xsd:string`, the group name), in a `ClusterConfigSpecEx` with only `groupSpec`.
  - `vim.rs`: DRS rules also create and edit `ClusterVmHostRuleInfo` (VM group, host group,
    must / should / must not / should not: `mandatory` and `affineHostGroupName` or
    `antiAffineHostGroupName`); rules read back with their groups and relation.
- **Server** (`platform/vim.rs`): `GET hosts/{h}/details`, `POST hosts/{h}/services/{key}`
  `{action}` or `{policy}`, `GET/POST clusters/{c}/groups`, `POST/DELETE
  clusters/{c}/groups/{name}` (renaming refused). All changes audited.
- **UI:** host names on `/vsphere/hosts` open `/vsphere/hosts/{vc}/{host}` (`HostDetail.tsx`):
  Overview (hardware, ESXi version and build, boot time, uptime, CPU / memory use, physical
  adapters with link state), Services (start / stop / restart, startup policy; required
  services can't be stopped; starting SSH or the ESXi Shell warns), Performance, Events.
  DRS rules dialog: Rules and Groups tabs, “VMs on hosts” rules, groups with members (a
  group a rule uses can't be deleted).
- Tested against the mock vCenter. To check on a real vCenter: service start / stop faults
  (e.g. lockdown mode), a group edit on a cluster with many hosts, VM-host rule compliance.

### Phase 16 — library upload from this computer, datastore folders and deletes (REST, vim25)
- **Client:**
  - `library.rs`: `upload` creates the item, opens an update session, adds the file with
    `source_type: PUSH` and its size, streams the body to the session's `upload_endpoint.uri`
    with the session header (6 h timeout), then completes the session. The upload URI must
    have vCenter's own scheme, host and port (`upload_uri_ok`), so a crafted answer can't
    send the session or the file elsewhere. On failure the session is cancelled and the item
    deleted. File names checked (`check_file_name`: `.ova` or `.iso`, no separators); at
    most 64 GiB (`MAX_UPLOAD`).
  - `vim.rs`: `FileManager.MakeDirectory` (parents created) and
    `FileManager.DeleteDatastoreFile_Task`; the datastore's datacenter found by walking up
    its folders. `fileManager` now read from `ServiceContent` at sign-in (falls back to
    `FileManager` for older sessions).
  - `soap.rs`: well-known vim25 faults answer a matching status instead of 500
    (`FileAlreadyExists`, `DuplicateName`, `ConcurrentAccess`, `ResourceInUse` → 409;
    `FileNotFound`, `ManagedObjectNotFound` → 404; `InvalidArgument`,
    `InvalidDatastorePath`, `InvalidName` → 400; `NoPermission` → 403).
- **Server** (`platform/vim.rs`): `PUT library/uploads?library=&name=&file=&description=`
  (the body streamed on, `DefaultBodyLimit` off for this route only, Content-Length
  required, 411 / 413 otherwise), `POST datastores/{ds}/folders` `{path}` (201),
  `DELETE datastores/{ds}/files?path=` (task; the root refused). Ids and paths are checked
  before they reach the audit line. The audit now records the status the route answers
  (`with_status`): service changes 204, folder creation 201 (Phase 15 logged 202).
- **UI:** Templates page "Upload file" (progress bar, cancel aborts the upload; the item then
  shows "Checking" in the Imports card until vCenter is done). Datastore browser: "New
  folder" and a delete button per row (a folder needs its name typed to confirm).
- Tested against the mock vCenter. To check on a real vCenter: a multi-GiB upload through a
  reverse proxy (its own body size and timeout limits apply), the upload endpoint host when
  vCenter is reached by IP or an alias (the URI host must match the configured URL), and
  deleting a disk of a registered powered-off VM (vCenter allows it).

### Phase 17 — datastore file transfer, datastore ISOs on CD/DVD drives, permissions (vim25, REST)
- **Client:**
  - `datastore_files.rs`: datastore HTTP access (`/folder/<path>?dcPath=&dsName=`) with the
    vim25 session cookie: `download_datastore_file` (the answer is streamed on) and
    `upload_datastore_file` (streamed `PUT`, at most 64 GiB, 6 h timeout). An upload checks
    the folder first: a missing folder is 404, a folder of that name 409, an existing file
    409 unless `overwrite`. `dcPath` is the datacenter's inventory path (`datacenter_path`,
    folders walked up to the root).
  - `permissions.rs`: `AuthorizationManager.roleList`, `RetrieveEntityPermissions`
    (inherited ones included, the parents named), `SetEntityPermissions`,
    `RemoveEntityPermission`. Object types limited to VMs, folders, datacenters, clusters,
    hosts, resource pools, datastores and networks; users and groups checked
    (`DOMAIN\name` or `name@domain`); the role must exist. `authorizationManager` read from
    `ServiceContent` at sign-in. `UserNotFound` faults answer 400.
- **Server** (`platform/vim_access.rs`, merged into the vim router): `GET
  datastores/{ds}/download?path=` (attachment with a sanitized name, `nosniff`,
  `sandbox`), `PUT datastores/{ds}/upload?path=&overwrite=` (201), `GET roles`, `GET/POST
  permissions/{type}/{id}`, `DELETE permissions/{type}/{id}?principal=&group=` (204).
  Changes audited with the answered status; downloads logged.
- **UI:** datastore browser: "Upload file" (progress, replace needs a switch) and a download
  link per file. VM CD/DVD drives: "Insert ISO from datastore" (datastore picker and a small
  browser showing folders and `.iso` files; REST `PATCH hardware/cdrom/{id}` with an
  `ISO_FILE` backing) and "Eject ISO" (`CLIENT_DEVICE`). `Permissions.tsx`: permissions
  dialog (set here / inherited from, remove own ones, add with role, group and propagate;
  warnings for Administrator) from the VM actions, folders, clusters, datastores and the
  host page.
- Tested against the mock vCenter. To check on a real vCenter: `/folder` access through a
  load balancer or with a datacenter inside folders, very large downloads, and permission
  changes on objects where the signed-in user only has partial rights.

### Phase 18 — scheduled VM tasks, custom vCenter roles, CPU/memory settings (vim25, REST)
- **Client:**
  - `scheduled_tasks.rs`: `ScheduledTaskManager` (read from `ServiceContent`):
    `RetrieveEntityScheduledTask` + `ScheduledTask.info`, `CreateScheduledTask`,
    `ReconfigureScheduledTask`, `RunScheduledTask`, `RemoveScheduledTask`. Actions are a fixed
    list (power on / off, guest shutdown / restart, suspend, snapshot → `MethodAction` on the
    VM); schedules once (`OnceTaskScheduler`, must be in the future), every N days
    (`DailyTaskScheduler`) or every N weeks on chosen days (`WeeklyTaskScheduler`), times in
    UTC. Other schedulers (hourly, monthly, after startup) are listed but not edited. A task
    id is checked to belong to the VM before run / change / delete.
  - `permissions.rs`: `privilegeList` with labels from `AuthorizationManager.description`;
    `AddAuthorizationRole`, `UpdateAuthorizationRole`, `RemoveAuthorizationRole`
    (`failIfUsed=true`). Built-in roles are refused (409); privileges must be ones vCenter
    lists; role names 1–80 characters without `<>&`. `RemoveFailed` faults answer 409.
- **Server** (`platform/vim_access.rs`): `GET privileges`, `POST roles` (201 `{id}`), `POST /
  DELETE roles/{id}` (204), `GET / POST vms/{vm}/scheduled-tasks` (201 `{task}`), `POST /
  DELETE vms/{vm}/scheduled-tasks/{task}` (204), `POST …/{task}/run` (204). Changes audited
  with the answered status.
- **UI:** VM page tab "Scheduled tasks" (`ScheduledTasks.tsx`: list with next / last run and
  last error; create / edit with action, snapshot options and schedule in the browser's time
  zone, converted to UTC with weekdays moved across midnight; run now, enable / disable,
  delete). Menu entry "vCenter roles" (`Roles.tsx`: built-in roles viewable, create / clone /
  edit with a searchable privilege tree by group, delete custom roles). "Change CPU and
  memory" gains cores per socket (divisors of the vCPU count) and CPU / memory hot add, which
  change only while the VM is powered off (REST `PATCH hardware/cpu`, `hardware/memory`).
- Tested against the mock vCenter. To check on a real vCenter: scheduler fields as vCenter
  answers them for tasks made in the vSphere Client, time zones with daylight saving (the
  browser's current offset is used), and roles with privileges on parents (`onParent`).

### Phase 19 — customization specs, tag and library edits, VM register / unregister (REST, vim25)
- **Gateway:** a `{name}` path segment (`rules.rs`, `name_like`): 1–80 letters, digits, spaces
  and `-_.()+,@`, decoded first, so a slash, `%`, `?`, `#`, `..` or control character never
  matches. The forwarded path is encoded again segment by segment (`encode_path`).
- **Customization specs** (passwords never reach the browser):
  - REST: `GET …/customization-specs/{name}` with every password, secret and product key
    replaced by `(hidden)` in the gateway (`hide_secrets`); `DELETE …/{name}`; `POST
    …?action=import` (only reads: answers a create spec) and `POST …` (create); `PUT
    vcenter/vm/{vm}/guest/customization` (apply to a powered-off VM, used at its next power-on).
  - Not allowed: `PUT …/{name}` and `?action=export`, which would carry the spec's
    passwords through the browser.
  - vim25 `CustomizationSpecManager` (`customization.rs`): `DuplicateCustomizationSpec`,
    `RenameCustomizationSpec`, so copies keep their encrypted passwords inside vCenter. Routes
    `POST customization-specs/{name}/duplicate|rename` `{new_name}`.
- **Tags:** `PATCH cis/tagging/tag/{id}` and `category/{id}` (name, description).
- **Content libraries:** `GET/PATCH/DELETE content/local-library/{id}`, `PATCH
  content/library/item/{id}` (name, description), `POST
  content/subscribed-library/{id}?action=sync`.
- **VMs** (`vm_register.rs`): `RegisterVM_Task` (`.vmx` path checked, folder, resource pool,
  optional host) as `POST vms/register`; `UnregisterVM` on powered-off VMs (409 otherwise) as
  `POST vms/{vm}/unregister`. `InvalidPowerState` / `InvalidState` faults answer 409.
- **UI:** customization specs page: view settings, duplicate, rename, delete, import from a
  file (`Specs.tsx`). VM menu: "Customize guest OS" and "Remove from inventory" (powered off
  only). Tags and categories: edit name and description. Templates: edit an item, "Content
  libraries" dialog (edit / delete local libraries, sync subscribed ones, `Libraries.tsx`).
  Datastore browser: register a `.vmx` file as a VM.
- Tested against the mock vCenter. To check on a real vCenter: the REST spec detail's field
  names (any password field not named `*password*` / `*secret*` / `product_key` would show),
  importing files exported from another vCenter, and registering VMs on clusters without DRS
  (they need a host).

### Phase 20 — VM templates, custom attributes, disk consolidation, datastore / cluster rename (vim25)
- **VM templates** (`templates.rs`, routes in `vim_templates.rs`):
  - `GET templates`: every VM of the vCenter through a `ContainerView` (`CreateContainerView`
    on the root folder, `view`, then `DestroyView`), batched `config.template` reads, at most
    20 000 VMs. Each template: name, guest, vCPUs, memory, notes, folder.
  - `POST vms/{vm}/make-template` (`MarkAsTemplate`, powered-off VMs only, 409 otherwise);
    `POST templates/{vm}/convert` `{pool, host?}` (`MarkAsVirtualMachine`);
    `POST templates/{vm}/deploy` `{name, folder, pool, datastore?, host?, power_on}`
    (`CloneVM_Task`, answers `{task}`); `DELETE templates/{vm}` (`Destroy_Task`).
    Template routes refuse VMs that are not templates (409), so they never delete a VM.
  - The REST VM list already leaves templates out, so they only show on the Templates page.
- **Custom attributes** (`custom_fields.rs`, `CustomFieldsManager`): `GET/POST custom-fields`
  (for all objects, VMs or hosts), `POST/DELETE custom-fields/{key}` (rename, remove),
  `GET vms/{vm}/custom-values`, `POST vms/{vm}/custom-values/{key}` `{value}` (`SetField`, ≤ 1024
  characters, empty clears it; only attributes that apply to VMs). The audit log records the
  value's length, not the value.
- **Disk consolidation:** `GET vms/{vm}/consolidation` (`runtime.consolidationNeeded`), `POST
  vms/{vm}/consolidate` (`ConsolidateVMDisks_Task`).
- **Rename:** `POST rename/{Datastore|ClusterComputeResource}/{id}` `{name}` (`Rename_Task`;
  datastores ≤ 42 characters, clusters ≤ 80, no `/ \ %` or control characters).
- **UI:** Templates page tabs "Content libraries" / "vCenter templates" (deploy, convert,
  delete, `VmTemplates.tsx`); VM menu "Convert to template"; VM overview: amber banner with
  "Consolidate disks" and a "Custom attributes" card with a "Manage" dialog
  (`CustomAttributes.tsx`); Datastores and Clusters: "Rename". Shared folder / pool / datastore
  pickers in `Placement.tsx` (also used by "Register VM").
- Container view morefs are session-scoped (`session[…]…`), checked by their own validator.
- Tested against the mock vCenter. To check on a real vCenter: template listing time on very
  large inventories, deploying onto clusters without DRS (needs a host), and renaming a vSAN
  datastore.

### Phase 21 — VM questions, VM compatibility upgrade, bulk actions with input (vim25, REST)
- **VM questions** (`vm_admin.rs`, routes in `vim_vm_admin.rs`): `GET vms/{vm}/question`
  (`runtime.question`: id, text, choices, default; `null` when none) and `POST
  vms/{vm}/question` `{id, choice}` (`AnswerVM`). The answer is checked against the question
  pending now: another id answers 409, a choice it doesn't offer 400.
- **VM compatibility:** `GET vms/{vm}/compatibility` (`config.version`, the VM host's
  versions from `EnvironmentBrowser.QueryConfigOptionDescriptor`, newer ones that allow an
  upgrade, `config.scheduledHardwareUpgradeInfo`); `POST …/compatibility/upgrade` `{version}`
  (`UpgradeVM_Task`, powered-off VMs only, 409 otherwise); `POST …/compatibility/schedule`
  `{policy, version}` (`ReconfigVM_Task` with `scheduledHardwareUpgradeInfo`; `onSoftPowerOff`,
  `always`, or `never` to cancel). Only versions the host offers as newer are accepted.
- **Bulk actions with input:** `BulkAction.form` (a component reporting its value; `run` gets
  it). VM list "More": restart guest OS, suspend, reset, take snapshot (name, description,
  memory of running VMs), schedule a compatibility upgrade (the host's default version, or the
  newest when the VM already has it).
- **UI:** VM overview: amber banner when the VM waits for an answer (polled every 15 s) with
  an "Answer" dialog; the hardware version row shows the version's description, a scheduled
  upgrade and "Upgrade" / "Change" (`VmUpkeep.tsx`).
- Tested against the mock vCenter. To check on a real vCenter: the question texts and choice
  keys of real questions, and the descriptors' `upgradeSupported` flags on mixed-version
  clusters.

### Phase 22 — VCF workload domains, clusters and edge clusters (SDDC Manager)
Checked against the VCF API reference 5.2.5 (`DomainCreationSpec`, `NsxTSpec`,
`ClusterCreationSpec`, `ClusterUpdateSpec`, `ClusterExpansionSpec`, `ClusterCompactionSpec`,
`EdgeClusterCreationSpec`, `Validation`).
- **Validate first:** every create or change starts a validation (`POST …/validations`), polls
  it (`GET …/validations/{id}`, plain or `PageOfValidation`) and only starts the operation
  when it completed with `SUCCEEDED` (`FAILED_WITH_WARNINGS` counts as failed). Failed checks
  are shown with their message and remediation (`validation.ts`).
- **Clusters** (gateway rules, specs without passwords): `POST clusters/validations`, `POST
  clusters` (vSAN OSA / ESA, failures to tolerate, one VDS with management / vMotion / vSAN
  port groups and the NSX host overlay VLAN, free hosts and their NICs), `POST
  clusters/{id}/validations` + `PATCH clusters/{id}` (add hosts, remove hosts with optional
  force, rename), `PATCH {markForDeletion}` then `DELETE clusters/{id}`.
- **Workload domains and edge clusters** carry appliance passwords, so they go through
  `POST /api/platform/vcf-ops/{domains|edge-clusters}[/validations]` (`vcf_ops.rs`) and not
  the gateway (which still refuses `POST domains`, `edge-clusters`, `…/validations`):
  - the server drops every `*password*` / `*secret*` key the browser sent (except
    `bgpPeerPassword`, which only the user knows) and fills in random 16-character passwords
    (two of each: lower, upper, digit, `!@#$%^*`; starts with a letter) for the vCenter root,
    NSX Manager admin / audit, and edge root / admin / audit accounts;
  - they are never sent back or logged; SDDC Manager keeps them (Security → Password
    management) for lookup or rotation; the audit line names the operation and the object.
- **UI** (`Lifecycle.tsx`): Workload domains "Create workload domain" (vCenter, NSX VIP and three
  managers, sizes, first cluster); Clusters "Create cluster" and row actions add / remove hosts,
  rename, delete (type the name); Edge clusters "Create edge cluster" (size, HA mode, eBGP or
  static, ASN, MTU, tier-0 / tier-1 names, 1–8 nodes with management, TEP and two uplinks).
- Tested against the mock SDDC Manager. To check on a real one: the default edge cluster
  profile without `edgeClusterProfileSpec`, `storageSize` values, and specs on VCF 9.

### Phase 23 — VCF certificates, passwords and backups (SDDC Manager)
Checked against the VCF API reference 5.2.5 (`CsrGenerationSpec`, `CertificatesGenerationSpec`,
`CertificateOperationSpec`, `ResourceCertificateSpec`, `CertificateAuthorityCreationSpec`,
`CredentialsUpdateSpec`, `BackupConfigurationSpec`, `BackupSpec`).
- **Gateway answers hide secrets:** every SDDC Manager answer goes through `hide_secrets`, which
  replaces values of keys named like `password`, `secret`, `passphrase`, `apiKey` with
  `(hidden)` (backup location password, backup passphrase, CA secret, service user API keys).
- **Certificates** (Management → Certificates, `Security.tsx`): per workload domain, the
  certificates of SDDC Manager / vCenter / NSX Manager with expiry; certificate authority
  (Microsoft AD CS or OpenSSL: `PUT` / `PATCH` / `DELETE certificate-authorities`); generate CSRs
  (`PUT domains/{id}/csrs`) and view them; generate signed certificates with the CA
  (`PUT domains/{id}/certificates`); install (`PATCH … {operationType: INSTALL}`); upload a
  certificate signed elsewhere (`PUT …/resource-certificates/validations`, poll, then
  `PUT …/resource-certificates`; a pasted private key is refused in the browser).
- **Passwords** (Management → Passwords): `GET /v1/credentials` stays refused by the gateway;
  `/api/platform/vcf-ops/credentials` lists the accounts with every password removed by the
  server. Rotate (`PATCH /v1/credentials {operationType: ROTATE}`) and the auto-rotate policy
  (`UPDATE_AUTO_ROTATE_POLICY`, 1–365 days) take only resource names, types, account names and
  credential types: the server rebuilds the spec, so no password can be set from the browser.
  Rotation tasks are listed and can be cancelled (`DELETE credentials/tasks/{id}`). SDDC
  Manager service accounts are skipped. Each change is audited with its accounts.
- **Backups** (Management → Backups): SFTP location, user, password, SSH fingerprint and
  encryption passphrase (12+ characters, an upper case letter, two digits, a special
  character) via `PUT system/backup-configuration`; schedule and retention via `PATCH`; back up
  now via `POST backups/tasks`. Restores stay refused.
- Tested against the mock SDDC Manager. To check on a real one: the resource types SDDC Manager
  expects in CSR / certificate specs for NSX (`NSXT_MANAGER`) and SDDC Manager, and the
  certificate validation answer.

### Phase 24 — VCF upgrades, health checks, settings, licenses, users, cluster images
Checked against the VCF API reference 5.2.5 (`/v1/system/upgradables`, `UpgradeSpec`,
`PrecheckSpec` (deprecated in 5.2 but served), `HealthSummarySpec`, `HealthSummary`,
`DnsConfiguration`, `NtpConfiguration`, `DepotSettings`, `LicenseKey`, `User`, `Role`,
`PersonalityUploadSpec` / `PersonalityUploadSpecReferred`, `Cluster.managedObjectReferenceId`).
- **Upgrades** (Lifecycle → Upgrades, `Admin.tsx`): what each domain / cluster can be upgraded to;
  precheck (`POST system/prechecks`, polled at `system/prechecks/tasks/{id}`, sub-checks and
  errors shown; counts as a read); upgrade now or at a time (`POST upgrades`); planned and past
  upgrades with reschedule (`PATCH upgrades/{id}`).
- **Health checks** (Operations → Health checks): choose the checks and domains, start
  (`POST system/health-summary`), list; the report (a tar.gz) is downloaded through
  `GET /api/platform/vcf-ops/health-summary/{id}/data` (id checked, at most 128 MiB, the token
  stays on the server).
- **Settings** (Management → Settings): DNS (up to 3, primary first) and NTP (up to 5) servers,
  validated by SDDC Manager before `PUT`; the online depot account (`PUT` / `DELETE
  system/settings/depot`, password sent once, never read back).
- **License keys**: list with usage and expiry, add (key format checked), remove.
- **SDDC Manager users**: SSO users and groups and service accounts with their role (Admin,
  Operator, Viewer); add (`POST users`, an array), remove. Service accounts' API keys are hidden
  in every answer, the create answer included: copy them from SDDC Manager.
- **Cluster images** (Lifecycle → Cluster images): vLCM personalities; import from a cluster
  (`uploadMode: REFERRED` with the SDDC Manager vCenter id and the cluster's vCenter MoID in
  `clusterId` and `clusterMorId`); delete (`DELETE personalities?personalityId=`).
- Tested against the mock SDDC Manager. To check on a real one: which of `clusterId` /
  `clusterMorId` SDDC Manager reads, the `system/upgradables` component fields, the
  `sso-domains` answer shape, and the newer check-sets precheck API on VCF 9.

## Phase 25: host networking, host storage, datacenters and clusters

vim25 calls on the host's `configManager.networkSystem`, `datastoreSystem`, `storageSystem` and
`virtualNicManager`, through `/api/platform/vim/{vc}/hosts/{host}/…` (`vim_host_admin.rs`,
`host_network.rs`, `host_storage.rs`). Every change is audited.
- **Networking** (host → Networking tab, `HostConfig.tsx`): standard switches (add with uplinks
  and MTU, edit uplinks / MTU keeping the teaming and security policy read back, remove);
  port groups (add, change VLAN, remove); VMkernel adapters (add on a port group with static IP or
  DHCP, MTU and services; edit; change services; remove). The server refuses to remove the
  adapter carrying management, and to drop management from the last adapter that has it (409),
  so the host can't fall out of vCenter.
- **Storage** (host → Storage tab): datastores and adapters; rescan (all HBAs, then VMFS); new VMFS
  6 datastore on a whole free disk (`QueryAvailableDisksForVmfs`, then
  `QueryVmfsDatastoreCreateOptions` and `CreateVmfsDatastore`; the disk must be in the free list,
  and the dialog asks for its canonical name); mount NFS 3 or 4.1 (AUTH_SYS); unmount NFS when no
  VM is on it.
- **Datacenters and clusters** (Inventory → Clusters): new cluster (HA and DRS on) in a
  datacenter's host folder; delete an empty cluster; list, create and delete datacenters (a
  datacenter holding hosts or clusters is refused).
- Names, VLANs (0–4095), IPv4 / masks, MTU (1280–9000), disk paths and NFS hosts and exports are
  checked on the server.
- Tested against the mock vCenter. To check on a real one: the `UpdatePortGroup` and
  `UpdateVirtualSwitch` specs read back from the host, and the VMFS create spec on a disk with
  existing partitions.

## Phase 26: storage policies, alarm definitions, datastore clusters

Checked against the vSphere Web Services API and Storage Policy API references (9.1):
`AlarmSpec` / `AlarmInfo`, `MetricAlarmExpression`, `AlarmTriggeringAction` (+ `TransitionSpec`),
`SendEmailAction`, `AlarmSetting`, `Folder.CreateStoragePod`,
`StorageResourceManager.ConfigureStorageDrsForPod_Task`, `StorageDrsConfigSpec` /
`StorageDrsPodConfigSpec` / `StorageDrsSpaceLoadBalanceConfig`, `StoragePodSummary`,
`PbmServiceInstanceContent`, `PbmCreate` / `PbmUpdate` / `PbmDelete` / `PbmRetrieveContent`,
`PbmCapabilityProfileCreateSpec` / `UpdateSpec`, `PbmCapabilitySubProfile`, `PbmCapabilityInstance`.
Routes in `vim_policy_admin.rs`; client in `alarm_defs.rs`, `storage_pods.rs`, `pbm.rs`. Every
change is audited.
- **Alarm definitions** (Inventory → Alarm definitions, `PolicyAdmin.tsx`): the alarms defined on
  the root folder with what they watch, trigger kind and email; turn on / off, rename and describe
  (`ReconfigureAlarm` with the spec read back, triggers and actions kept); new CPU / memory usage
  alarm on VMs or hosts with warning / alert levels, duration and optional email (counter ids
  looked up by name); remove. Built-in alarms (`systemName`) are refused removal (409).
- **Storage policies**: rules of each policy (all rule sets, any namespace); new vSAN policy
  (failures to tolerate, RAID-1 or RAID-5/6, stripes, space reservation, force provisioning);
  edit name / description, and vSAN rules when the policy has only those; delete (an in-use
  policy's fault is shown). Policies vCenter created are read only. SPBM is called at
  `/pbm/sdk` with the vim25 session in the `vcSessionCookie` SOAP header; no other credential.
- **Datastore clusters** (Storage → Datastore clusters): list (container view) with datacenter,
  datastores, usage and Storage DRS; create in a datacenter with datastores and Storage DRS
  settings; add / take out datastores (`MoveIntoFolder_Task`); Storage DRS on / off, automation
  (manual / fully automated), space threshold (50–100 %), interval; delete an empty one.
- Tested against the mock vCenter. To check on a real one: the SPBM path (`/pbm/sdk`; govmomi
  uses `/pbm`) and SOAPAction version (`urn:pbm/2.0`), the vSAN capability ids and the
  `replicaPreference` strings, and that vCenter sends the email action on the red transitions.

## Phase 27: vSAN, vSphere Lifecycle Manager images, vCenter certificates

Checked against the vSphere Automation API reference (9.1.2) pages for `esx/settings/clusters/{cluster}/software`
(`get`, `scan$Task`, `apply$Task` with `ApplySpec {commit, hosts, accept_eula}`), `.../software/compliance`
(`ClusterCompliance`, `ComplianceStatus`), `vcenter/certificate-management/vcenter/tls` (`get`, `set`
`Spec {cert, key, root_cert}`, `renew {duration}`, `replace-vmca-signed` `ReplaceSpec`) and
`.../trusted-root-chains` (`list`, `get`, `create` `CreateSpec {cert_chain {cert_chain}, chain}`, `delete`);
the govmomi bindings for vLCM drafts (`software/drafts`, `base-image`, `components`, `commit`,
`enablement/software`) and `depot-content/base-images`; and govmomi `vsan/types` for
`VsanQueryVcClusterHealthSummary` / `VsanClusterHealthSummary` / `Group` / `Test`, `VsanQuerySpaceUsage` /
`VsanSpaceUsage`, `VsanClusterGetConfig` / `VsanConfigInfoEx`, `VsanClusterReconfig` / `VimVsanReconfigSpec`.
- **Cluster page** (`/vsphere/clusters/<vc>/<cluster>`, `ClusterDetail.tsx`; cluster names link to
  it; VCF clouds get Inventory → vCenter clusters): overview with HA, DRS and hosts.
- **vSAN tab**: capacity (total, free, promised to thin disks); health tests by group with a
  re-run (`fetchFromCache=false`); services (deduplication and compression, performance service,
  guest TRIM/UNMAP, encryption shown) with an edit that runs `VsanClusterReconfig` (`modify=true`,
  only the changed parts) and follows the vCenter task. Client `vsan.rs`, routes in
  `vim_policy_admin.rs` (`/api/platform/vim/<vc>/clusters/<id>/vsan/{health,space,settings}`). The
  vSAN API is called at `/vsanHealth` with the vim25 session cookie; the SOAPAction version is read
  from `/sdk/vsanServiceVersions.xml` (falls back to the vim25 version).
- **Image and updates tab** (vLCM, through the vCenter REST gateway rules): desired image (ESXi
  version, vendor add-on, components), compliance (status, impact, hosts per state, warnings and
  errors), check compliance, remediate all non-compliant hosts or one (EULA must be accepted),
  change the ESXi version from the depot's base images (draft → base image → commit, the draft is
  discarded on failure), remove a component, discard unfinished drafts, and turn image management
  on for a baseline-managed cluster (confirmation that it cannot be undone). Tasks are followed at
  `cis/tasks/<id>`. Stage, check and export are not exposed.
- **vCenter certificates** (`/vsphere/certificates`, `VcenterCertificates.tsx`; Inventory →
  Certificates on vCenter clouds; on VCF, SDDC Manager's certificate page stays the way to change
  them): machine SSL certificate details with days left; renew (1–730 days), replace with a
  VMCA-signed certificate, replace with a custom certificate and key (PEM checked in the browser;
  the key is sent through the server only, never logged or shown); trusted root chains: view, add
  (bundle split into PEM certificates, optional id), remove. Each change warns that vCenter
  services restart.
- All changes audited (gateway and vim25 audit lines). Tested against the mock vCenter. To check
  on a real one: the vSAN SOAPAction version, the health test fields and that `VsanClusterReconfig`
  returns a plain vim25 task; vLCM task ids in `cis/tasks`; the renew body.

## Phase 28: VM devices, Fault Tolerance, console screenshot, OVF export

Checked against the vSphere Automation API reference (9.1.2): `vcenter/vm/{vm}/hardware/serial`
(list, get `Info`, create `CreateSpec {backing {type, file, host_device, pipe, no_rx_loss,
network_location, proxy}, start_connected, yield_on_poll, allow_guest_control}`, update, delete,
connect / disconnect; `BackingType` values) and `vcenter/ovf/library-item` (create:
`{source {type, id}, target {library_id}, create_spec {name, description}}` →
`{succeeded, ovf_library_item_id, error}`); and govmomi `vim25/types` for `CreateScreenshot_Task`,
`CreateSecondaryVMEx_Task`, `TurnOffFaultToleranceForVM_Task`, `VirtualUSBXHCIController`,
`VirtualPCIPassthroughVmiopBackingInfo`, `HostConfigInfo.sharedPassthruGpuTypes`,
`VirtualMachineRuntimeInfo.faultToleranceState` and the `VirtualMachineConfigSpec` field order
(`deviceChange` before `memoryReservationLockedToMax`). Client `vm_devices.rs`, routes
`vim_vm_devices.rs`; serial ports and OVF export go through the vCenter REST gateway rules.
- **VM page → Other devices** (`VmDevices.tsx`):
  - Fault Tolerance state; turn on (vCenter places the secondary) and off.
  - Serial ports: add, edit and remove (VM powered off), connect / disconnect (powered on);
    network (`telnet://:2001`, `tcp://host:port`, optional serial port concentrator), datastore
    file, named pipe or host device, each checked in the browser.
  - A USB 3 controller (one per VM) and NVIDIA vGPUs with a profile the VM's host offers (the
    same change reserves all VM memory, as vGPUs need; the server refuses a profile the host
    doesn't list); remove either.
- **Actions → Console screenshot**: vCenter writes a PNG next to the VM's files, the server reads
  it back through the datastore HTTP access (at most 16 MiB, checked to be a PNG), deletes it and
  answers the image; shown with a download link and "Take again".
- **Actions → Export as OVF to a library**: captures the VM as an OVF package in a local content
  library; vCenter's error list is shown when it refuses (for example a name already in use).
- Not done: vTPM and VM encryption (they need a key provider set up in vCenter; Rassvet has no key
  provider pages yet) and PCI passthrough of whole devices (DirectPath I/O).
- All changes audited. Tested against the mock vCenter. To check on a real one:
  `CreateSecondaryVMEx_Task` without a spec (vCenter picks the secondary's host and datastores),
  where `CreateScreenshot_Task` writes the file, and the vGPU profiles' names on the host.

## Security audit of the VMware phases (after Phase 28)

Reviewed the server (gateways, sessions, CSRF, audit, TLS, limits), the vSphere and VCF client
crates (SOAP building, XML parser, cookies, datastore paths, size limits) and the VMware pages
(XSS, secrets in the browser, confirmations). Nothing Critical or High. Fixed:

- **Cross-cloud**: a request for a cloud the session is no longer signed in to answered with the
  session's active cloud (`platform::resolve`); it is now refused (401). Two clouds can share ids
  (every `vcenter` cloud's vCenter is `vc`), so a stale tab could have acted on the wrong one.
- **Audit log injection**: audit fields (path, user, error) have control characters escaped and are
  cut at 512 characters, so a newline in a request can't forge an audit record.
- **Customization spec import**: the imported spec (passwords, product key) came back to the
  browser and was cached under the file's text. Import is now one server call,
  `POST /api/platform/vsphere-spec-import/{vc}` (no name: preview with secrets hidden; with a name:
  import and create); the gateway no longer allows `customization-specs?action=import` or create.
- **Secrets in vCenter answers**: every GET through the vCenter gateway goes through
  `hide_secrets` (not only customization specs), and `private_key` is hidden too (vCenter and VCF).
- **Console screenshot**: only a `.png` directly in the VM's own folder on its datastore is read,
  and it is deleted only after it proved to be a PNG (a wrong answer could otherwise have made
  Rassvet delete another file or folder); the download gives up after 60 s.
- **Debug output**: `Session`, `VimSession` and VCF `Tokens` print their secrets as "(hidden)".
- **XML**: element and attribute names may only hold XML name characters (they are written back).
- **Pages**: Power on, Shut down / Restart guest OS and Suspend ask for confirmation; deleting a
  VM needs its name typed (bulk: "delete"); the remote console only follows `vmrc://` links; the
  screenshot request carries the tab's cloud; sign-in mutations aren't kept in the query cache;
  VCF dialogs re-check `canSubmit` on Enter.

Known and accepted: Rassvet has no roles of its own (each user acts with their own vCenter /
SDDC Manager privileges); content library import from a URL blocks only literal local addresses
(vCenter fetches the URL, with the user's privileges); the CSP allows frames from any http(s)
origin for the OpenStack noVNC console; compiled-in extensions are trusted code; no per-session
limit on concurrent datastore transfers.

## Phase 29: VCF 5.2 and 9.x

Rassvet supports the two current VCF release lines: 5.2 (VMware Cloud Foundation API reference
5.2.x, the newest 5.2.5) and 9.x (renamed SDDC Manager API reference, 9.0 – 9.1.2). Compared
operation by operation (the two operation indexes against every SDDC Manager call Rassvet makes,
the gateway rules and the `vcf_ops` calls):

- Every endpoint Rassvet calls exists in both, except `POST /v1/system/prechecks` and
  `GET /v1/system/prechecks/tasks/{id}`: deprecated in 5.2, removed in 9.0. Upgrade prechecks now
  use check sets, which both have: `POST /v1/system/check-sets/queries`
  (`{checkSetType: "UPGRADE", domains: [{domainId}]}` → `{queryId, resources [{resourceId,
  resourceType, resourceName, resourceVersion, domain, checkSets [{checkSetId, checkSetName}]}]}`),
  `POST /v1/system/check-sets` (`{queryId, resources [... checkSets [{checkSetId}]]}` → task, whose
  id is the run id) and `GET /v1/system/check-sets/{runId}` (`status` IN_PROGRESS /
  COMPLETED_WITH_SUCCESS / COMPLETED_WITH_FAILURE, findings in `validationResult` — nested errors
  and notifications with remediation text). The old precheck rules are gone from the gateway.
- Deprecated in 9.1 but still served (so kept): edge clusters (`/v1/edge-clusters`), DNS and NTP
  configuration (`/v1/system/dns-configuration`, `/v1/system/ntp-configuration`) and per-upgrade
  prechecks (`/v1/upgrades/{id}/prechecks`). They will need replacing when Broadcom removes them.
- Removed in 9.x and never used by Rassvet: the Aria / vRealize endpoints (`vrslcm`, `vrops`,
  `vrli`, `vras`, `wsas`) and AVNs.
- **Upgrades → Run precheck**: lists the domain's upgrade check sets per resource (vCenter Server,
  clusters, ...), those of the upgraded cluster (or the whole domain) ticked; runs the chosen ones
  and shows each finding with its severity and remediation.
- **Overview → components**: the SDDC Manager version is shown; a release other than 5.2 or 9.x
  is flagged as not supported.
- Tested against the mock SDDC Manager answering as 5.2.1, 9.0.0 (old precheck path 404) and
  4.5.2 (flagged). To check on a real 9.x: the check set names and resource types the query
  answers, and the `validationResult` layout of a failed run.

## Phase 30: key providers, VM encryption, vTPM

Checked against the vSphere Automation API reference (`vcenter/crypto-manager/kms/providers`:
list `[{provider, type, health}]`, create `{provider, constraints {tpm_required}}`, get, delete,
`?action=export` `{provider, password}` → `{type, location {url, download_token {token}}}`) and
govmomi (`vapi/crypto` — the export download is a GET with `Authorization: Bearer <token>`;
`crypto/manager_kmip.go`; `vim25/types` for `ListKmipServers` / `KmipClusterInfo`, `MarkDefault`,
`GenerateKey` / `CryptoKeyResult`, `CryptoSpecEncrypt` / `CryptoSpecDecrypt`,
`VirtualDeviceConfigSpec.profile` / `.backing.crypto`, `VirtualMachineConfigSpec` order
`deviceChange … vmProfile … crypto`, `VirtualTPM`). Client `crypto.rs`, routes `vim_crypto.rs`.

- **vCenter → Key providers** (`KeyProviders.tsx`): every provider (`ListKmipServers`: standard
  KMIP with its servers, native, Trust Authority), the default, health (REST), whether a native
  provider was backed up and whether it needs hosts with a TPM.
  - Add a native key provider (optionally TPM hosts only).
  - Back up a native provider: the server asks vCenter to export it with a password (8 to 256
    characters, typed twice), follows the download location only if it is on the same vCenter
    (scheme, host and port; it carries a token), reads at most 1 MiB and hands the `.p12` to the
    browser. The password is never logged; the gateway refuses `?action=export` and `import`.
  - Make a provider the default (`MarkDefault`); delete a native one (name typed).
  - Standard KMIP servers, their trust and restoring a native backup: Phase 31. Trust
    Authority clusters are not done.
- **VM → Security and devices** (`VmSecurity.tsx`, the former "Other devices" tab):
  - Encryption state (VM files, which disks, key provider). Encrypt (VM powered off, no
    snapshots) with a key of the default or a chosen provider: "VM files only", or "VM files and
    disks" with an encryption storage policy (the VM home and every disk get it; vCenter's
    "VM Encryption Policy" is picked when present). Decrypt: the VM and every encrypted disk are
    decrypted and go back to the datastore's default policy (refused while the VM has a vTPM).
  - vTPM: add (EFI firmware, VM off; a VM not encrypted has its files encrypted in the same
    change with a key of the default provider), remove (its secrets are lost).
- All changes audited. Tested against the mock vCenter. To check on a real one: the
  `managementType` and `hasBackup` values of native providers, the export download URL, and that
  vCenter accepts the encrypt and decrypt specs with the disks echoed back as read.

## Phase 31: standard key providers (KMIP), trust, native backup restore

Sources: govmomi `vim25/types` (`RegisterKmipServer` / `KmipServerSpec` / `KmipServerInfo` field
order, `UpdateKmipServer`, `RemoveKmipServer`, `UnregisterKmsCluster`,
`RetrieveKmipServersStatus_Task` → `ArrayOfCryptoManagerKmipClusterStatus`,
`RetrieveKmipServerCert` → `CryptoManagerKmipServerCertInfo`, `UploadKmipServerCert`,
`RetrieveClientCert`, `GenerateSelfSignedClientCert`, `UpdateSelfSignedClientCert`,
`GenerateClientCsr`, `UpdateKmsSignedCsrClientCert`, `UploadClientCert`), `crypto/manager_kmip.go`
(status from the provider's `KmipClusterInfo`), and the vSphere Automation API
`crypto-manager/kms/providers?action=import` (`{config (bytes), password, constraints, dry_run}`
→ `{provider, type, export_time, constraints}`). Client `kmip.rs`, routes `vim_kmip.rs`, UI
`KmipServers.tsx`.

- **Key providers → Add standard key provider**: name, first KMIP server (name, address, port,
  optional proxy, user name and password). Adding a server to a new provider name creates it.
- **Servers and trust…** (standard providers): each server's connection, whether vCenter trusts
  it and it trusts vCenter, certificate expiry; vCenter's client certificate.
  - Add, edit (not rename) and remove servers; delete the provider (name typed).
  - vCenter trusts a server: Rassvet shows the certificate the server presents (fingerprint,
    subject, issuer, validity). On "Trust", the server asks for the certificate again and uploads
    it only if the fingerprint is still the one shown; otherwise 409. Or trust a pasted CA
    certificate (PEM).
  - The servers trust vCenter: new self-signed client certificate (made active, shown to copy or
    download), CSR (shown), the signed certificate (pasted), a certificate and private key
    (pasted), or download the current one.
- **Restore backup…**: a `.p12` (at most 1 MiB) and its password. "Check the file" runs a dry run
  that shows the provider name, backup time and TPM constraint; "Restore" is enabled only after
  it. Dry runs are not audited; restores are.
- Validation on the server: provider and server names, host name or IP, ports, PEM text (64 KiB),
  base64 file. Passwords and private keys are only passed to vCenter: not answered, not logged
  (checked in the server log). All changes audited.
- Tested against the mock vCenter (API and UI). To check on a real vCenter: that
  `RegisterKmipServer` alone creates a new standard provider, the fingerprint format of
  `certInfo`, that the status task answers through `info.result` as read here, and the import
  answer for a real backup. A KMIP server address is reached by vCenter, not by Rassvet.

## Phase 32: DirectPath I/O (PCI passthrough)

Sources: govmomi `vim25/types` (`HostPciDevice`, `HostPciPassthruInfo` / `HostSriovInfo`,
`HostPciPassthruConfig` / `HostSriovConfig`, `UpdatePassthruConfig` on `HostPciPassthruSystem`,
`QueryConfigTarget` → `ConfigTarget.pciPassthrough` / `dynamicPassthrough`,
`VirtualPCIPassthroughDeviceBackingInfo`, `VirtualPCIPassthroughDynamicBackingInfo`,
`VirtualPCIPassthroughAllowedDevice`, `VirtualMachineConfigSpec.memoryReservationLockedToMax`)
and `govc device.pci.add` (backing built from `QueryConfigTarget`: `id`, `deviceId` in hex,
`systemId`, `vendorId`). Client `passthrough.rs`, routes `vim_passthrough.rs`, UI `DirectPath.tsx`.

- **Host → PCI devices** tab: address, device, vendor and ids, passthrough state (on, off,
  "on/off after reboot", not supported), SR-IOV virtual functions; only devices that can be
  passed through by default. Turn passthrough on or off (warning not to pass through devices ESXi
  needs), set SR-IOV virtual functions (0 to the device's maximum). Changes apply when the host
  reboots, which the page says.
- **VM → Security and devices → PCI passthrough**: the VM's DirectPath and Dynamic DirectPath
  devices; add one the VM's host offers (powered off), remove. The server asks vCenter for the
  host's devices and builds the backing from vCenter's answer, never from the browser; adding
  turns on "reserve all guest memory", which passthrough needs.
- Validation: PCI ids (`0000:3b:00.0`), SR-IOV only on SR-IOV devices, passthrough only on
  capable devices, no duplicate DirectPath device. All changes audited.
- Tested against the mock vCenter (API and UI). To check on a real vCenter: the signed `short`
  ids converted to hex, `QueryConfigTarget` with the VM's host, and the Dynamic DirectPath backing.

## Final version: remaining MVP phases, and later work

User decision (2026-12-17): finish the important features now, without waiting for answers;
the less important ones are listed here and done after the final version.

Defaults taken where questions are still open (each can be changed later):
- **NSX sign-in** (Q2): per VCF cloud, `nsx_auth = "user"` (default: the user's own VCF SSO
  account, as for vCenter) or `"service"` (an NSX account from `rassvet.toml`, its password in a
  file, kept on the server).
- **VCF versions**: 5.2 and 9.x (Phase 29).
- **Look-alike menu pairs**: renamed ("Clusters (SDDC Manager)" / "Clusters (vCenter)"); since Phase 39 they are
  menu groups of their own instead (**SDDC Manager**, **vCenter**, **NSX**), so no menu label has brackets.

### Remaining MVP phases (in order)
- Phase 33: VCF 9.1 deprecations: drop unused rules, vCenter appliance DNS / NTP settings,
  deprecation notice on the SDDC Manager DNS / NTP page for 9.1 and later.
- Phase 34: roles inside Rassvet (viewer / operator / admin per cloud, enforced by the server).
  Replaced by Phase 39.
- Phase 35: NSX management (segments, tier-1 and tier-0 gateways, distributed firewall, edge
  clusters from NSX, which replaces the SDDC Manager edge cluster API deprecated in 9.1).
- Phase 36: SR-IOV network adapters on VMs (completes Phase 32).
- Phase 37: SR-IOV on NSX segments; VCF Operations alerts and resource health.
- Phase 38: products outside the core of VCF become extensions (VCF Operations).
- Phase 39: roles from the platform (vCenter privileges, SDDC Manager roles), User and Admin
  screens; `[cloud.access]` removed.

### Later (after the final version)
- VCF Operations: metrics charts, capacity and what-if, reports, alert definitions and
  symptom editing, assigning alerts to other users (Phase 37 covers alerts and health).
- Distributed switch advanced settings: LACP, NetFlow, port mirroring, traffic filtering and
  marking, network I/O control.
- vSphere Trust Authority key providers and trusted clusters.
- Content library: download OVF / OVA items to the user's computer.
- vSphere Replication and Site Recovery Manager.
- Host profiles, Auto Deploy, image builder.
- vSAN: stretched clusters and witness, fault domains, file services, encryption, ESA settings.
- NSX beyond the MVP: load balancers (NSX ALB / Avi), VPN, NAT rules UI, gateway firewall, IDS/IPS,
  VPCs and projects (VCF 9), federation.
- VCF: identity providers (deprecated in 9.1, moved to VCF Operations), ALB clusters (deprecated),
  version aliases, offline bundle upload, VCF Installer / bring-up, VCF fleet management (9.x).
- Kubernetes (VKS extension): TKG cluster create and upgrade, VM classes, content libraries for
  namespaces, Harbor.
- SDDC Manager roles given through SSO groups, read directly (needs the SSO group membership
  API; today they are found through the vCenter admin check).
- HCX (#26, excluded by the user).
- Tests on real vCenter / ESXi / VCF (#27; needs lab access), and the "to check on a real
  vCenter" notes of each phase.

## Phase 33: VCF 9.1 deprecations, vCenter appliance DNS / NTP

Checked against the SDDC Manager API 9.1 operation index (operations marked Deprecated) and the
vSphere Automation API (9.1): `appliance/networking/dns/servers` (`{mode: dhcp | is_static,
servers}`), `appliance/ntp` (array of servers; PUT `{servers}`), `appliance/timesync`
(`DISABLED | NTP | HOST`).

- Deprecated SDDC Manager calls Rassvet made, and what happened to each:
  - `upgrades/{id}/prechecks`: allowed by the gateway but never used (prechecks use check sets
    since Phase 29); the rules are removed.
  - `system/dns-configuration`, `system/ntp-configuration`: no replacement is named. Kept (still
    served); the Settings page says they are deprecated when SDDC Manager is 9.1 or later, and
    points to the new **vCenter appliance** page for each vCenter's own settings.
  - `edge-clusters`: "use vCenter or NSX"; Phase 35 reads edge clusters from NSX.
  - `domains/{id}/csrs/downloads` (deprecated): not used.
- **vCenter appliance** page (vCenter and VCF menus): DNS servers (DHCP or static, 1 to 8 IP
  addresses), time synchronization (NTP servers, the ESXi host, off) and NTP servers (1 to 8 host
  names or addresses). The gateway allows only these three appliance paths (test
  `appliance_time_and_dns_only`); changes are audited.
- Tested against the mock vCenter and the mock SDDC Manager answering 9.1.0.

## Phase 34: roles inside Rassvet

Replaced by Phase 39: `[cloud.access]` is now ignored (with a start-up warning).

Rassvet already passes every call as the signed-in user, so vCenter and SDDC Manager permissions
always apply. `[cloud.access]` (vCenter and VCF clouds only; rejected on OpenStack clouds, which
keep Keystone roles) narrows what Rassvet itself lets a user do:

- `admin` (the default without the table): everything. `operator`: reads, plus VM power and guest
  power, console tickets, CD/DVD connect / disconnect, snapshots (create, revert, delete), VM
  questions and alarm acknowledgement. `viewer`: reads, including gateway POSTs marked read-only.
  `none`: sign-in is refused (403) and every platform / extension call too.
- Lists `admins`, `operators`, `viewers`: user names (case-insensitive, `DOMAIN\user` = `user@domain`),
  `*@domain` or `*`; the highest listed role wins, `default_role` applies to everyone else.
  Malformed patterns stop Rassvet at start-up.
- Enforced in the session layer before routing (`platform::roles::allows`), on the decoded path,
  reusing the gateway rule tables for reads. Extension changes (`/ext/`) are admin only.
- `/session` returns `access_role`; the user menu shows it and pages show a notice for viewer and
  operator. Refused calls answer 403 with the role and what it lacks.
- Tests: `platform::roles` (matching, viewer / operator allowlists, encoded paths) and
  `config::parses_access`; checked live against the mock vCenter with a viewer and an operator.


## Phase 36: SR-IOV network adapters on VMs

Checked against the vSphere Web Services API (govmomi `types.go`): `VirtualSriovEthernetCard`
(`allowGuestOSMtuChange`, `sriovBacking.physicalFunctionBacking` as a
`VirtualPCIPassthroughDeviceBackingInfo`), `ConfigTarget.sriov` (`VirtualMachineSriovInfo`:
`pciDevice`, `systemId`, `virtualFunction`, `pnic`), `ConfigTarget.network` and
`ConfigTarget.distributedVirtualPortgroup`.

- Routes (vim25, audited): `GET /{vc}/vms/{vm}/sriov-options` (physical functions that are not
  virtual functions, standard `Network` port groups, distributed port groups other than uplinks,
  all from `QueryConfigTarget` for the VM's host), `GET/POST /{vc}/vms/{vm}/sriov-nics`
  `{physical_function, network, guest_mtu_change}`, `DELETE /{vc}/vms/{vm}/sriov-nics/{key}`.
- The device is built only from vCenter's answer (PF id, device id, system id, vendor id; the
  switch UUID of a distributed port group); a PF or port group the host doesn't offer is a 400.
  ESXi assigns the virtual function at power-on. `memoryReservationLockedToMax` is set, as for
  DirectPath.
- UI: **SR-IOV network adapters** under the VM's Security and devices tab (add with physical
  function, port group and guest MTU change; remove); disabled while the VM is powered on.
- NSX segments (Phase 37): NSX segments on a distributed switch (`backingType` `nsx`, since
  vSphere 7.0; `segmentId`) are offered as **NSX segments** and connect with the same
  distributed port backing (`switchUuid`, `portgroupKey`). N-VDS (opaque) networks are not
  offered: NSX 4.2 "Feature Support in a vSphere Distributed Switch Enabled to Support NSX"
  lists SR-IOV as unsupported on N-VDS. The DVX backing (`dvxBackingInfo`) is not used.
- Tests: `passthrough::sriov_options_and_nics`; checked against the mock vCenter (API and UI).

## Security audit 2 (phases 29–38 and the system-scope admin token)

Reviewed: roles, the VMware extension contract and VCF Operations, vim25 key providers /
encryption / DirectPath, NSX, and the OpenStack system-scope token commit. No high-severity
problems. Fixed:

- Medium: roles were matched on the user name as typed, so an alias (`CORP\bob`, a bare name)
  could miss a lower listing and get `default_role`. Now the name vCenter confirms
  (`GET /api/session`; on VCF, from the linked vCenters) is used; an unconfirmed name gets at
  most viewer (`roles::role_of`). `default_role` defaults to viewer once `[cloud.access]` exists.
- Medium: with `nsx_auth = "service"` the service password went to whatever VIP FQDN the SDDC
  Manager listed. Every NSX sign-in now needs `nsx_urls` or `vcenter_domains`
  (`may_sign_in_to_nsx`), and `nsx_urls` no longer widens the vCenter rule.
- Low: role `none` sign-ins now end the platform sessions they opened; NSX service-account
  renewal logs out the old session and runs at most once a minute; password files are opened
  once, must be regular files and are read with a bound; starting an SDDC Manager check-set
  run is a change (audited, not for viewers); strict `%XX` decoding in role checks; plain
  `http://` URLs are warned about at start-up.
- OpenStack (low): deleting the project the session works in is refused again on system-scope
  admin pages; `admin_scope = "project"` also stops system tokens held by stored sessions;
  admin calls log which token scope did the work.
- Dependencies (`cargo audit`): `rsa` (RUSTSEC-2023-0071), `curve25519-dalek`
  (RUSTSEC-2026-0620) and `crypto-bigint` come in through `ssh-key`, used only to generate key
  pairs: no RSA decryption or signing of outside input, and the AVX-512 backend is not built on
  stable Rust. To update when `ssh-key` 0.7 is released. `chrono` and `unsafe-libyaml`
  (via `serde_yaml`) are marked unmaintained, with no fix available.

## Phase 38: optional products as extensions

Rassvet's core covers the components every VCF instance has: SDDC Manager, vCenter Server, ESXi,
vSAN and NSX. Optional products deployed beside them are extensions, compiled in by feature and
shown only where they serve the cloud: VKS (`extensions/vks`, Phase 5) and now VCF Operations
(`extensions/vcf-operations`, an optional appliance; Aria Operations on 5.2). Key providers stay
in core: they are configured through vCenter's own API, whatever KMS product is behind them.

- VMware extension contract additions (`crates/ext-api`): `Extension::vmware_sign_in` (user
  name, password lent for the call, `SignInApi::may_send_password` with the cloud's
  `vcenter_domains` rule, `SignInApi::sddc_get` limited to `Extension::sddc_paths`, the cloud's
  HTTP client) returning a state kept per extension in the user's session (`VcfLogin.ext` /
  `VsphereLogin.ext`, server side only); `vmware_sign_out` with that state; `VmwareContext::
  state` / `set_state` / `audit` / `http`; `Extension::operator_routes` for `[cloud.access]`
  (`platform::roles::allows` checks `/ext/<id>/...` against them). Extension settings
  (`[cloud.extensions.<id>]`) are accepted on VMware clouds.
- `extensions/vcf-operations` (feature `ext-vcf-operations`, default on): the Phase 37 behaviour
  behind its own API (`/api/ext/vcf-operations/info`, `alerts`, `alerts/{id}/detail`,
  `alerts/{id}/actions`, `alerts/{id}/notes`, `resources`) instead of a raw Suite API gateway:
  ids validated, actions and health filters from fixed lists, symptoms and recommendations
  assembled on the server. Settings: `enabled`, `url`, `auth` (user | service), `user`,
  `password_file`, `auth_source`; on for VCF clouds by default, on vCenter clouds only with
  `url`. Operators may use alert actions and notes.
- Removed from core: `operations_*` settings, `platform/ops.rs`, `/api/platform/operations*`,
  the core page. Rassvet builds and runs without the extension (`--no-default-features`).
- Tests: extension settings, discovery answers, action and filter validation; roles with an
  extension's operator routes; checked against the mock Suite API and SDDC Manager (9.x
  discovery, domain guard, user and service mode, token renewal saved in the session, token
  release at sign-out, operator / viewer roles) and in the browser.

## Phase 37: VCF Operations

Moved into an extension by Phase 38 (settings and paths below are the Phase 37 ones).

Checked against the VCF Operations (Aria Operations) Suite API reference 8.18 / 9.0
(`auth/token/acquire` / `release`, `alerts`, `alerts/query`, alert actions, notes,
`alerts/contributingsymptoms`, `alertdefinitions`, `recommendations`, `resources`) and the SDDC
Manager API (`/v1/vcf-management-components` on 9.x, `/v1/vropses` on 5.2).

- Client `crates/clients/ops`: `POST /suite-api/api/auth/token/acquire` (`username`,
  `password`, optional `authSource`) gives a token sent as `Authorization: OpsToken <token>`;
  released at sign-out. Only `/suite-api/api/` paths (never `auth/`); answers bounded to
  16 MiB; error `message` shown to the user; `Debug` hides the token.
- Found at VCF login: load balancer FQDN (else first node) from the SDDC Manager, or
  `operations_url`. `operations_auth = "user"` (default: the password only goes within
  `vcenter_domains` or to an explicit `operations_url`) or `"service"` (`operations_user`,
  `operations_password_file`); `operations_auth_source` for LDAP / AD users. A failure is shown
  on the page and never fails the VCF sign-in.
- An ended token (401): the service account signs in again once and retries; user accounts get
  a 403 saying to sign in again. The cloud is never signed out.
- `GET /api/platform/operations-info`; gateway `ANY /api/platform/operations/{*path}` with
  `platform::ops::RULES`: reads of versions, alerts, symptoms, definitions, recommendations,
  resources; `POST alerts/query` (a read); `POST alerts?action=suspend|cancel|takeownership|
  releaseownership` (`{"uuids": [...]}`); notes add / delete. Changes are audited; roles inside
  Rassvet: viewers read and query, operators also use alert actions and notes.
- UI **VCF Operations** (Operations menu group): Alerts (active / all, criticality filter,
  resource names, details with symptoms and recommendations in priority order, notes, take /
  release ownership, suspend for N minutes, cancel) and Resource health (needs attention, by
  health colour, health / risk / efficiency scores).
- Tests: client (token sign-in, header, path limits, refused sign-in, error bodies), gateway
  rules, roles; checked against a mock Suite API and SDDC Manager (9.x discovery, 5.2 fallback,
  domain guard, both modes, token expiry) and in the browser.

## Phase 35: NSX management

Checked against the NSX REST API reference 4.2 and 9.1.0 (session sign-in, Policy API types
`Segment`, `SegmentSubnet`, `Tier1`, `LocaleServices`, `Tier0`, `SecurityPolicy`, `Rule`, list
paging) and the SDDC Manager API (`NsxTCluster`: `vipFqdn`, `domains`, `version`).

- Client `crates/clients/nsx`: `POST /api/session/create` (`j_username`, `j_password`) gives the
  `JSESSIONID` cookie and `X-XSRF-TOKEN`, sent on every call; `POST /api/session/destroy` at
  sign-out. Only `/policy/api/v1/` and `/api/v1/` paths; answers bounded to 16 MiB; NSX error
  bodies (`error_message`, `related_errors`) shown to the user. The session is never sent to the
  browser and its `Debug` hides it.
- Sign-in at VCF login to every NSX Manager of `/v1/nsxt-clusters` (VIP FQDN, `nsx_urls`):
  `nsx_auth = "user"` (default; the password only goes to managers in `vcenter_domains` or
  `nsx_urls`, like vCenter) or `"service"` (`nsx_user`, `nsx_password_file` read at each
  sign-in, size-limited). A manager that fails is listed with its error.
- An ended NSX session answers 403: with the service account Rassvet signs in again once and
  retries; with user accounts the 403 says to sign in again. It never signs the cloud out.
- Gateway `ANY /api/platform/nsx/{nsx}/{*path}` with its own rules (`platform::nsx::RULES`):
  segments, tier-1 gateways and locale services (edge cluster): GET / PATCH / DELETE; tier-0
  gateways, edge clusters and transport zones (`infra/sites/default/enforcement-points/default`):
  GET; distributed firewall policies, rules and groups: GET / PATCH / DELETE; services: GET. No
  PUT (`_revision`), no tier-0 changes. Bodies must be JSON objects; changes are audited; roles
  inside Rassvet: NSX changes need admin.
- `GET /api/platform/nsx-managers`. UI (VCF Network menu): **Segments (NSX)** (transport zone,
  tier-1 gateway, gateway CIDR, DHCP ranges, VLAN IDs for VLAN zones), **Gateways (NSX)** (tier-1
  create / edit / delete with tier-0, route advertisement, edge cluster; tier-0, edge cluster
  and transport zone lists), **Distributed firewall (NSX)** (policies by category and sequence,
  rules with groups, services, action, direction, logging; IP address groups). Every edit reads
  the object, applies the change and sends it back whole, because a security policy or rule
  PATCH replaces it (a policy is sent back with its current rules). Read-only fields are removed.
- Edge clusters: the SDDC Manager `edge-clusters` API is deprecated in 9.1 (no replacement
  named); the NSX edge cluster list is on Gateways (NSX).
- Tests: client (session sign-in, cookie and XSRF sent, refused sign-in, error bodies), gateway
  rules, roles; checked against a mock NSX Manager (both modes, expiry, full-replace policy).
- Later: tier-0 uplinks and BGP, NAT, load balancer, gateway firewall, DHCP profiles, VPN,
  tag-based groups, NSX projects / VPCs (VCF 9), VCF 9 identity broker token sign-in.

## Phase 39: roles from the platform, user and admin screens

`[cloud.access]` and the Rassvet viewer / operator roles are removed; like OpenStack (Keystone
roles), the role comes from the platform at sign-in and splits the UI into a User and an Admin mode.

- vCenter: admin when the user holds `Authorization.ModifyPermissions` on the root folder, read
  with vim25 `AuthorizationManager.HasPrivilegeOnEntities` for the user's own session key
  (`SessionManager.currentSession`). There is no REST call that returns the caller's privileges.
  If the check fails the user is not admin ("privileges unknown"). ESXi host accounts are admin.
- VCF: admin when SDDC Manager lists the vCenter-verified user name (`GET /v1/users`, type USER)
  with role ADMIN or OPERATOR (`GET /v1/roles`); otherwise admin on any linked vCenter. Group
  entries are not resolved by SDDC Manager, so group-based admins are found through vCenter.
- The platform still enforces its own RBAC on every call (Rassvet calls as the user). Rassvet adds:
  NSX (`/platform/nsx/*`) is refused for non-admins, and so is an extension that calls its product
  with a service account (VCF Operations in service mode). `VmwareContext::is_admin()` is the
  extension API for this; `Extension::operator_routes` is removed.
- `/session` returns `is_admin` and `platform_role` (a label shown in the user menu). The nav is
  split: User (VMs, templates, customization specs, folders, tags, snapshot report, datastores,
  storage policies, networks, alarms, tasks) and Admin under `/admin` (clusters, hosts, resource
  pools, datastore clusters, alarm definitions, roles, key providers, certificates, appliance, VCF
  and NSX). Non-admins get no Admin section and `/admin/*` sends them to `/`; old admin paths
  redirect to `/admin/...`.
- Admin menu of a VCF cloud (user request): **Inventory** holds workload domains and resource pools only;
  what comes from one product has a group of its own instead of look-alike entries with the product in
  brackets: **SDDC Manager** (Clusters, Hosts, Certificates, Tasks, Health checks), **vCenter** (Clusters,
  Hosts) and **NSX** (Segments, Gateways, Distributed firewall; the page titles lose "(NSX)" too). Then
  Storage, Network (network pools, edge clusters), Monitoring, Management, Lifecycle. A vCenter cloud keeps
  Clusters, ESXi hosts and Resource pools in Inventory. `nav::tests` checks the groups and that no label has
  brackets. The overview's health card says **vCenter hosts** (and opens that list).
- Config warnings (ignored `[cloud.access]`, plain `http://` URLs) are now logged after logging is
  set up; before, they were lost.
- Tests: `reads_granted_privileges` (vim25 answer), `platform::roles` (SDDC role by confirmed name,
  NSX gate), `old_access_tables_still_parse`; checked live against the mocks (VCF admin, VCF
  user, vCenter admin, vCenter user: roles, nav, NSX 403) and in the browser (mode switch,
  redirects).

## Phase 40: object pages instead of large dialogs

User request: the **Permissions on …** dialog broke its layout with long user names (the role and "defined
in" columns were pushed out, rows grew, a scrollbar appeared); open objects in a page instead, by their
name, with the row's **⋮** for quick actions.

- `PermissionsPanel` (`Permissions.tsx`) replaces `PermissionsDialog`: a `DataTable` tab on the object's page
  (user or group with domain and kind, role with propagation, where it is defined), a filter (all / set on this
  object / inherited), **Add permission**, and on a permission set here its name or **⋮ → Change role**
  (vim25 `SetEntityPermissions` through the same `POST permissions/{type}/{id}`, which replaces it) and
  **⋮ → Remove**. Inherited rows have no menu; principals the server would refuse
  (`permissions::principal_ok`) have the actions greyed out. No server change.
- Permissions tab on the VM, host and cluster pages; the VM, host and cluster pages keep the tab in the URL
  (`?tab=`), so list menus (**⋮ → Permissions**) open the page on that tab. The host page loses its
  **Permissions** button.
- New folder page `/vsphere/folders/{vc}/{folder}` (overview with parent and subfolders, the folder's VMs
  through `vcenter/vm?folders=`, permissions) and datastore page `/vsphere/datastores/{vc}/{datastore}`
  (overview from `vcenter/datastore/{id}` and the capacity from `vcenter/datastore?datastores=`, files,
  permissions). The datastore browser dialog becomes the **Files** tab (`DatastoreFiles`: a `DataTable` with
  **Up one level**, and Open / Download / Register virtual machine / Delete in the row menu).
- Folder and datastore names in their lists, and alarm entities (datastore; host and cluster for admins), link
  to these pages. `Tabs` scrolls the current tab into view (the VM page has ten); `ActionMenu` keeps its
  entries while it closes instead of flashing "No actions available".
- Mock lab: permissions on the Production folder, a long `certificateauthority-…` user at the root, and inheritance
  through the VM folders. Checked in the browser against the mock (change role, remove, filter, menus that open
  tabs, files, alarm links); screenshots retaken.

## Phase 41: column headings, searchable pickers, file fields, more object pages

User request (with screenshots of the VM **Disks** tab, the **Create port group** dialog and the **Restore a native
key provider** dialog): lists such as a VM's disks, network adapters and CD/DVD drives need column headings; every
dropdown needs a search box; the file field of the restore dialog was a bare browser control; and the other
places that still show objects in large dialogs should open pages, as in the OpenStack screens (a table with
headings, the name opens the object's page, **⋮** for quick actions; forms and confirmations stay dialogs).

- `Picker` always shows its search box on the VMware screens (`PickerSearchAlways` around the vCenter / VCF
  routes, extension pages included); OpenStack keeps search from eight options.
- `FileDrop` (drop zone with the file's name and size and a **Choose file** button) replaces the bare
  `<input type="file">` in the native key provider restore, the customization spec import, the content library
  upload and the datastore file upload; the OpenStack image upload uses the same component (its own copy of it is
  gone), and so do the Designate zone import and the Barbican secret payload file (`FileDrop` is exported by
  `@rassvet/sdk` for extensions).
- VM page: **Disks**, **Network adapters** and **CD/DVD drives** are `DataTable`s with headings (disk: name,
  controller slot from the device's `scsi` / `sata` / `ide` / `nvme` address, capacity, datastore linked to its
  page, VMDK path; adapter: network, adapter type, MAC address, status, connect at power on; drive: slot, media,
  datastore, ISO file or host device, status, connect at power on). Their actions are unchanged.
- **Templates** page: tabs **Library items**, **Content libraries** and **vCenter templates**; the content
  libraries dialog becomes the tab, and each library has a page `/vsphere/templates/libraries/{vc}/{library}`
  (overview with the datastore it is stored on and the subscription, its items, and the library actions; upload
  and import preselect it).
- **Tags** page: third tab **Custom attributes** (instead of the dialog behind **Manage** on the VM page, which
  now opens the tab), with a vCenter choice when adding an attribute.
- Hosts **⋮ → Performance** opens the host page on its **Performance** tab instead of a dialog. Recent tasks link
  their target (VM, host, cluster, datastore, folder) to its page.
- VCF Operations alerts: the **Details** and **Notes** dialogs become the row's expanded panel (description,
  symptoms, recommendations, notes with **Add note** and **Delete**); **⋮ → Add note** stays.
- Small shared fixes: `Detail` labels show their full text on hover, `Card` header actions wrap, long dialog
  titles wrap.
- VM page: **Events** (time, event type, message, user; **▸** shows a long message whole; also the host's
  **Events** tab), **Snapshots** (the tree as a table: name indented under its parent, state, created,
  description; **Take snapshot** / **Delete all** above it) and **Scheduled tasks** (name, action, schedule, next
  run, last run, status, modified by) are `DataTable`s. The guest card shows its adapters and file systems as
  tables (`SimpleTable`, new: headings and cut cells for short lists inside a card).
- Host page: physical adapters as a table; the **Networking** and **Storage** tabs are headed tables with their
  buttons above them (no card around a table); datastores link to their page.
- **Clusters** page: a **Datacenters** tab replaces the datacenters dialog. Cluster page: a **DRS rules** tab
  replaces the DRS rules dialog (rules and groups tables, **▸** lists the members linked to their pages), the
  hosts card is a table with connection and power state, unfinished vLCM drafts are a table with **⋮ →
  Discard**. Their owner and creation time are now read from the draft summary's `metadata`, as the vSphere
  Automation reference describes the list (they were read one level too high and always showed "—").
- Resource pools: a **Cluster** column when pool names repeat in a vCenter (every cluster has a root pool called
  Resources), read with `vcenter/resource-pool?clusters=` per cluster; the parent picker of a new pool shows it
  too.
- Create VM: the template list is a table with headings (name, type, size, updated) and a filter from eight
  templates; disk and adapter rows have headings. The ISO browser has **Name / Modified / Size** headings.
  Folder page: subfolders as a table.
- Colours that the theme doesn't define (`bg-accent`, `text-warn`, `text-danger`) are replaced: the upload
  progress bars of the content library and datastore uploads were invisible.
- New vCenter object pages instead of view dialogs, each opened from the object's name in its list:
  key provider (`/admin/vsphere/key-providers/{vc}/{provider}`: details, health and backup; for a standard
  provider the trust card and a **KMIP servers** tab, whose rows expand to the certificate each server
  presents; **⋮ → KMIP servers and trust** in the list opens that tab), vCenter role
  (`/admin/vsphere/roles/{vc}/{role}`: details and the privilege tree, read-only, showing only the role's
  privileges at first), datastore cluster (`/admin/vsphere/datastore-clusters/{vc}/{pod}`: details, Storage
  DRS, capacity, and a **Datastores** tab where **⋮ → Take out of the cluster** replaces the take-out dialog),
  storage policy (`/vsphere/storage-policies/{vc}/{policy}`: details and one card per rule set) and
  customization spec (`/vsphere/customization-specs/{vc}/{name}`: details, guest customization, network
  adapters as a table, and **All settings** as JSON). Key provider health reads *Healthy* instead of *Ok*.
  The trusted root chains of a vCenter expand to their PEM instead of a **View** dialog.
- New VCF pages: workload domain (`/admin/vcf/domains/{id}`: details, capacity, and a **Clusters** tab with
  the cluster actions), bundle (`/admin/vcf/bundles/{id}`: details and components; refreshes while it
  downloads), upgrade precheck (`/admin/vcf/upgrades/prechecks/{id}?resource=`: **Run checks** opens it, and
  it follows the run every 3 seconds) and SDDC Manager task (`/admin/vcf/tasks/{id}`: details, errors,
  subtasks, **Retry task** / **Cancel task**; refreshes while the task runs). The lists link these names and
  their **View details** entries open the pages; upgrade rows link their domain, bundle and task. The SDDC Manager
  clusters list shows the datastore and its type in separate columns, and **Commission hosts** has headings
  above its host rows.
- SDDC Manager **Certificates**: tabs **Certificates** (rows expand to the details and the PEM; a row's **⋮**
  generates a CSR or certificate, installs or uploads for that component alone), **CSRs** (rows expand to the
  request, **⋮ → Copy CSR**) and **Certificate authority** (a card per CA with **Configure** /
  **Reconfigure** and **Remove**), instead of the CA, CSR list and certificate details dialogs.
  **Passwords**: tabs **Accounts** (a row's **⋮** rotates or sets auto-rotate for one account) and
  **Rotation tasks** (rows expand to their accounts, **⋮ → Cancel task**).
- `CheckTable` (VCF forms): ticked rows with headings, a filter from eight rows and *select all* for the
  filtered rows; the host choice of a new domain, cluster or expansion and the components of the certificate
  dialogs use it. Edge node fields have visible labels, the domain dialog's appliance rows and the uplink
  rows have headings.
- NSX **Distributed firewall**: tabs **Policies** and **Groups**; a policy's name opens its page
  (`/admin/vcf/nsx/firewall/{policy}?manager=`: rules sorted by sequence, **New rule**, **Edit policy**,
  **Delete policy**), read with the by-id policy GET the server already allowed. The NSX Manager choice is
  kept in the address. Rule actions and directions, transport zone types and gateway modes read as words
  (*Allow*, *In and out*, *Overlay*, …) instead of NSX enum names.
- As on OpenStack (users, projects, instances), a list whose rows have a page starts each row's **⋮** with
  **View details**, which opens the page; the other entries stay quick actions. This covers the lists of VMs
  (also a folder's VMs tab), clusters, hosts, folders, datastores (also a host's storage and a datastore
  cluster's datastores), content libraries, storage policies, customization specs, datastore clusters, vCenter
  roles, key providers, workload domains, bundles, SDDC Manager tasks and NSX firewall policies.
- Tabs follow a layout rule: at most six on a page, the rest in an **Others ▾** menu at the end of the row, so
  the row never scrolls sideways. `Tabs` does it for every page: it measures copies of the tabs and shows
  fewer than six when the row is too narrow (at 1280 px with the left menu expanded: five on the VM page),
  keeping room for the longest *Others: <tab>* label, so the count depends on the width only and the tabs
  don't move when another one is opened. The trigger reads *Others: Events* while a tab from the menu is open,
  the menu works with the arrow keys, and `?tab=` links still open any tab. The VM page keeps Overview,
  Performance, Disks, Network adapters, CD/DVD drives and Snapshots (Snapshots moved ahead of Security and
  devices) and puts Security and devices, Scheduled tasks, Events and Permissions in **Others**; the host page
  puts Events and Permissions there. No other page has more than six tabs; OpenStack pages look the same.
- Not done: pages for NSX segments, tier-1 gateways and groups, and for VM networks; creating a cluster from a
  domain's **Clusters** tab (it stays on **SDDC Manager → Clusters**); links from the dashboard cards. The
  storage policy list call doesn't say which policies are built in, so the list's **⋮** still offers **Edit**
  and **Delete** for them (the policy's page hides them).
