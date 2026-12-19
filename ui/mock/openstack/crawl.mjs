#!/usr/bin/env node
// Visit every page of the OpenStack mock as an admin and as a project member, follow the first
// links of each list to its detail pages, open every tab, and report what went wrong: page
// errors, error notices (role=alert), API calls that failed, and calls no fixture answers.
// Lists that show no rows are listed too: some are empty on purpose, the others need data.
//
//   node mock/openstack/crawl.mjs                 # needs server.mjs running
//
// Environment: BASE (http://127.0.0.1:8091), ROLES (admin,member), ONLY (a regex of paths to
// visit), DETAILS (detail pages followed per list, 2), DIALOGS=0 (don't open the "Create…"
// dialogs of the page headers), VERBOSE=1 (print every page visited).
import { createRequire } from "node:module";

const { chromium } = createRequire(import.meta.url)("playwright");
const BASE = process.env.BASE || "http://127.0.0.1:8091";
const ROLES = (process.env.ROLES || "admin,member").split(",");
const ONLY = process.env.ONLY ? new RegExp(process.env.ONLY) : null;
const DETAILS = Number(process.env.DETAILS ?? 2);
const DIALOGS = process.env.DIALOGS !== "0";
const CREATE = /^(Create|New|Launch|Add|Upload|Import|Allocate|Register|Request|Order|Accept)\b/;

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
await context.addCookies([{ name: "mock_session", value: "1", url: BASE }]);
await context.addInitScript(() => {
  try {
    localStorage.setItem("rassvet.lang", "en");
  } catch {}
});
const page = await context.newPage();
let current = null;
const report = [];
const note = (kind, text) => current && current.issues.push(`${kind}: ${text}`);
page.on("pageerror", (e) => note("PAGE ERROR", e.message));
page.on("console", (m) => m.type() === "error" && !/Failed to load resource/.test(m.text()) && note("CONSOLE", m.text().slice(0, 300)));
page.on("response", async (r) => {
  const u = new URL(r.url());
  if (!u.pathname.startsWith("/api/") || r.status() < 400) return;
  let msg = "";
  try {
    const b = await r.json();
    msg = b?.error?.message ?? b?.message ?? JSON.stringify(b).slice(0, 160);
  } catch {}
  note(`HTTP ${r.status()}`, `${r.request().method()} ${u.pathname}${u.search} ${msg}`);
});

async function settle(ms = 500) {
  await page.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => {});
  await page.waitForTimeout(ms);
}
async function alerts() {
  return (await page.locator("main [role=alert]").allInnerTexts().catch(() => [])).map((t) => t.replace(/\s+/g, " ").slice(0, 200));
}

const empties = async () => (await page.locator("main div.py-12.text-center").allInnerTexts().catch(() => [])).map((t) => t.replace(/\s+/g, " ").slice(0, 80));

async function visit(role, path) {
  current = { role, path, issues: [], empty: [] };
  report.push(current);
  if (process.env.VERBOSE) console.log(`[${role}] ${path}`);
  await page.goto(BASE + path);
  await settle(700);
  if (new URL(page.url()).pathname !== path.split("?")[0]) note("REDIRECT", new URL(page.url()).pathname);
  for (const a of await alerts()) note("ALERT", a);
  current.empty.push(...(await empties()));
  const links = async () => page.$$eval("main a[href]", (as) => as.map((a) => a.getAttribute("href"))).catch(() => []);
  const hrefs = await links();
  // Every tab of the page.
  const tabs = await page.locator("main [role=tab]").allInnerTexts().catch(() => []);
  for (const [i, t] of tabs.entries()) {
    if (i === 0) continue;
    await page.locator("main [role=tab]").nth(i).click({ timeout: 3000 }).catch(() => note("TAB", `could not click ${t}`));
    await settle(400);
    for (const a of await alerts()) note(`ALERT [${t.trim()}]`, a);
    current.empty.push(...(await empties()).map((e) => `[${t.trim()}] ${e}`));
    hrefs.push(...(await links()));
  }
  if (DIALOGS) await dialogs(path);
  return [...new Set(hrefs)].filter((h) => h.startsWith(`${path.split("?")[0]}/`));
}

/** Open each "Create…" button of the page header, check the dialog (or page) it opens, close it. */
async function dialogs(path) {
  const buttons = page.locator("main div.mb-6 > div.flex.flex-wrap.gap-2 > button:not([disabled])");
  const labels = (await buttons.allInnerTexts().catch(() => [])).map((t) => t.trim());
  for (const [i, label] of labels.entries()) {
    if (!CREATE.test(label)) continue;
    await buttons.nth(i).click({ timeout: 3000 }).catch(() => note("BUTTON", `could not click ${label}`));
    await settle(500);
    for (const a of (await page.locator("dialog[open] [role=alert]").allInnerTexts().catch(() => [])).map((t) => t.replace(/\s+/g, " ").slice(0, 200))) note(`ALERT [${label}]`, a);
    // Dialogs are native <dialog> elements (no role attribute): Esc closes them.
    if (await page.locator("dialog[open]").count()) {
      current.empty.push(...(await page.locator("dialog[open] div.py-12.text-center").allInnerTexts().catch(() => [])).map((t) => `[${label}] ${t.replace(/\s+/g, " ").slice(0, 80)}`));
      await page.keyboard.press("Escape");
      await page.waitForTimeout(200);
      if (await page.locator("dialog[open]").count()) await page.locator("dialog[open] button", { hasText: /^(Cancel|Close)$/ }).first().click({ timeout: 2000 }).catch(() => {});
      if (await page.locator("dialog[open]").count()) note("DIALOG", `${label} did not close`);
    }
    if (new URL(page.url()).pathname !== path.split("?")[0]) {
      for (const a of await alerts()) note(`ALERT [${label}]`, a);
      await page.goto(BASE + path);
      await settle(400);
    }
  }
}

for (const role of ROLES) {
  await page.request.post(`${BASE}/api/__role/${role}`);
  const nav = await (await page.request.get(`${BASE}/api/nav`)).json();
  const queue = ["/", ...nav.items.map((i) => i.path)].filter((p) => !ONLY || ONLY.test(p));
  const seen = new Set();
  while (queue.length) {
    const p = queue.shift();
    if (seen.has(p)) continue;
    seen.add(p);
    const children = await visit(role, p);
    for (const c of children.filter((c) => !seen.has(c)).slice(0, DETAILS)) queue.unshift(c);
  }
}
await page.request.post(`${BASE}/api/__role/admin`);

let bad = 0;
for (const r of report) {
  if (!r.issues.length) continue;
  bad++;
  console.log(`\n[${r.role}] ${r.path}`);
  for (const i of [...new Set(r.issues)]) console.log(`  ${i}`);
}
console.log("\nempty lists:");
for (const r of report) if (r.empty.length) console.log(`  [${r.role}] ${r.path}: ${[...new Set(r.empty)].join(" | ")}`);
console.log(`\n${report.length} pages visited, ${bad} with problems`);
console.log("\nmisses:\n" + (await (await page.request.get(`${BASE}/__misses`)).text()));
await browser.close();
