"""Go to definition for the code viewer: find where a (dotted) name used on a line is defined.

Static only, read from the project's own files: local variables and arguments of the enclosing
function, names defined or imported in the module, imports followed into other project files
(relative or absolute), class attributes and methods (also through project base classes), and
`self.x` / `cls.x` inside a class. Names from outside the project (Django, the standard library)
are reported as such.
"""
import ast
import os

MAX_HOPS = 12


class NotFoundHere(Exception):
    pass


class _Ctx:
    def __init__(self, root):
        self.root = root
        self.trees = {}
        self.hops = 0

    def tree(self, rel):
        if rel not in self.trees:
            with open(os.path.join(self.root, rel), "rb") as fh:
                self.trees[rel] = ast.parse(fh.read(), filename=rel)
        return self.trees[rel]

    def module_file(self, dotted):
        """Project file for a module name, or None if it isn't in the project."""
        base = os.path.join(self.root, *dotted.split(".")) if dotted else self.root
        for cand in (base + ".py", os.path.join(base, "__init__.py")):
            if os.path.isfile(cand):
                return os.path.relpath(cand, self.root)
        return None

    def is_package(self, dotted):
        return os.path.isdir(os.path.join(self.root, *dotted.split(".")))


def _package_of(rel):
    parts = rel[:-3].split(os.sep) if rel.endswith(".py") else rel.split(os.sep)
    if parts[-1] == "__init__":
        parts = parts[:-1]
    else:
        parts = parts[:-1]
    return parts


def _absolute(rel, module, level):
    if not level:
        return module or ""
    pkg = _package_of(rel)
    if level > 1:
        pkg = pkg[: len(pkg) - (level - 1)]
    return ".".join([p for p in pkg] + ([module] if module else []))


def _targets(node):
    """Names bound by an assignment target."""
    if isinstance(node, ast.Name):
        yield node.id
    elif isinstance(node, (ast.Tuple, ast.List)):
        for e in node.elts:
            yield from _targets(e)
    elif isinstance(node, ast.Starred):
        yield from _targets(node.value)


def _binds(stmt, name):
    """If stmt (directly) binds name, return what kind of binding it is."""
    if isinstance(stmt, (ast.FunctionDef, ast.AsyncFunctionDef)) and stmt.name == name:
        return "def"
    if isinstance(stmt, ast.ClassDef) and stmt.name == name:
        return "class"
    if isinstance(stmt, ast.Assign) and any(name in _targets(t) for t in stmt.targets):
        return "assign"
    if isinstance(stmt, (ast.AnnAssign, ast.AugAssign)) and name in _targets(stmt.target):
        return "assign"
    if isinstance(stmt, (ast.Import, ast.ImportFrom)):
        for a in stmt.names:
            local = a.asname or (a.name.split(".")[0] if isinstance(stmt, ast.Import) else a.name)
            if local == name:
                return "import"
    return None


def _block_stmts(body):
    """Statements of a scope, looking inside if/try/with/for blocks but not into functions or classes."""
    for s in body:
        yield s
        if isinstance(s, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            continue
        for field in ("body", "orelse", "finalbody", "handlers"):
            sub = getattr(s, field, None)
            if isinstance(sub, list):
                yield from _block_stmts(sub)


def _find_in_scope(body, name, before=None):
    """The last binding of name in a scope (before a line, for function locals)."""
    best = None
    for s in _block_stmts(body):
        if before is not None and s.lineno > before:
            continue
        kind = _binds(s, name)
        if kind:
            best = (s, kind)
        if isinstance(s, (ast.For, ast.AsyncFor)) and name in _targets(s.target) and (before is None or s.lineno <= before):
            best = (s, "assign")
        if isinstance(s, (ast.With, ast.AsyncWith)):
            for it in s.items:
                if it.optional_vars is not None and name in _targets(it.optional_vars):
                    best = (s, "assign")
        if isinstance(s, ast.ExceptHandler) and s.name == name:
            best = (s, "assign")
    return best


def _enclosing(tree, line):
    """Chain of function/class nodes that contain the line, outermost first."""
    chain = []

    def visit(body):
        for s in body:
            end = getattr(s, "end_lineno", s.lineno)
            if isinstance(s, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)) and s.lineno <= line <= end:
                chain.append(s)
                visit(s.body)
                return
            for field in ("body", "orelse", "finalbody", "handlers"):
                sub = getattr(s, field, None)
                if isinstance(sub, list) and s.lineno <= line <= end:
                    visit(sub)

    visit(tree.body)
    return chain


def _loc(rel, node, name, kind):
    return {"file": rel, "line": node.lineno, "name": name, "kind": kind}


class _Value:
    """What a name resolved to: a module, a class, a function or something else (a variable)."""

    def __init__(self, kind, rel, node=None, module=None):
        self.kind, self.rel, self.node, self.module = kind, rel, node, module


def _resolve_binding(ctx, rel, stmt, kind, name):
    ctx.hops += 1
    if ctx.hops > MAX_HOPS:
        raise NotFoundHere("Gave up following imports for %s (too many hops)." % name)
    if kind == "class":
        return _Value("class", rel, stmt)
    if kind == "def":
        return _Value("def", rel, stmt)
    if kind == "assign":
        return _Value("assign", rel, stmt)
    # imports
    for a in stmt.names:
        if isinstance(stmt, ast.Import):
            local = a.asname or a.name.split(".")[0]
            if local != name:
                continue
            mod = a.name if a.asname else a.name.split(".")[0]
            f = ctx.module_file(mod)
            if f or ctx.is_package(mod):
                return _Value("module", f, module=mod)
            raise NotFoundHere("%s comes from %s, which isn't part of the project." % (name, mod))
        local = a.asname or a.name
        if local != name:
            continue
        mod = _absolute(rel, stmt.module, stmt.level)
        f = ctx.module_file(mod)
        if f:
            found = _find_in_scope(ctx.tree(f).body, a.name)
            if found:
                return _resolve_binding(ctx, f, found[0], found[1], a.name)
        sub = (mod + "." if mod else "") + a.name
        sf = ctx.module_file(sub)
        if sf or ctx.is_package(sub):
            return _Value("module", sf, module=sub)
        if f:
            raise NotFoundHere("Couldn't find %s in %s." % (a.name, f))
        raise NotFoundHere("%s comes from %s, which isn't part of the project." % (name, mod or "."))
    raise NotFoundHere("Couldn't follow the import of %s." % name)


def _member(ctx, value, attr, seen=None):
    """Resolve value.attr."""
    if value.kind == "module":
        if value.rel:
            found = _find_in_scope(ctx.tree(value.rel).body, attr)
            if found:
                return _resolve_binding(ctx, value.rel, found[0], found[1], attr)
        sub = value.module + "." + attr
        sf = ctx.module_file(sub)
        if sf or ctx.is_package(sub):
            return _Value("module", sf, module=sub)
        raise NotFoundHere("Couldn't find %s in %s." % (attr, value.rel or value.module))
    if value.kind == "class":
        seen = seen or set()
        key = (value.rel, value.node.lineno)
        if key in seen:
            raise NotFoundHere("Couldn't find %s." % attr)
        seen.add(key)
        found = _find_in_scope(value.node.body, attr)
        if found:
            return _resolve_binding(ctx, value.rel, found[0], found[1], attr)
        # self.attr = ... set in a method
        for s in value.node.body:
            if isinstance(s, (ast.FunctionDef, ast.AsyncFunctionDef)):
                for n in ast.walk(s):
                    if isinstance(n, (ast.Assign, ast.AnnAssign)):
                        for t in (n.targets if isinstance(n, ast.Assign) else [n.target]):
                            if isinstance(t, ast.Attribute) and t.attr == attr and isinstance(t.value, ast.Name) and t.value.id in ("self", "cls"):
                                return _Value("assign", value.rel, n)
        # project base classes
        for b in value.node.bases:
            try:
                base = _expr(ctx, value.rel, b, value.node.lineno)
            except NotFoundHere:
                continue
            if base.kind == "class":
                try:
                    return _member(ctx, base, attr, seen)
                except NotFoundHere:
                    continue
        raise NotFoundHere("Couldn't find %s in class %s (it may come from a base class outside the project)." % (attr, value.node.name))
    raise NotFoundHere("Can't look inside it without running the code.")


def _expr(ctx, rel, node, line):
    if isinstance(node, ast.Name):
        return _lookup(ctx, rel, node.id, line)
    if isinstance(node, ast.Attribute):
        return _member(ctx, _expr(ctx, rel, node.value, line), node.attr)
    raise NotFoundHere("Unsupported base class expression.")


def _lookup(ctx, rel, name, line):
    """Resolve a bare name used on a line of a file."""
    tree = ctx.tree(rel)
    chain = _enclosing(tree, line)
    for scope in reversed(chain):
        if isinstance(scope, ast.ClassDef):
            continue  # class bodies aren't visible from methods
        if name in ("self", "cls"):
            cls = next((c for c in reversed(chain) if isinstance(c, ast.ClassDef)), None)
            if cls:
                return _Value("class", rel, cls)
        args = scope.args
        for a in args.posonlyargs + args.args + args.kwonlyargs + [args.vararg, args.kwarg]:
            if a is not None and a.arg == name:
                return _Value("assign", rel, a)
        found = _find_in_scope(scope.body, name, before=line)
        if found:
            return _resolve_binding(ctx, rel, found[0], found[1], name)
    # inside a class body itself (not a method)
    if chain and isinstance(chain[-1], ast.ClassDef):
        found = _find_in_scope(chain[-1].body, name, before=line)
        if found:
            return _resolve_binding(ctx, rel, found[0], found[1], name)
    found = _find_in_scope(tree.body, name)
    if found:
        return _resolve_binding(ctx, rel, found[0], found[1], name)
    import builtins
    if hasattr(builtins, name):
        raise NotFoundHere("%s is a Python built-in." % name)
    raise NotFoundHere("Couldn't find where %s is defined." % name)


def find_definition(root, rel, line, dotted):
    """{file, line, name, kind} for a dotted name used on a line, or raise NotFoundHere."""
    names = [n for n in (dotted or "").split(".") if n]
    if not names or not all(n.isidentifier() for n in names):
        raise NotFoundHere("Ctrl+click a name to go to its definition.")
    if not rel.endswith(".py"):
        raise NotFoundHere("Go to definition works in Python files.")
    ctx = _Ctx(root)
    try:
        value = _lookup(ctx, rel, names[0], line)
        for attr in names[1:]:
            value = _member(ctx, value, attr)
    except SyntaxError:
        raise NotFoundHere("Couldn't read the code (syntax error).")
    if value.kind == "module":
        if not value.rel:
            raise NotFoundHere("%s is a folder, not a file." % ".".join(names))
        return {"file": value.rel, "line": 1, "name": names[-1], "kind": "module"}
    return _loc(value.rel, value.node, names[-1], value.kind)


# ---------------------------------------------------------------- argument names for calls (inlay hints)

HINT_MAX_CALLS = 6000


def _dotted(node):
    """'a.b.c' for a Name/Attribute chain, else None."""
    parts = []
    while isinstance(node, ast.Attribute):
        parts.append(node.attr)
        node = node.value
    if not isinstance(node, ast.Name):
        return None
    parts.append(node.id)
    return ".".join(reversed(parts))


def _methods(ctx, rel):
    """ids of the functions defined directly in a class body in a file (methods), and the static ones."""
    key = ("methods", rel)
    if key not in ctx.trees:
        methods, static = set(), set()
        for n in ast.walk(ctx.tree(rel)):
            if isinstance(n, ast.ClassDef):
                for s in n.body:
                    if isinstance(s, (ast.FunctionDef, ast.AsyncFunctionDef)):
                        methods.add(id(s))
                        if any(_dotted(d) == "staticmethod" for d in s.decorator_list):
                            static.add(id(s))
        ctx.trees[key] = (methods, static)
    return ctx.trees[key]


def _params(ctx, value):
    """(positional parameter names a call fills, the *args name or None), or None if unknown."""
    if value.kind == "class":
        try:
            init = _member(ctx, value, "__init__")
        except NotFoundHere:
            return None
        if init.kind != "def":
            return None
        a = init.node.args
        return [p.arg for p in a.posonlyargs + a.args][1:], (a.vararg.arg if a.vararg else None)
    if value.kind != "def":
        return None
    a = value.node.args
    names = [p.arg for p in a.posonlyargs + a.args]
    methods, static = _methods(ctx, value.rel)
    if id(value.node) in methods and id(value.node) not in static:
        names = names[1:]  # self / cls are filled by the call
    return names, (a.vararg.arg if a.vararg else None)


def call_hints(root, rel):
    """Parameter names for the positional arguments of calls to project functions in a file, like an IDE's
    inlay hints: [[line, column (characters), name], ...]. Static (same lookup as go to definition); calls
    that can't be resolved, keyword arguments, and arguments already named like their parameter get none."""
    if not rel.endswith(".py"):
        return []
    ctx = _Ctx(root)
    try:
        tree = ctx.tree(rel)
    except (OSError, SyntaxError, ValueError):
        return []
    with open(os.path.join(root, rel), "rb") as fh:
        lines = fh.read().split(b"\n")
    resolved, out, n = {}, [], 0
    for call in ast.walk(tree):
        if not isinstance(call, ast.Call) or not call.args:
            continue
        n += 1
        if n > HINT_MAX_CALLS:
            break
        dotted = _dotted(call.func)
        if not dotted:
            continue
        chain = tuple(id(s) for s in _enclosing(tree, call.lineno))
        key = (dotted, chain)
        if key not in resolved:
            ctx.hops = 0
            try:
                names = dotted.split(".")
                value = _lookup(ctx, rel, names[0], call.lineno)
                for attr in names[1:]:
                    value = _member(ctx, value, attr)
                resolved[key] = _params(ctx, value)
            except (NotFoundHere, OSError, SyntaxError, ValueError, RecursionError):
                resolved[key] = None
        sig = resolved[key]
        if not sig:
            continue
        params, vararg = sig
        for i, arg in enumerate(call.args):
            if isinstance(arg, ast.Starred):
                break
            if i < len(params):
                name = params[i]
            elif vararg and i == len(params):
                name = "*" + vararg
            else:
                break
            if isinstance(arg, ast.Name) and arg.id == name:
                continue
            raw = lines[arg.lineno - 1] if arg.lineno - 1 < len(lines) else b""
            col = len(raw[:arg.col_offset].decode("utf-8", errors="replace"))
            out.append([arg.lineno, col, name])
    out.sort()
    return out
