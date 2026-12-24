#!/usr/bin/env node
// Mock of Rassvet's own HTTP API for a VMware Cloud Foundation cloud, used to take the
// screenshots of docs/vcf. It serves the built UI (ui/dist) and answers /api/... the way
// the Rassvet server does once signed in to a VCF cloud (SDDC Manager, two vCenters, NSX).
// Nothing here talks to VMware.
//
//   cd ui && pnpm build && node mock/vcf/server.mjs        # http://127.0.0.1:8090
//   PORT=8091 node mock/vcf/server.mjs
//
// Every route lives in fixtures/*.mjs: `export default (r) => { r.get("/path/:id", h) }`.
// A request no fixture answers is logged as "MISS" and listed at /__misses.

import { createServer } from "node:http";
import { readFileSync, readdirSync, existsSync, statSync } from "node:fs";
import { dirname, extname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { findVm } from "./data.mjs";
import { serveConsole } from "./rfb.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const dist = join(here, "../../dist");
const port = Number(process.env.PORT || 8090);

const routes = [];
const compile = (pattern) =>
  new RegExp(
    "^" +
      pattern
        .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
        .replace(/\*$/, "(?<rest>.*)")
        .replace(/:(\w+)/g, "(?<$1>[^/]+)") +
      "$",
  );
const add = (method) => (pattern, handler) => routes.push({ method, pattern, re: compile(pattern), handler });
export const r = { get: add("GET"), post: add("POST"), put: add("PUT"), patch: add("PATCH"), del: add("DELETE"), any: add("*") };

/** An error answer in Rassvet's shape. */
export const fail = (status, message, code) => ({ __status: status, body: { error: { message, code } } });

for (const f of readdirSync(join(here, "fixtures")).filter((f) => f.endsWith(".mjs")).sort()) {
  try {
    const mod = await import(pathToFileURL(join(here, "fixtures", f)).href);
    mod.default(r, { fail });
  } catch (e) {
    console.error(`fixture ${f} skipped:`, e);
  }
}

const misses = new Set();
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".woff": "font/woff", ".png": "image/png", ".json": "application/json" };

function serveStatic(res, path) {
  let file = join(dist, decodeURIComponent(path));
  if (!file.startsWith(dist) || !existsSync(file) || statSync(file).isDirectory()) file = join(dist, "index.html");
  res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" });
  res.end(readFileSync(file));
}

const signedIn = (req) => /(?:^|;\s*)mock_session=1/.test(req.headers.cookie ?? "");

const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  if (url.pathname === "/__misses") {
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(JSON.stringify([...misses], null, 1));
  }
  if (!url.pathname.startsWith("/api/")) return serveStatic(res, url.pathname);

  let raw = "";
  for await (const c of req) raw += c;
  let body;
  try {
    body = raw ? JSON.parse(raw) : undefined;
  } catch {
    body = raw;
  }
  const path = url.pathname.slice(4); // keep the leading "/"
  const open = ["/clouds", "/auth/login", "/session"].includes(path);
  const ctx = { req, res, body, query: url.searchParams, path, signedIn: signedIn(req) };
  let out;
  if (!open && !ctx.signedIn) out = fail(401, "Not signed in");
  else {
    const hit = routes.find((x) => (x.method === "*" || x.method === req.method) && x.re.test(path));
    if (!hit) {
      const key = `${req.method} ${path}${url.search}`;
      if (!misses.has(key)) console.error("MISS", key);
      misses.add(key);
      out = fail(404, `mock: no fixture for ${req.method} ${path}`);
    } else {
      ctx.params = Object.fromEntries(Object.entries(path.match(hit.re).groups ?? {}).map(([k, v]) => [k, decodeURIComponent(v)]));
      try {
        out = await hit.handler(ctx);
      } catch (e) {
        console.error("ERROR", req.method, path, e);
        out = fail(500, String(e?.message ?? e));
      }
    }
  }
  if (res.writableEnded) return;
  if (out === undefined) {
    res.writeHead(204);
    return res.end();
  }
  const status = out?.__status ?? 200;
  const payload = out?.__status ? out.body : out;
  const headers = { "content-type": "application/json", ...(out?.__headers ?? {}) };
  res.writeHead(status, headers);
  res.end(payload === undefined ? "" : JSON.stringify(payload));
});

// The web console of a VM (a WebSocket): a login prompt that echoes what is typed.
server.on("upgrade", (req, socket) => {
  const m = new URL(req.url, "http://x").pathname.match(/^\/api\/platform\/vim\/([^/]+)\/vms\/([^/]+)\/console$/);
  const v = m && signedIn(req) && findVm(decodeURIComponent(m[1]), decodeURIComponent(m[2]));
  if (!v) return socket.end("HTTP/1.1 404 Not Found\r\n\r\n");
  serveConsole(req, socket, [`Ubuntu 24.04.1 LTS ${v.name} tty1`, "", `${v.name} login: `]);
});

server.listen(port, "127.0.0.1", () => console.log(`mock VCF API on http://127.0.0.1:${port}`));
