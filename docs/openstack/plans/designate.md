# Designate integration plan (DNS as a Service)

The `designate` extension for Rassvet: zones, record sets, zone file import / export, zone transfers between
projects, zone shares, reverse DNS (PTR) of floating IPs, and the admin side (TLDs, blacklists, quotas, TSIG
keys, pools, service status). Catalog service type `dns`, API v2, no microversions.

Status: `[ ]` not started · `[~]` in progress · `[x]` done

## Architecture context

- Same pattern as Octavia / Magnum: the `extensions/designate/` crate implements `rassvet_ext_api::Extension`,
  an allowlisted gateway at `/api/ext/designate/os/{*path}`, UI in `extensions/designate/ui/index.tsx` (service `ext:designate`).
- The menu is its own "DNS" group (after "Container"): Project → DNS zones, Reverse DNS; Admin → All DNS zones, DNS service.
- How Designate differs from the other services:
  - Paging with `links.next` (an object) + `marker`.
  - Seeing every project / acting on behalf of another project through the `X-Auth-All-Projects` and
    `X-Auth-Sudo-Project-ID` headers.
  - Zone file import / export use `text/dns`, not JSON.

## PR 1 — Shared infrastructure ✅

- [x] `gateway`: `call_with` / `call_all_with` / `proxy_with` take extra headers (`call`, `call_all`, `proxy`
      keep their signatures, Octavia / Magnum unchanged).
- [x] `has_next` understands Designate's `links: {next}`; `call_all` drops `links.next` once every page is gathered.

## PR 2 — Backend `extensions/designate` ✅

- [x] Crate `rassvet-ext-designate`, feature `ext-designate` (on by default), workspace, registry, log filter.
- [x] v2 allowlist: zones (CRUD, nameservers, tasks xfr / export / transfer_requests, abandon + pool_move for
      admins), recordsets (per zone: GET/POST/PUT/DELETE; global: GET), shares, imports, exports,
      transfer_requests / transfer_accepts, reverse/floatingips (`{region}:{id}`), tlds (read for everyone,
      write for admins), tsigkeys / blacklists / pools / service_statuses (admin), quotas, limits.
- [x] Query `all_projects=1` → `X-Auth-All-Projects: true`, `sudo_project_id=<id>` → `X-Auth-Sudo-Project-ID`;
      admins only, everyone else gets 403.
- [x] `POST /api/ext/designate/zones/import` (`{"zonefile"}` → `text/dns`, at most 1 MiB) and
      `GET /api/ext/designate/exports/{id}/zonefile` (→ `{"zonefile"}`); `POST zones/tasks/imports` and
      `.../export` are not opened through the gateway.
- [x] Unit tests (allowlist, URL, header params) + wiremock integration tests (paging + admin headers,
      refusal for non-admins, import / export).

## PR 3 — Project UI ✅

- [x] `ui/api.ts`: types, hooks (adds `all_projects=1` in the admin view), name helpers (FQDN, `@`), record types
      (hints, examples, checks for A / AAAA / CNAME / MX / SRV / NS / PTR), automatic quoting and 255-character
      splitting of TXT, reverse PTR names (IPv4 / IPv6).
- [x] DNS zones page (tabs Zones / Imports / Exports / Transfer requests): create / edit primary and secondary
      zones, delete (bulk too), xfr now, export + download the file, import (paste or choose a file), transfer
      (shows ID + key), accept.
- [x] Zone detail: Record sets (create / edit / duplicate / delete; SOA and apex NS read-only), Overview (details,
      name servers + a button to copy the NS records to declare at the registrar), Shares.
- [x] Reverse DNS: joins Neutron's floating IPs with `reverse/floatingips`, set / unset PTR (bulk too).

## PR 4 — Admin UI ✅

- [x] All DNS zones (Project column), create / import a zone for another project (sudo), abandon.
- [x] DNS service (`/admin/ext/designate/settings`): TLDs, TSIG keys (random secret generated), Blacklists (test
      the regex against a zone name), Quotas (pick a project, edit, reset), Pools, Services.

## PR 5 — Integration & documentation ✅ (partly)

- [x] Overview: DNS / Designate in the service list; Ctrl+K: "Create DNS zone" action, page search keywords.
- [x] Documentation `docs/openstack/project/16-dns-zones.md`, `docs/openstack/admin/10-dns-service.md`, `docs/openstack/README.md`, root README.
- [x] Vietnamese translation (241 strings).
- [ ] Ctrl+K search for zones by name / UUID.
- [ ] Cleanup: zones in ERROR, old exports / imports.
- [ ] Terraform: `openstack_dns_zone_v2`, `openstack_dns_recordset_v2`.
- [ ] Cross-links: suggest an A record for a floating IP / load balancer VIP; the floating IP page shows the PTR.
- [x] Screenshots for the docs (9 images, RAX-Labs cloud, Playwright + headless Chromium).
- [x] DNS as its own menu group; the Services tab flags hosts without a heartbeat for > 2 minutes (old pods still report UP).

## Not verified yet

- Run against a real Designate (RAX-Labs, Genestack) while taking the screenshots: zone list, record sets,
  overview, Reverse DNS, admin zones / TLDs / services display correctly. Not every write operation has been
  tried. Smoke test needed: create a zone → A / MX / long TXT record sets → `dig @<ns>`, import / export, transfer
  between two projects, share (2023.1+), PTR of a floating IP, admin seeing every project.

## Risks / open points

- Shares need Designate 2023.1; older clouds answer 404 — the Shares tab only shows the error, it is not yet
  hidden by API version.
- The `reverse/floatingips` list uses the id `<region>:<fip>`; for a FIP without a PTR the region comes from the
  session — to confirm that Designate's region name matches the Keystone region.
- The admin view always sends `all_projects`; Designate's policy (`all_tenants`) still has the final say.

## Log

- 2026-10-30: plan created, branch `feat/designate` (from `feat/multi-cloud`). PR 1–4 and most of PR 5 done.
  `cargo test --workspace`, `clippy -D warnings`, `cargo check --no-default-features`, `pnpm build` pass.
- 2026-10-30: tried on RAX-Labs — 504 on Reverse DNS because Designate couldn't verify the certificate when
  calling Neutron through the public endpoint (cloud setting: `[network_api:neutron] endpoint_type = internalURL`);
  POST export failed once with a transport error before reaching the gateway, a retry with curl went through.
- 2026-10-31: DNS as its own menu group, services without a heartbeat flagged, screenshots for the docs.
