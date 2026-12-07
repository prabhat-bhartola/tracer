""""Things to look at": checks run on one captured request.

Each finding: {"id", "category", "severity" (high | medium | info), "title", "detail", "queries": [...]}.
Severity means: high = very likely a real problem, medium = worth a look, info = good to know.
"""
import json
import re

from .analysis import plan_facts, walk_plan

SLOW_ENDPOINT_MS = 1000
SLOW_EXTERNAL_MS = 500
MANY_QUERIES = 50
MANY_ROWS = 1000
BIG_TABLE_ROWS = 10000
MEMORY_JUMP = 30 * 1024 * 1024
LEAK_GROWTH = 20 * 1024 * 1024
LARGE_RESPONSE = 1024 * 1024
WIDE_SELECT = 20
HOT_SPOT_MS = 100
_SENSITIVE = ("password", "passwd", "secret", "token", "otp", "api_key", "apikey")
_FRAMEWORK_TABLES = ("django_", "auth_", "authtoken_", "token_blacklist")
_WRITES = ("INSERT", "UPDATE", "DELETE")


def _mb(n):
    return "%.1f MB" % (n / 1024.0 / 1024.0)


def _ms(n):
    return "%.0f ms" % n if n < 1000 else "%.2f s" % (n / 1000.0)


def _strip_strings(sql):
    return re.sub(r"'(?:[^']|'')*'", "''", sql or "")


def _where_part(sql):
    m = re.search(r"\bWHERE\b(.*?)(?:\bGROUP BY\b|\bORDER BY\b|\bLIMIT\b|\bOFFSET\b|\bRETURNING\b|$)", sql or "",
                  re.IGNORECASE | re.DOTALL)
    return m.group(1) if m else ""


def _host(c):
    default = 443 if c.get("scheme") == "https" else 80
    return c["host"] if not c.get("port") or c["port"] == default else "%s:%s" % (c["host"], c["port"])


def _origin(q):
    s = q.get("stack") or []
    return " (from %s at %s:%s)" % (s[0][2], s[0][0], s[0][1]) if s else ""


def _groups(queries, pred):
    """Group matching queries by their SQL template so one finding covers repeats."""
    out = {}
    for q in queries:
        if pred(q):
            out.setdefault(q.get("sql"), []).append(q)
    return out


def findings(data, analysis, explains=None, history=None, table_rows=None):
    explains = explains or {}
    table_rows = table_rows or {}
    queries = data.get("queries") or []
    req = data.get("request") or {}
    resp = data.get("response") or {}
    method = (req.get("method") or "").upper()
    status = resp.get("status") or 0
    out = []

    def add(fid, category, severity, title, detail, qs=()):
        out.append({"id": fid, "category": category, "severity": severity, "title": title, "detail": detail,
                    "queries": [q["i"] if isinstance(q, dict) else q for q in qs][:50]})

    # ------------------------------------------------------------------ database
    for n in analysis.get("n_plus_one") or []:
        add("n_plus_one", "Database", "high", "Possible N+1 queries",
            "One statement ran %d times with different parameters (%s in total). Usually a query inside a loop; "
            "select_related/prefetch_related or one query with IN (...) can replace it." % (n["count"], _ms(n["ms"])),
            n["queries"])
    if analysis.get("duplicates"):
        extra = sum(len(g) - 1 for g in analysis["duplicates"])
        add("duplicates", "Database", "medium", "Duplicate statements",
            "%d identical statement(s) (same SQL and parameters) repeated, %d redundant call(s). The result could be "
            "reused." % (len(analysis["duplicates"]), extra), [g[0] for g in analysis["duplicates"]])
    slow = [queries[i] for i in analysis.get("slow") or []]
    if slow:
        worst = max(slow, key=lambda q: q.get("ms") or 0)
        add("slow_queries", "Database", "high" if worst["ms"] >= 500 else "medium", "Slow statements",
            "%d statement(s) took over %d ms; the slowest took %s%s." % (
                len(slow), analysis.get("slow_threshold_ms", 100), _ms(worst["ms"]), _origin(worst)), slow)

    # Missing indexes: sequential scans on tables that aren't tiny.
    seq = {}
    for q in queries:
        ex = explains.get(q["i"])
        if not ex or not ex.get("plan"):
            continue
        root = ex["plan"][0]["Plan"] if isinstance(ex["plan"], list) and ex["plan"] and "Plan" in ex["plan"][0] else None
        if root is None:
            continue
        for node in walk_plan(root):
            if node["type"] == "Seq Scan" and node["relation"]:
                size = table_rows.get(node["relation"])
                if (size is not None and size >= MANY_ROWS) or (size is None and (node["rows"] or 0) >= MANY_ROWS):
                    seq.setdefault(node["relation"], {"size": size, "queries": [], "filter": node["filter"]})
                    seq[node["relation"]]["queries"].append(q)
    for table, info in seq.items():
        size = info["size"]
        add("seq_scan", "Database", "high" if (size or 0) >= 100000 else "medium",
            "Sequential scan on %s%s" % (table, " (~%s rows)" % format(size, ",") if size else ""),
            "%d statement(s) read the whole table instead of using an index%s. An index on the filtered column(s) "
            "would usually help." % (len(info["queries"]), (", filtering on " + info["filter"][:160]) if info["filter"] else ""),
            info["queries"])

    # Large result sets (rows the database returned) vs. whole tables loaded into Python (rows the code read).
    for q in queries:
        fetched = (q.get("result") or {}).get("fetched") or 0
        rows = q.get("rows") if (q.get("rows") or -1) >= 0 else 0
        big = max(fetched, rows)
        if big < MANY_ROWS or q.get("op") != "SELECT":
            continue
        no_where = not re.search(r"\bWHERE\b", q.get("sql") or "", re.IGNORECASE)
        if fetched >= MANY_ROWS:
            add("whole_table", "Memory", "high" if fetched >= 10000 else "medium",
                "%s rows loaded into Python" % format(fetched, ","),
                "Statement #%d%s returned %s rows and the code read all of them%s. If only a count, a page or a few "
                "fields are needed, use .count(), slicing, .values()/.only() or iterator()." % (
                    q["i"] + 1, _origin(q), format(fetched, ","), " (no WHERE: the entire table)" if no_where else ""), [q])
        else:
            add("large_result", "Database", "medium", "Large result set (%s rows)" % format(big, ","),
                "Statement #%d%s matched %s rows." % (q["i"] + 1, _origin(q), format(big, ",")), [q])
    for sql, group in _groups(queries, lambda q: q.get("op") == "SELECT" and not re.search(r"\bLIMIT\b", q.get("sql") or "", re.I)
                              and any((table_rows.get(t) or 0) >= BIG_TABLE_ROWS for t in q.get("tables") or [])).items():
        big_tables = [t for t in group[0].get("tables") or [] if (table_rows.get(t) or 0) >= BIG_TABLE_ROWS]
        if any(o["id"] in ("whole_table", "large_result") and group[0]["i"] in o["queries"] for o in out):
            continue
        add("no_limit", "Database", "info", "No LIMIT on a large table",
            "Statement #%d%s has no LIMIT and reads %s (~%s rows). It's fine while the filter stays selective."
            % (group[0]["i"] + 1, _origin(group[0]), ", ".join(big_tables),
               format(max(table_rows[t] for t in big_tables), ",")), group)

    # LIMIT without ORDER BY: the database may return any matching row.
    def unordered(q):
        sql = _strip_strings(q.get("sql"))
        if q.get("op") != "SELECT" or not re.search(r"\bLIMIT\b", sql, re.I) or re.search(r"\bORDER BY\b", sql, re.I):
            return False
        if re.match(r"\s*SELECT\s+(?:\(1\)|1)\s+AS\s+\"a\"", sql, re.I):
            return False  # .exists(): any row will do
        where = _where_part(sql)
        if re.search(r"\"(?:id|pk|uuid)\"\s*=\s*%s", where, re.I) or re.search(r"_id\"\s*=\s*%s\s*$", where.strip(), re.I):
            return False  # looking up one row by key
        return True
    for sql, group in _groups(queries, unordered).items():
        add("unordered_limit", "Database", "medium", "LIMIT without ORDER BY",
            "Statement #%d%s picks rows with LIMIT but no ORDER BY, so the database may return a different row each "
            "time (typical for .first()/[0] on an unordered queryset). Add an order_by() if the choice matters."
            % (group[0]["i"] + 1, _origin(group[0])), group)

    # Filters that stop an index from being used.
    def index_defeat(q):
        where = _where_part(q.get("full") or q.get("sql") or "")
        reasons = []
        if re.search(r"\bI?LIKE\s+(?:UPPER\(|LOWER\()?\s*'%", where, re.I) or re.search(r"\bI?LIKE\s+(?:UPPER\(|LOWER\()?\s*%s", where, re.I) and "'%" in str(q.get("params")):
            reasons.append("a LIKE pattern that starts with %")
        if re.search(r"\b(UPPER|LOWER|DATE|EXTRACT|COALESCE|TRIM|CAST|DATE_TRUNC)\s*\(\s*\"", where, re.I) or re.search(r"\"\s*::\s*(date|text|varchar)", where, re.I):
            reasons.append("a function or cast applied to a column")
        return reasons
    for sql, group in _groups(queries, lambda q: bool(index_defeat(q))).items():
        add("index_defeat", "Database", "medium", "Filter that can't use an index",
            "Statement #%d%s filters with %s, so a normal index on that column can't be used. Consider an "
            "expression/trigram index, or filter on the raw column (e.g. a date range instead of DATE(col))."
            % (group[0]["i"] + 1, _origin(group[0]), " and ".join(index_defeat(group[0]))), group)

    # Unused columns: SELECT of every column of a wide table.
    def wide(q):
        if q.get("op") != "SELECT":
            return 0
        m = re.match(r"\s*SELECT\s+(?:DISTINCT\s+)?(.*?)\s+FROM\s", q.get("sql") or "", re.I | re.S)
        return len(re.findall(r"\"[^\"]+\"\.\"[^\"]+\"", m.group(1))) if m else 0
    for sql, group in _groups(queries, lambda q: wide(q) >= WIDE_SELECT).items():
        add("wide_select", "Database", "info", "Fetches %d columns" % wide(group[0]),
            "Statement #%d%s selects %d columns%s. If the code uses only a few, .only() or .values() would fetch less."
            % (group[0]["i"] + 1, _origin(group[0]), wide(group[0]),
               (" and ran %d times" % len(group)) if len(group) > 1 else ""), group)

    # Row locks and long transactions.
    locks = [q for q in queries if re.search(r"\bFOR\s+(UPDATE|NO KEY UPDATE|SHARE|KEY SHARE)\b", _strip_strings(q.get("sql")), re.I)]
    if locks:
        add("row_locks", "Database", "info", "Rows locked (SELECT … FOR UPDATE)",
            "%d statement(s) lock rows until the transaction ends; other requests touching the same rows wait."
            % len(locks), locks)
    run, longest = [], (0, [])
    for q in queries + [None]:
        if q is not None and q.get("atomic"):
            run.append(q)
            continue
        if len(run) >= 2:
            span = (run[-1]["t0"] + (run[-1].get("ms") or 0)) - run[0]["t0"]
            if span > longest[0]:
                longest = (span, run)
        run = []
    if longest[0] >= 1000:
        add("long_transaction", "Database", "medium", "Transaction open for %s" % _ms(longest[0]),
            "A transaction stayed open for %s across %d statements. Locks taken inside it are held that long, so "
            "keep slow work (external calls, heavy Python) outside transaction.atomic." % (_ms(longest[0]), len(longest[1])),
            longest[1])

    # ------------------------------------------------------------------ speed
    total = data.get("duration_ms") or 0
    sql_ms = data.get("sql_ms") or 0
    http_calls = data.get("http_calls") or []
    http_ms = sum(c.get("ms") or 0 for c in http_calls)
    connects = data.get("db_connects") or []
    connect_ms = sum(c.get("ms") or 0 for c in connects)
    if total >= SLOW_ENDPOINT_MS:
        add("slow_endpoint", "Speed", "high" if total >= 3000 else "medium", "Slow request (%s)" % _ms(total),
            "Time went to: SQL %s, opening database connections %s, external calls %s, Python %s." % (
                _ms(sql_ms), _ms(connect_ms), _ms(http_ms), _ms(max(total - sql_ms - connect_ms - http_ms, 0))))
    if connect_ms >= 200:
        add("db_connect", "Speed", "info", "Opening the database connection took %s" % _ms(connect_ms),
            "This request had to open a new database connection. That happens on the first request and whenever "
            "CONN_MAX_AGE expires; a remote database (like an RDS host) makes it slower.")
    if len(queries) > MANY_QUERIES:
        add("many_queries", "Speed", "high" if len(queries) > 200 else "medium", "%d SQL statements" % len(queries),
            "This request ran %d statements. Each one is a round trip to the database; batching or prefetching "
            "usually cuts this down." % len(queries))
    per_table = {}
    for q in queries:
        for t in q.get("tables") or []:
            per_table.setdefault(t, set()).add(q.get("sql"))
    for t, templates in per_table.items():
        if len(templates) >= 5:
            add("table_many_shapes", "Speed", "info", "%s queried %d different ways" % (t, len(templates)),
                "%s was read with %d different statements; some may be combinable." % (t, len(templates)),
                [q for q in queries if t in (q.get("tables") or [])])

    # Python hot spots: time spent in a function itself, not in children, SQL or HTTP.
    if data.get("calls"):
        hot = {}
        def visit(node):
            for c in node.get("children", []):
                dur = (c.get("t1") or c["t0"]) - c["t0"]
                child_ms = sum((g.get("t1") or g["t0"]) - g["t0"] for g in c.get("children", []))
                own_sql = sum(queries[i].get("ms") or 0 for i in c.get("q", []) if i < len(queries)) + \
                    sum(x.get("ms") or 0 for x in connects if x.get("node") == c["id"])
                own_http = sum(h.get("ms") or 0 for h in http_calls
                               if h.get("stack") and h["stack"][0][2] == c["fn"] and c["t0"] <= h["t0"] <= (c.get("t1") or 1e12))
                key = (c["fn"], c["file"], c["line"])
                hot[key] = hot.get(key, 0) + max(dur - child_ms - own_sql - own_http, 0)
                visit(c)
        visit(data["calls"])
        threshold = max(HOT_SPOT_MS, total * 0.25)
        for (fn, file, line), ms in sorted(hot.items(), key=lambda kv: -kv[1])[:3]:
            if ms >= threshold:
                add("hot_spot", "Speed", "medium", "Python hot spot: %s" % fn,
                    "%s spent %s (%.0f%% of the request) running its own Python code, not SQL or other functions "
                    "(%s:%s). Tracing adds overhead, so compare with other functions rather than trusting the absolute "
                    "number." % (fn, _ms(ms), 100.0 * ms / max(total, 1), file, line))

    # External calls.
    if http_calls:
        add("external_calls", "Speed", "info", "%d external call(s), %s" % (len(http_calls), _ms(http_ms)),
            "; ".join("%s %s://%s%s → %s in %s" % (c["method"], c["scheme"], _host(c), c["path"],
                                                   c.get("status") or c.get("error") or "?", _ms(c.get("ms") or 0))
                      for c in http_calls[:6]) + (" …" if len(http_calls) > 6 else ""))
        for c in http_calls:
            if c.get("error") or (c.get("status") or 0) >= 500:
                add("external_failed", "Speed", "high", "External call failed: %s" % _host(c),
                    "%s %s%s returned %s after %s%s." % (c["method"], _host(c), c["path"], c.get("error") or c.get("status"),
                                                      _ms(c.get("ms") or 0), _origin(c)))
            elif (c.get("ms") or 0) >= SLOW_EXTERNAL_MS:
                add("external_slow", "Speed", "medium", "Slow external call: %s (%s)" % (_host(c), _ms(c["ms"])),
                    "%s %s%s took %s, and the request waited for it%s. Consider a background task (e.g. Celery)."
                    % (c["method"], _host(c), c["path"], _ms(c["ms"]), _origin(c)))
        seen = {}
        for c in http_calls:
            seen.setdefault((c["method"], _host(c), c["path"]), []).append(c)
        for (m, host, path), calls in seen.items():
            if len(calls) > 1:
                add("external_repeated", "Speed", "medium", "Same external call made %d times" % len(calls),
                    "%s %s%s was called %d times in one request (%s total)." % (
                        m, host, path, len(calls), _ms(sum(c.get("ms") or 0 for c in calls))))

    # ------------------------------------------------------------------ memory
    mem = data.get("memory") or {}
    if mem.get("before") and mem.get("after") and mem["after"] - mem["before"] >= MEMORY_JUMP:
        grew = mem["after"] - mem["before"]
        add("memory_jump", "Memory", "high" if grew >= 100 * 1024 * 1024 else "medium",
            "Memory grew by %s" % _mb(grew),
            "The backend process went from %s to %s while handling this request. Large querysets or lists built in "
            "memory are the usual cause. (Process memory, so other requests running at the same time also count.)"
            % (_mb(mem["before"]), _mb(mem["after"])))
    hist = [h for h in (history or []) if h.get("mem_after")]
    if len(hist) >= 5:
        values = [h["mem_after"] for h in hist]
        ups = sum(1 for a, b in zip(values, values[1:]) if b > a)
        growth = values[-1] - values[0]
        if growth >= LEAK_GROWTH and ups >= 0.8 * (len(values) - 1):
            add("memory_leak", "Memory", "medium", "Possible memory leak",
                "Over the last %d calls of this endpoint, process memory kept rising: %s → %s (+%s) instead of "
                "settling. Look for module-level caches, lists or dicts that grow on every call."
                % (len(values), _mb(values[0]), _mb(values[-1]), _mb(growth)))
    size = resp.get("size") or 0
    if size >= LARGE_RESPONSE:
        add("large_response", "Memory", "high" if size >= 5 * LARGE_RESPONSE else "medium",
            "Large response (%s)" % _mb(size),
            "The response body is %s. Pagination or returning fewer fields would make it faster for the app to "
            "download and parse." % _mb(size))

    # ------------------------------------------------------------------ safety
    writes = [q for q in queries if q.get("op") in _WRITES]
    if method in ("GET", "HEAD", "OPTIONS") and writes:
        tables = sorted({t for q in writes for t in q.get("tables") or []})
        add("write_on_get", "Safety", "medium", "Data changed on a %s request" % method,
            "%d write(s) to %s. GET requests are expected to be read-only: browsers, proxies and retries may repeat "
            "them.%s" % (len(writes), ", ".join(tables),
                         " (django_session/last_login writes come from Django itself.)" if set(tables) <= {"django_session", "auth_user"} else ""),
            writes)
    outside = [q for q in writes if not q.get("atomic")]
    if len(writes) >= 2 and outside:
        add("no_transaction", "Safety", "medium", "Writes without a transaction",
            "%d of %d writes ran outside transaction.atomic. If the request fails halfway, the earlier writes stay "
            "and the data is left half-updated." % (len(outside), len(writes)), outside)

    def injection(q):
        if q.get("params") not in (None, "()", "[]", "{}", "None"):
            return False
        body = _where_part(q.get("sql")) + " " + " ".join(re.findall(r"\bVALUES\s*\((.*?)\)", q.get("sql") or "", re.I | re.S)) \
            + " " + " ".join(re.findall(r"\bSET\s+(.*?)\bWHERE\b", q.get("sql") or "", re.I | re.S))
        return bool(re.search(r"'[^']+'|=\s*-?\d+(?:\.\d+)?\b", body))
    for sql, group in _groups(queries, injection).items():
        add("sql_injection", "Safety", "high", "Possible SQL injection",
            "Statement #%d%s has values written into the SQL text instead of passed as parameters. If any of them "
            "comes from the request, it can be abused. Use cursor.execute(sql, params) or the ORM."
            % (group[0]["i"] + 1, _origin(group[0])), group)

    body = resp.get("body") or ""
    parsed = None
    if body and "json" in (resp.get("content_type") or ""):
        try:
            parsed = json.loads(body)
        except ValueError:
            parsed = None
    sensitive = set()
    def scan(value, depth=0):
        if depth > 6:
            return
        if isinstance(value, dict):
            for k, v in value.items():
                if any(s in str(k).lower() for s in _SENSITIVE):
                    sensitive.add(str(k))
                scan(v, depth + 1)
        elif isinstance(value, list):
            for v in value[:50]:
                scan(v, depth + 1)
    if parsed is not None:
        scan(parsed)
    elif body:
        sensitive.update(re.findall(r'"([A-Za-z_]*(?:password|secret|token|otp|api_key)[A-Za-z_]*)"\s*:', body, re.I))
    if sensitive:
        add("sensitive_response", "Safety", "medium", "Sensitive-looking fields in the response",
            "The response contains %s. Expected for a login or token endpoint, otherwise these shouldn't be sent to "
            "the client. (Their values are hidden in this tool.)" % ", ".join(sorted(sensitive)[:8]))

    if 200 <= status < 300 and isinstance(parsed, dict):
        lowered = {str(k).lower(): v for k, v in parsed.items()}
        flag = None
        for key in ("error", "errors", "error_message", "err"):
            if lowered.get(key):
                flag = "an \"%s\" field" % key
        if lowered.get("success") is False or str(lowered.get("status", "")).lower() in ("error", "fail", "failed", "failure"):
            flag = "success: false" if lowered.get("success") is False else "status: %s" % lowered.get("status")
        if flag:
            add("error_in_200", "Safety", "medium", "Error reported with status %d" % status,
                "The response is %d but its body contains %s. Clients that check the status code will treat it as "
                "success." % (status, flag))

    user = data.get("user") or {}
    headers = req.get("headers") or {}
    has_credentials = "authorization" in headers or "sessionid" in (headers.get("cookie") or "") or headers.get("cookie") == "***"
    business = sorted({t for q in queries for t in q.get("tables") or [] if not t.startswith(_FRAMEWORK_TABLES)})
    if 200 <= status < 300 and business and (user.get("authenticated") is False or
                                             (user.get("authenticated") is None and not has_credentials)):
        changed = sorted({t for q in writes for t in q.get("tables") or [] if not t.startswith(_FRAMEWORK_TABLES)})
        add("unauthenticated", "Safety", "medium" if changed else "info", "Answered without a logged-in user",
            "No user was logged in, yet the request %s %s. That's fine for a public endpoint; otherwise check "
            "its permission classes." % (
                "changed" if changed else "read", ", ".join((changed or business)[:6])))

    # Swallowed exceptions (needs --lines): raised in project code, but the request didn't fail with them.
    if data.get("lines_recorded") and data.get("calls") and status < 500 and not data.get("error"):
        caught = {}
        def visit_exc(node):
            for c in node.get("children", []):
                for line, changes in c.get("lines") or []:
                    if changes and "raised" in changes:
                        caught.setdefault(changes["raised"], (c["fn"], c["file"], line))
                visit_exc(c)
        visit_exc(data["calls"])
        for message, (fn, file, line) in list(caught.items())[:8]:
            name = message.split(":", 1)[0]
            add("swallowed_exception", "Safety", "info" if name in ("DoesNotExist", "StopIteration", "KeyError",
                                                                  "AttributeError", "ObjectDoesNotExist") else "medium",
                "Exception raised and caught: %s" % name,
                "%s was raised in %s (%s:%s) and handled without failing the request. Make sure it's handled on "
                "purpose and not hiding a bug." % (message[:200], fn, file, line))

    for kind, level, sev in (("log", "ERROR", "high"), ("log", "CRITICAL", "high"), ("log", "WARNING", "medium"),
                             ("warning", "WARNING", "info")):
        logs = [l for l in data.get("logs") or [] if l["kind"] == kind and l["level"] == level]
        if logs:
            title = {"ERROR": "Errors logged", "CRITICAL": "Critical errors logged"}.get(level) if kind == "log" else None
            title = title or ("Warnings logged" if kind == "log" else "Python warnings")
            add("logs_%s_%s" % (kind, level.lower()), "Safety", sev, "%s (%d)" % (title, len(logs)),
                "; ".join("%s%s at %s" % (l["message"][:160], (" [%s]" % l["exception"]) if l.get("exception") else "",
                                          l["where"]) for l in logs[:4]) + (" …" if len(logs) > 4 else ""))

    order = {"high": 0, "medium": 1, "info": 2}
    out.sort(key=lambda f: order[f["severity"]])
    return out
