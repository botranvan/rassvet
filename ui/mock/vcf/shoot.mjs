#!/usr/bin/env node
// Screenshot helper for docs/vcf. Needs the mock server running (server.mjs).
//
//   node mock/vcf/shoot.mjs crawl                 # visit every VCF page, list API calls the mock misses
//   node mock/vcf/shoot.mjs shots shots.mjs        # run a list of shots (see shots/*.mjs)
//
// BASE (default http://127.0.0.1:8090) and OUT (default docs/vcf/images) can be set in the environment.
// Images are 1440×900 like the OpenStack ones; use `--full` in a shot to capture the whole page.

import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// Playwright is installed globally in the screenshot environment (require() finds it, import doesn't).
const { chromium } = createRequire(import.meta.url)("playwright");

const here = dirname(fileURLToPath(import.meta.url));
const BASE = process.env.BASE || "http://127.0.0.1:8090";
const OUT = resolve(process.env.OUT || join(here, "../../../docs/vcf/images"));

export async function open({ signedIn = true, theme = "light" } = {}) {
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, colorScheme: theme });
  if (signedIn) await context.addCookies([{ name: "mock_session", value: "1", url: BASE }]);
  await context.addInitScript(() => {
    try {
      localStorage.setItem("rassvet.lang", "en");
    } catch {}
  });
  const page = await context.newPage();
  page.on("pageerror", (e) => console.error("PAGE ERROR", e.message));
  return { browser, context, page };
}

/** Wait for the page's queries to settle (no spinner, network idle). */
export async function settle(page, ms = 600) {
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.waitForTimeout(ms);
}

export async function shot(page, name, { full = false, clip, locator } = {}) {
  const file = join(OUT, `${name}.png`);
  mkdirSync(dirname(file), { recursive: true });
  if (locator) await page.locator(locator).first().screenshot({ path: file });
  else await page.screenshot({ path: file, fullPage: full, clip });
  console.log("wrote", file);
}

async function crawl() {
  const { browser, page } = await open();
  const nav = await (await page.request.get(`${BASE}/api/nav`)).json();
  const paths = ["/", ...nav.items.map((i) => i.path), "/vsphere/vms/w01-vc01/vm-201", "/vsphere/vms/new", "/admin/vsphere/hosts/w01-vc01/host-21", "/admin/vsphere/clusters/w01-vc01/domain-c20", "/vsphere/folders/w01-vc01/group-v310", "/vsphere/datastores/w01-vc01/datastore-42", "/vsphere/templates/libraries/w01-vc01/9a3f6b1e-4d2c-4f7a-9b8e-1c2d3e4f5a61", "/vsphere/templates/libraries/w01-vc01/3e4f5a6b-1c2d-4e3f-9a0b-5c6d7e8f9a83", "/vsphere/storage-policies/w01-vc01/8b1e2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d42", "/vsphere/customization-specs/w01-vc01/linux-app-static", "/admin/vsphere/key-providers/w01-vc01/kmip-hsm01?tab=servers", "/admin/vsphere/key-providers/w01-vc01/w01-nkp01", "/admin/vsphere/roles/w01-vc01/1001", "/admin/vsphere/datastore-clusters/w01-vc01/group-p401?tab=datastores", "/admin/vcf/domains/dom-w01?tab=clusters", "/admin/vcf/bundles/b7d3a5e1-1f0c-4d0c-8a33-90f2c0a10002", "/admin/vcf/tasks/task-3", "/admin/vcf/nsx/firewall/three-tier-app?manager=nsx-w01", "/admin/vcf/certificates?tab=csrs", "/admin/vcf/certificates?tab=ca", "/admin/vcf/passwords?tab=tasks"];
  for (const p of paths) {
    await page.goto(BASE + p);
    await settle(page, 800);
    const errors = await page.locator("[role=alert]").allInnerTexts().catch(() => []);
    console.log(p, errors.length ? `ALERTS: ${errors.join(" | ").slice(0, 200)}` : "");
  }
  console.log("\nmisses:\n" + (await (await page.request.get(`${BASE}/__misses`)).text()));
  await browser.close();
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [cmd, file] = process.argv.slice(2);
  if (cmd === "crawl") await crawl();
  else if (cmd === "shots") {
    const mod = await import(pathToFileURL(resolve(file)).href);
    await mod.default({ open, settle, shot, BASE });
  } else console.log("usage: shoot.mjs crawl | shots <file.mjs>");
}
