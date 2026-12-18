# Security audit: OpenStack support

Date: 2026-12-18. Scope: the OpenStack side of Rassvet. That covers sign-in, sessions and
cookies (`crates/server/src/{api,session,throttle,memcache,config,logging,assets,main}.rs`),
the API gateway and the service handlers (`gateway.rs`, `compute.rs`, `identity.rs`,
`image.rs`, `swift.rs`, `barbican.rs`, `keypair.rs`, `metadefs.rs`), the OpenStack client
(`crates/clients/openstack`), the extension contract's gateway helpers
(`crates/ext-api/src/gateway.rs`), the OpenStack extensions (octavia, magnum, designate,
monitors) and the React pages. It was checked against the security rules of the spec:
credentials on the backend, authorization, CSRF, input validation, TLS, audit, SSRF,
timeouts and size limits, and no secrets in logs.

Method: code review of each area, a unit test for each fix where one fits, and a live run
of the session-rotation fix against the mock clouds. `cargo audit` was run for the
dependencies. Nothing was tested against a real Keystone, Nova, Glance or Swift.

## Fixed in this audit

| # | Severity | Finding | Fix |
|---|----------|---------|-----|
| 1 | Medium | **Login throttle bypassed by parallel requests.** The lockout count was checked before Keystone was asked and raised only after it answered. 500 attempts sent at once all passed the check while the count was still 0, so far more than 10 passwords could be tried per 15 minutes. | `throttle.rs`: `begin()` takes a slot under the lock before Keystone is called. Attempts still waiting count against the limit, and the slot is freed when the attempt ends. Test `parallel_attempts_count_against_the_limit`. |
| 2 | Medium | **Session fixation through "add cloud".** `POST /api/session/clouds` added the new cloud's tokens to the existing session id. An attacker who planted a `rassvet_sid` cookie (from a sibling subdomain, or over plain HTTP) could then use the session the victim signed in to. | `add_cloud` moves the session to a new id (`SessionStore::update_and_rotate`), ends the old id and sets a new cookie. With `secure_cookies` the cookie is named `__Host-rassvet_sid`, which browsers accept only from this host over HTTPS. Verified live: the old id gets 401 and the new one gets 200. |
| 3 | Medium | **Concurrent session updates could lose changes and undo a logout.** `update()` read, changed and wrote the session without a lock. Three failure modes: a project switch racing a preference write left the session on a revoked token with the new token orphaned; a racing "add cloud" could be lost with its tokens still live; an update racing a logout put the session back. | Updates and removal of one session run under a per-session lock (striped). After writing to memcached, `update()` checks the logout tombstone, so another instance's logout wins. `switch_project` applies its token only over the token it started from; otherwise it revokes the new token and answers 409. |
| 4 | Medium | **Secrets in the debug request log.** At debug level, any body starting with `{` was parsed and redacted as JSON. A Barbican `text/plain` payload that happened to be JSON was logged, with only fixed key names hidden. Cinder transfer `auth_key` values (normalized to `authkey`) and VPN `psk` were not on the secret list. | `trace.rs`: only bodies labelled JSON, or unlabelled, are parsed; anything else is logged as its size. `authkey` and `psk` are added to the secret keys. Tests added. |
| 5 | Medium | **Image import from a URL could read internal services.** `web-download` only checked the scheme. Glance fetches the URL from inside the cloud, and the image can then be downloaded, so `http://169.254.169.254/…` or an internal host could be read back. | `image.rs` `check_import_url`: http(s) on the default port only, and the host must resolve only to public addresses. Loopback, private, link-local, CGNAT, ULA, IPv4-mapped and NAT64 addresses are refused. Admins may still use internal mirrors. The import is now audited, with any user:password removed from the URL. Tests added. |
| 6 | Medium | **`all_pages` multiplied upstream calls.** The browser's `limit` was reused for every follow-up page, so `?all_pages=1&limit=1` made up to 5000 sequential Nova/Neutron calls from one request. | `next_page_query`: follow-up pages use a `limit` of at least 1000 (services clamp it to their own maximum), and at most 100 follow-up pages are fetched (`MAX_PAGES`). Applied in both the core and the extension gateways. Test added. |
| 7 | Low | **Extension gateways passed `all_tenants` / `all_projects` through.** The core gateway refuses these for non-admins, but extension proxies didn't. A service with a lax policy would then show other projects' resources without Rassvet's admin check. | `proxy_with` refuses these parameters for non-admins, as the core gateway does. |
| 8 | Low | **Upstream answers were read with no size limit** (core gateway, extension gateway, Keystone client, the generic REST client, Barbican payload reads). | `rest::read_limited` reads at most 64 MiB of JSON, and at most `MAX_PAYLOAD` (1 MiB) for a Barbican payload. The limit is checked as data arrives. |
| 9 | Low | **State changes without an audit line.** Image update, deactivate, reactivate and member changes; Swift folder create and object metadata/expiry; server delete; user and project update; role create and update; application credential delete (own and by admin). Cinder QoS associate and disassociate change state with a GET, so the gateway never logged them. | An audit line with the user, target and changed fields for each. The gateway logs the two QoS GETs as changes. |
| 10 | Low | **Swift transfers cut off at 120 s.** Uploads and downloads used the client-wide request timeout, so longer transfers arrived truncated. | Swift uploads and downloads use the 6 h transfer timeout, as Glance transfers already did. |
| 11 | Low | **Magnum kubeconfig sent the OpenStack token over plain HTTP** on clusters with TLS disabled (keystone auth mode). | No kubeconfig is made for a cluster with TLS disabled. |
| 12 | Low | **Monitors: values picked in the page could widen a regex matcher.** A `var-x=.+` value used in `label=~"$x"` matched everything, without going through the list `/variables` returned. Project data stayed separated, but the query got wider or heavier. The project id was also put into `=~` matchers unescaped. | `render` regex-escapes values that sit inside `=~` / `!~` strings. `$project_id` stays a raw regex (`.+` for admins), but every project id must be `[A-Za-z0-9_-]`. Test added. |
| 13 | Low | **Monitors: no bound on concurrent Prometheus queries.** Many parallel dashboard requests all reached Prometheus at once. | At most 16 queries per cloud run at a time. Others wait up to the query timeout, then get 503. |
| 14 | Low | **The noVNC console iframe had no `sandbox`.** A malicious console proxy could navigate the top-level Rassvet tab. | `sandbox="allow-scripts allow-same-origin allow-forms allow-pointer-lock allow-modals"`, with no top navigation. |
| 15 | Low | **`.` / `..` path segments** were not refused by the gateways' `call` functions. URL parsing collapses them, even when percent-encoded. Every current caller validates ids first, so this was not exploitable, but a future extension might not. | `check_dot_segments` in both gateways' `call` functions. |
| 16 | Info | A stray `ui/src/pages/Login.tsx.orig` from the first release. | Removed. |

Fixed earlier (security audit 2, commit de0374f), on the OpenStack side:
- The guard against deleting your current project didn't fire on admin pages.
- A stale system token survived `admin_scope = project`.
- The audit log didn't say whether the system or the project token did the work.

## Checked and found sound

- **Credentials stay on the server.**
  - The browser holds only a 256-bit random session id, in an `HttpOnly`, `SameSite=Strict` cookie.
  - `Token.value` and the catalog are never serialized; `/api/session` carries ids, names and roles only.
  - Passwords are used once at sign-in and not kept.
  - A new `/auth/login` gets a fresh id and ends (and revokes) the previous session.
  - Logout and signing out of a cloud revoke the project, unscoped and system tokens.
- **Session storage.**
  - memcached values are encrypted with ChaCha20-Poly1305, with the key as associated data, so a value can't be moved to another key. Keys are SHA-256 of the session id.
  - Storage without encryption is refused unless `allow_unencrypted` is set.
  - Values are capped at 4 MiB.
  - Idle timeout, absolute lifetime and token expiry are enforced in memory and as the memcached TTL.
- **Authorization.**
  - A request's context comes only from the session's login for the requested cloud: an unknown cloud gets 401, never another cloud's token.
  - Admin rules, admin actions and admin-only parameters need the admin role.
  - The system-scoped token is only used after that check. It is only kept when it has the admin role, and is dropped when `admin_scope = project`.
  - Project and region switches must stay inside the user's project list and the token's catalog.
  - The `/api/identity/admin` routes sit behind `require_admin`.
  - Deleting the signed-in user or the current project is refused.
- **CSRF.** Every non-GET request needs `x-rassvet-csrf`, sign-in included, and requests that `Sec-Fetch-Site` marks as cross-site or same-site are refused. There is no CORS layer, so the custom header forces a preflight. Every XHR upload in the UI sends the header too.
- **SSRF / arbitrary endpoints.**
  - Hosts come only from the Keystone catalog (identity falls back to the configured `auth_url`).
  - Only allowlisted method + path (+ action) combinations are forwarded.
  - `{id}` segments allow `[A-Za-z0-9._-]` only, and each segment is re-encoded.
  - Action bodies must have exactly one key and are re-serialized, so Rassvet and the service can't read them differently.
  - Queries are rebuilt with `reqwest::query`; no header value comes from the browser.
  - Redirects are followed only within the same origin, so `X-Auth-Token` can't leak.
  - Pagination takes the marker from the last item, never the `next` URL.
- **Swift and Glance data.**
  - Container and object names refuse `/`, `.` and `..` segments, and are re-encoded (`%`, `?`, `#`, `\`).
  - Metadata keys are `[A-Za-z0-9_-]`, and header values go through `HeaderValue`, so CRLF can't get in.
  - Temp-URL keys are hidden in metadata answers. The temp-URL HMAC matches the RFC 4231 vectors.
  - Uploads are streamed. The body limit is lifted only on the file routes.
  - Glance properties refuse read-only and core fields. Making an image public needs admin.
- **Downloads.** Swift objects and images are served as attachments with a sanitized name, `nosniff` and `Content-Security-Policy: sandbox`. Images are always `application/octet-stream`.
- **Secrets shown once.**
  - Application credential and EC2 secrets are passed through once and never logged.
  - Key pairs: the private key is generated with `OsRng`, and only the public key goes to Nova.
  - Magnum client keys are generated in memory; only the CSR is sent.
  - All of these answers carry `Cache-Control: no-store`. In the UI they are downloaded through a revoked blob URL and never cached.
- **Extensions.**
  - Octavia admin resources are admin-only.
  - Magnum patch bodies are restricted, and CSR signing is not reachable through the gateway.
  - Designate `all_projects` / `sudo_project_id` are admin-only and checked, and zone files are capped at 1 MiB and parsed by Designate, not Rassvet.
  - Monitors: every instance query must carry the project matcher (checked at load); physical dashboards are admin-only; time ranges and steps are bounded; Prometheus credentials and PromQL never reach the browser.
- **UI.**
  - No `dangerouslySetInnerHTML`, `innerHTML` or markdown rendering of API data.
  - The topology tooltip escapes its text and goes through DOMPurify.
  - Console URLs are checked to be http(s).
  - No open redirect after sign-in.
  - Browser storage holds only preferences, never tokens or passwords.
- **Security headers.** `X-Frame-Options: DENY`, `frame-ancestors 'none'`, script `'self'`, `object-src 'none'`, `base-uri 'none'`, `nosniff`, COOP/CORP, HSTS over HTTPS, and `no-store` on every `/api` answer. The page title put into `index.html` is HTML-escaped.
- **Logs.** The request log has method, path and status, never query strings. Debug bodies hide passwords, secrets, tokens and payloads at any depth. Headers are never logged.
- **TLS.** `insecure_tls` and plain `http://` endpoints log a warning at startup. `ca_file` adds trusted roots. Timeouts: 10 s connect, 120 s per call, 6 h for file transfers.
- **Dependencies.** `cargo audit` reports `rsa` (RUSTSEC-2023-0071), `curve25519-dalek` (RUSTSEC-2026-0620) and `crypto-bigint` (RUSTSEC-2026-0387). All three come only through `ssh-key`, which is used to generate key pairs, not to sign or decrypt with remote input. `chrono` and `unsafe-libyaml` are flagged unmaintained, with no fixed release yet.

## Accepted risks and recommendations

- **Connection timeouts.** Rassvet serves plain HTTP and has no header or idle timeout on
  incoming connections, so slowloris-style clients can hold connections. Run it behind a TLS
  reverse proxy (nginx, HAProxy, …): the proxy provides TLS and these timeouts.
- **One instance's lock.** The per-session lock serializes updates within one instance.
  With several instances sharing memcached, a logout still wins (tombstone check after each
  write), but two simultaneous changes to the same session on different instances can still
  overwrite each other. That needs memcached `cas`, which isn't used yet.
- **Throttle scope.** Failures are counted per account, per instance. Spraying one password
  across many accounts isn't limited, and anyone can lock a named account out for 15
  minutes. Add a per-client limit in the reverse proxy.
- **Image import and Glance.** Rassvet resolves the import URL's name, and Glance resolves it
  again (DNS rebinding). Also set Glance's `[import_filtering_opts]` (`disallowed_hosts`,
  `allowed_ports`) so the cloud enforces the same rule.
- **Swift.** Temp URLs can last up to 30 days and are only revoked by rotating the container
  key. Recursive deletes list every object first, which holds the whole list in memory for
  very large containers. Publish Swift on a different origin from Rassvet, so public
  containers can't serve HTML as Rassvet.
- **Magnum client certificates** (`O=system:masters`) can't be revoked: the cluster CA can't
  be rotated. Users removed from a project keep cluster-admin until the certificate expires.
- **CSP `frame-src`** allows any http(s) origin, for consoles on any host. The console iframe
  is sandboxed. Narrow `frame-src` in the reverse proxy if your console proxy has a fixed
  address.
- **Recommended configuration:**
  - `secure_cookies = true` behind TLS (it also turns on the `__Host-` cookie name).
  - `[memcached] secret_key` when memcached is used.
  - `ca_file` instead of `insecure_tls`.
  - `admin_scope = "project"` if the system-scoped token isn't needed.
  - Glance `import_filtering_opts` set.
  - A reverse proxy with connection timeouts and a per-client rate limit on `/api/auth/login`.
