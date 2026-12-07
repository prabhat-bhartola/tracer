"""Render one trace as a Markdown document describing the endpoint."""
import datetime


def _fmt_ms(ms):
    if ms is None:
        return "?"
    return "%.1f ms" % ms if ms < 1000 else "%.2f s" % (ms / 1000.0)


_INLINE = ("<genexpr>", "<listcomp>", "<dictcomp>", "<setcomp>")


def _inline(children, into):
    """Fold comprehensions/generator expressions into the function that contains them."""
    out = []
    for c in children or []:
        if c["fn"].endswith(_INLINE):
            into.extend(c.get("q", []))
            out.extend(_inline(c.get("children"), into))
        else:
            out.append(c)
    return out


def collapse(node):
    """Merge consecutive-or-repeated sibling calls of the same function into one entry."""
    merged = []
    index = {}
    for child in _inline(node.get("children", []), node.setdefault("q", [])):
        child["children"] = _inline(child.get("children"), child.setdefault("q", []))
        key = (child["fn"], child["file"])
        dur = (child.get("t1") or child["t0"]) - child["t0"]
        if key in index:
            m = index[key]
            m["count"] += 1
            m["ms"] += dur
            m["q"] += child.get("q", [])
            m["_kids"].append(child)
        else:
            m = {"fn": child["fn"], "file": child["file"], "line": child["line"], "count": 1, "ms": dur,
                 "q": list(child.get("q", [])), "_kids": [child]}
            index[key] = m
            merged.append(m)
    for m in merged:
        m["children"] = collapse({"children": [g for k in m.pop("_kids") for g in k.get("children", [])]})
    return merged


def _tree_lines(items, queries, depth=0, out=None, limit=400):
    out = [] if out is None else out
    for m in items:
        if len(out) >= limit:
            out.append("  " * depth + "- …")
            return out
        times = " ×%d" % m["count"] if m["count"] > 1 else ""
        qtxt = ""
        if m["q"]:
            tables = sorted({t for i in m["q"] for t in queries[i].get("tables", [])})
            qtxt = " — %d SQL%s" % (len(m["q"]), (" on " + ", ".join("`%s`" % t for t in tables)) if tables else "")
        out.append("%s- `%s`%s (%s:%d, %s)%s" % ("  " * depth, m["fn"], times, m["file"], m["line"],
                                                 _fmt_ms(m["ms"]), qtxt))
        _tree_lines(m["children"], queries, depth + 1, out, limit)
    return out


def endpoint_markdown(data, tables=None):
    req = data["request"]
    res = data.get("resolver") or {}
    resp = data.get("response") or {}
    queries = data.get("queries") or []
    analysis = data.get("analysis") or {}
    route = res.get("route") or req["path"]
    lines = []
    lines.append("# %s %s" % (req["method"], route))
    lines.append("")
    when = datetime.datetime.fromtimestamp(data.get("ts") or 0).strftime("%Y-%m-%d %H:%M:%S")
    lines.append("Traced %s from `%s`. Example call: `%s %s%s` returned **%s**." % (
        when, data.get("app", ""), req["method"], req["path"], ("?" + req["query"]) if req.get("query") else "",
        resp.get("status")))
    lines.append("")
    lines.append("| | |")
    lines.append("|---|---|")
    lines.append("| View | `%s` |" % (res.get("view") or "?"))
    if res.get("actions"):
        lines.append("| ViewSet actions | %s |" % ", ".join("%s → %s" % kv for kv in res["actions"].items()))
    lines.append("| URL name | `%s` |" % (res.get("url_name") or "-"))
    lines.append("| Total time | %s |" % _fmt_ms(data.get("duration_ms")))
    lines.append("| SQL time | %s across %d statements |" % (_fmt_ms(data.get("sql_ms")), len(queries)))
    ops = analysis.get("ops") or {}
    if ops:
        lines.append("| Statement types | %s |" % ", ".join("%s × %d" % kv for kv in ops.items()))
    lines.append("")

    warnings = []
    for n in analysis.get("n_plus_one") or []:
        warnings.append("Possible N+1: the same statement ran %d times with different parameters (%s total)." % (
            n["count"], _fmt_ms(n["ms"])))
    if analysis.get("duplicates"):
        warnings.append("%d groups of identical statements (same SQL and parameters) ran more than once." % len(
            analysis["duplicates"]))
    if analysis.get("slow"):
        warnings.append("%d statements took longer than %d ms." % (len(analysis["slow"]),
                                                                    analysis.get("slow_threshold_ms", 100)))
    if warnings:
        lines.append("## Warnings")
        lines.append("")
        lines += ["- " + w for w in warnings]
        lines.append("")

    if data.get("calls"):
        lines.append("## Application flow")
        lines.append("")
        lines.append("Project functions that ran, in call order (repeated calls merged):")
        lines.append("")
        lines += _tree_lines(collapse(data["calls"]), queries)
        lines.append("")

    table_rows = (tables or {}).get("tables") or analysis.get("tables") or []
    if table_rows:
        lines.append("## Tables")
        lines.append("")
        lines.append("| Table | Operations | Statements | Time | Indexes used | Seq scans |")
        lines.append("|---|---|---|---|---|---|")
        for t in table_rows:
            lines.append("| `%s` | %s | %d | %s | %s | %s |" % (
                t["table"], ", ".join("%s×%d" % kv for kv in t["ops"].items()), t["count"], _fmt_ms(t["ms"]),
                ", ".join("`%s`" % i for i in t.get("indexes_used") or []) or "-",
                t.get("seq_scans") or 0))
        lines.append("")
        for t in table_rows:
            if t.get("indexes"):
                lines.append("<details><summary>Indexes on <code>%s</code></summary>" % t["table"])
                lines.append("")
                for ix in t["indexes"]:
                    used = " ✅ used here" if ix["name"] in (t.get("indexes_used") or []) else ""
                    lines.append("- `%s`%s" % (ix["definition"], used))
                lines.append("")
                lines.append("</details>")
                lines.append("")
        if (tables or {}).get("index_error"):
            lines.append("_Index information unavailable: %s_" % tables["index_error"])
            lines.append("")

    if queries:
        lines.append("## SQL statements")
        lines.append("")
        for q in queries:
            origin = q["stack"][0] if q.get("stack") else None
            where = " — from `%s` (%s:%s)" % (origin[2], origin[0], origin[1]) if origin else ""
            idx = q.get("indexes_used")
            idx_txt = (" — indexes: " + ", ".join("`%s`" % i for i in idx)) if idx else ""
            seq = q.get("seq_scans")
            seq_txt = (" — seq scan on " + ", ".join("`%s`" % s for s in seq)) if seq else ""
            lines.append("**%d. %s** %s%s%s%s" % (q["i"] + 1, q.get("op", ""), _fmt_ms(q.get("ms")), where,
                                                   idx_txt, seq_txt))
            lines.append("")
            lines.append("```sql")
            lines.append(q.get("full") or q.get("sql") or "")
            lines.append("```")
            lines.append("")
    return "\n".join(lines) + "\n"
