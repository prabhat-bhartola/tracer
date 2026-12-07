"""Derive tables, operations, duplicate/N+1 patterns and plan facts from a trace."""
import re
from collections import OrderedDict

SLOW_QUERY_MS = 100.0

_TABLE_RE = re.compile(
    r'\b(FROM|JOIN|INTO|UPDATE)\s+(?:ONLY\s+)?((?:"[^"]+"|[A-Za-z_][\w$]*)(?:\.(?:"[^"]+"|[A-Za-z_][\w$]*))?)(?!\s*\.)'
    r'(?!\s*\()',
    re.IGNORECASE,
)
_SKIP_WORDS = {"select", "lateral", "unnest", "generate_series", "values", "set"}


def _unquote(name):
    parts = [p.strip('"') for p in re.findall(r'"[^"]+"|[^.]+', name)]
    return parts[-1] if parts else name


def operation(sql):
    word = (sql or "").lstrip().split(None, 1)
    op = word[0].upper() if word else ""
    if op == "WITH":
        upper = sql.upper()
        for candidate in ("INSERT", "UPDATE", "DELETE"):
            if re.search(r"\)\s*%s\b" % candidate, upper):
                return candidate
        return "SELECT"
    return op


def tables_in(sql):
    found = OrderedDict()
    if not sql:
        return []
    # Ignore EXTRACT(x FROM col) style expressions.
    cleaned = re.sub(r"EXTRACT\s*\([^)]*\)", "", sql, flags=re.IGNORECASE)
    cleaned = re.sub(r"'(?:[^']|'')*'", "''", cleaned)
    for _kw, name in _TABLE_RE.findall(cleaned):
        table = _unquote(name)
        if table.lower() in _SKIP_WORDS:
            continue
        found[table] = True
    return list(found)


def walk_plan(node, out=None, depth=0):
    """Flatten an EXPLAIN (FORMAT JSON) plan into a list of nodes."""
    if out is None:
        out = []
    if not isinstance(node, dict):
        return out
    out.append(
        {
            "depth": depth,
            "type": node.get("Node Type"),
            "relation": node.get("Relation Name"),
            "alias": node.get("Alias"),
            "index": node.get("Index Name"),
            "cost": node.get("Total Cost"),
            "rows": node.get("Plan Rows"),
            "actual_ms": node.get("Actual Total Time"),
            "actual_rows": node.get("Actual Rows"),
            "loops": node.get("Actual Loops"),
            "filter": node.get("Filter") or node.get("Index Cond") or node.get("Hash Cond") or node.get("Recheck Cond"),
        }
    )
    for child in node.get("Plans", []) or []:
        walk_plan(child, out, depth + 1)
    return out


def plan_facts(plan):
    """Return (indexes used per table, seq-scanned tables) from a plan."""
    indexes = {}
    seq = set()
    if not plan:
        return indexes, seq
    root = plan[0]["Plan"] if isinstance(plan, list) and plan and "Plan" in plan[0] else plan
    for n in walk_plan(root):
        if n["index"]:
            indexes.setdefault(n["relation"] or "?", set()).add(n["index"])
        if n["type"] == "Seq Scan" and n["relation"]:
            seq.add(n["relation"])
    return indexes, seq


def analyze_request(data, explains=None):
    queries = data.get("queries") or []
    explains = explains or {}
    tables = OrderedDict()
    templates = OrderedDict()
    exact = {}
    for q in queries:
        op = operation(q.get("sql"))
        q["op"] = op
        q["tables"] = tables_in(q.get("sql"))
        for t in q["tables"]:
            info = tables.setdefault(t, {"table": t, "ops": {}, "count": 0, "ms": 0.0, "queries": [],
                                         "indexes_used": set(), "seq_scans": 0})
            info["ops"][op] = info["ops"].get(op, 0) + 1
            info["count"] += 1
            info["ms"] += q.get("ms") or 0
            info["queries"].append(q["i"])
        templates.setdefault(q.get("sql"), []).append(q["i"])
        key = (q.get("sql"), q.get("params"))
        exact.setdefault(key, []).append(q["i"])
        ex = explains.get(q["i"])
        if ex and ex.get("plan"):
            idx, seq = plan_facts(ex["plan"])
            q["indexes_used"] = sorted({i for s in idx.values() for i in s})
            q["seq_scans"] = sorted(seq)
            for rel, names in idx.items():
                if rel in tables:
                    tables[rel]["indexes_used"] |= names
            for rel in seq:
                if rel in tables:
                    tables[rel]["seq_scans"] += 1

    for info in tables.values():
        info["indexes_used"] = sorted(info["indexes_used"])

    duplicates = [ids for ids in exact.values() if len(ids) > 1]
    n_plus_one = []
    for sql, ids in templates.items():
        if len(ids) >= 3:
            params = {queries[i].get("params") for i in ids}
            if len(params) > 1:
                n_plus_one.append({"sql": sql, "queries": ids, "count": len(ids),
                                   "ms": sum(queries[i].get("ms") or 0 for i in ids)})
    slow = [q["i"] for q in queries if (q.get("ms") or 0) >= SLOW_QUERY_MS]
    ops = {}
    for q in queries:
        ops[q["op"]] = ops.get(q["op"], 0) + 1
    return {
        "tables": list(tables.values()),
        "duplicates": duplicates,
        "n_plus_one": n_plus_one,
        "slow": slow,
        "ops": ops,
        "slow_threshold_ms": SLOW_QUERY_MS,
    }
