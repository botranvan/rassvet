# OpenStack mock API (screenshots for docs/openstack)

A Node mock of **Rassvet's own HTTP API** as it answers once signed in to an OpenStack project
(`web-platform` on the cloud *Hanoi lab*, region `RegionOne`, with the Octavia, Magnum and Designate
extensions). It serves the built UI from `ui/dist`, so the real pages run unchanged; nothing talks to
OpenStack. It works like the [VCF mock](../vcf/README.md) and reuses its screenshot helper.

```
mock/openstack/
  server.mjs      HTTP server: ui/dist + /api routes from fixtures/*.mjs, unknown calls listed at /__misses
  fixtures/       00 session and menu (read from crates/server/src/nav.rs and extensions/*/src/lib.rs),
                  10 the project's resources
  shots/          one Playwright script per screenshot
```

Only the pages that have a shot are covered today (Export to Terraform). For another page, open it,
read the misses at http://127.0.0.1:8091/__misses and add them to a fixture file.

## Retake the screenshots

```sh
cd ui
pnpm build
node mock/openstack/server.mjs &                 # http://127.0.0.1:8091 (PORT=… to change)
mkdir -p /tmp/os-shots
for f in mock/openstack/shots/*.mjs; do
  BASE=http://127.0.0.1:8091 OUT=/tmp/os-shots node mock/vcf/shoot.mjs shots "$f"
done
python3 mock/vcf/quantize.py /tmp/os-shots     # 256 colours, like the other OpenStack images
cp -r /tmp/os-shots/. ../docs/openstack/images/
```

The shots are quantized in a separate folder: some images in `docs/openstack/images` are kept in full
colour, and `quantize.py` would convert every one it finds.
