# How Endpoint Tracer works

This is the map of the code: what each part does, how data flows between them, and where to look when
changing something. The [README](README.md) describes what you can do with the tool; this file describes how
it does it. **Keep both up to date with every change** (a new feature, a changed behaviour, a new file,
route, table or setting).
[DECISIONS.md](DECISIONS.md) lists the behaviours that were asked for and must stay true. Read it before a
change, don't undo an entry unless asked, and add each new request to it.
[SETUP.md](SETUP.md) is the new-machine setup guide (written for Claude Code to follow); keep it right when
setup changes (new dependency, port, env var, script). `scripts/start_tracer.sh` / `stop_tracer.sh` start and
stop the collector (7070), bajrang through `tracer run` (8000) and the frontend (4200) in tmux sessions; they
expect `bajrang` and `mobile_dairy_web` next to `endpoint-tracer` (or `BAJRANG_DIR` / `FRONTEND_DIR`).

## The big picture

```
 backend process (bajrang: manage.py runserver)                tracer collector (bin/tracer serve, :7070)
┌───────────────────────────────────────────────┐   POST     ┌──────────────────────────────────────────┐
│ tracer/boot/sitecustomize.py  (auto-loaded)    │ /api/ingest│ collector/server.py   HTTP + SSE server   │
│   └─ tracer/agent.py                           │ ─────────► │   ├─ store.py      SQLite (data/traces.db)│
│        patches Django's BaseHandler.get_response│  JSON,     │   ├─ explain.py    EXPLAIN via psycopg   │
│        records SQL, calls, lines, values        │  background│   ├─ ai.py         Claude Code CLI       │
│        sends one JSON trace per request         │  thread    │   ├─ checks.py / analysis.py  findings   │
└───────────────────────────────────────────────┘            │   ├─ definition.py go to definition      │
                                                             │   └─ markdown.py   .md export            │
                                                             └──────────────┬───────────────────────────┘
                                                        REST /api/... + SSE  │  static files
                                                                             ▼
                                                             ┌──────────────────────────────────────────┐
                                                             │ tracer/ui  (index.html, app.js, style.css)│
                                                             │ plain JS, no build step, in the browser   │
                                                             └──────────────────────────────────────────┘
```

* The backend's code is never changed. The tracer is injected through `PYTHONPATH`, and the agent only
  uses the standard library, so nothing is installed into the backend's virtualenv.
* The collector is a separate process with its own venv (`venv/`: psycopg for EXPLAIN). Traces live in
  SQLite under `data/`.
* The UI is served by the collector and talks to it with `fetch` (REST) and `EventSource` (live updates).
* AI features call the local `claude` CLI (your Claude subscription), never the paid API.

## Files

| Path | What it is |
|---|---|
| `bin/tracer` | Shell wrapper: runs `python -m tracer …` with the tracer's venv (or `$TRACER_PYTHON`). |
| `tracer/__main__.py` | CLI: `serve` starts the collector; `run -- <cmd>` starts the backend with the agent. |
| `tracer/boot/sitecustomize.py` | Auto-imported by Python at startup (it's on `PYTHONPATH`); installs the agent, then runs any `sitecustomize` it shadows. |
| `tracer/agent.py` | In-process agent: hooks Django, records the trace, posts it to the collector. |
| `tracer/collector/server.py` | Collector: `App` (state, background workers) and the HTTP handler (all `/api/*` routes, SSE, static UI). |
| `tracer/collector/store.py` | SQLite storage: requests, variable values, AI summaries, EXPLAIN plans, chats, models. |
| `tracer/collector/explain.py` | Read-only EXPLAIN / EXPLAIN ANALYZE and index lookups against the backend's PostgreSQL. |
| `tracer/collector/analysis.py` | Tables and operations from SQL, duplicate / N+1 groups, plan facts. |
| `tracer/collector/checks.py` | "Things to look at": findings with severity, from one trace. |
| `tracer/collector/ai.py` | Everything written by Claude: function breakdowns, endpoint and table summaries, walkthroughs, code comments, questions, chats. |
| `tracer/collector/definition.py` | Static "go to definition" over the project's own Python files, and the argument-name hints (`call_hints`). |
| `tracer/collector/markdown.py` | Markdown export of an endpoint. |
| `tracer/ui/index.html` | Page skeleton: top bar, request list, detail area, code panel (`#side`), Claude panel. |
| `tracer/ui/app.js` | The whole UI in one IIFE (~4k lines), split into commented sections (see below). |
| `tracer/ui/style.css` | Styles. Later rules deliberately override earlier ones; new rules go at the end with a comment. |
| `../scripts/start_tracer.sh`, `stop_tracer.sh` | Start/stop the collector (7070), bajrang through the tracer (8000) and the frontend (4200) in tmux. `--lines` turns on line recording. |

## 1. Getting the agent into the backend

1. `bin/tracer run [--lines] -- venv/bin/python manage.py runserver` (in `__main__.cmd_run`) sets
   `PYTHONPATH=tracer/boot:<tool root>:…` and environment variables, then `exec`s the command.
2. Python imports `sitecustomize` at startup, finds `tracer/boot/sitecustomize.py`, which calls
   `agent.install()`.
3. `install()` waits for `django.core.handlers.base` to be imported (a `sys.meta_path` post-import hook),
   then `_patch_handler` replaces `BaseHandler.get_response`. It also patches the DB cursor (to capture
   returned rows), `http.client` (outgoing HTTP calls) and logging/warnings.

Settings are environment variables read at the top of `agent.py`: `TRACER_COLLECTOR`,
`TRACER_PROJECT_ROOT`, `TRACER_APP`, `TRACER_CALLS` (`--no-calls`), `TRACER_LINES` (`--lines`), limits
such as `TRACER_MAX_NODES`, `TRACER_MAX_SEQ_EVENTS`, `TRACER_VALUE_*`, `TRACER_MAX_QUERIES`,
`TRACER_MAX_ROWS`, and `TRACER_EXCLUDE` (paths not traced). `TRACER_DISABLE=1` turns the agent off.

## 2. Recording one request (agent.py)

`get_response` (patched) creates a `Trace`, stores it in a thread-local, and runs the original handler
with one of two hooks for that thread:

* **Calls mode** (default): `sys.setprofile(trace.profile)`. Every call into a *project file* (under the
  project root, not in venv/site-packages/migrations) becomes a node in a call tree.
* **Lines mode** (`--lines`): `sys.settrace(trace.global_trace)`, returning `local_trace` for project
  frames only. On top of the call tree it records each executed line, the variables each line changed,
  and full values.

SQL comes from a Django `execute_wrapper` (`_query_wrapper`): SQL text, params, duration, the project
stack that ran it, the call-tree node it ran in, and (through the patched cursor) the first rows returned.

### The call tree node

```js
{ id, fn: "OnboardingSubscription.get", file: "erp/viewsets.py", line /* def line */,
  t0, t1 /* ms since request start */, children: [...], q: [/* query indexes */],
  call_line,   // the caller's line that made this call
  // lines mode only:
  call_seq,    // the request-wide step number just before this call started
  seq: [[line, step], ...],    // every executed line, in order, with its request-wide step number
  lines: [[line, {var: short value} | null], ...],   // what each line changed ("return", "raised" too)
  hits: {line: count}, args: {...},
  values: [[line, name, fullValue], ...] }  // moved to the var_values table by the collector
```

**Steps** are the backbone of the code viewer: every executed project line gets the next number in
`trace.seq` (request-wide), so "step 12" means the 12th line that ran. A function's lines are in its
node's `seq`; `call_line` / `call_seq` connect a call to the caller's line and step.

When the request finishes, `_build_payload` assembles the trace (request, resolver/view location,
response, queries, calls, HTTP calls, logs, memory, user, `project_root`, `lines_recorded`, `seq_total`)
and `_send` queues it. A daemon thread (`_sender_loop`) posts it to `/api/ingest`, so the request is never
slowed by the network. If the collector is down, traces are dropped with a warning every 30 s.

On the first traced request, `_register_once` sends a `register` message: database settings (the
password only if the collector is on localhost, kept in memory only) and the Django model registry.

Sensitive data: auth/cookie headers and keys like password/token/otp are redacted (`_redact`), bodies are
capped (`MAX_BODY`), and values are size-limited.

## 3. The collector (collector/server.py)

`serve()` builds an `App` and a `ThreadingHTTPServer`. `App` holds:

* `store` (SQLite), `explainer`, the AI classes (`Summarizer`, `TableSummarizer`, `Walkthroughs`,
  `CodeComments`, `LineComments`, `Asks`, `Chats`).
* `LineComments` (ai.py): `_line_context` finds, with `ast`, the function a line is in (or a window around
  it), the statement it starts or belongs to and the blocks (loops, ifs, with, try) around it;
  `_line_comment_input` sends that, the endpoint and the values recorded around it (from the call of the
  current step, `_line_node`) with `LINE_COMMENT_PROMPT`. Only files `resolve_file` allows.
* `hub`: publishes server-sent events to every open UI (`/api/events`).
* `agents`: connected backends (project root, databases).
* Background workers: one for automatic EXPLAIN of each new request's queries, one for automatic
  endpoint and table summaries (queued per request, done once per endpoint/table).

**Ingest** (`_ingest`): `register` → explainer and models are stored; `request` → `store.add_request`,
then SSE `request` to the UIs, then the EXPLAIN and summary queues.

### Storage (store.py, `data/traces.db`)

| Table | Holds |
|---|---|
| `requests` | One row per trace: summary columns for the list plus the whole payload as JSON. |
| `var_values` | Full variable values, split out of the payload (read per variable by `/var`). |
| `explains`, `plan_cache`, `table_stats` | EXPLAIN plans per query, per SQL template, and table sizes. |
| `ai_summaries` | Everything Claude wrote, keyed by content (e.g. `fn2:` + hash of a function's source, `cmt1:` for comments, `lcmt1:` for a line comment: hash of the file, the code around the line and its offset), so it's reused until the code changes. `lcmtidx:<file>` indexes a file's line comments; a hidden one keeps its text with `hidden: true`. |
| `models` | Django models per app (for table summaries and the Tables tab). |
| `asks`, `chats`, `chat_parts` | Questions about lines and whole-request chats. |

### API routes

All under `/api`, handled in `Handler._dispatch`. The POSTs that start Claude (comments, line comments, chat, ask) and `/open` need the header `X-Tracer: 1`, so another web page can't trigger them.

| Route | Purpose |
|---|---|
| `POST /ingest` | From the agent. |
| `GET /events` | SSE: `hello`, `request`, `deleted`, `cleared`, `agent`, `findings`, `endpoint_summary`, `table_summary`. |
| `GET /status` | Apps and connected agents. |
| `GET /requests`, `DELETE /requests` | List (filters) / clear. |
| `GET /requests/<id>` , `DELETE` | Full trace with analysis and findings / delete one. |
| `GET /endpoints`, `/endpoint-summary`, `/endpoints/export.md` | Endpoints view and its summaries. |
| `/requests/<id>/tables`, `/explain/<n>` | Tables touched; EXPLAIN (ANALYZE opt-in) of one query. |
| `/requests/<id>/source?file=` | A project file's text plus which lines ran, the argument-name hints for its calls, and its loops' line ranges. |
| `/requests/<id>/tree` | The project's file list for the explorer. |
| `/requests/<id>/definition`, `/var`, `/open` | Go to definition; a variable's full values; open in VS Code. |
| `/requests/<id>/ai`, `/walkthrough`, `/comments?file=`, `/table-summaries` | AI: function breakdown, walkthrough, code comments, table summaries (GET = cached, POST = write). |
| `/requests/<id>/blame?file=&line=` | Who last changed one line (`App.blame`): `git -C <file's folder> blame --porcelain -L n,n -- <file>` on the file as it is on disk (args list, no shell, 10 s timeout), then `git show -s --format=%B` for the full message. Returns `{line, sha, author, time, summary, message, uncommitted}` (`uncommitted` when the sha is all zeros) or `{error}` (not a git repo, git missing, a new file). Only files `resolve_file` allows. |
| `/requests/<id>/line-comments?file=` | Comments on single lines: GET = the file's saved ones; POST `{file, line, seq}` writes one (or reuses it), `{file, line, hide: true}` hides one. |
| `/requests/<id>/ask`, `/ask/node`, `/chat`, `/chat/part` | Questions about a line (`/ask/node?file&line&seq`: the recorded call a code viewer line belongs to, read-only); whole-request chat and what each context part sends (`/chat?chat=N&stage=1`: only the pending message and its stage). |
| `/requests/<id>/export.json`, `/export.md` | Exports. |

Anything else serves a file from `tracer/ui` (falling back to `index.html`).

**File safety** (`resolve_file`): only files inside the project root, never in skipped folders (venv,
.git, node_modules, …) and never files that usually hold secrets (`.env*`, keys, `*secret*`,
`*credential*`); those are listed in the explorer but not shown. Files over 2 MB or binary aren't served.

**EXPLAIN safety** (explain.py): every statement runs in a read-only transaction that is rolled back;
plain EXPLAIN never executes the query; ANALYZE only for SELECT.

**AI** (ai.py): `Summarizer._call` runs `claude -p` with a system prompt and a JSON schema, no tools,
safe mode, in an empty temp folder; only text the tracer builds is sent (function sources, call outline,
table names, and for walkthroughs/chats the recorded values the user chose). Model: `TRACER_AI_MODEL`
(default `sonnet`); timeout `TRACER_AI_TIMEOUT`.

## 4. The UI (tracer/ui)

No framework and no build: `app.js` is one IIFE. Global state lives in two objects:

* `state`: the current view, filters, request list, the open request (`state.detail`), the active tab,
  and per-request caches (`ai`, `walk`, `chats`, …).
* `side`: the code panel: request (`reqId`, `trace`), `file`, `line`, `seq` (current step), `node`
  (current call), `ret` (a return stop, see below), `part` (showing chat context text instead of code),
  `cache` (file sources), `history`, `keepY` / `stackMoved` (scroll hand-off for stacking).

Routing is the URL hash (`#/requests/<id>/<tab>`). New traces arrive over SSE and are prepended to the
list. UI preferences are saved in `localStorage` under `tracer.*` (`sideW`, `treeW`, `treeOpen`, `listW`,
`listCollapsed`, `topCollapsed`, `valsOpen`, `valsW`, `askH`, `sqlH`, `sqlAuto`, `stackCalls`,
`comments`, `walkSpeed`, `walkOpenCode`, `walkAuto`, `chatParts`, `valsOthers`, `session`).

**Continue where you left off**: `saveSession()` runs on `pagehide` and when the tab is hidden and writes
`tracer.session` for the open request only: the code panel (`open`, `full`, `file`, `line`, `seq`, a return
stop `ret`, its scroll), whether the SQL panel is open, the Claude panel (`mode`, `key`, the draft) and the
walkthrough position (`key`, `sub`, `rid`), plus the details' scroll. `boot` awaits `select(id)` and then
`restoreSession(id)` (only when the snapshot is for that request): `openSide` at the step (stacked callers
come back by themselves), `goStop` for a return stop, `closeSide` / `setSideFull`, the SQL panel, the
walkthrough stop (paused, via `walkStops` + `goWalkStop`), `openChat` / `openAsk` with the draft, and last
the scroll positions (after the tab's content has loaded; it re-marks the walkthrough line in case the
walkthrough was redrawn meanwhile).

The top bar's full-screen button (`#full-screen`, next to `#top-collapse`) calls
`document.documentElement.requestFullscreen()` / `exitFullscreen()`; `paintFs` swaps its icon on
`fullscreenchange`, it's hidden when `document.fullscreenEnabled` is false, and a refusal shows a toast.

Right-Shift shortcuts (`rightShiftKeys`): capturing `keydown`/`keyup` listeners track whether `ShiftRight` is
held (`held`); with it held, `e.code` `Quote` / `BracketLeft` / `BracketRight` / `Comma` / `Period` / `Backslash` click the existing
controls: the values toggle (opening the code panel first via `#side-tab` if it's closed, and turning
values on), `#list-expand` / `#list-collapse`, `#side-tab` / `#side-close`, `#ask-tab` / `#ask-close`,
`#sql-tab` / `#sqlp-close` (opening the code panel first and waiting for `#sql-tab`), `#full-screen`. A hit calls `stopImmediatePropagation`, so Right Shift + `,` / `.` don't also reach the
walkthrough's speed keys (which, being later capturing listeners on `document`, now answer left Shift only). Codes, not keys,
so the shifted characters don't matter; left Shift and Ctrl/Alt/Meta combos are ignored. They run with focus
in a text box too (input, textarea, contenteditable), and `preventDefault` keeps the character from being typed;
left Shift never sets `held`, so left Shift + any of these keys still types its character there. Pressing `ShiftRight` (not a repeat) starts a
500ms timer that shows `#keys-pop` (built from the same `KEYS` table, plus a fixed "Moving around" list of the keys handled elsewhere: step over and Shift + arrows; `MOD_KEY` shows ⌘ on a Mac); any other key, a shortcut included,
cancels the timer so it never shows after a shortcut. Using a shortcut, releasing Shift or window `blur`
hides it.

Shift + arrows: `SCROLL_PANES` lists the panels they can scroll (`walk` = `#detail`, `code` = `#side-body`,
`vals` = `#side-vals`, `claude` = `#ask-body`, `sql` = `#sqlp-body`), each with `open()` and `show()`.
`scrollPane()` is the chosen one (`scrollTarget`, `tracer.scrollTarget`) if open, else the code viewer, else
the first open one. A capturing `keydown` listener (Shift held, no Ctrl/Alt/Meta, focus not in a text field or
on a grip) `scrollBy`s it: three lines for ↑ / ↓ (code: `.src-line` height; others 20px), four sideways; it
records each element's first position per Shift press in `scrolledFrom`, and Shift `keyup` (no Shift left) or
window `blur` puts them back at once (`scrollBack`; a smooth scroll gets cut short in `#detail`). Ctrl
(keydown `Control` with Shift held, `scrolledFrom` not empty) clears `scrolledFrom`, so the positions so far
are kept (later scrolling records new start points); each element's first kept start goes into `keptFrom`.
A double tap of Shift (a press under 300ms with no other key, then another press within 350ms of letting go:
`shiftDownAt`, `shiftOther`, `lastTapUp`) runs `backToOrigin`: the code viewer goes to the current step (`side.seq`,
or `side.lastSeq`, which `markSide` keeps for the same request while another file is open): `goStep` in the same
file, else `await openSide(..., { nav: true, seq, node })`, then the line is centred at once and `scrollLeft` = 0.
Other panels in `keptFrom` scroll back; `keptFrom` is cleared.

Ghost (after the Shift + arrows code in app.js): `ghost = { file, line, stack, base, calls, sel }`. Ctrl + Shift
toggles it on keyup when no other key was pressed while both were held (`ghostCombo`, `ghostComboOther`) and the
press didn't keep a scroll (`ghostComboUsed`, set by the Ctrl-keeps-scroll branch); a Shift press with Ctrl held
isn't a Shift tap. `ghostOn` starts on the current step's line (`currentStep()`) or the first line in view;
`ghostOff` clears it and runs `toCurrentLine()` (shared with double tap Shift). A capturing window `keydown`
(before the walkthrough's document listener, which it stops) handles ↑ / ↓ (`ghostMove`), swallows Ctrl + ↑ / ↓ (so the walkthrough's step over doesn't move the real step), Ctrl + `Period`
(`ghostInto`), Ctrl + `Comma` (`ghostOut`) and Ctrl + ← / → (choose a call), with `preventDefault`. `paintGhost` (also called from `markSide`, so it survives
re-renders) puts `.ghost-line` on `#src-<line>` when `ghost.file` is open and `body.ghost-on` on the page.
`findGhostCalls` finds `name(` / `a.b(` in the line's text outside `.py-s` / `.py-c` (skipping keywords and
`def` / `class` names), looks each up with `/definition` (cached in `ghostDefs`) and keeps `def` / `class`
results; `paintGhostCalls` marks them with the CSS Custom Highlight API (`ghost-call`, `ghost-sel` for the
selected one), so the line's DOM isn't touched. `ghostInto` pushes `{ file, line, base }` and opens the
definition with `openSide(..., { nav: true, seq: null })`; `ghostOut` pops, or with an empty stack goes to
`base`'s parent at `base.call_line` (`sideIdx().parents`). Colour: `--ghost` (#a33b2f).
While it's on, `side.ghostChain` (the `callChain()` at the start) is what `callChain()` returns, so `paintStack`
keeps the stacked callers and ghost moves only change the live (top) viewer; `ghostOff` clears it before going
back to the current line. Double tap Shift runs `ghostBack` instead of `backToOrigin` while `ghost` is set: reopens `ghost.file` if
another file is showing, pops `ghost.jumps` (see below) and puts the ghost back on that entry's file, line, `base` and into /
out `stack` (reopening the file if needed) with that entry's name highlight (`usesOf` again if it was another name), looks up that line's calls again, then centres the ghost's
row and scrolls fully left; with `ghost.jumps` empty it only centres the ghost's row. Names: a Ctrl tap (`ctrlTap`, set on a Control keydown with no Shift / Alt / Meta, cleared by
any other keydown, `mousedown` or `wheel`; acted on at the Control keyup unless the Ctrl + Shift combo is in
progress) calls `ghostNextWord`: `namesIn` lists the ghost row's identifiers (not `PY_KEYWORDS`, not inside
`.py-s` / `.py-c`), the one after the use the ghost is on (`occ[cur]`; the first if none, wrapping) becomes
`ghost.word = { i, text, occ, cur }`, where `occ` (`usesOf`) is every whole-word use in `#side-body`'s rows (same
filters) and `cur` the one on the ghost's line. `paintGhostWord` (also called from `paintGhost`, so redraws keep
it) sets two CSS highlights at priority 2 (over the call highlights): `ghost-word-sel` (`occ[cur]`, solid yellow)
and `ghost-word` (the rest, paler). Ctrl + ↑ / ↓ (`ghostWordStep`) move `cur` round `occ`, or, when plain moves
took the ghost off `occ[cur]`, to the first use below / above the ghost's line; `showWordUse` moves the ghost there
(`ghost.line`, `paintGhost`, `findGhostCalls`), centres the row and scrolls sideways to keep the name clear of the
sticky gutter. Before the first jump of a Ctrl press (`ctrlJumped` false; reset on every Control keydown and
keyup) it pushes `{ file, line, base, stack, word: { text, i, cur } }`, where the ghost jumped from, on
`ghost.jumps`, so the jumps of one press are one entry. `ghostShow(keepWord)` runs after every ghost move (plain
↑ / ↓, `ghostInto`, `ghostOut`, `ghostOn`) and clears `word`; `jumps` are never cleared by moves (only a new
ghost starts empty), so the history survives going into and out of calls. `restoreGhost` passes `keepWord`. Esc clears `word` (`clearGhostWord`), only while there is one.

The ghost is kept per request in localStorage `tracer.ghosts` (reqId -> `{ file, line, base, stack, chain, word:
{ text, i, cur }, jumps }`, node ids for `base`, the stack's bases (also inside each jump) and the frozen `side.ghostChain`; the 50 most
recently saved requests are kept). `saveGhost` runs from `paintGhostWord` (so on every paint), not while restoring or when `ghost.reqId` isn't the request in the viewer; `ghostOff` deletes the entry.
`markSide` calls `ghostSync` before `paintGhost`: a ghost for another request is put away (`ghost = null`, still
saved), and with no ghost a saved one for `side.reqId` is restored (`restoreGhost`): nodes are found by id in
`side.trace.calls` (`findNode`), the chain falls back to `callChain()`, the ghost's file is opened if another is showing,
the name's uses are found again (`usesOf`), then `ghostShow(false)` and the row is centred. While the ghost is away in
its own file the code panel has no step (`side.seq` is null), so `saveSession` then saves the real step
(`side.lastSeq`) with its own file and line; `restoreSession` reopens that step, `markSide` sets `side.lastSeq`,
and the restored ghost reopens its file on top, so ghost off still goes back to the real step. (`restoreSession`
looks the step up with `traceIndex(d)`, not `sideIdx()`, because `side.reqId` isn't the request yet at that point;
before, the saved step never came back on a reload.) `#side-ghost` (a `span` next to
`#side-tree-toggle`, `ICONS.ghost`, `pointer-events: none`) shows only under `body.ghost-on`, 16px so the bar keeps its height; so does the card's `.keys-pop-ghost`
section (the ghost's keys). The icon is still (no animation). The values panel shows only a
big ghost while the ghost is on: `body.ghost-on .side-main .side-vals > *` are hidden, the glass (`::before`) is a
fixed 260px (instead of `--glass-h`), and `::after` draws a filled ghost (a data-URL SVG used as a `mask`,
`contain`ed in its content box) in `--ghost` at 55%, 208px tall (the glass's solid part, above its fading 20%). The right-hand backdrop glow has two copies:
`body::before` (still) and `#bg-flow` (a fixed `div`, first in `<body>`, 200vh tall, made of 100vh tiles with
`repeat-y`; the Ember and Sunset glows are drawn again one tile up / down so the tiles join without a seam).
`#bg-flow`'s colours are about twice as strong as the still copy's. `body.ghost-on` cross-fades them (opacity, 1.2s). `paintGhost` calls `bgFlow(on)`, which runs a rAF loop
(`bgFlowStep`, state in `bgFlowState`): the speed eases toward `BG_FLOW_SPEED` (0.125 screens/s, 8 s a screen) while on and toward
0 when off, the offset wraps every screen and is applied as `translate3d` (compositor only); the loop stops once
the speed is near zero. The emerald glow stays on `body` with no solid colour (the black is on `html`), so both
glow layers (`z-index: -1`) show between them. Under `prefers-reduced-motion`, `#bg-flow` is hidden and the still
glow stays. A scroll also hides `#keys-pop`.

Code viewer gutter: inside `.side`, each `.src-line` / `.src-cmt`'s `.ln` is `position: sticky; left: 0`
(`.seq-cell` scrolls with the code, under it), painted with the row's tint (`--row-bg`, set by `.ran` / `.target` / `.step`)
over `var(--panel)` so code slides under it. The row's coloured left bar moves from the row's border (width 0
there) to `.ln`'s, whose colour is `inherit`ed from the row, so it stays in place too. `#side-body`'s scrollbars are 3px
lines (`::-webkit-scrollbar`, transparent track and corner, no arrow buttons; Chrome can't thin only one, so
both are styled). The horizontal thumb is transparent except under `.hscroll`, which `sideHScrollbar` (a
passive `scroll` listener next to the line-comment buttons) adds for 900 ms after `scrollLeft` changes, so
vertical scrolling never shows it. `#keys-pop` is 55% panel
with a backdrop blur. Right
Shift + / (`Slash`, `nextScrollPane`): the first press of a Right Shift hold (`slashThisHold`, reset on a
non-repeat `ShiftRight` keydown in the scroll listener) only re-picks and outlines the current pane
(`scrollPane()`); later presses in the same hold move to the next open pane; Right Shift + 1–5 (`Digit1`…; these are
`KEYS` rows without a label, listed under "Moving around") call `pickScrollPane`, which runs `show()` (walk: the Walkthrough tab; claude: also blurs
the text box so the arrows scroll; Right Shift + arrows also scroll from inside `#ask-input` (`rightShift`,
set on `ShiftRight` keydown in the scroll listener and cleared on its keyup or `blur`; left Shift + arrows still
select text there)) and waits for it to open. `flashPane` outlines the pick
(`.scroll-pick`; for the code viewer the box is `#side`, outlined by a `::after` frame on top of every stacked layer). The walkthrough's ↑ / ↓ handler ignores Shift, so they don't clash.

### Sections of app.js (search for the comment banners `// ----`)

utils · file links · side panel (source viewer) · code comments · SQL panel · stacked calls · highlight
matching words · variable values column · full width · file explorer · request list · SQL helpers · call
tree helpers · data loading · list · detail · overview · where the API is defined · files this API
touches · things to look at · run all AI · API summary · SQL tab · tables tab · table summaries ·
flowchart (+ overlay, tooltips) · call tree · walkthrough · walkthrough player · ask Claude · http ·
endpoints view · top-level wiring.

### Trace index

`traceIndex(d)` walks the call tree once (cached on the trace as `d._idx`) and returns:
`parents` (node id → parent node), `steps[n] = {node, line}`, `fileSeq` (file → line → steps that ran
it), `callsFrom` (file → line → calls made from that line), `returnsFrom` (file → line → calls whose last
step was that line, i.e. where they returned), `total`. Nearly every code-panel feature
reads from it; `sideIdx()` returns it for the panel's request.

### Code panel: drawing a file

`openSide(reqId, file, line, opts)` loads the source (`/source`, cached in `side.cache`), draws it
(`renderSideFile`), then `markSide()` marks the current step and refreshes everything that depends on it.

* `buildSrc` makes one `.src` element with a `.src-line` row per line: line number (`.ln`, with the
  rounded call arrow `callIcon` / `CALL_ICON` on lines in `callsFrom` and the reverse arrow `retIcon` /
  `RET_ICON` on lines in `returnsFrom`, both from `lineIcons`; `lnPad(file)` gives the gutter 14px more in
  files where a line has both, used by `lnWidth` and `lnColPx`), step cell (`.seq-cell`), highlighted code
  (`highlightPython`, which also tags calls as `.py-call` and assigned names as `.py-var`).
* Speed for big files: highlighted lines are cached (`hlCache`), drawn files are kept as detached
  elements (`srcDom`, the 8 most recent) and swapped back in, the biggest files of a request are drawn
  ahead of time when the browser is idle (`prefetchSources`), rows use `content-visibility: auto` (every
  row is exactly one line tall, so off-screen rows keep exact space without being laid out), and step
  cells are written for the whole file once, then only for the lines that change (`markSide`,
  `fitSeqColumn(cells)`). Files drawn ahead get their step cells filled and the column fitted ahead too
  (`prepSeqCells`, measured in a hidden box inside `#side-body`), so showing one only marks the current
  step. A loader (`sideLoading`) shows while a file is fetched or first drawn.
* Next call pre-warm: after every step `markSide` calls `warmNextCall()`. If `nextPos()` is a step in a
  function the current one calls, it fetches and draws that function's file into `srcDom` (with
  `prepSeqCells`) and, with Stack calls on, draws the current file as the caller card it will become
  (`cardSrc`, the drawing part of `fillStackCard`, cached in `cardDom` under the same key the push will use).
  All of it runs in `requestIdleCallback` and is dropped if you've moved on (`warmKey`). What's left
  when you step in is the browser laying out the new code (about 30 ms per pass for a 4,000-line file).
* `markJump` boxes (`mark.jump`) what on the current line takes the next step to another file: the
  call (`callNames`: a method's name, a class name for `__init__`), the first call on the line when the
  callee is reached through a library, or `return`.

### Stepping (Next / Prev)

`goStep(n)` moves to recorded step n (same file: `markSide` + scroll; other file: `openSide`). `stepBy`
(the header's Next/Prev) adds **return stops**: the recorder has no step for "back on the calling line"
after a function returns, so `returnStops(n, m)` computes, between step n and step m, one stop per
calling line execution comes back through (each shows the step that made the call). `side.ret =
{after, k, from}` marks that the panel is on such a stop; `goRetStop` shows one; `nextPos()` says where
Next goes (used by `markJump`). Step out (`stepOut`) and step into (`stepInto`, Ctrl+click) use
`call_line` / `call_seq`.

### Stacked calls

With **Stack calls** on, `paintStack()` (called from `markSide`) shows each caller under the current
viewer:

* `callChain()` is the chain of calls from the endpoint's code (`viewNode`) to the current step;
  every frame but the last becomes a card in `#side-stack`; the live viewer is `#side-layer`.
* Cards are read-only copies placed by `fillStackCard`, drawn by `cardSrc` (cached per file in `cardDom`). Each newer viewer
  covers its caller up to the caller's line numbers (`placeStack` measures them) and opens one path bar
  lower (`ty(k) = k * bar`, bar ≤ 24px). Every card has a path bar (`.stack-head`) and so does the live
  viewer (`#stack-path`, always shown, stacked or not; hidden only in part view). The header
  (`.side-head`) stays on the original viewer and shows no file path (path bars have it); its `#side-file`
  slot is only filled in part view ("Sent to Claude…"), where the path bar is hidden, and cleared on leaving it.
* Path bars (`.stack-head`, `.stack-path`) are black with a radial glow at the top left (end of style.css;
  45% of the bar's width and 200% of its height, so it shows on a 24px bar). Its colours come from
  `--a1/--a2/--a3`, set by one of ten classes `aur-0` … `aur-9` per stack level (`aurClass(level)`, repeating
  after 10): card i gets `aur-i`, the live bar `#stack-path` gets the level it's at (`frames.length`), and
  `leaveCard` copies the live bar's class. Each palette keeps white text at 7:1 contrast or more. Their content comes from `pathHTML(file, line, node, active)`: `file:line`, the function, and on the right
  the steps that ran that line (`fileSeq`), with `active` highlighted. Long lists are cut to
  `PATH_STEPS_MAX` (400) around the active step with a "N steps" note. `paintPath()` fills `#stack-path`
  on every `paintStack` and scrolls the active step into view; clicking a step calls `goStep`. Card
  path bars show the caller's step at the call and aren't clickable.
* Nothing under your eyes moves: `noteLive` records where the live view shows each line
  (`liveScroll`); a new card is anchored so the same line sits at the same screen position; on step out,
  `side.keepY` + `applyKeepY` put the caller's code where its card had it.
* Motion: entering fades `#side-layer` in with the Web Animations API (opacity 0 → 1, its clock starts
  after the new code is laid out); leaving draws a temporary `.stack-leave` copy (`leaveCard`) and fades it
  out. Only the top viewer is translucent: its 95% opacity sits on its parts (the children of `#side-layer`
  and of `.side-main`, except `#side-vals`), with the layer itself opaque and transparent and the parts
  that have no background of their own given `--panel`, so the values column's text stays solid. `.vals-grip`
  (absolute, over the code along the column's left edge) stays transparent, or it would show as a strip.

### Other code-panel parts

* **Argument-name hints** (`call_hints` in definition.py, `addArgHints`): `/source` also returns `hints`,
  `[line, column, name]` for each positional argument of a call that resolves (same `_lookup` / `_member`
  as go to definition, one resolution per callee and enclosing scope) to a project function or class
  (`__init__`); `self`/`cls` are dropped for methods (not `@staticmethod`), extra arguments map to `*args`,
  starred arguments stop it, and an argument that is a name equal to its parameter is skipped. Columns are
  converted from UTF-8 bytes to characters. Cached per file (path, mtime, size) in `App._call_hints`; any
  error gives `[]`. In the UI `highlighted` runs `addArgHints` on the highlighted lines (so live view and
  cards both get them, cached with them): it walks each line's HTML counting text characters (an entity is
  one) and inserts an empty `<span class="arg-hint" data-h>` before the argument (before tags that open
  there, after ones that close), drawn by `::before`, so `textContent` is unchanged.
* **SQL panel** (`syncSqlPanel`, `lineQueries`): the queries the current line ran; Auto SQL opens it.
  ✕ records `sqlp.shut` (`file:line:step`) so Auto SQL doesn't reopen it on that same line straight away
  (it did, so it couldn't be closed); moving to another line clears it, and `#sql-tab` clears it too.
  `#sql-tab` is `position: absolute` (`.side .sql-tab`, overriding the fixed `.ask-tab`), so it's centred on
  the bottom of its positioned parent, the live viewer `#side-layer`, not on the screen.
* **Values column** (`renderVals`, `/var`): every value a variable had in that call; while the
  walkthrough plays, `renderStepVals` shows the step's values. `syncWalkToCode` sets `side.stepVals` even
  while the column is closed, and `renderVals` switches it to `side.seq` (the code panel's current step)
  when they differ unless a name was picked (`pickedVar`: `side.vals` set and no `stepVals`); `markSide`
  re-renders on a new step while it's open. So opening the column always shows the current step.
  "Other variables at this point" fetch each variable's full history (`/var`, cached in `side.valCache`)
  and show the value it had before the line (`setsBefore`: 1 for an argument plus earlier sets) as a
  `valHTML` tree; the short description only when nothing was recorded. `valHTML` renders every level open
  (`<details open>`), and every entry of a name's history (`.val-set`) is open too, so all values show in full
  by default; each can still be folded by hand until the next render. Its "Other variables at this point"
  `<details class="vals-others">` keeps its open state in `othersOpen` (`tracer.valsOthers`, open unless it was
  closed), updated by a
  capturing `toggle` listener. Over the code the panel itself is transparent (and `pointer-events: none`, its children `auto`); a
  `::before` glass layer (85% `--vals-bg` = `var(--panel)`, the shortcuts card's colour, in the theme's own text colours; the header is another 85% layer on top) is `--glass-h` tall: the content's
  height × 1.25, kept current by `fitValsGlass` (ResizeObserver + MutationObserver). A mask fades out the
  extra part at the bottom; the left edge is solid (no fade, no shadow). No separator line on the left edge. The sticky
  `.vals-head` is a flat 80% tint; no divider lines (header,
  `.val-set`). No `backdrop-filter`: `#side-vals` sits inside the live
  layer, whose code is drawn at 95% opacity, and a backdrop blur there leaves the live code out (only the stacked card
  beneath showed through).
* **Comments** (`paintComments`, `insertCommentRows`, `/comments`): Claude's comments as extra rows
  without line numbers; cards insert the same rows so lines align. `commentsFor(key)` merges what to show
  above each line: the Comments toggle's comments, then line comments (`{t, line}`, with a ✕
  `[data-lc-hide]`), then `{t, busy}` placeholders; `cmtRowHTML` draws each.
* **Blame** (`showBlame`, saved as `tracer.blame`, off at first; `#side-blame` in the toolbar next to Comments,
  and Right Shift + B in `KEYS`): `paintBlame` runs at the end of `paintGhost`, so on every step and every ghost
  move. `blameTarget()` is the ghost's line while the ghost is on (when its file is showing), else the current
  step's line (when its file is showing). One `.src-blame` row (`blameRow`, a grid like `.src-cmt`, sticky empty
  `.ln`, indented to the line's own indentation) sits just before that `.src-line`. When the line changes, the old
  row stays until the new line's answer is ready, then the same element is rewritten and moved in one go inside
  `keepTop` (measures the first `.src-line` in view before and after and corrects `scrollTop`), so moving one line
  only shifts the line between the two places and nothing above it; `removeBlameRow` uses `keepTop` too. If the
  row lands above the top of the view it's scrolled into view. `fetchBlame` keeps one promise per
  `reqId|file|line` in `blameCache` for the page's life, and after each paint the lines just above and below are
  fetched ahead; `blameAt` drops an answer that comes back after you moved on. Text: `author · <age> · summary` (`blameAge`: minutes, hours, days, months, years), "You · Not committed
  yet", or the error (dimmer, `.err`); the row's `title` has the short hash, date and full message. Comment rows
  are still inserted right before the line, so they go between the blame row and the line.
* **Line comments** (`lineCmts`, `lineBusy`, `/line-comments`): one shared `.lc-btn` is moved to the end of
  the hovered line's `.code` (mouseover on `#side-body`); clicking it posts `{file, line, seq}`
  (`writeLineComment`), a busy row shows until the answer comes. Loaded per file in `openSide`
  (`loadLineComments`) and shown regardless of the Comments toggle.
  A second shared button, `.ask-line-btn` (Claude icon, its SVG set on first hover because `ICON_CLAUDE` is
  defined later), sits after it; clicking calls `askAboutCodeLine`: `GET /ask/node` (`Asks.line_node`, the
  same `_line_context` + `_line_node` lookup as line comments, preferring the current step's call) gives the
  node, then `ask` is filled like `openAsk` (key `code:<node>:<line>`, the walkthrough's explanation of that
  node + line if there is one, else `src`, the code line, is shown in the header) and `showAsk("line")`.
  Answers are stored per (node, line), so a code line and the walkthrough line for it share them.
  `arrowFromAsk(e)`: plain ↑ / ↓ with focus in `#ask-input` count as not typing for the ghost's keydown
  listener and the walkthrough's (so they move the ghost / step the walkthrough), unless there's a `\n` before
  the caret (↑) or after it (↓), so the caret can still move between lines of a longer message.
  **Indent lines** (`showGuides`, `tracer.guides`, Right Shift + ; = `Semicolon` in `KEYS`, `setGuides`):
  `buildSrc` runs `indentGuides(text)`: each line's leading spaces (a blank line takes the smaller of the
  non-blank lines around it) and the file's indent step (the most common increase, 2–8, else 4), stored as
  `--igu` on `.src`, `--ig` (steps) on each `.code`, and `_ind` / `_unit` on the `.src` element. With
  `.side.guides`, `.code` draws a `repeating-linear-gradient` 1px line every step, sized to `--ig` steps,
  `--ig-x` (half a character) in. `paintGuides` (end of `paintGhost`, next to `paintBlame`, same
  `blameTarget()`) walks up from the line to each header with a smaller indent, takes its block (to the
  last non-blank line still deeper) and sets `--iga` on those rows' `.code`: one `linear-gradient` with a
  brighter (`--ig-on`) 1px stop per enclosing level, drawn over the faint lines; rows it set are kept in
  `guidesLit` and cleared on the next paint.
  **Routing to the project** (`answer_with_routing` in `ai.py`, used by `Asks.ask` and `Chats.send`): the first
  run gets the prompt plus `ROUTE_NOTE` and `ROUTE_SCHEMA` (`answer`, `needs_project`, `look_for`), no tools, in
  an empty temp folder. If `needs_project` and the trace has a `project_root`, `on_stage("project")` sets
  `Asks.stage` / `Chats.stage` for that key, and a second `_call(..., project=root)` runs in the project folder
  with `--tools Read,Grep,Glob`, the same `--allowedTools`, `--disallowedTools` built from `PROJECT_DENY`
  (`.env*`, keys, `*secret*`, `*credential*`, `.git/**`, `node_modules/**`, for each tool) and
  `--permission-prompts none`, still `--safe-mode` / `--strict-mcp-config`; prompt + `PROJECT_NOTE`, text +
  "Look up in the project: <look_for>", `PROJECT_TIMEOUT` (600 s). The answer is stored with `searched = 1`
  (a column added to `asks` and `chats` by the `Store` start-up migration). The UI's `watchStage` polls
  `GET /ask` (pending entries carry `stage`) or the cheap `GET /chat?chat=N&stage=1` every 2 s while the POST is
  in flight, so the spinner switches to `STAGE_TEXT.project`; `searchedTag` adds "searched the project" to the
  answer's meta line. Line questions also get a `<definitions>` block (`_line_definitions`: Name/Attribute
  chains on the line's statement, only the header of an if/for/def, longest first, minus `self`/`cls` and the
  same function's locals, resolved with `definition.find_definition`; `_definition_code` gives a class's header
  and non-method body, a function's source or a few lines around an assignment; up to `ASK_DEFS` of
  `ASK_DEF_LINES` lines).
  **Right Shift + ,** (the `Comma` entry in `KEYS`) calls `askAboutCurrentLine`: `blameTarget()` gives the
  current step's line or the ghost's (same rule as blame); if that line's `#src-<n>` row is showing for
  `state.detail`, it goes through `askAboutCodeLine` (which now returns true when it opened the tab), else, or
  if `/ask/node` finds no call, `openChat` (the whole-request tab). With the panel open it closes it.
  On the collector, `Asks.ask` finds the node together with its ancestors (`chain`, outermost first) and
  `build_ask_input` adds, after `</call>`, a `<class>` block (`_class_context`: the innermost `ClassDef` around
  the function, its decorators and header plus the body statements that aren't methods, up to
  `ASK_CLASS_LINES`, and the method names with lines) and a `<callers>` block (up to `ASK_CALLERS`, nearest
  first: each caller's args and the lines `ASK_CALLER_WINDOW` either side of the call site, marked `>>`;
  `_call_site` takes the caller's last `seq` entry before the child's first step number). `ASK_PROMPT` tells
  Claude to trace names from elsewhere (like `self.context`) through these and to use Django/DRF knowledge,
  saying so, for unrecorded framework code.
  Neither button is put on an empty line (no text in its `.code`); hovering one takes them off the line before.
  **Shift + C** (a capture `keydown` listener after the ghost section; either Shift, not while typing or
  with Ctrl / Alt / Meta) calls `writeLineComment` for the ghost's line (`ghost.file` / `ghost.line`; refused
  with a toast when that row is empty) while the ghost is on, otherwise the current step's line
  (`currentStep()`, its node's file). `seq` is the current step when it's in the same file. A line that
  already has a comment gets a toast instead. With no line to use, the key is left alone.
* **Explorer** (`revealInTree`, `/tree`): read-only project tree following the viewer.

### Walkthrough and its player

The walkthrough (`/walkthrough`) is written by Claude as sections per call node with lines that point at
code lines. `walkPlan(d)` maps each walkthrough line to the step it ran as. The player (`walkPlay` state,
`tickWalk` every 100 ms) moves through `walkStops()`: per walkthrough line with the code panel closed;
per code line in execution order with it open. With it open, `walkStops` also adds:

* **return stops** (`rid` like `"34>38:0"`, from `returnStops`), so play comes back to the calling line
  like Next does;
* **repeated calls** (`rid` like `"dup:<node>:<i>"`, `alt.seq`): Claude often writes one section for a
  function that ran several times, so the other calls of a described function (same `fn` + `file`, no
  section of their own) get a stop per code line, attached to the matching line of the described call.

`walkStopAt` identifies a stop by walkthrough key, sub-line and `rid`; `goWalkStop` shows it
(`syncWalkToCode` for ordinary stops, `goRetStop` / `goStep` for the others). `stepWalk(delta, over)`
handles ↑ / ↓; with `over` (Ctrl/⌘) it asks `overTarget` (shared with the code panel's Ctrl+click on
Prev / Next, `stepOverBy`, which works on plain steps and does a normal step on a return stop) for the
target: it skips stops inside calls made from the current function (and, here, the return stops back to
it), and loops, using the file's `loops` from `/source` (`[start, end]` of every `for` / `while`,
`App._loops`, cached per file). Forward from a line inside loops it passes every stop of the current call
inside the innermost one (and everything those lines call); back from inside a loop it goes to the start of
that loop's run (`loopStart`), and back onto a line inside a loop that doesn't hold the current line (just
after a loop) it goes to the start of the outermost such loop. `playWalkFrom(d, key, paused)` starts the player; the
start buttons pass `paused = !walkAuto` (the Autoplay toggle, `toggleWalkAuto`), so with Autoplay off
they only move to the line and wait.

The play bar (`#walk-bar`, `walkBarHTML` / `paintWalkBar`) is `position: sticky` in `#tab-body`, with
`top` set to the tabs' height (`tabsH()`) so it sticks just below the sticky tabs. `syncWalkStuck()` (on
`#detail` scroll and every `paintWalkBar`) adds `.stuck` once it sits there; `.stuck` widens it over the tab
body's 20px side padding (negative margins) and squares the corners, with a short CSS transition. It also
toggles `.wide` on `.walk`, which does the same to the top-level `.walk-sec` cards (their padding stays, so
the text gets the extra width). `scrollWalkTo(el)` scrolls only `#detail` to centre the playing line in the
space below the tabs and the bar (`scrollIntoView` would also scroll the page around it); while the bar is
`.stuck` it never scrolls above the bar's stick point (from `.walk`'s top minus the bar's height and margin),
so the bar stays pinned.

## Working on it

* UI-only change: reload the page. Collector or agent change: `../scripts/stop_tracer.sh` then
  `../scripts/start_tracer.sh --lines`.
* To test without touching the running services (7070 / 8000 / 4200), run a second collector on a copy
  of the data: `bin/tracer serve --port 7071 --data-dir <copy of data/>`.
* AI calls use your Claude plan; avoid triggering them in tests (use cached results or a stub).
* After any change, update this file and the [README](README.md).
