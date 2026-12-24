"""One line per source file: its first doc sentence and the names it defines.

A code map tells the developer head where things live and how they are called: names, parameter
names and types, return types, the fields of types, and the key names of exported objects. Function bodies,
default values and string literals are never read into it.
"""

from __future__ import annotations

import ast
import re
from pathlib import PurePosixPath

from rin_assistant.domain.services.secret_sanitizer import sanitize_document

MAX_SYMBOLS = 24
_SIGNATURE_CHARS = 170
_TYPE_CHARS = 420  # an interface with the types of its fields
# One file has to fit one passage (about 1,800 characters), or its tail would lose the file name.
_LINE_CHARS = 1_100
_MAX_FIELDS = 14
_SCAN_CHARS = 4_000
_DOC_CHARS = 180

_TS_SYMBOL = re.compile(
    r"^(?P<export>export\s+)?(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?"
    r"(function\*?|class|interface|type|enum|const)\s+([A-Za-z_$][\w$]*)",
    re.MULTILINE,
)
_KOTLIN_SYMBOL = re.compile(
    r"^\s{0,4}(?:(?:public|internal|private|protected|open|abstract|data|sealed|suspend|override|inline|companion)\s+)*"
    r"(class|object|interface|fun|enum class)\s+(?:<[^>]+>\s*)?(?:[\w.]+\.)?([A-Za-z_]\w*)",
    re.MULTILINE,
)
_SWIFT_SYMBOL = re.compile(
    r"^\s{0,4}(?:(?:public|private|fileprivate|internal|final|static|override|@\w+)\s+)*"
    r"(class|struct|enum|protocol|actor|func)\s+([A-Za-z_]\w*)",
    re.MULTILINE,
)
_GO_SYMBOL = re.compile(r"^(func|type)\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)", re.MULTILINE)
_SQL_TABLE = re.compile(r"\bCREATE\s+(TABLE|VIEW)\s+(?:IF\s+NOT\s+EXISTS\s+)?[\"`\[]?([\w.]+)", re.IGNORECASE)
_SHELL_FUNCTION = re.compile(r"^(?:function\s+)?()([A-Za-z_][\w-]*)\s*\(\)\s*\{", re.MULTILINE)

_BY_SUFFIX: dict[str, re.Pattern[str]] = {
    **dict.fromkeys((".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".vue", ".svelte"), _TS_SYMBOL),
    **dict.fromkeys((".kt", ".kts", ".java"), _KOTLIN_SYMBOL),
    ".swift": _SWIFT_SYMBOL,
    ".go": _GO_SYMBOL,
    ".sql": _SQL_TABLE,
    **dict.fromkeys((".sh", ".bash", ".zsh"), _SHELL_FUNCTION),
}
CODE_SUFFIXES = frozenset({".py", *_BY_SUFFIX})
_CALLABLE = {"function", "function*", "fun", "func"}
_C_COMMENT = re.compile(r"\A\s*(?:#![^\n]*\n)?\s*/\*\*?(.*?)\*/", re.DOTALL)
_LINE_COMMENT = re.compile(r"\A\s*(?:#![^\n]*\n)?((?:\s*(?://|--|#)[^\n]*\n)+)")


def _first_sentence(text: str) -> str:
    # Redacted before it is shortened: half a token no longer looks like one.
    cleaned = re.sub(r"^\s*(?:\*|//+|--|#+)\s?", "", sanitize_document(text), flags=re.MULTILINE)
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    if not cleaned or cleaned.lower().startswith(("eslint", "copyright", "license", "@", "<", "spdx", "prettier")):
        return ""
    end = re.search(r"[.!?](?:\s|$)", cleaned)
    sentence = cleaned[: end.end()].strip() if end else cleaned
    return sentence if len(sentence) <= _DOC_CHARS else f"{sentence[:_DOC_CHARS].rstrip()}…"


_OPEN = {"(": ")", "[": "]", "{": "}"}
_QUOTES = "\"'`"


def _skip_string(text: str, at: int) -> int:
    """Index after the string literal that starts at ``at``."""
    quote = text[at]
    at += 1
    while at < len(text) and text[at] != quote:
        at += 2 if text[at] == "\\" else 1
    return at + 1


def _skip_comment(text: str, at: int) -> int:
    """Index after the comment that starts at ``at``, or ``at`` when there is none."""
    if text.startswith("//", at):
        end = text.find("\n", at)
        return len(text) if end < 0 else end
    if text.startswith("/*", at):
        end = text.find("*/", at + 2)
        return len(text) if end < 0 else end + 2
    return at


def _read_type(text: str, at: int, *, stop: str) -> tuple[str, int] | None:
    """Declaration text from ``at`` up to a top-level ``stop`` (which is not read).

    ``stop`` is ``"=>"`` or a set of characters. Default values are dropped and string literals
    become ``…``. ``None`` when it never ends.
    """
    out: list[str] = []
    stack: list[str] = []
    dropping: int | None = None  # bracket depth at which a default value started
    limit = min(len(text), at + _SCAN_CHARS)
    while at < limit:
        ch = text[at]
        after = _skip_comment(text, at)
        if after != at:
            at = after
            continue
        if not stack and (text.startswith("=>", at) if stop == "=>" else ch in stop):
            kind = re.sub(r"…(?:\s*\|\s*…)+", "…", "".join(out))
            return re.sub(r"\s+", " ", kind).strip(), at
        if ch in _QUOTES:
            at = _skip_string(text, at)
            if dropping is None:
                out.append("…")
            continue
        if dropping is not None and len(stack) == dropping and ch == ",":
            dropping = None
        if ch in _OPEN or (ch == "<" and re.match(r"[\w>]", text[at - 1 : at] or " ")):
            stack.append(_OPEN.get(ch, ">"))
        elif ch in ")]}" or (ch == ">" and stack and stack[-1] == ">" and text[at - 1] not in "=-"):
            while stack and stack[-1] == ">" and ch != ">":
                stack.pop()
            if not stack:
                return None
            if dropping is not None and len(stack) <= dropping:
                dropping = None
            stack.pop()
        elif ch == "=" and dropping is None and text[at + 1 : at + 2] not in {"=", ">"} and text[at - 1] not in "=!<>":
            dropping = len(stack)
            while out and out[-1].isspace():
                out.pop()
        if dropping is None:
            out.append(ch)
        at += 1
    return None


def _tidy(params: str) -> str:
    return re.sub(r"\s*,\s*\)$", ")", re.sub(r"([(\[{<])\s+|\s+([)\]}>])", r"\1\2", params))


def _call_shape(text: str, at: int, *, returns: str, stop: str) -> str:
    """``(a: number, b?: Row): Result`` for the parameter list that opens at ``at``; ``()`` when unclear."""
    if text[at : at + 1] != "(":
        return "()"
    read = _read_type(text, at + 1, stop=")")
    if read is None:
        return "()"
    params, end = read
    shape = _tidy(f"({params})")
    result = re.compile(returns).match(text, end + 1)
    if result:
        kind = _read_type(text, result.end(), stop=stop)
        if kind and kind[0] and len(kind[0]) <= 90:
            shape += f"{': ' if ':' in result.group(0) else ' -> '}{kind[0]}"
    return shape


_MEMBER = re.compile(r"\s*(?:(?:public|readonly|static|async|get|set|override|abstract|declare)\s+)*([A-Za-z_$][\w$]*)\s*([?!]?\s*[:(<]|[,}=;\n]|$)")


def _members(text: str, at: int, *, ends: str, methods_only: bool = False, typed: bool = False) -> list[str]:
    """Member names of the ``{ … }`` block that opens at ``at``. Quoted keys are left out.

    ``typed`` adds the declared types; only for type declarations, where a colon is never a value.
    """
    names: list[str] = []
    depth, limit, fresh = 0, min(len(text), at + 60_000), False
    while at < limit:
        after = _skip_comment(text, at)
        if after != at:
            at = after
            continue
        if fresh and depth == 1 and text[at].isspace():
            at += 1
            continue
        if fresh and depth == 1:
            fresh = False
            member = _MEMBER.match(text, at)
            if member:
                is_call = "(" in member.group(2) or "<" in member.group(2)
                if (is_call or not methods_only) and member.group(1) != "constructor":
                    names.append(f"{member.group(1)}{'()' if is_call else ''}")
                at = member.end(1)
                colon = re.compile(r"(\??)[ ]*:[ ]*").match(text, at) if typed else None
                declared = _read_type(text, colon.end(), stop=",;\n}") if colon else None
                if colon and declared:
                    if 0 < len(declared[0]) <= 60:
                        names[-1] += f"{colon.group(1)}: {declared[0]}"
                    at = declared[1]
                continue
        ch = text[at]
        if ch in _QUOTES:
            at = _skip_string(text, at)
            continue
        if ch in _OPEN:
            depth += 1
            fresh = depth == 1
        elif ch in ")]}":
            depth -= 1
            if depth <= 0:
                break
            fresh = depth == 1 and ch in ends
        elif depth == 1 and ch in ends:
            fresh = True
        at += 1
    return list(dict.fromkeys(names))


def _with_members(label: str, names: list[str]) -> str:
    if not names:
        return label
    more = f", +{len(names) - _MAX_FIELDS}" if len(names) > _MAX_FIELDS else ""
    return f"{label} {{{', '.join(names[:_MAX_FIELDS])}{more}}}"


_TS_VALUE = re.compile(r"\s*(?::(?P<type>[^=\n;]*(?:=>[^=\n;]*)*))?=\s*(?:async\s+)?(?:<[^>\n]*>\s*)?")


def _ts_detail(text: str, kind: str, name: str, at: int) -> str:
    """How an exported TypeScript or JavaScript name is used; ``at`` is the index after the name."""
    if kind.startswith("function"):
        generic = re.compile(r"\s*(?:<[^>\n]*>)?\s*").match(text, at)
        return f"{name}{_call_shape(text, generic.end() if generic else at, returns=r'\s*:\s*', stop='{;')}"
    if kind in {"interface", "class", "enum"}:
        brace = text.find("{", at)
        if brace < 0:
            return f"{kind} {name}"
        return _with_members(
            f"{kind} {name}",
            _members(text, brace, ends="," if kind == "enum" else ";}\n" if kind == "class" else ",;\n", methods_only=kind == "class", typed=kind == "interface"),
        )
    value = _TS_VALUE.match(text, at)
    if value is None:
        return name if kind == "const" else f"{kind} {name}"
    start = value.end()
    if text[start : start + 1] == "{":
        label = name if kind == "const" else f"{kind} {name}"
        return _with_members(label, _members(text, start, ends="," if kind == "const" else ",;\n", typed=kind == "type"))
    if kind == "const" and text[start : start + 1] == "(":
        params = _read_type(text, start + 1, stop=")")
        if params and re.compile(r"\s*(?::[^\n{]*?)?=>").match(text, params[1] + 1):
            return f"{name}{_call_shape(text, start, returns=r'\s*:\s*', stop='=>')}"
    return name if kind == "const" else f"{kind} {name}"


def _annotation(node: ast.expr | None) -> str:
    if node is None:
        return ""

    class _NoLiterals(ast.NodeTransformer):
        def visit_Constant(self, item: ast.Constant) -> ast.expr:
            if item.value is None or item.value is ...:
                return item
            quoted_type = item is node and isinstance(item.value, str) and re.fullmatch(r"[\w.\[\], |]+", item.value)
            return ast.Name(str(item.value) if quoted_type else "…")

    return ast.unparse(_NoLiterals().visit(node))


def _python_call(node: ast.FunctionDef | ast.AsyncFunctionDef) -> str:
    args = node.args

    def show(arg: ast.arg, prefix: str = "") -> str:
        kind = _annotation(arg.annotation)
        return f"{prefix}{arg.arg}{f': {kind}' if kind else ''}"

    parts = [show(a) for a in [*args.posonlyargs, *args.args] if a.arg not in {"self", "cls"}]
    if args.vararg:
        parts.append(show(args.vararg, "*"))
    elif args.kwonlyargs:
        parts.append("*")
    parts += [show(a) for a in args.kwonlyargs]
    if args.kwarg:
        parts.append(show(args.kwarg, "**"))
    returns = _annotation(node.returns)
    return f"{node.name}({', '.join(parts)}){f' -> {returns}' if returns else ''}"


def _python_class(node: ast.ClassDef) -> str:
    names: list[str] = []
    for item in node.body:
        if isinstance(item, ast.AnnAssign) and isinstance(item.target, ast.Name) and not item.target.id.startswith("_"):
            kind = _annotation(item.annotation)
            names.append(f"{item.target.id}: {kind}" if len(kind) <= 60 else item.target.id)
        elif isinstance(item, ast.Assign):
            names += [t.id for t in item.targets if isinstance(t, ast.Name) and not t.id.startswith("_")]
        elif isinstance(item, ast.FunctionDef | ast.AsyncFunctionDef) and not item.name.startswith("_"):
            names.append(f"{item.name}()")
    return _with_members(f"class {node.name}", names)


def _python_outline(text: str) -> tuple[str, list[tuple[str, str]]]:
    tree = ast.parse(text)
    symbols: list[tuple[str, str]] = []
    for node in tree.body:
        if isinstance(node, ast.ClassDef):
            symbols.append((f"class {node.name}", _python_class(node)))
        elif isinstance(node, ast.FunctionDef | ast.AsyncFunctionDef) and not node.name.startswith("__"):
            symbols.append((f"{node.name}()", _python_call(node)))
    # Public names first: they are what other files use.
    symbols.sort(key=lambda s: s[0].removeprefix("class ").startswith("_"))
    return _first_sentence(ast.get_docstring(tree) or ""), symbols


def outline(path: str, text: str) -> tuple[str, list[tuple[str, str]]]:
    """First doc sentence of one source file, and ``(short, detailed)`` for each name it defines."""
    suffix = PurePosixPath(path).suffix.lower()
    if suffix == ".py":
        try:
            return _python_outline(text)
        except (SyntaxError, ValueError, RecursionError):
            return "", []
    pattern = _BY_SUFFIX.get(suffix)
    if pattern is None:
        return "", []
    header = _C_COMMENT.match(text) or _LINE_COMMENT.match(text)
    shell = suffix in {".sh", ".bash", ".zsh"}
    exported: dict[str, str] = {}
    internal: dict[str, str] = {}
    for match in pattern.finditer(text):
        kind, name = (g or "" for g in match.groups()[-2:])
        kind = kind.lower()
        callable_ = kind in _CALLABLE or shell
        short = f"{name}()" if callable_ else name if kind == "const" else f"{kind} {name}"
        if pattern is _TS_SYMBOL:
            # Names a module keeps to itself stay names; exported ones also say how they are used.
            if match.group("export"):
                exported.setdefault(short, _ts_detail(text, kind, name, match.end()))
            else:
                internal.setdefault(short, short)
        elif callable_ and not shell and "private" not in match.group(0):
            exported.setdefault(short, f"{name}{_call_shape(text, match.end(), returns=r'[ ]*(?::|->)[ ]*', stop='{=' + chr(10))}")
        else:
            (internal if "private" in match.group(0) else exported).setdefault(short, short)
    symbols = [*exported.items(), *((k, v) for k, v in internal.items() if k not in exported)]
    return _first_sentence(header.group(1)) if header else "", symbols


def map_line(path: str, text: str) -> str:
    doc, symbols = outline(path, text)
    line = f"- {path}"
    if doc:
        line += f": {doc}"
    shown: list[str] = []
    room = _LINE_CHARS - len(line)
    for short, detail in symbols[:MAX_SYMBOLS]:
        limit = _TYPE_CHARS if detail.startswith(("interface ", "type ", "class ")) else _SIGNATURE_CHARS
        label = detail if len(detail) <= limit else f"{detail[:limit].rstrip()}…"
        label = label if len(label) <= room - 200 else short
        if len(label) > room:
            break
        shown.append(label)
        room -= len(label) + 2
    if len(symbols) > len(shown):
        shown.append(f"+{len(symbols) - len(shown)} lagi")
    if shown:
        line += f" [{'; '.join(shown)}]"
    return line
