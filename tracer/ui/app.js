/* Endpoint Tracer UI: plain JS, no build step. */
(() => {
  "use strict";

  const $ = (sel, root = document) => root.querySelector(sel);
  const state = {
    view: "requests",
    app: "",
    methods: new Set(),
    q: "",
    route: null,
    requests: [],
    selected: null,
    detail: null,
    tab: "overview",
    tablesCache: {},
    endpoints: [],
    sort: { key: "last_ts", dir: -1 },
    flow: { depth: 6, tables: true, zoom: 1 },
    sqlFilter: { text: "", op: "", slowOnly: false, dupOnly: false, sort: "order" },
    open: new Set(),
    ai: {},
    apiSum: {},
    tableSum: {},
    walk: {},
    asks: {},
    chats: {},
    walkFold: {},
    runAll: {},
    aiMissing: {},
  };

  // ------------------------------------------------------------------ utils
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const fmtMs = (ms) => ms == null ? "?" : ms < 1 ? ms.toFixed(2) + " ms" : ms < 1000 ? ms.toFixed(1) + " ms" : (ms / 1000).toFixed(2) + " s";
  const ago = (ts) => {
    const s = Math.max(0, Date.now() / 1000 - ts);
    if (s < 60) return Math.floor(s) + "s ago";
    if (s < 3600) return Math.floor(s / 60) + "m ago";
    if (s < 86400) return Math.floor(s / 3600) + "h ago";
    return new Date(ts * 1000).toLocaleDateString();
  };
  const statusClass = (s) => "s" + String(s || 5)[0];
  const qcClass = (n) => n >= 50 ? "bad" : n >= 20 ? "warn" : "";
  async function api(path, opts) {
    const res = await fetch(path, opts);
    if (!(res.headers.get("Content-Type") || "").includes("json")) {
      throw new Error("The collector didn't understand this request. It's probably older than this page: restart it with bin/tracer serve.");
    }
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || res.statusText);
    return body;
  }
  const qs = (obj) => new URLSearchParams(Object.entries(obj).filter(([, v]) => v !== "" && v != null)).toString();

  // Light Markdown in AI-written text: `code`, **bold**, *italics*. Everything is escaped first.
  function md(s) {
    // Code spans become placeholders first, so **`name`** (bold code) works and code is never re-styled.
    const codes = [];
    return esc(s)
      .replace(/`([^`\n]+)`/g, (_, c) => { codes.push(c); return "\u0000" + (codes.length - 1) + "\u0000"; })
      .replace(/\*\*(?!\s)([^*]+?)\*\*/g, "<strong>$1</strong>")
      .replace(/(^|[^*\w])\*(?![\s*])([^*]+?)\*(?!\w)/g, "$1<em>$2</em>")
      .replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${codes[i]}</code>`);
  }
  const plainMd = (s) => String(s ?? "").replace(/\*\*([^*]+)\*\*/g, "$1").replace(/(^|[^*\w])\*([^*]+)\*/g, "$1$2").replace(/`([^`]+)`/g, "$1");

  // ------------------------------------------------------------------ file links (VS Code + side panel)
  const ICON_VSC = '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path fill="currentColor" d="M11.6 1.1 6.3 6 3.2 3.6 1.9 4.2v7.6l1.3.6 3.1-2.4 5.3 4.9 2.6-1.2V2.3zM3.2 10V6l2 2zm8.3.9L8.2 8l3.3-2.9z"/></svg>';
  const ICON_PEEK = '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><rect x="1.5" y="2.5" width="13" height="11" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M9.5 2.5v11" stroke="currentColor" stroke-width="1.3"/><path d="M11 5.5h2M11 8h2M11 10.5h2" stroke="currentColor" stroke-width="1.1"/></svg>';
  const svg = (body, extra = "") => `<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"${extra}>${body}</svg>`;
  const ICONS = {
    files: svg('<path d="M1.8 4.2c0-.7.5-1.2 1.2-1.2h3l1.4 1.5h5.6c.7 0 1.2.5 1.2 1.2v6.6c0 .7-.5 1.2-1.2 1.2H3c-.7 0-1.2-.5-1.2-1.2z"/>'),
    ghost: svg('<path d="M3.8 13.8V7.2a4.2 4.2 0 0 1 8.4 0v6.6l-1.4-1.1-1.4 1.1L8 12.7l-1.4 1.1-1.4-1.1z"/><circle cx="6.4" cy="7.2" r=".7"/><circle cx="9.6" cy="7.2" r=".7"/>'),
    prev: svg('<path d="M10 3.5 5.5 8l4.5 4.5"/>'),
    next: svg('<path d="M6 3.5 10.5 8 6 12.5"/>'),
    out: svg('<path d="M8 12.5V3.5M4.5 7 8 3.5 11.5 7M3 14h10"/>'),
    values: svg('<path d="M6 2.5c-1.6 0-2 .7-2 2v1.6c0 .9-.6 1.4-1.5 1.9.9.5 1.5 1 1.5 1.9v1.6c0 1.3.4 2 2 2M10 2.5c1.6 0 2 .7 2 2v1.6c0 .9.6 1.4 1.5 1.9-.9.5-1.5 1-1.5 1.9v1.6c0 1.3-.4 2-2 2"/>'),
    square: svg('<rect x="2.5" y="2.5" width="11" height="11" rx="1.5"/>'),
    restore: svg('<rect x="2.5" y="5" width="8.5" height="8.5" rx="1.2"/><path d="M5 5V3.7c0-.7.5-1.2 1.2-1.2h6.1c.7 0 1.2.5 1.2 1.2v6.1c0 .7-.5 1.2-1.2 1.2H11"/>'),
    close: svg('<path d="M4 4l8 8M12 4l-8 8"/>'),
    play: svg('<path d="M5 3.5v9l7-4.5z" fill="currentColor"/>'),
    pause: svg('<path d="M5.5 3.5v9M10.5 3.5v9" stroke-width="2"/>'),
    stop: svg('<rect x="4" y="4" width="8" height="8" rx="1" fill="currentColor"/>'),
    fullscreen: svg('<path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10"/>'),
    unfullscreen: svg('<path d="M6 2.5V6H2.5M13.5 6H10V2.5M10 13.5V10h3.5M2.5 10H6v3.5"/>'),
    loop: svg('<path d="M2.8 7a5 5 0 0 1 8.7-2.9L13 5.6M13 2.6v3h-3M13.2 9a5 5 0 0 1-8.7 2.9L3 10.4M3 13.4v-3h3"/>'),
    trash: svg('<path d="M2.5 4.5h11M6.5 4.5V3h3v1.5M4 4.5l.7 8.5h6.6l.7-8.5M6.8 7v4M9.2 7v4"/>'),
    autoplay: svg('<rect x="1.5" y="2.5" width="13" height="11" rx="1.5"/><path d="M6.5 5.6v4.8L10.4 8z" fill="currentColor"/>'),
    layers: svg('<path d="M8 2 14 5 8 8 2 5z"/><path d="M2 8l6 3 6-3M2 11l6 3 6-3"/>'),
    db: svg('<ellipse cx="8" cy="3.8" rx="5" ry="1.8"/><path d="M3 3.8v8.4c0 1 2.2 1.8 5 1.8s5-.8 5-1.8V3.8M3 8c0 1 2.2 1.8 5 1.8S13 9 13 8"/>'),
    blame: svg('<circle cx="8" cy="8" r="2.6"/><path d="M1.5 8h3.9M10.6 8h3.9"/>'),
    comment: svg('<path d="M2.5 3.5c0-.6.4-1 1-1h9c.6 0 1 .4 1 1v6c0 .6-.4 1-1 1H7l-3 2.5V10.5h-.5c-.6 0-1-.4-1-1z"/><path d="M5 5.5h6M5 7.8h4"/>'),
    eye: svg('<path d="M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8 12.1 12.5 8 12.5 1.5 8 1.5 8z"/><circle cx="8" cy="8" r="2"/>'),
  };
  const isProjectFile = (f) => !!f && !f.startsWith("/") && !f.startsWith("<");
  function refIcons(file, line) {
    if (!isProjectFile(file)) return "";
    const a = `data-file="${esc(file)}" data-line="${+line || 1}"`;
    return `<span class="fref"><button type="button" class="fref-btn" data-vsc ${a} title="Open in VS Code (${esc(file)}:${+line || 1})" aria-label="Open in VS Code">${ICON_VSC}</button><button type="button" class="fref-btn" data-peek ${a} title="Show the file in a side panel" aria-label="Show the file in a side panel">${ICON_PEEK}</button></span>`;
  }

  let toastTimer;
  function toast(msg, bad) {
    const t = $("#toast");
    t.textContent = msg;
    t.className = "toast show" + (bad ? " bad" : "");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (t.className = "toast"), bad ? 6000 : 1800);
  }

  async function openInVSCode(reqId, file, line) {
    try {
      await api(`/api/requests/${reqId}/open`, { method: "POST", headers: { "Content-Type": "application/json", "X-Tracer": "1" }, body: JSON.stringify({ file, line }) });
      toast(`Opening ${file}:${line} in VS Code`);
    } catch (e) { toast(e.message, true); }
  }

  // Capture phase: icon clicks never also toggle the row, open a query, or start a flowchart drag.
  document.addEventListener("click", (e) => {
    const b = e.target.closest("[data-vsc],[data-peek]");
    if (!b || !state.detail) return;
    e.preventDefault();
    e.stopPropagation();
    const file = b.dataset.file, line = +b.dataset.line || 1;
    if (b.hasAttribute("data-vsc")) openInVSCode(state.detail.id, file, line);
    else { const keep = anchorRow(b); openSide(state.detail.id, file, line); keep(); }
  }, true);

  // Opening the code panel narrows the details, so text rewraps and the clicked line moves.
  // Keep that line at the same height on screen while the layout settles, and flash it once.
  function anchorRow(el) {
    const pane = el.closest(".detail-pane");
    if (!pane) return () => {};
    const row = el.closest(".walk-item, .walk-head, li, tr, .card, p") || el;
    const top0 = row.getBoundingClientRect().top;
    return () => {
      const until = performance.now() + 600;
      const fix = () => {
        const diff = row.getBoundingClientRect().top - top0;
        if (Math.abs(diff) > 0.5) pane.scrollTop += diff;
        if (performance.now() < until && row.isConnected) requestAnimationFrame(fix);
      };
      fix();
      row.classList.remove("peek-flash");
      void row.offsetWidth;
      row.classList.add("peek-flash");
      setTimeout(() => row.classList.remove("peek-flash"), 1600);
    };
  }

  // ------------------------------------------------------------------ side panel (source viewer)
  const side = { reqId: null, file: null, part: null, line: 1, cache: {}, trace: null, seq: null, node: null, history: [] };
  const SIDE_DEFAULT = () => Math.round(Math.min(760, Math.max(380, innerWidth * 0.42)));
  const GAP = 6;  // space between the rounded panels
  const sideMax = () => innerWidth - 2 * GAP;
  const clampSide = (w) => Math.round(Math.max(320, Math.min(sideMax(), w)));
  function setSideWidth(w, save = true) {
    w = clampSide(w);
    document.body.style.setProperty("--side-w", w + "px");
    if (save) localStorage.setItem("tracer.sideW", String(w));
  }

  // Everything the side panel needs to step through a request, built once per trace from its call tree:
  // steps[n] = {node, line} for sequence number n, which lines of each file ran (and in which steps),
  // and which project calls were made from each line.
  function traceIndex(d) {
    if (!d) return null;
    if (d._idx) return d._idx;
    const parents = new Map(), steps = [], fileSeq = new Map(), callsFrom = new Map(), returnsFrom = new Map();
    (function walk(n, parent) {
      for (const c of n.children || []) {
        parents.set(c.id, parent);
        for (const [line, sq] of c.seq || []) {
          steps[sq] = { node: c, line };
          let m = fileSeq.get(c.file);
          if (!m) fileSeq.set(c.file, (m = new Map()));
          if (!m.has(line)) m.set(line, []);
          m.get(line).push(sq);
        }
        // the line each call returned from: its last step (a call that never ran a line has none)
        let last = null;
        for (const e of c.seq || []) if (!last || e[1] > last[1]) last = e;
        if (last) {
          let m = returnsFrom.get(c.file);
          if (!m) returnsFrom.set(c.file, (m = new Map()));
          if (!m.has(last[0])) m.set(last[0], []);
          m.get(last[0]).push(c);
        }
        if (parent && c.call_line != null) {
          let m = callsFrom.get(parent.file);
          if (!m) callsFrom.set(parent.file, (m = new Map()));
          if (!m.has(c.call_line)) m.set(c.call_line, []);
          m.get(c.call_line).push(c);
        }
        walk(c, c);
      }
    })(d.calls || { children: [] }, null);
    for (const m of fileSeq.values()) for (const list of m.values()) list.sort((a, b) => a - b);
    return (d._idx = { parents, steps, fileSeq, callsFrom, returnsFrom, total: steps.length ? steps.length - 1 : 0 });
  }

  // Names in the calling line that refer to a call: "get" for OnboardingSubscription.get, and the class
  // name for a constructor (Foo.__init__ is called as Foo(...)).
  function callNames(c) {
    const parts = String(c.fn).split(".");
    const last = parts[parts.length - 1];
    if (last.startsWith("<")) return [];
    if (last === "__init__" || last === "__new__") return parts.length > 1 ? [parts[parts.length - 2]] : [];
    if (last.startsWith("__") && last.endsWith("__")) return [];
    return [last];
  }

  // Open a file in the side panel. opts.nav: moving inside the panel (keeps step and history);
  // opts.seq: the step to mark; opts.node: the call the step belongs to.
  async function openSide(reqId, file, line, opts = {}) {
    if (!opts.nav) {
      side.trace = state.detail && state.detail.id === reqId ? state.detail : side.trace;
      side.history = [];
      side.seq = null;
      side.node = null;
    }
    if ("seq" in opts) side.seq = opts.seq;
    if ("node" in opts) side.node = opts.node;
    side.ret = opts.ret || null;
    if (side.part) { side.part = null; $("#side").classList.remove("showing-part"); $("#side-file").textContent = ""; $("#side-file").title = ""; $("#side-vsc").disabled = false; if (ask.mode === "req") renderParts(state.chats[ask.reqId]); }
    Object.assign(side, { reqId, file, line });
    if (side.valsOpen && side.vals && side.vals.reqId !== reqId) { side.vals = null; renderVals(); }
    showSide();
    revealInTree(file);
    const body = $("#side-body");
    const key = reqId + "|" + file;
    if (!side.cache[key]) {
      if (body.querySelector(".src")) sideLoading(true);  // keep the code in view under a loader while the file comes
      else { $("#side-note").textContent = ""; body.innerHTML = '<div class="spinner" style="padding:16px">Loading…</div>'; }
      try { side.cache[key] = await api(`/api/requests/${reqId}/source?` + qs({ file })); }
      catch (e) { sideLoading(false); body.innerHTML = `<div class="error-box" style="margin:12px">${esc(e.message)}</div>`; delete body.dataset.key; return; }
      if (side.file !== file || side.reqId !== reqId) return;
    }
    if (body.dataset.key !== key && !srcDom.has(key) && side.cache[key].text.length > 60000) {
      // a big file drawn for the first time: show the loader for a frame first, so the wait is visible
      sideLoading(true);
      await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
      if (side.file !== file || side.reqId !== reqId) return;
    }
    sideLoading(false);
    if (body.dataset.key !== key) { renderSideFile(key); paintComments(); }
    prefetchSources(reqId);
    paintCommentsBtn();
    if (showComments && !cmts[key]) loadComments(reqId, file);
    if (!lineCmts[key]) loadLineComments(reqId, file);
    markSide();
    requestAnimationFrame(() => { const at = side.seq ? stepLine() : line; if (applyKeepY(at)) return; const el = document.getElementById("src-" + at); if (el) el.scrollIntoView({ block: "center" }); });
  }

  // Load every file this request ran in the background, so stepping into another file shows it at once.
  const prefetched = new Set();
  async function prefetchSources(reqId) {
    const idx = side.trace && side.trace.id === reqId ? traceIndex(side.trace) : null;
    if (!idx || prefetched.has(reqId)) return;
    prefetched.add(reqId);
    for (const file of idx.fileSeq.keys()) {
      const k = reqId + "|" + file;
      if (side.cache[k] || !isProjectFile(file)) continue;
      try { side.cache[k] = await api(`/api/requests/${reqId}/source?` + qs({ file })); } catch { /* opened on demand instead */ }
    }
    // draw the request's biggest files ahead of time, a file per idle moment, so stepping into them is quick
    const idle = window.requestIdleCallback || ((f) => setTimeout(f, 50));
    const big = [...idx.fileSeq.keys()].map((f) => reqId + "|" + f).filter((k) => side.cache[k]?.text.length > 20000)
      .sort((a, b) => side.cache[b].text.length - side.cache[a].text.length).slice(0, SRC_DOM_MAX - 1);
    const next = () => {
      const k = big.shift();
      if (!k || side.reqId !== reqId) return;
      if (!srcDom.has(k) && $("#side-body").dataset.key !== k) srcDom.set(k, buildSrc(k));
      prepSeqCells(srcDom.get(k), k.slice(k.indexOf("|") + 1));
      idle(next);
    };
    idle(next);
  }
  const sideIdx = () => (side.trace && side.trace.id === side.reqId ? traceIndex(side.trace) : null);
  const stepLine = () => { const st = sideIdx()?.steps[side.seq]; return st ? st.line : side.line; };

  // Drawn code views, kept per file so going back to a file (or into one drawn ahead of time) doesn't
  // highlight and lay out thousands of lines again. The few most recent are kept.
  const SRC_DOM_MAX = 8, srcDom = new Map();  // "reqId|file" -> .src element
  const hlCache = new Map();                  // "reqId|file|kind" -> highlighted lines
  function highlighted(key, kind, make) {
    const k = key + "|" + kind;
    if (!hlCache.has(k)) { hlCache.set(k, addArgHints(make(), side.cache[key]?.hints)); if (hlCache.size > 24) hlCache.delete(hlCache.keys().next().value); }
    return hlCache.get(k);
  }
  // Ghost parameter names before call arguments, like an IDE's inlay hints: f(name: x). The collector works
  // them out ([line, column, name], see definition.call_hints); each goes into the line's highlighted HTML
  // at that character as an empty span whose ::before shows the name, so it's never part of the line's text
  // (copying, search and line lookups don't see it).
  function addArgHints(lines, hints) {
    if (!hints?.length) return lines;
    const byLine = new Map();
    for (const [ln, col, name] of hints) (byLine.get(ln) || byLine.set(ln, []).get(ln)).push([col, name]);
    return lines.map((h, i) => {
      const want = byLine.get(i + 1);
      if (!want || !h) return h;
      let out = "", count = 0, j = 0, w = 0;
      const tag = (name) => `<span class="arg-hint" data-h="${esc(name)}"></span>`;
      while (j < h.length) {
        // insert before this character (and before any tags that open here, but after ones that close)
        while (w < want.length && want[w][0] <= count && !h.startsWith("</", j)) out += tag(want[w++][1]);
        if (h[j] === "<") { const e = h.indexOf(">", j); out += h.slice(j, e + 1); j = e + 1; continue; }
        const len = h[j] === "&" ? h.indexOf(";", j) - j + 1 : 1;
        out += h.slice(j, j + len); j += len; count++;
      }
      return out;
    });
  }
  function renderSideFile(key) {
    clearMatches();
    const body = $("#side-body");
    const old = body.querySelector(".src");
    if (old && body.dataset.key && !body.dataset.key.startsWith("part:")) srcDom.set(body.dataset.key, old);  // keep it for later
    let el = srcDom.get(key);
    srcDom.delete(key);
    if (!el) el = buildSrc(key);
    while (srcDom.size > SRC_DOM_MAX) srcDom.delete(srcDom.keys().next().value);
    body.dataset.key = key;
    body.replaceChildren(el);
    markPicked();
  }
  // Line-number column: room for the numbers and, before them, the arrow on lines that call a function.
  // A line that both calls and returns (e.g. `return f(x)`) has both arrows, so its file gets 14px more.
  const lnPad = (file) => {
    const idx = sideIdx(), c = idx?.callsFrom.get(file), r = idx?.returnsFrom.get(file);
    if (c && r) for (const l of r.keys()) if (c.has(l)) return 42;
    return 28;
  };
  const lnWidth = (count, file) => `calc(${String(count).length}ch + ${lnPad(file)}px)`;
  // the reverse arrow, on lines a call went back out from (its last line), to the line that called it
  const RET_ICON = '<svg viewBox="0 0 12 12" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M2 3h5a2.75 2.75 0 0 1 0 5.5H3.5"/><path d="M5 6.8 3.2 8.5 5 10.2"/></svg>';
  function retIcon(list) {
    const fns = [...new Set((list || []).map((c) => shortFn(c.fn)))];
    return `<span class="ret-ic" title="${esc(fns.slice(0, 4).join(", "))}${fns.length > 4 ? ", …" : ""} returned from here, back to the line that called it">${RET_ICON}</span>`;
  }
  const lineIcons = (calls, rets, n) => (calls.has(n) ? callIcon(calls.get(n)) : "") + (rets.has(n) ? retIcon(rets.get(n)) : "");
  const CALL_ICON = '<svg viewBox="0 0 12 12" width="11" height="11" style="transform:scaleX(-1)" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M2 3h5a2.75 2.75 0 0 1 0 5.5H3.5"/><path d="M5 6.8 3.2 8.5 5 10.2"/></svg>';
  function callIcon(list) {
    const fns = [...new Set((list || []).map((c) => shortFn(c.fn)))];
    return `<span class="call-ic" title="Goes into ${esc(fns.slice(0, 4).join(", "))}${fns.length > 4 ? ", …" : ""} and comes back to this line">${CALL_ICON}</span>`;
  }
  function buildSrc(key) {
    const src = side.cache[key], file = key.slice(key.indexOf("|") + 1), idx = sideIdx();
    const seqs = idx && idx.fileSeq.get(file);
    const ran = seqs ? Object.fromEntries([...seqs].map(([l, list]) => [l, list.length])) : (src.ran || {});
    const calls = (idx && idx.callsFrom.get(file)) || new Map();
    const rets = (idx && idx.returnsFrom.get(file)) || new Map();
    const names = new Map([...calls].map(([l, list]) => [l, new Set(list.flatMap(callNames))]));
    const lines = highlighted(key, "live", () => highlightPython(src.text, /\.py$/.test(file), names, fileVarNames(file)));
    const digits = String(idx ? idx.total : 0).length;
    const ig = indentGuides(src.text);
    const box = document.createElement("div");
    box.innerHTML = `<div class="src${seqs ? " has-seq" : ""}" style="--seq-w:${digits * 2 + 6}ch;--ln-w:${lnWidth(lines.length, file)};--igu:${ig.unit}">${lines.map((h, i) => {
      const n = i + 1, g = Math.floor((ig.ind[i] || 0) / ig.unit);
      return `<div class="src-line${ran[n] ? " ran" : ""}${calls.has(n) ? " has-call" : ""}" id="src-${n}" data-line="${n}"><span class="ln">${lineIcons(calls, rets, n)}${n}</span><span class="seq-cell"></span><span class="code"${g ? ` style="--ig:${g}"` : ""}>${h || " "}</span></div>`;
    }).join("")}</div>`;
    const el = box.firstElementChild;
    el._ind = ig.ind; el._unit = ig.unit;
    return el;
  }
  // Fill a drawn (not shown) file's step numbers and fit their column ahead of time, while the browser is
  // idle, so showing it only has to mark the current step. Measured in a hidden box as wide as the code view.
  function prepSeqCells(el, file) {
    const seqs = sideIdx()?.fileSeq.get(file), body = $("#side-body");
    if (!seqs || !el || el.isConnected || el.dataset.seqs === side.reqId) return;
    for (const [line, list] of seqs) { const cell = el.children[line - 1]?.querySelector(".seq-cell"); if (cell) cell.innerHTML = seqCellHTML(list, null); }
    el.dataset.seqs = side.reqId;
    el.dataset.active = "";
    const box = document.createElement("div");
    box.style.cssText = `position:absolute;visibility:hidden;pointer-events:none;left:0;top:0;width:${body.clientWidth}px;height:0;overflow:hidden`;
    box.appendChild(el);
    body.appendChild(box);
    el.style.setProperty("--seq-w", "0px");
    let w = 0;
    el.querySelectorAll(".seq-cell:not(:empty)").forEach((c) => { w = Math.max(w, c.scrollWidth); });
    el.style.setProperty("--seq-w", Math.ceil(w + 8) + "px");
    el.remove(); box.remove();
  }
  // A loader over the code panel while a file is fetched or drawn; the code under it stays in view.
  function sideLoading(on) {
    const el = $("#side-loading");
    if (el) el.classList.toggle("on", on);
  }

  // ---------------------------------------------------------------- code comments
  // Comments from Claude shown above code lines (like an IDE's inline hints): an overview on each function
  // that ran, and what its loops and unclear variables mean. They're extra rows with no line number, so the
  // file's own line numbers carry on unchanged. Written on demand per file (Comments button), cached per function.
  let showComments = localStorage.getItem("tracer.comments") === "1";
  const cmts = {};            // "reqId|file" -> { comments: { line: [text] }, total, missing, … }
  const cmtBusy = new Set();  // "reqId|file" being written
  const cmtKey = () => side.reqId + "|" + side.file;
  function paintCommentsBtn() {
    const b = $("#side-comments");
    if (!b) return;
    const st = cmts[cmtKey()], busy = cmtBusy.has(cmtKey());
    b.setAttribute("aria-pressed", String(showComments));
    b.disabled = busy || !!side.part;
    b.innerHTML = (busy ? '<span class="spinner-inline"></span>' : ICONS.comment) + `<span>${busy ? "Writing…" : "Comments"}</span>`;
    b.title = busy ? "Claude is writing comments for the functions in this file that ran…"
      : showComments ? "Hide the comments"
      : st && st.missing ? "Write comments that explain the functions in this file that ran (by Claude Code, counts toward your plan) and show them"
      : "Show comments that explain the functions in this file that ran";
  }
  async function loadComments(reqId, file) {
    try { cmts[reqId + "|" + file] = await api(`/api/requests/${reqId}/comments?` + qs({ file })); } catch { return; }
    if (side.reqId === reqId && side.file === file) { paintComments(); paintCommentsBtn(); }
  }
  async function writeComments(reqId, file) {
    const key = reqId + "|" + file;
    if (cmtBusy.has(key)) return;
    cmtBusy.add(key);
    paintCommentsBtn(); paintComments();
    try { cmts[key] = await api(`/api/requests/${reqId}/comments?` + qs({ file }), { method: "POST", headers: { "X-Tracer": "1" } }); }
    catch (e) { cmts[key] = { ...(cmts[key] || {}), error: e.message }; }
    cmtBusy.delete(key);
    if (cmts[key].error) toast("Couldn't write comments: " + cmts[key].error, true);
    if (state.detail?.id === reqId) aiNeeds(state.detail).then(() => paintRunAllBtn(state.detail));
    if (side.reqId === reqId && side.file === file) { paintComments(); paintCommentsBtn(); }
  }
  $("#side-comments").onclick = async () => {
    if (!side.reqId || side.part) return;
    showComments = !showComments;
    localStorage.setItem("tracer.comments", showComments ? "1" : "0");
    paintCommentsBtn(); paintComments();
    if (!showComments) return;
    const reqId = side.reqId, file = side.file;
    if (!cmts[reqId + "|" + file]) await loadComments(reqId, file);
    const st = cmts[reqId + "|" + file];
    if (st && st.missing > 0 && !st.generating) writeComments(reqId, file);
    else if (st && !st.total) toast("No function in this file ran in this request, so there's nothing to comment.");
  };
  new ResizeObserver(() => { const b = $("#side-body"); b.style.setProperty("--cmt-w", b.clientWidth + "px"); }).observe($("#side-body"));
  // Comment rows above their lines; rowAt(n) gives line n's row. Shared by the code view and caller cards.
  // Each entry is a comment's text, or { t, line } for a comment on one line you asked for (with ✕ to hide
  // it), or { t, busy } while Claude writes one.
  const cmtRowHTML = (c, indent) => {
    const o = typeof c === "string" ? { t: c } : c;
    return `<div class="src-cmt${o.line ? " lc" : ""}${o.busy ? " lc busy" : ""}"><span class="ln"></span><span class="seq-cell"></span><span class="code" style="--ind:${indent}ch"><span class="cmt-text">${o.busy ? '<span class="spinner-inline"></span>' : '<span class="cmt-mark">#</span>'} ${esc(o.t)}${o.line ? `<button type="button" class="lc-hide" data-lc-hide="${o.line}" title="Hide this comment (ask again with the comment icon at the end of the line)" aria-label="Hide this comment">✕</button>` : ""}</span></span></div>`;
  };
  function insertCommentRows(want, rowAt) {
    for (const [ln, texts] of Object.entries(want)) {
      let row = rowAt(+ln);
      if (!row) continue;
      // a function's overview goes above its decorators, like an IDE does
      if (/^\s*(async\s+)?def\s/.test(row.querySelector(".code").textContent)) {
        for (let n = +ln - 1, up = rowAt(n); up && /^\s*@/.test(up.querySelector(".code").textContent); up = rowAt(--n)) row = up;
      }
      const indent = (row.querySelector(".code").textContent.match(/^[ \t]*/)[0]).replace(/\t/g, "    ").length;
      row.insertAdjacentHTML("beforebegin", texts.map((t) => cmtRowHTML(t, indent)).join(""));
    }
  }
  function paintComments() {
    const body = $("#side-body"), src = body.querySelector(".src");
    if (!src || side.part) return;
    const key = cmtKey(), st = cmts[key], busy = cmtBusy.has(key);
    const want = commentsFor(key);
    // keep the line at the top of the view where it is while comment rows come and go
    const top0 = body.getBoundingClientRect().top;
    const anchor = [...src.querySelectorAll(".src-line")].find((r) => r.getBoundingClientRect().bottom > top0);
    const y0 = anchor?.getBoundingClientRect().top;
    src.querySelectorAll(".src-cmt, .cmt-note").forEach((x) => x.remove());
    body.style.setProperty("--cmt-w", body.clientWidth + "px");  // comments wrap within the visible width
    insertCommentRows(want, (n) => document.getElementById("src-" + n));
    if (showComments && st && (busy || st.missing > 0)) {
      src.insertAdjacentHTML("afterbegin", `<div class="cmt-note">${busy ? '<span class="spinner-inline"></span> Claude is writing comments for the functions in this file that ran…'
        : `${st.missing} function${st.missing === 1 ? "" : "s"} in this file that ran ${st.missing === 1 ? "has" : "have"} no comments yet. <button type="button" class="ghost cmt-write">Write comments</button>`}</div>`);
      src.querySelector(".cmt-write")?.addEventListener("click", () => writeComments(side.reqId, side.file));
    }
    if (anchor && y0 != null) body.scrollTop += anchor.getBoundingClientRect().top - y0;
  }

  // ---- comments on one line: the comment icon at the end of a line (on hover) asks Claude about that line
  // (with the block it's in and the recorded values) and shows the answer above it. Saved, and shown
  // whether or not the Comments toggle is on.
  const lineCmts = {};       // "reqId|file" -> { line: text }
  const lineBusy = new Map(); // "reqId|file" -> Set of lines being written
  // What to show above each line: the Comments toggle's comments, then line comments. null when none (cards).
  function commentsFor(key, orNull) {
    const st = cmts[key], out = {};
    if (showComments && st?.comments) for (const [l, ts] of Object.entries(st.comments)) out[l] = [...ts];
    for (const [l, t] of Object.entries(lineCmts[key] || {})) (out[l] ||= []).push({ t, line: +l });
    for (const l of lineBusy.get(key) || []) (out[l] ||= []).push({ t: "Claude is writing a comment for this line…", busy: true });
    return orNull && !Object.keys(out).length ? null : out;
  }
  async function loadLineComments(reqId, file) {
    try { lineCmts[reqId + "|" + file] = (await api(`/api/requests/${reqId}/line-comments?` + qs({ file }))).comments || {}; } catch { return; }
    if (side.reqId === reqId && side.file === file && Object.keys(lineCmts[reqId + "|" + file]).length) paintComments();
  }
  async function postLineComment(reqId, file, body) {
    const key = reqId + "|" + file;
    const r = await api(`/api/requests/${reqId}/line-comments`, { method: "POST", headers: { "X-Tracer": "1", "Content-Type": "application/json" }, body: JSON.stringify({ file, ...body }) });
    lineCmts[key] = r.comments || {};
    if (r.error) throw new Error(r.error);
  }
  async function writeLineComment(reqId, file, line, seq) {
    const key = reqId + "|" + file;
    if (!lineBusy.has(key)) lineBusy.set(key, new Set());
    if (lineBusy.get(key).has(line)) return;
    lineBusy.get(key).add(line);
    if (side.reqId === reqId && side.file === file) paintComments();
    try { await postLineComment(reqId, file, { line, seq }); }
    catch (e) { toast("Couldn't write a comment for this line: " + e.message, true); }
    lineBusy.get(key).delete(line);
    if (side.reqId === reqId && side.file === file) paintComments();
  }
  // the code view's bottom scrollbar (a thin line) shows only while it scrolls sideways: .hscroll for a moment
  // after scrollLeft changes; scrolling down leaves it hidden
  (function sideHScrollbar() {
    const body = $("#side-body");
    let left = body.scrollLeft, timer = 0;
    body.addEventListener("scroll", () => {
      if (body.scrollLeft === left) return;
      left = body.scrollLeft;
      body.classList.add("hscroll");
      clearTimeout(timer);
      timer = setTimeout(() => body.classList.remove("hscroll"), 900);
    }, { passive: true });
  })();
  const lcBtn = document.createElement("button");
  lcBtn.type = "button";
  lcBtn.className = "lc-btn";
  lcBtn.innerHTML = ICONS.comment;
  lcBtn.title = "Comment on this line: Claude explains it (and the loop or condition it belongs to) above it (counts toward your plan)";
  lcBtn.setAttribute("aria-label", "Comment on this line");
  // ...and the Claude icon next to it opens the Claude panel's "This line" tab to ask about that line
  const askLineBtn = document.createElement("button");
  askLineBtn.type = "button";
  askLineBtn.className = "lc-btn ask-line-btn";
  askLineBtn.title = "Ask Claude about this line (opens the Claude panel; counts toward your plan)";
  askLineBtn.setAttribute("aria-label", "Ask Claude about this line");
  $("#side-body").addEventListener("mouseover", (e) => {
    const row = e.target.closest(".src-line");
    const code = row && !side.part && row.querySelector(".code");
    if (code && !code.textContent.trim()) { lcBtn.remove(); askLineBtn.remove(); return; }  // empty line: nothing to ask about
    if (code && lcBtn.parentNode !== code) {
      if (!askLineBtn.innerHTML) askLineBtn.innerHTML = ICON_CLAUDE;
      code.append(lcBtn, askLineBtn);
    }
  });
  $("#side-body").addEventListener("mouseleave", () => { lcBtn.remove(); askLineBtn.remove(); });
  askLineBtn.addEventListener("mousedown", (e) => e.stopPropagation());
  askLineBtn.addEventListener("click", (e) => {
    e.preventDefault(); e.stopPropagation();
    const row = askLineBtn.closest(".src-line");
    if (!row || side.part) return;
    lcBtn.remove(); askLineBtn.remove();
    const cur = sideIdx()?.steps[side.seq];
    askAboutCodeLine(side.reqId, side.file, +row.dataset.line, cur && cur.node.file === side.file ? side.seq : null,
      row.querySelector(".code").textContent.trim());
  });
  lcBtn.addEventListener("mousedown", (e) => e.stopPropagation());
  lcBtn.addEventListener("click", (e) => {
    e.preventDefault(); e.stopPropagation();
    const row = lcBtn.closest(".src-line");
    if (!row || side.part) return;
    lcBtn.remove();
    const line = +row.dataset.line;
    if (lineCmts[side.reqId + "|" + side.file]?.[line]) { toast("This line already has a comment, shown above it."); return; }
    const cur = sideIdx()?.steps[side.seq];
    writeLineComment(side.reqId, side.file, line, cur && cur.node.file === side.file ? side.seq : null);
  });
  $("#side-body").addEventListener("click", async (e) => {
    const b = e.target.closest("[data-lc-hide]");
    if (!b) return;
    e.preventDefault(); e.stopPropagation();
    const reqId = side.reqId, file = side.file;
    try { await postLineComment(reqId, file, { line: +b.dataset.lcHide, hide: true }); }
    catch (err) { toast("Couldn't hide the comment: " + err.message, true); return; }
    if (side.reqId === reqId && side.file === file) paintComments();
  });

  // Update the step markers: sequence numbers on every line that ran, the current step, the target line.
  // When the next step is in another file, mark what on this line takes it there: the call (a class name for
  // its __init__), or the return that goes back to the caller.
  function markJump(body, idx, cur, curLine) {
    body.querySelectorAll("mark.jump").forEach((m) => m.replaceWith(...m.childNodes));
    body.querySelectorAll(".src-line.jumps").forEach((r) => { r.classList.remove("jumps"); r.removeAttribute("title"); });
    const next = cur && curLine && nextPos();
    if (!next || next.node.file === cur.node.file) return;
    const row = document.getElementById("src-" + curLine), code = row?.querySelector(".code");
    if (!code) return;
    let c = next.node;
    while (c && idx.parents.get(c.id) && idx.parents.get(c.id).id !== cur.node.id) c = idx.parents.get(c.id);
    const into = c && idx.parents.get(c.id)?.id === cur.node.id;
    const words = into ? callNames(c) : ["return", "yield"];
    row.classList.add("jumps");
    row.title = into ? `Next step goes into ${c.fn} (${next.node.file})` : `Next step goes back to ${next.node.file}`;
    for (const w of words) if (wrapWord(code, w, into)) return;
    // the function it goes into isn't named here (it's reached through a library, like Django calling the
    // middleware chain): mark the call on this line that leads there
    if (into) for (const m of code.textContent.matchAll(/([A-Za-z_]\w*)\s*\(/g)) if (!PY_KW.has(m[1]) && wrapWord(code, m[1], true)) return;
  }
  // Wrap the first whole-word match of w in the code (preferring one followed by "(" for calls) in <mark class="jump">.
  function wrapWord(code, w, call) {
    const re = new RegExp(`(^|[^\\w])(${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})(?!\\w)`, "g");
    const hits = [];
    const walk = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
    for (let t = walk.nextNode(); t; t = walk.nextNode()) {
      re.lastIndex = 0;
      for (let m; (m = re.exec(t.data));) hits.push({ t, i: m.index + m[1].length, after: t.data.slice(m.index + m[0].length) || t.nextSibling?.textContent || walk.currentNode.parentNode.nextSibling?.textContent || "" });
    }
    if (!hits.length) return false;
    const h = (call && hits.find((x) => /^\s*\(/.test(x.after))) || hits[0];
    const r = document.createRange();
    r.setStart(h.t, h.i); r.setEnd(h.t, h.i + w.length);
    const mark = document.createElement("mark");
    mark.className = "jump";
    r.surroundContents(mark);
    return true;
  }
  function markSide() {
    if (side.seq) side.lastSeq = { reqId: side.reqId, seq: side.seq };  // the current step, kept while you look at other files (double tap Shift returns to it)
    if (side.valsOpen && side.seq && !pickedVar() && side.stepVals?.seq !== side.seq) renderVals();  // a new step: its values
    const idx = sideIdx(), file = side.file, body = $("#side-body");
    const seqs = idx && idx.fileSeq.get(file);
    const cur = side.seq && idx?.steps[side.seq];
    const curLine = cur && cur.node.file === file ? cur.line : null;
    body.querySelectorAll(".src-line.step, .src-line.target").forEach((el) => el.classList.remove("step", "target"));
    const srcEl = body.querySelector(".src");
    if (seqs && srcEl) {
      const fresh = srcEl.dataset.seqs !== side.reqId, changed = [];
      const paint = (line) => {
        const list = seqs.get(line), cell = list && body.querySelector(`#src-${line} .seq-cell`);
        if (cell) { cell.innerHTML = seqCellHTML(list, line === curLine ? side.seq : null); changed.push(cell); }
      };
      if (fresh) for (const line of seqs.keys()) paint(line);
      else {
        const was = +srcEl.dataset.active || 0;
        if (was) paint(was);
        if (curLine && curLine !== was) paint(curLine);
      }
      srcEl.dataset.seqs = side.reqId;
      srcEl.dataset.active = curLine || "";
      fitSeqColumn(fresh ? null : changed);
    }
    markJump(body, idx, cur, curLine);
    const target = document.getElementById("src-" + (curLine || side.line));
    if (target) target.classList.add(curLine ? "step" : "target");
    ghostSync();
    paintGhost();
    $("#side-out").disabled = !canStepOut();
    $("#side-prev").disabled = $("#side-next").disabled = !(idx && idx.total);
    const ranCount = seqs ? seqs.size : Object.keys(side.cache[side.reqId + "|" + file]?.ran || {}).length;
    const lines = side.cache[side.reqId + "|" + file]?.lines_recorded;
    const fnName = cur ? String(cur.node.fn).split(".").pop() : "";
    const stepEl = $("#side-step");
    if (idx && idx.total && seqs !== undefined) {
      // "Step [n]/total · fn": type a step number and press Enter to jump to it.
      if (!stepEl.querySelector("input")) stepEl.innerHTML = `Step <input type="text" inputmode="numeric" class="step-input" aria-label="Go to step" title="Type a step number and press Enter"><span class="step-of"></span><span class="step-fn"></span>`;
      const inp = stepEl.querySelector("input");
      if (document.activeElement !== inp) inp.value = side.seq || "";
      inp.placeholder = "–";
      inp.style.width = Math.max(2, String(idx.total).length) + 1 + "ch";
      stepEl.querySelector(".step-of").textContent = `/${idx.total}`;
      stepEl.querySelector(".step-fn").textContent = cur ? ` · ${fnName}${side.ret ? ` · back from ${String(side.ret.from.fn).split(".").pop()}` : ""}` : "";
      stepEl.title = cur ? `Step ${side.seq} of ${idx.total}, in ${cur.node.fn}` : `${idx.total} steps in this request`;
    } else stepEl.innerHTML = "";
    // Only notes that matter here: how to get step data, or that nothing in this file ran.
    $("#side-note").innerHTML = !lines ? 'Start the backend with <code>--lines</code> to see which lines ran and in what order.'
      : !ranCount ? "No line of this file ran in this request."
      : seqs ? ""
      : `<span class="ran-swatch"></span> ${ranCount} line${ranCount === 1 ? "" : "s"} ran (recorded before step numbers were added; call the endpoint again to get them)`;
    syncSqlPanel();
    paintStack();
    warmNextCall();
  }

  // ---------------------------------------------------------------- SQL panel (bottom of the code panel)
  // Shows the SQL the current line ran, with what came back. Opens from the SQL tab at the bottom, or by itself
  // on lines that ran SQL when "Auto SQL" is on; a panel that opened by itself closes again on the next line
  // without SQL.
  // ---------------------------------------------------------------- blame: who last changed the line you're on
  // Like GitLens: a faint row above the line you're on (the current step's, or the ghost's while it's on) says
  // who last changed it, how long ago and the commit's message (hover: hash, date, full message); "You · Not
  // committed yet" for changes not committed. On / off with the toolbar's blame button or Right Shift + B
  // (remembered, off at first). The collector runs git blame for that one line (/blame); answers are kept for
  // the page's life.
  let showBlame = localStorage.getItem("tracer.blame") === "1";
  const blameCache = new Map();  // "reqId|file|line" -> promise of { sha, author, time, summary, message, uncommitted } or { error }
  let blameRow = null, blameAt = "";
  function blameTarget() {
    if (side.part || !side.reqId || !side.file) return null;
    if (ghost) return ghost.file === side.file ? { file: ghost.file, line: ghost.line } : null;
    const st = side.seq && sideIdx()?.steps[side.seq];
    return st && st.node.file === side.file ? { file: side.file, line: st.line } : null;
  }
  function blameAge(ts) {
    const s = Math.max(0, Date.now() / 1000 - ts), n = (v, u) => `${v} ${u}${v === 1 ? "" : "s"} ago`;
    if (s < 60) return "just now";
    if (s < 3600) return n(Math.floor(s / 60), "minute");
    if (s < 86400) return n(Math.floor(s / 3600), "hour");
    if (s < 86400 * 30) return n(Math.floor(s / 86400), "day");
    if (s < 86400 * 365) return n(Math.floor(s / (86400 * 30)), "month");
    return n(Math.floor(s / (86400 * 365)), "year");
  }
  // Keep what's at the top of the code view still while the row is added, moved or taken out: the first row in
  // view is measured before and after, and scrollTop makes up the difference. Moving the row one line (the
  // usual case) then only shifts the line between its old and new place; nothing above it moves.
  function keepTop(change) {
    const body = $("#side-body"), top = body.getBoundingClientRect().top;
    const anchor = [...body.querySelectorAll(".src > .src-line")].find((r) => r.getBoundingClientRect().bottom > top);
    const y0 = anchor?.getBoundingClientRect().top;
    change();
    if (anchor?.isConnected && y0 != null) body.scrollTop += anchor.getBoundingClientRect().top - y0;
  }
  function removeBlameRow() {
    if (!blameRow) return;
    const el = blameRow;
    blameRow = null;
    if (el.isConnected) keepTop(() => el.remove()); else el.remove();
  }
  // one line's blame, asked once per page (the answer, or the request in flight, is kept in blameCache)
  function fetchBlame(reqId, file, line) {
    const key = `${reqId}|${file}|${line}`;
    if (!blameCache.has(key)) blameCache.set(key, api(`/api/requests/${reqId}/blame?` + qs({ file, line })).catch((e) => ({ error: e.message })));
    return blameCache.get(key);
  }
  // The old row stays where it is until the new line's blame is ready, then the same row is moved and
  // rewritten in one go (no take-out-then-put-back jump). The lines just above and below are asked for ahead,
  // so moving one line usually needs no wait.
  async function paintBlame() {
    const t = showBlame ? blameTarget() : null, key = t ? `${side.reqId}|${t.file}|${t.line}` : "";
    if (!t) { blameAt = ""; removeBlameRow(); return; }
    if (key === blameAt && blameRow?.isConnected) return;
    blameAt = key;
    const reqId = side.reqId, b = await fetchBlame(reqId, t.file, t.line);
    if (blameAt !== key) return;  // moved on while git ran
    const row = document.getElementById("src-" + t.line);
    if (!row || side.file !== t.file) { removeBlameRow(); return; }
    const ind = (row.querySelector(".code")?.textContent.match(/^\s*/)?.[0].length) || 0;
    const text = b.error ? b.error : b.uncommitted ? "You · Not committed yet" : `${b.author} · ${blameAge(b.time)} · ${b.summary}`;
    const el = blameRow || document.createElement("div");
    el.className = "src-blame" + (b.error ? " err" : "");
    el.title = b.error || b.uncommitted ? text : `${b.sha.slice(0, 8)} · ${b.author} · ${new Date(b.time * 1000).toLocaleString()}\n\n${b.message || b.summary}`;
    keepTop(() => {
      el.innerHTML = `<span class="ln"></span><span class="seq-cell"></span><span class="code" style="--ind:${ind}ch"><span class="blame-ic">${ICONS.blame}</span>${esc(text)}</span>`;
      if (el.nextElementSibling !== row) row.before(el);
    });
    blameRow = el;
    if (el.getBoundingClientRect().top < $("#side-body").getBoundingClientRect().top) el.scrollIntoView({ block: "nearest", behavior: "auto" });  // line at the very top: show the row too
    for (const n of [t.line + 1, t.line - 1]) if (n > 0 && document.getElementById("src-" + n)) fetchBlame(reqId, t.file, n);
  }
  function paintBlameBtn() {
    const b = $("#side-blame");
    b.setAttribute("aria-pressed", String(showBlame));
    b.title = showBlame ? "On: who last changed the line you're on shows above it (git blame; click or Right Shift + B to turn off)"
      : "Blame: show who last changed the line you're on, above it (git blame; Right Shift + B)";
  }
  function setBlame(on) {
    showBlame = on;
    localStorage.setItem("tracer.blame", on ? "1" : "0");
    paintBlameBtn();
    toast(on ? "Blame on" : "Blame off");
    paintBlame();
  }
  $("#side-blame").innerHTML = ICONS.blame + "<span>Blame</span>";
  paintBlameBtn();
  $("#side-blame").onclick = () => setBlame(!showBlame);

  // ---------------------------------------------------------------- indent lines (Right Shift + ;)
  // Thin vertical lines at each indent level in the code viewer, like the thread lines of nested comments,
  // so you can see what's inside what. The lines of the blocks around the line you're on (the current
  // step's or the ghost's) are brighter. Off at first; remembered.
  let showGuides = localStorage.getItem("tracer.guides") === "1";
  // each line's indent in spaces (a blank line takes the smaller of the lines around it) and the file's
  // indent step (the most common increase from one line to a deeper one; 4 if there's none)
  function indentGuides(text) {
    const rows = String(text || "").split("\n");
    const raw = rows.map((l) => (l.trim() ? l.match(/^ */)[0].length : -1));
    const ind = raw.slice(), counts = new Map();
    let prev = 0;
    for (let i = 0; i < raw.length; i++) {
      if (raw[i] < 0) continue;
      if (raw[i] > prev) counts.set(raw[i] - prev, (counts.get(raw[i] - prev) || 0) + 1);
      prev = raw[i];
    }
    const unit = [...counts].filter(([d]) => d >= 2 && d <= 8).sort((a, b) => b[1] - a[1])[0]?.[0] || 4;
    for (let i = 0; i < raw.length; i++) {
      if (raw[i] >= 0) continue;
      let a = i - 1; while (a >= 0 && raw[a] < 0) a--;
      let b = i + 1; while (b < raw.length && raw[b] < 0) b++;
      ind[i] = Math.min(a >= 0 ? raw[a] : 0, b < raw.length ? raw[b] : 0);
    }
    return { ind, unit };
  }
  let guidesLit = [];  // .code elements whose brighter lines are set
  function paintGuides() {
    for (const c of guidesLit) c.style.removeProperty("--iga");
    guidesLit = [];
    $("#side").classList.toggle("guides", showGuides);
    const t = showGuides ? blameTarget() : null;
    const src = t && document.getElementById("src-" + t.line)?.closest(".src");
    if (!src?._ind) return;
    const ind = src._ind, unit = src._unit, n = ind.length, rows = src.querySelectorAll(":scope > .src-line");
    // the blocks around the line: each header above it with a smaller indent than the last, out to the left
    const lit = new Map();  // row index -> indent levels to brighten
    let lim = ind[t.line - 1] ?? 0;
    for (let h = t.line - 2; h >= 0 && lim > 0; h--) {
      const raw = ind[h];
      if (raw >= lim || !(rows[h]?.querySelector(".code")?.textContent.trim())) continue;
      lim = raw;
      let end = h + 1;
      while (end < n && (ind[end] > raw || !rows[end]?.querySelector(".code")?.textContent.trim())) end++;
      while (end - 1 > h && !rows[end - 1]?.querySelector(".code")?.textContent.trim()) end--;  // not the blank lines after it
      for (let i = h + 1; i < end; i++) (lit.get(i) || lit.set(i, []).get(i)).push(raw / unit);
    }
    for (const [i, levels] of lit) {
      const c = rows[i]?.querySelector(".code");
      if (!c) continue;
      const stops = levels.sort((a, b) => a - b).map((k) => {
        const x = `calc(${k * unit}ch + var(--ig-x))`;
        return `transparent ${x}, var(--ig-on) ${x}, var(--ig-on) calc(${k * unit}ch + var(--ig-x) + 1px), transparent calc(${k * unit}ch + var(--ig-x) + 1px)`;
      });
      c.style.setProperty("--iga", `linear-gradient(to right, ${stops.join(", ")})`);
      guidesLit.push(c);
    }
  }
  function setGuides(on) {
    showGuides = on;
    localStorage.setItem("tracer.guides", on ? "1" : "0");
    toast(on ? "Indent lines on" : "Indent lines off");
    paintGuides();
  }

  let sqlAuto = localStorage.getItem("tracer.sqlAuto") === "1";
  // shut: the line (file:line:step) whose panel you closed, so Auto SQL doesn't reopen it there at once
  const sqlp = { open: false, auto: false, shut: null };
  function paintSqlAutoBtn() {
    const b = $("#side-sqlauto");
    b.setAttribute("aria-pressed", String(sqlAuto));
    b.title = sqlAuto ? "On: the SQL panel opens by itself on lines that ran SQL, and closes after them (click to turn off)" : "Open the SQL panel by itself on lines that ran SQL (while playing the walkthrough or stepping)";
  }
  $("#side-sqlauto").innerHTML = ICONS.db + "<span>Auto SQL</span>";
  $("#sqlp-logo").innerHTML = ICONS.db;
  paintSqlAutoBtn();
  $("#side-sqlauto").onclick = () => {
    sqlAuto = !sqlAuto;
    localStorage.setItem("tracer.sqlAuto", sqlAuto ? "1" : "0");
    paintSqlAutoBtn();
    toast(sqlAuto ? "The SQL panel will open on lines that ran SQL." : "The SQL panel won't open by itself.");
    syncSqlPanel();
  };
  // The SQL the current step ran: statements started from this line of this call. When the line ran several
  // times, the k-th run gets its share of the statements in order (exact when each run made the same number).
  function lineQueries() {
    const t = side.trace;
    if (!t || t.id !== side.reqId || !(t.queries || []).length || side.part) return null;
    const idx = sideIdx(), st = side.seq && idx?.steps[side.seq];
    const file = st ? st.node.file : side.file, line = st ? st.line : side.line;
    const all = t.queries.filter((q) => q.stack?.[0]?.[0] === file && q.stack[0][1] === line && (!st || q.node == null || q.node === st.node.id));
    if (!st || !all.length) return { list: all, line, file, note: "" };
    const runs = (st.node.seq || []).filter(([l]) => l === line).map(([, q]) => q), k = runs.indexOf(side.seq);
    if (runs.length <= 1 || k < 0) return { list: all, line, file, note: "" };
    if (all.length % runs.length === 0) {
      const per = all.length / runs.length;
      return { list: all.slice(k * per, k * per + per), line, file, note: `Run ${k + 1} of ${runs.length} of this line.` };
    }
    return { list: all, line, file, note: `This line ran ${runs.length} times and ran ${all.length} SQL statement${all.length === 1 ? "" : "s"} in all; they can't be matched to single runs, so all are shown.` };
  }
  function syncSqlPanel() {
    const panel = $("#sqlp"), tab = $("#sql-tab"), lq = lineQueries();
    const has = !!(lq && lq.list.length);
    if (!lq) { panel.classList.add("hidden"); tab.classList.add("hidden"); sqlp.open = false; return; }
    const here = `${lq.file}:${lq.line}:${side.seq ?? ""}`;
    if (sqlp.shut && sqlp.shut !== here) sqlp.shut = null;  // moved on: Auto SQL may open it again
    if (!sqlp.open && sqlAuto && has && !sqlp.shut) { sqlp.open = true; sqlp.auto = true; }
    else if (sqlp.open && sqlp.auto && !has) sqlp.open = false;  // opened by itself: close once past the SQL
    panel.classList.toggle("hidden", !sqlp.open);
    tab.classList.toggle("hidden", sqlp.open);
    tab.innerHTML = ICONS.db + (has ? ` SQL <span class="sql-tab-n">${lq.list.length}</span>` : " SQL");
    tab.classList.toggle("has-sql", has);
    tab.title = has ? `This line ran ${lq.list.length} SQL statement${lq.list.length === 1 ? "" : "s"}: show ${lq.list.length === 1 ? "it" : "them"}` : "Show the SQL panel (this line ran no SQL)";
    if (sqlp.open) renderSqlPanel(lq);
  }
  function renderSqlPanel(lq) {
    $("#sqlp-where").textContent = `${lq.file}:${lq.line}` + (lq.list.length ? ` · ${lq.list.length} statement${lq.list.length === 1 ? "" : "s"}` : "");
    const body = $("#sqlp-body");
    if (!lq.list.length) { body.innerHTML = '<div class="vals-empty">This line ran no SQL.</div>'; return; }
    body.innerHTML = (lq.note ? `<div class="sqlp-note">${esc(lq.note)}</div>` : "") + lq.list.map((q) => {
      const op = q.op || String(q.sql || "").trim().split(/\s+/)[0].replace(/"/g, "").toUpperCase();
      return `<div class="sqlp-q">
        <div class="sqlp-sum"><span class="idx">#${q.i + 1}</span> <span class="op ${esc(op)}">${esc(op)}</span>
          <span class="muted">${fmtMs(q.ms)}</span>
          ${q.rows != null && q.rows >= 0 ? `<span class="muted">· ${q.rows} row${q.rows === 1 ? "" : "s"}</span>` : ""}
          ${(q.tables || []).map((t) => `<span class="chip db">${esc(t)}</span>`).join(" ")}
          ${q.error ? `<span class="chip bad">${esc(q.error)}</span>` : ""}
          <a href="#" class="sqlp-open" data-q="${q.i}" title="Open this statement in the SQL tab (EXPLAIN, full call stack)">Open in SQL tab</a></div>
        <pre class="sql">${highlightSQL(formatSQL(q.full || q.sql))}</pre>
        ${!q.full && q.params ? `<dl class="kv"><dt>Parameters</dt><dd class="mono">${esc(q.params)}</dd></dl>` : ""}
        ${resultHTML(q) || (q.rows != null && q.rows >= 0 ? `<div class="note">${q.rows} row${q.rows === 1 ? "" : "s"} affected.</div>` : "")}
      </div>`;
    }).join("");
  }
  $("#sql-tab").onclick = () => { sqlp.open = true; sqlp.auto = false; sqlp.shut = null; syncSqlPanel(); };
  $("#sqlp-close").onclick = () => {
    const lq = lineQueries();
    sqlp.open = false; sqlp.auto = false; sqlp.shut = lq ? `${lq.file}:${lq.line}:${side.seq ?? ""}` : null;
    syncSqlPanel();
  };
  $("#sqlp-body").addEventListener("click", (e) => {
    const a = e.target.closest(".sqlp-open");
    if (!a || !state.detail || state.detail.id !== side.reqId) return;
    e.preventDefault();
    gotoQuery(+a.dataset.q);
  });
  (() => {
    const grip = $("#sqlp-grip");
    const saved = +localStorage.getItem("tracer.sqlH");
    if (saved) $("#side").style.setProperty("--sql-h", saved + "px");
    const setH = (h) => {
      h = Math.round(Math.max(120, Math.min($("#side").clientHeight - 160, h)));
      $("#side").style.setProperty("--sql-h", h + "px");
      localStorage.setItem("tracer.sqlH", String(h));
    };
    let drag = false;
    grip.addEventListener("pointerdown", (e) => { drag = true; grip.setPointerCapture(e.pointerId); document.body.classList.add("side-resizing"); e.preventDefault(); });
    grip.addEventListener("pointermove", (e) => { if (drag) setH($("#side").getBoundingClientRect().bottom - e.clientY); });
    const end = () => { drag = false; document.body.classList.remove("side-resizing"); };
    grip.addEventListener("pointerup", end);
    grip.addEventListener("pointercancel", end);
    grip.addEventListener("keydown", (e) => {
      const h = $("#sqlp").offsetHeight;
      if (e.key === "ArrowUp") { setH(h + 40); e.preventDefault(); }
      if (e.key === "ArrowDown") { setH(h - 40); e.preventDefault(); }
    });
  })();

  // ---------------------------------------------------------------- stacked calls
  // Stepping into a function opens it as a card on top of its caller instead of replacing it: each caller stays
  // underneath, 10% further left and one header higher, so its line numbers (with the calling line marked) and
  // file name stay in view. Starts at the endpoint's own code when the step is inside it. Click a caller's
  // card to go back to the line where it made the call. "Stack calls" in the header turns this off.
  let stackCalls = localStorage.getItem("tracer.stackCalls") !== "0";
  function paintStackBtn() {
    const b = $("#side-stackbtn");
    b.setAttribute("aria-pressed", String(stackCalls));
    b.title = stackCalls ? "On: each called function opens on top of the function that called it (click to turn off)" : "Stack calls: open each called function on top of the function that called it, so the caller stays in view";
  }
  $("#side-stackbtn").innerHTML = ICONS.layers + "<span>Stack calls</span>";
  paintStackBtn();
  $("#side-stackbtn").onclick = () => {
    stackCalls = !stackCalls;
    localStorage.setItem("tracer.stackCalls", stackCalls ? "1" : "0");
    paintStackBtn();
    paintStack();
    document.getElementById("src-" + (stepLine() || side.line))?.scrollIntoView({ block: "center" });
  };
  // The calls leading to the current step, outermost first (the last one is the current function).
  function callChain() {
    if (side.ghostChain) return side.ghostChain;  // the ghost is on: the stack stays as it was when it started
    const idx = sideIdx(), st = side.seq && idx?.steps[side.seq];
    if (!st) return [];
    const chain = [];
    for (let n = st.node; n; n = idx.parents.get(n.id)) chain.unshift(n);
    const v = viewNode(side.trace), vi = v ? chain.findIndex((n) => n.id === v.id) : -1;
    return vi > 0 ? chain.slice(vi) : chain;  // the endpoint's code is the base when we're inside it
  }
  const shortFn = (fn) => String(fn).split(".").slice(-2).join(".");
  // Where the live code view was for each file (scroll and screen position), so a caller's card can open
  // exactly where you were looking, without a jump.
  const liveScroll = new Map();  // "reqId|file" -> { top: scrollTop, y: screen top of the code }
  const seqW = (b) => { const s = b.querySelector(".src"); return s?.classList.contains("has-seq") ? s.style.getPropertyValue("--seq-w") || "10ch" : ""; };
  const noteLive = () => {
    const b = $("#side-body");
    if (!b.dataset.key || side.part || b.dataset.key !== side.reqId + "|" + side.file) return;
    const line = side.seq ? stepLine() : side.line, row = document.getElementById("src-" + line);
    liveScroll.set(b.dataset.key, { top: b.scrollTop, y: b.getBoundingClientRect().top, line, ly: row ? row.getBoundingClientRect().top : null,
      cw: b.clientWidth, seqw: seqW(b) });  // comment wrap width, step column width
  };
  $("#side-body").addEventListener("scroll", noteLive, { passive: true });
  const aurClass = (level) => "aur-" + (level % 10);
  function paintStack() {
    const el = $("#side"), box = $("#side-stack");
    const chain = stackCalls && !side.part && !el.classList.contains("hidden") ? callChain() : [];
    const frames = chain.slice(0, -1);
    const keys = frames.map((f, i) => side.reqId + "|" + f.id + ">" + chain[i + 1].id);
    const cards = [...box.children];
    let keep = 0;
    while (keep < cards.length && keep < keys.length && cards[keep].dataset.key === keys[keep]) keep++;
    // Stepping back out: the caller's code stays where its card showed it when it becomes the live view again.
    if (keep === keys.length && cards.length > keys.length) {
      const card = cards[keep], row = card.querySelector(".src-row.call");
      if (row) side.keepY = { file: card.dataset.file, line: +card.dataset.line, y: row.getBoundingClientRect().top };
    }
    const pushed = keys.length > cards.length && keep === cards.length;
    side.stackMoved = keep < cards.length || keys.length > cards.length;  // a call was entered or left: no scroll animation
    // a caller whose card is rebuilt (it called another function) keeps its scroll position
    const was = new Map(cards.slice(keep).map((c) => {
      const b = c.querySelector(".stack-body"), r = b.querySelector(".src-row.call");
      return [c.dataset.frame, { top: b.scrollTop, y: b.getBoundingClientRect().top, line: +c.dataset.line, ly: r ? r.getBoundingClientRect().top : null,
        cw: parseFloat(b.style.getPropertyValue("--cmt-w")) || null, seqw: b.querySelector(".src")?.style.getPropertyValue("--seq-w") || "" }];
    }));
    cards.slice(keep).forEach((c) => c.remove());
    // Stepping out: the viewer you leave eases away over its caller instead of vanishing.
    const prev = side.chain || [], left = keys.length < cards.length && keep === keys.length ? prev[prev.length - 1] : null;
    side.chain = chain;
    if (left) leaveCard(left, el.style.getPropertyValue("--stack-x"), el.style.getPropertyValue("--stack-y"));
    // each stack level's path bar has its own glow colours (aur-0 … aur-9, repeating); the live bar takes its level's
    $("#stack-path").className = "stack-path stack-head " + aurClass(frames.length);
    paintPath();
    if (!frames.length) {
      el.classList.remove("stacked");
      noteLive(); return;
    }
    // each newer viewer opens below the path bar of the one before, so every path bar stays in view
    const H = el.clientHeight, n = frames.length, bar = Math.min(24, (H * 0.4) / n);
    const ty = (k) => k * bar;
    // Each newer viewer covers its caller up to the caller's line numbers, which stay in view on the left.
    const xs = [0];
    frames.forEach((f, i) => xs.push(xs[i] + lnColPx(f.file) + (i ? 1 : 0)));
    el.classList.add("stacked");
    el.style.setProperty("--stack-x", xs[frames.length] + "px");
    el.style.setProperty("--stack-y", ty(n) + "px");
    for (let i = keep; i < frames.length; i++) {
      const f = frames[i], callee = chain[i + 1];
      const card = document.createElement("div");
      card.className = "stack-card";
      Object.assign(card.dataset, { key: keys[i], i, frame: f.id, file: f.file, line: callee.call_line ?? "" });
      card.style.left = xs[i] + "px"; card.style.top = ty(i) + "px";  // placed before it's filled and anchored
      card.title = `${f.file}:${callee.call_line ?? ""}: back to ${f.fn}, where it called ${callee.fn}`;
      // every viewer has its path bar on top: file, line, function and the line's steps (the call's one marked)
      let at = null;
      for (const [, q] of f.seq || []) if (callee.call_seq != null && q <= callee.call_seq) at = q;
      card.innerHTML = `<div class="stack-head ${aurClass(i)}">${pathHTML(f.file, callee.call_line, f, at)}</div><div class="stack-body"></div>`;
      box.appendChild(card);
      // the card for the function you just stepped out of keeps your scroll position; others centre the call
      fillStackCard(card, f, callee, was.get(String(f.id)) || (pushed && i === frames.length - 1 ? liveScroll.get(side.reqId + "|" + f.file) : null));
    }
    box.querySelectorAll(".stack-card").forEach((card, i) => { card.style.top = ty(i) + "px"; });
    placeStack();
    if (pushed) {  // entering a call: the new viewer eases in over its caller
      // A plain fade: nothing changes size or moves. Its start (hidden) applies at once, and its clock starts
      // with the first frame drawn after the new code is laid out, so a slow file can't cut it short.
      const layer = $("#side-layer");
      layer.getAnimations().forEach((a) => a.cancel());
      if (!reduceMotion.matches) layer.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: "ease-out", fill: "backwards" });
    }
    box.onclick = (e) => {
      const card = e.target.closest(".stack-card");
      if (!card) return;
      const i = +card.dataset.i, f = frames[i], callee = chain[i + 1];
      // the caller's step that made the call: its last step at or before the call
      let at = null;
      for (const [, q] of f.seq || []) if (callee.call_seq != null && q <= callee.call_seq) at = q;
      if (at != null) goStep(at, true);
      else openSide(side.reqId, f.file, callee.call_line || f.line, { nav: true });
    };
    noteLive();
  }
  // A caller's card: its file, read only, with the lines that ran and the calling line marked. It opens where
  // the live view was (at), else with the calling line centred.
  // The path bar on top of a viewer: file:line and function on the left; on the right, every step that line
  // ran as (the line's step cell only has room for one), with the one we're at highlighted. Click one to go there.
  const PATH_STEPS_MAX = 400;
  function pathHTML(file, line, node, active) {
    const idx = sideIdx(), all = (line && idx?.fileSeq.get(file)?.get(line)) || [];
    let list = all, cut = "";
    if (all.length > PATH_STEPS_MAX) {  // a line in a long loop: the steps around the current one
      const a = Math.max(0, Math.min(all.length - PATH_STEPS_MAX, all.indexOf(active) - PATH_STEPS_MAX / 2));
      list = all.slice(a, a + PATH_STEPS_MAX);
      cut = `<span class="sq-more" title="${all.length} steps in all; showing ${PATH_STEPS_MAX} around this one">${all.length} steps</span>`;
    }
    const steps = list.map((q) => `<button type="button" class="sq${q === active ? " active" : ""}" data-seq="${q}">${q}</button>`).join("");
    return `<span class="mono path-file" title="${esc(file)}">${esc(file)}${line ? ":" + line : ""}</span>${node ? `<span class="stack-fn">${esc(shortFn(node.fn))}</span>` : ""}` +
      `<span class="path-steps" title="${all.length > 1 ? `This line ran ${all.length} times` : ""}">${cut}${steps}</span>`;
  }
  function paintPath() {
    const el = $("#stack-path");
    if (!el) return;
    const idx = sideIdx(), cur = side.seq && idx?.steps[side.seq];
    el.innerHTML = pathHTML(side.file, side.seq ? stepLine() : side.line, cur ? cur.node : side.node, side.seq);
    const steps = el.querySelector(".path-steps"), on = steps?.querySelector(".sq.active");
    if (on) {  // keep the current step in view without scrolling anything else
      const l = on.offsetLeft - steps.offsetLeft, r = l + on.offsetWidth;
      if (l < steps.scrollLeft || r > steps.scrollLeft + steps.clientWidth) steps.scrollLeft = l - steps.clientWidth / 2;
    }
  }
  $("#stack-path").addEventListener("click", (e) => { const b = e.target.closest("[data-seq]"); if (b) goStep(+b.dataset.seq, true); });
  // Line the cards and the live viewer up so each covers the one under it up to that one's line numbers,
  // measured from the rendered cards (estimated for a card whose file isn't drawn yet).
  function placeStack() {
    const el = $("#side"), cards = [...$("#side-stack").children];
    if (!cards.length) return;
    let x = 0;
    cards.forEach((card) => {
      card.style.left = x + "px";
      const ln = card.querySelector(".src-row .ln");
      x += ln ? ln.getBoundingClientRect().right - card.getBoundingClientRect().left : lnColPx(card.dataset.file) + (x ? 1 : 0);
    });
    el.style.setProperty("--stack-x", Math.round(x) + "px");
  }
  // Width of a file's line-number column in the code view (the left border, the numbers and their padding).
  let chPx = 0;
  function lnColPx(file) {
    if (!chPx) {
      const m = document.createElement("span");
      m.className = "src"; m.style.cssText = "position:absolute;visibility:hidden;padding:0;min-width:0"; m.textContent = "0".repeat(100);
      document.body.appendChild(m); chPx = m.getBoundingClientRect().width / 100 || 7.5; m.remove();
    }
    const text = side.cache[side.reqId + "|" + file]?.text, n = text ? text.split("\n").length : 9999;
    return 3 + String(n).length * chPx + lnPad(file);
  }
  function leaveCard(node, x, y) {
    const at = liveScroll.get(side.reqId + "|" + node.file);
    if (!at || !side.cache[side.reqId + "|" + node.file]) return;
    const el = document.createElement("div");
    el.className = "stack-leave";
    el.style.left = x || "0px"; el.style.top = y || "0px";
    el.innerHTML = `<div class="stack-head ${$("#stack-path").className.match(/aur-\d/)?.[0] || ""}">${$("#stack-path").innerHTML}</div><div class="stack-body" style="padding-top:${$("#side-note").offsetHeight}px"></div>`;
    $("#side-wrap").appendChild(el);
    fillStackCard(el, node, { call_line: at.line }, at);
    if (reduceMotion.matches) { el.remove(); return; }
    el.animate([{ opacity: 0.95 }, { opacity: 0 }], { duration: 180, easing: "ease-in", fill: "forwards" }).finished.then(() => el.remove(), () => el.remove());
    setTimeout(() => el.remove(), 600);
  }
  const cardDom = new Map();  // drawn caller cards, reused when the same file is a caller again
  // A caller card's code (drawn, or reused from cardDom), with the calling line marked. `live` is where the
  // live view had the file (its step column and comment width decide which drawing fits).
  function cardSrc(ck, file, callLine, live) {
    const steps = !!live?.seqw, want = commentsFor(ck, true);
    const dk = ck + "|" + (steps ? 1 : 0) + "|" + (want ? JSON.stringify(want).length : 0) + "|" + (live?.cw || 0);
    let srcEl = cardDom.get(dk);
    if (srcEl && srcEl.isConnected) srcEl = null;  // shown in another card right now
    if (srcEl) {
      srcEl.querySelector(".src-row.call")?.classList.remove("call");
      srcEl._rows[callLine - 1]?.classList.add("call");
      return srcEl;
    }
    const src = side.cache[ck], ran = sideIdx()?.fileSeq.get(file) || new Map();
    const lines = highlighted(ck, "card", () => highlightPython(src.text, /\.py$/.test(file), null, null));
    const calls = sideIdx()?.callsFrom.get(file) || new Map(), rets = sideIdx()?.returnsFrom.get(file) || new Map();
    const box = document.createElement("div");
    box.innerHTML = `<div class="src" style="--ln-w:${lnWidth(lines.length, file)}">${lines.map((h, i) => {
      const list = ran.get(i + 1);
      return `<div class="src-row${list ? " ran" : ""}${i + 1 === callLine ? " call" : ""}"><span class="ln">${lineIcons(calls, rets, i + 1)}${i + 1}</span><span class="seq-cell">${steps && Array.isArray(list) && list.length ? seqCellHTML(list, null) : ""}</span><span class="code">${h || " "}</span></div>`;
    }).join("")}</div>`;
    srcEl = box.firstElementChild;
    srcEl._rows = [...srcEl.querySelectorAll(".src-row")];
    srcEl._fresh = true;
    cardDom.set(dk, srcEl);
    if (cardDom.size > 8) cardDom.delete(cardDom.keys().next().value);
    return srcEl;
  }
  // Get the next step ready when it goes into a function: while the browser is idle, fetch and draw the
  // called function's file (with its step numbers) and, with Stack calls on, draw the current file as the
  // caller card it will become, so stepping in only has to lay them out. Runs after every step (markSide).
  let warmKey = "";
  function warmNextCall() {
    if (side.part || !side.seq) return;
    const idx = sideIdx(), cur = idx?.steps[side.seq], nx = nextPos();
    if (!cur || !nx?.node || nx.node === cur.node || idx.parents.get(nx.node.id) !== cur.node) return;
    const reqId = side.reqId, seq = side.seq, key = reqId + "|" + seq + ">" + nx.node.id;
    if (warmKey === key) return;
    warmKey = key;
    const idle = window.requestIdleCallback || ((f) => setTimeout(f, 50));
    const still = () => side.reqId === reqId && side.seq === seq && !side.part;
    idle(async () => {
      if (!still()) return;
      const nk = reqId + "|" + nx.node.file, ck = reqId + "|" + cur.node.file;
      if (!side.cache[nk]) { try { side.cache[nk] = await api(`/api/requests/${reqId}/source?` + qs({ file: nx.node.file })); } catch { return; } }
      if (!still()) return;
      if (nk !== ck && !srcDom.has(nk) && $("#side-body").dataset.key !== nk) {
        srcDom.set(nk, buildSrc(nk));
        while (srcDom.size > SRC_DOM_MAX) srcDom.delete(srcDom.keys().next().value);
      }
      idle(() => { if (still()) prepSeqCells(srcDom.get(nk), nx.node.file); });
      if (stackCalls) idle(() => { if (still() && side.cache[ck]) { noteLive(); cardSrc(ck, cur.node.file, nx.node.call_line, liveScroll.get(ck)); } });
    });
  }
  async function fillStackCard(card, f, callee, at) {
    const reqId = side.reqId, ck = reqId + "|" + f.file;
    if (!side.cache[ck]) {
      try { side.cache[ck] = await api(`/api/requests/${reqId}/source?` + qs({ file: f.file })); } catch { return; }
    }
    if (!card.isConnected) return;
    const callLine = callee.call_line, body = card.querySelector(".stack-body");
    // the same columns as the code view (line, step, code), so nothing moves sideways when it becomes the live view
    const live = at || liveScroll.get(ck);
    const want = commentsFor(ck, true);
    const srcEl = cardSrc(ck, f.file, callLine, live);
    body.replaceChildren(srcEl);
    const rows = srcEl._rows;
    // comments wrap at the same width as in the code view, so they take the same number of rows
    body.style.setProperty("--cmt-w", (live?.cw || $("#side-body").clientWidth) + "px");
    if (live?.seqw) body.querySelector(".src").style.setProperty("--seq-w", live.seqw);
    // the same comment rows as the code view, so every line sits where it did there
    if (want && srcEl._fresh) insertCommentRows(want, (n) => rows[n - 1]);
    srcEl._fresh = false;
    placeStack();
    const row = body.querySelector(".src-row.call"), anchor = at && at.ly != null && rows[at.line - 1];
    if (anchor) body.scrollTop += anchor.getBoundingClientRect().top - at.ly;  // that line stays exactly where it was
    else if (at) body.scrollTop = at.top + (body.getBoundingClientRect().top - at.y);
    else if (row) body.scrollTop = row.offsetTop - body.offsetTop - body.clientHeight / 2;
  }
  // After a step back out: put the caller's code where its card had it, keeping the current line in view.
  function applyKeepY(line) {
    const k = side.keepY;
    side.keepY = null;
    const body = $("#side-body");
    if (!k || k.file !== side.file) return false;
    const anchor = document.getElementById("src-" + k.line);
    if (!anchor) return false;
    body.scrollTop += anchor.getBoundingClientRect().top - k.y;
    const cur = document.getElementById("src-" + line), r = cur?.getBoundingClientRect(), b = body.getBoundingClientRect();
    if (r && (r.top < b.top || r.bottom > b.bottom)) cur.scrollIntoView({ block: "nearest" });
    return true;
  }
  new ResizeObserver(() => { if ($("#side").classList.contains("stacked")) paintStack(); }).observe($("#side"));

  // Make the step column exactly as wide as the widest step cell in this file.
  function fitSeqColumn(cells) {
    const src = $("#side-body .src.has-seq");
    if (!src) return;
    if (cells) {
      let w = parseFloat(src.style.getPropertyValue("--seq-w")) || 0;
      for (const c of cells) {
        const k = c.children;
        if (k.length) w = Math.max(w, Math.ceil(k[k.length - 1].getBoundingClientRect().right - k[0].getBoundingClientRect().left + 6 + 8));
      }
      if (w !== parseFloat(src.style.getPropertyValue("--seq-w"))) src.style.setProperty("--seq-w", w + "px");
      return;
    }
    src.style.setProperty("--seq-w", "0px");
    let w = 0;
    src.querySelectorAll(".seq-cell:not(:empty)").forEach((c) => { w = Math.max(w, c.scrollWidth); });
    src.style.setProperty("--seq-w", Math.ceil(w + 8) + "px");
  }

  function seqCellHTML(list, active) {
    // One number per line (the current step if it's on this line, else the first time it ran) and a count.
    const shown = [active && list.includes(active) ? active : list[0]];
    const more = list.length - 1;
    const title = list.length > 3 ? `Ran ${list.length} times, at steps ${list.slice(0, 300).join(", ")}${list.length > 300 ? ", …" : ""}` : `Step${list.length > 1 ? "s" : ""} ${list.join(", ")}`;
    return `<button type="button" class="sq-nav" data-nav="-1" title="Previous step" aria-label="Previous step">‹</button>` +
      `<span class="sq-list" title="${title}">${shown.map((x) => x === "…" ? '<span class="sq-gap">…</span>' : `<button type="button" class="sq${x === active ? " active" : ""}" data-seq="${x}">${x}</button>`).join('<span class="sq-dot">·</span>')}${more > 0 ? `<span class="sq-more">+${more}</span>` : ""}</span>` +
      `<button type="button" class="sq-nav" data-nav="1" title="Next step" aria-label="Next step">›</button>`;
  }

  // Go to step n of the request, opening another file if execution was there.
  function goStep(n, center) {
    const idx = sideIdx();
    if (!idx || !idx.total) return;
    if (n < 1) { toast("This is the first recorded step of the request."); return; }
    if (n > idx.total) { toast("This is the last recorded step of the request."); return; }
    const st = idx.steps[n];
    if (!st) return;
    if (st.node.file === side.file && !side.part) {
      side.seq = n; side.node = st.node; side.line = st.line; side.ret = null;
      markSide();
      const instant = side.stackMoved; side.stackMoved = false;
      if (!applyKeepY(st.line)) document.getElementById("src-" + st.line)?.scrollIntoView({ block: center ? "center" : "nearest", behavior: center && !instant && !reduceMotion.matches ? "smooth" : "auto" });
    } else openSide(side.reqId, st.node.file, st.line, { nav: true, seq: n, node: st.node });
  }

  // The dotted name under the mouse on a code line, up to the clicked part: "Platforms.CUSTOMERAPP".
  function nameAt(e, row) {
    const code = row.querySelector(".code");
    let node, off;
    if (document.caretPositionFromPoint) { const p = document.caretPositionFromPoint(e.clientX, e.clientY); node = p?.offsetNode; off = p?.offset; }
    else if (document.caretRangeFromPoint) { const r = document.caretRangeFromPoint(e.clientX, e.clientY); node = r?.startContainer; off = r?.startOffset; }
    if (!node || !code.contains(node)) return null;
    const pre = document.createRange();
    pre.setStart(code, 0);
    pre.setEnd(node, off);
    const text = code.textContent, at = pre.toString().length;
    const isId = (c) => /[A-Za-z0-9_]/.test(c || "");
    let a = at, b = at;
    if (!isId(text[a]) && isId(text[a - 1])) a = b = at - 1;
    if (!isId(text[a])) return null;
    while (isId(text[a - 1])) a--;
    while (isId(text[b])) b++;
    // walk back over ".name" parts
    let start = a;
    while (text[start - 1] === "." && isId(text[start - 2])) { start -= 1; while (isId(text[start - 1])) start--; }
    const chain = text.slice(start, b);
    return /^[A-Za-z_][\w.]*$/.test(chain) && !/^\d/.test(chain) ? chain : null;
  }

  // Ctrl/⌘+click a name that isn't a call that ran: open where it is defined (Step out comes back here).
  async function goToDefinition(line, name) {
    let r;
    try { r = await api(`/api/requests/${side.reqId}/definition?` + qs({ file: side.file, line, name })); }
    catch (e) { toast(e.message, true); return; }
    if (r.error) { toast(r.error, true); return; }
    if (r.file === side.file && r.line === line) { toast(`${name} is defined on this line.`); return; }
    side.history.push({ file: side.file, line, seq: side.seq, node: side.node });
    await openSide(side.reqId, r.file, r.line, { nav: true, seq: null, node: null });
    const el = document.getElementById("src-" + r.line);
    if (el) { el.classList.remove("peek-flash"); void el.offsetWidth; el.classList.add("peek-flash"); setTimeout(() => el.classList.remove("peek-flash"), 1600); }
    toast(`${name} → ${r.file}:${r.line}`);
  }

  // Ctrl/⌘+click on a line: step into the call made from it (the named one if a name was clicked).
  function stepInto(line, name) {
    const idx = sideIdx();
    let list = idx?.callsFrom.get(side.file)?.get(line) || [];
    if (!list.length) return false;
    if (name) { const named = list.filter((c) => callNames(c).includes(name)); if (named.length) list = named; }
    // When this line ran several times, pick the call made during the step being looked at.
    const lineSeqs = idx.fileSeq.get(side.file)?.get(line) || [];
    const cur = idx.steps[side.seq];
    const active = cur && cur.node.file === side.file && cur.line === line ? side.seq : lineSeqs[0];
    const c = (active != null && list.find((x) => x.call_seq != null && x.call_seq >= active)) || list[0];
    side.history.push({ file: side.file, line, seq: side.seq, node: side.node });
    const first = c.seq && c.seq.length ? c.seq[0][1] : null;
    openSide(side.reqId, c.file, first ? idx.steps[first].line : c.line, { nav: true, seq: first, node: c });
    return true;
  }

  function canStepOut() {
    const idx = sideIdx();
    return !!((side.node && idx?.parents.get(side.node.id)) || side.history.length);
  }

  // Back to the line that called the current function.
  function stepOut() {
    const idx = sideIdx();
    const node = side.node || (side.seq && idx?.steps[side.seq]?.node);
    const parent = node && idx?.parents.get(node.id);
    if (parent && node.call_line != null) {
      const back = side.history.length && side.history[side.history.length - 1];
      if (back && back.file === parent.file && back.line === node.call_line) side.history.pop();
      openSide(side.reqId, parent.file, node.call_line, { nav: true, seq: node.call_seq || null, node: parent });
    } else if (side.history.length) {
      const h = side.history.pop();
      openSide(side.reqId, h.file, h.line, { nav: true, seq: h.seq, node: h.node });
    }
  }

  $("#side-body").addEventListener("click", (e) => {
    const nav = e.target.closest("[data-nav]");
    const chip = e.target.closest("[data-seq]");
    const row = e.target.closest(".src-line");
    if (!row) return;
    const line = +row.dataset.line;
    if (nav) {
      const list = sideIdx()?.fileSeq.get(side.file)?.get(line) || [];
      const cur = sideIdx()?.steps[side.seq];
      const active = cur && cur.node.file === side.file && cur.line === line ? side.seq : (+nav.dataset.nav > 0 ? list[0] : list[0]);
      goStep(active + +nav.dataset.nav);
      return;
    }
    if (chip) { goStep(+chip.dataset.seq); return; }
    if ((e.ctrlKey || e.metaKey) && !side.part) {
      e.preventDefault();
      // A call that ran: step into it. Anything else: go to where the name is defined.
      const call = e.target.closest(".py-call")?.textContent;
      const chain = call ? null : nameAt(e, row);
      if (call || (!chain && row.classList.contains("has-call"))) { if (stepInto(line, call)) return; }
      if (chain) goToDefinition(line, chain);
      return;
    }
    const name = e.target.closest(".py-var");
    if (name && getSelection().isCollapsed) openVar(line, name.textContent);
  });
  const setCtrl = (on) => document.body.classList.toggle("ctrl-down", on);
  addEventListener("keydown", (e) => { if (e.key === "Control" || e.key === "Meta") setCtrl(true); });
  addEventListener("keyup", (e) => { if (e.key === "Control" || e.key === "Meta") setCtrl(false); });
  addEventListener("blur", () => setCtrl(false));
  $("#side-out").onclick = stepOut;
  $("#side-step").addEventListener("keydown", (e) => {
    const inp = e.target.closest(".step-input");
    if (!inp) return;
    e.stopPropagation();
    if (e.key === "Enter") {
      const n = parseInt(inp.value, 10), total = sideIdx()?.total || 0;
      if (!n || n < 1 || n > total) { toast(`Type a step between 1 and ${total}.`, true); return; }
      inp.blur();
      goStep(n);
    } else if (e.key === "Escape") { inp.value = side.seq || ""; inp.blur(); }
  });
  $("#side-step").addEventListener("focusin", (e) => e.target.select?.());

  // ---------------------------------------------------------------- code viewer: highlight matching words
  // Like VS Code: select text and every match in the file is marked, with ticks on the right edge showing
  // where they are. Esc or a plain click clears it.
  function clearMatches() {
    const body = $("#side-body");
    const marks = body.querySelectorAll("mark.wmatch");
    marks.forEach((m) => { const p = m.parentNode; p.replaceChild(document.createTextNode(m.textContent), m); p.normalize(); });
    $("#match-rail").classList.add("hidden");
    $("#match-rail").innerHTML = "";
    side.match = null;
    return marks.length > 0;
  }

  function highlightMatches(term) {
    clearMatches();
    if (!term || term.length > 80 || /\n/.test(term) || !term.trim()) return;
    const isWord = /^\w+$/.test(term);
    const re = new RegExp((isWord ? "(?<!\\w)" : "") + term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + (isWord ? "(?!\\w)" : ""), "g");
    const body = $("#side-body");
    const lines = new Set();
    body.querySelectorAll(".src-line .code").forEach((code) => {
      const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
      const nodes = [];
      while (walker.nextNode()) nodes.push(walker.currentNode);
      for (const node of nodes) {
        const text = node.textContent;
        re.lastIndex = 0;
        if (!re.test(text)) continue;
        re.lastIndex = 0;
        const frag = document.createDocumentFragment();
        let last = 0, m;
        while ((m = re.exec(text))) {
          frag.append(text.slice(last, m.index));
          const mark = document.createElement("mark");
          mark.className = "wmatch";
          mark.textContent = m[0];
          frag.append(mark);
          last = m.index + m[0].length;
        }
        frag.append(text.slice(last));
        node.parentNode.replaceChild(frag, node);
        lines.add(+code.parentElement.dataset.line);
      }
    });
    side.match = term;
    if (!lines.size) return;
    const total = body.querySelectorAll(".src-line").length || 1;
    const rail = $("#match-rail");
    const count = body.querySelectorAll("mark.wmatch").length;
    rail.title = `${count} match${count === 1 ? "" : "es"} of “${term}” on ${lines.size} line${lines.size === 1 ? "" : "s"}`;
    rail.innerHTML = [...lines].map((l) => `<i data-line="${l}" style="top:${((l - 1) / total) * 100}%" title="Line ${l}"></i>`).join("");
    rail.style.right = (body.offsetWidth - body.clientWidth) + "px";  // sit beside the scrollbar, not on it
    rail.classList.remove("hidden");
  }

  $("#side-body").addEventListener("mouseup", (e) => {
    if (e.button !== 0 || e.ctrlKey || e.metaKey || e.target.closest("button")) return;
    setTimeout(() => {
      const sel = getSelection();
      const text = sel && !sel.isCollapsed ? sel.toString() : "";
      if (text && $("#side-body").contains(sel.anchorNode)) highlightMatches(text.trim());
      else clearMatches();
    }, 0);
  });
  $("#match-rail").addEventListener("click", (e) => {
    const tick = e.target.closest("[data-line]");
    if (tick) document.getElementById("src-" + tick.dataset.line)?.scrollIntoView({ block: "center" });
  });
  // Esc clears the highlights first; a second Esc collapses the panel.
  addEventListener("keydown", (e) => {
    if (e.key === "Escape" && side.match && clearMatches()) e.stopPropagation();
  }, true);

  // ---------------------------------------------------------------- code viewer: variable values column
  // Names that were given a value while this file's code ran are underlined. Click one and the right column
  // shows every value it had in that function call, in full (captured by the agent with --lines).
  function fileCalls(file) {
    const idx = sideIdx();
    if (!idx) return [];
    idx.vars = idx.vars || new Map();
    if (idx.vars.has(file)) return idx.vars.get(file);
    const out = [];
    (function walk(n) {
      for (const c of n.children || []) {
        if (c.file === file && (c.lines || c.args)) {
          const vars = new Map();  // name -> [[line, short value], ...] in order
          const set = (name, line, value) => {
            if (name === "return" || name === "raised") return;
            if (!vars.has(name)) vars.set(name, []);
            vars.get(name).push([line, value]);
          };
          for (const [k, v] of Object.entries(c.args || {})) set(k, c.line, v);
          for (const [line, changes] of c.lines || []) for (const [k, v] of Object.entries(changes || {})) set(k, line, v);
          const ran = Object.keys(c.hits || {}).map(Number);
          out.push({ node: c, vars, hits: new Set(ran), first: c.line, last: ran.length ? Math.max(...ran) : c.line });
        }
        walk(c);
      }
    })(side.trace?.calls || { children: [] });
    idx.vars.set(file, out);
    return out;
  }

  // line -> names recorded by a call whose code spans that line (so only the functions that ran get underlines)
  function fileVarNames(file) {
    const byLine = new Map();
    for (const c of fileCalls(file)) for (let l = c.first; l <= c.last; l++) {
      if (!byLine.has(l)) byLine.set(l, new Set());
      for (const k of c.vars.keys()) byLine.get(l).add(k);
    }
    return byLine;
  }

  // The calls of this file in which `name` was set and that cover `line`.
  function callsFor(file, line, name) {
    const calls = fileCalls(file).filter((c) => c.vars.has(name));
    let pool = calls.filter((c) => c.hits.has(line) || c.first === line);
    if (!pool.length) pool = calls.filter((c) => c.first <= line && line <= c.last);
    return pool;
  }

  side.valsOpen = localStorage.getItem("tracer.valsOpen") === "1";
  side.valCache = {};
  {
    const vw = +localStorage.getItem("tracer.valsW");
    if (vw) $("#side").style.setProperty("--vals-w", vw + "px");
  }
  function setValsOpen(on) {
    side.valsOpen = on;
    localStorage.setItem("tracer.valsOpen", on ? "1" : "0");
    $("#side").classList.toggle("vals-open", on);
    $("#side-vals-toggle").setAttribute("aria-pressed", String(on));
    if (on) { renderVals(); roomForVals(); }
  }
  // Opening the values column widens the panel if the code would otherwise get squeezed.
  function roomForVals() {
    const el = $("#side");
    if (el.classList.contains("hidden")) return;
    const tree = side.treeOpen ? $("#side-tree").offsetWidth : 0;
    const need = tree + 460 + (parseInt(getComputedStyle(el).getPropertyValue("--vals-w")) || 340);
    if (el.offsetWidth < need) { setSideWidth(Math.min(sideMax(), need)); updateMaxButton(); }
  }
  $("#side-vals-toggle").onclick = () => setValsOpen(!side.valsOpen);

  function openVar(line, name) {
    const pool = callsFor(side.file, line, name);
    if (!pool.length) return;
    // Prefer the call being stepped through, else the last one that ran this line.
    let i = pool.findIndex((c) => c.node === side.node);
    if (i < 0) i = pool.length - 1;
    side.vals = { reqId: side.reqId, file: side.file, line, name, pool, i };
    side.stepVals = null;
    markPicked();
    if (!side.valsOpen) setValsOpen(true); else renderVals();
  }

  function markPicked() {
    const v = side.vals;
    $("#side-body").querySelectorAll(".py-var.picked").forEach((el) => el.classList.remove("picked"));
    if (!v || v.file !== side.file || v.reqId !== side.reqId) return;
    $("#side-body").querySelectorAll(".py-var").forEach((el) => { if (el.textContent === v.name) el.classList.add("picked"); });
  }

  // The values column follows the current step (walkthrough or code panel) unless you picked a name to see
  // its history; that pick lasts until the walkthrough moves on.
  const pickedVar = () => !!(side.vals && side.vals.reqId === side.reqId && !side.stepVals);
  async function renderVals() {
    const idx = sideIdx();
    if (!pickedVar() && side.seq && !side.ret && idx?.steps[side.seq] && (side.stepVals?.seq !== side.seq || side.stepVals?.reqId !== side.reqId))
      side.stepVals = { reqId: side.reqId, seq: side.seq, ks: null };
    if (side.stepVals && side.stepVals.reqId === side.reqId && sideIdx()?.steps[side.stepVals.seq]) return renderStepVals();
    const box = $("#side-vals"), v = side.vals;
    if (!v || v.reqId !== side.reqId) {
      box.innerHTML = '<div class="vals-empty">Click an <span style="text-decoration:underline dotted">underlined</span> name in the code to see every value it had in this request.<br><br>Names are underlined when the backend runs with <code>--lines</code>.</div>';
      return;
    }
    const c = v.pool[v.i], node = c.node;
    const callPick = v.pool.length > 1 ? `<select class="vals-calls" id="vals-call">${v.pool.map((p, k) =>
      `<option value="${k}"${k === v.i ? " selected" : ""}>Call ${k + 1} of ${v.pool.length}${p.node.seq?.length ? ` · from step ${p.node.seq[0][1]}` : ""}</option>`).join("")}</select>` : "";
    box.innerHTML = `<div class="vals-head"><div class="vals-name">${esc(v.name)}</div>
      <div class="vals-sub">in <code>${esc(node.fn)}</code></div>${callPick}</div><div class="vals-list" id="vals-list"><div class="spinner" style="padding:12px">Loading…</div></div>`;
    const sel = $("#vals-call");
    if (sel) sel.onchange = () => { v.i = +sel.value; renderVals(); };
    let hist;
    if (node.has_values) {
      const key = `${v.reqId}|${node.id}|${v.name}`;
      try { hist = side.valCache[key] || (side.valCache[key] = (await api(`/api/requests/${v.reqId}/var?` + qs({ node: node.id, name: v.name }))).history); }
      catch (e) { $("#vals-list").innerHTML = `<div class="error-box" style="margin:10px">${esc(e.message)}</div>`; return; }
      if (side.vals !== v || v.pool[v.i] !== c) return;
    }
    // Older traces (or past the size limit) only have the short descriptions.
    const short = !hist || !hist.length;
    if (short) hist = (c.vars.get(v.name) || []).map(([line, value]) => ({ line, value: { t: "", v: String(value) } }));
    const list = [...hist].reverse();  // latest first
    $("#vals-list").innerHTML = (short ? `<div class="vals-empty" style="padding:8px 10px">${node.values_truncated ? "This request hit the size limit for full values, so" : "This trace was recorded before full values were captured, so"} only short descriptions are shown. Call the endpoint again to get full values.</div>` : "") +
      list.map((h, k) => `<details class="val-set"${k === 0 ? " open" : ""}><summary>${k === 0 ? "<b>Latest</b> · " : ""}${h.line === node.line ? `passed in (line <button type="button" class="goto-line" data-line="${h.line}">${h.line}</button>)` : `set on line <button type="button" class="goto-line" data-line="${h.line}">${h.line}</button>`}${list.length > 1 ? ` · ${list.length - k} of ${list.length}` : ""}</summary><div class="vt">${valHTML(h.value, null, 0)}</div></details>`).join("");
  }

  // While the walkthrough plays: what the current line changed (full values when recorded), and the other
  // variables of that call as they were at this point.
  async function renderStepVals() {
    const box = $("#side-vals"), sv = side.stepVals, step = sideIdx().steps[sv.seq], node = step.node;
    const k = (node.seq || []).findIndex(([, q]) => q === sv.seq);
    const lines = node.lines || [];
    // lines[j] holds what the j-th executed line of this call changed (same order as node.seq)
    const ks = sv.ks && sv.ks.length ? sv.ks : [k];
    const changes = new Map();  // name -> [short value, index of the line that set it]
    for (const j of ks) if (lines[j] && node.seq[j] && lines[j][0] === node.seq[j][0]) for (const [n, v] of Object.entries(lines[j][1] || {})) changes.set(n, [v, j]);
    const changed = [...changes].map(([n, [v]]) => [n, v]);
    // latest short value of every other variable before this line ran
    const before = new Map(Object.entries(node.args || {}));
    for (let j = 0; j < Math.min(k, lines.length); j++) for (const [n, v] of Object.entries(lines[j][1] || {})) before.set(n, v);
    const count = (name) => (name in (node.args || {}) ? 1 : 0) + lines.slice(0, Math.max(0, changes.get(name)[1])).filter((l) => l[1] && name in l[1]).length;
    box.innerHTML = `<div class="vals-head"><div class="vals-name">Step ${sv.seq} · line ${step.line}</div>
      <div class="vals-sub">in <code>${esc(node.fn)}</code> · follows the current step</div></div>
      <div class="vals-list" id="vals-list">${changed.length ? "" : '<div class="vals-empty" style="padding:10px">Nothing changed on this line.</div>'}</div>`;
    const list = $("#vals-list");
    const rows = await Promise.all(changed.map(async ([name, short]) => {
      let full = null;
      if (node.has_values && name !== "return" && name !== "raised") {
        const key = `${side.reqId}|${node.id}|${name}`;
        try { const hist = side.valCache[key] || (side.valCache[key] = (await api(`/api/requests/${side.reqId}/var?` + qs({ node: node.id, name }))).history); full = hist[count(name)]?.value || null; }
        catch { full = null; }
      }
      const label = name === "return" ? "<b>Returns</b>" : name === "raised" ? "<b>Raised</b>" : `<b>${esc(name)}</b> <span class="muted">set on this line</span>`;
      return `<details class="val-set" open><summary>${label}</summary><div class="vt">${valHTML(full || { t: "", v: String(short) }, null, 0)}</div></details>`;
    }));
    if (side.stepVals !== sv) return;
    // every other variable's value just before this line ran: the full recorded value (as a tree, nothing cut
    // off) when values were recorded, else the short description
    const others = [...before].filter(([n]) => !changed.some(([c]) => c === n) && n !== "return");
    const setsBefore = (name) => (name in (node.args || {}) ? 1 : 0) + lines.slice(0, Math.min(k, lines.length)).filter((l) => l[1] && name in l[1]).length;
    const otherRows = await Promise.all(others.map(async ([name, short]) => {
      let full = null;
      if (node.has_values && name !== "raised") {
        const key = `${side.reqId}|${node.id}|${name}`;
        try { const hist = side.valCache[key] || (side.valCache[key] = (await api(`/api/requests/${side.reqId}/var?` + qs({ node: node.id, name }))).history); full = hist[setsBefore(name) - 1]?.value || null; }
        catch { full = null; }
      }
      return valHTML(full || { t: "", v: String(short) }, name, 2);  // collapsed: one line each until opened
    }));
    if (side.stepVals !== sv) return;
    list.innerHTML += rows.join("") + (others.length ? `<details class="val-set vals-others"${othersOpen ? " open" : ""}><summary>Other variables at this point (${others.length})</summary><div class="vt">${otherRows.join("")}</div></details>` : "");
  }

  // A captured value as an expandable tree. Scalars: {t, v}; lists: {t, n, c, more}; dicts/objects: {t, n, e, more, pk}.
  function valHTML(x, key, depth) {
    const k = key == null ? "" : `<span class="k">${esc(key)}</span>: `;
    if (!x || typeof x !== "object") return `<div class="row">${k}<span class="sv">${esc(String(x))}</span></div>`;
    const kids = x.c ? x.c.map((y, i) => [String(i), y]) : x.e;
    if (!kids) {
      const cls = x.t === "masked" ? "mask" : x.t === "limit" ? "more" : x.t === "str" ? "s" : /^(int|float|Decimal)$/.test(x.t) ? "n" : /^(bool|None)$/.test(x.t) ? "b" : "";
      const ty = x.t && !/^(str|int|float|bool|None|masked|limit)$/.test(x.t) ? ` <span class="ty">${esc(x.t)}</span>` : "";
      return `<div class="row">${k}<span class="sv ${cls}">${esc(x.v)}</span>${ty}</div>`;
    }
    const label = `${esc(x.t)}${x.pk != null ? ` pk=${esc(x.pk)}` : ""} <span class="ty">(${x.n} ${x.c ? "item" : "field"}${x.n === 1 ? "" : "s"})</span>`;
    const more = x.more ? `<div class="more">… +${x.more} more (size limit)</div>` : "";
    return `<details${depth < 2 ? " open" : ""}><summary>${k}${label}</summary><div>${kids.map(([kk, y]) => valHTML(y, kk, depth + 1)).join("") || '<div class="more">empty</div>'}${more}</div></details>`;
  }

  // The glass behind the values (CSS ::before) is as tall as what's written in the panel plus 25%; kept up
  // to date as the panel's content, size and open/closed sections change.
  (function fitValsGlass() {
    const box = $("#side-vals");
    let raf = 0;
    const fit = () => {
      raf = 0;
      let h = 0;
      for (const c of box.children) if (getComputedStyle(c).position !== "sticky") h = Math.max(h, c.offsetTop + c.offsetHeight);
      for (const c of box.children) if (getComputedStyle(c).position === "sticky") h = Math.max(h, c.offsetHeight);
      box.style.setProperty("--glass-h", Math.ceil(h * 1.25) + "px");
    };
    const queue = () => { if (!raf) raf = requestAnimationFrame(fit); };
    new ResizeObserver(queue).observe(box);
    new MutationObserver(queue).observe(box, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["open"] });
  })();
  // "Other variables at this point" stays open or closed across steps until you change it (remembered)
  let othersOpen = localStorage.getItem("tracer.valsOthers") === "1";
  $("#side-vals").addEventListener("toggle", (e) => {
    if (!e.target.classList?.contains("vals-others")) return;
    othersOpen = e.target.open;
    localStorage.setItem("tracer.valsOthers", othersOpen ? "1" : "0");
  }, true);
  $("#side-vals").addEventListener("click", (e) => {
    const b = e.target.closest(".goto-line");
    if (!b) return;
    e.preventDefault();
    const v = side.vals, line = +b.dataset.line;
    if (v.file !== side.file) openSide(side.reqId, v.file, line, { nav: true });
    else { side.line = line; markSide(); document.getElementById("src-" + line)?.scrollIntoView({ block: "center" }); }
  });

  (() => {
    const grip = $("#vals-grip");
    let drag = false;
    grip.addEventListener("pointerdown", (e) => { drag = true; grip.setPointerCapture(e.pointerId); document.body.classList.add("side-resizing"); e.preventDefault(); });
    grip.addEventListener("pointermove", (e) => {
      if (!drag) return;
      const w = Math.round(Math.max(200, Math.min($("#side").offsetWidth - 240, $("#side").getBoundingClientRect().right - e.clientX)));
      $("#side").style.setProperty("--vals-w", w + "px");
      localStorage.setItem("tracer.valsW", String(w));
    });
    const end = () => { drag = false; document.body.classList.remove("side-resizing"); };
    grip.addEventListener("pointerup", end);
    grip.addEventListener("pointercancel", end);
  })();
  setValsOpen(side.valsOpen);

  // Header Prev/Next: step from the current step, or, before any step is picked, from the line shown.
  // Coming back from a function: execution returns to the line that made the call, and the recorder has no
  // step for that (the next one it has is the caller's next line). These stops fill that in: one on each
  // calling line it comes back through, between step n and step n+1. A stop shows the step that made the call.
  function returnStops(n, m = n + 1, idx = sideIdx()) {
    const a = idx?.steps[n], b = idx?.steps[m];
    if (!a || !b || a.node === b.node) return [];
    const up = new Set();
    for (let x = b.node; x; x = idx.parents.get(x.id)) up.add(x.id);
    const out = [];
    for (let f = a.node; f && !up.has(f.id); f = idx.parents.get(f.id)) {
      const p = idx.parents.get(f.id);
      if (!p || f.call_line == null) break;
      let seq = null;
      for (const [, q] of p.seq || []) if (q < m && (f.call_seq == null || q <= f.call_seq)) seq = q;
      if (seq == null) break;
      out.push({ node: p, line: f.call_line, seq, from: f });
    }
    const last = out[out.length - 1];
    if (last && last.node === b.node && last.line === b.line) out.pop();  // the next step is already on that line
    return out;
  }
  function goStop(n, k) {
    const s = returnStops(n)[k];
    if (!s) { goStep(n + 1); return; }
    goRetStop(s, { after: n, k, from: s.from });
  }
  // Show return stop s; ret says where Next / Prev go from it (k = -1: before the stops after step `after`).
  function goRetStop(s, ret) {
    if (s.node.file === side.file && !side.part) {
      side.seq = s.seq; side.node = s.node; side.line = s.line;
      side.ret = ret;
      markSide();
      const instant = side.stackMoved; side.stackMoved = false;
      if (!applyKeepY(s.line)) document.getElementById("src-" + s.line)?.scrollIntoView({ block: "center", behavior: instant || reduceMotion.matches ? "auto" : "smooth" });
    } else openSide(side.reqId, s.node.file, s.line, { nav: true, seq: s.seq, node: s.node, ret });
  }
  // Where Next goes from here: a return stop, or the next recorded step.
  function nextPos() {
    const idx = sideIdx();
    if (!idx || !side.seq) return null;
    if (side.ret) { const st = returnStops(side.ret.after); return st[side.ret.k + 1] || idx.steps[side.ret.after + 1] || null; }
    return returnStops(side.seq)[0] || idx.steps[side.seq + 1] || null;
  }
  // Step over (Ctrl/⌘): where to go from position i of a list of stops (walkthrough stops or code steps).
  // It skips what runs inside calls made from the current function, and loops: from anywhere in a loop,
  // forward goes to the first line after it (the innermost loop around the line; again for the next one
  // out), and back goes to the loop's line as it started (from inside it, or from just after it).
  // at(k) -> { node, line, ret } for stop k; skipBase(x) adds the caller's own skips (return stops).
  function overTarget(n, i, delta, at, skipBase, idx, reqId) {
    const here = at(i), cur = here?.node;
    if (!cur) return i;
    const inside = (m) => { for (let p = m && idx.parents.get(m.id); p; p = idx.parents.get(p.id)) if (p.id === cur.id) return true; return false; };
    const loops = side.cache[reqId + "|" + cur.file]?.loops || [];
    const around = (line) => loops.filter(([a, b]) => a <= line && line <= b);  // outermost first (sorted by start)
    const inLoop = (x, [a, b]) => inside(x.node) || (x.node === cur && x.line >= a && x.line <= b);
    // the first stop of the run of the loop that k is in (its line as the loop started)
    const loopStart = (r, k) => { while (k - 1 >= 0 && inLoop(at(k - 1), r)) k--; return k; };
    const skip = (x) => inside(x.node) || skipBase(x);
    if (delta > 0) {
      const own = around(here.line), r = own[own.length - 1];
      let j = i + 1;
      while (j < n && (skip(at(j)) || (r && inLoop(at(j), r)))) j++;
      return j < n ? j : i;  // nothing left to step over to
    }
    const own = around(here.line);
    if (own.length) { const k = loopStart(own[own.length - 1], i); if (k < i) return k; }
    let j = i - 1;
    while (j >= 0 && skip(at(j))) j--;
    if (j < 0) return i;
    const x = at(j);
    if (x.node === cur) {
      // just after a loop: back to where it started (the outermost loop that doesn't hold the current line)
      const r = around(x.line).find(([a, b]) => !(a <= here.line && here.line <= b));
      if (r) return loopStart(r, j);
    }
    return j;
  }
  // Ctrl/⌘+click on Prev / Next in the code panel: step over calls and loops (return stops are passed by).
  function stepOverBy(delta) {
    const idx = sideIdx();
    const seq = side.seq;
    if (!idx || !idx.total || !seq || side.ret) { stepBy(delta); return; }  // on a return stop: a plain step
    const at = (k) => idx.steps[k + 1] || {};
    const j = overTarget(idx.total, seq - 1, delta, at, () => false, idx, side.reqId);
    if (j !== seq - 1) goStep(j + 1);
  }
  function stepBy(delta) {
    const idx = sideIdx();
    if (!idx || !idx.total) return;
    if (side.ret) {
      const { after: n, k } = side.ret;
      if (delta > 0) { if (k + 1 < returnStops(n).length) goStop(n, k + 1); else goStep(n + 1); }
      else if (k > 0) goStop(n, k - 1);
      else goStep(n);
      return;
    }
    if (side.seq) {
      if (delta > 0 && returnStops(side.seq).length) { goStop(side.seq, 0); return; }
      if (delta < 0) { const st = returnStops(side.seq - 1); if (st.length) { goStop(side.seq - 1, st.length - 1); return; } }
      goStep(side.seq + delta); return;
    }
    const fileSeqs = idx.fileSeq.get(side.file);
    const here = fileSeqs && fileSeqs.get(side.line);
    if (here) { goStep(here[0] + delta); return; }
    // The shown line didn't run: go to the nearest line of this file that did (or the first step).
    if (fileSeqs && fileSeqs.size) {
      const lines = [...fileSeqs.keys()].sort((a, b) => a - b);
      const after = lines.find((l) => l >= side.line);
      const pick = delta > 0 ? (after ?? lines[lines.length - 1]) : ([...lines].reverse().find((l) => l <= side.line) ?? lines[0]);
      goStep(fileSeqs.get(pick)[0]);
    } else goStep(1);
  }
  $("#side-prev").onclick = (e) => (e.ctrlKey || e.metaKey ? stepOverBy(-1) : stepBy(-1));
  $("#side-next").onclick = (e) => (e.ctrlKey || e.metaKey ? stepOverBy(1) : stepBy(1));

  function showSide() {
    const panel = $("#side");
    if (!panel.classList.contains("hidden")) return;
    setSideWidth(+localStorage.getItem("tracer.sideW") || SIDE_DEFAULT(), false);
    panel.classList.remove("hidden");
    document.body.classList.add("side-open");
    updateSideTab();
    updateMaxButton();
    if (side.treeOpen) loadTree();
  }

  // Collapse the panel; it keeps its file, line and step, and the Code tab on the right edge brings it back.
  function closeSide() {
    $("#side").classList.add("hidden");
    document.body.classList.remove("side-open", "side-full");
    updateSideTab();
  }

  function updateSideTab() {
    const hidden = !$("#side").classList.contains("hidden");
    $("#side-tab").classList.toggle("hidden", hidden || !(side.file || state.detail));
  }

  $("#side-tab").onclick = () => {
    // Same request: reopen exactly where it was left. Another request selected: start fresh for it.
    if (side.file && side.reqId && (!state.detail || side.reqId === state.detail.id)) { showSide(); return; }
    const d = state.detail;
    if (!d) return;
    // Nothing opened yet: start at the view that handled the request (or the first file that ran).
    const loc = d.resolver?.view_loc || (() => { const c = (d.calls?.children || []).find((x) => isProjectFile(x.file)); return c && [c.file, c.line]; })();
    if (loc) openSide(d.id, loc[0], loc[1]);
    else { side.reqId = d.id; side.trace = d; showSide(); }
  };

  // ---------------------------------------------------------------- full width
  // Full page: the code viewer covers the whole page, like the full-screen flowchart. Esc or the button exits.
  const setSideFull = (on) => { document.body.classList.toggle("side-full", on); updateMaxButton(); };
  $("#side-max").onclick = () => setSideFull(!document.body.classList.contains("side-full"));
  addEventListener("keydown", (e) => {
    if (e.key === "Escape" && document.body.classList.contains("side-full") && !e.defaultPrevented && !side.match) { setSideFull(false); e.stopImmediatePropagation(); }
  }, true);
  function updateMaxButton() {
    const full = document.body.classList.contains("side-full");
    $("#side-max").innerHTML = full ? ICONS.restore : ICONS.square;
    $("#side-max").title = $("#side-max").ariaLabel = full ? "Exit full page (Esc)" : "Full page";
  }

  // ---------------------------------------------------------------- file explorer (read-only), synced with the viewer
  side.treeOpen = localStorage.getItem("tracer.treeOpen") !== "0";
  side.openDirs = new Set();
  side.trees = {};

  function applyTreeOpen() {
    $("#side").classList.toggle("tree-hidden", !side.treeOpen);
    $("#side-tree-toggle").setAttribute("aria-pressed", String(side.treeOpen));
  }
  applyTreeOpen();
  $("#side-tree-toggle").onclick = () => {
    side.treeOpen = !side.treeOpen;
    localStorage.setItem("tracer.treeOpen", side.treeOpen ? "1" : "0");
    applyTreeOpen();
    if (side.treeOpen) loadTree();
  };
  {
    const tw = +localStorage.getItem("tracer.treeW");
    if (tw) $("#side").style.setProperty("--tree-w", tw + "px");
  }

  async function loadTree() {
    const reqId = side.reqId;
    if (!reqId || !side.treeOpen) return;
    const nav = $("#side-tree");
    if (!side.trees[reqId]) {
      if (side.treeLoading === reqId) return;  // already on its way
      side.treeLoading = reqId;
      nav.innerHTML = '<div class="spinner" style="padding:10px">Loading files…</div>';
      try { side.trees[reqId] = buildTree(await api(`/api/requests/${reqId}/tree`)); }
      catch (e) { nav.innerHTML = `<div class="error-box" style="margin:8px">${esc(e.message)}</div>`; nav.dataset.req = reqId; return; }
      finally { side.treeLoading = null; }
      if (side.reqId !== reqId) return;
    }
    nav.dataset.req = reqId;
    revealInTree(side.file);
  }

  function buildTree(r) {
    const root = { name: r.root, path: "", dirs: new Map(), files: [] };
    const traced = new Set(r.traced || []);
    for (const [path, secret] of r.files) {
      const parts = path.split("/");
      let node = root;
      for (let i = 0; i < parts.length - 1; i++) {
        const p = parts.slice(0, i + 1).join("/");
        if (!node.dirs.has(parts[i])) node.dirs.set(parts[i], { name: parts[i], path: p, dirs: new Map(), files: [] });
        node = node.dirs.get(parts[i]);
      }
      node.files.push({ name: parts[parts.length - 1], path, secret: !!secret, traced: traced.has(path) });
    }
    // Folders that contain a file from this trace get a dot too.
    (function mark(n) { n.traced = n.files.some((f) => f.traced); for (const d of n.dirs.values()) n.traced = mark(d) || n.traced; return n.traced; })(root);
    return { root, truncated: r.truncated };
  }

  function treeHTML(n, depth) {
    const pad = (d) => `style="padding-left:${8 + d * 12}px"`;
    const dirs = [...n.dirs.values()].sort((a, b) => a.name.localeCompare(b.name));
    const files = [...n.files].sort((a, b) => a.name.localeCompare(b.name));
    return dirs.map((d) => {
      const open = side.openDirs.has(d.path);
      return `<div class="tr-row tr-dir${d.traced ? " traced" : ""}" data-dir="${esc(d.path)}" ${pad(depth)} title="${esc(d.path)}"><span class="tr-caret">${open ? "▾" : "▸"}</span>${esc(d.name)}</div>` +
        (open ? treeHTML(d, depth + 1) : "");
    }).join("") + files.map((f) => `<div class="tr-row tr-file${f.traced ? " traced" : ""}${f.secret ? " secret" : ""}${f.path === side.file ? " current" : ""}" data-file="${esc(f.path)}" ${pad(depth)} title="${esc(f.path)}${f.traced ? " · ran in this request" : ""}${f.secret ? " · may hold secrets, not shown" : ""}"><span class="tr-caret"></span>${f.secret ? "🔒 " : ""}${esc(f.name)}</div>`).join("");
  }

  function paintTree() {
    const t = side.trees[side.reqId];
    const nav = $("#side-tree");
    if (!t) return;
    nav.innerHTML = `<div class="tr-head">${esc(t.root.name)}</div>${treeHTML(t.root, 0)}${t.truncated ? '<div class="note" style="margin:6px">Very large project: only the first 20,000 files are listed.</div>' : ""}`;
  }

  // Keep the explorer in step with the viewer: open the folders of the shown file, highlight and scroll to it.
  function revealInTree(file) {
    if (!side.treeOpen || !side.trees[side.reqId]) { if (side.treeOpen && side.reqId && $("#side-tree").dataset.req !== side.reqId) loadTree(); return; }
    if (file) { const parts = file.split("/"); for (let i = 1; i < parts.length; i++) side.openDirs.add(parts.slice(0, i).join("/")); }
    paintTree();
    const cur = $("#side-tree .tr-file.current");
    if (cur) cur.scrollIntoView({ block: "nearest" });
  }

  $("#side-tree").addEventListener("click", (e) => {
    const dir = e.target.closest("[data-dir]");
    if (dir) {
      const p = dir.dataset.dir;
      side.openDirs.has(p) ? side.openDirs.delete(p) : side.openDirs.add(p);
      paintTree();
      return;
    }
    const f = e.target.closest(".tr-file");
    if (f && f.dataset.file !== side.file) openSide(side.reqId, f.dataset.file, 1, { nav: true, seq: null, node: null });
  });

  (() => {
    const grip = $("#tree-grip");
    let drag = false;
    grip.addEventListener("pointerdown", (e) => { drag = true; grip.setPointerCapture(e.pointerId); document.body.classList.add("side-resizing"); e.preventDefault(); });
    grip.addEventListener("pointermove", (e) => {
      if (!drag) return;
      const w = Math.round(Math.max(140, Math.min($("#side").offsetWidth - 200, e.clientX - $("#side").getBoundingClientRect().left)));
      $("#side").style.setProperty("--tree-w", w + "px");
      localStorage.setItem("tracer.treeW", String(w));
    });
    const end = () => { drag = false; document.body.classList.remove("side-resizing"); };
    grip.addEventListener("pointerup", end);
    grip.addEventListener("pointercancel", end);
  })();

  $("#side-close").onclick = closeSide;
  $("#side-vsc").innerHTML = ICON_VSC;
  for (const [id, icon] of [["side-tree-toggle", "files"], ["side-ghost", "ghost"], ["side-prev", "prev"], ["side-next", "next"], ["side-out", "out"], ["side-vals-toggle", "values"], ["side-max", "square"], ["side-close", "close"]]) $("#" + id).innerHTML = ICONS[icon];
  $("#side-vsc").onclick = () => side.file && openInVSCode(side.reqId, side.file, side.line);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !$("#side").classList.contains("hidden") && !document.querySelector(".flow-overlay")) closeSide();
  });
  (() => {
    const grip = $("#side-grip");
    let drag = false;
    grip.addEventListener("pointerdown", (e) => { drag = true; grip.setPointerCapture(e.pointerId); document.body.classList.add("side-resizing"); e.preventDefault(); });
    grip.addEventListener("pointermove", (e) => { if (drag) { setSideWidth(innerWidth - GAP - e.clientX); updateMaxButton(); } });
    const end = () => { drag = false; document.body.classList.remove("side-resizing"); };
    grip.addEventListener("pointerup", end);
    grip.addEventListener("pointercancel", end);
    grip.addEventListener("dblclick", () => { setSideWidth(SIDE_DEFAULT()); updateMaxButton(); });
    grip.addEventListener("keydown", (e) => {
      const w = $("#side").offsetWidth;
      if (e.key === "ArrowLeft") { setSideWidth(w + 40); e.preventDefault(); }
      if (e.key === "ArrowRight") { setSideWidth(w - 40); e.preventDefault(); }
    });
    addEventListener("resize", () => { if (side.file) setSideWidth($("#side").offsetWidth, false); });
  })();

  // ------------------------------------------------------------------ request list: resize + collapse
  (() => {
    const grip = $("#list-grip"), split = $("#requests-view");
    const clamp = (w) => Math.round(Math.max(220, Math.min(innerWidth * 0.6, w)));
    const setW = (w, save = true) => {
      w = clamp(w);
      document.body.style.setProperty("--list-w", w + "px");
      if (save) localStorage.setItem("tracer.listW", String(w));
    };
    const saved = +localStorage.getItem("tracer.listW");
    if (saved) setW(saved, false);
    const setCollapsed = (on) => {
      document.body.classList.toggle("list-collapsed", on);
      localStorage.setItem("tracer.listCollapsed", on ? "1" : "");
    };
    if (localStorage.getItem("tracer.listCollapsed")) setCollapsed(true);
    // The top bar collapses the same way; a slim tab at the top brings it back.
    const setTopCollapsed = (on) => {
      document.body.classList.toggle("top-collapsed", on);
      localStorage.setItem("tracer.topCollapsed", on ? "1" : "");
    };
    if (localStorage.getItem("tracer.topCollapsed")) setTopCollapsed(true);
    $("#top-collapse").onclick = () => setTopCollapsed(true);
    $("#top-expand").onclick = () => setTopCollapsed(false);
    // Full screen: the whole page (Fullscreen API); Esc or the button again leaves it
    const fsBtn = $("#full-screen");
    const paintFs = () => {
      const on = !!document.fullscreenElement;
      fsBtn.innerHTML = on ? ICONS.unfullscreen : ICONS.fullscreen;
      fsBtn.setAttribute("aria-pressed", on);
      fsBtn.setAttribute("aria-label", on ? "Leave full screen" : "Full screen");
      fsBtn.title = on ? "Leave full screen (Esc)" : "Full screen: show the whole page on the full screen (Esc to leave)";
    };
    if (!document.fullscreenEnabled) fsBtn.hidden = true;
    fsBtn.onclick = () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen())
      .catch((e) => toast("Full screen isn't available here: " + e.message));
    document.addEventListener("fullscreenchange", paintFs);
    paintFs();
    $("#list-collapse").onclick = () => setCollapsed(true);
    $("#list-expand").onclick = () => setCollapsed(false);
    let drag = false;
    grip.addEventListener("pointerdown", (e) => { drag = true; grip.setPointerCapture(e.pointerId); document.body.classList.add("list-resizing"); e.preventDefault(); });
    grip.addEventListener("pointermove", (e) => { if (drag) setW(e.clientX - split.getBoundingClientRect().left); });
    const end = () => { drag = false; document.body.classList.remove("list-resizing"); };
    grip.addEventListener("pointerup", end);
    grip.addEventListener("pointercancel", end);
    grip.addEventListener("dblclick", () => { document.body.style.removeProperty("--list-w"); localStorage.removeItem("tracer.listW"); });
    grip.addEventListener("keydown", (e) => {
      const w = $(".list-pane").offsetWidth;
      if (e.key === "ArrowLeft") { setW(w - 40); e.preventDefault(); }
      if (e.key === "ArrowRight") { setW(w + 40); e.preventDefault(); }
    });
  })();

  // ---------------------------------------------------------------- right-shift shortcuts
  // Right Shift + a key toggles a part of the page (left Shift does nothing, so typing stays normal).
  // Holding Right Shift for half a second shows a card listing them; it closes when Shift is let go or a
  // shortcut is used. A shortcut used before it shows stops it showing.
  // Ignored while typing in a text field, where Shift + these keys type " { } < > |, except Right Shift + , in
  // the Claude box, which closes the Claude panel.
  (function rightShiftKeys() {
    const sideHidden = () => $("#side").classList.contains("hidden");
    const MOD_KEY = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl";
    const KEYS = [
      ["Quote", "'", "Open / close the debugger (values)", () => {
        if (sideHidden()) { $("#side-tab").click(); if (!$("#side").classList.contains("vals-open")) $("#side-vals-toggle").click(); }
        else $("#side-vals-toggle").click();
      }],
      ["BracketLeft", "[", "Show / hide the request list", () => (document.body.classList.contains("list-collapsed") ? $("#list-expand") : $("#list-collapse")).click()],
      ["BracketRight", "]", "Open / close the code viewer", () => (sideHidden() ? $("#side-tab") : $("#side-close")).click()],
      ["Comma", ",", "Open / close the Claude panel (on the current line, or the ghost's, when the code viewer shows one)", () => {
        if (!$("#ask").classList.contains("hidden")) $("#ask-close").click();
        else if (state.detail) askAboutCurrentLine();
        else toast("Open a request to chat with Claude about it.");
      }],
      ["Period", ".", "Open / close the SQL panel", async () => {
        if (!$("#sqlp").classList.contains("hidden")) { $("#sqlp-close").click(); return; }
        if (sideHidden()) $("#side-tab").click();
        for (let i = 0; i < 40 && $("#sql-tab").classList.contains("hidden") && $("#sqlp").classList.contains("hidden"); i++) await new Promise((r) => setTimeout(r, 50));
        if (!$("#sql-tab").classList.contains("hidden")) $("#sql-tab").click();
        else if ($("#sqlp").classList.contains("hidden")) toast("Open a line in the code viewer to see its SQL.");
      }],
      ["Backslash", "\\", "Full screen on / off", () => $("#full-screen").click()],
      ["KeyB", "B", "Blame on / off: who last changed the line you're on", () => setBlame(!showBlame)],
      ["Semicolon", ";", "Indent lines on / off (the blocks around your line are brighter)", () => setGuides(!showGuides)],
      // pick what Shift + arrows scroll (opening it if needed); listed under "Moving around"
      ...["walk", "code", "vals", "claude", "sql"].map((id, i) => ["Digit" + (i + 1), String(i + 1), null, () => pickScrollPane(id)]),
      ["Slash", "/", null, () => nextScrollPane()],
    ];
    const pop = document.createElement("div");
    pop.id = "keys-pop";
    pop.className = "keys-pop hidden";
    pop.setAttribute("role", "dialog");
    pop.setAttribute("aria-label", "Keyboard shortcuts");
    pop.innerHTML = `<div class="keys-pop-title">Shortcuts</div>` + KEYS.filter(([, , label]) => label).map(([, k, label]) =>
      `<div class="keys-pop-row"><span class="keys-pop-keys"><kbd>Right Shift</kbd> + <kbd>${esc(k)}</kbd></span><span>${esc(label)}</span></div>`).join("") +
      // other keys, listed for reference (handled elsewhere: the walkthrough's step over, Shift + arrows)
      `<div class="keys-pop-title keys-pop-sub">Moving around</div>` + [
        [`<kbd>${MOD_KEY}</kbd> + <kbd>↑</kbd> / <kbd>↓</kbd>`, "Step over calls and loops (walkthrough)"],
        [`<kbd>${MOD_KEY}</kbd> + click Prev / Next`, "Step over calls and loops (code panel)"],
        [`<kbd>Shift</kbd> + <kbd>↑</kbd> <kbd>↓</kbd> <kbd>←</kbd> <kbd>→</kbd>`, "Scroll the chosen panel (code viewer at first); goes back when you let go of Shift"],
        [`<kbd>Shift</kbd> + arrows, then <kbd>Ctrl</kbd>`, "Keep the new position (don't go back when Shift is let go)"],
        [`<kbd>Shift</kbd> <kbd>Shift</kbd> (double tap)`, "Back to the current line in the code viewer"],
        [`<kbd>Ctrl</kbd> + <kbd>Shift</kbd>`, "Ghost on / off: walk the code line by line"],
        [`<kbd>Shift</kbd> + <kbd>C</kbd>`, "Claude comments on the current line"],
        [`<kbd>Right Shift</kbd> + <kbd>/</kbd>`, "Choose the next open panel for Shift + arrows"],
        [`<kbd>Right Shift</kbd> + <kbd>1</kbd>–<kbd>5</kbd>`, "Choose (and open): 1 walkthrough · 2 code · 3 debugger · 4 Claude · 5 SQL"],
      ].map(([k, label]) => `<div class="keys-pop-row"><span class="keys-pop-keys">${k}</span><span>${esc(label)}</span></div>`).join("") +
      // the ghost's own keys, shown only while it's on (body.ghost-on)
      `<div class="keys-pop-ghost"><div class="keys-pop-title keys-pop-sub">Ghost mode</div>` + [
        [`<kbd>↑</kbd> / <kbd>↓</kbd>`, "Move the ghost one line"],
        [`<kbd>Ctrl</kbd> + <kbd>.</kbd>`, "Go into the highlighted call"],
        [`<kbd>Ctrl</kbd> + <kbd>,</kbd>`, "Come back out of the call"],
        [`<kbd>Ctrl</kbd> + <kbd>←</kbd> / <kbd>→</kbd>`, "Choose between calls on the line"],
        [`<kbd>Ctrl</kbd> (tap)`, "Highlight the next name on the line, and its uses in the file"],
        [`<kbd>Ctrl</kbd> + <kbd>↑</kbd> / <kbd>↓</kbd>`, "Take the ghost to the previous / next use of that name"],
        [`<kbd>Shift</kbd> <kbd>Shift</kbd> (double tap)`, "Back to where you jumped from (again for earlier jumps)"],
        [`<kbd>Esc</kbd>`, "Clear the name highlight"],
        [`<kbd>Shift</kbd> + <kbd>C</kbd>`, "Claude comments on the ghost's line"],
        [`<kbd>Ctrl</kbd> + <kbd>Shift</kbd>`, "Ghost off (back to the current line)"],
      ].map(([k, label]) => `<div class="keys-pop-row"><span class="keys-pop-keys">${k}</span><span>${esc(label)}</span></div>`).join("") + `</div>`;
    document.body.append(pop);
    let held = false, timer = 0;
    const typing = () => { const a = document.activeElement; return !!a && (a.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)); };
    const close = () => { clearTimeout(timer); timer = 0; pop.classList.add("hidden"); };
    addEventListener("keydown", (e) => {
      if (e.code === "ShiftRight") {
        if (e.repeat || held) return;
        held = true;
        if (!typing()) timer = setTimeout(() => { timer = 0; pop.classList.remove("hidden"); }, 500);
        return;
      }
      clearTimeout(timer); timer = 0; // another key while holding: don't pop the card up later
      if (!held || !e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return;
      const hit = KEYS.find(([code]) => code === e.code);
      // These run in text boxes too, instead of typing the character (type it with left Shift there).
      if (!hit) return;
      e.preventDefault();
      e.stopImmediatePropagation();  // Right Shift + , / . aren't the walkthrough's speed keys (left Shift + < / > are)
      if (!e.repeat) hit[3]();
      close();  // a shortcut was used: the card goes (and the timer is cancelled, so it doesn't come up later)
    }, true);
    addEventListener("keyup", (e) => { if (e.code === "ShiftRight" || e.key === "Shift") { held = false; close(); } }, true);
    addEventListener("blur", () => { held = false; close(); });
  })();

  // ---------------------------------------------------------------- Shift + arrows: scroll a chosen panel
  // Shift + arrow keys scroll one open panel: the code viewer by default (the live view, the one in front when
  // calls are stacked), or the one you pick: Right Shift + / goes to the next open panel, Right Shift + 1–5 picks
  // one (opening it if needed). The pick is remembered. Letting go of Shift scrolls everything you moved back
  // to where it was, so it's a quick look around, unless you press Ctrl (with Shift still held) after
  // scrolling, which keeps it there; double tap Shift to go back to where you were before the kept moves.
  // Either Shift; not while typing.
  const sideIsHidden = () => $("#side").classList.contains("hidden");
  const waitUntil = async (ok, ms = 2000) => { for (let t = 0; t < ms && !ok(); t += 50) await new Promise((r) => setTimeout(r, 50)); return ok(); };
  const SCROLL_PANES = [
    { id: "walk", label: "the walkthrough (request details)", el: () => $("#detail"), box: () => $("#detail"),
      open: () => !!state.detail && state.view === "requests" && !!$("#detail"),
      show: () => { if (state.detail && state.tab !== "walk") document.querySelector('.tabs button[data-tab="walk"]')?.click(); } },
    { id: "code", label: "the code viewer", el: () => $("#side-body"), box: () => $("#side"),
      open: () => !sideIsHidden(), show: () => { if (sideIsHidden()) $("#side-tab").click(); } },
    { id: "vals", label: "the debugger (values)", el: () => $("#side-vals"), box: () => $("#side-vals"),
      open: () => !sideIsHidden() && $("#side").classList.contains("vals-open") && !side.part,
      show: async () => { if (sideIsHidden()) { $("#side-tab").click(); await waitUntil(() => !sideIsHidden()); } if (!$("#side").classList.contains("vals-open")) $("#side-vals-toggle").click(); } },
    { id: "claude", label: "the Claude panel", el: () => $("#ask-body"), box: () => $("#ask"),
      open: () => !$("#ask").classList.contains("hidden"),
      show: () => { if ($("#ask").classList.contains("hidden") && state.detail) $("#ask-tab").click(); document.activeElement?.blur(); } },
    { id: "sql", label: "the SQL panel", el: () => $("#sqlp-body"), box: () => $("#sqlp"),
      open: () => !$("#sqlp").classList.contains("hidden"),
      show: async () => {
        if (sideIsHidden()) $("#side-tab").click();
        await waitUntil(() => !$("#sql-tab").classList.contains("hidden") || !$("#sqlp").classList.contains("hidden"));
        if ($("#sqlp").classList.contains("hidden") && !$("#sql-tab").classList.contains("hidden")) $("#sql-tab").click();
      } },
  ];
  let scrollTarget = localStorage.getItem("tracer.scrollTarget") || "code";
  function scrollPane() {
    const want = SCROLL_PANES.find((p) => p.id === scrollTarget);
    if (want?.open()) return want;
    return SCROLL_PANES[1].open() ? SCROLL_PANES[1] : SCROLL_PANES.find((p) => p.open()) || null;
  }
  // the picked panel gets a short outline so you can see which one the arrows move
  function flashPane(p) {
    const b = p.box();
    if (!b) return;
    b.classList.remove("scroll-pick"); void b.offsetWidth; b.classList.add("scroll-pick");
    clearTimeout(b._pickT); b._pickT = setTimeout(() => b.classList.remove("scroll-pick"), 1000);
  }
  function setScrollTarget(p) { scrollTarget = p.id; localStorage.setItem("tracer.scrollTarget", p.id); flashPane(p); }
  // Right Shift + /: the first press of each Right Shift hold outlines the panel the arrows move now (so you
  // see where you are); each further press while Right Shift is still held moves on to the next open panel
  let slashThisHold = false;
  function nextScrollPane() {
    const open = SCROLL_PANES.filter((p) => p.open());
    if (!open.length) { toast("Nothing open to scroll."); return; }
    const cur = scrollPane();
    if (!slashThisHold && cur) { slashThisHold = true; setScrollTarget(cur); return; }
    slashThisHold = true;
    setScrollTarget(open[(open.indexOf(cur) + 1) % open.length]);
  }
  async function pickScrollPane(id) {
    const p = SCROLL_PANES.find((x) => x.id === id);
    if (!p.open() || id === "walk" || id === "claude") await p.show();
    if (!(await waitUntil(() => p.open()))) { toast(id === "sql" ? "Open a line in the code viewer to see its SQL." : "Open a request first."); return; }
    setScrollTarget(p);
  }
  const typingNow = () => { const a = document.activeElement; return !!a && (a.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) || a.getAttribute("role") === "separator"); };
  let ghostComboUsed = false;      // the Ctrl + Shift being held was used for something else (see the ghost below)
  const scrolledFrom = new Map();  // panel element -> where it was when this Shift press started moving it
  const keptFrom = new Map();      // panel element -> where it was before the moves you kept with Ctrl
  // double tap Shift: the code viewer goes back to the current step's line, however you got away from it
  // (scrolling, another file, go to definition), scrolled fully left; other panels go back to where they
  // were before the moves you kept (keptFrom)
  let shiftDownAt = 0, shiftOther = false, lastTapUp = 0, rightShift = false;
  const backToOrigin = async () => {
    const body = $("#side-body"), toLine = !sideIsHidden() && currentStep();
    let moved = false;
    for (const [el, at] of keptFrom) {
      if (!el.isConnected || (toLine && el === body)) continue;
      el.scrollTo({ top: at.top, left: at.left, behavior: "auto" }); moved = true;
    }
    keptFrom.clear();
    if (toLine) { toast("Back to the current line."); await toCurrentLine(); }
    else if (moved) toast("Back to where you started.");
  };
  // the current step (side.seq, or the last one while another file is open), as [seq, step] or null
  const currentStep = () => {
    const seq = side.seq || (side.lastSeq?.reqId === side.reqId ? side.lastSeq.seq : null);
    const st = seq && sideIdx()?.steps[seq];
    return st ? [seq, st] : null;
  };
  // the code viewer back on the current step's line: centred, scrolled fully left, at once
  async function toCurrentLine() {
    const cur = currentStep();
    if (!cur || sideIsHidden()) return;
    const [seq, st] = cur;
    if (st.node.file === side.file && !side.part) goStep(seq, false);
    else await openSide(side.reqId, st.node.file, st.line, { nav: true, seq, node: st.node });  // another file
    document.getElementById("src-" + st.line)?.scrollIntoView({ block: "center", behavior: "auto" });
    $("#side-body").scrollLeft = 0;
  }
  addEventListener("keydown", (e) => {
    // Ctrl while Shift is held, after scrolling: keep the new position (letting go of Shift won't move it
    // back). Only for what was scrolled so far; scroll again and it goes back unless Ctrl is pressed again.
    if (e.key === "Shift") {
      if (e.code === "ShiftRight") rightShift = true;
      if (e.repeat) return;
      if (e.code === "ShiftRight") slashThisHold = false;  // a new Right Shift hold: Right Shift + / starts from the current panel
      if (performance.now() - lastTapUp < 350) { lastTapUp = 0; ghost ? ghostBack() : backToOrigin(); }  // the ghost: back to its line
      shiftDownAt = performance.now(); shiftOther = e.ctrlKey || e.metaKey;  // Ctrl + Shift isn't a tap of Shift
      return;
    }
    shiftOther = true;  // not a plain tap of Shift
    if (e.key === "Control" && e.shiftKey && scrolledFrom.size && !e.repeat) {
      for (const [el, at] of scrolledFrom) if (!keptFrom.has(el)) keptFrom.set(el, at);
      scrolledFrom.clear();
      ghostComboUsed = true;  // this Ctrl + Shift kept a scroll: it doesn't also turn the ghost on / off
      toast("Kept here: letting go of Shift won't scroll back (double tap Shift to go back to where you started).");
      return;
    }
    // In the Claude text box, Right Shift + arrows scroll too (left Shift + arrows still select text there).
    const inAsk = rightShift && document.activeElement === $("#ask-input");
    if (!e.shiftKey || e.ctrlKey || e.altKey || e.metaKey || (typingNow() && !inAsk)) return;
    const dir = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] }[e.key];
    const p = dir && scrollPane();
    if (!p) return;
    const el = p.el();
    if (!el) return;
    e.preventDefault();
    $("#keys-pop")?.classList.add("hidden");  // scrolling: the shortcuts card gets out of the way
    if (!scrolledFrom.has(el)) scrolledFrom.set(el, { top: el.scrollTop, left: el.scrollLeft });
    const lh = p.id === "code" ? (el.querySelector(".src-line")?.offsetHeight || 19) : 20;
    el.scrollBy(dir[0] * lh * 4, dir[1] * lh * 3);
  }, true);
  // Shift let go: back to where each panel was, at once (a smooth scroll gets cut short in the request
  // details, whose own scroll handling adjusts it)
  const scrollBack = () => {
    for (const [el, at] of scrolledFrom) if (el.isConnected) el.scrollTo({ top: at.top, left: at.left, behavior: "auto" });
    scrolledFrom.clear();
  };
  addEventListener("keyup", (e) => {
    if (e.key !== "Shift") return;
    if (e.code === "ShiftRight" || !e.shiftKey) rightShift = false;
    lastTapUp = !shiftOther && performance.now() - shiftDownAt < 300 ? performance.now() : 0;
    if (!e.shiftKey) scrollBack();
  }, true);
  addEventListener("blur", () => { rightShift = false; scrollBack(); });

  // ---------------------------------------------------------------- ghost: walk the code line by line
  // Ctrl + Shift (pressed and let go with no other key) turns the ghost on or off. It's a maroon line in the
  // code viewer that starts on the current line; ↑ / ↓ move it one line at a time through every line (not just
  // the ones that ran), and it never goes into a call by itself. The calls on its line that go to project
  // functions or classes are highlighted, the selected one more strongly (the first at first); Ctrl + ← / →
  // choose another, Ctrl + . goes into it (source only: no recorded values), Ctrl + , comes back out
  // (from the function the ghost started in: to its caller in this request). Turning it off brings the code
  // viewer back to the current line.
  let ghost = null;  // { file, line, stack: [{ file, line }], base: node, calls: [{ name, at, end, def }], sel }
  const ghostDefs = new Map();  // "reqId|file|line|dotted" -> definition (or null)
  const GHOST_SKIP = new Set("if elif while for in not and or return yield await assert del print with as lambda is except raise def class".split(" "));
  function ghostRow() { return ghost && ghost.file === side.file && !side.part ? document.getElementById("src-" + ghost.line) : null; }
  // while the ghost is on, the right-hand glow behind the panels drifts upward without end (#bg-flow, made of
  // screen-tall tiles that join without a seam). Its speed eases up from still when the ghost goes on and eases
  // back down to still when it goes off, while the CSS cross-fades it with the still glow; then the loop stops.
  const BG_FLOW_SPEED = 0.125;  // screens per second at full speed (8 s per screen, then round again)
  const bgFlowState = { on: false, y: 0, v: 0, t: 0, raf: 0 };
  function bgFlow(on) {
    const f = bgFlowState;
    if (f.on === on) return;
    f.on = on;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches || f.raf) return;
    f.t = performance.now();
    f.raf = requestAnimationFrame(bgFlowStep);
  }
  function bgFlowStep(t) {
    const f = bgFlowState, el = document.getElementById("bg-flow");
    const dt = Math.min(0.1, Math.max(0, (t - f.t) / 1000));
    f.t = t;
    f.v += ((f.on ? BG_FLOW_SPEED : 0) - f.v) * Math.min(1, dt * 1.2);  // ease toward the target speed
    f.y = (f.y + f.v * dt) % 1;
    if (!f.on && f.v < BG_FLOW_SPEED / 400) { f.v = 0; f.raf = 0; return; }  // still (and faded out long ago)
    if (el) el.style.transform = `translate3d(0, ${(-f.y * innerHeight).toFixed(2)}px, 0)`;
    f.raf = requestAnimationFrame(bgFlowStep);
  }
  function paintGhost() {
    document.querySelectorAll("#side-body .src-line.ghost-line").forEach((el) => el.classList.remove("ghost-line"));
    document.body.classList.toggle("ghost-on", !!ghost);
    bgFlow(!!ghost);
    const row = ghostRow();
    if (row) row.classList.add("ghost-line");
    paintGhostCalls();
    paintGhostWord();  // (also saves the ghost)
    paintBlame();  // the blame row follows the line you're on (the ghost's or the current step's)
    paintGuides();  // so do the brighter indent lines
  }
  // the calls on the ghost line: names followed by "(", outside strings and comments, that go to a project
  // function or class (looked up like go to definition)
  async function findGhostCalls() {
    const row = ghostRow();
    if (!row) return;
    const g = ghost, code = row.querySelector(".code"), text = code.textContent, found = [];
    const skipAt = (i) => { const n = textAt(code, i)?.node.parentElement; return !!n?.closest(".py-s, .py-c"); };
    for (const m of text.matchAll(/(?<![\w.])([A-Za-z_]\w*(?:\s*\.\s*[A-Za-z_]\w*)*)\s*\(/g)) {
      const dotted = m[1].replace(/\s+/g, ""), last = dotted.split(".").pop();
      if (GHOST_SKIP.has(dotted) || /\b(def|class)\s+$/.test(text.slice(0, m.index))) continue;
      const end = m.index + m[1].length, at = end - last.length;
      if (skipAt(at)) continue;
      found.push({ name: dotted, at, end });
    }
    await Promise.all(found.map(async (c) => {
      const key = `${side.reqId}|${g.file}|${g.line}|${c.name}`;
      if (!ghostDefs.has(key)) {
        let r = null;
        try { r = await api(`/api/requests/${side.reqId}/definition?` + qs({ file: g.file, line: g.line, name: c.name })); } catch { r = null; }
        ghostDefs.set(key, r && !r.error && (r.kind === "def" || r.kind === "class") ? r : null);
      }
      c.def = ghostDefs.get(key);
    }));
    if (ghost !== g || g.file !== side.file) return;
    g.calls = found.filter((c) => c.def);
    g.sel = 0;
    paintGhostCalls();
  }
  // the text node and offset at character i of el's text
  function textAt(el, i) {
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) { if (i <= n.length) return { node: n, off: i }; i -= n.length; }
    return null;
  }
  function paintGhostCalls() {
    if (!window.CSS?.highlights) return;
    CSS.highlights.delete("ghost-call"); CSS.highlights.delete("ghost-sel");
    const row = ghostRow();
    if (!row || !ghost.calls?.length) return;
    const code = row.querySelector(".code"), all = [], sel = [];
    ghost.calls.forEach((c, i) => {
      const a = textAt(code, c.at), b = textAt(code, c.end);
      if (!a || !b) return;
      const r = document.createRange();
      r.setStart(a.node, a.off); r.setEnd(b.node, b.off);
      (i === ghost.sel ? sel : all).push(r);
    });
    CSS.highlights.set("ghost-call", new Highlight(...all));
    CSS.highlights.set("ghost-sel", new Highlight(...sel));
  }
  // ---- names: each tap of Ctrl (pressed and let go alone) highlights the next name on the ghost's line in yellow
  // (wrapping round), and every use of the same name in the file in a paler yellow. Ctrl + ↑ / ↓ then take the
  // ghost to the previous / next use (its line goes there too). The first jump of each Ctrl press saves where the
  // ghost jumped from (its file, line, into / out history and the name highlighted then) on ghost.jumps; double
  // tap Shift takes the ghost back one press at a time, to the starting point, even after going into or out of
  // calls in between. Plain ↑ / ↓ moves, into / out and Ctrl taps (other names) save nothing.
  // Names: identifiers that aren't Python keywords, outside strings and comments. Any other ghost move (↑ / ↓,
  // into or out of a call), ghost off or Esc clear the highlight.
  const PY_KEYWORDS = new Set("False None True and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield".split(" "));
  function inStrOrCmt(code, i) { const n = textAt(code, i)?.node.parentElement; return !!n?.closest(".py-s, .py-c"); }
  function namesIn(code, only) {
    const text = code.textContent, out = [];
    const re = only ? new RegExp(`(?<![\\w])${only}(?![\\w])`, "g") : /(?<![\w])[A-Za-z_]\w*/g;
    for (const m of text.matchAll(re)) {
      if (!only && PY_KEYWORDS.has(m[0])) continue;
      if (inStrOrCmt(code, m.index)) continue;
      out.push({ text: m[0], at: m.index, end: m.index + m[0].length });
    }
    return out;
  }
  function ghostNextWord() {
    const row = ghostRow();
    if (!row) return;
    const names = namesIn(row.querySelector(".code"));
    if (!names.length) { toast("No names on this line."); return; }
    // the name after the one the ghost is on (after Ctrl + ↑ / ↓ that's the use it was taken to), else the first
    const on = ghost.word && ghost.word.occ[ghost.word.cur], j = on ? names.findIndex((n) => n.at === on.at && n.text === ghost.word.text) : -1;
    const i = (j + 1) % names.length, w = names[i], occ = usesOf(w.text);
    ghost.word = { i, text: w.text, occ, cur: Math.max(0, occ.findIndex((o) => o.line === ghost.line && o.at === w.at)) };
    paintGhostWord();
  }
  // every use of a name in the file in the code viewer, as { line, at, end }
  function usesOf(text) {
    const occ = [];
    for (const r of document.querySelectorAll("#side-body .src-line")) {
      const code = r.querySelector(".code");
      if (code && code.textContent.includes(text)) for (const o of namesIn(code, text)) occ.push({ line: +r.dataset.line, at: o.at, end: o.end });
    }
    return occ;
  }
  function wordRange(o) {
    const code = document.getElementById("src-" + o.line)?.querySelector(".code");
    const a = code && textAt(code, o.at), b = code && textAt(code, o.end);
    if (!a || !b) return null;
    const r = document.createRange();
    r.setStart(a.node, a.off); r.setEnd(b.node, b.off);
    return r;
  }
  function paintGhostWord() {
    if (!window.CSS?.highlights) return;
    for (const n of ["ghost-word", "ghost-word-sel"]) CSS.highlights.delete(n);
    saveGhost();
    const w = ghost?.word;
    if (!w || ghost.file !== side.file || side.part) return;
    const all = [], sel = [];  // solid: the use the ghost is on; paler: the others
    w.occ.forEach((o, k) => { const r = wordRange(o); if (r) (k === w.cur ? sel : all).push(r); });
    for (const [n, rs] of [["ghost-word", all], ["ghost-word-sel", sel]]) {
      const h = new Highlight(...rs);
      h.priority = 2;  // over the call highlights
      CSS.highlights.set(n, h);
    }
  }
  // the ghost on use k of the name: its line becomes the ghost's line (with its calls), in the middle of the code
  // viewer, and the name itself scrolled into view. The name highlight stays (unlike other ghost moves).
  function showWordUse(k) {
    const w = ghost.word, o = w.occ[k], body = $("#side-body");
    w.cur = k;
    ghost.line = o.line;
    ghost.calls = [];
    paintGhost();  // the ghost line, its (cleared) calls and the name highlight
    findGhostCalls();
    document.getElementById("src-" + o.line)?.scrollIntoView({ block: "center", behavior: "auto" });
    const rr = wordRange(o)?.getBoundingClientRect(), br = body.getBoundingClientRect();
    if (rr) {
      const gutter = body.querySelector(".src-line .ln")?.offsetWidth || 0;
      if (rr.left < br.left + gutter) body.scrollLeft -= br.left + gutter - rr.left + 24;
      else if (rr.right > br.right) body.scrollLeft += rr.right - br.right + 24;
    }
  }
  function ghostWordStep(d) {
    const w = ghost.word;
    if (!w) { toast("Tap Ctrl to pick a name on the ghost's line first."); return; }
    if (w.occ.length < 2) { toast(`"${w.text}" is used only here in this file.`); return; }
    let k;
    if (w.occ[w.cur]?.line === ghost.line) k = (w.cur + d + w.occ.length) % w.occ.length;
    else {  // the ghost moved off the use (plain ↑ / ↓): the next use below / above where it is now
      k = d > 0 ? w.occ.findIndex((o) => o.line > ghost.line) : w.occ.findLastIndex((o) => o.line < ghost.line);
      if (k < 0) k = d > 0 ? 0 : w.occ.length - 1;
    }
    if (!ctrlJumped) {  // the first jump of this Ctrl press: remember where it jumped from
      ghost.jumps.push({ file: ghost.file, line: ghost.line, base: ghost.base, stack: ghost.stack.map((x) => ({ ...x })),
        word: { text: w.text, i: w.i, cur: w.cur } });
      ctrlJumped = true;
    }
    showWordUse(k);
    toast(`${w.text}: ${k + 1} of ${w.occ.length} (line ${w.occ[k].line})`);
  }
  function clearGhostWord() { ghost.word = null; paintGhostWord(); }
  // double tap Shift while the ghost is on: the ghost back to where its last Ctrl press of jumps started (its file,
  // line and into / out history, with the name that was highlighted then), one press per double tap; with none
  // left, the code viewer back on the ghost's line
  async function ghostBack() {
    const e = ghost.jumps.pop();
    if (e) Object.assign(ghost, { file: e.file || ghost.file, line: e.line, base: "base" in e ? e.base : ghost.base,
      stack: (e.stack || ghost.stack).map((x) => ({ ...x })) });
    if (ghost.file !== side.file) { await openSide(side.reqId, ghost.file, ghost.line, { nav: true, seq: null, node: null }); paintGhost(); }
    if (e) {
      if (e.word) {
        const occ = ghost.word?.text === e.word.text ? ghost.word.occ : usesOf(e.word.text);
        ghost.word = occ.length ? { text: e.word.text, i: e.word.i || 0, occ, cur: Math.min(e.word.cur || 0, occ.length - 1) } : null;
      }
      ghost.calls = []; paintGhost(); findGhostCalls();
    }
    ghostRow()?.scrollIntoView({ block: "center", behavior: "auto" });
    $("#side-body").scrollLeft = 0;
    const left = ghost.jumps.length;
    toast(!e ? "Back to the ghost's line." : left ? `Back to line ${ghost.line} (${left} more jump${left === 1 ? "" : "s"} back).` : `Back to line ${ghost.line}, where the jumps started.`);
  }
  // ---- the ghost is kept per request across reloads (localStorage "tracer.ghosts": reqId -> state): on or off,
  // file and line, the into / out history, the frozen stack, the name highlight and the jumps to go back to. Saved
  // whenever it's painted; brought back (ghostSync, from markSide) when that request is in the code viewer.
  // Opening another request puts the ghost away (still saved) and brings that one's back, if it has one.
  const GHOSTS_MAX = 50;
  let ghostRestoring = false;
  function savedGhosts() { try { return JSON.parse(localStorage.getItem("tracer.ghosts") || "{}") || {}; } catch { return {}; } }
  function saveGhost() {
    if (!ghost || ghostRestoring || ghost.reqId !== side.reqId) return;
    const all = savedGhosts();
    delete all[ghost.reqId];  // re-added last: the most recent ones are kept
    all[ghost.reqId] = {
      file: ghost.file, line: ghost.line, base: ghost.base?.id ?? null,
      stack: ghost.stack.map((e) => ({ file: e.file, line: e.line, base: e.base?.id ?? null })),
      chain: (side.ghostChain || []).map((n) => n.id),
      word: ghost.word ? { text: ghost.word.text, i: ghost.word.i, cur: ghost.word.cur } : null,
      jumps: ghost.jumps.map((j) => ({ file: j.file, line: j.line, word: j.word, base: j.base?.id ?? null,
        stack: (j.stack || []).map((x) => ({ file: x.file, line: x.line, base: x.base?.id ?? null })) })),
    };
    const ids = Object.keys(all);
    for (const id of ids.slice(0, Math.max(0, ids.length - GHOSTS_MAX))) delete all[id];
    localStorage.setItem("tracer.ghosts", JSON.stringify(all));
  }
  function findNode(id) {
    if (id == null || !side.trace || side.trace.id !== side.reqId) return null;
    const todo = [...(side.trace.calls?.children || [])];
    while (todo.length) { const n = todo.pop(); if (n.id === id) return n; todo.push(...(n.children || [])); }
    return null;
  }
  function ghostSync() {
    if (ghost && ghost.reqId !== side.reqId) { ghost = null; side.ghostChain = null; }  // another request: this one stays saved
    if (ghost || ghostRestoring || !side.reqId || side.part) return;
    const s = savedGhosts()[side.reqId];
    if (s) restoreGhost(side.reqId, s);
  }
  async function restoreGhost(reqId, s) {
    ghostRestoring = true;
    try {
      const chain = (s.chain || []).map(findNode).filter(Boolean);
      side.ghostChain = chain.length ? chain : callChain();
      ghost = { reqId, file: s.file, line: s.line, base: findNode(s.base), calls: [], sel: 0, word: null,
        jumps: (Array.isArray(s.jumps) ? s.jumps : []).map((j) => ({ ...j, file: j.file || s.file, base: findNode(j.base),
          stack: (j.stack || []).map((x) => ({ file: x.file, line: x.line, base: findNode(x.base) })) })),
        stack: (s.stack || []).map((e) => ({ file: e.file, line: e.line, base: findNode(e.base) })) };
      if (side.file !== s.file) await openSide(reqId, s.file, s.line, { nav: true, seq: null, node: null });
      if (ghost?.reqId !== reqId || side.reqId !== reqId) return;
      if (s.word) {
        const occ = usesOf(s.word.text);
        if (occ.length) ghost.word = { text: s.word.text, i: s.word.i || 0, occ, cur: Math.min(s.word.cur || 0, occ.length - 1) };
      }
    } finally { ghostRestoring = false; }
    if (!ghost || ghost.reqId !== reqId) return;
    ghostShow(true);
    requestAnimationFrame(() => ghostRow()?.scrollIntoView({ block: "center", behavior: "auto" }));
  }
  // after the ghost moved (↑ / ↓, into or out of a call, just came on): the name highlight goes, the jumps to
  // go back through stay; keepWord: just restored, keep it
  function ghostShow(keepWord) {
    if (ghost && !keepWord) ghost.word = null;
    paintGhost();
    ghostRow()?.scrollIntoView({ block: "nearest", behavior: "auto" });
    if (ghost) { ghost.calls = []; findGhostCalls(); }
  }
  async function ghostOn() {
    if (sideIsHidden()) { $("#side-tab").click(); await waitUntil(() => !sideIsHidden() && !!$("#side-body .src-line")); }
    if (side.part) { toast("The ghost walks code files; open one in the code viewer first."); return; }
    const cur = currentStep();
    let line = cur && cur[1].node.file === side.file ? cur[1].line : 0;
    if (!line) {  // not in the current step's file: the first line in view
      const top = $("#side-body").getBoundingClientRect().top;
      line = +([...document.querySelectorAll("#side-body .src-line")].find((r) => r.getBoundingClientRect().bottom > top + 4)?.dataset.line || side.line || 1);
    }
    side.ghostChain = callChain();  // the stacked callers stay put; the ghost moves in the viewer on top
    ghost = { reqId: side.reqId, file: side.file, line, stack: [], base: cur && cur[1].node.file === side.file ? cur[1].node : null, calls: [], sel: 0, word: null, jumps: [] };
    ghostShow();
    toast("Ghost on");
  }
  async function ghostOff() {
    const saved = savedGhosts();
    delete saved[ghost.reqId];
    localStorage.setItem("tracer.ghosts", JSON.stringify(saved));
    ghost = null;
    side.ghostChain = null;
    paintGhost();
    toast("Ghost off");
    await toCurrentLine();
  }
  function ghostMove(d) {
    if (ghost.file !== side.file) { openSide(side.reqId, ghost.file, ghost.line, { nav: true, seq: null, node: null }).then(() => ghostShow()); return; }
    const last = document.querySelectorAll("#side-body .src-line").length;
    const line = Math.min(last, Math.max(1, ghost.line + d));
    if (line === ghost.line) return;
    ghost.line = line;
    ghostShow();
  }
  async function ghostInto() {
    const c = ghost.calls?.[ghost.sel];
    if (!c) { toast("No call on this line that the ghost can go into (only project functions and classes)."); return; }
    ghost.stack.push({ file: ghost.file, line: ghost.line, base: ghost.base });
    Object.assign(ghost, { file: c.def.file, line: c.def.line, base: null });
    await openSide(side.reqId, c.def.file, c.def.line, { nav: true, seq: null, node: null });
    ghostShow();
    toast(`Into ${c.name} → ${c.def.file}:${c.def.line}`);
  }
  async function ghostOut() {
    let to = ghost.stack.pop();
    if (!to) {  // the function the ghost started in: its caller in this request
      const parent = ghost.base && sideIdx()?.parents.get(ghost.base.id);
      if (!parent || ghost.base.call_line == null) { toast("Nothing to go back out to."); return; }
      to = { file: parent.file, line: ghost.base.call_line, base: parent };
    }
    Object.assign(ghost, { file: to.file, line: to.line, base: to.base });
    await openSide(side.reqId, to.file, to.line, { nav: true, seq: null, node: null });
    ghostShow();
    ghostRow()?.scrollIntoView({ block: "center", behavior: "auto" });
  }
  // Ctrl + Shift on its own: on / off (when let go, so it doesn't fire while another key is part of the press)
  let ghostCombo = false, ghostComboOther = false;
  // Plain ↑ / ↓ in the Claude text box move the ghost / walkthrough (the debug line) like anywhere else,
  // unless the cursor can still go up (↑) or down (↓) a line inside a message of several lines.
  function arrowFromAsk(e) {
    const t = $("#ask-input");
    if (document.activeElement !== t || e.ctrlKey || e.shiftKey || e.altKey || e.metaKey) return false;
    if (e.key === "ArrowUp") return !t.value.slice(0, t.selectionStart).includes("\n");
    if (e.key === "ArrowDown") return !t.value.slice(t.selectionEnd).includes("\n");
    return false;
  }
  let ctrlTap = false;  // Ctrl pressed alone (nothing else before it's let go): next name, while the ghost is on
  let ctrlJumped = false;  // this Ctrl press has jumped already (its starting place is saved on ghost.jumps)
  addEventListener("keydown", (e) => {
    if (e.key === "Control" && !e.repeat) ctrlJumped = false;
    if (e.key === "Control") ctrlTap = !e.repeat ? !e.shiftKey && !e.altKey && !e.metaKey : ctrlTap;
    else ctrlTap = false;
    if (e.key === "Control" || e.key === "Shift") {
      if (e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey && !e.repeat && !ghostCombo) { ghostCombo = true; ghostComboOther = false; }
      return;
    }
    if (ghostCombo) ghostComboOther = true;
    if (!ghost || (typingNow() && !arrowFromAsk(e)) || e.altKey || e.metaKey) return;
    const k = e.code;
    let act = null;
    if (!e.ctrlKey && !e.shiftKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) act = () => ghostMove(e.key === "ArrowDown" ? 1 : -1);
    else if (e.ctrlKey && !e.shiftKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) act = () => ghostWordStep(e.key === "ArrowDown" ? 1 : -1);  // not the walkthrough's step over: the real step stays put
    else if (!e.ctrlKey && !e.shiftKey && e.key === "Escape" && ghost.word) act = clearGhostWord;
    else if (e.ctrlKey && !e.shiftKey && k === "Period") act = ghostInto;
    else if (e.ctrlKey && !e.shiftKey && k === "Comma") act = ghostOut;
    else if (e.ctrlKey && !e.shiftKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")) act = () => {
      const n = ghost.calls?.length || 0;
      if (n < 2) { toast(n ? "Only one call on this line." : "No calls on this line."); return; }
      ghost.sel = (ghost.sel + (e.key === "ArrowRight" ? 1 : -1) + n) % n;
      paintGhostCalls();
    };
    if (!act) return;
    e.preventDefault(); e.stopImmediatePropagation();  // not the walkthrough's ↑ / ↓, not the browser's own Ctrl keys
    act();
  }, true);
  addEventListener("mousedown", () => { ctrlTap = false; }, true);
  addEventListener("wheel", () => { ctrlTap = false; }, { capture: true, passive: true });
  addEventListener("keyup", (e) => {
    if (e.key === "Control") ctrlJumped = false;  // the next press's first jump saves a new place to go back to
    if (e.key === "Control" && ctrlTap && !ghostCombo) { ctrlTap = false; if (ghost && !typingNow()) ghostNextWord(); return; }
    if (e.key === "Control") ctrlTap = false;
    if (!ghostCombo || (e.key !== "Control" && e.key !== "Shift")) return;
    ghostCombo = false;
    const used = ghostComboOther || ghostComboUsed;
    ghostComboUsed = false;
    if (!used && !typingNow()) ghost ? ghostOff() : ghostOn();
  }, true);
  addEventListener("blur", () => { ghostCombo = false; ghostComboUsed = false; ctrlTap = false; ctrlJumped = false; });
  // Shift + C (either Shift, not while typing): Claude comments on a line, like the comment icon at the end of
  // a line: the ghost's line while the ghost is on, otherwise the current step's line
  addEventListener("keydown", (e) => {
    if (e.code !== "KeyC" || !e.shiftKey || e.ctrlKey || e.altKey || e.metaKey || e.repeat || typingNow()) return;
    const cur = currentStep();
    let file, line, seq = null;
    if (ghost) {
      ({ file, line } = ghost);
      if (cur && cur[1].node.file === file) seq = cur[0];
      const code = ghost.file === side.file ? ghostRow()?.querySelector(".code") : null;
      if (code && !code.textContent.trim()) { e.preventDefault(); toast("This line is empty: nothing to comment on."); return; }
    } else if (cur) { [seq] = cur; file = cur[1].node.file; line = cur[1].line; }
    if (!side.reqId || !file || !line) return;  // no line to comment on: Shift + C types / does what it did before
    e.preventDefault(); e.stopImmediatePropagation();
    if (lineCmts[side.reqId + "|" + file]?.[line]) { toast("This line already has a comment, shown above it."); return; }
    toast(`Claude is writing a comment for line ${line}…`);
    writeLineComment(side.reqId, file, line, seq);
  }, true);

  // Small Python highlighter for the side panel; returns one HTML string per line.
  const PY_KW = new Set("False None True and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield match case self cls".split(" "));
  const PY_RE = /([rRbBuUfF]{0,2}"""[\s\S]*?"""|[rRbBuUfF]{0,2}'''[\s\S]*?'''|[rRbBuUfF]{0,2}"(?:\\.|[^"\\\n])*"|[rRbBuUfF]{0,2}'(?:\\.|[^'\\\n])*')|(#[^\n]*)|(@[\w.]+)|\b(\d[\d_]*(?:\.\d+)?)\b|\b([A-Za-z_]\w*)\b/g;
  function highlightPython(text, isPy, callNamesByLine, varNames) {
    const out = [""];
    const push = (s, cls) => {
      s.split("\n").forEach((part, i) => {
        if (i) out.push("");
        if (part) out[out.length - 1] += cls ? `<span class="${cls}">${esc(part)}</span>` : esc(part);
      });
    };
    const isCall = (name) => callNamesByLine && callNamesByLine.get(out.length)?.has(name);
    const isVar = (name) => varNames && varNames.get(out.length)?.has(name);
    if (!isPy) { push(text); return out; }
    let last = 0, m, prevWord = "";
    PY_RE.lastIndex = 0;
    while ((m = PY_RE.exec(text))) {
      push(text.slice(last, m.index));
      if (m[1]) push(m[1], "py-s");
      else if (m[2]) push(m[2], "py-c");
      else if (m[3]) push(m[3], "py-d");
      else if (m[4]) push(m[4], "py-n");
      else if (m[5]) push(m[5], (m[5] === "self" || m[5] === "cls") && isVar(m[5]) ? "py-k py-var" : PY_KW.has(m[5]) ? "py-k" : (prevWord === "def" || prevWord === "class") ? "py-f" : isCall(m[5]) ? "py-call"
        : isVar(m[5]) && text[m.index - 1] !== "." ? "py-var" : "");
      prevWord = m[5] || "";
      last = PY_RE.lastIndex;
    }
    push(text.slice(last));
    return out;
  }

  // ------------------------------------------------------------------ SQL helpers
  const KW = "SELECT|DISTINCT|FROM|WHERE|AND|OR|NOT|IN|IS|NULL|AS|ON|INNER|LEFT|RIGHT|FULL|OUTER|CROSS|JOIN|LATERAL|GROUP|BY|ORDER|HAVING|LIMIT|OFFSET|INSERT|INTO|VALUES|UPDATE|SET|DELETE|RETURNING|UNION|ALL|EXISTS|CASE|WHEN|THEN|ELSE|END|ASC|DESC|LIKE|ILIKE|BETWEEN|COUNT|SUM|AVG|MIN|MAX|COALESCE|CAST|WITH|FOR|NULLS|FIRST|LAST|TRUE|FALSE|SAVEPOINT|RELEASE|ROLLBACK|BEGIN|COMMIT|CONFLICT|DO|NOTHING|EXTRACT|INTERVAL|ANY|DEFAULT";
  const KW_RE = new RegExp("\\b(" + KW + ")\\b", "gi");
  const BREAK_RE = /\s+(FROM|WHERE|INNER JOIN|LEFT OUTER JOIN|LEFT JOIN|RIGHT OUTER JOIN|RIGHT JOIN|FULL OUTER JOIN|CROSS JOIN|JOIN|GROUP BY|ORDER BY|HAVING|LIMIT|OFFSET|VALUES|SET|RETURNING|UNION ALL|UNION|ON CONFLICT)\b/gi;

  function splitStrings(sql) {
    // [{s, str:bool}] keeping quoted literals intact
    const parts = [];
    const re = /'(?:[^']|'')*'/g;
    let last = 0, m;
    while ((m = re.exec(sql))) {
      if (m.index > last) parts.push({ s: sql.slice(last, m.index), str: false });
      parts.push({ s: m[0], str: true });
      last = re.lastIndex;
    }
    if (last < sql.length) parts.push({ s: sql.slice(last), str: false });
    return parts;
  }

  function formatSQL(sql) {
    return splitStrings(sql || "").map((p) => p.str ? p.s : p.s
      .replace(BREAK_RE, (m, kw) => "\n" + kw.toUpperCase())
      .replace(/\s+(AND|OR)\s+(?=[("A-Za-z])/g, (m, kw) => "\n  " + kw.toUpperCase() + " ")
    ).join("").trim();
  }

  const TOK_RE = new RegExp('("(?:[^"]|"")*")|\\b(' + KW + ')\\b|\\b(\\d+(?:\\.\\d+)?)\\b', "gi");
  function highlightSQL(sql) {
    return splitStrings(sql || "").map((p) => {
      if (p.str) return '<span class="s">' + esc(p.s) + "</span>";
      let out = "", last = 0, m;
      TOK_RE.lastIndex = 0;
      while ((m = TOK_RE.exec(p.s))) {
        out += esc(p.s.slice(last, m.index));
        const cls = m[1] ? "i" : m[2] ? "k" : "n";
        out += `<span class="${cls}">${esc(m[0])}</span>`;
        last = TOK_RE.lastIndex;
      }
      return out + esc(p.s.slice(last));
    }).join("");
  }

  function shortSQL(sql) {
    let s = (sql || "").replace(/\s+/g, " ").trim();
    s = s.replace(/^SELECT (DISTINCT )?.*? FROM /i, (m, d) => "SELECT " + (d || "") + "… FROM ");
    s = s.replace(/^INSERT INTO (\S+) \(.*?\) VALUES/i, "INSERT INTO $1 (…) VALUES");
    s = s.replace(/"/g, "");
    return s.length > 220 ? s.slice(0, 220) + "…" : s;
  }

  // ------------------------------------------------------------------ call tree helpers
  // Comprehensions and generator expressions are folded into the function that contains them.
  const INLINE_RE = /<(genexpr|listcomp|dictcomp|setcomp)>$/;
  function inlineChildren(children, into) {
    const out = [];
    for (const c of children || []) {
      if (INLINE_RE.test(c.fn)) {
        if (into) into.push(...(c.q || []));
        out.push(...inlineChildren(c.children, into));
      } else out.push(c);
    }
    return out;
  }
  function collapse(node) {
    const merged = [];
    const index = new Map();
    const extraQ = [];
    const kids = inlineChildren(node.children, extraQ);
    if (extraQ.length) node.q = [...new Set([...(node.q || []), ...extraQ])];
    for (const child of kids) {
      child.children = inlineChildren(child.children, (child.q = child.q || []));
      const key = child.fn + "|" + child.file;
      const dur = (child.t1 ?? child.t0) - child.t0;
      let m = index.get(key);
      if (m) {
        m.count += 1; m.ms += dur; m.q.push(...(child.q || [])); m.kids.push(child);
      } else {
        m = { fn: child.fn, file: child.file, line: child.line, count: 1, ms: dur, q: [...(child.q || [])], kids: [child], t0: child.t0 };
        index.set(key, m);
        merged.push(m);
      }
    }
    for (const m of merged) {
      m.children = collapse({ children: m.kids.flatMap((k) => k.children || []) });
      delete m.kids;
    }
    return merged;
  }
  const subtreeQueries = (m) => m.q.length + m.children.reduce((a, c) => a + subtreeQueries(c), 0);

  // ------------------------------------------------------------------ data loading
  async function loadStatus() {
    try {
      const s = await api("/api/status");
      const sel = $("#app-select");
      const current = state.app || s.apps[0] || "";
      sel.innerHTML = s.apps.length ? s.apps.map((a) => `<option ${a === current ? "selected" : ""}>${esc(a)}</option>`).join("") : '<option value="">no backend yet</option>';
      state.app = current;
      state.agents = s.agents;
    } catch (e) { /* collector down */ }
  }

  async function loadRequests() {
    state.requests = await api("/api/requests?" + qs({ app: state.app, q: state.q, method: [...state.methods].join(","), route: state.route?.route, limit: 500 }))
      .catch(() => []);
    if (state.route) state.requests = state.requests.filter((r) => r.method === state.route.method);
    renderList();
  }

  async function select(id, { keepTab = false } = {}) {
    state.selected = id;
    state.returnTo = null;
    if (!keepTab) state.tab = location.hash.split("/")[3] || state.tab || "overview";
    state.open = new Set();
    history.replaceState(null, "", `#/requests/${id}/${state.tab}`);
    renderList();
    $("#detail").innerHTML = '<div class="tab-body spinner">Loading trace…</div>';
    try {
      state.detail = await api(`/api/requests/${id}`);
      if (ask.reqId && ask.reqId !== id) { if (!$("#ask").classList.contains("hidden")) closeAsk(); ask.key = null; }
      renderDetail();
      placeAsk();
    } catch (e) {
      $("#detail").innerHTML = `<div class="tab-body"><div class="error-box">${esc(e.message)}</div></div>`;
    }
  }

  // ------------------------------------------------------------------ list
  function renderList() {
    const ul = $("#request-list");
    $("#list-count").textContent = `${state.requests.length} request${state.requests.length === 1 ? "" : "s"}`;
    const rf = $("#route-filter");
    if (state.route) {
      rf.classList.remove("hidden");
      rf.innerHTML = `${esc(state.route.method)} ${esc(state.route.route)} <button title="Remove filter">×</button>`;
      rf.querySelector("button").onclick = () => { state.route = null; loadRequests(); };
    } else rf.classList.add("hidden");
    ul.innerHTML = state.requests.map((r) => itemHTML(r)).join("");
    if (!state.requests.length && !state.selected) $("#detail").innerHTML = $("#empty-template").innerHTML;
  }

  function itemHTML(r, isNew) {
    return `<li data-id="${r.id}" class="${r.id === state.selected ? "active" : ""} ${isNew ? "new" : ""}">
      <span class="method ${esc(r.method)}">${esc(r.method)}</span>
      <span class="path" title="${esc(r.path)}">${esc(r.path)}</span>
      <span class="status-code ${statusClass(r.status)}">${r.status ?? "ERR"}</span>
      <span class="meta">
        <span>${fmtMs(r.duration_ms)}</span>
        <span class="qc ${qcClass(r.query_count)}">${r.query_count} SQL · ${fmtMs(r.sql_ms)}</span>
        <span data-ts="${r.ts}">${ago(r.ts)}</span>
      </span>
      <button type="button" class="li-del" data-del="${r.id}" title="Delete this trace" aria-label="Delete this trace">${ICONS.trash}</button>
    </li>`;
  }

  // ------------------------------------------------------------------ detail
  function renderDetail() {
    const d = state.detail;
    if (!d) return;
    updateSideTab();
    const req = d.request, res = d.resolver || {}, resp = d.response || {};
    const a = d.analysis;
    const sqlPct = d.duration_ms ? Math.min(100, (d.sql_ms / d.duration_ms) * 100) : 0;
    const warnCount = (a.findings || []).filter((f) => f.severity !== "info").length;
    const tabs = [
      ["overview", "Overview", warnCount ? `⚠ ${warnCount}` : ""],
      ["sql", "SQL", d.queries.length],
      ["tables", "Tables & indexes", a.tables.length],
      ["flow", "Flowchart", ""],
      ["tree", "Call tree", ""],
      ["walk", "Walkthrough", ""],
      ["http", "Request / response", ""],
    ];
    $("#detail").innerHTML = `
      <div class="detail-head">
        <div class="detail-title">
          <span class="method ${esc(req.method)}">${esc(req.method)}</span>
          <h1>${esc(req.path)}${req.query ? `<span class="muted">?${esc(req.query)}</span>` : ""}</h1>
          <span class="status-code ${statusClass(resp.status)}">${resp.status ?? "ERR"}</span>
          <div class="detail-actions">
            <span class="runall-status" id="runall-status">${runAllStatusHTML(d)}</span>
            <button type="button" id="runall-btn" class="runall-btn" title="Write every AI summary this request doesn't have yet: API summary, table summaries, function breakdowns, the walkthrough and code comments. Ones already written are skipped.">${ICON_CLAUDE} Run all AI<span class="ra-done" aria-hidden="true">✓</span></button>
            <a href="/api/requests/${d.id}/export.md" download><button title="Markdown document of this endpoint, with EXPLAIN details">Export .md</button></a>
            <a href="/api/requests/${d.id}/export.json" download><button>Export .json</button></a>
          </div>
        </div>
        <div class="detail-sub">
          ${res.route ? `<span>route <code>${esc(res.route)}</code></span>` : ""}
          ${res.view ? `<span>view <code>${esc(res.view)}</code></span>` : ""}
          ${res.actions ? `<span>action <code>${esc(res.actions[req.method.toLowerCase()] || "")}</code></span>` : ""}
          <span>${new Date(d.ts * 1000).toLocaleString()}</span>
          ${d.truncated ? '<span class="chip warn">trace truncated (very large)</span>' : ""}
          ${d.error ? `<span class="chip bad">${esc(d.error)}</span>` : ""}
        </div>
        <div class="cards">
          <div class="card"><div class="label">Total time</div><div class="value">${fmtMs(d.duration_ms)}</div></div>
          <div class="card"><div class="label">Time in SQL</div><div class="value">${fmtMs(d.sql_ms)}</div><div class="bar"><i style="width:${sqlPct}%"></i></div></div>
          <div class="card"><div class="label">SQL statements</div><div class="value qc ${qcClass(d.query_count)}">${d.query_count}</div></div>
          <div class="card"><div class="label">Tables touched</div><div class="value">${a.tables.length}</div></div>
        </div>
      </div>
      <div class="tabs">${tabs.map(([k, label, c]) => `<button data-tab="${k}" class="${state.tab === k ? "active" : ""}">${label}${c !== "" ? `<span class="count">${c}</span>` : ""}</button>`).join("")}</div>
      <div class="tab-body" id="tab-body"></div>`;
    $("#runall-btn").onclick = () => runAllAI(d);
    paintRunAll(d);
    if (state.aiMissing[d.id] === undefined) { state.aiMissing[d.id] = null; aiNeeds(d).then(() => paintRunAllBtn(d), () => { delete state.aiMissing[d.id]; }); }
    $("#detail .tabs").onclick = (e) => {
      const b = e.target.closest("button[data-tab]");
      if (!b) return;
      state.tab = b.dataset.tab;
      state.returnTo = null;
      history.replaceState(null, "", `#/requests/${d.id}/${state.tab}`);
      $("#detail .tabs").querySelectorAll("button").forEach((x) => x.classList.toggle("active", x === b));
      renderTab();
    };
    renderTab();
  }

  function renderTab() {
    const body = $("#tab-body");
    ({ overview: renderOverview, sql: renderSQL, tables: renderTables, flow: renderFlow, tree: renderTree, walk: renderWalk, http: renderHTTP }[state.tab] || renderOverview)(body);
  }

  const TAB_NAMES = { overview: "Overview", tables: "Tables & indexes", flow: "Flowchart", tree: "Call tree", walk: "Walkthrough", http: "Request / response" };

  function gotoQuery(i) {
    if (state.tab !== "sql") {
      // Remember where the jump came from, so "Back" can return there.
      state.returnTo = { tab: state.tab, scroll: $("#detail").scrollTop, id: state.detail.id, q: i };
    }
    state.tab = "sql";
    state.open.add(i);
    renderDetail();
    requestAnimationFrame(() => {
      const el = document.getElementById("q-" + i);
      if (el) { el.scrollIntoView({ block: "center" }); el.classList.add("flash"); setTimeout(() => el.classList.remove("flash"), 1500); }
    });
  }

  function goBack() {
    const r = state.returnTo;
    state.returnTo = null;
    if (!r || r.id !== state.detail?.id) return;
    state.tab = r.tab;
    history.replaceState(null, "", `#/requests/${r.id}/${r.tab}`);
    renderDetail();
    // Tabs that load data render a moment later; restore the scroll position once they have.
    let tries = 0;
    const restore = () => {
      const pane = $("#detail");
      pane.scrollTop = r.scroll;
      const back = pane.querySelector(`#tab-body [data-q="${r.q}"]`);
      if (back) { back.classList.add("flash-link"); setTimeout(() => back.classList.remove("flash-link"), 1500); }
      if (Math.abs(pane.scrollTop - r.scroll) > 4 && ++tries < 20) setTimeout(restore, 100);
    };
    requestAnimationFrame(restore);
  }

  // ---------------------------------------------------------------- overview
  function renderOverview(body) {
    const d = state.detail, a = d.analysis, qs_ = d.queries;
    const total = Math.max(d.duration_ms || 1, 1);
    const found = a.findings || [];
    const marks = qs_.map((q) => `<i class="${a.slow.includes(q.i) ? "slow" : ""}" data-q="${q.i}" title="#${q.i + 1} ${esc(q.op)} ${fmtMs(q.ms)}" style="left:${(q.t0 / total) * 100}%;width:${Math.max(0.15, (q.ms / total) * 100)}%"></i>`).join("");
    const topFns = collapseFlat(d.calls).sort((x, y) => y.q - x.q).filter((x) => x.q).slice(0, 8);
    body.innerHTML = `
      ${definedHTML(d)}
      <div class="section api-sum" id="api-sum">${apiSumHTML(apiSumState(d))}</div>
      ${findingsHTML(found)}
      <div class="section">
        <h3>SQL timeline <span class="muted">· each mark is one statement, placed when it ran during the request</span></h3>
        <div class="timeline">${marks}</div>
        <div class="timeline-axis"><span>0 ms</span><span>${fmtMs(total / 2)}</span><span>${fmtMs(total)}</span></div>
      </div>
      <div class="section">
        <h3>Tables touched</h3>
        ${a.tables.length ? a.tables.map((t) => `<span class="chip db" title="${t.count} statements, ${fmtMs(t.ms)}">${esc(t.table)} · ${Object.entries(t.ops).map(([o, c]) => o + "×" + c).join(" ")}</span>`).join(" ") : '<span class="muted">No tables (no SQL ran).</span>'}
      </div>
      ${filesHTML(d)}
      ${topFns.length ? `<div class="section"><h3>Functions that ran the most SQL</h3>
        <table class="endpoints"><thead><tr><th>Function</th><th>Location</th><th class="num">SQL</th><th class="num">SQL time</th></tr></thead><tbody>
        ${topFns.map((f) => `<tr data-q="${f.first}"><td class="route">${esc(f.fn)}</td><td class="view">${esc(f.file)}:${f.line} ${refIcons(f.file, f.line)}</td><td class="num">${f.q}</td><td class="num">${fmtMs(f.ms)}</td></tr>`).join("")}
        </tbody></table></div>` : ""}
      <div class="section">
        <h3>Statement mix</h3>
        ${Object.entries(a.ops).map(([o, c]) => `<span class="op ${esc(o)}">${esc(o)}</span> ${c}`).join(" &nbsp; ") || '<span class="muted">none</span>'}
      </div>`;
    loadApiSum(d);
    body.onclick = (e) => {
      if (e.target.closest("#api-sum-run")) { regenApiSum(d); return; }
      const t = e.target.closest("[data-q]");
      if (t) { e.preventDefault(); gotoQuery(+t.dataset.q); return; }
      if (e.target.closest("[data-dup]")) { e.preventDefault(); state.sqlFilter.dupOnly = true; state.tab = "sql"; renderDetail(); }
    };
  }

  // ---------------------------------------------------------------- where the API is defined
  function definedHTML(d) {
    const res = d.resolver || {};
    const v = res.view_loc, u = res.url_loc;
    if (!v && !u) {
      if (!res.view) return "";
      return '<div class="section defined"><h3>Where it\'s defined</h3><div class="muted" style="font-size:13px">This trace was recorded before code locations were added. Call the endpoint again to get links to the view and its URL route.</div></div>';
    }
    const row = (label, name, loc) => loc ? `<div class="def-row"><span class="def-label">${label}</span><code>${esc(name)}</code> <span class="muted mono">${esc(loc[0])}:${loc[1]}</span> ${refIcons(loc[0], loc[1])}</div>` : "";
    return `<div class="section defined"><h3>Where it's defined</h3>
      ${row("View", v && v[2], v)}
      ${row("URL route", u && u[2], u)}
    </div>`;
  }

  // ---------------------------------------------------------------- files this API touches
  function filesHTML(d) {
    if (!d.calls) return "";
    const files = new Map();
    (function walk(n) {
      for (const c of n.children || []) {
        if (isProjectFile(c.file)) {
          const dur = Math.max(0, (c.t1 ?? c.t0) - c.t0);
          const kids = (c.children || []).reduce((s, k) => s + Math.max(0, (k.t1 ?? k.t0) - k.t0), 0);
          const f = files.get(c.file) || { file: c.file, line: c.line, t0: c.t0, fns: new Map(), calls: 0, sql: 0, own: 0 };
          if (!INLINE_RE.test(c.fn)) {
            f.calls += 1;
            const fn = f.fns.get(c.fn) || { count: 0, line: c.line };
            fn.count += 1;
            f.fns.set(c.fn, fn);
          }
          f.sql += (c.q || []).length;
          f.own += Math.max(0, dur - kids);
          files.set(c.file, f);
        }
        walk(c);
      }
    })(d.calls);
    const u = d.resolver?.url_loc;
    const list = [...files.values()].sort((x, y) => x.t0 - y.t0);
    if (u && !files.has(u[0])) list.unshift({ file: u[0], line: u[1], route: true, fns: new Map(), calls: 0, sql: 0, own: 0 });
    if (!list.length) return "";
    const fnList = (f) => f.route ? '<span class="muted">URL route definition</span>'
      : [...f.fns.entries()].map(([name, x]) => `<span class="file-fn">${esc(name)}${x.count > 1 ? `<span class="muted"> ×${x.count}</span>` : ""}${refIcons(f.file, x.line)}</span>`).join("");
    return `<div class="section"><h3>Files this API touches <span class="muted">· ${list.length} file${list.length === 1 ? "" : "s"} in your project, in the order they were first used</span></h3>
      <table class="endpoints files-table"><thead><tr><th>File</th><th>Functions that ran</th><th class="num">Calls</th><th class="num">SQL</th><th class="num" title="Time spent in this file's own code, excluding the functions it called">Own time</th></tr></thead><tbody>
      ${list.map((f) => `<tr><td class="view"><span class="mono">${esc(f.file)}</span> ${refIcons(f.file, f.line)}</td><td>${fnList(f)}</td><td class="num">${f.calls || ""}</td><td class="num">${f.sql || ""}</td><td class="num">${f.route ? "" : fmtMs(f.own)}</td></tr>`).join("")}
      </tbody></table></div>`;
  }

  // ---------------------------------------------------------------- things to look at
  const SEVERITY = { high: "Problem", medium: "Worth a look", info: "Good to know" };
  const CATEGORY_ORDER = ["Database", "Speed", "Memory", "Safety"];

  function findingsHTML(found) {
    const d = state.detail;
    if (!found.length) {
      return `<div class="section"><h3>Things to look at</h3><div class="muted" style="font-size:13px">Nothing stood out in this request.${
        d.db_available ? "" : " (Index checks need the backend's PostgreSQL connection.)"}</div></div>`;
    }
    const counts = { high: 0, medium: 0, info: 0 };
    found.forEach((f) => counts[f.severity]++);
    const groups = CATEGORY_ORDER.map((cat) => [cat, found.filter((f) => f.category === cat)]).filter(([, l]) => l.length);
    const item = (f) => {
      const qs = f.queries || [];
      const links = qs.length ? `<div class="finding-links">${qs.slice(0, 8).map((i) => `<a href="#" data-q="${i}" class="chip db">#${i + 1}</a>`).join(" ")}${qs.length > 8 ? ` <span class="muted">+${qs.length - 8} more</span>` : ""}${f.id === "duplicates" ? ' <a href="#" data-dup="1">show all duplicates</a>' : ""}</div>` : "";
      return `<li class="finding ${f.severity}">
        <span class="sev ${f.severity}">${SEVERITY[f.severity]}</span>
        <div class="finding-body"><div class="finding-title">${esc(f.title)}</div><div class="finding-detail">${esc(f.detail)}</div>${links}</div>
      </li>`;
    };
    return `<div class="section"><h3>Things to look at
        <span class="finding-counts">${counts.high ? `<span class="sev high">${counts.high} problem${counts.high > 1 ? "s" : ""}</span>` : ""}${counts.medium ? `<span class="sev medium">${counts.medium} worth a look</span>` : ""}${counts.info ? `<span class="sev info">${counts.info} good to know</span>` : ""}</span></h3>
      ${groups.map(([cat, list]) => `<div class="finding-group"><div class="fs-label">${cat}</div><ul class="finding-list">${list.map(item).join("")}</ul></div>`).join("")}
    </div>`;
  }

  // ---------------------------------------------------------------- run all AI (only what's missing)
  const RUNALL = [["api", "API summary"], ["tables", "Tables"], ["functions", "Functions"], ["walk", "Walkthrough"], ["comments", "Code comments"]];
  const RUNALL_MARK = { done: "✓", running: "", skip: "–", error: "!", na: "–" };
  function runAllStatusHTML(d) {
    const r = state.runAll[d.id];
    if (!r) return "";
    return RUNALL.map(([k, label]) => {
      const st = r[k] || "na";
      const tip = { done: "written", running: "writing…", skip: "already written", error: r.errors?.[k] || "failed", na: "not available for this request" }[st];
      return `<span class="ra ra-${st}" title="${esc(label)}: ${esc(tip)}">${st === "running" ? '<span class="spinner-inline"></span>' : RUNALL_MARK[st]} ${esc(label)}</span>`;
    }).join("");
  }
  function paintRunAll(d) {
    if (state.detail?.id !== d.id) return;
    const box = $("#runall-status"), btn = $("#runall-btn");
    if (box) box.innerHTML = runAllStatusHTML(d);
    if (btn) btn.disabled = Object.values(state.runAll[d.id] || {}).includes("running");
    paintRunAllBtn(d);
  }

  // What each AI step needs for this request: true = missing, false = written (or being written), null = n/a.
  async function aiNeeds(d) {
    const [apiSt, tblSt, fnSt, walkSt, cmSt] = await Promise.all([
      api("/api/endpoint-summary?" + apiQuery(d)).catch(() => null),
      api(`/api/requests/${d.id}/table-summaries`).catch(() => null),
      d.calls ? api(`/api/requests/${d.id}/ai`).catch(() => null) : null,
      d.calls ? api(`/api/requests/${d.id}/walkthrough`).catch(() => null) : null,
      d.calls ? api(`/api/requests/${d.id}/comments`).catch(() => null) : null,
    ]);
    if (apiSt) state.apiSum[apiKeyOf(d)] = apiSt;
    if (tblSt) state.tableSum[d.id] = tblSt;
    if (fnSt) state.ai[d.id] = fnSt;
    if (walkSt) state.walk[d.id] = walkSt;
    const need = {
      api: !d.calls ? null : !apiSt ? true : apiSt.generating ? false : !apiSt.summary || !!apiSt.stale,
      tables: !tblSt || !Object.keys(tblSt.summaries || {}).length ? null : Object.values(tblSt.summaries || {}).some((v) => !v),
      functions: !fnSt || !fnSt.has_project_root ? null : fnSt.pending_functions > 0,
      walk: !walkSt || !walkSt.lines_recorded ? null : walkSt.generating ? false : !walkSt.walkthrough,
      comments: !cmSt || !cmSt.total_all ? null : cmSt.generating ? false : cmSt.missing_all > 0,
    };
    state.aiMissing[d.id] = Object.values(need).some((v) => v === true);
    return need;
  }
  // The Run all AI button has waves while some AI summary is missing: low and slow while waiting, higher and
  // faster while running; once everything is written they slow down, sink and disappear. Driven per frame so
  // speed and height change smoothly.
  const waves = {};  // request id -> { level, speed, x1, x2 }
  let wavesRAF = 0, wavesT = 0;
  const WAVE_IDLE = { level: 0.3, speed: 14 }, WAVE_RUN = { level: 0.78, speed: 75 };
  const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");
  function paintRunAllBtn(d) {
    const running = Object.values(state.runAll[d.id] || {}).includes("running");
    if ((running || state.aiMissing[d.id] === true) && !waves[d.id]) waves[d.id] = { level: 0, speed: WAVE_IDLE.speed, x1: 0, x2: 0 };
    const btn = $("#runall-btn");
    if (btn && state.detail?.id === d.id) {
      btn.classList.toggle("running", running);
      // Everything already written: a check on the button says so.
      const done = !running && state.aiMissing[d.id] === false;
      btn.classList.toggle("all-done", done);
      btn.title = done ? "All AI summaries for this request are written (API summary, table summaries, function breakdowns, walkthrough, code comments). Click to check again; nothing is rewritten."
        : "Write every AI summary this request doesn't have yet: API summary, table summaries, function breakdowns, the walkthrough and code comments. Ones already written are skipped.";
    }
    if (!wavesRAF) { wavesT = performance.now(); wavesRAF = requestAnimationFrame(tickWaves); }
  }
  function tickWaves(now) {
    const dt = Math.min(1, (now - wavesT) / 1000);
    wavesT = now;
    const d = state.detail, btn = $("#runall-btn"), w = d && waves[d.id];
    if (!d || !w || !btn) { wavesRAF = 0; if (btn) btn.classList.remove("waves"); return; }
    const running = Object.values(state.runAll[d.id] || {}).includes("running");
    const target = running ? WAVE_RUN : state.aiMissing[d.id] === true ? WAVE_IDLE : { level: 0, speed: 0 };
    const k = running ? 2.4 : target.level ? 1.6 : 4.5;  // rise quickly, settle back; once done, gone in about a second
    const ease = 1 - Math.exp(-dt * k);  // the same feel at any frame rate
    w.level += (target.level - w.level) * ease;
    w.speed += (target.speed - w.speed) * ease;
    if (!reduceMotion.matches) { w.x1 = (w.x1 + w.speed * dt) % 48; w.x2 = (w.x2 - w.speed * 0.7 * dt) % 48; }
    btn.classList.add("waves");
    btn.style.setProperty("--wv-h", w.level.toFixed(3));
    btn.style.setProperty("--wv-x1", w.x1.toFixed(1) + "px");
    btn.style.setProperty("--wv-x2", w.x2.toFixed(1) + "px");
    if (!target.level && w.level < 0.01) { delete waves[d.id]; btn.classList.remove("waves"); wavesRAF = 0; return; }
    wavesRAF = requestAnimationFrame(tickWaves);
  }

  async function runAllAI(d) {
    const r = state.runAll[d.id] = { api: "running", tables: "running", functions: "running", walk: "running", comments: "running", errors: {} };
    paintRunAll(d);
    // What's already written: fetch each status (cheap), then write only the missing ones, all at once.
    const need = await aiNeeds(d);
    const jobs = [];
    const job = (key, missing, run, failed) => {
      if (missing === null) { r[key] = "na"; return; }
      if (!missing) { r[key] = "skip"; return; }
      jobs.push(run().then(() => {
        const err = failed();
        r[key] = err ? "error" : "done";
        if (err) r.errors[key] = err;
      }, (e) => { r[key] = "error"; r.errors[key] = e.message; }).finally(() => paintRunAll(d)));
    };
    job("api", need.api,
      () => regenApiSum(d), () => state.apiSum[apiKeyOf(d)]?.error);
    job("tables", need.tables,
      () => regenTableSums(d), () => state.tableSum[d.id]?.error);
    job("functions", need.functions,
      () => runAI(d.id), () => state.ai[d.id]?.error);
    job("walk", need.walk,
      () => runWalk(d), () => state.walk[d.id]?.error);
    let cmRes = null;
    job("comments", need.comments,
      async () => {
        cmRes = await api(`/api/requests/${d.id}/comments`, { method: "POST", headers: { "X-Tracer": "1" } });
        for (const k of Object.keys(cmts)) if (k.startsWith(d.id + "|")) delete cmts[k];  // reload what the code panel shows
        if (side.reqId === d.id && side.file) loadComments(d.id, side.file);
      }, () => cmRes?.error);
    paintRunAll(d);
    await Promise.all(jobs);
    await aiNeeds(d);
    paintRunAllBtn(d);
    if (state.detail?.id === d.id && ["tree", "flow", "walk", "tables"].includes(state.tab)) renderTab();
    const failed = RUNALL.filter(([k]) => r[k] === "error").map(([, l]) => l);
    const wrote = RUNALL.filter(([k]) => r[k] === "done").length;
    toast(failed.length ? `Couldn't write: ${failed.join(", ")}. Hover the ! for why.` : wrote ? `Done: wrote ${wrote} AI summar${wrote === 1 ? "y" : "ies"}.` : "Everything was already written.", failed.length > 0);
  }

  // ---------------------------------------------------------------- API (endpoint) summary
  const apiKeyOf = (d) => [d.app, d.request.method, d.resolver?.route || d.request.path].join("|");
  const apiSumState = (d) => state.apiSum[apiKeyOf(d)];
  const apiQuery = (d) => qs({ app: d.app, method: d.request.method, route: d.resolver?.route || d.request.path });

  async function loadApiSum(d, force) {
    const key = apiKeyOf(d);
    if (state.apiSum[key] && !force) return;
    try { state.apiSum[key] = await api("/api/endpoint-summary?" + apiQuery(d)); }
    catch (e) { state.apiSum[key] = { loadError: e.message }; }
    paintApiSum(d);
  }

  function paintApiSum(d) {
    const box = document.getElementById("api-sum");
    if (box && state.detail?.id === d.id) box.innerHTML = apiSumHTML(apiSumState(d));
  }

  async function regenApiSum(d) {
    const key = apiKeyOf(d);
    state.apiSum[key] = { ...(state.apiSum[key] || {}), generating: true, error: null };
    paintApiSum(d);
    try {
      state.apiSum[key] = await api("/api/endpoint-summary?" + apiQuery(d), { method: "POST" });
    } catch (e) {
      state.apiSum[key] = { ...(state.apiSum[key] || {}), generating: false, error: e.message };
    }
    paintApiSum(d);
  }

  function apiSumHTML(st) {
    const title = '<h3>What this API does <span class="chip ai">AI</span></h3>';
    const d = state.detail;
    if (!st) return title + '<div class="muted">Loading…</div>';
    if (st.loadError) return title + `<div class="error-box">${esc(st.loadError)}</div>`;
    if (st.generating) return title + `<div class="spinner" style="padding:4px 0">Claude Code (${esc(modelName(st.model))}) is writing a summary of this endpoint… this can take a minute or two.</div>`;
    const err = st.error ? `<div class="error-box" style="margin-bottom:8px">${esc(st.error)}</div>` : "";
    const sum = st.summary;
    if (sum) {
      const upgrading = st.upgrading || (st.stale && st.generating)
        ? `<div class="note" style="margin-bottom:8px"><span class="spinner-inline"></span>Rewriting this summary in business terms in the background… it updates here by itself.</div>` : "";
      const business = sum.business ? `<div class="api-biz">
          ${sum.used_when ? `<div class="api-biz-when"><span class="fs-label">When it's called</span> ${md(sum.used_when)}</div>` : ""}
          <div class="fs-label">Why the app calls this</div>
          <p class="api-sum-text">${md(sum.business)}</p>
        </div>
        <div class="fs-label" style="margin-top:4px">How it works</div>` : "";
      return title + err + upgrading + business + `<p class="api-sum-text${sum.business ? " api-tech" : ""}">${md(sum.summary)}</p>
        ${sum.steps && sum.steps.length ? `<div class="fs-label">Flow</div><ol class="api-sum-steps">${sum.steps.map((x) => `<li>${md(unnumber(x))}</li>`).join("")}</ol>` : ""}
        <div class="ai-meta">Written by Claude Code (${esc(modelName(st.model))}) from your source code, once for this endpoint. It can be wrong, so check the code for anything important.
          <button id="api-sum-run" class="ghost" title="Write it again, e.g. after the code changed">Regenerate</button></div>`;
    }
    if (!d.calls) return title + '<div class="note">Call tracing was off for this request, so there is nothing to summarize.</div>';
    if (!st.cli_installed) return title + '<div class="note">Summaries are written by Claude Code, but the <code>claude</code> CLI wasn\'t found.</div>';
    if (st.cli_logged_in === false) return title + '<div class="note">Claude Code isn\'t signed in. Run <code>~/.local/bin/claude auth login</code> in a terminal, then click Generate.</div><div class="toolbar" style="margin:8px 0 0"><button id="api-sum-run">Generate</button></div>';
    return title + err + `<div class="toolbar" style="margin:0"><span class="muted" style="font-size:13px">${st.error ? "The automatic summary failed." : "No summary for this endpoint yet. It's written automatically the first time an endpoint is traced."}</span>
      <button id="api-sum-run">${st.error ? "Try again" : "Generate now"}</button></div>`;
  }

  function collapseFlat(root) {
    // Aggregate own queries per function across the whole tree.
    const map = new Map();
    const qs_ = state.detail.queries;
    (function walk(n) {
      for (const c of n.children || []) {
        if (c.q && c.q.length) {
          const key = c.fn + "|" + c.file;
          const e = map.get(key) || { fn: c.fn, file: c.file, line: c.line, q: 0, ms: 0, first: c.q[0] };
          e.q += c.q.length;
          e.ms += c.q.reduce((s, i) => s + (qs_[i]?.ms || 0), 0);
          map.set(key, e);
        }
        walk(c);
      }
    })(root || { children: [] });
    return [...map.values()];
  }

  // ---------------------------------------------------------------- SQL tab
  function renderSQL(body) {
    const d = state.detail, a = d.analysis, f = state.sqlFilter;
    const dupSet = new Set(a.duplicates.flat());
    const slowSet = new Set(a.slow);
    const maxMs = Math.max(...d.queries.map((q) => q.ms), 0.001);
    let rows = d.queries.filter((q) =>
      (!f.op || q.op === f.op) && (!f.slowOnly || slowSet.has(q.i)) && (!f.dupOnly || dupSet.has(q.i)) &&
      (!f.text || (q.full || q.sql).toLowerCase().includes(f.text.toLowerCase())));
    if (f.sort === "duration") rows = [...rows].sort((x, y) => y.ms - x.ms);
    const ops = Object.keys(a.ops);
    const back = state.returnTo && state.returnTo.id === d.id
      ? `<div class="back-bar"><button id="sql-back" class="primary">← Back to ${esc(TAB_NAMES[state.returnTo.tab] || state.returnTo.tab)}</button><span class="muted">You jumped here from query #${state.returnTo.q + 1}.</span></div>` : "";
    body.innerHTML = `${back}
      <div class="toolbar">
        <input type="search" id="sql-text" placeholder="Search SQL…" value="${esc(f.text)}">
        <select id="sql-op"><option value="">All types</option>${ops.map((o) => `<option ${o === f.op ? "selected" : ""}>${esc(o)}</option>`).join("")}</select>
        <select id="sql-sort"><option value="order">In execution order</option><option value="duration" ${f.sort === "duration" ? "selected" : ""}>Slowest first</option></select>
        <label><input type="checkbox" id="sql-slow" ${f.slowOnly ? "checked" : ""}> slow only</label>
        <label><input type="checkbox" id="sql-dup" ${f.dupOnly ? "checked" : ""}> duplicates only</label>
        <span class="muted">${rows.length} of ${d.queries.length}</span>
      </div>
      <div id="sql-rows">${rows.map((q) => sqlRowHTML(q, maxMs, dupSet, slowSet)).join("") || '<div class="note">No statements match.</div>'}</div>`;
    hydratePlans(body);
    const rerender = () => renderSQL(body);
    $("#sql-text").oninput = (e) => { f.text = e.target.value; clearTimeout(rerender.t); rerender.t = setTimeout(() => { rerender(); const el = $("#sql-text"); el.focus(); el.setSelectionRange(el.value.length, el.value.length); }, 250); };
    $("#sql-op").onchange = (e) => { f.op = e.target.value; rerender(); };
    $("#sql-sort").onchange = (e) => { f.sort = e.target.value; rerender(); };
    $("#sql-slow").onchange = (e) => { f.slowOnly = e.target.checked; rerender(); };
    $("#sql-dup").onchange = (e) => { f.dupOnly = e.target.checked; rerender(); };
    body.onclick = (e) => {
      if (e.target.closest("#sql-back")) { goBack(); return; }
      const btn = e.target.closest("button[data-explain]");
      if (btn) { runExplain(+btn.dataset.explain, btn.dataset.analyze === "1"); return; }
      const sum = e.target.closest(".sql-summary");
      if (sum) {
        const i = +sum.parentElement.dataset.i;
        state.open.has(i) ? state.open.delete(i) : state.open.add(i);
        const row = sum.parentElement;
        row.outerHTML = sqlRowHTML(d.queries[i], maxMs, dupSet, slowSet);
        hydratePlans(body);
      }
    };
  }

  function sqlRowHTML(q, maxMs, dupSet, slowSet) {
    const open = state.open.has(q.i);
    const origin = q.stack && q.stack[0];
    const cls = slowSet.has(q.i) ? "slow" : dupSet.has(q.i) ? "dup" : "";
    const explained = state.detail.explained[q.i];
    return `<div class="sql-row ${cls}" id="q-${q.i}" data-i="${q.i}">
      <div class="sql-summary">
        <span class="idx">#${q.i + 1}</span>
        <span class="op ${esc(q.op)}">${esc(q.op)}</span>
        <span class="text" title="${esc(q.sql)}">${esc(shortSQL(q.sql))}</span>
        <span class="dur">${fmtMs(q.ms)}<span class="bar"><i style="width:${(q.ms / maxMs) * 100}%"></i></span></span>
        <span class="sql-sub">
          ${origin ? `<span>from <b>${esc(origin[2])}</b> ${esc(origin[0])}:${origin[1]} ${refIcons(origin[0], origin[1])}</span>` : '<span>from framework code</span>'}
          ${q.tables.length ? `<span>${q.tables.map((t) => `<span class="chip db">${esc(t)}</span>`).join(" ")}</span>` : ""}
          ${q.rows != null && q.rows >= 0 ? `<span>${q.rows} row${q.rows === 1 ? "" : "s"}</span>` : ""}
          <span>at ${fmtMs(q.t0)}</span>
          ${dupSet.has(q.i) ? '<span class="chip warn">duplicate</span>' : ""}
          ${q.error ? `<span class="chip bad">${esc(q.error)}</span>` : ""}
        </span>
      </div>
      ${open ? `<div class="sql-detail">
        <pre class="sql">${highlightSQL(formatSQL(q.full || q.sql))}</pre>
        ${resultHTML(q)}
        ${!q.full && q.params ? `<dl class="kv"><dt>Parameters</dt><dd class="mono">${esc(q.params)}</dd></dl>` : ""}
        ${q.stack && q.stack.length ? `<div><div class="muted" style="font-size:12px;margin-bottom:4px">Called from (innermost first)</div><ol class="stack">${q.stack.map((s) => `<li>${esc(s[2])} <span class="muted">${esc(s[0])}:${s[1]}</span> ${refIcons(s[0], s[1])}</li>`).join("")}</ol></div>` : ""}
        <div class="toolbar" style="margin:0">
          <button data-explain="${q.i}">EXPLAIN</button>
          ${q.op === "SELECT" ? `<button data-explain="${q.i}" data-analyze="1" title="Runs the SELECT for real inside a read-only transaction to get actual timings">EXPLAIN ANALYZE</button>` : ""}
          <span class="muted" style="font-size:12px">Plans are computed now, against the current data in the database.</span>
        </div>
        <div id="plan-${q.i}" data-cached="${explained && !explained.error ? (explained.analyze ? "a" : "e") : ""}"></div>
      </div>` : ""}
    </div>`;
  }

  function resultHTML(q) {
    const r = q.result;
    if (!r) {
      if (q.op !== "SELECT" && !/\bRETURNING\b/i.test(q.sql || "")) return "";
      return '<div class="result"><div class="result-head">Returned rows</div><div class="note">No rows were read back by the code' + (q.rows === 0 ? " (the query matched 0 rows)." : ".") + '</div></div>';
    }
    const total = q.rows != null && q.rows >= 0 ? Math.max(q.rows, r.fetched) : r.fetched;
    const cell = (v) => v === null ? '<span class="null">NULL</span>' : typeof v === "boolean" ? `<span class="bool">${v}</span>` : esc(v);
    const head = r.columns.length ? r.columns : (r.rows[0] || []).map((_, i) => "col " + (i + 1));
    return `<div class="result">
      <div class="result-head">Returned rows <span class="muted">· showing ${r.rows.length} of ${total.toLocaleString()}${r.fetched < total ? ` (the code read ${r.fetched.toLocaleString()})` : ""}${r.masked && r.masked.length ? " · sensitive columns masked" : ""}</span></div>
      ${r.rows.length ? `<div class="result-scroll"><table class="result-table">
        <thead><tr>${head.map((c) => `<th>${esc(c)}</th>`).join("")}</tr></thead>
        <tbody>${r.rows.map((row) => `<tr>${row.map((v) => `<td title="${esc(v === null ? "NULL" : String(v))}">${cell(v)}</td>`).join("")}</tr>`).join("")}</tbody>
      </table></div>` : '<div class="note">The query returned no rows.</div>'}
    </div>`;
  }

  function hydratePlans(root) {
    // Show plans that were already computed (they're cached on the server, so this is instant).
    root.querySelectorAll("[data-cached]").forEach((el) => {
      const kind = el.dataset.cached;
      el.removeAttribute("data-cached");
      if (kind) runExplain(+el.id.slice(5), kind === "a");
    });
  }

  async function runExplain(i, analyze) {
    const box = document.getElementById("plan-" + i);
    if (!box) return;
    box.innerHTML = `<div class="spinner">${analyze ? "Running EXPLAIN ANALYZE" : "Running EXPLAIN"}…</div>`;
    try {
      const r = await api(`/api/requests/${state.detail.id}/explain/${i}?analyze=${analyze ? 1 : 0}`);
      if (r.error) { box.innerHTML = `<div class="error-box">${esc(r.error)}</div>`; return; }
      state.detail.explained[i] = { error: null, analyze };
      box.innerHTML = planHTML(r.plan, analyze);
    } catch (e) {
      box.innerHTML = `<div class="error-box">${esc(e.message)}</div>`;
    }
  }

  function planHTML(plan, analyze) {
    const root = Array.isArray(plan) ? plan[0] : plan;
    const used = [], seq = [];
    function node(n) {
      const type = n["Node Type"];
      if (n["Index Name"]) used.push(`${n["Index Name"]} on ${n["Relation Name"] || "?"}`);
      if (type === "Seq Scan") seq.push(n["Relation Name"]);
      const cls = type === "Seq Scan" ? "seq" : n["Index Name"] ? "idx" : "";
      const facts = [
        n["Relation Name"] && `on ${n["Relation Name"]}${n.Alias && n.Alias !== n["Relation Name"] ? " " + n.Alias : ""}`,
        n["Index Name"] && `using ${n["Index Name"]}`,
        `cost ${n["Total Cost"]}`, `rows≈${n["Plan Rows"]}`,
        analyze && n["Actual Total Time"] != null && `actual ${n["Actual Total Time"]} ms × ${n["Actual Loops"]} loop(s), ${n["Actual Rows"]} rows`,
      ].filter(Boolean).join(" · ");
      const cond = n["Index Cond"] || n["Filter"] || n["Hash Cond"] || n["Join Filter"] || n["Recheck Cond"] || n["Merge Cond"];
      return `<div class="plan-node"><span class="type ${cls}">${esc(type)}</span> <span class="facts">${esc(facts)}</span>
        ${cond ? `<div class="facts">↳ ${esc(cond)}</div>` : ""}
        ${(n.Plans || []).map(node).join("")}</div>`;
    }
    const tree = node(root.Plan);
    const summary = [
      used.length ? `<span class="chip ok">index used: ${esc(used.join(", "))}</span>` : '<span class="chip">no index used</span>',
      seq.length ? `<span class="chip warn">sequential scan on ${esc(seq.join(", "))}</span>` : "",
      analyze && root["Execution Time"] != null ? `<span class="chip">execution ${root["Execution Time"]} ms · planning ${root["Planning Time"]} ms</span>` : "",
    ].join(" ");
    return `<div class="toolbar" style="margin:0 0 6px">${summary}</div><div class="plan">${tree}</div>`;
  }

  // ---------------------------------------------------------------- tables tab
  async function renderTables(body) {
    const d = state.detail;
    if (!d.analysis.tables.length) { body.innerHTML = '<div class="note">No SQL ran for this request.</div>'; return; }
    const cached = state.tablesCache[d.id];
    if (!cached) {
      body.innerHTML = `<div class="spinner">Running EXPLAIN on ${d.queries.length} statements and reading index definitions…</div>`;
      try {
        state.tablesCache[d.id] = await api(`/api/requests/${d.id}/tables`);
      } catch (e) {
        body.innerHTML = `<div class="error-box">${esc(e.message)}</div>`;
        return;
      }
      if (state.tab !== "tables" || state.detail?.id !== d.id) return;
      // Plans are now cached server-side; refresh analysis so the SQL tab shows them too.
      api(`/api/requests/${d.id}`).then((fresh) => { if (state.detail?.id === d.id) { state.detail.explained = fresh.explained; state.detail.queries = fresh.queries; } });
    }
    const t = state.tablesCache[d.id];
    const qByIdx = Object.fromEntries(t.queries.map((q) => [q.i, q]));
    body.innerHTML = `
      ${t.index_error ? `<div class="error-box" style="margin-bottom:12px">Index details unavailable: ${esc(t.index_error)}</div>` : ""}
      ${t.explain_errors && t.explain_errors.length ? `<div class="note" style="margin-bottom:12px">Some statements couldn't be explained: ${t.explain_errors.map(esc).join("; ")}</div>` : ""}
      <div class="table-cards">${t.tables.map((tb) => {
        const used = new Set(tb.indexes_used);
        return `<div class="section table-card">
          <h4>${esc(tb.table)}
            ${Object.entries(tb.ops).map(([o, c]) => `<span class="op ${esc(o)}">${esc(o)} ×${c}</span>`).join(" ")}
            <span class="muted" style="font:12px var(--sans)">${tb.count} statement${tb.count > 1 ? "s" : ""} · ${fmtMs(tb.ms)}${tb.estimated_rows != null && tb.estimated_rows >= 0 ? ` · ~${Number(tb.estimated_rows).toLocaleString()} rows in table` : ""}</span>
            ${tb.seq_scans ? `<span class="chip warn">${tb.seq_scans} sequential scan${tb.seq_scans > 1 ? "s" : ""}</span>` : ""}
          </h4>
          <div class="tbl-sum" data-table="${esc(tb.table)}">${tableSumHTML(d, tb.table)}</div>
          <div class="toolbar" style="margin:8px 0 0">${tb.queries.slice(0, 40).map((i) => `<a href="#" data-q="${i}" class="chip" title="${esc((qByIdx[i]?.indexes_used || []).join(", ") || "no index")}">#${i + 1}</a>`).join("")}${tb.queries.length > 40 ? `<span class="muted">+${tb.queries.length - 40} more</span>` : ""}</div>
          ${tb.indexes && tb.indexes.length ? `<ul class="index-list">${tb.indexes.map((ix) => `<li class="${used.has(ix.name) ? "used" : ""}">
              ${used.has(ix.name) ? '<span class="chip ok">used here</span>' : ix.primary ? '<span class="chip">primary</span>' : ix.unique ? '<span class="chip">unique</span>' : '<span class="chip">index</span>'}
              <span class="def">${esc(ix.definition)}</span>
              <span class="muted" title="Scans since stats reset">${Number(ix.total_scans).toLocaleString()} scans</span></li>`).join("")}</ul>`
            : '<div class="note" style="margin-top:8px">No index information.</div>'}
        </div>`;
      }).join("")}</div>`;
    body.onclick = (e) => {
      if (e.target.closest("[data-tblsum-run]")) { regenTableSums(d); return; }
      const a = e.target.closest("[data-q]"); if (a) { e.preventDefault(); gotoQuery(+a.dataset.q); }
    };
    loadTableSums(d);
  }

  // ---------------------------------------------------------------- table summaries
  async function loadTableSums(d, force) {
    if (state.tableSum[d.id] && !force) return;
    try { state.tableSum[d.id] = await api(`/api/requests/${d.id}/table-summaries`); }
    catch (e) { state.tableSum[d.id] = { loadError: e.message, summaries: {} }; }
    paintTableSums(d);
  }

  function paintTableSums(d) {
    if (state.detail?.id !== d.id) return;
    document.querySelectorAll(".tbl-sum[data-table]").forEach((el) => { el.innerHTML = tableSumHTML(d, el.dataset.table); });
    if (state.tab === "flow") { const w = document.getElementById("flow-wrap"); if (w && w._nodeKeys) attachFlowTooltips(w, w._nodeKeys); }
  }

  async function regenTableSums(d) {
    const st = state.tableSum[d.id] || { summaries: {} };
    state.tableSum[d.id] = { ...st, generating: Object.keys(st.summaries || {}).filter((t) => !st.summaries[t]), errors: {} };
    paintTableSums(d);
    try { state.tableSum[d.id] = await api(`/api/requests/${d.id}/table-summaries`, { method: "POST" }); }
    catch (e) { state.tableSum[d.id] = { ...st, error: e.message }; }
    paintTableSums(d);
  }

  function tableSumHTML(d, table) {
    const st = state.tableSum[d.id];
    const label = '<div class="tbl-sum-head">What this table is for <span class="chip ai">AI</span></div>';
    if (!st) return label + '<div class="muted" style="font-size:12.5px">Loading…</div>';
    if (st.loadError) return label + `<div class="error-box">${esc(st.loadError)}</div>`;
    const sum = (st.summaries || {})[table];
    if (sum) return label + tableSumBody(sum, true, (st.fields || {})[table]);
    if ((st.generating || []).includes(table)) return label + `<div class="spinner" style="padding:2px 0;font-size:12.5px">Claude Code (${esc(modelName(st.model))}) is writing a summary of this table…</div>`;
    if ((st.unknown || []).includes(table)) return label + '<div class="note">No Django model was found for this table, so there is nothing to summarize. Restart the backend with tracer run so the tracer can read your models.</div>';
    const err = (st.errors || {})[table] || st.error;
    if (err) return label + `<div class="error-box" style="margin-bottom:6px">${esc(err)}</div><button data-tblsum-run>Try again</button>`;
    return label + '<div class="toolbar" style="margin:0"><span class="muted" style="font-size:12.5px">No summary yet. Tables are summarized automatically the first time they show up in a trace.</span><button data-tblsum-run>Generate now</button></div>';
  }

  function tableSumBody(sum, withColumns, facts) {
    const list = (items) => items && items.length ? `<ul>${items.map((x) => `<li>${md(unnumber(x))}</li>`).join("")}</ul>` : "";
    const part = (lbl, html) => html ? `<div class="fs-part"><div class="fs-label">${lbl}</div>${html}</div>` : "";
    const cols = sum.columns || [];
    return `<div class="fs">
      <div class="fs-purpose">${md(sum.purpose || "")}</div>
      ${sum.row ? `<div class="fs-part"><span class="fs-label">One row</span> <span>${md(sum.row)}</span></div>` : ""}
      ${part("Relationships", list(sum.relationships))}
      ${part("Business rules", list(sum.rules))}
      ${withColumns && cols.length ? `<details class="tbl-cols"><summary>All ${cols.length} columns explained</summary>
        <table class="result-table cols-table"><thead><tr><th>Column</th><th>Type</th><th>Keys</th><th>Meaning</th></tr></thead><tbody>${cols.map((c) => colRowHTML(c, (facts || {})[c.name])).join("")}</tbody></table></details>`
        : cols.length ? `<div class="fs-part muted">${cols.length} columns explained in the Tables &amp; indexes tab.</div>` : ""}
    </div>`;
  }

  // One row of "All N columns explained": name, Django type, PK / FK → table / unique / null labels, meaning.
  const REL_LABEL = { fk: "FK", o2o: "1:1", m2m: "M2M" };
  const REL_TITLE = { fk: "Foreign key", o2o: "One-to-one key", m2m: "Many-to-many (through a join table)" };
  function colRowHTML(c, f) {
    const labels = [];
    if (f && f.pk) labels.push('<span class="col-tag pk" title="Primary key">PK</span>');
    if (f && f.rel) labels.push(`<span class="col-tag fk" title="${REL_TITLE[f.rel]} to ${esc(f.related_table || "?")}">${REL_LABEL[f.rel]} → <span class="mono">${esc(f.related_table || "?")}</span></span>`);
    if (f && f.unique) labels.push('<span class="col-tag" title="Values must be unique">unique</span>');
    if (f && f.null) labels.push('<span class="col-tag muted-tag" title="Can be NULL">null</span>');
    return `<tr><td class="mono">${esc(c.name)}</td><td class="col-type">${f ? esc(f.type || "") : '<span class="muted">?</span>'}</td><td class="col-keys">${labels.join(" ")}</td><td>${md(c.meaning)}</td></tr>`;
  }

  // ---------------------------------------------------------------- flowchart
  let mermaidReady = false;
  function initMermaid() {
    if (mermaidReady || !window.mermaid) return !!window.mermaid;
    const dark = matchMedia("(prefers-color-scheme: dark)").matches;
    window.mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: dark ? "dark" : "default", maxTextSize: 500000, maxEdges: 3000, flowchart: { htmlLabels: true, curve: "basis" } });
    mermaidReady = true;
    return true;
  }
  const mm = (s) => String(s).replace(/"/g, "#quot;").replace(/</g, "#lt;").replace(/>/g, "#gt;");

  function buildFlow(d, depthLimit, showTables) {
    const items = collapse(d.calls || { children: [] });
    const lines = ["flowchart TD"];
    const req = d.request, route = d.resolver?.route || req.path;
    lines.push(`R(["${mm(req.method + " " + route)}<br/><small>${mm(fmtMs(d.duration_ms))} · ${d.query_count} SQL</small>"])`);
    lines.push("class R req");
    let n = 0;
    const nodeKeys = {};
    const nodeLocs = {};
    const tableIds = new Map();
    const MAX = 220;
    let truncated = false;
    function tableNode(t) {
      if (!tableIds.has(t)) {
        const id = "T" + tableIds.size;
        tableIds.set(t, id);
        nodeKeys[id] = "table:" + t;
        lines.push(`${id}[("${mm(t)}")]`);
        lines.push(`class ${id} tbl`);
      }
      return tableIds.get(t);
    }
    function walk(list, parent, depth) {
      list.forEach((m, idx) => {
        if (n >= MAX) { truncated = true; return; }
        const id = "N" + (++n);
        const sq = subtreeQueries(m);
        const label = `<b>${mm(m.fn)}</b>${m.count > 1 ? " ×" + m.count : ""}${isProjectFile(m.file) ? " <span class='fl-icons'>⬜⬜</span>" : ""}<br/><small>${mm(m.file)}:${m.line} · ${mm(fmtMs(m.ms))}${sq ? " · " + sq + " SQL" : ""}</small>`;
        nodeKeys[id] = m.fn + "|" + m.file;
        nodeLocs[id] = [m.file, m.line];
        lines.push(`${id}["${label}"]`);
        lines.push(`${parent} -->|${idx + 1}| ${id}`);
        if (m.q.length) lines.push(`class ${id} dbfn`);
        if (showTables && m.q.length) {
          const groups = new Map();
          for (const i of m.q) {
            const q = d.queries[i];
            for (const t of q.tables.length ? q.tables : []) {
              const k = t + "|" + q.op;
              groups.set(k, (groups.get(k) || 0) + 1);
            }
          }
          for (const [k, c] of groups) {
            const [t, op] = k.split("|");
            lines.push(`${id} -.->|"${mm(op)}${c > 1 ? " ×" + c : ""}"| ${tableNode(t)}`);
          }
        }
        if (m.children.length) {
          if (depth < depthLimit) walk(m.children, id, depth + 1);
          else {
            const more = "M" + n;
            lines.push(`${more}["… ${m.children.length} more call${m.children.length > 1 ? "s" : ""}"]`);
            lines.push(`${id} --> ${more}`);
            lines.push(`class ${more} more`);
          }
        }
      });
    }
    walk(items, "R", 1);
    if (!items.length) {
      lines.push(`E["No project functions ran<br/><small>(the view may be entirely framework code)</small>"]`, "R --> E");
      if (showTables) {
        const groups = new Map();
        for (const q of d.queries) for (const t of q.tables) groups.set(t + "|" + q.op, (groups.get(t + "|" + q.op) || 0) + 1);
        for (const [k, c] of groups) { const [t, op] = k.split("|"); lines.push(`R -.->|"${mm(op)}${c > 1 ? " ×" + c : ""}"| ${tableNode(t)}`); }
      }
    }
    lines.push("classDef req fill:#3b5bdb,color:#fff,stroke:#3b5bdb");
    lines.push("classDef dbfn stroke:#7048e8,stroke-width:2px");
    lines.push("classDef tbl fill:#efe9ff,stroke:#7048e8,color:#3d2a8a");
    lines.push("classDef more fill:transparent,stroke-dasharray:4 3,color:#888");
    return { text: lines.join("\n"), truncated, nodeKeys, nodeLocs };
  }

  async function renderFlow(body) {
    const d = state.detail;
    if (!d.calls) { body.innerHTML = '<div class="note">Call tracing was turned off (<code>--no-calls</code>), so there is no flowchart for this request.</div>'; return; }
    const f = state.flow;
    body.innerHTML = `
      <div class="toolbar">
        <label>Depth <input type="range" id="flow-depth" min="1" max="15" value="${f.depth}"> <span id="flow-depth-v">${f.depth}</span></label>
        <label><input type="checkbox" id="flow-tables" ${f.tables ? "checked" : ""}> show tables</label>
        <button id="zoom-out">−</button><button id="zoom-reset">${Math.round(f.zoom * 100)}%</button><button id="zoom-in">+</button>
        <button id="flow-copy" title="Copy the Mermaid source">Copy Mermaid</button>
        <span id="flow-ai"></span>
        <button id="flow-expand" class="icon-btn" title="Expand to full window" aria-label="Expand flowchart"><svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M2 6V2h4M10 2h4v4M14 10v4h-4M6 14H2v-4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg> Expand</button>
        <div class="legend"><span style="--sw:#3b5bdb">request</span><span style="--sw:#7048e8">function that ran SQL</span><span style="--sw:#efe9ff">table</span></div>
      </div>
      <div class="flow-wrap" id="flow-wrap"><div class="spinner">Drawing…</div></div>
      <p class="muted" style="font-size:12px">Hover a box to see what the function does. Only functions in your project are shown (Django, DRF and other libraries are skipped). Repeated calls to the same function are merged (×N); numbers on arrows give the call order.</p>`;
    const { text, truncated, nodeKeys, nodeLocs } = buildFlow(d, f.depth, f.tables);
    const wrap = $("#flow-wrap");
    $("#flow-depth").oninput = (e) => { $("#flow-depth-v").textContent = e.target.value; };
    $("#flow-depth").onchange = (e) => { f.depth = +e.target.value; renderFlow(body); };
    $("#flow-tables").onchange = (e) => { f.tables = e.target.checked; renderFlow(body); };
    const applyZoom = () => { const svg = wrap.querySelector("svg"); if (svg) svg.style.transform = `scale(${f.zoom})`; $("#zoom-reset").textContent = Math.round(f.zoom * 100) + "%"; };
    $("#zoom-in").onclick = () => { f.zoom = Math.min(3, f.zoom + 0.2); applyZoom(); };
    $("#zoom-out").onclick = () => { f.zoom = Math.max(0.2, f.zoom - 0.2); applyZoom(); };
    $("#zoom-reset").onclick = () => { f.zoom = 1; applyZoom(); };
    $("#flow-expand").onclick = () => openFlowOverlay(text, truncated, nodeKeys, nodeLocs);
    const ai = state.ai[d.id];
    const flowAi = $("#flow-ai");
    if (ai && ai.running) flowAi.innerHTML = '<span class="muted" style="font-size:12px">Summarizing…</span>';
    else if (ai && ai.error) flowAi.innerHTML = `<span class="chip bad" title="${esc(ai.error)}">Summaries failed: see Call tree</span>`;
    else if (ai && ai.pending_functions && ai.cli_installed && ai.has_project_root) flowAi.innerHTML = `<button id="flow-ai-run" title="Function breakdowns shown when you hover a box">Summarize ${plural(ai.pending_functions, "function")}</button>`;
    flowAi.onclick = (e) => { if (e.target.closest("#flow-ai-run")) runAI(d.id); };
    if (!ai) {
      api(`/api/requests/${d.id}/ai`).then((r) => {
        state.ai[d.id] = r;
        if (state.tab === "flow" && state.detail?.id === d.id) renderFlow(body);
      }).catch(() => {});
    }
    loadTableSums(d);
    $("#flow-copy").onclick = async () => { try { await navigator.clipboard.writeText(text); $("#flow-copy").textContent = "Copied"; } catch { prompt("Mermaid source", text); } };
    if (!initMermaid()) {
      wrap.innerHTML = `<div class="note">The flowchart library couldn't be loaded (no internet?). Mermaid source:</div><pre class="block">${esc(text)}</pre>`;
      return;
    }
    try {
      const { svg } = await window.mermaid.render("flow-" + Date.now(), text);
      if (state.tab !== "flow") return;
      wrap.innerHTML = (truncated ? '<div class="note" style="margin-bottom:8px">Large call tree: showing the first 220 functions. Reduce the depth to see the shape.</div>' : "") + svg;
      applyZoom();
      attachFlowTooltips(wrap, nodeKeys);
      attachFlowIcons(wrap, nodeLocs);
    } catch (e) {
      wrap.innerHTML = `<div class="error-box">Couldn't draw the flowchart: ${esc(e.message || e)}</div><pre class="block">${esc(text)}</pre>`;
    }
  }

  // ---------------------------------------------------------------- flowchart overlay
  async function openFlowOverlay(text, truncated, nodeKeys, nodeLocs) {
    if (!initMermaid()) return;
    document.querySelector(".flow-overlay")?.remove();
    const ov = document.createElement("div");
    ov.className = "flow-overlay";
    ov.setAttribute("role", "dialog");
    ov.setAttribute("aria-label", "Flowchart");
    const d = state.detail;
    ov.innerHTML = `
      <div class="flow-overlay-bar">
        <span class="method ${esc(d.request.method)}">${esc(d.request.method)}</span>
        <span class="mono">${esc(d.resolver?.route || d.request.path)}</span>
        <span class="muted" style="font-size:12px">Drag to pan · Ctrl/⌘ + scroll to zoom · Esc to close</span>
        <span style="margin-left:auto;display:flex;gap:6px">
          <button data-z="out" aria-label="Zoom out">−</button>
          <button data-z="pct" title="Reset to 100%">100%</button>
          <button data-z="in" aria-label="Zoom in">+</button>
          <button data-z="fit">Fit</button>
          <button data-z="close" class="primary" aria-label="Close">Close ✕</button>
        </span>
      </div>
      ${truncated ? '<div class="note" style="margin:8px 16px 0">Large call tree: showing the first 220 functions. Reduce the depth to see the shape.</div>' : ""}
      <div class="flow-overlay-body"><div class="spinner" style="padding:20px">Drawing…</div></div>`;
    document.body.appendChild(ov);
    const body = ov.querySelector(".flow-overlay-body");
    let svg, natW = 0, natH = 0, zoom = 1;
    const apply = () => {
      if (!svg) return;
      svg.style.width = natW * zoom + "px";
      svg.style.height = natH * zoom + "px";
      ov.querySelector('[data-z="pct"]').textContent = Math.round(zoom * 100) + "%";
    };
    const fit = () => {
      const pad = 48;
      zoom = Math.max(0.1, Math.min(3, (body.clientWidth - pad) / natW, (body.clientHeight - pad) / natH));
      apply();
    };
    const setZoom = (z, cx, cy) => {
      // Keep the point under the cursor (or the centre) still while zooming.
      const rect = body.getBoundingClientRect();
      const px = cx ?? rect.width / 2, py = cy ?? rect.height / 2;
      const fx = (body.scrollLeft + px) / zoom, fy = (body.scrollTop + py) / zoom;
      zoom = Math.max(0.1, Math.min(4, z));
      apply();
      body.scrollLeft = fx * zoom - px;
      body.scrollTop = fy * zoom - py;
    };
    const close = () => { hideFlowTip(); ov.remove(); document.removeEventListener("keydown", onKey); };
    const onKey = (e) => {
      if (e.key === "Escape") close();
      else if (e.key === "+" || e.key === "=") setZoom(zoom * 1.2);
      else if (e.key === "-") setZoom(zoom / 1.2);
    };
    document.addEventListener("keydown", onKey);
    ov.querySelector(".flow-overlay-bar").onclick = (e) => {
      const z = e.target.closest("[data-z]")?.dataset.z;
      if (z === "close") close();
      else if (z === "in") setZoom(zoom * 1.2);
      else if (z === "out") setZoom(zoom / 1.2);
      else if (z === "pct") setZoom(1);
      else if (z === "fit") fit();
    };
    body.addEventListener("wheel", (e) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const rect = body.getBoundingClientRect();
      setZoom(zoom * (e.deltaY < 0 ? 1.1 : 1 / 1.1), e.clientX - rect.left, e.clientY - rect.top);
    }, { passive: false });
    let drag = null;
    body.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || e.target.closest("[data-vsc],[data-peek]")) return;
      drag = { x: e.clientX, y: e.clientY, l: body.scrollLeft, t: body.scrollTop };
      body.setPointerCapture(e.pointerId);
      body.classList.add("dragging");
    });
    body.addEventListener("pointermove", (e) => {
      if (!drag) return;
      body.scrollLeft = drag.l - (e.clientX - drag.x);
      body.scrollTop = drag.t - (e.clientY - drag.y);
    });
    const endDrag = () => { drag = null; body.classList.remove("dragging"); };
    body.addEventListener("pointerup", endDrag);
    body.addEventListener("pointercancel", endDrag);
    try {
      const out = await window.mermaid.render("flow-full-" + Date.now(), text);
      if (!ov.isConnected) return;
      body.innerHTML = out.svg;
      svg = body.querySelector("svg");
      const vb = svg.viewBox && svg.viewBox.baseVal;
      natW = (vb && vb.width) || svg.getBoundingClientRect().width;
      natH = (vb && vb.height) || svg.getBoundingClientRect().height;
      svg.removeAttribute("width");
      svg.style.maxWidth = "none";
      fit();
      attachFlowTooltips(body, nodeKeys || {});
      attachFlowIcons(body, nodeLocs || {});
      body.addEventListener("pointerdown", hideFlowTip);
    } catch (e) {
      body.innerHTML = `<div class="error-box" style="margin:16px">Couldn't draw the flowchart: ${esc(e.message || e)}</div>`;
    }
  }

  // ---------------------------------------------------------------- call tree
  function renderTree(body) {
    const d = state.detail;
    if (!d.calls) { body.innerHTML = '<div class="note">Call tracing was turned off (<code>--no-calls</code>).</div>'; return; }
    const items = collapse(d.calls);
    const total = Math.max(d.duration_ms || 1, 1);
    const ai = state.ai[d.id];
    const sums = (ai && ai.functions) || {};
    function nodeHTML(m, depth) {
      const sum = sums[m.fn + "|" + m.file];
      const sq = subtreeQueries(m);
      const leaf = !m.children.length && !m.q.length;
      const own = m.q.slice(0, 50).map((i) => {
        const q = d.queries[i];
        return `<div class="q" data-q="${i}">⛁ #${i + 1} <span class="op ${esc(q.op)}">${esc(q.op)}</span> ${fmtMs(q.ms)} — ${esc(shortSQL(q.sql))}</div>`;
      }).join("") + (m.q.length > 50 ? `<div class="q muted">… ${m.q.length - 50} more statements</div>` : "");
      return `<details ${depth < 3 ? "open" : ""} class="${leaf ? "leaf" : ""}">
        <summary><span class="fn">${esc(m.fn)}</span>${m.count > 1 ? `<span class="chip">×${m.count}</span>` : ""}
          <span class="t">${fmtMs(m.ms)} (${((m.ms / total) * 100).toFixed(0)}%)</span>
          ${sq ? `<span class="chip db">${sq} SQL</span>` : ""}
          <span class="loc">${esc(m.file)}:${m.line}</span> ${refIcons(m.file, m.line)}</summary>
        ${sum ? `<div class="fn-sum">${fnSumHTML(sum)}</div>` : ""}
        ${own}${m.children.map((c) => nodeHTML(c, depth + 1)).join("")}
      </details>`;
    }
    const rootOwn = (d.calls.q || []).map((i) => `<div class="q" data-q="${i}" style="margin-left:0">⛁ #${i + 1} ${esc(shortSQL(d.queries[i].sql))} <span class="muted">(framework code, outside your project)</span></div>`).join("");
    body.innerHTML = `
      <div class="section ai-box" id="ai-box">${aiBoxHTML(ai)}</div>
      <div class="toolbar"><button id="tree-expand">Expand all</button><button id="tree-collapse">Collapse all</button>
        <span class="muted" style="font-size:12px">Project functions only, repeated calls merged. Click a ⛁ line to open that statement.</span></div>
      <div class="section tree">${rootOwn}${items.map((m) => nodeHTML(m, 0)).join("") || '<span class="muted">No project functions ran.</span>'}</div>`;
    $("#tree-expand").onclick = () => body.querySelectorAll("details").forEach((x) => (x.open = true));
    $("#tree-collapse").onclick = () => body.querySelectorAll("details").forEach((x) => (x.open = false));
    body.onclick = (e) => {
      if (e.target.closest("#ai-run")) { runAI(d.id); return; }
      const q = e.target.closest("[data-q]"); if (q) gotoQuery(+q.dataset.q);
    };
    if (!ai) {
      api(`/api/requests/${d.id}/ai`).then((r) => {
        state.ai[d.id] = r;
        if (state.tab === "tree" && state.detail?.id === d.id) renderTree(body);
      }).catch(() => {});
    }
  }

  const unnumber = (x) => String(x).replace(/^\s*(?:\d+[.)]|[-•*])\s+/, "");
  function fnSumHTML(sum) {
    if (!sum) return "";
    if (typeof sum === "string") sum = { purpose: sum };
    const list = (items, tag = "ul") => items && items.length ? `<${tag}>${items.map((x) => `<li>${md(unnumber(x))}</li>`).join("")}</${tag}>` : "";
    const part = (label, html) => html ? `<div class="fs-part"><div class="fs-label">${label}</div>${html}</div>` : "";
    return `<div class="fs">
      ${sum.purpose ? `<div class="fs-purpose">${md(sum.purpose)}</div>` : ""}
      ${part("Steps", list(sum.steps, "ol"))}
      ${part("Database", list(sum.database))}
      ${part("Returns", sum.returns ? `<div>${md(sum.returns)}</div>` : "")}
      ${part("Notes", list(sum.notes))}
    </div>`;
  }

  const modelName = (m) => ({ sonnet: "Sonnet", haiku: "Haiku", opus: "Opus" }[m] || m);
  const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;

  function aiBoxHTML(ai) {
    const title = '<h3>Function summaries <span class="chip ai">AI</span></h3>';
    if (!ai) return title + '<div class="muted">Loading…</div>';
    if (ai.running) return title + `<div class="spinner" style="padding:4px 0">Claude Code (${esc(modelName(ai.model))}) is reading ${plural(ai.pending_functions || 0, "function")}… this can take a minute or two.</div>`;
    const err = ai.error ? `<div class="error-box" style="margin-bottom:8px">${esc(ai.error)}</div>` : "";
    if (!ai.has_project_root) return title + err + '<div class="note">This trace was recorded before summaries were added. Call the endpoint again to get a trace that can be summarized.</div>';
    if (!ai.cli_installed) return title + err + '<div class="note">Summaries are written by Claude Code, but the <code>claude</code> CLI wasn\'t found. Install Claude Code, then run <code>claude</code> once to sign in.</div>';
    const done = ai.total_functions - ai.pending_functions;
    if (!ai.pending_functions) {
      return title + err + `<div class="ai-meta">All ${plural(ai.total_functions, "function")} in this request are summarized: the breakdown under each function below, and the tooltip when you hover a box in the Flowchart tab. Written by Claude Code from your source code. They can be wrong, so check the code for anything important.</div>`;
    }
    const login = ai.cli_logged_in === false
      ? '<div class="note" style="margin-bottom:8px">Claude Code isn\'t signed in yet. Run <code>~/.local/bin/claude</code> in a terminal once and sign in with your Claude account.</div>' : "";
    return title + err + login + `<p class="muted" style="margin:0 0 10px">Get a breakdown of each function (its purpose, steps, database reads and writes, what it returns, and notes), shown under it here and on hover in the Flowchart tab. Written by Claude Code (${esc(modelName(ai.model))}) using your Claude plan, with no API bill.</p>
      <div class="toolbar" style="margin:0">
        <button id="ai-run" class="primary">Summarize ${plural(ai.pending_functions, "function")}</button>
        <span class="muted" style="font-size:12px">Sends their source code to Claude${done > 0 ? ` (${done} already summarized)` : ""}. Counts toward your plan's usage limits. Request data and returned rows are not sent.</span>
      </div>`;
  }

  async function runAI(id) {
    const prev = state.ai[id] || {};
    state.ai[id] = { ...prev, running: true, error: null };
    const box = document.getElementById("ai-box");
    if (box) box.innerHTML = aiBoxHTML(state.ai[id]);
    let r;
    try {
      r = await api(`/api/requests/${id}/ai`, { method: "POST" });
    } catch (e) {
      r = { ...prev, error: e.message };
    }
    state.ai[id] = r;
    if (state.detail?.id !== id) return;
    if (state.tab === "tree") renderTree($("#tab-body"));
    else if (state.tab === "flow") renderFlow($("#tab-body"));
  }

  // ---------------------------------------------------------------- flowchart tooltips
  let flowTip;
  function attachFlowTooltips(container, nodeKeys) {
    if (!flowTip) {
      flowTip = document.createElement("div");
      flowTip.className = "flow-tip";
      flowTip.setAttribute("role", "tooltip");
      document.body.appendChild(flowTip);
    }
    container._nodeKeys = nodeKeys;
    container.querySelectorAll("g.node").forEach((g) => {
      const m = /(?:^|-)([NT]\d+)-/.exec(g.id || "");
      const key = m && nodeKeys[m[1]];
      if (!key) return;
      if (g.classList.contains("has-tip")) return; // listeners already attached
      g.classList.add("has-tip");
      g.addEventListener("mouseenter", () => {
        const d = state.detail;
        if (key.startsWith("table:")) {
          const table = key.slice(6);
          const tsum = ((state.tableSum[d?.id] || {}).summaries || {})[table];
          flowTip.innerHTML = `<div class="flow-tip-fn">${esc(table)}</div><div class="flow-tip-loc">database table</div>` +
            (tsum ? `<div class="flow-tip-sum">${tableSumBody(tsum, false)}</div>` : '<div class="flow-tip-none">No summary for this table yet. See the Tables &amp; indexes tab.</div>');
        } else {
          const [fn, file] = key.split("|");
          const sum = ((state.ai[d?.id] || {}).functions || {})[key];
          flowTip.innerHTML = `<div class="flow-tip-fn">${esc(fn)}</div><div class="flow-tip-loc">${esc(file)}</div>` +
            (sum ? `<div class="flow-tip-sum">${fnSumHTML(sum)}</div>` : '<div class="flow-tip-none">No summary yet. Use “Summarize” to get one.</div>');
        }
        flowTip.classList.add("show");
      });
      g.addEventListener("mousemove", (e) => {
        const pad = 14, w = flowTip.offsetWidth, h = flowTip.offsetHeight;
        let x = e.clientX + pad, y = e.clientY + pad;
        if (x + w > innerWidth - 8) x = e.clientX - w - pad;
        if (y + h > innerHeight - 8) y = e.clientY - h - pad;
        flowTip.style.left = Math.max(8, x) + "px";
        flowTip.style.top = Math.max(8, y) + "px";
      });
      g.addEventListener("mouseleave", () => flowTip.classList.remove("show"));
    });
  }
  const hideFlowTip = () => flowTip && flowTip.classList.remove("show");

  // Replace the placeholder reserved in each function box's label with the VS Code / side-panel icons.
  function attachFlowIcons(container, nodeLocs) {
    container.querySelectorAll("g.node").forEach((g) => {
      const m = /(?:^|-)(N\d+)-/.exec(g.id || "");
      const loc = m && nodeLocs[m[1]];
      const slot = g.querySelector(".fl-icons");
      if (!slot) return;
      slot.innerHTML = loc ? refIcons(loc[0], loc[1]) : "";
    });
  }

  // ---------------------------------------------------------------- walkthrough
  async function renderWalk(body) {
    const d = state.detail;
    let st = state.walk[d.id];
    if (!st) {
      body.innerHTML = '<div class="spinner">Loading…</div>';
      try { st = state.walk[d.id] = await api(`/api/requests/${d.id}/walkthrough`); }
      catch (e) { body.innerHTML = `<div class="error-box">${esc(e.message)}</div>`; return; }
      if (state.tab !== "walk" || state.detail?.id !== d.id) return;
    }
    body.innerHTML = walkHTML(d, st);
    body.onclick = (e) => {
      if (e.target.closest("#walk-run")) { runWalk(d); return; }
      const pl = e.target.closest("[data-play]"); if (pl) { e.preventDefault(); playWalkFrom(d, pl.dataset.play, !walkAuto); return; }
      if (e.target.closest("#walk-play")) { toggleWalkPlay(d); return; }
      if (e.target.closest("#walk-auto")) { toggleWalkAuto(); return; }
      if (e.target.closest("#walk-play-view")) { const k = walkViewKey(d); if (k) playWalkFrom(d, k, !walkAuto); else toast("The walkthrough has no lines in the endpoint's own code."); return; }
      if (e.target.closest("#walk-stop")) { stopWalk(true); return; }
      const a = e.target.closest("[data-ask]"); if (a) { e.preventDefault(); openAsk(d, a.dataset.ask); return; }
      const f = e.target.closest("[data-fold]");
      if (f) {
        // Collapse or expand one function (and everything it called), like a comment thread.
        const si = +f.dataset.fold, sec = f.closest(".walk-sec");
        const fold = state.walkFold[d.id] || (state.walkFold[d.id] = new Set());
        const on = !fold.has(si);
        on ? fold.add(si) : fold.delete(si);
        sec.classList.toggle("folded", on);
        const t = sec.querySelector(":scope > .walk-head .walk-toggle");
        t.textContent = on ? "+" : "−"; t.title = on ? "Expand" : "Collapse"; t.setAttribute("aria-expanded", String(!on));
        if (on) {  // folding a section whose top is out of view: bring its head back just below the play bar
          const pane = $("#detail"), bar = $("#walk-bar");
          const top = pane.getBoundingClientRect().top + pane.clientTop + tabsH() + (bar ? bar.offsetHeight : 0);
          const y = sec.getBoundingClientRect().top;
          if (y < top) pane.scrollTop += y - top;
        }
        return;
      }
      const q = e.target.closest("[data-q]"); if (q) { e.preventDefault(); gotoQuery(+q.dataset.q); }
    };
    const sp = $("#walk-speed");
    if (sp) sp.oninput = () => { setWalkSpeed(+sp.value); };
    if (walkPlay && walkPlay.reqId === d.id) { markWalkItem(false); paintWalkCount(); }
    if (!state.asks[d.id]) loadAsks(d.id);
  }

  // ---------------------------------------------------------------- walkthrough player
  // Plays the walkthrough line by line at reading speed: highlights the line here, and moves the code panel
  // (and with it the file explorer and the values column) to the step that line ran as.
  let walkPlay = null;  // { reqId, key: "si:ii", sub: code line within it, playing, left: ms of reading left at 1× }
  // "Always open the code viewer" (toggle in the code panel's header): playing opens the code panel.
  let walkOpenCode = localStorage.getItem("tracer.walkOpenCode") === "1", walkForceOpen = false;
  function paintAutoOpen() {
    const b = $("#side-autoplay");
    b.setAttribute("aria-pressed", String(walkOpenCode));
    b.title = walkOpenCode ? "On: the code viewer opens whenever the walkthrough starts playing (click to turn off)" : "Always open the code viewer when the walkthrough starts playing";
  }
  $("#side-autoplay").innerHTML = ICONS.autoplay + "<span>Auto-open</span>";
  paintAutoOpen();
  $("#side-autoplay").onclick = () => {
    walkOpenCode = !walkOpenCode;
    localStorage.setItem("tracer.walkOpenCode", walkOpenCode ? "1" : "0");
    paintAutoOpen();
    toast(walkOpenCode ? "The code viewer will open when the walkthrough plays." : "The code viewer won't open by itself.");
  };
  const codeOpen = () => !$("#side").classList.contains("hidden");
  // With the code panel open, a walkthrough line plays through each code line it covers (its steps);
  // with it closed, the walkthrough line is one stop.
  function walkSubs() {
    const st = walkPlay && state.detail && walkStep(state.detail, walkPlay.key);
    return codeOpen() && st && st.seq != null && st.ks.length > 1 ? st.ks : null;
  }
  // Reading time for one code line: the walkthrough line's time shared among its code lines, at least a moment each.
  const walkSubDwell = (n) => Math.max(900, walkCurDwell() / n);
  let walkSpeed = +localStorage.getItem("tracer.walkSpeed") || 1;
  // Autoplay (remembered): starting from a line (Play from start / endpoint, a line's ▶) plays on by itself.
  // Off: it goes to that line and waits; ↑ / ↓ (Ctrl to step over) move, Space or Resume plays.
  let walkAuto = localStorage.getItem("tracer.walkAuto") !== "0";
  const walkAutoTitle = () => walkAuto ? "Autoplay on: Play from start / endpoint plays on by itself (click to turn off and move with ↑ / ↓ instead)"
    : "Autoplay off: Play from start / endpoint goes to that line and waits; move with ↑ / ↓ (Ctrl+↑ / ↓ steps over), Space plays";
  function toggleWalkAuto() {
    walkAuto = !walkAuto;
    localStorage.setItem("tracer.walkAuto", walkAuto ? "1" : "0");
    if (!walkAuto && walkPlay?.playing) { walkPlay.playing = false; stopWalkTicker(); paintWalkCount(); }
    const b = $("#walk-auto");
    if (b) { b.classList.toggle("on", walkAuto); b.setAttribute("aria-pressed", String(walkAuto)); b.title = walkAutoTitle(); }
    paintWalkBar();
    toast(walkAuto ? "Autoplay on" : "Autoplay off: move with ↑ / ↓");
  }
  const WALK_WPM = 220;
  function walkBarHTML(d) {
    const on = walkPlay && walkPlay.reqId === d.id;
    return `<div class="walk-bar" id="walk-bar">
      <button type="button" id="walk-play" class="walk-btn" title="${on && walkPlay.playing ? "Pause" : on ? "Resume" : "Play the walkthrough from the start, line by line"}">${on && walkPlay.playing ? ICONS.pause + " Pause" : ICONS.play + (on ? " Resume" : " Play from start")}</button>
      ${walkViewButton(d)}
      <button type="button" id="walk-auto" class="walk-btn icon${walkAuto ? " on" : ""}" aria-pressed="${walkAuto}" title="${walkAutoTitle()}" aria-label="Autoplay">${ICONS.loop}</button>
      <button type="button" id="walk-stop" class="walk-btn icon" title="Stop" aria-label="Stop"${on ? "" : " disabled"}>${ICONS.stop}</button>
      <label class="walk-speed" title="Reading speed">Speed <input type="range" id="walk-speed" min="0.5" max="3" step="0.25" value="${walkSpeed}"> <span id="walk-speed-out">${walkSpeed}×</span></label>
      <span class="walk-keys" title="Keyboard: Space plays or pauses · hold Space to read 1.5× faster · Left Shift+&lt; / &gt; slower / faster (Right Shift + , / . open the Claude and SQL panels) · ↑ / ↓ pause and move one line · Ctrl+↑ / ↓ step over: skip the functions a line calls and whole loops"><kbd>Space</kbd> play/pause · hold for 1.5× · <kbd>Shift</kbd>+<kbd>&lt;</kbd> <kbd>&gt;</kbd> speed · <kbd>↑</kbd><kbd>↓</kbd> move · <kbd>Ctrl</kbd>+<kbd>↑</kbd><kbd>↓</kbd> step over</span>
      <span class="walk-pos" id="walk-pos">${on ? walkPosText() : ""}</span>
    </div>`;
  }
  // The endpoint's own code: the view's handler (get, post, list, …) for a class view, or the view function,
  // so play can skip what runs before it (middleware, authentication, permission checks).
  function viewNode(d) {
    const r = d.resolver || {}, all = walkNodes(d.calls).map(([, n]) => n);  // in the order they were called
    const [vf, , vfn] = r.view_loc || [];
    const exact = vfn && all.find((n) => n.fn === vfn && (!vf || n.file === vf));
    if (exact) return exact;
    const parts = String(r.view || "").split("."), name = parts.pop();
    if (!name) return null;
    const file = parts.join("/") + ".py";
    let mine = all.filter((n) => n.fn === name || String(n.fn).startsWith(name + "."));
    const here = mine.filter((n) => n.file === file || String(n.file).endsWith("/" + file));
    if (here.length) mine = here;
    const m = String(d.request?.method || "").toLowerCase();
    const handlers = [r.actions?.[m], m, "list", "retrieve", "create", "update", "partial_update", "destroy"];
    return mine.find((n) => n.fn === name) || mine.find((n) => handlers.includes(String(n.fn).slice(name.length + 1)))
      || mine.find((n) => !String(n.fn).includes("<locals>")) || mine[0] || null;
  }
  // The first walkthrough line in the endpoint's code (or in what it called, if its own lines aren't listed).
  function walkViewKey(d) {
    const v = viewNode(d), secs = state.walk[d.id]?.walkthrough?.sections || [];
    if (!v) return null;
    const ids = new Set(walkNodes({ children: [v] }).map(([id]) => id));
    const items = walkItems();
    const el = items.find((x) => secs[+x.dataset.walk.split(":")[0]]?.node === v.id) || items.find((x) => ids.has(secs[+x.dataset.walk.split(":")[0]]?.node));
    return el ? el.dataset.walk : null;
  }
  function walkViewButton(d) {
    const v = viewNode(d);
    const title = v ? `Play from where the endpoint got the request: ${v.fn} (skips middleware, authentication and permission checks)` : "Couldn't find the endpoint's own code in this trace";
    return `<button type="button" id="walk-play-view" class="walk-btn" title="${esc(title)}"${v ? "" : " disabled"}>${ICONS.play} Play from endpoint</button>`;
  }
  // The walkthrough's lines in play order: top to bottom, as listed.
  const walkItems = () => [...document.querySelectorAll("#tab-body .walk-item[data-walk]")];
  function walkPosText() {
    const items = walkItems(), i = items.findIndex((el) => el.dataset.walk === walkPlay.key);
    if (i < 0) return "";
    const subs = walkSubs();
    return `Line ${i + 1} of ${items.length}` + (subs ? ` · code line ${Math.min(walkPlay.sub, subs.length - 1) + 1} of ${subs.length}` : "");
  }
  // the play bar spreads to the pane's full width once it's stuck at the top (like a sheet opening up)
  // It sticks just below the tabs (Overview, SQL, …), which stay in view.
  const tabsH = () => { const t = $("#detail .tabs"); return t ? t.offsetHeight : 0; };
  function syncWalkStuck() {
    const bar = $("#walk-bar"), pane = $("#detail");
    if (!bar || !pane) return;
    const top = tabsH() + "px";
    if (bar.style.top !== top) bar.style.top = top;
    const stuck = pane.scrollTop > 0 && bar.getBoundingClientRect().top - pane.getBoundingClientRect().top - pane.clientTop - tabsH() < 1;
    if (stuck !== bar.classList.contains("stuck")) bar.classList.toggle("stuck", stuck);
    const walk = $("#tab-body .walk");  // the walkthrough's section cards spread out with it
    if (walk && stuck !== walk.classList.contains("wide")) walk.classList.toggle("wide", stuck);
  }
  $("#detail").addEventListener("scroll", syncWalkStuck, { passive: true });
  function paintWalkBar() {
    const d = state.detail, bar = $("#walk-bar");
    if (!bar || !d) return;
    syncWalkStuck();
    const on = walkPlay && walkPlay.reqId === d.id, playing = on && walkPlay.playing;
    const b = $("#walk-play");
    b.innerHTML = playing ? ICONS.pause + " Pause" : ICONS.play + (on ? " Resume" : " Play from start");
    b.title = playing ? "Pause" : on ? "Resume" : "Play the walkthrough from the start, line by line";
    b.classList.toggle("on", playing);
    $("#walk-stop").disabled = !on;
    const so = $("#walk-speed-out");
    if (so) so.textContent = walkBoost && playing ? `${+(walkSpeed * 1.5).toFixed(2)}×` : walkSpeed + "×";
    $("#walk-pos").textContent = on ? walkPosText() : "";
  }
  function setWalkSpeed(v) {
    walkSpeed = v;
    localStorage.setItem("tracer.walkSpeed", String(v));
    const o = $("#walk-speed-out"); if (o) o.textContent = v + "×";
    if (walkPlay) paintWalkCount();  // the new speed applies to the line being read
  }
  // How long to stay on a line at 1×: its words at reading speed, never shorter than a moment.
  function walkDwell(el) {
    const words = (el.querySelector(".walk-text")?.textContent || "").trim().split(/\s+/).length;
    return Math.max(1400, 500 + (words / WALK_WPM) * 60000);
  }
  // Time runs per tick so speed changes (the slider, Shift+< / >, holding space) apply to the line being read.
  const walkRate = () => walkSpeed * (walkBoost ? 1.5 : 1);
  let walkBoost = false;
  function toggleWalkPlay(d) {
    if (walkPlay && walkPlay.reqId === d.id) {
      walkPlay.playing = !walkPlay.playing;
      if (walkPlay.playing) {
        if (walkOpenCode && !codeOpen()) { walkForceOpen = true; syncWalkToCode(); }
        if (walkPlay.left <= 0) { const subs = walkSubs(); walkPlay.left = subs ? walkSubDwell(subs.length) : walkCurDwell(); }
        startWalkTicker();
      } else stopWalkTicker();
      paintWalkBar(); paintWalkCount();
      return;
    }
    const first = walkItems()[0];
    if (first) playWalkFrom(d, first.dataset.walk, !walkAuto);
  }
  // paused: go to the line and wait there (Autoplay off); the code panel still opens if Auto-open is on.
  function playWalkFrom(d, key, paused) {
    stopWalkTicker();
    walkPlay = { reqId: d.id, key, sub: 0, playing: !paused, left: 0, rid: null };
    if (walkOpenCode) walkForceOpen = true;
    goWalkKey(key);
    if (!paused) startWalkTicker();
    paintWalkBar();
  }
  function stopWalk(clear) {
    if (!walkPlay) return;
    stopWalkTicker();
    walkPlay = null;
    if (clear) {
      document.querySelectorAll("#tab-body .walk-item.playing").forEach((el) => el.classList.remove("playing"));
      document.querySelectorAll("#tab-body .walk-count").forEach((el) => el.remove());
    }
    paintWalkBar();
  }
  const walkCurEl = () => walkPlay && document.querySelector(`#tab-body .walk-item[data-walk="${walkPlay.key}"]`);
  const walkCurDwell = () => { const el = walkCurEl(); return el ? walkDwell(el) : 1400; };
  // Move to a line: highlight it, sync the code panel, and start its countdown.
  // sub: which of its code lines to start on.
  function goWalkKey(key, sub = 0) {
    walkPlay.rid = null;
    walkPlay.key = key;
    walkPlay.sub = sub;
    markWalkItem(true);
    const subs = walkSubs();
    walkPlay.left = subs ? walkSubDwell(subs.length) : walkCurDwell();
    paintWalkCount();
  }
  // Move to another code line of the same walkthrough line.
  function goWalkSub(sub) {
    walkPlay.rid = null;
    walkPlay.sub = sub;
    syncWalkToCode();
    walkPlay.left = walkSubDwell(walkSubs()?.length || 1);
    paintWalkCount(); paintWalkBar();
  }
  let walkTicker = 0, walkTickT = 0;
  function startWalkTicker() {
    stopWalkTicker();
    walkTickT = performance.now();
    walkTicker = setInterval(tickWalk, 100);
  }
  function stopWalkTicker() { clearInterval(walkTicker); walkTicker = 0; }
  function tickWalk() {
    const now = performance.now(), dt = now - walkTickT;
    walkTickT = now;
    const d = state.detail;
    // Leaving the walkthrough (another tab or request) stops the player.
    if (!walkPlay || !d || d.id !== walkPlay.reqId || state.tab !== "walk") { stopWalk(false); return; }
    if (!walkPlay.playing) return;
    walkPlay.left -= dt * walkRate();
    if (walkPlay.left <= 0) nextWalk(); else paintWalkCount();
  }
  // Where play stops, in order. Code panel closed: each walkthrough line. Open: each code line, in the
  // order they ran; a walkthrough line whose code lines are on both sides of a call comes back after the
  // called function's lines, like stepping back out to the caller.
  function walkStops() {
    const d = state.detail, items = walkItems();
    if (!codeOpen()) return items.map((el) => ({ key: el.dataset.walk, sub: 0 }));
    const out = [];
    let last = 0;
    items.forEach((el, i) => {
      const key = el.dataset.walk, st = walkStep(d, key);
      if (st && st.seq != null && st.ks.length > 1) st.ks.forEach((k, sub) => out.push({ key, sub, seq: (last = st.node.seq[k][1]), i }));
      else out.push({ key, sub: 0, seq: st && st.seq != null ? (last = st.seq) : last, i });  // no step: stays where it's listed
    });
    // A function the walkthrough describes once but that ran several times (it says "called twice more"):
    // its other calls are played too, code line by code line, under the walkthrough lines of the call it describes.
    const secs = state.walk[d.id]?.walkthrough?.sections || [], nodes = new Map(walkNodes(d.calls));
    const described = new Map(), withSec = new Set(secs.map((x) => x.node));
    secs.forEach((sec, si) => { const n = nodes.get(sec.node); if (n && !described.has(n.fn + "|" + n.file)) described.set(n.fn + "|" + n.file, si); });
    for (const [, n] of nodes) {
      const si = described.get(n.fn + "|" + n.file);
      if (si == null || withSec.has(n.id) || !n.seq?.length) continue;
      const lineKey = new Map();
      (secs[si].items || []).forEach((it, ii) => {
        const key = si + ":" + ii, st = walkStep(d, key);
        if (!lineKey.has(it.line)) lineKey.set(it.line, key);
        for (const k of st?.ks || []) { const l = st.node.seq[k][0]; if (!lineKey.has(l)) lineKey.set(l, key); }
      });
      n.seq.forEach(([l, q], j) => out.push({ key: lineKey.get(l) || si + ":0", sub: 0, seq: q, i: 1e6, rid: `dup:${n.id}:${j}`, alt: { seq: q } }));
    }
    out.sort((a, b) => a.seq - b.seq || a.i - b.i);
    // Coming back from a function, play stops on the line that called it before going on (like Next in the
    // code panel). Such a stop belongs to the walkthrough line of that calling line, if it has one.
    const idx = traceIndex(d), res = [];
    out.forEach((a, i) => {
      res.push(a);
      const b = out[i + 1];
      if (!b || !a.seq || !(b.seq > a.seq)) return;
      returnStops(a.seq, b.seq, idx).forEach((s, k) => {
        const own = out.find((x) => x.seq === s.seq);
        res.push({ key: own ? own.key : a.key, sub: own ? own.sub : a.sub, seq: s.seq, ret: { s, m: b.seq }, rid: `${a.seq}>${b.seq}:${k}` });
      });
    });
    return res;
  }
  const walkStopAt = (stops) => { const sub = walkSubs() ? walkPlay.sub : 0; return stops.findIndex((x) => x.key === walkPlay.key && x.sub === sub && (x.rid || null) === (walkPlay.rid || null)); };
  function goWalkStop(x) {
    if (x.alt) {  // another call of a described function: show its own code line
      walkPlay.key = x.key; walkPlay.sub = x.sub; walkPlay.rid = x.rid;
      markWalkItem(false);
      if (codeOpen() && side.reqId === walkPlay.reqId && sideIdx()) goStep(x.alt.seq, true);
      walkPlay.left = 1000;
      paintWalkCount();
      return;
    }
    if (x.ret) {
      walkPlay.key = x.key; walkPlay.sub = x.sub; walkPlay.rid = x.rid;
      markWalkItem(false);
      if (codeOpen() && side.reqId === walkPlay.reqId && sideIdx()) {
        const n = x.ret.m - 1, list = returnStops(n);
        const k = list.findIndex((s) => s.node === x.ret.s.node && s.line === x.ret.s.line);
        goRetStop(x.ret.s, { after: n, k: k < 0 ? -1 : k, from: x.ret.s.from });
      }
      walkPlay.left = 1000;
      paintWalkCount();
      return;
    }
    walkPlay.rid = null;
    if (x.key === walkPlay.key) goWalkSub(x.sub); else goWalkKey(x.key, x.sub);
  }
  function nextWalk() {
    const stops = walkStops(), i = walkStopAt(stops);
    if (i < 0 || i + 1 >= stops.length) { walkPlay.playing = false; walkPlay.left = 0; stopWalkTicker(); paintWalkBar(); paintWalkCount(); toast("End of the walkthrough."); return; }
    goWalkStop(stops[i + 1]);
    paintWalkBar();
  }
  // Up / down arrows: pause and move one line; play (space) carries on from there.
  // over (Ctrl+↑ / ↓): skip what runs inside the calls made from this line, and the stop on the way back to it.
  function stepWalk(delta, over) {
    const d = state.detail;
    if (!walkPlay || walkPlay.reqId !== d.id) return;
    const stops = walkStops(), i = walkStopAt(stops);
    let j = Math.max(0, Math.min(stops.length - 1, (i < 0 ? 0 : i) + delta));
    const idx = traceIndex(d), here = stops[i];
    const nodeOf = (x) => x.ret ? x.ret.s.node : idx.steps[x.seq]?.node;
    const cur = here && nodeOf(here);
    if (over && cur && codeOpen()) {
      // skip calls made from this line and loops (see overTarget); return stops only going forward from
      // a line other than the one they return to
      const at = (k) => { const x = stops[k], st = x.ret ? x.ret.s : idx.steps[x.seq]; return { node: st?.node, line: st?.line, ret: !!x.ret, seq: x.seq }; };
      j = overTarget(stops.length, i, delta, at, (x) => x.ret && (delta < 0 || x.seq === here.seq), idx, d.id);
    }
    walkPlay.playing = false;
    stopWalkTicker();
    if (j !== i) goWalkStop(stops[j]);
    paintWalkBar(); paintWalkCount();
  }
  // Seconds left on the current line, shown on the line itself.
  function paintWalkCount() {
    document.querySelectorAll("#tab-body .walk-count").forEach((x) => x.closest(".walk-item")?.dataset.walk !== walkPlay?.key && x.remove());
    const el = walkCurEl();
    if (!el) return;
    let c = el.querySelector(".walk-count");
    if (!c) { c = document.createElement("span"); c.className = "walk-count"; (el.querySelector(".walk-text") || el).appendChild(c); }
    const secs = Math.max(0, Math.ceil(walkPlay.left / walkRate() / 1000));
    const subs = walkPlay.rid?.startsWith("dup:") ? null : walkSubs(), part = subs ? `${Math.min(walkPlay.sub, subs.length - 1) + 1}/${subs.length} · ` : "";
    const back = !walkPlay.rid ? "" : walkPlay.rid.startsWith("dup:") ? "again · " : "back · ";
    c.textContent = walkPlay.playing ? `${back}${part}${secs}s` : walkPlay.left > 0 ? `${back}${part}${secs}s · paused` : (back + part).replace(/ · $/, "");
    c.classList.toggle("paused", !walkPlay.playing);
    c.classList.toggle("boost", walkPlay.playing && walkBoost);
    c.title = (subs ? `Code line ${Math.min(walkPlay.sub, subs.length - 1) + 1} of ${subs.length} for this walkthrough line. ` : "") + (walkPlay.playing ? `Moves on in ${secs}s` : "Paused");
  }
  function changeWalkSpeed(delta) {
    const v = Math.max(0.5, Math.min(3, Math.round((walkSpeed + delta) * 4) / 4));
    setWalkSpeed(v);
    const sp = $("#walk-speed"); if (sp) sp.value = v;
    toast(`Speed ${v}×`);
  }

  // Keys on the walkthrough: space plays / pauses (hold it to read 1.5× faster), Shift+< / > change the
  // speed by 0.25, ↑ / ↓ pause and move one line, Ctrl+↑ / ↓ move one line without going into calls.
  let spaceDown = 0, spaceHold = 0;
  const typing = (e) => e.target.closest?.("input:not([type=range]), textarea, select, [contenteditable], [role=separator]");
  document.addEventListener("keydown", (e) => {
    const d = state.detail;
    const arrow = e.key === "ArrowDown" || e.key === "ArrowUp";  // Ctrl+↑ / ↓ step over calls
    if (state.tab !== "walk" || !d || !$("#walk-bar") || (typing(e) && !(arrow && arrowFromAsk(e))) || ((e.ctrlKey || e.metaKey) && !arrow) || e.altKey) return;
    if (e.key === " " || e.code === "Space") {
      e.preventDefault(); e.stopPropagation();
      if (e.repeat || spaceDown) return;
      spaceDown = performance.now();
      // Held for a moment: speed up while held (starting playback if it was paused).
      spaceHold = setTimeout(() => {
        spaceHold = 0;
        if (!walkPlay || walkPlay.reqId !== d.id) { const first = walkItems()[0]; if (first) playWalkFrom(d, first.dataset.walk); }
        else if (!walkPlay.playing) toggleWalkPlay(d);
        walkBoost = true; paintWalkCount(); paintWalkBar();
      }, 350);
      return;
    }
    if (e.shiftKey && (e.key === ">" || e.key === "<" || e.code === "Period" || e.code === "Comma")) {
      e.preventDefault();
      changeWalkSpeed(e.key === ">" || e.code === "Period" ? 0.25 : -0.25);
      return;
    }
    if ((e.key === "ArrowDown" || e.key === "ArrowUp") && walkPlay && walkPlay.reqId === d.id && !e.shiftKey) {
      e.preventDefault();
      stepWalk(e.key === "ArrowDown" ? 1 : -1, e.ctrlKey || e.metaKey);  // Ctrl: step over calls
    }
  }, true);
  document.addEventListener("keyup", (e) => {
    if (!(e.key === " " || e.code === "Space") || !spaceDown) return;
    e.preventDefault(); e.stopPropagation();
    spaceDown = 0;
    if (spaceHold) { clearTimeout(spaceHold); spaceHold = 0; if (state.detail && state.tab === "walk") toggleWalkPlay(state.detail); return; }
    walkBoost = false;
    if (walkPlay) { paintWalkCount(); paintWalkBar(); }
  }, true);
  addEventListener("blur", () => { if (spaceHold) clearTimeout(spaceHold); spaceHold = 0; spaceDown = 0; walkBoost = false; });

  // Highlight the current line, open the functions it is in, scroll to it, and (sync) move the code panel there.
  function markWalkItem(sync) {
    const el = document.querySelector(`#tab-body .walk-item[data-walk="${walkPlay.key}"]`);
    document.querySelectorAll("#tab-body .walk-item.playing").forEach((x) => x !== el && x.classList.remove("playing"));
    if (!el) return;
    el.classList.add("playing");
    for (let sec = el.closest(".walk-sec"); sec; sec = sec.parentElement.closest(".walk-sec")) {
      if (!sec.classList.contains("folded")) continue;
      sec.classList.remove("folded");
      state.walkFold[walkPlay.reqId]?.delete(+sec.dataset.si);
      const t = sec.querySelector(":scope > .walk-head .walk-toggle");
      if (t) { t.textContent = "−"; t.title = "Collapse"; t.setAttribute("aria-expanded", "true"); }
    }
    scrollWalkTo(el);
    if (sync) syncWalkToCode();
  }
  // Centre a walkthrough line in the part of the pane below the tabs and the play bar. Only the pane
  // scrolls (scrollIntoView would also scroll the page around it).
  function scrollWalkTo(el) {
    const pane = $("#detail"), bar = $("#walk-bar");
    if (!pane) return;
    const p = pane.getBoundingClientRect(), r = el.getBoundingClientRect();
    const top = p.top + pane.clientTop + tabsH() + (bar ? bar.offsetHeight : 0), bottom = p.top + pane.clientTop + pane.clientHeight;
    let want = pane.scrollTop + (r.top + r.height / 2) - (top + bottom) / 2;
    // While the bar is stuck, don't scroll back up past the point where it sticks: a line near the top of
    // the walkthrough is just highlighted where it is, and the bar stays in place.
    const walk = $("#tab-body .walk");
    if (bar?.classList.contains("stuck") && walk) {
      const natural = walk.getBoundingClientRect().top - bar.offsetHeight - parseFloat(getComputedStyle(bar).marginBottom || 0);
      const stickAt = pane.scrollTop + natural - (p.top + pane.clientTop + tabsH());
      want = Math.max(want, Math.ceil(stickAt));
    }
    pane.scrollTo({ top: Math.max(0, want), behavior: reduceMotion.matches ? "auto" : "smooth" });
  }
  // The step each walkthrough line ran as, worked out once per walkthrough: within a function, each line
  // takes the first time it ran after the line before it.
  function walkPlan(d) {
    const w = state.walk[d.id]?.walkthrough;
    if (!w) return { steps: new Map() };
    if (w._plan) return w._plan;
    const nodes = new Map(walkNodes(d.calls));
    const steps = new Map();
    (w.sections || []).forEach((sec, si) => {
      const node = nodes.get(sec.node), ns = node?.seq || [];
      const items = sec.items || [];
      let after = 0;
      items.forEach((it, ii) => {
        const key = si + ":" + ii;
        let k = ns.findIndex(([l, q]) => l === it.line && q > after);
        if (k < 0) k = ns.findIndex(([l]) => l === it.line);
        let st = { node, line: it.line, seq: null, ks: [] };
        if (k >= 0) {
          // The steps this line covers: up to the next walkthrough line of the same function, so a statement
          // spread over several lines (Python runs 606, 607, 606) counts as one.
          const later = new Set(items.slice(ii + 1).map((x) => x.line).filter((l) => l !== it.line));
          const ks = [k];
          for (let j = k + 1; j < ns.length && ks.length < 60; j++) {
            if (later.has(ns[j][0]) && ns[j + 1]?.[0] !== it.line) break;  // 606 → 607 → 606 is still line 606
            ks.push(j);
          }
          after = ns[ks[ks.length - 1]][1];
          st = { node, line: it.line, seq: ns[k][1], ks };
        }
        steps.set(key, st);
      });
    });
    const plan = { steps };
    Object.defineProperty(w, "_plan", { value: plan, enumerable: false });  // kept out of JSON
    return plan;
  }
  const walkStep = (d, key) => walkPlan(d).steps.get(key) || null;
  function walkNodes(root) {
    const out = [];
    (function walk(n) { for (const c of n.children || []) { out.push([c.id, c]); walk(c); } })(root || { children: [] });
    return out;
  }
  function syncWalkToCode() {
    const d = state.detail;
    const st = walkStep(d, walkPlay.key), force = walkForceOpen;
    walkForceOpen = false;
    if (!st || !(st.line > 0) || (!codeOpen() && !force)) return;
    // the code line being played: one of the walkthrough line's steps, or the whole line when it has one
    let seq = st.seq, line = st.line, ks = st.ks;
    if (st.seq != null && st.ks.length > 1) {
      const k = st.ks[Math.min(walkPlay.sub || 0, st.ks.length - 1)];
      [line, seq] = st.node.seq[k]; ks = [k];
    }
    side.stepVals = seq != null ? { reqId: d.id, seq, ks } : null;  // kept while the values column is closed too
    if (seq != null && side.reqId === d.id && !side.part && sideIdx() && codeOpen()) goStep(seq, true);  // the playing line sits in the middle of the code
    else openSide(d.id, st.node.file, line, seq != null ? { seq, node: st.node } : {});
    if (side.valsOpen) renderVals();
  }

  async function runWalk(d) {
    const prev = state.walk[d.id] || {};
    state.walk[d.id] = { ...prev, generating: true, error: null };
    if (state.tab === "walk") renderWalk($("#tab-body"));
    let r;
    try { r = await api(`/api/requests/${d.id}/walkthrough`, { method: "POST" }); }
    catch (e) { r = { ...prev, generating: false, error: e.message }; }
    state.walk[d.id] = r;
    if (state.tab === "walk" && state.detail?.id === d.id) renderWalk($("#tab-body"));
  }

  // ---------------------------------------------------------------- ask Claude about a walkthrough line
  // A Claude icon on each walkthrough line opens a chat at the bottom of the request details. Your message
  // goes to Claude Code with the line, its explanation, the function's source, the recorded values and SQL;
  // one answer per question, kept with the request.
  const ICON_CLAUDE = '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><g stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M8 1.6v4.2M8 10.2v4.2M1.6 8h4.2M10.2 8h4.2M3.5 3.5l3 3M9.5 9.5l3 3M12.5 3.5l-3 3M6.5 9.5l-3 3"/></g></svg>';
  $("#ask-logo").innerHTML = ICON_CLAUDE;

  function askIcon(si, ii, count) {
    return `<span class="fref"><button type="button" class="fref-btn ask-btn${count ? " has-asks" : ""}" data-ask="${si}:${ii}" title="${count ? `Ask Claude about this line (${count} earlier question${count === 1 ? "" : "s"})` : "Ask Claude about this line"}" aria-label="Ask Claude about this line">${ICON_CLAUDE}</button></span>`;
  }

  function askCounts(reqId) {
    const m = new Map();
    const st = state.asks[reqId];
    for (const a of (st && st.asks) || []) m.set(a.node + ":" + a.line, (m.get(a.node + ":" + a.line) || 0) + 1);
    return m;
  }

  async function loadAsks(reqId) {
    try { state.asks[reqId] = await api(`/api/requests/${reqId}/ask`); }
    catch { state.asks[reqId] = { asks: [], pending: [] }; return; }
    refreshAskViews(reqId);
  }

  function refreshAskViews(reqId) {
    if (state.tab === "walk" && state.detail?.id === reqId) {
      const body = $("#tab-body"), top = $("#detail").scrollTop;
      body.innerHTML = walkHTML(state.detail, state.walk[reqId] || {});
      $("#detail").scrollTop = top;
      markAsking();
    }
    if (ask.reqId === reqId && ask.mode === "line" && !$("#ask").classList.contains("hidden")) renderAsk();
  }

  const ask = { reqId: null, node: null, line: null, fn: "", file: "", text: "", key: null, mode: "req", drafts: {} };
  $("#ask-tab").innerHTML = ICON_CLAUDE + " Claude";
  // The code panel starts under the top bar, whatever height it wraps to.
  new ResizeObserver(() => document.body.style.setProperty("--top-h", $(".topbar").offsetHeight + "px")).observe($(".topbar"));

  function openAsk(d, key) {
    const [si, ii] = key.split(":").map(Number);
    const sec = state.walk[d.id]?.walkthrough?.sections?.[si];
    const it = sec?.items?.[ii];
    if (!it) return;
    let node = null;
    (function find(n) { for (const c of n.children || []) { if (c.id === sec.node) node = c; else find(c); } })(d.calls || {});
    Object.assign(ask, { reqId: d.id, node: sec.node, line: it.line, text: it.text, src: "", key, fn: node?.fn || "", file: node?.file || "" });
    showAsk("line");
  }

  // From the Claude icon on a code viewer line: find the recorded call the line belongs to, then open the
  // same "This line" tab as a walkthrough line (answers are kept per call and line, so both share them).
  async function askAboutCodeLine(reqId, file, line, seq, src) {
    const d = state.detail && state.detail.id === reqId ? state.detail : null;
    if (!d) { toast("Open this request first to ask Claude about its lines."); return; }
    let r;
    try { r = await api(`/api/requests/${reqId}/ask/node?` + qs({ file, line, ...(seq != null ? { seq } : {}) })); }
    catch (e) { toast("Couldn't look up this line: " + e.message, true); return; }
    if (!r.node) { toast("Nothing around this line ran in this request, so Claude has no recorded values to go on."); return; }
    let text = "";
    for (const sec of state.walk[d.id]?.walkthrough?.sections || []) {
      if (sec.node !== r.node) continue;
      const it = (sec.items || []).find((x) => x.line === line);
      if (it) { text = it.text; break; }
    }
    Object.assign(ask, { reqId: d.id, node: r.node, line, text, src, key: "code:" + r.node + ":" + line, fn: r.fn, file: r.file });
    if (!state.asks[d.id]) loadAsks(d.id);
    showAsk("line");
    return true;
  }

  // Right Shift + ,: the "This line" tab for the line you're on (the current step's, or the ghost's in ghost
  // mode), when the code viewer shows it for this request; otherwise (or if that line never ran) the whole
  // request tab, as the bottom Claude tab does.
  async function askAboutCurrentLine() {
    const d = state.detail, t = blameTarget();
    const row = t && side.reqId === d.id && document.getElementById("src-" + t.line);
    const src = row?.querySelector(".code")?.textContent.trim();
    if (src && await askAboutCodeLine(d.id, t.file, t.line, side.seq ?? null, src)) return;
    if (state.detail === d && $("#ask").classList.contains("hidden")) openChat(d);
  }

  // The bottom Claude tab: chat about the whole request.
  function openChat(d) {
    if (ask.reqId !== d.id) Object.assign(ask, { reqId: d.id, key: null, node: null, line: null });
    showAsk("req");
    if (!state.chats[d.id]) loadChat(d.id);
  }

  function showAsk(mode) {
    saveDraft();
    ask.mode = mode;
    $("#ask").classList.remove("hidden");
    placeAsk();
    renderAsk();
    markAsking();
    $("#ask-input").value = ask.drafts[draftKey()] || "";
    fitInput();
    $("#ask-input").focus();
  }

  const draftKey = () => ask.mode === "req" ? "req:" + ask.reqId : "line:" + ask.reqId + ":" + ask.key;
  const saveDraft = () => { if (!$("#ask").classList.contains("hidden")) ask.drafts[draftKey()] = $("#ask-input").value; };

  function closeAsk() {
    saveDraft();
    $("#ask").classList.add("hidden");
    markAsking();
    placeAsk();
  }

  function markAsking() {
    document.querySelectorAll(".walk-item.asking").forEach((el) => el.classList.remove("asking"));
    if (ask.key && ask.mode === "line" && !$("#ask").classList.contains("hidden") && ask.reqId === state.detail?.id) document.querySelector(`.walk-item[data-walk="${ask.key}"]`)?.classList.add("asking");
  }

  async function loadChat(reqId, chat) {
    let r;
    try { r = await api(`/api/requests/${reqId}/chat` + (chat ? "?chat=" + chat : "")); }
    catch (e) { r = { chat: chat || 1, messages: [], error: e.message }; }
    if (state.chats[reqId]?.pending) return;  // a message was sent meanwhile; its answer brings the chat
    state.chats[reqId] = r;
    if (ask.reqId === reqId && ask.mode === "req") renderAsk();
  }


  function renderChat() {
    const st = state.chats[ask.reqId];
    const d = state.detail && state.detail.id === ask.reqId ? state.detail : null;
    $("#ask-where").textContent = d ? `${d.request.method} ${d.request.path}` : "";
    $("#ask-where").title = $("#ask-where").textContent;
    if (!st) { $("#ask-body").innerHTML = '<div class="spinner">Loading…</div>'; return; }
    const intro = `<div class="ask-ctx">Ask anything about this request: why it's slow, what a value was, where a check failed, how to change something.
        <div class="ask-ctx-note">Pick below what Claude gets from the recording; the choice is fixed once the conversation starts (New chat to change it). Claude remembers this conversation for follow-ups, and it's saved with the request. If the recording isn't enough to answer, Claude looks through the project's code itself (read-only, slower). Counts toward your plan's usage: the more you send, the more it uses.</div></div>`;
    renderParts(st);
    $("#ask-body").innerHTML = intro + (st.messages || []).map((m) => m.role === "user"
        ? `<div class="ask-q">${esc(m.text)}</div>`
        : `<div class="ask-a from-claude">${mdBlock(m.text)}<div class="ask-meta">Claude Code (${esc(modelName(m.model))}) · ${new Date(m.created * 1000).toLocaleString()}${searchedTag(m)}</div></div>`).join("") +
      (st.pending ? `<div class="ask-q">${esc(st.pending)}</div><div class="spinner" style="padding:2px 0">${STAGE_TEXT[st.stage] || "Claude is reading the whole request…"}</div>` : "") +
      (st.error ? `<div class="error-box">${esc(st.error)}</div>` : "");
    $("#ask-send").disabled = !!st.pending;
    $("#ask-new").disabled = !!st.pending || !(st.messages || []).length;
    const body = $("#ask-body");
    body.scrollTop = body.scrollHeight;
  }

  // Show the exact text one chat part sends to Claude, read-only, in the code panel.
  async function openPartText(reqId, key) {
    side.part = key;
    if (side.reqId !== reqId) Object.assign(side, { reqId, file: null, line: 1, seq: null, node: null, history: [] });
    if (state.detail && state.detail.id === reqId) side.trace = state.detail;
    $("#side").classList.add("showing-part");
    showSide();
    const body = $("#side-body");
    $("#side-file").textContent = "Sent to Claude";
    $("#side-file").title = "";
    $("#side-step").innerHTML = "";
    $("#side-vsc").disabled = true;
    paintCommentsBtn();
    syncSqlPanel();
    paintStack();
    $("#side-prev").disabled = $("#side-next").disabled = !(sideIdx()?.total);
    $("#side-note").textContent = "";
    body.dataset.key = "part:" + reqId + "|" + key;
    body.innerHTML = '<div class="spinner" style="padding:16px">Loading…</div>';
    renderParts(state.chats[ask.reqId]);
    let r;
    try { r = await api(`/api/requests/${reqId}/chat/part?` + qs({ key })); }
    catch (e) { if (side.part === key) body.innerHTML = `<div class="error-box" style="margin:12px">${esc(e.message)}</div>`; return; }
    if (side.part !== key || body.dataset.key !== "part:" + reqId + "|" + key) return;
    clearMatches();
    $("#side-file").textContent = `Sent to Claude · ${r.label}`;
    $("#side-file").title = `The text “${r.label}” adds to the whole-request chat`;
    $("#side-note").innerHTML = `This is exactly what <b>${esc(r.label)}</b> sends to Claude (${fmtSize(r.text.length)}). Prev/Next or any file link goes back to the code.`;
    const lines = (r.text || "(nothing)").split("\n");
    body.innerHTML = `<div class="src part-text" style="--seq-w:0px;--ln-w:calc(${String(lines.length).length}ch + 14px)">${lines.map((t, i) =>
      `<div class="src-line" id="src-${i + 1}"><span class="ln">${i + 1}</span><span class="seq-cell"></span><span class="code">${esc(t) || " "}</span></div>`).join("")}</div>`;
    body.scrollTop = 0;
  }

  // ---- what to send: one chip per part of the recording, chosen per conversation (remembered for the next one)
  const ALL_PARTS = ["request", "functions", "timeline", "values", "sql", "api_summary", "walkthrough"];
  function pickedParts() {
    try { const v = JSON.parse(localStorage.getItem("tracer.chatParts")); if (Array.isArray(v)) return v; } catch {}
    return ALL_PARTS.slice();
  }
  const fmtSize = (n) => n < 1024 ? `${n} B` : `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`;
  function renderParts(st) {
    const box = $("#ask-parts");
    box.classList.toggle("hidden", ask.mode !== "req");
    if (!st || !st.parts) { box.innerHTML = ""; return; }
    const locked = !!((st.messages || []).length || st.pending);
    const sel = new Set(locked && Array.isArray(st.chosen) ? st.chosen : pickedParts());
    const total = st.parts.filter((p) => sel.has(p.key)).reduce((a, p) => a + p.size, 0);
    box.innerHTML = `<span class="ask-parts-label">${locked ? "Sent with this chat:" : "Send:"}</span>` + st.parts.map((p) => {
      const none = !p.size, on = sel.has(p.key) && !none;
      return `<span class="part-item${on ? " on" : ""}${none ? " none" : ""}"><button type="button" class="part-chip${on ? " on" : ""}" data-part="${p.key}" aria-pressed="${on}" ${none || locked ? "disabled" : ""}
        title="${esc(p.desc)}${none ? " (nothing recorded for this request)" : ` · about ${fmtSize(p.size)}`}${locked ? " · fixed for this chat; New chat to change" : ""}">${on ? "✓ " : ""}${esc(p.label)}${none ? "" : ` <span class="part-size">${fmtSize(p.size)}</span>`}</button>${none ? "" : `<button type="button" class="part-view${side.part === p.key && side.reqId === ask.reqId ? " current" : ""}" data-view="${p.key}" title="See exactly what this sends to Claude (opens in the code panel)" aria-label="See what ${esc(p.label)} sends">${ICONS.eye}</button>`}</span>`;
    }).join("") + `<span class="ask-parts-total">${fmtSize(total)}</span>`;
  }
  $("#ask-parts").addEventListener("click", (e) => {
    const v = e.target.closest("[data-view]");
    if (v) { openPartText(ask.reqId, v.dataset.view); return; }
    const b = e.target.closest("[data-part]");
    if (!b || b.disabled) return;
    const sel = new Set(pickedParts());
    sel.has(b.dataset.part) ? sel.delete(b.dataset.part) : sel.add(b.dataset.part);
    localStorage.setItem("tracer.chatParts", JSON.stringify(ALL_PARTS.filter((k) => sel.has(k))));
    renderParts(state.chats[ask.reqId]);
  });

  // While an answer is on its way, ask the collector every 2 s what it's doing, so the panel can say when
  // Claude has gone to look through the project (the second step, after the recording wasn't enough).
  function watchStage(url, apply) {
    let live = true;
    (async () => {
      while (live) {
        await new Promise((r) => setTimeout(r, 2000));
        if (!live) break;
        try { if (apply(await api(url))) renderAsk(); } catch { /* the answer's own request reports errors */ }
      }
    })();
    return () => { live = false; };
  }
  const STAGE_TEXT = { project: "Not enough in the recording: Claude is looking through the project…" };
  const searchedTag = (m) => m.searched ? ' · <span class="ask-searched" title="The recording wasn\'t enough, so Claude looked this up in the project\'s code (read-only)">searched the project</span>' : "";

  async function sendChat() {
    const reqId = ask.reqId;
    const message = $("#ask-input").value.trim();
    const st = state.chats[reqId] = state.chats[reqId] || { chat: null, messages: [] };
    if (!message || st.pending) return;
    st.pending = message;
    st.error = null;
    $("#ask-input").value = "";
    ask.drafts["req:" + reqId] = "";
    renderAsk();
    let r;
    const stop = watchStage(`/api/requests/${reqId}/chat?` + qs({ chat: st.chat || 1, stage: 1 }), (x) => {  // no chat yet: the first
      if (state.chats[reqId] !== st || st.stage === x.stage) return false;
      st.stage = x.stage; return ask.reqId === reqId && ask.mode === "req";
    });
    try {
      r = await api(`/api/requests/${reqId}/chat`, { method: "POST", headers: { "Content-Type": "application/json", "X-Tracer": "1" },
        body: JSON.stringify({ chat: st.chat, message, parts: Array.isArray(st.chosen) ? st.chosen : pickedParts() }) });
    } catch (e) { r = { ...st, error: e.message }; }
    stop();
    if (r.error) {
      r.pending = null;
      // Put the message back so it isn't lost.
      if (ask.reqId === reqId && ask.mode === "req" && !$("#ask-input").value) $("#ask-input").value = message;
    }
    state.chats[reqId] = r;
    if (ask.reqId === reqId && ask.mode === "req") renderAsk();
  }

  $("#ask-new").onclick = () => {
    const st = state.chats[ask.reqId];
    if (!st || st.pending) return;
    state.chats[ask.reqId] = { chat: (st.chat || 1) + 1, messages: [], parts: st.parts, chosen: null };
    renderAsk();
    $("#ask-input").focus();
  };
  $("#ask-tab").onclick = () => state.detail && openChat(state.detail);
  document.querySelectorAll(".ask-tabbtn").forEach((b) => b.addEventListener("click", () => {
    if (b.dataset.mode === ask.mode) return;
    if (b.dataset.mode === "req" && state.detail) openChat(state.detail); else showAsk(b.dataset.mode);
  }));

  // Sit over the bottom of the request details only, whatever the list and code panel widths are.
  // The chat sits below the request details in the same column, so the details shrink to make room.
  function placeAsk() {
    const tab = $("#ask-tab");
    tab.classList.toggle("hidden", !$("#ask").classList.contains("hidden") || state.view !== "requests" || !state.detail);
    // Sits on the bottom edge of the screen, centered under the request details.
    const r = $(".detail-col").getBoundingClientRect();
    tab.style.left = r.left + r.width / 2 + "px";
  }
  new ResizeObserver(placeAsk).observe($(".detail-col"));

  // Block Markdown for answers: paragraphs, "- " bullets and ``` code blocks; inline parts go through md().
  function mdBlock(text) {
    return String(text || "").split(/```[\w-]*\n?([\s\S]*?)```/g).map((part, i) => {
      if (i % 2) return `<pre>${esc(part.replace(/\n$/, ""))}</pre>`;
      return part.split(/\n\s*\n/).map((para) => {
        const lines = para.split("\n").filter((l) => l.trim());
        if (!lines.length) return "";
        if (lines.every((l) => /^\s*[-*] /.test(l))) return `<ul>${lines.map((l) => `<li>${md(l.replace(/^\s*[-*] /, ""))}</li>`).join("")}</ul>`;
        return `<p>${lines.map(md).join("<br>")}</p>`;
      }).join("");
    }).join("");
  }

  function renderAsk() {
    $("#ask-tab-line").classList.toggle("hidden", !ask.key);
    $("#ask-tab-req").classList.toggle("active", ask.mode === "req");
    $("#ask-tab-line").classList.toggle("active", ask.mode === "line");
    $("#ask-new").classList.toggle("hidden", ask.mode !== "req");
    $("#ask-input").placeholder = ask.mode === "req"
      ? `Ask anything about this request… (${SEND_KEYS} to send)`
      : `Ask about this line… (${SEND_KEYS} to send; send it empty for a deeper explanation)`;
    fitInput();
    if (ask.mode === "req") { renderChat(); return; }
    $("#ask-parts").classList.add("hidden");
    const st = state.asks[ask.reqId] || { asks: [], pending: [] };
    const mine = (st.asks || []).filter((a) => a.node === ask.node && a.line === ask.line);
    const pending = (st.pending || []).find((p) => p.node === ask.node && p.line === ask.line);
    $("#ask-where").textContent = `${ask.fn}  ·  ${ask.file}:${ask.line}`;
    $("#ask-where").title = `${ask.fn} · ${ask.file}:${ask.line}`;
    const qHTML = (q) => q ? `<div class="ask-q">${esc(q)}</div>` : '<div class="ask-q empty">Explain this line in more detail.</div>';
    $("#ask-body").innerHTML = `<div class="ask-ctx"><span class="walk-line">L${ask.line}</span>${ask.text ? md(ask.text) : `<code>${esc(ask.src || "")}</code>`}
        <div class="ask-ctx-note">Claude also gets this function's source, the real values its variables had, its SQL, the class it's in, where the names on the line are defined, the calls that led here (the lines around each call) and the request/response; if that isn't enough, it looks through the project's code itself (read-only, slower). One answer per question; it counts toward your plan's usage.</div></div>` +
      mine.map((a) => `${qHTML(a.question)}<div class="ask-a">${mdBlock(a.answer)}<div class="ask-meta">Claude Code (${esc(modelName(a.model))}) · ${new Date(a.created * 1000).toLocaleString()}${searchedTag(a)}</div></div>`).join("") +
      (pending ? `${qHTML(pending.question)}<div class="spinner" style="padding:2px 0">${STAGE_TEXT[pending.stage] || "Claude is reading the code and values…"}</div>` : "") +
      (st.error && st.errorKey === ask.node + ":" + ask.line ? `<div class="error-box">${esc(st.error)}</div>` : "");
    $("#ask-send").disabled = !!pending;
    const body = $("#ask-body");
    body.scrollTop = body.scrollHeight;
  }

  async function sendAsk() {
    if (ask.mode === "req") { sendChat(); return; }
    if (!ask.key) return;
    const { reqId, node, line, text } = ask;
    const question = $("#ask-input").value.trim();
    const st = state.asks[reqId] = state.asks[reqId] || { asks: [], pending: [] };
    if ((st.pending || []).some((p) => p.node === node && p.line === line)) return;
    st.pending = [...(st.pending || []), { node, line, question }];
    st.error = null;
    $("#ask-input").value = "";
    renderAsk();
    let r;
    const stop = watchStage(`/api/requests/${reqId}/ask`, (x) => {
      const mine = (state.asks[reqId]?.pending || []).find((p) => p.node === node && p.line === line);
      const now = (x.pending || []).find((p) => p.node === node && p.line === line);
      if (!mine || !now || mine.stage === now.stage) return false;
      mine.stage = now.stage; return ask.reqId === reqId && ask.mode === "line" && ask.node === node && ask.line === line;
    });
    try {
      r = await api(`/api/requests/${reqId}/ask`, { method: "POST", headers: { "Content-Type": "application/json", "X-Tracer": "1" },
        body: JSON.stringify({ node, line, explanation: text, question }) });
    } catch (e) { r = { ...st, pending: (st.pending || []).filter((p) => !(p.node === node && p.line === line)), error: e.message }; }
    stop();
    if (r.error) r.errorKey = node + ":" + line;
    state.asks[reqId] = r;
    refreshAskViews(reqId);
  }

  $("#ask-form").addEventListener("submit", (e) => { e.preventDefault(); sendAsk(); });
  // The text box grows with its lines, up to 8, then scrolls.
  const SEND_KEYS = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘+Enter" : "Ctrl+Enter";
  $("#ask-send").title = `Send (${SEND_KEYS})`;
  function fitInput() {
    const t = $("#ask-input");
    const cs = getComputedStyle(t), line = parseFloat(cs.lineHeight) || 20;
    const pad = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
    t.style.height = "auto";
    const max = line * 8 + pad;
    t.style.height = Math.min(t.scrollHeight, max) + "px";
    t.style.overflowY = t.scrollHeight > max ? "auto" : "hidden";
  }
  $("#ask-input").addEventListener("input", fitInput);
  $("#ask-input").addEventListener("keydown", (e) => {
    // Enter adds a line; Ctrl+Enter (⌘+Enter on a Mac) sends.
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.isComposing) { e.preventDefault(); sendAsk(); }
  });
  $("#ask-close").onclick = closeAsk;
  addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !$("#ask").classList.contains("hidden") && ($("#ask").contains(document.activeElement) || $("#side").classList.contains("hidden"))) {
      closeAsk(); e.stopPropagation();
    }
  }, true);
  (() => {
    const grip = $("#ask-grip");
    const saved = +localStorage.getItem("tracer.askH");
    if (saved) document.body.style.setProperty("--ask-h", saved + "px");
    const setH = (h) => {
      h = Math.round(Math.max(160, Math.min($(".detail-col").clientHeight - 120, h)));
      document.body.style.setProperty("--ask-h", h + "px");
      localStorage.setItem("tracer.askH", String(h));
      placeAsk();
    };
    let drag = false;
    grip.addEventListener("pointerdown", (e) => { drag = true; grip.setPointerCapture(e.pointerId); document.body.classList.add("ask-resizing"); e.preventDefault(); });
    grip.addEventListener("pointermove", (e) => { if (drag) setH($(".detail-col").getBoundingClientRect().bottom - e.clientY); });
    const end = () => { drag = false; document.body.classList.remove("ask-resizing"); };
    grip.addEventListener("pointerup", end);
    grip.addEventListener("pointercancel", end);
    grip.addEventListener("keydown", (e) => {
      const h = $("#ask").offsetHeight;
      if (e.key === "ArrowUp") { setH(h + 40); e.preventDefault(); }
      if (e.key === "ArrowDown") { setH(h - 40); e.preventDefault(); }
    });
  })();

  const WALK_ICONS = { pass: "✓", fail: "✗", error: "!", return: "↩", sql: "⛁", info: "•" };

  function walkHTML(d, st) {
    if (!d.calls) return '<div class="note">Call tracing was off for this request.</div>';
    if (!st.lines_recorded) {
      return `<div class="section"><h3>Line-by-line walkthrough</h3>
        <p class="muted" style="margin:0 0 8px">A walkthrough explains every line that ran in this request, with the real values: what was read, which checks passed or failed, what was queried and what was returned.</p>
        <div class="note">This request wasn't recorded line by line. Start the backend with <code>--lines</code>, then call the endpoint again:</div>
        <pre class="block" style="margin-top:8px">../endpoint-tracer/bin/tracer run --lines -- venv/bin/python manage.py runserver</pre>
        <p class="muted" style="font-size:12px;margin:8px 0 0">Recording every line slows requests down, so it's off by default.</p></div>`;
    }
    const err = st.error ? `<div class="error-box" style="margin-bottom:10px">${esc(st.error)}</div>` : "";
    const w = st.walkthrough;
    if (st.generating) return `<div class="section"><div class="spinner" style="padding:4px 0">Claude Code (${esc(modelName(st.model))}) is reading every line that ran… this can take a few minutes for big requests.</div></div>`;
    if (!w) {
      const login = st.cli_logged_in === false ? '<div class="note" style="margin-bottom:8px">Claude Code isn\'t signed in. Run <code>~/.local/bin/claude auth login</code> in a terminal first.</div>' : "";
      return `<div class="section"><h3>Line-by-line walkthrough <span class="chip ai">AI</span></h3>${err}${login}
        <p class="muted" style="margin:0 0 10px">Get every line that ran in this request explained in plain language, with the real values: what was read, which checks passed or failed, what was queried and what was returned.</p>
        <div class="toolbar" style="margin:0"><button id="walk-run" class="primary">Write walkthrough</button>
        <span class="muted" style="font-size:12px">Sends the source of the functions that ran, plus the recorded values and SQL, to Claude Code (${esc(modelName(st.model))}). Counts toward your plan's usage.</span></div></div>`;
    }
    // node id -> call info (function, file, depth)
    const info = {};
    (function index(n, depth) { for (const c of n.children || []) { info[c.id] = { fn: c.fn, file: c.file, line: c.line, depth }; index(c, depth + 1); } })(d.calls, 0);
    const asked = askCounts(d.id);
    // Nest each function right under the line that called it, like threaded comments, so reading top to bottom
    // follows the order the code ran: line 35 calls get_token, so get_token's lines come before line 39.
    const fold = state.walkFold[d.id] || (state.walkFold[d.id] = new Set());
    const nodes = new Map(walkNodes(d.calls)), parents = traceIndex(d).parents, plan = walkPlan(d);
    const secOf = new Map();
    (w.sections || []).forEach((sec, si) => { if (!secOf.has(sec.node)) secOf.set(sec.node, si); });
    const entries = (w.sections || []).map((sec, si) => ({ sec, si, n: info[sec.node] || { fn: "function", file: "", depth: 0 }, kids: [], at: new Map(), tail: [], order: 0 }));
    const root = { kids: [] };
    entries.forEach((e) => {
      // The nearest calling function that has its own section, and the call that leads here from it.
      let child = nodes.get(e.sec.node), p = child && parents.get(child.id);
      while (p && !(secOf.has(p.id) && secOf.get(p.id) !== e.si)) { child = p; p = parents.get(p.id); }
      e.order = child?.call_seq ?? nodes.get(e.sec.node)?.seq?.[0]?.[1] ?? 1e9;
      if (!p) { root.kids.push(e); return; }
      const pe = entries[secOf.get(p.id)], items = pe.sec.items || [], ns = p.seq || [];
      pe.kids.push(e);
      // The caller's walkthrough line that made this call: the one whose steps include the call, else the same line.
      let at = child.call_seq != null ? items.findIndex((_, ii) => (plan.steps.get(pe.si + ":" + ii)?.ks || []).some((j) => ns[j]?.[1] === child.call_seq)) : -1;
      if (at < 0) at = items.findIndex((it) => it.line === child.call_line);
      if (at < 0 && child.call_seq != null) {
        for (let ii = items.length - 1; ii >= 0; ii--) { const q = plan.steps.get(pe.si + ":" + ii)?.seq; if (q != null && q <= child.call_seq) { at = ii; break; } }
      }
      if (at < 0) pe.tail.push(e);
      else { if (!pe.at.has(at)) pe.at.set(at, []); pe.at.get(at).push(e); }
    });
    const byOrder = (x, y) => x.order - y.order || x.si - y.si;
    root.kids.sort(byOrder);
    entries.forEach((e) => { e.tail.sort(byOrder); for (const list of e.at.values()) list.sort(byOrder); });
    const countAll = (x) => x.kids.reduce((a, k) => a + 1 + countAll(k), 0);
    const renderSec = (e) => {
      const { sec, si, n, kids } = e;
      let items = "";
      (sec.items || []).forEach((it, ii) => {
        items += `<li class="walk-item ${esc(it.status)}" data-walk="${si}:${ii}">
          <span class="walk-icon" title="${esc(it.status)}">${WALK_ICONS[it.status] || "•"}</span>
          <span class="walk-line">L${it.line}</span>
          <span class="walk-text">${md(it.text)}${it.query >= 1 && d.queries[it.query - 1] ? ` <a href="#" data-q="${it.query - 1}" class="chip db">#${it.query}</a>` : ""}<span class="walk-ref"><button type="button" class="walk-play-here" data-play="${si}:${ii}" title="Play the walkthrough from this line" aria-label="Play from this line">${ICONS.play}</button>${it.line > 0 ? refIcons(n.file, it.line) + askIcon(si, ii, asked.get(sec.node + ":" + it.line)) : ""}</span></span>
        </li>`;
        const called = e.at.get(ii);
        if (called) items += `</ul>${called.map(renderSec).join("")}<ul class="walk-items">`;
      });
      items = `<ul class="walk-items">${items}</ul>`.replace(/<ul class="walk-items"><\/ul>/g, "");
      const inside = countAll({ kids });
      const folded = fold.has(si);
      const summary = `${(sec.items || []).length} line${(sec.items || []).length === 1 ? "" : "s"}${inside ? ` · ${inside} call${inside === 1 ? "" : "s"} inside` : ""}`;
      return `<div class="walk-sec${folded ? " folded" : ""}" data-si="${si}">
        <div class="walk-head"><button type="button" class="walk-toggle" data-fold="${si}" aria-expanded="${!folded}" title="${folded ? "Expand" : "Collapse"}">${folded ? "+" : "−"}</button><span class="fn">${esc(n.fn)}</span> <span class="muted mono" style="font-size:11.5px">${esc(n.file)}${n.line ? ":" + n.line : ""}</span> ${refIcons(n.file, n.line)}<span class="walk-folded-note">${summary}</span></div>
        <div class="walk-body"><button type="button" class="walk-thread" data-fold="${si}" title="Collapse ${esc(n.fn)}" aria-label="Collapse ${esc(n.fn)}"></button>
          <div class="walk-inner">${items}${e.tail.map(renderSec).join("")}</div></div></div>`;
    };
    const sections = root.kids.map(renderSec).join("");
    return `<div class="section"><h3>What happened <span class="chip ai">AI</span></h3>${err}
        <p class="api-sum-text" style="margin-bottom:6px">${md(w.outcome || "")}</p>
        <div class="ai-meta">Written by Claude Code (${esc(modelName(st.model))}) from the recorded execution. It can be wrong, so check the code for anything important.
          <button id="walk-run" class="ghost">Write again</button></div></div>
      <div class="legend walk-legend"><span>✓ passed</span><span>✗ failed / stopped</span><span>! exception</span><span>⛁ query</span><span>↩ return</span></div>
      ${walkBarHTML(d)}
      <div class="walk">${sections}</div>`;
  }

  // ---------------------------------------------------------------- http
  function renderHTTP(body) {
    const d = state.detail, req = d.request, resp = d.response || {};
    const headers = Object.entries(req.headers || {}).map(([k, v]) => `<dt>${esc(k)}</dt><dd class="mono">${esc(v)}</dd>`).join("");
    body.innerHTML = `
      <div class="section"><h3>Request headers</h3><dl class="kv">${headers}</dl></div>
      <div class="section"><h3>Request body</h3>${req.body ? `<pre class="block">${esc(req.body)}</pre>` : '<span class="muted">empty</span>'}</div>
      <div class="section"><h3>Response <span class="status-code ${statusClass(resp.status)}">${resp.status ?? ""}</span> <span class="muted">${esc(resp.content_type || "")}${resp.size != null ? " · " + resp.size.toLocaleString() + " bytes" : ""}</span></h3>
        ${resp.body ? `<pre class="block">${esc(resp.body)}</pre>` : '<span class="muted">not captured (empty, binary or streaming)</span>'}</div>
      <p class="muted" style="font-size:12px">Authorization and cookie headers, and fields named like password, token, secret or otp, are masked before they are stored.</p>`;
  }

  // ---------------------------------------------------------------- endpoints view
  async function loadEndpoints() {
    state.endpoints = await api("/api/endpoints?" + qs({ app: state.app })).catch(() => []);
    renderEndpoints();
  }

  function renderEndpoints() {
    const { key, dir } = state.sort;
    const q = state.q.toLowerCase();
    const rows = state.endpoints
      .filter((e) => (!state.methods.size || state.methods.has(e.method)) && (!q || (e.route || "").toLowerCase().includes(q) || (e.view || "").toLowerCase().includes(q)))
      .sort((a, b) => (a[key] > b[key] ? 1 : a[key] < b[key] ? -1 : 0) * dir);
    $("#endpoint-rows").innerHTML = rows.map((e) => `<tr data-method="${esc(e.method)}" data-route="${esc(e.route)}">
      <td><span class="method ${esc(e.method)}">${esc(e.method)}</span></td>
      <td class="route">${esc(e.route)}${e.summary ? `<div class="ep-sum" title="${esc(plainMd(e.summary))}">${md(e.summary)}</div>` : ""}</td>
      <td class="view" title="${esc(e.view || "")}">${esc(e.view || "")}</td>
      <td class="num">${e.hits}</td>
      <td class="num">${fmtMs(e.avg_ms)}</td>
      <td class="num">${fmtMs(e.max_ms)}</td>
      <td class="num"><span class="qc ${qcClass(e.avg_queries)}">${(e.avg_queries || 0).toFixed(1)}</span></td>
      <td class="num"><span class="qc ${qcClass(e.max_queries)}">${e.max_queries}</span></td>
      <td class="num">${e.errors || ""}</td>
      <td class="muted">${ago(e.last_ts)}</td>
      <td><a href="/api/endpoints/export.md?${qs({ method: e.method, route: e.route, app: state.app })}" download title="Markdown doc from the latest trace">.md</a></td>
    </tr>`).join("") || `<tr><td colspan="11" class="muted" style="text-align:center;padding:30px">No endpoints captured yet.</td></tr>`;
  }

  $("#endpoint-rows").addEventListener("click", (e) => {
    if (e.target.closest("a")) return;
    const tr = e.target.closest("tr[data-route]");
    if (!tr) return;
    state.route = { method: tr.dataset.method, route: tr.dataset.route };
    setView("requests");
    loadRequests().then(() => state.requests[0] && select(state.requests[0].id));
  });
  document.querySelector(".endpoints thead").addEventListener("click", (e) => {
    const th = e.target.closest("th[data-sort]");
    if (!th) return;
    const key = th.dataset.sort;
    state.sort = { key, dir: state.sort.key === key ? -state.sort.dir : (["route", "method", "view"].includes(key) ? 1 : -1) };
    renderEndpoints();
  });

  // ---------------------------------------------------------------- top-level wiring
  function setView(v) {
    state.view = v;
    document.querySelectorAll(".views button").forEach((b) => b.classList.toggle("active", b.dataset.view === v));
    $("#requests-view").classList.toggle("hidden", v !== "requests");
    $("#endpoints-view").classList.toggle("hidden", v !== "endpoints");
    placeAsk();
    if (v === "endpoints") { history.replaceState(null, "", "#/endpoints"); loadEndpoints(); }
    else if (state.selected) history.replaceState(null, "", `#/requests/${state.selected}/${state.tab}`);
  }
  document.querySelector(".views").onclick = (e) => { const b = e.target.closest("button"); if (b) setView(b.dataset.view); };
  $("#request-list").onclick = (e) => {
    const del = e.target.closest("[data-del]");
    if (del) { e.stopPropagation(); deleteTrace(del.dataset.del); return; }
    const li = e.target.closest("li[data-id]"); if (li) select(li.dataset.id, { keepTab: true });
  };
  async function deleteTrace(id) {
    const r = state.requests.find((x) => x.id === id);
    if (!confirm(`Delete this trace${r ? ` (${r.method} ${r.path})` : ""}? Its values, questions and chats go with it. This can't be undone.`)) return;
    try { await api(`/api/requests/${id}`, { method: "DELETE" }); }
    catch (e) { toast(e.message, true); return; }
    removeTrace(id);
  }
  // Drop a deleted trace from the list (here, or in another tab via the "deleted" event).
  function removeTrace(id) {
    const i = state.requests.findIndex((x) => x.id === id);
    if (i < 0) return;
    state.requests.splice(i, 1);
    if (state.selected === id) {
      state.selected = null; state.detail = null;
      if (!$("#side").classList.contains("hidden") && side.reqId === id) closeSide();
      const next = state.requests[Math.min(i, state.requests.length - 1)];
      if (next) select(next.id, { keepTab: true });
    }
    renderList();
    if (state.view === "endpoints") loadEndpoints();
  }
  let searchTimer;
  $("#search").oninput = (e) => {
    state.q = e.target.value.trim();
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => (state.view === "endpoints" ? renderEndpoints() : loadRequests()), 200);
  };
  (() => {
    const btn = $("#method-btn"), pop = $("#method-pop");
    const boxes = [...pop.querySelectorAll("input[type=checkbox]")];
    const apply = () => {
      state.methods = new Set(boxes.filter((b) => b.checked).map((b) => b.value));
      $("#method-label").textContent = state.methods.size ? [...state.methods].join(", ") : "All methods";
      btn.classList.toggle("filtered", state.methods.size > 0);
      state.view === "endpoints" ? renderEndpoints() : loadRequests();
    };
    const show = (open) => { pop.classList.toggle("hidden", !open); btn.setAttribute("aria-expanded", String(open)); };
    btn.onclick = () => show(pop.classList.contains("hidden"));
    boxes.forEach((b) => (b.onchange = apply));
    $("#method-all").onclick = () => { boxes.forEach((b) => (b.checked = false)); apply(); show(false); };
    document.addEventListener("click", (e) => { if (!e.target.closest("#method-msel")) show(false); });
    document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !pop.classList.contains("hidden")) { show(false); btn.focus(); } });
  })();
  $("#app-select").onchange = (e) => { state.app = e.target.value; state.route = null; loadRequests(); if (state.view === "endpoints") loadEndpoints(); };
  $("#clear-btn").onclick = async () => {
    if (!confirm(`Delete all captured traces${state.app ? " for " + state.app : ""}? This can't be undone.`)) return;
    await api("/api/requests?" + qs({ app: state.app }), { method: "DELETE" });
    state.selected = null; state.detail = null; state.tablesCache = {};
    loadRequests();
  };

  function matchesFilters(r) {
    if (state.app && r.app !== state.app) return false;
    if (state.methods.size && !state.methods.has(r.method)) return false;
    if (state.route && (r.route !== state.route.route || r.method !== state.route.method)) return false;
    if (state.q) {
      const q = state.q.toLowerCase();
      if (![r.path, r.route, r.view].some((x) => (x || "").toLowerCase().includes(q))) return false;
    }
    return true;
  }

  function connectEvents() {
    const live = $("#live");
    const es = new EventSource("/api/events");
    es.addEventListener("hello", () => { live.className = "live on"; live.lastElementChild.textContent = "live"; });
    es.addEventListener("request", (ev) => {
      const r = JSON.parse(ev.data);
      if (!state.app) { state.app = r.app; loadStatus(); }
      if (!matchesFilters(r)) return;
      state.requests.unshift(r);
      const ul = $("#request-list");
      if (!state.selected && state.requests.length === 1) $("#detail").innerHTML = "";
      ul.insertAdjacentHTML("afterbegin", itemHTML(r, true));
      $("#list-count").textContent = `${state.requests.length} requests`;
      if (state.view === "endpoints") loadEndpoints();
    });
    es.addEventListener("agent", () => loadStatus());
    es.addEventListener("findings", (ev) => {
      const { id } = JSON.parse(ev.data);
      if (state.detail?.id !== id) return;
      api(`/api/requests/${id}`).then((fresh) => {
        if (state.detail?.id !== id) return;
        state.detail.analysis = fresh.analysis;
        state.detail.explained = fresh.explained;
        if (state.tab === "overview") renderDetail();
        else { const b = document.querySelector('#detail .tabs button[data-tab="overview"] .count'); const n = (fresh.analysis.findings || []).filter((f) => f.severity !== "info").length; if (b) b.textContent = n ? `⚠ ${n}` : ""; }
      }).catch(() => {});
    });
    es.addEventListener("table_summary", (ev) => {
      const { app, tables } = JSON.parse(ev.data);
      const d = state.detail;
      if (!d || d.app !== app || !d.analysis.tables.some((t) => tables.includes(t.table))) return;
      loadTableSums(d, true);
    });
    es.addEventListener("endpoint_summary", (ev) => {
      const { key } = JSON.parse(ev.data);
      const local = key.replace(/^api:/, "");
      delete state.apiSum[local];
      const d = state.detail;
      if (d && apiKeyOf(d) === local && state.tab === "overview") loadApiSum(d);
      if (state.view === "endpoints") loadEndpoints();
    });
    es.addEventListener("cleared", () => { state.selected = null; loadRequests(); });
    es.addEventListener("deleted", (ev) => removeTrace(JSON.parse(ev.data).id));
    es.onerror = () => { live.className = "live off"; live.lastElementChild.textContent = "reconnecting"; };
  }

  setInterval(() => document.querySelectorAll("[data-ts]").forEach((el) => (el.textContent = ago(+el.dataset.ts))), 15000);

  // ---------------------------------------------------------------- continue where you left off
  // When the page is left (refresh, close, tab hidden), save where you were on the open request: the code
  // panel (open, full width, file, line, step, scroll), the SQL panel, the Claude panel (and what you were
  // typing), the walkthrough line, and the scroll of the details. A reload of the same request restores it,
  // with the walkthrough paused on its line. Only the last request is kept (localStorage tracer.session).
  function saveSession() {
    const d = state.detail;
    if (!d || state.view === "endpoints") return;
    const snap = { reqId: d.id, scroll: $("#detail").scrollTop };
    if (side.reqId === d.id && side.file && !side.part) {
      // the ghost away on its own file leaves no step in the code panel (side.seq): keep the real one (side.lastSeq),
      // at its own file and line, so it comes back too (the ghost then reopens its file, see restoreGhost)
      const gs = !side.seq && ghost && side.lastSeq?.reqId === d.id ? sideIdx()?.steps[side.lastSeq.seq] : null;
      snap.side = { open: codeOpen(), full: document.body.classList.contains("side-full"), file: gs ? gs.node.file : side.file, line: gs ? gs.line : side.line,
        seq: side.seq || (gs ? side.lastSeq.seq : null), ret: side.ret ? { after: side.ret.after, k: side.ret.k } : null, top: $("#side-body").scrollTop };
    }
    if (sqlp.open) snap.sql = { auto: sqlp.auto };
    if (ask.reqId === d.id && !$("#ask").classList.contains("hidden")) snap.ask = { mode: ask.mode, key: ask.key, draft: $("#ask-input").value };
    if (walkPlay && walkPlay.reqId === d.id) snap.walk = { key: walkPlay.key, sub: walkPlay.sub || 0, rid: walkPlay.rid || null };
    try { localStorage.setItem("tracer.session", JSON.stringify(snap)); } catch { /* storage full or off */ }
  }
  window.addEventListener("pagehide", saveSession);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") saveSession(); });
  const frame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
  async function waitFor(test, ms = 6000) {
    for (const t0 = Date.now(); Date.now() - t0 < ms; await new Promise((r) => setTimeout(r, 50))) if (test()) return true;
    return false;
  }
  async function restoreSession(id) {
    let snap = null;
    try { snap = JSON.parse(localStorage.getItem("tracer.session") || "null"); } catch { snap = null; }
    const d = state.detail;
    if (!snap || snap.reqId !== id || !d || d.id !== id) return;
    // the code panel, at its step (stacked callers come back with it)
    const sv = snap.side;
    if (sv?.file) {
      side.trace = d;
      const st = sv.seq && traceIndex(d)?.steps[sv.seq];  // (not sideIdx(): side.reqId isn't this request yet)
      await openSide(id, sv.file, sv.line || 1, st ? { seq: sv.seq, node: st.node } : {});
      if (sv.ret && st) goStop(sv.ret.after, sv.ret.k);
      if (!sv.open) closeSide();
      else if (sv.full) setSideFull(true);
    }
    if (snap.sql && sv?.open) { sqlp.open = true; sqlp.auto = !!snap.sql.auto; syncSqlPanel(); }
    // the walkthrough line, paused
    if (snap.walk && state.tab === "walk" && await waitFor(() => $("#walk-bar") && state.detail?.id === id)) {
      walkPlay = { reqId: id, key: null, sub: 0, playing: false, left: 0, rid: null };  // no line yet, so the move marks it
      const stops = walkStops();
      const x = stops.find((s) => s.key === snap.walk.key && s.sub === snap.walk.sub && (s.rid || null) === snap.walk.rid)
        || stops.find((s) => s.key === snap.walk.key);
      if (x) goWalkStop(x); else goWalkKey(snap.walk.key, snap.walk.sub);
      paintWalkBar();
    }
    // the Claude panel and what you were typing
    if (snap.ask) {
      if (snap.ask.mode === "line" && snap.ask.key) { if (await waitFor(() => state.walk[id])) openAsk(d, snap.ask.key); }
      else openChat(d);
      if (!$("#ask").classList.contains("hidden") && snap.ask.draft) { $("#ask-input").value = snap.ask.draft; fitInput(); }
    }
    // scroll positions last, after everything above (and the tab's content) has laid out
    await waitFor(() => $("#tab-body") && !$("#tab-body .spinner"), 4000);
    await frame(); await frame();
    if (walkPlay?.reqId === id && state.tab === "walk") markWalkItem(false);  // the walkthrough may have been redrawn meanwhile
    if (sv?.open && sv.top != null) $("#side-body").scrollTop = sv.top;
    if (snap.scroll) { $("#detail").scrollTop = snap.scroll; syncWalkStuck(); }
  }

  (async function boot() {
    await loadStatus();
    const [, view, id, tab] = location.hash.split("/");
    await loadRequests();
    connectEvents();
    if (view === "endpoints") setView("endpoints");
    else if (view === "requests" && id) {
      state.tab = tab || "overview";
      await select(id, { keepTab: true });
      restoreSession(id).catch(() => { /* a stale snapshot: start as usual */ });
    }
  })();
})();
