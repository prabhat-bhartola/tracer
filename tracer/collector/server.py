"""Collector + web UI server (standard library HTTP server; psycopg only for EXPLAIN)."""
import ast
import json
import mimetypes
import os
import queue
import re
import shutil
import subprocess
import sys
import threading
import time
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from .checks import findings
from .definition import NotFoundHere, call_hints, find_definition
from .ai import AIError, Asks, Chats, CodeComments, LineComments, Summarizer, TableSummarizer, Walkthroughs, endpoint_key, endpoint_summary_stale, _parse, _route
from .analysis import analyze_request, operation, tables_in  # noqa: F401
from .explain import ExplainError, Explainer
from .markdown import endpoint_markdown

UI_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "ui")


class Hub:
    """Fan-out of new request summaries to SSE listeners."""

    def __init__(self):
        self.listeners = set()
        self.lock = threading.Lock()

    def subscribe(self):
        q = queue.Queue(maxsize=500)
        with self.lock:
            self.listeners.add(q)
        return q

    def unsubscribe(self, q):
        with self.lock:
            self.listeners.discard(q)

    def publish(self, event, data):
        with self.lock:
            for q in list(self.listeners):
                try:
                    q.put_nowait((event, data))
                except queue.Full:
                    pass


class App:
    def __init__(self, data_dir):
        from .store import Store

        self.store = Store(data_dir)
        self.explainer = Explainer()
        self.summarizer = Summarizer(self.store)
        self.table_summaries = TableSummarizer(self.store, self.summarizer._call)
        self.walkthroughs = Walkthroughs(self.store, self.summarizer._call)
        self.comments = CodeComments(self.store, self.summarizer._call)
        self.line_comments = LineComments(self.store, self.summarizer._call)
        self.asks = Asks(self.store, self.summarizer._call)
        self.chats = Chats(self.store, self.summarizer._call, self._chat_summaries)
        self.tables_queued = set()
        self.hub = Hub()
        self.agents = {}  # app -> {"project_root", "last_seen", "dbs": [aliases]}
        self.endpoint_queue = queue.Queue()
        self.endpoint_queued = set()
        threading.Thread(target=self._endpoint_worker, name="endpoint-summaries", daemon=True).start()
        self.explain_queue = queue.Queue()
        threading.Thread(target=self._explain_worker, name="auto-explain", daemon=True).start()

    def _explain_worker(self):
        while True:
            name, data = self.explain_queue.get()
            try:
                self._auto_explain(name, data)
            except Exception as exc:
                sys.stderr.write("[collector] automatic EXPLAIN failed: %r\n" % (exc,))

    # -------------------------------------------------------------- endpoint summaries

    def queue_endpoint_summary(self, name, data):
        """Called for every captured request; cheap. The worker decides whether a summary is needed."""
        if not data.get("calls"):
            return
        route = (data.get("resolver") or {}).get("route") or data["request"]["path"]
        key = endpoint_key(name, data["request"]["method"], route)
        hit = self.store.get_ai([key]).get(key)
        if key in self.endpoint_queued or (hit and not endpoint_summary_stale(hit)):
            return
        self.endpoint_queued.add(key)
        self.endpoint_queue.put(("endpoint", key, name, data))

    def queue_table_summaries(self, name, data):
        """Queue the tables a request touched; the worker summarizes the ones without a summary."""
        tables = sorted({t for q in data.get("queries") or [] for t in tables_in(q.get("sql"))})
        tables = [t for t in tables if (name, t) not in self.tables_queued]
        if not tables or not data.get("project_root"):
            return
        self.tables_queued.update((name, t) for t in tables)
        self.endpoint_queue.put(("tables", tables, name, data))

    def _endpoint_worker(self):
        while True:
            kind, key, name, data = self.endpoint_queue.get()
            if kind == "tables":
                tables = key
                try:
                    from .ai import cli_logged_in, find_cli
                    todo = self.table_summaries.missing(name, tables, data.get("project_root"))
                    if todo and find_cli() and cli_logged_in() is not False:
                        self.hub.publish("table_summary", {"app": name, "tables": todo, "state": "generating"})
                        try:
                            self.table_summaries.generate(name, todo, data.get("project_root"))
                        except AIError as exc:
                            sys.stderr.write("[collector] table summaries failed for %s: %s\n" % (", ".join(todo), exc))
                        self.hub.publish("table_summary", {"app": name, "tables": todo, "state": "done"})
                except Exception as exc:
                    sys.stderr.write("[collector] table summary error: %r\n" % (exc,))
                finally:
                    self.tables_queued.difference_update((name, t) for t in tables)
                continue
            try:
                if self.summarizer.wants_endpoint_summary(name, data):
                    self.hub.publish("endpoint_summary", {"key": key, "state": "generating"})
                    try:
                        self.summarizer.generate_endpoint(name, data)
                    except AIError as exc:
                        sys.stderr.write("[collector] endpoint summary failed for %s: %s\n" % (key, exc))
                    self.hub.publish("endpoint_summary", {"key": key, "state": "done"})
            except Exception as exc:
                sys.stderr.write("[collector] endpoint summary error: %r\n" % (exc,))
            finally:
                self.endpoint_queued.discard(key)

    # -------------------------------------------------------------- helpers

    def _chat_summaries(self, app, data):
        """Summaries already written about this request, for the whole-request chat context."""
        out = []
        api_sum = self.summarizer.endpoint_cached(app, data["request"]["method"], _route(data)).get("summary")
        out.append(("api_summary", "Summary of this endpoint (written earlier)", json.dumps(api_sum, ensure_ascii=False) if api_sum else ""))
        walk = self.store.get_ai(["walk:" + data["id"]]).get("walk:" + data["id"])
        out.append(("walkthrough", "Line-by-line walkthrough of this request (written earlier)", walk["text"] if walk else ""))
        return out

    def load(self, req_id):
        app, data = self.store.get_request(req_id)
        if data is None:
            raise NotFound("request not found")
        return app, data

    def explain_one(self, app, data, q_idx, analyze=False, use_cache=True):
        if use_cache:
            cached = self.store.get_explain(data["id"], q_idx, analyze)
            if cached is not None:
                return cached
        queries = data.get("queries") or []
        if q_idx < 0 or q_idx >= len(queries):
            raise NotFound("query not found")
        try:
            plan = self.explainer.explain(app, queries[q_idx], analyze=analyze)
            result = {"plan": plan, "error": None}
        except ExplainError as exc:
            result = {"plan": None, "error": str(exc)}
            if result["error"].startswith(("No database settings", "psycopg is not installed", "The backend's database")):
                return result  # don't cache configuration problems
        self.store.put_explain(data["id"], q_idx, analyze, result["plan"], result["error"])
        return result

    def explain_all(self, app, data):
        """Explain each distinct statement once (identical SQL shares a plan)."""
        seen = {}
        results = {}
        cached = self.store.explains_for(data["id"])
        for q in data.get("queries") or []:
            if q["i"] in cached:
                results[q["i"]] = cached[q["i"]]
                continue
            key = q.get("full") or ("#", q["i"])
            if key in seen:
                results[q["i"]] = seen[key]
                self.store.put_explain(data["id"], q["i"], False, seen[key]["plan"], seen[key]["error"])
                continue
            if operation(q.get("sql")) not in ("SELECT", "INSERT", "UPDATE", "DELETE"):
                continue
            res = self.explain_one(app, data, q["i"], analyze=False)
            seen[key] = res
            results[q["i"]] = res
            err = res.get("error") or ""
            if err.startswith(("Could not connect", "No database settings", "psycopg is not installed",
                               "The backend's database")):
                raise ExplainError(err)  # same problem for every statement; stop early
        return results

    def detail(self, req_id):
        app, data = self.load(req_id)
        explains = self.store.explains_for(req_id)
        data["analysis"] = analyze_request(data, explains)
        data["app"] = app
        data["explained"] = {str(k): {"error": v["error"], "analyze": v.get("analyze", False)}
                             for k, v in explains.items()}
        data["db_available"] = self.explainer.has_db(app)
        route = (data.get("resolver") or {}).get("route") or data["request"]["path"]
        history = self.store.memory_history(app, data["request"]["method"], route)
        history = [h for h in history if h["ts"] <= data["ts"]]
        table_rows = self.store.get_table_rows(app, [t["table"] for t in data["analysis"]["tables"]])
        data["analysis"]["findings"] = findings(data, data["analysis"], explains, history, table_rows)
        return data

    # -------------------------------------------------------------- automatic EXPLAIN (for missing-index checks)

    def queue_auto_explain(self, name, data):
        if self.explainer.has_db(name) and data.get("queries"):
            self.explain_queue.put((name, data))

    def _auto_explain(self, name, data):
        from .analysis import operation
        queries = data.get("queries") or []
        by_template = {}
        for q in queries:
            if q.get("many") or not q.get("full") or operation(q.get("sql")) not in ("SELECT", "UPDATE", "DELETE"):
                continue
            by_template.setdefault(q["sql"], []).append(q)
        cached = self.store.get_plans(name, by_template)
        for template, group in by_template.items():
            hit = cached.get(template)
            if hit is None:
                try:
                    plan, error = self.explainer.explain(name, group[0]), None
                except ExplainError as exc:
                    message = str(exc)
                    if message.startswith(("No database settings", "psycopg is not installed", "The backend's database",
                                           "Could not connect")):
                        return  # same problem for every statement
                    plan, error = None, message
                self.store.put_plan(name, template, plan, error)
                hit = {"plan": plan, "error": error}
            for q in group:
                if self.store.get_explain(data["id"], q["i"], False) is None:
                    self.store.put_explain(data["id"], q["i"], False, hit["plan"], hit["error"])
        tables = sorted({t for q in queries for t in tables_in(q.get("sql"))})
        known = self.store.get_table_rows(name, tables)
        missing = [t for t in tables if t not in known]
        if missing:
            try:
                info = self.explainer.indexes(name, missing)
                self.store.put_table_rows(name, {t: (v.get("estimated_rows") if v.get("estimated_rows") is not None else -1)
                                                 for t, v in info.items()})
            except ExplainError:
                pass
        self.hub.publish("findings", {"id": data["id"]})

    # -------------------------------------------------------------- source files (side panel, VS Code)

    @staticmethod
    def _trace_files(data):
        """Project files a trace refers to. Only these can be shown or opened, nothing else on disk."""
        files = set()

        def walk(node):
            for c in node.get("children") or []:
                if c.get("file"):
                    files.add(c["file"])
                walk(c)
        walk(data.get("calls") or {})
        for q in data.get("queries") or []:
            for frame in q.get("stack") or []:
                files.add(frame[0])
        res = data.get("resolver") or {}
        for key in ("view_loc", "url_loc"):
            if res.get(key):
                files.add(res[key][0])
        return files

    def resolve_file(self, req_id, rel):
        """A project file that may be shown: inside the project folder, not in a skipped folder (venv, .git...)
        and not a file that usually holds secrets (.env, keys, credentials)."""
        _, data = self.load(req_id)
        root = data.get("project_root")
        if not root:
            raise NotFound("This trace was recorded before file links were added. Call the endpoint again.")
        root = os.path.realpath(root)
        full = os.path.realpath(os.path.join(root, rel))
        if not full.startswith(root + os.sep):
            raise NotFound("%s isn't inside the project folder" % rel)
        if not os.path.isfile(full):
            raise NotFound("%s doesn't exist (any more)" % rel)
        parts = os.path.relpath(full, root).split(os.sep)
        if any(_skip_dir(p) for p in parts[:-1]):
            raise NotFound("%s is inside a folder the tracer doesn't show" % rel)
        if _secret_file(parts):
            raise NotFound("%s usually holds secrets, so the tracer won't show it. Open it in your editor instead." % rel)
        return data, full

    def project_tree(self, req_id):
        """Every file in the project folder, for the side panel's explorer (read-only)."""
        _, data = self.load(req_id)
        root = data.get("project_root")
        if not root:
            raise NotFound("This trace was recorded before file links were added. Call the endpoint again.")
        root = os.path.realpath(root)
        files, truncated = [], False
        for dirpath, dirnames, filenames in os.walk(root):
            dirnames[:] = sorted(d for d in dirnames if not _skip_dir(d)
                                 and not os.path.exists(os.path.join(dirpath, d, "pyvenv.cfg")))
            rel_dir = os.path.relpath(dirpath, root)
            for name in sorted(filenames):
                if name.endswith((".pyc", ".pyo")):
                    continue
                rel = name if rel_dir == "." else os.path.join(rel_dir, name)
                files.append([rel, 1 if _secret_file(rel.split(os.sep)) else 0])
                if len(files) >= 20000:
                    truncated = True
                    break
            if truncated:
                break
        return {"root": os.path.basename(root), "files": files, "truncated": truncated,
                "traced": sorted(self._trace_files(data))}

    def source(self, req_id, rel):
        data, full = self.resolve_file(req_id, rel)
        if os.path.getsize(full) > 2_000_000:
            raise NotFound("%s is too large to show here; open it in VS Code" % rel)
        with open(full, "rb") as fh:
            raw = fh.read()
        if b"\0" in raw[:8192]:
            raise NotFound("%s is a binary file; open it in your editor instead" % rel)
        text = raw.decode("utf-8", errors="replace")
        ran = {}

        def walk(node):
            for c in node.get("children") or []:
                if c.get("file") == rel:
                    for line, count in (c.get("hits") or {}).items():
                        ran[int(line)] = ran.get(int(line), 0) + count
                walk(c)
        walk(data.get("calls") or {})
        return {"file": rel, "text": text, "ran": ran, "lines_recorded": bool(data.get("lines_recorded")),
                "hints": self._call_hints(data, full), "loops": self._loops(full)}

    _loop_cache = {}  # (path, mtime, size) -> loops

    def _loops(self, full):
        """[start, end] line ranges of the for / while loops in a Python file (with their else), so stepping
        over can skip a whole loop; [] if it can't be parsed."""
        if not full.endswith(".py"):
            return []
        st = os.stat(full)
        key = (full, st.st_mtime_ns, st.st_size)
        if key not in self._loop_cache:
            try:
                with open(full, "rb") as fh:
                    tree = ast.parse(fh.read())
                loops = sorted([n.lineno, n.end_lineno] for n in ast.walk(tree) if isinstance(n, (ast.For, ast.AsyncFor, ast.While)))
            except (SyntaxError, ValueError):
                loops = []
            if len(self._loop_cache) > 200:
                self._loop_cache.clear()
            self._loop_cache[key] = loops
        return self._loop_cache[key]

    _hint_cache = {}  # (path, mtime, size) -> hints

    def _call_hints(self, data, full):
        """Ghost parameter names for the calls in a Python file (see definition.call_hints); [] if unknown."""
        if not full.endswith(".py"):
            return []
        st = os.stat(full)
        key = (full, st.st_mtime_ns, st.st_size)
        if key not in self._hint_cache:
            root = os.path.realpath(data["project_root"])
            try:
                hints = call_hints(root, os.path.relpath(full, root))
            except Exception:  # a hint lookup must never break showing the file
                hints = []
            if len(self._hint_cache) > 200:
                self._hint_cache.clear()
            self._hint_cache[key] = hints
        return self._hint_cache[key]

    def definition(self, req_id, rel, line, name):
        """Where a name used on a line is defined (static, project files only)."""
        data, full = self.resolve_file(req_id, rel)
        root = os.path.realpath(data["project_root"])
        rel = os.path.relpath(full, root)
        try:
            found = find_definition(root, rel, line, name)
        except NotFoundHere as exc:
            return {"error": str(exc)}
        try:
            self.resolve_file(req_id, found["file"])
        except NotFound as exc:
            return {"error": str(exc)}
        return found

    def blame(self, req_id, rel, line):
        """Who last changed one line of a project file, like GitLens: git blame of the file as it is on disk
        (so uncommitted changes show as such), plus that commit's full message. {"error"} if there's no git
        history for it (not a git repository, git missing, a new file...)."""
        _, full = self.resolve_file(req_id, rel)
        folder, name = os.path.split(full)

        def git(*args):
            return subprocess.run(["git", "-C", folder, *args], capture_output=True, text=True, timeout=10,
                                  stdin=subprocess.DEVNULL)
        try:
            out = git("blame", "--porcelain", "-L", "%d,%d" % (line, line), "--", name)
        except FileNotFoundError:
            return {"error": "git isn't installed, so there's no blame to show."}
        except subprocess.TimeoutExpired:
            return {"error": "git blame took too long."}
        if out.returncode != 0:
            msg = (out.stderr or "").strip().splitlines()
            return {"error": "No git history for this line" + (": " + msg[-1].replace("fatal: ", "") if msg else ".")}
        lines = out.stdout.splitlines()
        if not lines:
            return {"error": "No git history for this line."}
        sha = lines[0].split(" ")[0]
        info = {}
        for ln in lines[1:]:
            if ln.startswith("\t"):
                break
            key, _, val = ln.partition(" ")
            info[key] = val
        res = {"line": line, "sha": sha, "uncommitted": set(sha) == {"0"}, "author": info.get("author", ""),
               "time": int(info.get("author-time") or 0), "summary": info.get("summary", "")}
        if not res["uncommitted"]:
            try:
                msg = git("show", "-s", "--format=%B", sha)
                if msg.returncode == 0:
                    res["message"] = msg.stdout.strip()
            except (FileNotFoundError, subprocess.TimeoutExpired):
                pass
        return res

    def open_in_editor(self, req_id, rel, line):
        _, full = self.resolve_file(req_id, rel)
        binary = os.environ.get("TRACER_CODE_BIN") or shutil.which("code") or (
            "/snap/bin/code" if os.path.exists("/snap/bin/code") else None)
        if not binary:
            raise NotFound("VS Code's `code` command wasn't found. Set TRACER_CODE_BIN to its path.")
        target = "%s:%d" % (full, max(1, int(line or 1)))
        subprocess.Popen([binary, "-g", target], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                         stderr=subprocess.DEVNULL, start_new_session=True)
        return {"ok": True}

    def tables(self, req_id):
        app, data = self.load(req_id)
        explain_error = None
        try:
            explains = self.explain_all(app, data)
        except ExplainError as exc:
            explains, explain_error = {}, str(exc)
        analysis = analyze_request(data, explains)
        names = [t["table"] for t in analysis["tables"]]
        index_info, index_error = {}, None
        if names:
            try:
                index_info = self.explainer.indexes(app, names)
            except ExplainError as exc:
                index_error = str(exc)
        errors = sorted({v["error"] for v in explains.values() if v and v.get("error")})
        for t in analysis["tables"]:
            info = index_info.get(t["table"], {})
            t["indexes"] = info.get("indexes", [])
            t["estimated_rows"] = info.get("estimated_rows")
        return {
            "tables": analysis["tables"],
            "explain_errors": errors[:5],
            "index_error": index_error or explain_error,
            "queries": [
                {"i": q["i"], "indexes_used": q.get("indexes_used", []), "seq_scans": q.get("seq_scans", [])}
                for q in data.get("queries") or []
            ],
        }


class NotFound(Exception):
    pass


_SKIP_DIRS = {".git", ".hg", ".svn", "__pycache__", "node_modules", "venv", ".venv", "env", "site-packages",
              "dist-packages", ".mypy_cache", ".pytest_cache", ".ruff_cache", ".tox", ".nox", ".idea", "htmlcov",
              ".cache", ".eggs", ".ssh", ".aws", ".gnupg"}


def _skip_dir(name):
    return name in _SKIP_DIRS or name.endswith(".egg-info")


def _secret_file(parts):
    """True for files that usually hold credentials; these are listed in the explorer but never shown."""
    name = parts[-1].lower()
    if name.startswith(".env") and not name.endswith((".example", ".sample", ".template", ".dist")):
        return True
    if name.endswith((".pem", ".key", ".p12", ".pfx", ".jks", ".keystore", ".kdbx")):
        return True
    if name.startswith(("id_rsa", "id_dsa", "id_ecdsa", "id_ed25519")) or name in (".netrc", ".pgpass", ".htpasswd", ".npmrc", ".pypirc"):
        return True
    return "secret" in name or "credential" in name


def make_handler(app):
    class Handler(BaseHTTPRequestHandler):
        server_version = "endpoint-tracer"
        protocol_version = "HTTP/1.1"

        def log_message(self, fmt, *args):  # keep the console quiet
            pass

        # ---------------------------------------------------------- plumbing

        def _send(self, status, body, content_type="application/json; charset=utf-8", headers=None):
            if isinstance(body, (dict, list)):
                body = json.dumps(body, default=str).encode("utf-8")
            elif isinstance(body, str):
                body = body.encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            for k, v in (headers or {}).items():
                self.send_header(k, v)
            self.end_headers()
            self.wfile.write(body)

        def _json_body(self):
            length = int(self.headers.get("Content-Length") or 0)
            raw = self.rfile.read(length) if length else b""
            return json.loads(raw or b"{}")

        def _route(self, method):
            parsed = urllib.parse.urlparse(self.path)
            qs = {k: v[-1] for k, v in urllib.parse.parse_qs(parsed.query).items()}
            path = parsed.path
            try:
                return self._dispatch(method, path, qs)
            except NotFound as exc:
                self._send(404, {"error": str(exc)})
            except (BrokenPipeError, ConnectionResetError):
                pass
            except Exception as exc:
                sys.stderr.write("[collector] error on %s %s: %r\n" % (method, path, exc))
                try:
                    self._send(500, {"error": str(exc)})
                except Exception:
                    pass

        def do_GET(self):
            self._route("GET")

        def do_POST(self):
            self._route("POST")

        def do_DELETE(self):
            self._route("DELETE")

        # ---------------------------------------------------------- routes

        def _dispatch(self, method, path, qs):
            if method == "POST" and path == "/api/ingest":
                return self._ingest()
            if method == "GET" and path == "/api/events":
                return self._events()
            if method == "GET" and path == "/api/status":
                return self._send(200, {
                    "apps": sorted(set(app.store.apps()) | set(app.agents)),
                    "agents": {k: {"project_root": v["project_root"], "last_seen": v["last_seen"],
                                   "dbs": v["dbs"]} for k, v in app.agents.items()},
                })
            if method == "GET" and path == "/api/requests":
                return self._send(200, app.store.list_requests(
                    app=qs.get("app"), q=qs.get("q"), method=qs.get("method"), route=qs.get("route"),
                    limit=min(int(qs.get("limit", 300)), 2000), before=qs.get("before")))
            m = re.fullmatch(r"/api/requests/([0-9a-f]{32})", path)
            if method == "DELETE" and m:
                if not app.store.delete_request(m.group(1)):
                    raise NotFound("request not found")
                app.hub.publish("deleted", {"id": m.group(1)})
                return self._send(200, {"ok": True})
            if method == "DELETE" and path == "/api/requests":
                app.store.clear(qs.get("app"))
                app.hub.publish("cleared", {})
                return self._send(200, {"ok": True})
            if method == "GET" and path == "/api/endpoints":
                rows = app.store.endpoints(qs.get("app"))
                summaries = app.store.get_ai([endpoint_key(r["app"], r["method"], r["route"]) for r in rows])
                for r in rows:
                    hit = summaries.get(endpoint_key(r["app"], r["method"], r["route"]))
                    parsed = _parse(hit["text"]) if hit else {}
                    r["summary"] = parsed.get("business") or parsed.get("summary")
                return self._send(200, rows)
            if path == "/api/endpoint-summary" and method in ("GET", "POST"):
                args = (qs.get("app"), qs.get("method"), qs.get("route"))
                if method == "GET":
                    cached = app.summarizer.endpoint_cached(*args)
                    if cached.get("stale") and not cached.get("generating"):
                        # Written in the old (technical-only) style: rewrite it in the background.
                        req_id = app.store.latest_for_endpoint(args[1], args[2], args[0])
                        if req_id:
                            app.queue_endpoint_summary(args[0], app.load(req_id)[1])
                            cached["upgrading"] = True
                    return self._send(200, cached)
                req_id = app.store.latest_for_endpoint(args[1], args[2], args[0])
                if not req_id:
                    raise NotFound("no trace for this endpoint")
                _, data = app.load(req_id)
                try:
                    return self._send(200, app.summarizer.generate_endpoint(args[0], data))
                except AIError as exc:
                    return self._send(200, {**app.summarizer.endpoint_cached(*args), "error": str(exc)})
            m = re.fullmatch(r"/api/requests/([0-9a-f]{32})", path)
            if method == "GET" and m:
                return self._send(200, app.detail(m.group(1)))
            m = re.fullmatch(r"/api/requests/([0-9a-f]{32})/tables", path)
            if method == "GET" and m:
                return self._send(200, app.tables(m.group(1)))
            m = re.fullmatch(r"/api/requests/([0-9a-f]{32})/explain/(\d+)", path)
            if method == "GET" and m:
                name, data = app.load(m.group(1))
                analyze = qs.get("analyze") == "1"
                return self._send(200, app.explain_one(name, data, int(m.group(2)), analyze=analyze,
                                                       use_cache=qs.get("refresh") != "1"))
            m = re.fullmatch(r"/api/requests/([0-9a-f]{32})/walkthrough", path)
            if m and method in ("GET", "POST"):
                _, data = app.load(m.group(1))
                if method == "GET":
                    return self._send(200, app.walkthroughs.cached(data))
                try:
                    return self._send(200, app.walkthroughs.generate(data))
                except AIError as exc:
                    return self._send(200, {**app.walkthroughs.cached(data), "error": str(exc)})
            m = re.fullmatch(r"/api/requests/([0-9a-f]{32})/comments", path)
            if m and method in ("GET", "POST"):
                _, data = app.load(m.group(1))
                file = qs.get("file") or None
                if method == "GET":
                    return self._send(200, app.comments.cached(data, file))
                # Uses the Claude plan, so only the Tracer UI may call it (a custom header blocks cross-site forms).
                if self.headers.get("X-Tracer") != "1":
                    raise NotFound("missing X-Tracer header")
                try:
                    return self._send(200, app.comments.generate(data, file))
                except AIError as exc:
                    return self._send(200, {**app.comments.cached(data, file), "error": str(exc)})
            m = re.fullmatch(r"/api/requests/([0-9a-f]{32})/line-comments", path)
            if m and method in ("GET", "POST"):
                _, data = app.load(m.group(1))
                if method == "GET":
                    return self._send(200, app.line_comments.cached(data, qs.get("file") or ""))
                # Uses the Claude plan (and writes), so only the Tracer UI may call it.
                if self.headers.get("X-Tracer") != "1":
                    raise NotFound("missing X-Tracer header")
                body = self._json_body()
                file, line = str(body.get("file") or ""), int(body.get("line") or 0)
                app.resolve_file(m.group(1), file)  # only files the code viewer may show
                if body.get("hide"):
                    return self._send(200, app.line_comments.hide(data, file, line))
                try:
                    return self._send(200, app.line_comments.write(data, file, line, int(body.get("seq") or 0) or None))
                except AIError as exc:
                    return self._send(200, {**app.line_comments.cached(data, file), "error": str(exc)})
            m = re.fullmatch(r"/api/requests/([0-9a-f]{32})/chat/part", path)
            if m and method == "GET":
                name, data = app.load(m.group(1))
                try:
                    return self._send(200, app.chats.part(name, data, qs.get("key") or ""))
                except AIError as exc:
                    raise NotFound(str(exc))
            m = re.fullmatch(r"/api/requests/([0-9a-f]{32})/chat", path)
            if m and method == "GET" and qs.get("stage") and qs.get("chat"):  # cheap: what the pending answer is doing
                key = (m.group(1), int(qs["chat"]))
                return self._send(200, {"pending": app.chats.pending.get(key), "stage": app.chats.stage.get(key)})
            if m and method == "GET":
                name, data = app.load(m.group(1))
                return self._send(200, app.chats.get(m.group(1), int(qs["chat"]) if qs.get("chat") else None, name, data))
            if m and method == "POST":
                if self.headers.get("X-Tracer") != "1":
                    raise NotFound("missing X-Tracer header")
                name, data = app.load(m.group(1))
                body = self._json_body()
                chat = int(body["chat"]) if body.get("chat") else None
                try:
                    return self._send(200, app.chats.send(name, data, chat, body.get("message"), body.get("parts")))
                except AIError as exc:
                    return self._send(200, {**app.chats.get(m.group(1), chat, name, data), "error": str(exc)})
            m = re.fullmatch(r"/api/requests/([0-9a-f]{32})/ask/node", path)
            if m and method == "GET":
                _, data = app.load(m.group(1))
                file = qs.get("file") or ""
                app.resolve_file(m.group(1), file)  # only files the code viewer may show
                return self._send(200, app.asks.line_node(data, file, int(qs.get("line") or 0), int(qs.get("seq") or 0) or None))
            m = re.fullmatch(r"/api/requests/([0-9a-f]{32})/ask", path)
            if m and method == "GET":
                return self._send(200, app.asks.list(m.group(1)))
            if m and method == "POST":
                # Uses the Claude plan, so only the Tracer UI may call it (a custom header blocks cross-site forms).
                if self.headers.get("X-Tracer") != "1":
                    raise NotFound("missing X-Tracer header")
                _, data = app.load(m.group(1))
                body = self._json_body()
                try:
                    return self._send(200, app.asks.ask(data, int(body.get("node") or 0), int(body.get("line") or 0),
                                                        body.get("explanation"), body.get("question")))
                except AIError as exc:
                    return self._send(200, {**app.asks.list(m.group(1)), "error": str(exc)})
            m = re.fullmatch(r"/api/requests/([0-9a-f]{32})/table-summaries", path)
            if m and method in ("GET", "POST"):
                name, data = app.load(m.group(1))
                tables = [t["table"] for t in analyze_request(data)["tables"]]
                root = data.get("project_root")
                if method == "POST":
                    todo = app.table_summaries.missing(name, tables, root, retry_errors=True)
                    try:
                        if todo:
                            app.table_summaries.generate(name, todo, root)
                    except AIError as exc:
                        return self._send(200, {**app.table_summaries.summaries(name, tables, root), "error": str(exc)})
                return self._send(200, app.table_summaries.summaries(name, tables, root))
            m = re.fullmatch(r"/api/requests/([0-9a-f]{32})/ai", path)
            if m and method in ("GET", "POST"):
                _, data = app.load(m.group(1))
                if method == "GET":
                    return self._send(200, app.summarizer.cached(data))
                try:
                    return self._send(200, app.summarizer.generate(data))
                except AIError as exc:
                    return self._send(200, {"error": str(exc), **app.summarizer.cached(data)})
            m = re.fullmatch(r"/api/requests/([0-9a-f]{32})/source", path)
            if method == "GET" and m:
                return self._send(200, app.source(m.group(1), qs.get("file") or ""))
            m = re.fullmatch(r"/api/requests/([0-9a-f]{32})/definition", path)
            if method == "GET" and m:
                return self._send(200, app.definition(m.group(1), qs.get("file") or "", int(qs.get("line") or 1), qs.get("name") or ""))
            m = re.fullmatch(r"/api/requests/([0-9a-f]{32})/blame", path)
            if method == "GET" and m:
                return self._send(200, app.blame(m.group(1), qs.get("file") or "", max(1, int(qs.get("line") or 1))))
            m = re.fullmatch(r"/api/requests/([0-9a-f]{32})/var", path)
            if method == "GET" and m:
                return self._send(200, {"history": app.store.var_history(m.group(1), qs.get("node") or 0, qs.get("name") or "")})
            m = re.fullmatch(r"/api/requests/([0-9a-f]{32})/tree", path)
            if method == "GET" and m:
                return self._send(200, app.project_tree(m.group(1)))
            m = re.fullmatch(r"/api/requests/([0-9a-f]{32})/open", path)
            if method == "POST" and m:
                # A custom header can't be sent cross-site without a CORS preflight (which this server never
                # approves), so other websites can't make the collector open files.
                if self.headers.get("X-Tracer") != "1":
                    raise NotFound("missing X-Tracer header")
                body = self._json_body()
                return self._send(200, app.open_in_editor(m.group(1), body.get("file") or "", body.get("line")))
            m = re.fullmatch(r"/api/requests/([0-9a-f]{32})/export\.json", path)
            if method == "GET" and m:
                data = app.detail(m.group(1))
                return self._send(200, json.dumps(data, indent=2, default=str), headers={
                    "Content-Disposition": 'attachment; filename="trace-%s.json"' % m.group(1)[:8]})
            m = re.fullmatch(r"/api/requests/([0-9a-f]{32})/export\.md", path)
            if method == "GET" and m:
                return self._export_md(m.group(1), qs)
            if method == "GET" and path == "/api/endpoints/export.md":
                req_id = app.store.latest_for_endpoint(qs.get("method"), qs.get("route"), qs.get("app"))
                if not req_id:
                    raise NotFound("no trace for this endpoint")
                return self._export_md(req_id, qs)
            if path.startswith("/api/"):
                raise NotFound("Unknown API route %s. The collector may be older than the page: restart it with "
                               "bin/tracer serve." % path)
            if method == "GET":
                return self._static(path)
            raise NotFound("not found")

        def _export_md(self, req_id, qs):
            data = app.detail(req_id)
            tables = None
            if qs.get("explain", "1") == "1":
                try:
                    tables = app.tables(req_id)
                except Exception as exc:
                    tables = {"tables": [], "index_error": str(exc)}
                data = app.detail(req_id)
            text = endpoint_markdown(data, tables)
            slug = re.sub(r"[^A-Za-z0-9]+", "-", "%s %s" % (data["request"]["method"],
                          data["resolver"].get("route") or data["request"]["path"])).strip("-").lower()
            return self._send(200, text, "text/markdown; charset=utf-8",
                              {"Content-Disposition": 'attachment; filename="%s.md"' % slug[:80]})

        def _ingest(self):
            message = self._json_body()
            name = message.get("app") or "app"
            kind = message.get("type")
            agent = app.agents.setdefault(name, {"project_root": None, "last_seen": None, "dbs": []})
            agent["last_seen"] = time.time()
            if kind == "register":
                agent["project_root"] = message.get("project_root")
                agent["dbs"] = sorted((message.get("dbs") or {}).keys())
                app.explainer.register(name, message.get("dbs") or {})
                app.store.put_models(name, message.get("models") or [])
                app.hub.publish("agent", {"app": name})
                sys.stderr.write("[collector] agent connected: %s\n" % name)
            elif kind == "request":
                summary = app.store.add_request(name, message["data"])
                app.hub.publish("request", summary)
                app.queue_auto_explain(name, message["data"])
                app.queue_endpoint_summary(name, message["data"])
                app.queue_table_summaries(name, message["data"])
            self._send(200, {"ok": True})

        def _events(self):
            q = app.hub.subscribe()
            try:
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.send_header("Cache-Control", "no-store")
                self.send_header("Connection", "keep-alive")
                self.end_headers()
                self.wfile.write(b"event: hello\ndata: {}\n\n")
                self.wfile.flush()
                while True:
                    try:
                        event, data = q.get(timeout=15)
                        chunk = "event: %s\ndata: %s\n\n" % (event, json.dumps(data, default=str))
                    except queue.Empty:
                        chunk = ": ping\n\n"
                    self.wfile.write(chunk.encode("utf-8"))
                    self.wfile.flush()
            except (BrokenPipeError, ConnectionResetError, OSError):
                pass
            finally:
                app.hub.unsubscribe(q)
                self.close_connection = True

        def _static(self, path):
            if path in ("", "/"):
                path = "/index.html"
            full = os.path.realpath(os.path.join(UI_DIR, path.lstrip("/")))
            if not full.startswith(os.path.realpath(UI_DIR) + os.sep) or not os.path.isfile(full):
                full = os.path.join(UI_DIR, "index.html")
            ctype = mimetypes.guess_type(full)[0] or "application/octet-stream"
            if ctype.startswith("text/") or ctype in ("application/javascript",):
                ctype += "; charset=utf-8"
            with open(full, "rb") as fh:
                self._send(200, fh.read(), ctype)

    return Handler


class Server(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True


def serve(host="127.0.0.1", port=7070, data_dir="data"):
    app = App(data_dir)
    httpd = Server((host, port), make_handler(app))
    sys.stderr.write("[collector] storing traces in %s\n" % app.store.path)
    sys.stderr.write("[collector] UI ready at http://%s:%d\n" % (host, port))
    try:
        import psycopg  # noqa: F401
    except ImportError:
        sys.stderr.write("[collector] note: psycopg not found, so EXPLAIN and index info are unavailable. "
                         "Run the collector with the backend's venv Python to enable them.\n")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
