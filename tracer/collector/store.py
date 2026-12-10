"""SQLite storage for captured traces and cached EXPLAIN plans."""
import json
import os
import sqlite3
import threading
import time

SCHEMA = """
CREATE TABLE IF NOT EXISTS requests (
    id TEXT PRIMARY KEY,
    app TEXT,
    ts REAL,
    method TEXT,
    path TEXT,
    route TEXT,
    view TEXT,
    status INTEGER,
    duration_ms REAL,
    query_count INTEGER,
    sql_ms REAL,
    payload TEXT
);
CREATE INDEX IF NOT EXISTS requests_ts ON requests(ts);
CREATE INDEX IF NOT EXISTS requests_route ON requests(method, route);
CREATE TABLE IF NOT EXISTS ai_summaries (
    key TEXT PRIMARY KEY,
    kind TEXT,
    text TEXT,
    model TEXT,
    created REAL
);
CREATE TABLE IF NOT EXISTS models (
    app TEXT,
    db_table TEXT,
    data TEXT,
    PRIMARY KEY (app, db_table)
);
CREATE TABLE IF NOT EXISTS plan_cache (
    app TEXT,
    template TEXT,
    plan TEXT,
    error TEXT,
    PRIMARY KEY (app, template)
);
CREATE TABLE IF NOT EXISTS table_stats (
    app TEXT,
    db_table TEXT,
    est_rows INTEGER,
    ts REAL,
    PRIMARY KEY (app, db_table)
);
CREATE TABLE IF NOT EXISTS var_values (
    req_id TEXT,
    node INTEGER,
    ord INTEGER,
    line INTEGER,
    name TEXT,
    value TEXT
);
CREATE INDEX IF NOT EXISTS var_values_lookup ON var_values(req_id, node, name);
CREATE TABLE IF NOT EXISTS asks (
    req_id TEXT,
    node INTEGER,
    line INTEGER,
    question TEXT,
    answer TEXT,
    model TEXT,
    created REAL
);
CREATE INDEX IF NOT EXISTS asks_lookup ON asks(req_id);
CREATE TABLE IF NOT EXISTS chats (
    req_id TEXT,
    chat INTEGER,
    role TEXT,
    text TEXT,
    model TEXT,
    created REAL
);
CREATE INDEX IF NOT EXISTS chats_lookup ON chats(req_id, chat);
CREATE TABLE IF NOT EXISTS chat_parts (
    req_id TEXT,
    chat INTEGER,
    parts TEXT,
    PRIMARY KEY (req_id, chat)
);
CREATE TABLE IF NOT EXISTS explains (
    req_id TEXT,
    q_idx INTEGER,
    analyze INTEGER,
    plan TEXT,
    error TEXT,
    PRIMARY KEY (req_id, q_idx, analyze)
);
"""

SUMMARY_COLS = "id, app, ts, method, path, route, view, status, duration_ms, query_count, sql_ms"


class Store:
    def __init__(self, data_dir):
        os.makedirs(data_dir, exist_ok=True)
        self.path = os.path.join(data_dir, "traces.db")
        self.lock = threading.Lock()
        self.db = sqlite3.connect(self.path, check_same_thread=False)
        self.db.row_factory = sqlite3.Row
        self.db.executescript(SCHEMA)
        columns = {r[1] for r in self.db.execute("PRAGMA table_info(requests)")}
        for col in ("mem_before", "mem_after"):
            if col not in columns:  # added after the first release; old databases get the column now
                self.db.execute("ALTER TABLE requests ADD COLUMN %s INTEGER" % col)
        for table in ("asks", "chats"):  # whether the answer came from searching the project (added later)
            if "searched" not in {r[1] for r in self.db.execute("PRAGMA table_info(%s)" % table)}:
                self.db.execute("ALTER TABLE %s ADD COLUMN searched INTEGER DEFAULT 0" % table)
        self.db.commit()
        self.db.execute("PRAGMA journal_mode=WAL")

    def add_request(self, app, data):
        req = data.get("request", {})
        res = data.get("resolver", {}) or {}
        row = (
            data["id"],
            app,
            data.get("ts"),
            req.get("method"),
            req.get("path"),
            res.get("route") or req.get("path"),
            res.get("view"),
            (data.get("response") or {}).get("status"),
            data.get("duration_ms"),
            data.get("query_count"),
            data.get("sql_ms"),
            json.dumps(data),
        )
        memory = data.get("memory") or {}
        # Full variable values can be large: keep them out of the trace and in their own table, read per variable.
        values = []

        def pull(n):
            for c in n.get("children") or []:
                got = c.pop("values", None) or []
                for i, (line, name, value) in enumerate(got):
                    values.append((data["id"], c["id"], i, line, name, json.dumps(value)))
                if got:
                    c["has_values"] = True
                pull(c)
        pull(data.get("calls") or {})
        row = row[:11] + (json.dumps(data),)
        with self.lock:
            self.db.execute("DELETE FROM var_values WHERE req_id = ?", (data["id"],))
            if values:
                self.db.executemany("INSERT INTO var_values VALUES (?,?,?,?,?,?)", values)
            self.db.execute(
                "INSERT OR REPLACE INTO requests (id, app, ts, method, path, route, view, status, duration_ms, "
                "query_count, sql_ms, payload, mem_before, mem_after) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                row + (memory.get("before"), memory.get("after")))
            self.db.commit()
        return self.summary_from_row(dict(zip(SUMMARY_COLS.split(", "), row[:11])))

    @staticmethod
    def summary_from_row(row):
        return dict(row)

    def list_requests(self, app=None, q=None, method=None, route=None, limit=200, before=None):
        sql = "SELECT %s FROM requests WHERE 1=1" % SUMMARY_COLS
        args = []
        if app:
            sql += " AND app = ?"
            args.append(app)
        if q:
            sql += " AND (path LIKE ? OR route LIKE ? OR view LIKE ?)"
            args += ["%" + q + "%"] * 3
        methods = [m for m in (method or "").split(",") if m]  # "GET,POST" -> either
        if methods:
            sql += " AND method IN (%s)" % ",".join("?" * len(methods))
            args += methods
        if route:
            sql += " AND route = ?"
            args.append(route)
        if before:
            sql += " AND ts < ?"
            args.append(float(before))
        sql += " ORDER BY ts DESC LIMIT ?"
        args.append(int(limit))
        with self.lock:
            return [dict(r) for r in self.db.execute(sql, args)]

    def get_request(self, req_id):
        with self.lock:
            row = self.db.execute("SELECT app, payload FROM requests WHERE id = ?", (req_id,)).fetchone()
        if not row:
            return None, None
        return row["app"], json.loads(row["payload"])

    def latest_for_endpoint(self, method, route, app=None):
        sql = "SELECT id FROM requests WHERE method = ? AND route = ?"
        args = [method, route]
        if app:
            sql += " AND app = ?"
            args.append(app)
        sql += " ORDER BY ts DESC LIMIT 1"
        with self.lock:
            row = self.db.execute(sql, args).fetchone()
        return row["id"] if row else None

    def endpoints(self, app=None):
        sql = """
            SELECT app, method, route, MAX(view) AS view, COUNT(*) AS hits,
                   AVG(duration_ms) AS avg_ms, MAX(duration_ms) AS max_ms,
                   AVG(query_count) AS avg_queries, MAX(query_count) AS max_queries,
                   AVG(sql_ms) AS avg_sql_ms, MAX(ts) AS last_ts,
                   SUM(CASE WHEN status >= 400 THEN 1 ELSE 0 END) AS errors
            FROM requests %s
            GROUP BY app, method, route
            ORDER BY last_ts DESC
        """ % ("WHERE app = ?" if app else "")
        with self.lock:
            return [dict(r) for r in self.db.execute(sql, [app] if app else [])]

    def apps(self):
        with self.lock:
            return [r[0] for r in self.db.execute("SELECT DISTINCT app FROM requests ORDER BY app")]

    def delete_request(self, req_id):
        """Delete one captured request and everything kept with it (values, questions, chats, plans)."""
        with self.lock:
            for table in ("explains", "var_values", "asks", "chats", "chat_parts"):
                self.db.execute("DELETE FROM %s WHERE req_id = ?" % table, (req_id,))
            n = self.db.execute("DELETE FROM requests WHERE id = ?", (req_id,)).rowcount
            self.db.commit()
            return n > 0

    def clear(self, app=None):
        with self.lock:
            if app:
                self.db.execute("DELETE FROM explains WHERE req_id IN (SELECT id FROM requests WHERE app = ?)", (app,))
                self.db.execute("DELETE FROM var_values WHERE req_id IN (SELECT id FROM requests WHERE app = ?)", (app,))
                self.db.execute("DELETE FROM asks WHERE req_id IN (SELECT id FROM requests WHERE app = ?)", (app,))
                self.db.execute("DELETE FROM chats WHERE req_id IN (SELECT id FROM requests WHERE app = ?)", (app,))
                self.db.execute("DELETE FROM chat_parts WHERE req_id IN (SELECT id FROM requests WHERE app = ?)", (app,))
                self.db.execute("DELETE FROM requests WHERE app = ?", (app,))
            else:
                self.db.execute("DELETE FROM explains")
                self.db.execute("DELETE FROM var_values")
                self.db.execute("DELETE FROM asks")
                self.db.execute("DELETE FROM chats")
                self.db.execute("DELETE FROM chat_parts")
                self.db.execute("DELETE FROM requests")
            self.db.commit()

    def node_values(self, req_id, node):
        """Every full value recorded in one function call: [(line, name, value)] in order."""
        with self.lock:
            rows = self.db.execute("SELECT line, name, value FROM var_values WHERE req_id = ? AND node = ? ORDER BY ord",
                                   (req_id, int(node))).fetchall()
        return [(r["line"], r["name"], json.loads(r["value"])) for r in rows]

    def add_ask(self, req_id, node, line, question, answer, model, searched=False):
        with self.lock:
            self.db.execute("INSERT INTO asks (req_id, node, line, question, answer, model, created, searched) VALUES (?,?,?,?,?,?,?,?)",
                            (req_id, int(node), int(line), question, answer, model, time.time(), int(bool(searched))))
            self.db.commit()

    def asks(self, req_id):
        with self.lock:
            rows = self.db.execute("SELECT node, line, question, answer, model, created, searched FROM asks WHERE req_id = ? ORDER BY created",
                                   (req_id,)).fetchall()
        return [dict(r) for r in rows]

    def all_values(self, req_id):
        """Every full value recorded in a request: {node: [(line, name, value)]}."""
        with self.lock:
            rows = self.db.execute("SELECT node, line, name, value FROM var_values WHERE req_id = ? ORDER BY node, ord",
                                   (req_id,)).fetchall()
        out = {}
        for r in rows:
            out.setdefault(r["node"], []).append((r["line"], r["name"], json.loads(r["value"])))
        return out

    def chat_messages(self, req_id, chat=None):
        """Messages of one chat about a request (the latest chat when none is given): (chat, [messages])."""
        with self.lock:
            if chat is None:
                row = self.db.execute("SELECT MAX(chat) FROM chats WHERE req_id = ?", (req_id,)).fetchone()
                chat = row[0] or 1
            rows = self.db.execute("SELECT role, text, model, created, searched FROM chats WHERE req_id = ? AND chat = ? ORDER BY created, rowid",
                                   (req_id, int(chat))).fetchall()
        return int(chat), [dict(r) for r in rows]

    def chat_parts(self, req_id, chat):
        """The parts of the recording a conversation sends (None until its first message)."""
        with self.lock:
            row = self.db.execute("SELECT parts FROM chat_parts WHERE req_id = ? AND chat = ?", (req_id, int(chat))).fetchone()
        if row:
            return json.loads(row[0])
        # Conversations from before parts could be chosen sent everything.
        with self.lock:
            had = self.db.execute("SELECT 1 FROM chats WHERE req_id = ? AND chat = ? LIMIT 1", (req_id, int(chat))).fetchone()
        return ["request", "functions", "timeline", "values", "sql", "api_summary", "walkthrough"] if had else None

    def set_chat_parts(self, req_id, chat, parts):
        with self.lock:
            self.db.execute("INSERT OR REPLACE INTO chat_parts VALUES (?,?,?)", (req_id, int(chat), json.dumps(parts)))
            self.db.commit()

    def add_chat_message(self, req_id, chat, role, text, model=None, searched=False):
        with self.lock:
            self.db.execute("INSERT INTO chats (req_id, chat, role, text, model, created, searched) VALUES (?,?,?,?,?,?,?)",
                            (req_id, int(chat), role, text, model, time.time(), int(bool(searched))))
            self.db.commit()

    def var_history(self, req_id, node, name):
        """Every full value a variable had in one function call, in order."""
        with self.lock:
            rows = self.db.execute("SELECT line, value FROM var_values WHERE req_id = ? AND node = ? AND name = ? ORDER BY ord",
                                   (req_id, int(node), name)).fetchall()
        return [{"line": r["line"], "value": json.loads(r["value"])} for r in rows]

    def get_explain(self, req_id, q_idx, analyze):
        with self.lock:
            row = self.db.execute(
                "SELECT plan, error FROM explains WHERE req_id = ? AND q_idx = ? AND analyze = ?",
                (req_id, q_idx, int(analyze)),
            ).fetchone()
        if not row:
            return None
        return {"plan": json.loads(row["plan"]) if row["plan"] else None, "error": row["error"]}

    def put_explain(self, req_id, q_idx, analyze, plan, error):
        with self.lock:
            self.db.execute(
                "INSERT OR REPLACE INTO explains VALUES (?,?,?,?,?)",
                (req_id, q_idx, int(analyze), json.dumps(plan) if plan is not None else None, error),
            )
            self.db.commit()

    def explains_for(self, req_id):
        with self.lock:
            rows = self.db.execute(
                "SELECT q_idx, analyze, plan, error FROM explains WHERE req_id = ?", (req_id,)
            ).fetchall()
        out = {}
        for r in rows:
            # Prefer ANALYZE results when both exist.
            if r["q_idx"] in out and not r["analyze"]:
                continue
            out[r["q_idx"]] = {"plan": json.loads(r["plan"]) if r["plan"] else None, "error": r["error"],
                               "analyze": bool(r["analyze"])}
        return out

    def get_ai(self, keys):
        keys = [k for k in keys if k]
        if not keys:
            return {}
        with self.lock:
            rows = self.db.execute(
                "SELECT key, text, model FROM ai_summaries WHERE key IN (%s)" % ",".join("?" * len(keys)), keys
            ).fetchall()
        return {r["key"]: {"text": r["text"], "model": r["model"]} for r in rows}

    def put_ai(self, key, kind, text, model):
        with self.lock:
            self.db.execute("INSERT OR REPLACE INTO ai_summaries VALUES (?,?,?,?,?)",
                            (key, kind, text, model, time.time()))
            self.db.commit()

    def put_models(self, app, models):
        if not models:
            return
        with self.lock:
            self.db.executemany("INSERT OR REPLACE INTO models VALUES (?,?,?)",
                                [(app, m["table"], json.dumps(m)) for m in models if m.get("table")])
            self.db.commit()

    def get_models(self, app, tables=None):
        sql, args = "SELECT db_table, data FROM models WHERE app = ?", [app]
        if tables is not None:
            tables = list(tables)
            if not tables:
                return {}
            sql += " AND db_table IN (%s)" % ",".join("?" * len(tables))
            args += tables
        with self.lock:
            return {r["db_table"]: json.loads(r["data"]) for r in self.db.execute(sql, args)}

    def memory_history(self, app, method, route, limit=12):
        """Memory after each of the most recent calls of an endpoint, oldest first."""
        with self.lock:
            rows = self.db.execute(
                "SELECT ts, mem_before, mem_after FROM requests WHERE app = ? AND method = ? AND route = ? "
                "AND mem_after IS NOT NULL ORDER BY ts DESC LIMIT ?", (app, method, route, limit)).fetchall()
        return [dict(r) for r in reversed(rows)]

    def get_plans(self, app, templates):
        templates = list(templates)
        if not templates:
            return {}
        with self.lock:
            rows = self.db.execute(
                "SELECT template, plan, error FROM plan_cache WHERE app = ? AND template IN (%s)"
                % ",".join("?" * len(templates)), [app] + templates).fetchall()
        return {r["template"]: {"plan": json.loads(r["plan"]) if r["plan"] else None, "error": r["error"]} for r in rows}

    def put_plan(self, app, template, plan, error):
        with self.lock:
            self.db.execute("INSERT OR REPLACE INTO plan_cache VALUES (?,?,?,?)",
                            (app, template, json.dumps(plan) if plan is not None else None, error))
            self.db.commit()

    def get_table_rows(self, app, tables):
        tables = list(tables)
        if not tables:
            return {}
        with self.lock:
            rows = self.db.execute("SELECT db_table, est_rows FROM table_stats WHERE app = ? AND db_table IN (%s)"
                                   % ",".join("?" * len(tables)), [app] + tables).fetchall()
        return {r["db_table"]: r["est_rows"] for r in rows}

    def put_table_rows(self, app, rows):
        with self.lock:
            self.db.executemany("INSERT OR REPLACE INTO table_stats VALUES (?,?,?,?)",
                                [(app, t, n, time.time()) for t, n in rows.items()])
            self.db.commit()
