"""In-process tracing agent.

Loaded into the backend process by tracer/boot/sitecustomize.py, so the backend's
source code never changes. Standard library only: nothing gets installed into the
backend's virtualenv.

What it hooks (after Django modules are imported):
  * BaseHandler.get_response  -> one trace per HTTP request
  * connection.execute_wrappers -> every SQL statement, its duration and origin
  * sys.setprofile (per request thread) -> call tree of project functions
"""
import importlib.abc
import inspect
import json
import logging
import os
import queue
import sys
import threading
import time
import urllib.parse
import urllib.request
import uuid
import warnings

COLLECTOR = os.environ.get("TRACER_COLLECTOR", "http://127.0.0.1:7070").rstrip("/")
PROJECT_ROOT = os.path.realpath(os.environ.get("TRACER_PROJECT_ROOT", os.getcwd()))
APP_NAME = os.environ.get("TRACER_APP") or os.path.basename(PROJECT_ROOT)
TRACE_CALLS = os.environ.get("TRACER_CALLS", "1") != "0"
TRACE_LINES = TRACE_CALLS and os.environ.get("TRACER_LINES") == "1"
MAX_LINE_EVENTS_PER_NODE = int(os.environ.get("TRACER_MAX_LINE_EVENTS_PER_CALL", "400"))
MAX_LINE_EVENTS = int(os.environ.get("TRACER_MAX_LINE_EVENTS", "30000"))
# Every executed line gets a request-wide sequence number (shown in the UI's side panel), up to this many.
MAX_SEQ_EVENTS = int(os.environ.get("TRACER_MAX_SEQ_EVENTS", "50000"))
MAX_NODES = int(os.environ.get("TRACER_MAX_NODES", "5000"))
# Full variable values (--lines), shown in the UI's values column. Limits per value, plus a total per request
# after which only the short descriptions are kept.
VALUE_DEPTH = int(os.environ.get("TRACER_VALUE_DEPTH", "8"))
VALUE_ITEMS = int(os.environ.get("TRACER_VALUE_ITEMS", "200"))
VALUE_STR = int(os.environ.get("TRACER_VALUE_STR", "5000"))
VALUE_KB = int(os.environ.get("TRACER_VALUE_KB", "50"))
VALUES_TOTAL_MB = int(os.environ.get("TRACER_VALUES_TOTAL_MB", "25"))
MAX_QUERIES = int(os.environ.get("TRACER_MAX_QUERIES", "3000"))
MAX_BODY = 20000
MAX_ROWS = int(os.environ.get("TRACER_MAX_ROWS", "20"))
EXCLUDE_PREFIXES = tuple(
    p.strip()
    for p in os.environ.get(
        "TRACER_EXCLUDE", "/static/,/media/,/favicon.ico,/metrics,/__debug__/"
    ).split(",")
    if p.strip()
)
_SKIP_DIR_NAMES = {"site-packages", "dist-packages", "venv", ".venv", "env", "node_modules", "migrations"}
_SENSITIVE_HEADERS = {"authorization", "cookie", "x-api-key", "proxy-authorization", "x-csrftoken"}
_SENSITIVE_KEYS = ("password", "passwd", "secret", "token", "otp", "pin", "api_key", "apikey")

_local = threading.local()
_file_ok = {}
_code_ok = {}
_NOTHING = object()


def _log(msg):
    sys.stderr.write("[tracer] %s\n" % msg)
    sys.stderr.flush()


# --------------------------------------------------------------------------- files


def _is_project_file(filename):
    ok = _file_ok.get(filename)
    if ok is None:
        ok = False
        if filename and not filename.startswith("<"):
            path = os.path.realpath(filename)
            if path.startswith(PROJECT_ROOT + os.sep):
                rel_parts = path[len(PROJECT_ROOT) + 1 :].split(os.sep)
                ok = not any(part in _SKIP_DIR_NAMES for part in rel_parts[:-1])
        _file_ok[filename] = ok
    return ok


def _rel(filename):
    path = os.path.realpath(filename)
    if path.startswith(PROJECT_ROOT + os.sep):
        return path[len(PROJECT_ROOT) + 1 :]
    return filename


def _project_stack(frame, limit=25):
    out = []
    while frame is not None and len(out) < limit:
        code = frame.f_code
        if _is_project_file(code.co_filename):
            out.append([_rel(code.co_filename), frame.f_lineno, getattr(code, "co_qualname", code.co_name)])
        frame = frame.f_back
    return out  # innermost first


# --------------------------------------------------------------------------- trace


class Trace:
    __slots__ = ("id", "t0", "wall", "root", "stack", "queries", "nodes", "truncated", "next_id", "line_events", "seq", "value_bytes",
                 "http", "logs", "mem0", "db_connects")

    def __init__(self):
        self.id = uuid.uuid4().hex
        self.t0 = time.perf_counter()
        self.wall = time.time()
        self.root = {"id": 0, "fn": "request", "file": "", "line": 0, "t0": 0.0, "t1": None, "children": [], "q": []}
        self.stack = [(None, self.root)]
        self.queries = []
        self.nodes = 1
        self.truncated = False
        self.next_id = 1
        self.line_events = 0
        self.seq = 0
        self.value_bytes = 0
        self.http = []   # outgoing HTTP calls made while handling the request
        self.logs = []   # warnings / errors logged while handling the request
        self.mem0 = _rss()
        self.db_connects = []  # time spent opening database connections (not query time)

    def now(self):
        return (time.perf_counter() - self.t0) * 1000.0

    def profile(self, frame, event, arg):
        if event == "call":
            code = frame.f_code
            ok = _code_ok.get(code)
            if ok is None:
                ok = _code_ok[code] = _is_project_file(code.co_filename)
            if not ok:
                return
            if self.nodes >= MAX_NODES:
                self.truncated = True
                return
            node = {
                "id": self.next_id,
                "fn": getattr(code, "co_qualname", code.co_name),
                "file": _rel(code.co_filename),
                "line": code.co_firstlineno,
                "t0": self.now(),
                "t1": None,
                "children": [],
                "q": [],
            }
            parent = self.stack[-1][0]
            if parent is not None:
                node["call_line"] = parent.f_lineno  # the line in the caller that is running this call
            self.next_id += 1
            self.nodes += 1
            self.stack[-1][1]["children"].append(node)
            self.stack.append((frame, node))
        elif event == "return":
            stack = self.stack
            if len(stack) > 1 and stack[-1][0] is frame:
                stack.pop()[1]["t1"] = self.now()

    # -- line mode (tracer run --lines): sys.settrace, project frames only ----------------------

    def global_trace(self, frame, event, arg):
        """Called for every new Python frame; returns a line tracer only for project code."""
        if event != "call":
            return None
        code = frame.f_code
        ok = _code_ok.get(code)
        if ok is None:
            ok = _code_ok[code] = _is_project_file(code.co_filename)
        if not ok:
            return None
        if self.nodes >= MAX_NODES:
            self.truncated = True
            return None
        node = {
            "id": self.next_id,
            "fn": getattr(code, "co_qualname", code.co_name),
            "file": _rel(code.co_filename),
            "line": code.co_firstlineno,
            "t0": self.now(),
            "t1": None,
            "children": [],
            "q": [],
            "lines": [],   # [line number, {variable: value assigned by that line} or None]
            "hits": {},    # line number -> times executed
            "seq": [],     # [line number, request-wide sequence number] for every executed line, in order
        }
        parent = self.stack[-1][0]
        if parent is not None:
            node["call_line"] = parent.f_lineno  # the line in the caller that is running this call
            node["call_seq"] = self.seq
        self.next_id += 1
        self.nodes += 1
        self.stack[-1][1]["children"].append(node)
        self.stack.append((frame, node, {"prev": None, "ids": {}}))
        return self.local_trace

    def _entry_for(self, frame):
        for entry in reversed(self.stack):
            if entry[0] is frame:
                return entry
        return None

    def _flush_line(self, frame, node, state, returned=_NOTHING):
        """Record the line that just finished, with the variables it changed."""
        try:
            local_vars = frame.f_locals
        except Exception:
            local_vars = {}
        changes = {}
        ids = state["ids"]
        for name, value in local_vars.items():
            if name.startswith("__"):
                continue
            vid = id(value)
            if ids.get(name) != vid:
                ids[name] = vid
                changes[name] = _safe_value(name, value)
                self._record_full(node, state["prev"] or node["line"], name, value)
        if state["prev"] is None:
            node["args"] = changes  # the first snapshot holds the arguments
            if returned is not _NOTHING:
                node["lines"].append([frame.f_lineno, {"return": _safe_value("return", returned)}])
            return
        if returned is not _NOTHING:
            changes["return"] = _safe_value("return", returned)
        if len(node["lines"]) < MAX_LINE_EVENTS_PER_NODE and self.line_events < MAX_LINE_EVENTS:
            node["lines"].append([state["prev"], changes or None])
            self.line_events += 1
        else:
            node["lines_truncated"] = True

    def _record_full(self, node, line, name, value):
        if self.value_bytes >= VALUES_TOTAL_MB * 1024 * 1024 or len(node.get("values") or ()) >= MAX_LINE_EVENTS_PER_NODE * 2:
            node["values_truncated"] = True
            return
        budget = [VALUE_KB * 1024]
        full = _full_value(name, value, 0, budget)
        self.value_bytes += VALUE_KB * 1024 - budget[0]
        node.setdefault("values", []).append([line, name, full])

    def local_trace(self, frame, event, arg):
        entry = self.stack[-1] if self.stack[-1][0] is frame else self._entry_for(frame)
        if entry is None or len(entry) < 3:
            return self.local_trace
        node, state = entry[1], entry[2]
        if event == "line":
            self._flush_line(frame, node, state)
            line = frame.f_lineno
            state["prev"] = line
            node["hits"][line] = node["hits"].get(line, 0) + 1
            if self.seq < MAX_SEQ_EVENTS:
                self.seq += 1
                node["seq"].append([line, self.seq])
            else:
                node["seq_truncated"] = True
        elif event == "return":
            self._flush_line(frame, node, state, returned=arg)
            while len(self.stack) > 1:
                popped = self.stack.pop()
                popped[1]["t1"] = self.now()
                if popped is entry:
                    break
        elif event == "exception":
            exc_type, exc, _tb = arg
            if len(node["lines"]) < MAX_LINE_EVENTS_PER_NODE:
                node["lines"].append([frame.f_lineno, {"raised": "%s: %s" % (
                    getattr(exc_type, "__name__", exc_type), _short_repr(str(exc), 200))}])
        return self.local_trace

    def close_open_nodes(self):
        end = self.now()
        while len(self.stack) > 1:
            self.stack.pop()[1]["t1"] = end
        self.root["t1"] = end


# --------------------------------------------------------------------------- safe values
# Values are shown without calling arbitrary __repr__ methods: a QuerySet's repr would run SQL and a
# lazy object (request.user) would load itself, changing what the request does.


def _full_value(name, value, depth, budget):
    """The whole value as a JSON tree for the values column, within the size limits. Like _describe, it never
    calls an object's own __repr__/__str__ or properties: it reads plain data (__dict__, list/dict contents)
    only, so QuerySets aren't evaluated and lazy objects aren't loaded."""
    if any(k in str(name).lower() for k in _SENSITIVE_KEYS):
        return {"t": "masked", "v": "***"}
    try:
        return _full(value, depth, budget)
    except Exception:
        return {"t": type(value).__name__, "v": "<%s>" % type(value).__name__}


def _scalar(t, text, budget):
    budget[0] -= len(text) + 12
    return {"t": t, "v": text}


def _full(v, depth, budget):
    t = type(v)
    tname = t.__name__
    if budget[0] <= 0:
        return {"t": "limit", "v": "… (size limit reached)"}
    if v is None or t is bool:
        return _scalar("bool" if t is bool else "None", repr(v), budget)
    if issubclass(t, int):
        return _scalar("int", int.__repr__(v), budget)
    if issubclass(t, float):
        return _scalar("float", float.__repr__(v), budget)
    if issubclass(t, str):
        text = str.__str__(v)
        cut = len(text) > VALUE_STR
        return _scalar("str", repr(text[:VALUE_STR]) + (" … +%d chars" % (len(text) - VALUE_STR) if cut else ""), budget)
    if issubclass(t, (bytes, bytearray, memoryview)):
        return _scalar("bytes", "<%d bytes>" % len(v), budget)
    module = t.__module__ or ""
    if tname == "Decimal":
        return _scalar("Decimal", str(v), budget)
    if module == "datetime":
        return _scalar(tname, v.isoformat(), budget)
    if tname == "UUID":
        return _scalar("UUID", str(v), budget)
    d = getattr(v, "__dict__", None)
    if "Lazy" in tname or "Promise" in tname:
        wrapped = d.get("_wrapped") if isinstance(d, dict) else None
        if wrapped is None or type(wrapped) is object:  # not loaded yet: leave it alone
            return _scalar(tname, "<lazy %s, not loaded>" % tname, budget)
        return _full(wrapped, depth, budget)
    if depth >= VALUE_DEPTH:
        return _scalar(tname, _describe(v, 1), budget)
    meta = getattr(t, "_meta", None)
    if meta is not None and isinstance(d, dict) and "_state" in d and getattr(meta, "pk", None) is not None:
        fields = [(k, x) for k, x in d.items() if not k.startswith("_")]
        return _entries(tname, fields, depth, budget, extra={"pk": _describe(d.get(meta.pk.attname))})
    if isinstance(d, dict) and "_result_cache" in d and "model" in d:
        model = getattr(d.get("model"), "__name__", "?")
        cache = d.get("_result_cache")
        if cache is None:
            return _scalar("QuerySet", "<QuerySet of %s: not run yet>" % model, budget)
        return _items("QuerySet of %s" % model, list(cache), depth, budget)
    if tname in ("WSGIRequest", "ASGIRequest", "HttpRequest") and isinstance(d, dict):
        return _entries(tname, [(k, d.get(k)) for k in ("method", "path", "GET", "POST", "content_type") if k in d],
                        depth, budget)
    if tname == "Request" and module.startswith("rest_framework") and isinstance(d, dict):
        inner = getattr(d.get("_request"), "__dict__", {}) or {}
        fields = [("method", inner.get("method")), ("path", inner.get("path")), ("query_params", inner.get("GET"))]
        if "_full_data" in d:
            fields.append(("data", d["_full_data"]))
        return _entries("DRF Request", fields, depth, budget)
    if "Response" in tname and isinstance(d, dict) and "status_code" in d:
        fields = [("status_code", d.get("status_code"))]
        if "data" in d:
            fields.append(("data", d["data"]))
        return _entries(tname, fields, depth, budget)
    if issubclass(t, dict):
        return _entries(tname, list(dict.items(v)), depth, budget)
    if issubclass(t, (list, tuple, set, frozenset)):
        return _items(tname, list(v), depth, budget)
    if issubclass(t, type):
        return _scalar("class", "<class %s>" % v.__name__, budget)
    if callable(v) and hasattr(v, "__qualname__"):
        return _scalar("function", "<function %s>" % getattr(v, "__qualname__", tname), budget)
    if isinstance(d, dict) and d:
        fields = [(k, x) for k, x in d.items() if not k.startswith("__")]
        fields.sort(key=lambda kv: kv[0].startswith("_"))  # public attributes first
        return _entries(tname, fields, depth, budget)
    return _scalar(tname, "<%s>" % tname, budget)


def _items(tname, values, depth, budget):
    out = {"t": tname, "n": len(values), "c": []}
    budget[0] -= 16
    for x in values[:VALUE_ITEMS]:
        if budget[0] <= 0:
            break
        out["c"].append(_full(x, depth + 1, budget))
    if len(out["c"]) < len(values):
        out["more"] = len(values) - len(out["c"])
    return out


def _entries(tname, pairs, depth, budget, extra=None):
    out = {"t": tname, "n": len(pairs), "e": []}
    if extra:
        out.update(extra)
    budget[0] -= 16
    for k, x in pairs[:VALUE_ITEMS]:
        if budget[0] <= 0:
            break
        key = str(k) if issubclass(type(k), (str, int, float, bool)) or k is None else "<%s>" % type(k).__name__
        budget[0] -= len(key) + 4
        out["e"].append([key, _full_value(key, x, depth + 1, budget)])
    if len(out["e"]) < len(pairs):
        out["more"] = len(pairs) - len(out["e"])
    return out


def _safe_value(name, value, depth=0):
    if any(k in name.lower() for k in _SENSITIVE_KEYS):
        return "***"
    try:
        return _describe(value, depth)
    except Exception:
        return "<%s>" % type(value).__name__


def _describe(v, depth=0):
    t = type(v)
    tname = t.__name__
    if "Lazy" in tname or "Promise" in tname:
        return "<lazy %s>" % tname
    if v is None or t is bool:
        return repr(v)
    if issubclass(t, (int, float)):
        return repr(v)
    if issubclass(t, str):
        return repr(v[:80]) + ("…" if len(v) > 80 else "")
    if issubclass(t, (bytes, bytearray, memoryview)):
        return "<%d bytes>" % len(v)
    module = t.__module__ or ""
    if tname == "Decimal":
        return "Decimal(%s)" % str(v)
    if module == "datetime":
        return v.isoformat()
    if tname == "UUID":
        return str(v)
    d = getattr(v, "__dict__", None)
    meta = getattr(t, "_meta", None)
    if meta is not None and d is not None and hasattr(meta, "pk") and getattr(meta, "pk", None) is not None \
            and "_state" in d:
        return "<%s pk=%r>" % (tname, d.get(meta.pk.attname))
    if d is not None and "_result_cache" in d and "model" in d:
        model = getattr(d.get("model"), "__name__", "?")
        cache = d.get("_result_cache")
        return "<QuerySet of %s: %s>" % (model, "not run yet" if cache is None else "%d rows" % len(cache))
    if tname in ("WSGIRequest", "ASGIRequest", "HttpRequest") and d is not None:
        return "<request %s %s>" % (d.get("method"), d.get("path"))
    if tname == "Request" and module.startswith("rest_framework") and d is not None:
        inner = d.get("_request")
        inner_d = getattr(inner, "__dict__", {}) or {}
        return "<DRF request %s %s>" % (inner_d.get("method"), inner_d.get("path"))
    if "Response" in tname and d is not None and "status_code" in d:
        return "<%s status=%s>" % (tname, d.get("status_code"))
    if issubclass(t, (list, tuple, set, frozenset)):
        if depth >= 1:
            return "<%s of %d>" % (tname, len(v))
        items = [_describe(x, depth + 1) for x in list(v)[:5]]
        more = ", …+%d" % (len(v) - 5) if len(v) > 5 else ""
        text = ", ".join(items) + more
        return ("[%s]" if issubclass(t, list) else "(%s)" if issubclass(t, tuple) else "{%s}") % text
    if issubclass(t, dict):
        if depth >= 1:
            return "<dict of %d>" % len(v)
        parts = []
        for i, (k, val) in enumerate(dict.items(v)):
            if i >= 6:
                parts.append("…+%d" % (len(v) - 6))
                break
            key = str(k) if issubclass(type(k), (str, int)) else "<key>"
            parts.append("%s: %s" % (key, _safe_value(key, val, depth + 1)))
        return "{%s}" % ", ".join(parts)
    if issubclass(t, type):
        return "<class %s>" % v.__name__
    if callable(v) and hasattr(v, "__qualname__"):
        return "<function %s>" % getattr(v, "__qualname__", tname)
    return "<%s>" % tname


# --------------------------------------------------------------------------- SQL hook


def _short_repr(value, limit=300):
    try:
        text = repr(value)
    except Exception:
        text = "<unrepresentable>"
    return text if len(text) <= limit else text[:limit] + "…"


def _query_wrapper(execute, sql, params, many, context):
    trace = getattr(_local, "trace", None)
    if trace is None:
        return execute(sql, params, many, context)
    start = trace.now()
    error = None
    try:
        return execute(sql, params, many, context)
    except Exception as exc:
        error = "%s: %s" % (type(exc).__name__, exc)
        raise
    finally:
        end = trace.now()
        if len(trace.queries) < MAX_QUERIES:
            connection = context.get("connection")
            cursor = context.get("cursor")
            full = None
            if not many and error is None and connection is not None:
                try:
                    full = connection.ops.last_executed_query(cursor, sql, params)
                    if isinstance(full, bytes):
                        full = full.decode("utf-8", "replace")
                except Exception:
                    full = None
            try:
                rowcount = cursor.rowcount if cursor is not None else None
            except Exception:
                rowcount = None
            node = trace.stack[-1][1]
            index = len(trace.queries)
            trace.queries.append(
                {
                    "i": index,
                    "sql": sql,
                    "params": None if params is None else (
                        "executemany(%d rows)" % len(params) if many and hasattr(params, "__len__")
                        else _short_repr(params, 2000)
                    ),
                    "full": full,
                    "many": bool(many),
                    "t0": start,
                    "ms": end - start,
                    "rows": rowcount,
                    "error": error,
                    "db": getattr(connection, "alias", None),
                    "node": node["id"],
                    "stack": _project_stack(sys._getframe(1)),
                    "atomic": bool(getattr(connection, "in_atomic_block", False)),
                }
            )
            node["q"].append(index)
            if cursor is not None:
                try:
                    cursor._tracer_q = trace.queries[index]
                except Exception:
                    pass
        else:
            trace.truncated = True


def _ensure_query_wrappers():
    from django.db import connections

    for alias in connections:
        conn = connections[alias]
        if _query_wrapper not in conn.execute_wrappers:
            conn.execute_wrappers.insert(0, _query_wrapper)


# --------------------------------------------------------------------------- returned rows


def _cell(value):
    if value is None or isinstance(value, (bool, int, float)):
        return value
    if isinstance(value, str):
        return value if len(value) <= 300 else value[:300] + "…"
    if isinstance(value, (bytes, bytearray, memoryview)):
        return "<%d bytes>" % len(value)
    if hasattr(value, "isoformat"):
        try:
            return value.isoformat()
        except Exception:
            pass
    if isinstance(value, (list, tuple, dict)):
        text = _short_repr(value, 300)
        try:
            text = json.dumps(value, default=str)
            text = text if len(text) <= 300 else text[:300] + "…"
        except Exception:
            pass
        return text
    text = str(value)  # Decimal, UUID, etc.
    return text if len(text) <= 300 else text[:300] + "…"


def _record_rows(wrapper, rows):
    query = wrapper.__dict__.get("_tracer_q")
    if query is None or getattr(_local, "trace", None) is None:
        return
    result = query.get("result")
    if result is None:
        columns = []
        try:
            description = wrapper.cursor.description or []
            columns = [getattr(col, "name", None) or col[0] for col in description]
        except Exception:
            pass
        masked = [i for i, c in enumerate(columns) if any(k in str(c).lower() for k in _SENSITIVE_KEYS)]
        result = query["result"] = {"columns": columns, "rows": [], "fetched": 0, "masked": masked}
    result["fetched"] += len(rows)
    room = MAX_ROWS - len(result["rows"])
    for row in rows[: max(room, 0)]:
        try:
            cells = [_cell(v) for v in row]
        except TypeError:
            cells = [_cell(row)]
        for i in result["masked"]:
            if i < len(cells):
                cells[i] = "***"
        result["rows"].append(cells)


def _patch_cursor_wrapper():
    from django.db.backends import utils

    CursorWrapper = utils.CursorWrapper
    if getattr(CursorWrapper, "_tracer_patched", False):
        return
    delegate = CursorWrapper.__getattr__
    original_iter = CursorWrapper.__iter__

    def fetchone(self):
        row = delegate(self, "fetchone")()
        if row is not None:
            _record_rows(self, [row])
        return row

    def fetchmany(self, *args, **kwargs):
        rows = delegate(self, "fetchmany")(*args, **kwargs)
        if rows:
            _record_rows(self, list(rows))
        return rows

    def fetchall(self):
        rows = delegate(self, "fetchall")()
        if rows:
            _record_rows(self, list(rows))
        return rows

    def __iter__(self):
        for row in original_iter(self):
            _record_rows(self, [row])
            yield row

    from django.db.backends.base.base import BaseDatabaseWrapper

    original_connect = BaseDatabaseWrapper.connect
    if not getattr(original_connect, "_tracer_patched", False):
        def connect(self, *args, **kwargs):
            trace = getattr(_local, "trace", None)
            start = trace.now() if trace is not None else None
            try:
                return original_connect(self, *args, **kwargs)
            finally:
                if trace is not None:
                    trace.db_connects.append({"db": getattr(self, "alias", None), "t0": start,
                                              "ms": trace.now() - start, "node": trace.stack[-1][1]["id"]})
        connect._tracer_patched = True
        BaseDatabaseWrapper.connect = connect

    CursorWrapper.fetchone = fetchone
    CursorWrapper.fetchmany = fetchmany
    CursorWrapper.fetchall = fetchall
    CursorWrapper.__iter__ = __iter__
    CursorWrapper._tracer_patched = True


# --------------------------------------------------------------------------- memory, HTTP, logs, user

_PAGE = os.sysconf("SC_PAGE_SIZE") if hasattr(os, "sysconf") else 4096


def _rss():
    """Resident memory of this process in bytes (Linux), or None."""
    try:
        with open("/proc/self/statm") as fh:
            return int(fh.read().split()[1]) * _PAGE
    except Exception:
        return None


def _patch_http_client():
    """Record outgoing HTTP calls (requests, urllib3, urllib all go through http.client)."""
    import http.client as hc

    Conn = hc.HTTPConnection
    if getattr(Conn, "_tracer_patched", False):
        return
    original_putrequest = Conn.putrequest
    original_getresponse = Conn.getresponse

    def putrequest(self, method, url, *args, **kwargs):
        trace = getattr(_local, "trace", None)
        if trace is not None and len(trace.http) < 500:
            path = str(url).split("?", 1)[0]  # query strings often carry keys or tokens
            call = {"method": method, "host": self.host, "port": self.port,
                    "scheme": "https" if isinstance(self, hc.HTTPSConnection) else "http",
                    "path": path[:300], "t0": trace.now(), "ms": None, "status": None, "error": None,
                    "stack": _project_stack(sys._getframe(1), 8)}
            trace.http.append(call)
            self._tracer_call = call
        return original_putrequest(self, method, url, *args, **kwargs)

    def getresponse(self, *args, **kwargs):
        call = self.__dict__.pop("_tracer_call", None)
        trace = getattr(_local, "trace", None)
        try:
            response = original_getresponse(self, *args, **kwargs)
        except Exception as exc:
            if call is not None and trace is not None:
                call["ms"] = trace.now() - call["t0"]
                call["error"] = "%s: %s" % (type(exc).__name__, _short_repr(str(exc), 200))
            raise
        if call is not None and trace is not None:
            call["ms"] = trace.now() - call["t0"]
            call["status"] = getattr(response, "status", None)
        return response

    Conn.putrequest = putrequest
    Conn.getresponse = getresponse
    Conn._tracer_patched = True


class _TraceLogHandler(logging.Handler):
    def emit(self, record):
        trace = getattr(_local, "trace", None)
        if trace is None or len(trace.logs) >= 200 or record.name.startswith("django.server"):
            return
        try:
            message = record.getMessage()
        except Exception:
            message = str(record.msg)
        trace.logs.append({
            "kind": "log", "level": record.levelname, "logger": record.name,
            "message": _short_repr(message, 400)[1:-1] if message else "",
            "where": "%s:%s" % (_rel(record.pathname), record.lineno),
            "exception": record.exc_info[0].__name__ if record.exc_info and record.exc_info[0] else None,
            "t": trace.now(),
        })


def _patch_logging_and_warnings():
    root = logging.getLogger()
    if any(isinstance(h, _TraceLogHandler) for h in root.handlers):
        return
    handler = _TraceLogHandler(level=logging.WARNING)
    root.addHandler(handler)
    original_showwarning = warnings.showwarning

    def showwarning(message, category, filename, lineno, file=None, line=None):
        trace = getattr(_local, "trace", None)
        if trace is not None and len(trace.logs) < 200:
            trace.logs.append({"kind": "warning", "level": "WARNING", "logger": category.__name__,
                               "message": _short_repr(str(message), 400)[1:-1], "where": "%s:%s" % (_rel(filename), lineno),
                               "exception": None, "t": trace.now()})
        return original_showwarning(message, category, filename, lineno, file, line)

    warnings.showwarning = showwarning


def _user_info(request):
    """Whether a user was logged in, read without loading a lazy user from the database."""
    user = request.__dict__.get("user")
    if user is None:
        return {"authenticated": None}
    if "Lazy" in type(user).__name__:
        wrapped = user.__dict__.get("_wrapped")
        if wrapped is None or type(wrapped).__name__ == "object":
            return {"authenticated": None}  # never loaded, so the view didn't look at the user
        user = wrapped
    try:
        authenticated = bool(user.is_authenticated)
    except Exception:
        return {"authenticated": None}
    meta = getattr(type(user), "_meta", None)
    pk = user.__dict__.get(meta.pk.attname) if meta is not None and getattr(meta, "pk", None) is not None else None
    return {"authenticated": authenticated, "id": pk, "type": type(user).__name__}


# --------------------------------------------------------------------------- request capture


def _redact(value):
    if isinstance(value, dict):
        return {
            k: ("***" if any(s in str(k).lower() for s in _SENSITIVE_KEYS) else _redact(v)) for k, v in value.items()
        }
    if isinstance(value, list):
        return [_redact(v) for v in value]
    return value


def _body_text(raw, content_type):
    if not raw:
        return None
    if "multipart/form-data" in (content_type or ""):
        return "<multipart body, %d bytes>" % len(raw)
    text = raw.decode("utf-8", "replace") if isinstance(raw, bytes) else str(raw)
    if "json" in (content_type or ""):
        try:
            text = json.dumps(_redact(json.loads(text)), indent=2, ensure_ascii=False)
        except Exception:
            pass
    elif "x-www-form-urlencoded" in (content_type or ""):
        try:
            pairs = urllib.parse.parse_qsl(text, keep_blank_values=True)
            text = json.dumps(_redact(dict(pairs)), indent=2, ensure_ascii=False)
        except Exception:
            pass
    return text if len(text) <= MAX_BODY else text[:MAX_BODY] + "\n… (truncated)"


def _preload_body(request):
    """Read small, non-multipart bodies up front so they can be shown later.

    Django caches what it reads in request._body and serves later stream reads (DRF parsers)
    from that copy, so the view sees exactly the same data.
    """
    ctype = request.META.get("CONTENT_TYPE") or ""
    try:
        length = int(request.META.get("CONTENT_LENGTH") or 0)
    except ValueError:
        length = 0
    if 0 < length <= 1_000_000 and "multipart/form-data" not in ctype:
        try:
            request.body
        except Exception:
            pass


def _request_info(request):
    headers = {}
    for key, value in request.META.items():
        if key.startswith("HTTP_") or key in ("CONTENT_TYPE", "CONTENT_LENGTH"):
            name = key[5:] if key.startswith("HTTP_") else key
            name = name.replace("_", "-").lower()
            headers[name] = "***" if name in _SENSITIVE_HEADERS else str(value)[:500]
    raw = getattr(request, "_body", None)
    return {
        "method": request.method,
        "path": request.path,
        "query": request.META.get("QUERY_STRING", ""),
        "headers": headers,
        "body": _body_text(raw, request.META.get("CONTENT_TYPE")),
    }


def _clean_route(route):
    """'^api/(?P<pk>[^/.]+)/$' -> '/api/(?P<pk>[^/.]+)/' (keeps path() routes as they are)."""
    if not route:
        return None
    route = route.lstrip("^")
    for suffix in ("\\Z", "$"):
        if route.endswith(suffix):
            route = route[: -len(suffix)]
    # Included regex patterns are concatenated ("^api/^items/"); drop anchors after a slash only,
    # so character classes such as [^/.] stay intact.
    return "/" + route.replace("/^", "/")


def _resolver_info(request):
    match = getattr(request, "resolver_match", None)
    if match is None:
        return {"route": None, "view": None, "url_name": None}
    view = getattr(match, "_func_path", None)
    func = getattr(match, "func", None)
    cls = getattr(func, "cls", None) or getattr(func, "view_class", None)
    if cls is not None:
        view = "%s.%s" % (cls.__module__, cls.__name__)
    actions = getattr(func, "actions", None)
    info = {
        "route": _clean_route(getattr(match, "route", None)),
        "view": view,
        "url_name": match.view_name,
        "actions": dict(actions) if isinstance(actions, dict) else None,
    }
    try:
        info["view_loc"] = _view_location(request, func, cls, actions)
        info["url_loc"] = _url_location(request, match)
    except Exception:
        pass  # locations are a nice-to-have; never break the request
    return info


def _code_loc(obj):
    """[relative file, first line, qualified name] for a project function/class, else None."""
    obj = inspect.unwrap(obj) if callable(obj) else obj
    try:
        filename = inspect.getsourcefile(obj)
        source, line = inspect.getsourcelines(obj)
    except (TypeError, OSError):
        return None
    for text in source:  # point at the def/class line, not its decorators
        if not text.lstrip().startswith("@"):
            break
        line += 1
    if not filename or not _is_project_file(filename):
        return None
    return [_rel(filename), line, getattr(obj, "__qualname__", getattr(obj, "__name__", ""))]


def _view_location(request, func, cls, actions):
    """Where the code handling this request is defined: the handler method if it is in the project
    (e.g. MyViewSet.post / MyViewSet.list), else the view class or function."""
    if cls is not None:
        name = (actions or {}).get(request.method.lower()) if isinstance(actions, dict) else None
        name = name or request.method.lower()
        handler = getattr(cls, name, None)
        return (handler is not None and _code_loc(handler)) or _code_loc(cls)
    return _code_loc(func) if func is not None else None


_url_loc_cache = {}


def _url_location(request, match):
    """Where the matched URL pattern is registered (urls.py file and line), found by walking the URLconf
    the same way Django resolves it and then looking for the route or the view's name in that file."""
    func = getattr(match, "func", None)
    key = (id(func), getattr(request, "urlconf", None))
    if key in _url_loc_cache:
        return _url_loc_cache[key]
    import types
    from django.urls import get_resolver
    from django.urls.resolvers import URLPattern, URLResolver

    def walk(resolver, path, modules):
        found = resolver.pattern.match(path)
        if not found:
            return None
        rest = found[0]
        mod = resolver.urlconf_module
        if isinstance(mod, types.ModuleType):
            modules = modules + [mod]
        for p in resolver.url_patterns:
            if isinstance(p, URLPattern):
                if p.callback is func and p.resolve(rest):
                    return p, modules
            elif isinstance(p, URLResolver):
                hit = walk(p, rest, modules)
                if hit:
                    return hit
        return None

    loc = None
    hit = walk(get_resolver(getattr(request, "urlconf", None)), request.path_info, [])
    if hit:
        pattern, modules = hit
        # The literal start of the route ("items/<int:pk>/" -> "items", "^items/(?P<pk>..)/$" -> "items").
        route = str(pattern.pattern).lstrip("^")
        for i, ch in enumerate(route):
            if ch in "(<[\\$?*+":
                route = route[:i]
                break
        route = route.rstrip("/")
        names = []
        cls = getattr(func, "cls", None) or getattr(func, "view_class", None)
        if cls is not None:
            names.append(cls.__name__)
        elif func is not None:
            names.append(getattr(func, "__name__", ""))
        for mod in reversed(modules):  # innermost urls.py first
            filename = getattr(mod, "__file__", None)
            if not filename or not _is_project_file(filename):
                continue
            try:
                with open(filename, encoding="utf-8") as fh:
                    lines = fh.read().splitlines()
            except OSError:
                continue
            line = None
            for needles in ([route] if route else [], [n for n in names if n]):
                for no, text in enumerate(lines, 1):
                    code = text.split("#", 1)[0]
                    if code.lstrip().startswith(("import ", "from ")):
                        continue
                    if any(n in code for n in needles):
                        line = no
                        break
                if line:
                    break
            if line:
                loc = [_rel(filename), line, str(pattern.pattern)]
                break
        if loc is None:
            for mod in reversed(modules):
                filename = getattr(mod, "__file__", None)
                if filename and _is_project_file(filename):
                    loc = [_rel(filename), 1, str(pattern.pattern)]
                    break
    _url_loc_cache[key] = loc
    return loc


def _response_info(response):
    if response is None:
        return {"status": 500, "body": None, "size": None, "content_type": None}
    content_type = response.get("Content-Type", "") if hasattr(response, "get") else ""
    body = None
    size = None
    if not getattr(response, "streaming", False):
        try:
            content = response.content
            size = len(content)
            if any(t in content_type for t in ("json", "text", "xml", "html")):
                body = _body_text(content, content_type)
        except Exception:
            pass
    return {"status": response.status_code, "body": body, "size": size, "content_type": content_type}


def _should_trace(request):
    path = request.path or ""
    return not any(path.startswith(p) for p in EXCLUDE_PREFIXES)


def _patch_handler(module):
    BaseHandler = module.BaseHandler
    original = BaseHandler.get_response
    if getattr(original, "_tracer_patched", False):
        return

    def get_response(self, request):
        if getattr(_local, "trace", None) is not None or not _should_trace(request):
            return original(self, request)
        trace = Trace()
        _local.trace = trace
        error = None
        response = None
        try:
            _preload_body(request)
            _ensure_query_wrappers()
            _register_once()
        except Exception as exc:  # never break the backend
            _log("setup failed: %r" % (exc,))
        previous = sys.getprofile()
        previous_trace = sys.gettrace()
        if TRACE_LINES:
            sys.settrace(trace.global_trace)
        elif TRACE_CALLS:
            sys.setprofile(trace.profile)
        try:
            response = original(self, request)
            return response
        except BaseException as exc:
            error = "%s: %s" % (type(exc).__name__, exc)
            raise
        finally:
            if TRACE_LINES:
                sys.settrace(previous_trace)
            elif TRACE_CALLS:
                sys.setprofile(previous)
            _local.trace = None
            try:
                trace.close_open_nodes()
                _send({"type": "request", "app": APP_NAME, "data": _build_payload(trace, request, response, error)})
            except Exception as exc:
                _log("could not record request: %r" % (exc,))

    get_response._tracer_patched = True
    BaseHandler.get_response = get_response
    try:
        _patch_cursor_wrapper()
    except Exception as exc:
        _log("returned rows won't be captured: %r" % (exc,))
    for patch, what in ((_patch_http_client, "outgoing HTTP calls"), (_patch_logging_and_warnings, "logged errors")):
        try:
            patch()
        except Exception as exc:
            _log("%s won't be captured: %r" % (what, exc))
    _log("agent active for '%s' (project root %s) -> %s" % (APP_NAME, PROJECT_ROOT, COLLECTOR))


def _build_payload(trace, request, response, error):
    resp = _response_info(response)
    sql_ms = sum(q["ms"] for q in trace.queries)
    return {
        "id": trace.id,
        "ts": trace.wall,
        "duration_ms": trace.root["t1"],
        "sql_ms": sql_ms,
        "query_count": len(trace.queries),
        "request": _request_info(request),
        "resolver": _resolver_info(request),
        "response": resp,
        "error": error,
        "queries": trace.queries,
        "calls": trace.root if TRACE_CALLS else None,
        "truncated": trace.truncated,
        "lines_recorded": TRACE_LINES,
        "seq_total": trace.seq,
        "http_calls": trace.http,
        "db_connects": trace.db_connects,
        "logs": trace.logs,
        "memory": {"before": trace.mem0, "after": _rss()},
        "user": _user_info(request),
        "pid": os.getpid(),
        "project_root": PROJECT_ROOT,
    }


# --------------------------------------------------------------------------- sending

_queue = queue.Queue(maxsize=2000)
_sender_pid = None
_sender_lock = threading.Lock()
_last_warn = [0.0]
_registered = [False]


def _collector_is_local():
    host = urllib.parse.urlparse(COLLECTOR).hostname or ""
    return host in ("127.0.0.1", "localhost", "::1")


def _register_once():
    if _registered[0]:
        return
    _registered[0] = True
    from django.db import connections

    dbs = {}
    for alias in connections:
        s = connections[alias].settings_dict
        if "postgresql" not in s.get("ENGINE", ""):
            continue
        dbs[alias] = {
            "host": s.get("HOST") or "",
            "port": str(s.get("PORT") or ""),
            "dbname": s.get("NAME") or "",
            "user": s.get("USER") or "",
            # The password is only ever sent to a collector on this machine and kept in its memory.
            "password": (s.get("PASSWORD") or "") if _collector_is_local() else "",
            "options": {k: v for k, v in (s.get("OPTIONS") or {}).items() if isinstance(v, (str, int))},
        }
    try:
        models = _model_registry()
    except Exception as exc:
        _log("could not read Django models: %r" % (exc,))
        models = []
    _send({"type": "register", "app": APP_NAME, "project_root": PROJECT_ROOT, "dbs": dbs, "models": models})


def _model_registry():
    """Describe every Django model: table, source location, fields and relations in both directions."""
    from django.apps import apps

    out = []
    for model in apps.get_models():
        meta = model._meta
        try:
            source = inspect.getsourcefile(model)
            line = inspect.getsourcelines(model)[1]
        except (OSError, TypeError):
            source, line = None, None
        fields = []
        for f in meta.get_fields(include_hidden=False):
            entry = {"name": f.name}
            related = getattr(f, "related_model", None)
            related_info = {"related_model": related.__name__, "related_table": related._meta.db_table} \
                if related is not None and hasattr(related, "_meta") else {}
            if f.is_relation and f.auto_created and not f.concrete:
                entry.update(kind="reverse", via=getattr(getattr(f, "field", None), "name", None),
                             many=bool(f.one_to_many or f.many_to_many), **related_info)
            else:
                entry.update(
                    kind="m2m" if f.many_to_many else "fk" if f.many_to_one else "o2o" if f.one_to_one else "field",
                    column=getattr(f, "column", None),
                    type=f.get_internal_type() if hasattr(f, "get_internal_type") else type(f).__name__,
                    null=getattr(f, "null", None),
                    primary_key=getattr(f, "primary_key", False),
                    unique=getattr(f, "unique", False),
                    **related_info,
                )
                choices = getattr(f, "choices", None)
                if choices:
                    entry["choices"] = [[str(c[0]), str(c[1])] for c in list(choices)[:30] if isinstance(c, (list, tuple)) and len(c) == 2]
                for attr in ("help_text", "verbose_name"):
                    value = str(getattr(f, attr, "") or "")
                    if value and value != f.name.replace("_", " "):
                        entry[attr] = value[:200]
                default = getattr(f, "default", None)
                if default is not None and isinstance(default, (str, int, float, bool)):
                    entry["default"] = default
            fields.append(entry)
        in_project = bool(source) and _is_project_file(source)
        out.append({
            "table": meta.db_table,
            "model": model.__name__,
            "app_label": meta.app_label,
            "file": _rel(source) if in_project else None,
            "line": line if in_project else None,
            "fields": fields,
            "unique_together": [list(u) for u in (meta.unique_together or [])],
            "ordering": [str(o) for o in (meta.ordering or [])],
            "managed": meta.managed,
        })
    return out


def _send(message):
    global _sender_pid
    if _sender_pid != os.getpid():
        with _sender_lock:
            if _sender_pid != os.getpid():
                _sender_pid = os.getpid()
                threading.Thread(target=_sender_loop, name="tracer-sender", daemon=True).start()
    try:
        _queue.put_nowait(message)
    except queue.Full:
        pass


def _post(message):
    data = json.dumps(message, default=str).encode("utf-8")
    req = urllib.request.Request(
        COLLECTOR + "/api/ingest", data=data, headers={"Content-Type": "application/json"}, method="POST"
    )
    with urllib.request.urlopen(req, timeout=5) as resp:
        return resp.status


def _sender_loop():
    while True:
        message = _queue.get()
        try:
            _post(message)
        except Exception as exc:
            # Re-register next time in case the collector restarted.
            if message.get("type") == "register":
                _registered[0] = False
            now = time.time()
            if now - _last_warn[0] > 30:
                _last_warn[0] = now
                _log("collector unreachable at %s (%s); traces are being dropped" % (COLLECTOR, exc))


# --------------------------------------------------------------------------- install


class _PostImportHook(importlib.abc.MetaPathFinder):
    """Runs a callback right after a target module finishes importing."""

    def __init__(self, callbacks):
        self.callbacks = callbacks

    def find_spec(self, name, path, target=None):
        if name not in self.callbacks:
            return None
        for finder in sys.meta_path:
            if finder is self or not hasattr(finder, "find_spec"):
                continue
            spec = finder.find_spec(name, path, target)
            if spec is not None:
                break
        else:
            return None
        loader = spec.loader
        callback = self.callbacks.pop(name)
        original_exec = loader.exec_module

        def exec_module(module):
            original_exec(module)
            try:
                callback(module)
            except Exception as exc:
                _log("hook for %s failed: %r" % (name, exc))

        loader.exec_module = exec_module
        return spec


def install():
    if os.environ.get("TRACER_DISABLE") == "1":
        return
    target = "django.core.handlers.base"
    if target in sys.modules:
        _patch_handler(sys.modules[target])
    else:
        sys.meta_path.insert(0, _PostImportHook({target: _patch_handler}))
