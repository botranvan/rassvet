/* Rassvet docs viewer: renders the per-platform user guides (docs/openstack, docs/vcf) from the master branch on GitHub. */
(() => {
  "use strict";

  const REPO = "botranvan/rassvet";
  const BRANCH = "master";
  const RAW = `https://raw.githubusercontent.com/${REPO}/${BRANCH}/docs/`;
  const BLOB = `https://github.com/${REPO}/blob/${BRANCH}/docs/`;
  const TREE = `https://github.com/${REPO}/tree/${BRANCH}/docs`;
  const PLAT_KEY = "rassvet-docs-platform";

  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const md = (src) => DOMPurify.sanitize(marked.parse(src, { gfm: true }), { ADD_ATTR: ["target"] });
  const mdInline = (src) => DOMPurify.sanitize(marked.parseInline(src, { gfm: true }));
  const pad = (n) => String(n).padStart(2, "0");
  const ICON = {
    edit: '<svg viewBox="0 0 24 24"><path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>',
    gh: '<svg viewBox="0 0 24 24"><path d="M9 19c-5 1.5-5-2.5-7-3m14 6v-3.9a3.4 3.4 0 0 0-.9-2.6c3.1-.3 6.4-1.5 6.4-7A5.4 5.4 0 0 0 20 4.8 5 5 0 0 0 19.9 1S18.7.7 16 2.5a13.4 13.4 0 0 0-7 0C6.3.7 5.1 1 5.1 1A5 5 0 0 0 5 4.8a5.4 5.4 0 0 0-1.5 3.7c0 5.4 3.3 6.6 6.4 7A3.4 3.4 0 0 0 9 18.1V22"/></svg>',
    clock: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
    chev: '<svg viewBox="0 0 24 24"><path d="m6 9 6 6 6-6"/></svg>',
    user: '<svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></svg>',
    shield: '<svg viewBox="0 0 24 24"><path d="M12 2 4 5v6c0 5 3.4 9.4 8 11 4.6-1.6 8-6 8-11V5l-8-3z"/></svg>',
    vm: '<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/></svg>',
    ref: '<svg viewBox="0 0 24 24"><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6M8 13h8M8 17h5"/></svg>',
    cloud: '<svg viewBox="0 0 24 24"><path d="M7 18h10a4 4 0 0 0 .6-8 6 6 0 0 0-11.5 1.6A3.3 3.3 0 0 0 7 18z"/></svg>',
    server: '<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 7.5h.01M7 16.5h.01"/></svg>',
    book: '<svg viewBox="0 0 24 24"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20V3H6.5A2.5 2.5 0 0 0 4 5.5z"/></svg>',
    arrow: '<svg viewBox="0 0 24 24"><path d="M5 12h14M13 6l6 6-6 6"/></svg>',
  };

  /* Display names and icons for what docs/README.md lists; unknown platforms and groups still work. */
  const PLATFORM_META = {
    openstack: { short: "OpenStack", title: "OpenStack", icon: "cloud" },
    vcf: { short: "VMware", title: "VMware Cloud Foundation & vCenter", icon: "server" },
  };
  const GROUP_ICON = { project: "user", workloads: "vm", admin: "shield", ref: "ref" };
  const REF_FOLDERS = ["plans", "security"];

  const side = $("#docs-side");
  const tabs = $("#docs-plats");
  const nav = $("#docs-nav");
  const filter = $("#docs-filter");
  const content = $("#docs-content");
  const crumbs = $("#docs-crumbs");
  const actions = $("#docs-actions");
  const pager = $("#docs-pager");
  const toc = $("#docs-toc");
  const toggle = $("#docs-toggle");

  /* ------------------------------------------------------------ fetching */
  const cache = new Map();
  const fetchText = (path) => {
    if (!cache.has(path)) {
      cache.set(path, fetch(RAW + path).then((r) => {
        if (!r.ok) throw new Error(`${r.status} ${r.statusText || "error"} for docs/${path}`);
        return r.text();
      }).catch((e) => { cache.delete(path); throw e; }));
    }
    return cache.get(path);
  };

  /* ------------------------------------------------------------- parsing */
  /* docs/README.md: an intro and a table of platforms ("| OpenStack | [`openstack/`](openstack/README.md) | for … |"). */
  const parseRoot = (src) => {
    const intro = [];
    const platforms = [];
    let seenH2 = false;
    for (const line of src.split("\n")) {
      if (/^##\s/.test(line)) seenH2 = true;
      const m = line.match(/^\|\s*([^|]+?)\s*\|\s*\[[^\]]*\]\(([\w-]+)\/README\.md\)\s*\|\s*(.*?)\s*\|\s*$/);
      if (m) { platforms.push({ id: m[2], name: m[1], forMd: m[3] }); continue; }
      if (!seenH2 && !/^#\s/.test(line) && !/^\|/.test(line)) intro.push(line);
    }
    return { introMd: intro.join("\n").trim(), platforms };
  };

  /* docs/<platform>/README.md: intro, one table of guides per "## … guides" section, Features, Background. */
  const parsePlatform = (src, p) => {
    const intro = [];
    const blurbs = {};
    const groups = [];
    const refs = [];
    let features = null;
    let cur = null; // { kind: "group" | "features" | "background" | "other", group, lines }
    for (const line of src.split("\n")) {
      const h2 = line.match(/^##\s+(.*)/);
      if (h2) {
        const t = h2[1].trim();
        cur = /^features$/i.test(t) ? { kind: "features", lines: [] }
          : /^background$/i.test(t) ? { kind: "background", lines: [] }
          : { kind: "group", title: t, group: null, lines: [] };
        if (cur.kind === "features") features = cur;
        continue;
      }
      if (!cur) {
        if (/^#\s/.test(line)) continue;
        // "- **Project guides** — for everyone who …: [`project/`](project/)" becomes that group's blurb.
        const b = line.match(/^-\s+\*\*[^*]+\*\*\s*[—–-]\s*(.*?):?\s*\[`?([\w-]+)\/?`?\]\(\2\/?\)\s*$/);
        if (b) { blurbs[b[2]] = b[1].replace(/:$/, ""); continue; }
        intro.push(line);
        continue;
      }
      cur.lines.push(line);
      if (cur.kind === "group") {
        const m = line.match(/^\|\s*(\d+)\s*\|\s*\[([^\]]+)\]\(([\w-]+)\/([^)#\s]+)\.md\)\s*\|\s*(.*?)\s*\|\s*$/);
        if (m) {
          if (!cur.group) { cur.group = { id: m[3], title: cur.title, pages: [] }; groups.push(cur.group); }
          cur.group.pages.push({ kind: "guide", n: +m[1], title: m[2], folder: m[3], slug: m[4], learn: m[5] });
        }
      } else if (cur.kind === "background") {
        const isPlans = /^-\s*plans?\b/i.test(line);
        for (const l of line.matchAll(/\[([^\]]+)\]\(([\w-]+)\/([^)#\s]+)\.md\)/g)) {
          const after = line.slice(l.index + l[0].length).match(/^\s*[—–-]\s*(.*)$/);
          const title = isPlans && !/plan/i.test(l[1]) ? `${l[1]} plan` : l[1];
          refs.push({ kind: "ref", title, folder: l[2], slug: l[3], learn: after ? after[1].replace(/\.$/, "") : `read the ${title.toLowerCase()}` });
        }
      }
    }
    groups.forEach((g) => { g.blurb = blurbs[g.id] || ""; g.icon = GROUP_ICON[g.id] || "book"; });
    const ref = { id: "ref", title: "Reference", blurb: "Feature list, design plans and security audits.", icon: "ref", pages: [] };
    if (features && features.lines.join("").trim()) {
      ref.pages.push({ kind: "features", title: "Features", folder: "", slug: "features", learn: "see everything this side of Rassvet can do", md: features.lines.join("\n") });
    }
    refs.sort((a, b) => REF_FOLDERS.indexOf(b.folder) - REF_FOLDERS.indexOf(a.folder));
    ref.pages.push(...refs);
    if (ref.pages.length) groups.push(ref);
    const plat = { ...p, introMd: intro.join("\n").trim(), groups, pages: [] };
    for (const g of groups) for (const pg of g.pages) {
      pg.plat = plat; pg.group = g;
      pg.key = pg.kind === "features" ? `${plat.id}/features` : `${plat.id}/${pg.folder}/${pg.slug}`;
      pg.file = pg.kind === "features" ? `${plat.id}/README.md` : `${pg.key}.md`;
      plat.pages.push(pg);
    }
    return plat;
  };

  let root = null;       // { introMd, platforms: [plat] }
  let pages = new Map(); // key -> page
  const routeOf = (k, anchor) => `#/${k}${anchor ? "#" + anchor : ""}`;
  const platOf = (id) => root && root.platforms.find((p) => p.id === id);
  let navPlat = null;
  try { navPlat = localStorage.getItem(PLAT_KEY); } catch (e) {}

  /* ---------------------------------------------------------- sidebar */
  const renderNav = () => {
    tabs.innerHTML = root.platforms.map((p) => `<a href="#/${p.id}" role="tab" data-plat="${p.id}">${ICON[p.icon]}<span>${esc(p.short)}</span></a>`).join("");
    nav.innerHTML = root.platforms.map((p) => `<div class="docs__plat" data-plat="${p.id}">
      <div class="docs__plat-h">${ICON[p.icon]}<span>${esc(p.title)}</span></div>
      <a class="docs__plat-home" href="#/${p.id}" data-key="${p.id}" data-text="">${ICON.book}<span>${esc(p.short)} overview</span></a>
      ${p.groups.map((g) => `<div class="docs__group${g.id === "ref" ? " is-collapsed" : ""}" data-group="${g.id}">
        <button class="docs__group-h" aria-expanded="${g.id !== "ref"}">${ICON[g.icon]}<span>${esc(g.title)}</span><em>${g.pages.length}</em>${ICON.chev}</button>
        <ul>${g.pages.map((pg) => `<li><a href="${routeOf(pg.key)}" data-key="${pg.key}" data-text="${esc([pg.title, pg.learn, p.short, g.title].join(" ").toLowerCase())}">${pg.n ? `<span class="n">${pad(pg.n)}</span>` : `<span class="n">·</span>`}<span>${esc(pg.title)}</span></a></li>`).join("")}</ul>
      </div>`).join("")}
    </div>`).join("") + '<p class="docs__none" hidden>No guides match.</p>';
    $$(".docs__group-h", nav).forEach((b) => b.addEventListener("click", () => {
      const open = b.getAttribute("aria-expanded") !== "true";
      b.setAttribute("aria-expanded", String(open));
      b.parentElement.classList.toggle("is-collapsed", !open);
      b.parentElement.dataset.user = "1"; // the reader chose; stop auto-folding it
    }));
    // Warm the cache when a link is about to be clicked.
    nav.addEventListener("pointerover", (e) => {
      const a = e.target.closest("a[data-key]");
      const pg = a && pages.get(a.dataset.key);
      if (pg) fetchText(pg.file).catch(() => {});
    });
  };

  const showPlatNav = (id) => {
    if (!platOf(id)) id = root.platforms[0].id;
    navPlat = id;
    try { localStorage.setItem(PLAT_KEY, id); } catch (e) {}
    $$("a", tabs).forEach((a) => { const on = a.dataset.plat === id; a.classList.toggle("is-active", on); a.setAttribute("aria-selected", String(on)); });
    $$(".docs__plat", nav).forEach((d) => d.classList.toggle("is-current", d.dataset.plat === id));
  };

  const markActive = (k) => {
    $$("a[data-key]", nav).forEach((a) => a.classList.toggle("is-active", a.dataset.key === k));
    $(".docs__home-link").classList.toggle("is-active", k === "");
    // Keep the sidebar short: show the open page's group, fold the others (Reference stays folded).
    $$(".docs__group", nav).forEach((grp) => {
      if (grp.dataset.user || filter.value) return;
      const has = !!k && !!grp.querySelector(`a[data-key="${k}"]`);
      const pageOpen = !!k && pages.has(k);
      const fold = grp.dataset.group === "ref" ? !has : pageOpen && !has;
      grp.classList.toggle("is-collapsed", fold);
      grp.querySelector(".docs__group-h").setAttribute("aria-expanded", String(!fold));
    });
    const active = $(".docs__group a.is-active", nav);
    if (active) {
      const grp = active.closest(".docs__group");
      grp.classList.remove("is-collapsed");
      grp.querySelector(".docs__group-h").setAttribute("aria-expanded", "true");
      const r = active.getBoundingClientRect(), sr = side.getBoundingClientRect();
      if (r.top < sr.top || r.bottom > sr.bottom) active.scrollIntoView({ block: "center" });
    }
  };

  filter.addEventListener("input", () => {
    const q = filter.value.trim().toLowerCase();
    let shown = 0;
    side.classList.toggle("is-filtering", !!q);
    $$(".docs__plat", nav).forEach((plat) => {
      let pn = 0;
      $$(".docs__group", plat).forEach((grp) => {
        let n = 0;
        $$("a[data-key]", grp).forEach((a) => { const ok = !q || a.dataset.text.includes(q); a.parentElement.hidden = !ok; n += ok; });
        grp.hidden = !n;
        if (q && n) grp.classList.remove("is-collapsed");
        pn += n;
      });
      plat.hidden = !!q && !pn;
      shown += pn;
    });
    if (!q) markActive(currentKey);
    $(".docs__none", nav).hidden = shown > 0;
  });
  filter.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      const first = $$(".docs__group a[data-key]", nav).find((a) => !a.parentElement.hidden && !a.closest("[hidden]") && (filter.value || a.closest(".is-current")));
      if (first) location.hash = first.getAttribute("href");
    }
    if (e.key === "Escape") { filter.value = ""; filter.dispatchEvent(new Event("input")); }
  });

  // Mobile drawer
  const setDrawer = (open) => {
    side.classList.toggle("is-open", open);
    toggle.setAttribute("aria-expanded", String(open));
    document.body.classList.toggle("docs-drawer-open", open);
  };
  toggle.addEventListener("click", () => setDrawer(!side.classList.contains("is-open")));
  side.addEventListener("click", (e) => { const a = e.target.closest("a"); if (a && !a.closest("#docs-plats")) setDrawer(false); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && side.classList.contains("is-open")) setDrawer(false); });

  /* -------------------------------------------------- content helpers */
  const slugify = (t) => t.toLowerCase().trim().replace(/[^\p{L}\p{N}\s-]/gu, "").replace(/\s+/g, "-");
  const setCrumbs = (items) => {
    crumbs.innerHTML = items.map(([label, href]) => `<li>${href ? `<a href="${href}">${esc(label)}</a>` : `<span>${esc(label)}</span>`}</li>`).join("");
  };
  const loading = () => {
    content.innerHTML = '<div class="docs__skel docs__skel--page"><i></i><i></i><i></i><i></i><i></i></div>';
    toc.innerHTML = "";
    pager.innerHTML = "";
  };
  const showError = (err, retry) => {
    content.innerHTML = `<div class="docs__error">
      <h2>Couldn't load this page</h2>
      <p>The docs are read live from the <code>${BRANCH}</code> branch on GitHub, and that request failed.</p>
      <pre><code>${esc(err.message || err)}</code></pre>
      <div class="docs__error-actions"><button class="btn btn--primary btn--sm" id="docs-retry">Try again</button>
      <a class="btn btn--ghost btn--sm" href="${TREE}" target="_blank" rel="noopener">${ICON.gh} Open on GitHub</a></div>
    </div>`;
    $("#docs-retry").addEventListener("click", retry);
  };
  const openLightbox = (src, alt) => {
    const lb = $("#lightbox");
    if (!lb) return;
    const img = $("img", lb);
    img.src = src; img.alt = alt || "";
    lb.hidden = false;
    document.body.style.overflow = "hidden";
  };

  /* Map a docs path ("openstack/project/01-x", "vcf/README", "openstack/project/") to a route, or null. */
  const routeForDoc = (rel, hash) => {
    rel = rel.replace(/\/README$/i, "").replace(/^README$/i, "").replace(/\/$/, "");
    if (!rel) return "#/" + (hash ? hash : "");
    if (pages.has(rel)) return routeOf(rel) + hash;
    const parts = rel.split("/");
    if (platOf(parts[0]) && parts.length <= 2) return `#/${parts[0]}${hash}`;
    return null;
  };

  /* Turn rendered markdown into site-friendly HTML: links, images, tables, code. `dir` is the file's folder under docs/. */
  const enhance = (rootEl, k, dir) => {
    const base = BLOB + dir;
    const used = new Set();
    $$("h1, h2, h3, h4", rootEl).forEach((h) => {
      let id = slugify(h.textContent) || "section";
      let n = 1;
      while (used.has(id)) id = `${slugify(h.textContent)}-${n++}`;
      used.add(id);
      h.id = id;
      if (h.tagName !== "H1") h.insertAdjacentHTML("beforeend", ` <a class="h-anchor" href="${routeOf(k, id)}" aria-label="Link to this section">#</a>`);
    });

    $$("a[href]", rootEl).forEach((a) => {
      if (a.classList.contains("h-anchor")) return;
      const raw = a.getAttribute("href");
      if (raw.startsWith("#")) { a.setAttribute("href", routeOf(k, raw.slice(1))); return; }
      if (/^(https?:)?\/\//i.test(raw) || /^mailto:/i.test(raw)) { a.target = "_blank"; a.rel = "noopener"; return; }
      const u = new URL(raw, base);
      const m = u.pathname.match(/\/blob\/[^/]+\/docs\/(.*?)(\.md)?$/);
      const r = m && (m[2] || m[1] === "" || m[1].endsWith("/")) ? routeForDoc(m[1], u.hash) : null;
      if (r) { a.setAttribute("href", r); return; }
      if (m && !m[2]) u.pathname = u.pathname.replace("/blob/", "/tree/");
      a.href = u.href; a.target = "_blank"; a.rel = "noopener";
    });

    $$("img[src]", rootEl).forEach((img) => {
      const raw = img.getAttribute("src");
      if (!/^(https?:)?\/\//i.test(raw) && !raw.startsWith("data:")) img.src = new URL(raw, RAW + dir).href;
      img.loading = "lazy";
      img.decoding = "async";
      img.addEventListener("load", () => img.classList.add("is-loaded"), { once: true });
      img.addEventListener("click", () => openLightbox(img.src, img.alt));
      // A paragraph holding only an image becomes a figure with a caption.
      const p = img.parentElement;
      if (p.tagName === "P" && p.childNodes.length === 1) {
        const fig = document.createElement("figure");
        fig.className = "docs__fig";
        p.replaceWith(fig);
        fig.appendChild(img);
        if (img.alt) fig.insertAdjacentHTML("beforeend", `<figcaption>${esc(img.alt)}</figcaption>`);
      }
    });

    $$("table", rootEl).forEach((t) => {
      const wrap = document.createElement("div");
      wrap.className = "table-wrap";
      t.replaceWith(wrap);
      wrap.appendChild(t);
    });

    $$("pre", rootEl).forEach((pre) => {
      const code = $("code", pre);
      const lang = (code && (code.className.match(/language-(\S+)/) || [])[1]) || "";
      const head = document.createElement("div");
      head.className = "docs__code-bar";
      head.innerHTML = `<span>${esc(lang || "text")}</span><button class="copy" type="button">Copy</button>`;
      const box = document.createElement("div");
      box.className = "docs__code";
      pre.replaceWith(box);
      box.append(head, pre);
      $("button", head).addEventListener("click", async (e) => {
        const b = e.currentTarget;
        await window.rassvet?.copyText(pre.innerText.trim());
        b.classList.add("is-done"); b.textContent = "Copied ✓";
        setTimeout(() => { b.classList.remove("is-done"); b.textContent = "Copy"; }, 1500);
      });
    });
  };

  /* --------------------------------------------------- table of contents */
  let tocObserver;
  const buildToc = (k) => {
    tocObserver?.disconnect();
    const hs = $$("h2, h3", content);
    if (hs.length < 2) { toc.innerHTML = ""; return; }
    toc.innerHTML = `<div class="docs__toc-h">On this page</div><ul>${hs.map((h) =>
      `<li class="lvl-${h.tagName[1]}"><a href="${routeOf(k, h.id)}" data-id="${h.id}">${esc(h.textContent.replace(/\s*#$/, "").trim())}</a></li>`).join("")}</ul>
      <a class="docs__toc-top" href="${routeOf(k)}">↑ Back to top</a>`;
    const links = new Map($$("a[data-id]", toc).map((a) => [a.dataset.id, a]));
    const visible = new Set();
    tocObserver = new IntersectionObserver((entries) => {
      entries.forEach((e) => (e.isIntersecting ? visible.add(e.target.id) : visible.delete(e.target.id)));
      const first = hs.find((h) => visible.has(h.id));
      if (first) links.forEach((a, id) => a.classList.toggle("is-active", id === first.id));
    }, { rootMargin: "-80px 0px -65% 0px" });
    hs.forEach((h) => tocObserver.observe(h));
  };

  const scrollToAnchor = (anchor, smooth) => {
    const el = anchor && document.getElementById(anchor);
    if (el) {
      const y = el.getBoundingClientRect().top + scrollY - 88;
      scrollTo({ top: y, behavior: smooth && !reduced ? "smooth" : "auto" });
    } else {
      scrollTo({ top: 0, behavior: "auto" });
    }
  };

  const spotlight = () => $$(".docs__card, .docs__platcard", content).forEach((c) => c.addEventListener("pointermove", (e) => {
    const r = c.getBoundingClientRect();
    c.style.setProperty("--x", `${e.clientX - r.left}px`);
    c.style.setProperty("--y", `${e.clientY - r.top}px`);
  }));

  const card = (pg) => `<a class="docs__card spot" href="${routeOf(pg.key)}">
    <span class="n">${pg.n ? pad(pg.n) : esc(pg.kind === "features" ? "Overview" : pg.folder)}</span>
    <b>${esc(pg.title)}</b>
    <small>${pg.kind === "guide" ? "You will learn to " : ""}${mdInline(pg.kind === "guide" ? pg.learn : pg.learn.charAt(0).toUpperCase() + pg.learn.slice(1))}</small>
    <i>${ICON.arrow}</i></a>`;

  /* ------------------------------------------------------------- views */
  let currentKey = null;
  let renderToken = 0;

  const simpleView = (k) => {
    ++renderToken;
    tocObserver?.disconnect();
    currentKey = k;
    markActive(k);
    toc.innerHTML = "";
    pager.innerHTML = "";
  };

  const showHome = () => {
    simpleView("");
    showPlatNav(navPlat);
    document.title = "Docs · Rassvet";
    setCrumbs([["Docs"]]);
    actions.innerHTML = `<a class="docs__act" href="${TREE}" target="_blank" rel="noopener">${ICON.gh}<span>View on GitHub</span></a>`;
    content.innerHTML = `<div class="docs__home">
      <span class="eyebrow">Documentation</span>
      <h1>Rassvet <span class="grad">docs</span></h1>
      <div class="docs__intro">${md(root.introMd)}</div>
      <div class="docs__platcards">${root.platforms.map((p) => `<div class="docs__platcard spot">
        <a class="docs__platcard-h" href="#/${p.id}"><span class="docs__sec-i">${ICON[p.icon]}</span>
          <span><b>${esc(p.title)}</b><small>${mdInline(p.forMd)}</small></span><i>${ICON.arrow}</i></a>
        <ul>${p.groups.map((g) => `<li><a href="${routeOf((g.pages[0] || {}).key || p.id)}">${ICON[g.icon]}<span>${esc(g.title)}</span><em>${g.pages.length}</em></a></li>`).join("")}</ul>
        ${p.pages[0] ? `<a class="btn btn--primary btn--sm" href="${routeOf(p.pages[0].key)}">Start with “${esc(p.pages[0].title)}”</a>` : ""}
      </div>`).join("")}</div>
    </div>`;
    enhance($(".docs__intro", content), "", "");
    spotlight();
    scrollTo({ top: 0, behavior: "auto" });
  };

  const showPlatform = (p, anchor) => {
    if (currentKey === p.id) { scrollToAnchor(anchor, true); return; }
    simpleView(p.id);
    showPlatNav(p.id);
    document.title = `${p.short} · Docs · Rassvet`;
    setCrumbs([["Docs", "#/"], [p.short]]);
    actions.innerHTML = `<a class="docs__act" href="${BLOB}${p.id}/README.md" target="_blank" rel="noopener">${ICON.edit}<span>Edit on GitHub</span></a>`;
    content.innerHTML = `<div class="docs__home">
      <span class="eyebrow">User guide</span>
      <h1>${esc(p.short)} <span class="grad">user guide</span></h1>
      <div class="docs__intro">${md(p.introMd)}</div>
      ${p.groups.map((g) => `<section class="docs__sec" id="${g.id}">
        <header><div class="docs__sec-i">${ICON[g.icon]}</div><div><h2>${esc(g.title)}</h2>${g.blurb ? `<p>${mdInline(g.blurb.charAt(0).toUpperCase() + g.blurb.slice(1))}.</p>` : g.id === "ref" ? `<p>${esc(g.blurb)}</p>` : ""}</div></header>
        <div class="docs__cards">${g.pages.map(card).join("")}</div>
      </section>`).join("")}
    </div>`;
    enhance($(".docs__intro", content), p.id, p.id + "/");
    spotlight();
    const others = root.platforms.filter((o) => o !== p);
    pager.innerHTML = `<a class="pager__link" href="#/"><small>← Back to</small><b>All platforms</b></a>` +
      (p.pages[0] ? `<a class="pager__link pager__link--next" href="${routeOf(p.pages[0].key)}"><small>Start →</small><b>${esc(p.pages[0].title)}</b></a>`
        : others[0] ? `<a class="pager__link pager__link--next" href="#/${others[0].id}"><small>Next →</small><b>${esc(others[0].short)}</b></a>` : "");
    requestAnimationFrame(() => scrollToAnchor(anchor, false));
  };

  const showPage = async (pg, anchor) => {
    const k = pg.key;
    if (currentKey === k) { scrollToAnchor(anchor, true); return; }
    const token = ++renderToken;
    currentKey = k;
    showPlatNav(pg.plat.id);
    markActive(k);
    setCrumbs([["Docs", "#/"], [pg.plat.short, `#/${pg.plat.id}`], [pg.group.title, `#/${pg.plat.id}#${pg.group.id}`], [pg.title]]);
    actions.innerHTML = `<a class="docs__act" href="${BLOB}${pg.file}" target="_blank" rel="noopener">${ICON.edit}<span>Edit on GitHub</span></a>`;
    loading();
    let src;
    try {
      src = pg.kind === "features" ? `# ${pg.plat.short} features\n\n${pg.md}` : await fetchText(pg.file);
    } catch (err) {
      if (token !== renderToken) return;
      currentKey = null;
      showError(err, () => showPage(pg, anchor));
      return;
    }
    if (token !== renderToken) return;

    content.innerHTML = `<div class="prose">${md(src)}</div>`;
    enhance(content, k, pg.file.replace(/[^/]+$/, ""));
    const h1 = $("h1", content);
    const words = content.textContent.trim().split(/\s+/).length;
    if (h1) {
      h1.insertAdjacentHTML("afterend", `<div class="docs__meta">
        <span class="docs__tag docs__tag--plat">${ICON[pg.plat.icon]}${esc(pg.plat.short)}</span>
        <span class="docs__tag docs__tag--${esc(pg.group.id)}">${ICON[pg.group.icon]}${esc(pg.group.title.replace(/ guides$/i, ""))}</span>
        <span>${ICON.clock}${Math.max(1, Math.round(words / 200))} min read</span></div>`);
    }
    document.title = `${pg.title} · ${pg.plat.short} · Docs · Rassvet`;

    const list = pg.plat.pages;
    const i = list.indexOf(pg);
    const prev = list[i - 1], next = list[i + 1];
    const overview = (cls, small) => `<a class="pager__link${cls}" href="#/${pg.plat.id}"><small>${small}</small><b>${esc(pg.plat.short)} overview</b></a>`;
    pager.innerHTML =
      (prev ? `<a class="pager__link" href="${routeOf(prev.key)}"><small>← Previous</small><b>${esc(prev.title)}</b></a>` : overview("", "← Back to")) +
      (next ? `<a class="pager__link pager__link--next" href="${routeOf(next.key)}"><small>Next →${next.group !== pg.group ? " · " + esc(next.group.title) : ""}</small><b>${esc(next.title)}</b></a>` : overview(" pager__link--next", "Back to →"));

    buildToc(k);
    requestAnimationFrame(() => scrollToAnchor(anchor, false));
    if (next && next.kind !== "features") fetchText(next.file).catch(() => {});
  };

  const notFound = (path) => {
    simpleView(null);
    setCrumbs([["Docs", "#/"], ["Not found"]]);
    actions.innerHTML = "";
    content.innerHTML = `<div class="docs__error"><h2>Page not found</h2><p>There is no page at <code>${esc(path)}</code>. The guides were reorganized by platform; pick one from the menu.</p><a class="btn btn--primary btn--sm" href="#/">Back to the docs home</a></div>`;
  };

  const route = () => {
    if (!root) return;
    const h = decodeURIComponent(location.hash.replace(/^#\/?/, ""));
    const cut = h.indexOf("#");
    const path = (cut < 0 ? h : h.slice(0, cut)).replace(/\/$/, "");
    const anchor = cut < 0 ? "" : h.slice(cut + 1);
    // Old links (#/project/…, #/admin/…) were OpenStack guides before the docs were split by platform.
    const legacy = path.match(/^(project|admin)\/([^/]+)$/);
    if (legacy && pages.has(`openstack/${path}`)) { location.replace(routeOf(`openstack/${path}`, anchor)); return; }
    if (!path) return showHome();
    if (platOf(path)) return showPlatform(platOf(path), anchor);
    if (pages.has(path)) return showPage(pages.get(path), anchor);
    notFound(path);
  };

  // Clicking a heading anchor or ToC entry of the open page only scrolls.
  document.addEventListener("click", (e) => {
    const a = e.target.closest('a[href^="#/"]');
    if (!a || e.metaKey || e.ctrlKey || e.shiftKey) return;
    const target = a.getAttribute("href");
    const [path, anchor] = target.replace(/^#\/?/, "").split("#");
    if (currentKey !== null && path === currentKey && anchor) {
      e.preventDefault();
      history.replaceState(null, "", target);
      scrollToAnchor(anchor, true);
    }
  });
  addEventListener("hashchange", route);

  /* -------------------------------------------------------------- start */
  const start = async () => {
    try {
      if (!window.marked || !window.DOMPurify) throw new Error("The Markdown renderer did not load.");
      const r = parseRoot(await fetchText("README.md"));
      if (!r.platforms.length) throw new Error("No platforms were found in docs/README.md.");
      const plats = await Promise.all(r.platforms.map(async (p) => {
        const meta = PLATFORM_META[p.id] || { short: p.name, title: p.name, icon: "book" };
        return parsePlatform(await fetchText(`${p.id}/README.md`), { ...p, ...meta });
      }));
      root = { introMd: r.introMd, platforms: plats };
      pages = new Map(plats.flatMap((p) => p.pages.map((pg) => [pg.key, pg])));
      if (!pages.size) throw new Error("No guides were found in the platform READMEs.");
    } catch (err) {
      nav.innerHTML = "";
      tabs.innerHTML = "";
      showError(err, () => { cache.clear(); start(); });
      return;
    }
    renderNav();
    showPlatNav(navPlat);
    window.rassvet?.addCommands(root.platforms.flatMap((p) => [
      { g: "Docs", i: "book", l: `${p.short} user guide`, k: `${p.title} docs overview`, run: () => { location.hash = `#/${p.id}`; } },
      ...p.pages.map((pg) => ({
        g: `${p.short} · ${pg.group.title}`,
        i: "book", l: pg.title, k: `${pg.learn} ${p.short} docs guide`,
        run: () => { location.hash = routeOf(pg.key); },
      })),
    ]));
    route();
  };
  start();
})();
