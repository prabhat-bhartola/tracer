# Tracer

See what happens inside your Django backend for every API call. No debugger, and no changes to the backend's code.

How it works inside (the agent, the collector, the UI and how they fit together) is in [ARCHITECTURE.md](ARCHITECTURE.md).

For each request it shows:

- **Every SQL statement**, in order, with its duration, the row count, the exact line in your code that triggered it, and the **rows it returned** (first 20)
- **Tables touched**, with the operations run on each (SELECT / INSERT / UPDATE / DELETE)
- **Where it's defined**: the view method that handled the request and the line in `urls.py` that registers its route
- **Files this API touches**: every project file whose code ran, with its functions, calls, SQL count and own time
- **Layout**: like IntelliJ, the request list, request details, code panel and Claude chat are separate rounded panels. The code panel opens under the top bar and the details make room for it; the Claude chat opens below the details, which shrink to fit. The code panel header is icon-only (hover an icon for its name), doesn't repeat the file path (that's in the path bar just below it), and shows the current step (e.g. `Step 21/30 · get`); type a number into the step box and press Enter to jump to that step. **Next** / **Prev** step like a debugger: after a function returns, Next first comes back to the line that called it (the header shows `· back from <function>` and the step that made the call), and only the next Next goes on to the following line; Prev goes back through the same stops.
- **Open any file reference** (call tree, flowchart boxes, SQL origins, walkthrough lines, the lists above) in **VS Code** at that line, or in a **side panel** inside the tracer (the line you clicked from stays where it was on screen and flashes briefly, even though the details get narrower). The side panel is resizable by dragging its left edge, up to the full window (double-click resets it; the square icon opens it full page over the whole window, like the flowchart; Esc or the icon again exits), collapses with ✕ or Esc and reopens from the **Code** tab on the right edge where you left it, and marks the lines that ran in this request when traced with `--lines`.
  - **Reading aids**: select text to highlight every match in the file, with ticks on the right edge (Esc or a plain click clears).
  - **Calls and jumps**: a line that goes into a function and comes back has a small rounded arrow before its line number (hover it to see which functions it goes into). When the next step is in another file, the part of the current line that takes it there is boxed: the call (for a class's `__init__`, the class name; when the function it goes into is reached through a library, like Django's middleware chain, the call on the line that leads there), or the `return` that goes back to the caller in another file. Hover the line to see where the next step goes.
  - **Path bar**: a thin bar above the code always shows the current `file:line` and function, and on its right every step that ran this line, with the one you're on highlighted. Click a step to go to it. Lines that ran very often show the 400 steps around the current one (with the total). Line-number gutters still truncate their step lists; the path bar is where to see them all.
  - **Stack calls** (code panel header, on by default, remembered): when a step goes into a function, it opens as a new viewer on top of the function that called it instead of replacing it. The new viewer has its own path bar on top (file path, function and the caller's step at the call), and covers its caller up to the caller's line numbers, which stay in view on the left (with the calling line marked). It keeps stacking for calls inside calls, each newer viewer opening just below the path bar of the one before it, so every path bar stays in view; it starts from the endpoint's own code when the step is inside it. Click a caller's line numbers to go back to the line where it made the call; returning from a function closes its viewer. The code panel's header and buttons stay on top, on the original viewer. Only the top viewer is see-through (95% opacity, so the caller shows through faintly); the ones under it are solid. Stacking is quick and nothing under your eyes moves: when you step in, the caller keeps every line exactly where it was on screen (including its comment rows and step numbers) and the new function fades in on top (about a fifth of a second; nothing moves or changes size, so nothing jitters); when you step back out, it fades away over the caller and the caller's code stays where it was. The request's files are loaded in the background when the code panel opens, and its biggest files are drawn ahead of time while the browser is idle, so stepping into another file doesn't wait. Files you've visited are kept drawn, so going back to one is quick, and rows off screen aren't drawn until they come near the view. If a file still takes a moment (fetched or drawn for the first time), an **Opening file…** loader shows over the code until it's ready, and the new viewer then eases in.
  - **SQL panel**: the SQL the current line ran, with its tables, time, row count and the rows that came back, opens at the bottom of the code panel (the code gets shorter), like the Claude panel under the request details. Open it from the **SQL** tab at the bottom of the code (it shows how many statements the current line ran) and resize it by dragging its top edge; **Open in SQL tab** jumps to the statement in the SQL tab for EXPLAIN and the full call stack. With **Auto SQL** on (code panel header, remembered), it opens by itself on lines that ran SQL while you play the walkthrough or step through the code, and closes again on the next line without SQL; one you opened yourself stays open. When a line ran several times (a loop), each run shows its own statements when they split evenly; otherwise all of that line's statements are shown with a note. The header toggles (Stack calls, Comments, Auto SQL, Auto-open) show only their icons; hover one for its name.
  - **Comments** (button in the code panel header): Claude's explanations shown above code lines, like an IDE's inline hints: an overview of each function that ran (above its decorators), and what its loops, unclear variables (like `m_type`, `v_type`), important calls and conditions mean in business terms, using the recorded values to say what the variables hold. They are extra rows without line numbers, so the file's own line numbers carry on unchanged, and they aren't copied when you select code. The first click writes them for the functions in the open file that ran in this request (Claude Code, counts toward your plan); after that it only shows or hides them, and the choice is remembered. Files with functions that have no comments yet show a **Write comments** button at the top. Comments are saved per function and reused by every request until that function's code changes.
  - **Values column** (the `{ }` icon in the code panel header, collapsible and resizable, on the right of the code): with `--lines`, names that were given a value in the functions that ran are underlined. Click one to see every value it had in that call, newest first, in full as an expandable tree (nested dicts and lists, model objects with all their fields). Each entry says which line set it (click to jump there); if the function ran several times, pick the call from the dropdown. Passwords, tokens and similar keys are masked at every level. Traces recorded before this was added show the short descriptions instead.
  - **File explorer** (the folder icon in the code panel header, collapsible and resizable): the whole project folder, read-only, with a green dot on files and folders that ran in this request. It follows the viewer: whenever the panel moves to another file (step into, Prev/Next, Step out, a file icon), the explorer opens its folder and highlights it. Click a file to read it.
  - **Step numbers** (with `--lines`): every line that ran is numbered in the order it ran across the whole request (a line that ran more than once shows its first step and how many more times it ran, e.g. `26 +3`; hover for all). Click a number to jump to that step; the ‹ › arrows step to the previous or next line that ran anywhere in the request, opening other files as execution moves in and out of calls. The **‹ ›** icons in the panel header do the same from the current step (or from the line shown, if no step is picked yet).
  - **Ctrl+click** (⌘+click on macOS) a call to step into the function it ran, at its first executed line. **Step out** returns to the line that called the current function.
  - **Go to definition**: Ctrl+click (⌘+click) any other name, such as `CUSTOMERAPP` in `Platforms.CUSTOMERAPP`, to open where it's defined; **Step out** comes back. It reads the code (nothing is run): local variables and arguments, names defined or imported in the file, imports followed into other project files, class attributes and methods (also from project base classes) and `self.x`. Names from outside the project (Django, the standard library, built-ins) show a short note instead.
- **Request list** can be resized by dragging its right edge (double-click resets) and closed with ✕ to give the trace the full width; the » button on the left edge of the screen brings it back. The **top bar** (filters, search, Requests / Endpoints) hides the same way with ✕ at its right end, giving its height to the details and code; the small » tab on the right edge of the screen brings it back, and the panels then keep the same gap at the top as at the bottom. Both choices are remembered. **Clear traces** (in the list header) deletes all captured traces, and the trash icon that shows when you hover a request deletes just that one, with its values, questions and chats (both ask first).
- **Indexes**: the plan for each statement (`EXPLAIN`), which index was used, sequential scans, and every index defined on each table
- **Flowchart and call tree** of your project's functions that ran (views, services, serializers, middleware). Django and library code are skipped. The flowchart can be expanded to the full window.
- **API summaries** (automatic): first in plain business terms (when the app calls it and why: what question it answers or what it changes for the user), then the technical flow of a request through it, at the top of the Overview tab and in the Endpoints list. Written once per endpoint the first time it is traced. **Regenerate** refreshes it after the code changes.
- **Function breakdowns** (on demand): each function's purpose, steps, database reads and writes, what it returns, and notes. Shown under each function in the call tree and when you hover a box in the flowchart.
- **Table summaries** (automatic): for every table a request touches: what it's for, what one row represents, every column explained (with its Django type and PK / FK → table / unique / null labels), its relationships to other tables in both directions, and the business rules in the model. Shown on the Tables & indexes cards and when you hover a table in the flowchart. Written once per table and refreshed automatically if the model changes.
- **Walkthrough** (on demand, needs `--lines`): every line that ran in a request explained in plain language with the real values, for example "pk was read from the URL as 3 and checked: passed" or "invoice check: failed, returned 400". It's in its own tab. Functions are nested like threaded comments: a function a line calls is shown right under that line, so reading top to bottom follows the order the code ran, with a line down the left; click that line or the −/+ next to a function to collapse or expand it.
  - **Play**: the play bar above the walkthrough stays pinned at the top when you scroll down (over the tabs), and once pinned it spreads to the full width of the pane with square corners, and so do the walkthrough's section cards below it (the buttons and text stay where they were); scrolling back up returns them to cards. It reads the walkthrough line by line, top to bottom as listed (the order the code ran, so the code panel only moves forward), at reading speed (the **Speed** slider goes from 0.5× to 3×), highlighting each line and scrolling to it. **Play from start** begins at the first line; **Play from endpoint** begins where the endpoint's own code got the request (the view's `get`/`post`/… or the view function), skipping the middleware, authentication and permission checks that run first. Hover a line and click its ▶ to play from there. The **Autoplay** toggle (the loop icon next to **Play from endpoint**, on by default, remembered) decides what those buttons do: on, play carries on by itself; off, they go to that line and wait, so you move with ↑ / ↓ (Ctrl+↑ / ↓ to step over) like a debugger, and **Resume** or Space plays from there. Turning Autoplay off while playing pauses. The playing line shows the seconds left before it moves on, after its text. Keys (on the Walkthrough tab): **Space** plays or pauses, holding **Space** reads 1.5× faster while held, **Shift+<** / **Shift+>** change the speed by 0.25, and **↑** / **↓** pause and move one line up or down. If the code panel is open, it follows along one code line at a time: a walkthrough line that covers several code lines (the line's count shows which, like `2/3 · 1s`) plays each of them in turn, in the order they ran, sharing that line's reading time (at least about a second each), and ↑ / ↓ move by code line too. When a walkthrough line's code lines come on both sides of a call, play goes through the called function and then comes back to that line, like stepping back out to the caller. Like **Next** in the code panel, whenever play comes back from a function it first stops (about a second) on the line that called it, with `back ·` in the line's countdown and `· back from <function>` in the code panel header, before going on to the next line; ↑ / ↓ go through these stops too. **Ctrl+↑ / Ctrl+↓** (⌘ on a Mac) step over: they move to the next or previous line of the same function without going into the functions the current line calls. When the walkthrough describes a function once but it ran several times ("called twice more"), play goes through its other calls too, code line by code line, with `again ·` in the countdown of the walkthrough line that describes it. The code stays centred on the playing line (unless it's near the top or end of the file) and moves to the step it ran as (opening other files and the folder in the file explorer as needed), and if its values column is open, the column shows what that line changed (and the other variables of that call at that point). With the code panel closed, play goes one walkthrough line at a time. **Auto-open** in the code panel's header makes the code panel open by itself whenever the walkthrough starts playing (the choice is remembered).
- **Chat with Claude** (the **Claude** tab at the bottom center of the request details): a panel slides up over the request details (drag its top edge to resize; ✕ or Esc closes it) with two tabs. Type in the box at the bottom (it grows with your text, up to 8 lines); **Enter** adds a line, **Ctrl+Enter** (⌘+Enter on a Mac) or the **Ask** button sends.
  - **Whole request**: ask anything about the endpoint, as a real conversation with follow-ups. Chips above the text box choose what Claude gets from the recording, each with its size: **Request & response**, **Function source** (which lines ran, arguments), **Call timeline** (start/end times), **Variable values** (full, with `--lines`), **SQL statements** (timings, rows), **API summary** and **Walkthrough**. Parts with nothing recorded are greyed out. The eye icon on a chip shows exactly what that part sends, as text in the code panel (Prev/Next or any file link goes back to the code). The choice is fixed once a conversation starts (start a **New chat** to change it), and your last choice is remembered for the next one. Conversations are saved with the request; **New chat** starts over (earlier ones stay saved).
  - **This line**: opened from the Claude icon next to a walkthrough line. Type a question, or send nothing for a deeper explanation. Claude gets the line and its explanation, the function's source, the full values its variables had, its SQL and the request/response, and gives one answer. Lines with answers show a dot on the icon, and reopening shows them.
- All of these are written by Claude Code from your source code, using your Claude plan (no API bill), with **bold**, *italics* and `code` highlights to make them easier to skim. Summaries written before this was added stay plain until you regenerate them.
- **Things to look at**: automatic checks on every request, grouped by area and marked *Problem*, *Worth a look* or *Good to know*:
  - **Database:** N+1 queries, duplicates, slow statements, sequential scans on big tables (missing indexes), large result sets, LIMIT without ORDER BY, filters that can't use an index, fetching many columns, row locks, long transactions
  - **Speed:** slow requests (with a time breakdown), Python hot spots, too many queries, external HTTP calls (slow, failed or repeated), slow database connection setup
  - **Memory:** memory growth per request, possible memory leaks across calls, large responses, many rows loaded into Python
  - **Safety:** writes on GET, writes outside a transaction, possible SQL injection, sensitive fields in responses, errors reported with status 200, data read without a logged-in user, exceptions raised and caught (with `--lines`), errors and warnings logged
- **Request and response**: headers and bodies. Secrets are masked.
- **Endpoints view**: every endpoint you've hit, with call counts, average and max time, and SQL counts
- **Method filter** with several methods at once (e.g. POST + PUT + PATCH)
- **Run all AI** (next to Export): runs every AI step that's still missing for the request (API summary, table summaries, function breakdowns, walkthrough, code comments for every function that ran) in one click and skips the ones already done; the marks next to it show what's done. While anything is still missing, low waves move along the bottom of the button; when you click it they rise and speed up, and once everything is written they sink away within about a second, and a green ✓ on the button shows that every AI summary for the request is written.
- **Export** any trace as Markdown (endpoint documentation) or JSON

## How it works

```
 Angular app ──► bajrang (runserver) ──► PostgreSQL
                   │  agent loaded by the launcher
                   │  (hooks Django's request handler + SQL execute wrapper
                   │   + Python's profiler, limited to the project folder)
                   ▼
              collector :7070 ──► SQLite (data/traces.db)
                   │   └──────► PostgreSQL: EXPLAIN + index catalog (read-only)
                   ▼
              browser UI http://127.0.0.1:7070
```

`tracer run` puts a `sitecustomize.py` on `PYTHONPATH` before starting your command. Python loads it automatically. It patches Django in memory once Django is imported. Nothing is written to the backend's folder or its virtualenv, and starting the backend normally (without `tracer run`) is untouched.

## Usage

One-time setup:

1. The collector has its own venv with `psycopg` (for `EXPLAIN`). `bin/tracer` uses it automatically.

   ```bash
   cd ~/Documents/md/repositories/endpoint-tracer
   ~/.pyenv/versions/3.11.18/bin/python -m venv venv && venv/bin/pip install "psycopg[binary]"
   ```

2. For function summaries, sign in to the Claude Code CLI once with your Claude account. It's installed at `~/.local/bin/claude`:

   ```bash
   ~/.local/bin/claude
   ```

Terminal 1, the collector and UI:

```bash
cd ~/Documents/md/repositories/endpoint-tracer
bin/tracer serve
```

Terminal 2, the backend. Use your usual command, prefixed with `tracer run --`:

```bash
cd ~/Documents/md/repositories/bajrang
../endpoint-tracer/bin/tracer run -- venv/bin/python manage.py runserver
```

Open http://127.0.0.1:7070 and use the frontend as usual. Requests appear live.

### Options

| Option / env var | Effect |
|---|---|
| `tracer run --no-calls` | Record SQL only, with no call tree or flowchart. Lowest overhead. |
| `tracer run --lines` | Also record every executed line and the variable values it set, which enables the Walkthrough tab. Slower, so it's off by default. While it's on, a Python debugger can't be attached to the backend. |
| `tracer run --app NAME` | Name shown in the UI (default: the folder name) |
| `tracer run --collector URL` | Collector address (default `http://127.0.0.1:7070`) |
| `tracer serve --port N` | UI/collector port |
| `TRACER_EXCLUDE` | Comma-separated path prefixes to skip (default `/static/,/media/,/favicon.ico,/metrics,/__debug__/`) |
| `TRACER_MAX_NODES` | Maximum call-tree nodes per request (default 5000) |
| `TRACER_MAX_SEQ_EVENTS` | Executed lines numbered per request with `--lines` (default 50000) |
| `TRACER_VALUE_DEPTH` | How many levels deep a value is captured for the values column (default 8) |
| `TRACER_VALUE_ITEMS` | Items per list / keys per dict or object captured (default 200; the rest show as "+N more") |
| `TRACER_VALUE_STR` | Characters kept per string (default 5000) |
| `TRACER_VALUE_KB` | Size limit per captured value, in KB (default 50) |
| `TRACER_VALUES_TOTAL_MB` | Size limit for all full values in one request, in MB (default 25; after that only short descriptions are kept) |
| `TRACER_ASK_TIMEOUT` | Seconds to wait for an answer when you ask Claude about a walkthrough line (default 300) |
| `TRACER_CHAT_TIMEOUT` | Seconds to wait for an answer in the whole-request chat (default 600) |
| `TRACER_MAX_ROWS` | Returned rows stored per SQL statement (default 20; the total count is always shown) |
| `TRACER_AI_MODEL` | Claude Code model for summaries: `sonnet` (default), `haiku` or `opus` |
| `TRACER_CODE_BIN` | Path to VS Code's `code` command for the VS Code icons (default: found on PATH, else `/snap/bin/code`) |
| `TRACER_CLAUDE_BIN` | Path to the `claude` CLI (default: found on PATH, else `~/.local/bin/claude`) |

## Safety notes

- **Use it locally only.** Call tracing adds overhead to every Python call in the request, so traced requests are slower than normal. The timings are good for comparing endpoints with each other, not as absolute production numbers. Use `--no-calls` for closer-to-real SQL timings.
- **`EXPLAIN` runs against the database the backend uses**, automatically for each new statement shape (for the missing-index check) and when you click EXPLAIN. For `bajrang` that is currently the staging RDS from `.env`. Every statement runs inside a `READ ONLY` transaction that is rolled back:
  - Plain **EXPLAIN** only plans the query. It never executes it, even for UPDATE or DELETE.
  - **EXPLAIN ANALYZE** really executes the query to get actual timings. It is opt-in (a button) and only offered for SELECT statements. The read-only transaction blocks writes.
  - Plans reflect the data at the moment you click, not at the moment the request ran.
- The DB password (if Django has one in settings) is sent only to a collector on `localhost` and kept in its memory. It is never written to disk.
- `Authorization` and cookie headers, and body fields named like password, token, secret, otp or pin, are masked before storage. Returned-row columns with names like these are masked too.
- **Summaries send source code to Claude** through the Claude Code CLI: function breakdowns, walkthroughs, code comments, line questions and chats only when you use them, and API and table summaries automatically, once per new endpoint or table. Walkthroughs, line questions and chats also send the variable values recorded with `--lines`, the request and response bodies, and the SQL, because they describe what actually happened. Code comments send the source and arguments of the functions that ran and the values their lines set (no request or response bodies, no SQL). Values of variables named like password, token, secret, otp or pin are masked. Values are described without running your objects' own code, so QuerySets aren't evaluated and lazy objects aren't loaded. What's sent: the source of the project functions that ran, the route and view name, the call outline and the table names. Request bodies, headers and returned rows are never sent. The CLI runs with no tools and none of your Claude Code customizations, from an empty folder, so it can't read files or run commands. Usage counts toward your Claude plan's limits. Each summary is cached by a hash of the function's source, so a function is summarized only once until its code changes.
- The side panel and its explorer show files inside the backend's project folder only, read-only. Folders such as `venv`, `.git`, `node_modules` and `__pycache__` are skipped, and files that usually hold secrets (`.env*`, `*.pem`, `*.key`, SSH keys, names containing "secret" or "credential") are listed with a 🔒 but never shown. The collector listens on `127.0.0.1` only, and other websites can't trigger the VS Code action.
- Traces are stored in `data/traces.db`. The **Clear traces** button in the request list header deletes them all, and the trash icon on a request deletes just that one (both after a confirmation).

## Limitations

- Django on WSGI (`runserver`, gunicorn). ASGI/async views and Celery tasks aren't traced yet.
- Call trees use `sys.setprofile`. That works on Python 3.11, and on newer versions too. Generator and comprehension frames are folded into their parent function.
- Very large requests are capped (5000 call nodes, 3000 statements). The UI says when a trace was truncated.
