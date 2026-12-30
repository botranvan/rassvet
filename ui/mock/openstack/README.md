# OpenStack mock API (screenshots for docs/openstack)

A Node mock of **Rassvet's own HTTP API** as it answers once signed in to an OpenStack cloud
(*Hanoi lab*, regions `RegionOne` and `RegionTwo`, project `web-platform`), with the Octavia, Magnum,
Designate and Monitors extensions. It serves the built UI from `ui/dist`, so the real pages run
unchanged; nothing talks to OpenStack. It works like the [VCF mock](../vcf/README.md) and reuses its
screenshot helper.

Every project and admin page has data: instances, images, volumes, networks, object storage, secrets,
load balancers, Kubernetes clusters, DNS zones, monitoring charts, users, projects, quotas, hypervisors
and the rest. The data lives in memory and changes like a cloud would: launch an instance and it
builds, then turns active a few seconds later; resize a Kubernetes cluster and it shows the update in
progress until it completes. Restart the server to start over.

```
mock/openstack/
  server.mjs      HTTP server: ui/dist + /api routes from fixtures/*.mjs, unknown calls listed at /__misses
  data.mjs        the lab's inventory, shared by every fixture (projects, users, servers, volumes…)
  rest.mjs        helpers: errors, scoping to the project, filters, paging, CRUD routes
  fixtures/       00 session, menu and role switch (menu read from crates/server/src/nav.rs and
                     extensions/*/src/lib.rs)
                  01 Keystone, 02 Nova and Placement, 03 Glance, 04 Cinder, 05 Neutron,
                  06 Swift, 07 Barbican
                  20 Octavia, 21 Magnum, 22 Designate,
                  23 Monitors (dashboards read from extensions/monitors/panels/default.yaml)
  crawl.mjs       visits every page as admin and as member, reports errors and misses
  shots/          Playwright scripts for screenshots (terraform, network-router, address-pairs, admin-compute)
```

## Run it

```sh
cd ui
pnpm build
node mock/openstack/server.mjs                   # http://127.0.0.1:8091 (PORT=… to change)
```

Sign in with any password: `admin` gets the admin role, `alice` is a member of the project.
`MOCK_ROLE=member` starts the server as alice; `POST /api/__role/member` (or `/admin`) switches a
running server.

## Check every page

```sh
node mock/openstack/crawl.mjs                    # with the server running
ONLY='^/admin/compute' node mock/openstack/crawl.mjs
```

The crawl opens each menu entry as admin and as member, follows the first links of each list to its
detail pages and clicks every tab. It prints the pages with a page error, an error notice or a
failed API call, then the calls no fixture answered. After a UI change that calls a new API, add
the route to the fixture of that service.

## Retake the screenshots

```sh
mkdir -p /tmp/os-shots
for f in mock/openstack/shots/*.mjs; do
  BASE=http://127.0.0.1:8091 OUT=/tmp/os-shots node mock/vcf/shoot.mjs shots "$f"
done
python3 mock/vcf/quantize.py /tmp/os-shots     # 256 colours, like the other OpenStack images
cp -r /tmp/os-shots/. ../docs/openstack/images/
```

The shots are quantized in a separate folder: some images in `docs/openstack/images` are kept in full
colour, and `quantize.py` would convert every one it finds.
