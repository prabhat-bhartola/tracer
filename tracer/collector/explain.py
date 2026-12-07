"""Run EXPLAIN and index lookups against the backend's PostgreSQL database.

Safety:
  * Every statement runs inside a READ ONLY transaction that is rolled back.
  * Plain EXPLAIN never executes the query (it only plans it).
  * EXPLAIN ANALYZE (which does execute) is opt-in and only allowed for SELECT
    statements; the read-only transaction blocks any write they might attempt.
"""
import threading

from .analysis import operation

EXPLAINABLE = {"SELECT", "INSERT", "UPDATE", "DELETE"}
TIMEOUT_MS = 15000


class ExplainError(Exception):
    pass


class Explainer:
    def __init__(self):
        self.configs = {}  # app -> {alias: dsn kwargs}  (memory only, never written to disk)
        self.conns = {}
        self.lock = threading.Lock()

    def register(self, app, dbs):
        with self.lock:
            self.configs[app] = dbs or {}
            for key in [k for k in self.conns if k[0] == app]:
                try:
                    self.conns.pop(key).close()
                except Exception:
                    pass

    def has_db(self, app):
        return bool(self.configs.get(app))

    def _connect(self, app, alias):
        try:
            import psycopg
        except ImportError:
            raise ExplainError(
                "psycopg is not installed for the collector's Python. Start the collector with a Python "
                "that has psycopg (for example the backend's venv: TRACER_PYTHON=venv/bin/python)."
            )
        if app in self.configs and not self.configs[app]:
            raise ExplainError("The backend's database isn't PostgreSQL, so EXPLAIN and index details aren't available.")
        cfg = (self.configs.get(app) or {}).get(alias or "default")
        if cfg is None:
            cfg = next(iter((self.configs.get(app) or {}).values()), None)
        if cfg is None:
            raise ExplainError(
                "No database settings received from the backend yet. Make a request to the backend "
                "started with `tracer run` and try again."
            )
        kwargs = {k: v for k, v in cfg.items() if k != "options" and v}
        kwargs.update(cfg.get("options") or {})
        kwargs.setdefault("connect_timeout", 10)
        kwargs["application_name"] = "endpoint-tracer"
        try:
            # autocommit so our explicit BEGIN READ ONLY really starts the transaction
            return psycopg.connect(autocommit=True, **kwargs)
        except Exception as exc:
            raise ExplainError("Could not connect to the database: %s" % exc)

    def _run(self, app, alias, fn):
        key = (app, alias or "default")
        with self.lock:
            conn = self.conns.get(key)
            if conn is None or conn.closed:
                conn = self.conns[key] = self._connect(app, alias)
            try:
                with conn.cursor() as cur:
                    cur.execute("BEGIN READ ONLY")
                    try:
                        cur.execute("SET LOCAL statement_timeout = %d" % TIMEOUT_MS)
                        return fn(cur)
                    finally:
                        cur.execute("ROLLBACK")
            except ExplainError:
                raise
            except Exception as exc:
                if conn.closed or conn.broken:
                    self.conns.pop(key, None)
                raise ExplainError(str(exc).strip())

    def explain(self, app, query, analyze=False):
        sql = query.get("full")
        if query.get("many"):
            raise ExplainError("Bulk (executemany) statements can't be explained.")
        if not sql:
            raise ExplainError("The final SQL with parameters wasn't captured for this statement.")
        op = operation(sql)
        if op not in EXPLAINABLE:
            raise ExplainError("%s statements have no query plan." % (op or "This"))
        if analyze and op != "SELECT":
            raise ExplainError("EXPLAIN ANALYZE is only allowed for SELECT statements.")
        options = "ANALYZE, BUFFERS, FORMAT JSON" if analyze else "FORMAT JSON"

        def run(cur):
            # No parameters are passed, so psycopg sends the text as-is (literal % signs are safe).
            cur.execute("EXPLAIN (%s) %s" % (options, sql))
            value = cur.fetchone()[0]
            if isinstance(value, str):
                import json

                value = json.loads(value)
            return value

        return self._run(app, query.get("db"), run)

    def indexes(self, app, tables, alias=None):
        if not tables:
            return {}

        def run(cur):
            cur.execute(
                """
                SELECT t.relname, i.relname, ix.indisprimary, ix.indisunique,
                       pg_get_indexdef(ix.indexrelid), pg_relation_size(ix.indexrelid),
                       COALESCE(s.idx_scan, 0), t.reltuples::bigint
                FROM pg_index ix
                JOIN pg_class i ON i.oid = ix.indexrelid
                JOIN pg_class t ON t.oid = ix.indrelid
                JOIN pg_namespace n ON n.oid = t.relnamespace
                LEFT JOIN pg_stat_user_indexes s ON s.indexrelid = ix.indexrelid
                WHERE t.relname = ANY(%s) AND n.nspname NOT IN ('pg_catalog', 'information_schema')
                ORDER BY t.relname, ix.indisprimary DESC, i.relname
                """,
                (list(tables),),
            )
            out = {t: {"indexes": [], "estimated_rows": None} for t in tables}
            for rel, name, primary, unique, definition, size, scans, rows in cur.fetchall():
                entry = out.setdefault(rel, {"indexes": [], "estimated_rows": None})
                entry["estimated_rows"] = rows
                entry["indexes"].append(
                    {"name": name, "primary": primary, "unique": unique, "definition": definition,
                     "size_bytes": size, "total_scans": scans}
                )
            return out

        return self._run(app, alias, run)
