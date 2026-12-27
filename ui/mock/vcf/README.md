# VCF mock API (screenshots for docs/vcf)

A Node mock of **Rassvet's own HTTP API** as it answers once signed in to a VMware Cloud Foundation
cloud: SDDC Manager 9.0, two workload domains (`m01` management, `w01` VI) with their vCenters,
NSX Managers, and the VKS / VCF Operations extensions. It serves the built UI from `ui/dist`, so
the real pages run unchanged; nothing talks to VMware. The screenshots in `docs/vcf/images` are
taken against it.

```
mock/vcf/
  server.mjs      HTTP server: ui/dist + /api routes from fixtures/*.mjs, unknown calls listed at /__misses
  rfb.mjs         the web console WebSocket: a small RFB server showing a login prompt
  data.mjs        shared lab inventory (domains, vCenters, hosts, clusters, datastores, networks, VMs)
  fixtures/       routes per area (00 session and menu, 01 overview and SDDC lists, 02 vCenter lists, 10+ pages)
  shots/          one Playwright script per group of doc pages
  shoot.mjs       Playwright helper: `crawl` (visit every page, list misses) and `shots <file>`
  quantize.py     shrink the PNGs to 256 colours like docs/openstack/images
```

The menu is read from `crates/server/src/nav.rs`, so new or renamed entries show up without
changing the mock. Pass-through paths (`/api/platform/vsphere/…` = vCenter REST,
`/api/platform/vcf/…` = SDDC Manager `/v1`, `/api/platform/nsx/…` = NSX Policy API) answer the
VMware API's own shapes; Rassvet's own endpoints (`/api/platform/vim/…`, `/api/platform/vcf-ops/…`,
`/api/ext/…`) answer the shapes of the Rust handlers.

## Retake the screenshots

```sh
cd ui
pnpm build
node mock/vcf/server.mjs &                       # http://127.0.0.1:8090 (PORT=… to change)
node mock/vcf/shoot.mjs crawl                    # every page; prints the API calls nobody answers
for f in mock/vcf/shots/*.mjs; do node mock/vcf/shoot.mjs shots "$f"; done
python3 mock/vcf/quantize.py ../docs/vcf/images
```

Open http://127.0.0.1:8090 in a browser and sign in to **VCF Lab** with any user name and password
to click around. `MOCK_ROLE=user` starts the mock with an account that has no admin role on the platform (user screens
only); the default is an SDDC Manager ADMIN with the User / Admin switch.
When a page changes the API calls it makes, `crawl` lists the new misses: add them to the fixture
file of that area.
