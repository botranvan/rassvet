# Security audit: VMware / VCF support (phases 1–17)

Date: 2026-12-16. Scope: everything under `crates/clients/vcf`, `crates/clients/vsphere`,
`crates/server/src/platform/` and the `ui/src/platforms/{vcf,vsphere}` pages, checked
against the security rules of the VMware spec (credentials on the backend, authorization,
input validation, TLS, audit, SSRF, timeouts and size limits, no secrets in logs).

Method: code review of each area, unit tests for each fix, and live requests against the
mock SDDC Manager and vCenter. Not tested against a real vCenter or SDDC Manager.

## Fixed in this audit

| # | Severity | Finding | Fix |
|---|----------|---------|-----|
| 1 | High | **Allowlist bypass through an escaped `action` key.** The REST gateways (`/api/platform/vsphere/…`, `/api/platform/vcf/…`) read `?action=` with a raw `strip_prefix("action=")` and forwarded the raw query. `?%61ction=delete` was not seen as an action by Rassvet but is decoded as `action=delete` by vCenter / SDDC Manager, so a signed-in user could call actions that are not allowlisted on an allowlisted path. vCenter's own RBAC still applied (no privilege gain), but the allowlist the spec requires could be bypassed. | `rules.rs`: the query is decoded once (`form_urlencoded`), `action` values are checked on the decoded pairs, and the gateways forward a re-encoded copy (`canonical_query`), so the server receives exactly what was checked. Tests added; verified live (404). |
| 2 | Medium | **SSRF through vCenter in "Import from URL".** vCenter downloads the URL itself, so it could be pointed at its own local services (`localhost:5480`, …) or at link-local metadata addresses (`169.254.169.254`). | `library::check_url` refuses loopback, link-local and unspecified IPv4/IPv6 addresses (IPv4-mapped included) and `localhost` names. Private ranges stay allowed (internal file servers are a normal source). Tests added; verified live (400). |
| 3 | Medium | **Certificate verification could be turned off silently.** `insecure_tls = true` disabled verification with no log line; the spec says never silently. | Startup warning per cloud for `insecure_tls`, and for plain `http://` endpoints (`auth_url`, `vcenter_urls`). |
| 4 | Low | The memcached warning without `secret_key` named only Keystone tokens, though vCenter sessions and SDDC Manager tokens are stored there too. | Message corrected. |

## Checked and found sound

- **Credentials stay on the server.** Passwords are used at sign-in and not kept
  (`VcfLogin` / `VsphereLogin` hold tokens and session ids only). The browser holds an opaque
  session id in an `HttpOnly`, `SameSite=Strict` cookie (`Secure` configurable, warned when
  off on a non-loopback address). vCenter sessions, SDDC Manager tokens and the vim25 cookie
  never reach the browser: uploads and downloads (content library, datastore files) are
  streamed through the backend.
- **Authorization.** Every call uses the signed-in user's own vCenter / SDDC Manager
  session, so vCenter's RBAC decides. Since Phase 39 the admin screens, NSX and service-account
  extensions also need the platform admin role read at sign-in (vCenter
  `HasPrivilegeOnEntities` for `Authorization.ModifyPermissions`, SDDC Manager ADMIN / OPERATOR);
  a failed check means not admin. `[cloud.access]` is ignored. Cross-cloud access: the selected cloud must be one the
  session signed in to, and a vCenter id must be one of that login's vCenters.
- **CSRF.** `x-rassvet-csrf` is required on every non-GET (verified: 403 without it).
  Downloads are GETs with no side effects.
- **SSRF / arbitrary endpoints.** Both REST gateways forward only allowlisted method + path
  (+ action) combinations; id segments are restricted to id-like characters (no `/`, `%`,
  `?`, `..`). vCenter hosts listed by SDDC Manager are only signed in to inside
  `vcenter_domains` (dot-prefixed suffix match) or `vcenter_urls`. Redirects are followed
  only within the same origin, so session headers can't leak to another host. The library
  upload endpoint vCenter answers must have vCenter's own scheme, host and port.
- **Input validation.** Ids are checked (`moref_ok`, `id_ok`), datastore paths refuse `..`,
  brackets, control characters and leading `/`; names, principals, VLANs, allocations,
  rules, service keys and policies are checked before any call. All values put in vim25
  SOAP bodies are XML-escaped, or come from fixed lists (types, tags, policies, share
  levels).
- **Response handling.** Response bodies are capped at 32 MiB; the XML parser limits depth
  and doesn't expand entities. Default timeouts: 10 s connect, 120 s per request; only
  file transfers get 6 h. Well-known vim25 faults map to 4xx.
- **Audit and logs.** Every change through the gateways and vim25 routes is audited (user,
  cloud, what, status) on `rassvet::audit`, never with bodies; the audit records the
  status the route returned. URLs with pre-signed query strings are logged without the query.
  No passwords or tokens in logs.
- **Sign-in brute force.** VMware sign-ins go through the same per-account throttle; wrong
  passwords come back as 401 and count.
- **Downloads.** Served as attachments with a sanitized file name, `nosniff` and
  `Content-Security-Policy: sandbox`.
- **Excluded APIs.** The allowlists don't include guest process or file operations,
  appliance management, SSO / identity administration, or SDDC Manager credential APIs.

## Accepted risks and recommendations

- **Console tickets.** `POST vcenter/vm/{id}/console/tickets` returns a short-lived `vmrc://`
  link to the browser. That's needed for VMware Remote Console.
- **Web console.** `GET /api/platform/vim/{vc}/vms/{vm}/console` is a WebSocket: the server gets a
  one-time WebMKS ticket with the user's own session (audited), connects to the ESXi host vCenter
  names and relays; the ticket never reaches the browser. The WebSocket is refused unless Rassvet's own
  page opened it (`Sec-Fetch-Site`, else `Origin`). The host's certificate must match the thumbprint in
  the ticket or verify against `ca_file` / public CAs. The console ends within 20 s of the sign-out; only
  the user's own input keeps the session from idling out.
- **Gateway responses are passed through.** The UI needs vCenter's JSON. No credential APIs
  are allowlisted, so no secrets are in these answers.
- **Long transfers.** One authenticated user can hold several 6 h upload/download streams.
  Consider a per-session limit on concurrent transfers if this matters for your deployment.
- **Library import from private addresses** is allowed by design. Deployments that want it
  narrower should restrict vCenter's outbound network.
- **Recommended configuration:** `secure_cookies = true` behind TLS, `[memcached]
  secret_key` when memcached is used, `ca_file` instead of `insecure_tls`, an explicit
  `vcenter_domains`.
