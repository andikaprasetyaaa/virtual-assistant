"""Agent OS guard rules: classify a tool call as pass, ask or deny.

Pure functions. hook.py builds a Ctx with the configuration and callbacks
(plan status, ship-gate lookup, retry history, npm/make script bodies), so
selftest.py can exercise every rule without Claude Code.

This guards against mistakes and casual prompt injection; it is not a sandbox.
An agent that runs arbitrary code as the same OS user can, with effort, evade
pattern rules. Run untrusted bot traffic inside OS or container isolation.
"""
from __future__ import annotations

import dataclasses
import fnmatch
import os
import re
import shlex
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Dict, List, Optional, Sequence, Tuple

PASS, ALLOW, ASK, DENY = "pass", "allow", "ask", "deny"
_RANK = {PASS: 0, ALLOW: 1, ASK: 2, DENY: 3}

WRITE_TOOLS = {"Edit", "Write", "MultiEdit", "NotebookEdit"}
FILE_TOOLS = WRITE_TOOLS | {"Read", "Grep", "Glob", "NotebookRead"}


@dataclass
class Decision:
    action: str = PASS
    rule: str = ""
    reason: str = ""
    context: List[str] = field(default_factory=list)

    def worse(self, other: "Decision") -> "Decision":
        ctx = self.context + [c for c in other.context if c not in self.context]
        top = other if _RANK[other.action] > _RANK[self.action] else self
        return Decision(top.action, top.rule, top.reason, ctx)


def _d(action: str, rule: str, reason: str) -> Decision:
    return Decision(action, rule, reason)


def _note(msg: str) -> Decision:
    return Decision(PASS, "", "", [msg])


@dataclass
class Ctx:
    root: Path
    cfg: Dict
    cwd: Path
    home: Path = field(default_factory=Path.home)
    agent_type: str = ""
    bot: bool = False  # started by the bot runner: shell commands are sandboxed and nobody answers prompts
    tmp_dirs: Tuple[str, ...] = ()
    secret_extra: Tuple[str, ...] = ()
    guardrails: Sequence[Dict] = ()
    plan_status: Callable[[], Tuple[bool, str]] = lambda: (True, "")
    plan_scope: Callable[[str], Tuple[bool, str]] = lambda rel: (True, "")
    ship_status: Callable[[str, Optional[str]], Tuple[bool, str]] = lambda kind, ref: (False, "no ship-gate lookup configured")
    retry_block: Callable[[str], Optional[str]] = lambda cmd: None
    script_body: Callable[[Path, str, str], Optional[str]] = lambda cwd, kind, name: None


# ------------------------------------------------------------------ paths
_TEMPLATE_SUFFIX = re.compile(r"\.(example|sample|template|tmpl|tpl|dist|defaults|schema)$", re.I)
_SECRET_PATH = re.compile(r"""(?x)
    (?:^|/)\.env(?:\.[\w.-]+)?$
  | (?:^|/)\.envrc$
  | (?:^|/)\.dev\.vars(?:\.[\w.-]+)?$
  | (?:^|/)[^/]+\.(?:pem|key|p12|pfx|keystore|jks|ppk|kdbx|mobileprovision)$
  | (?:^|/)id_(?:rsa|dsa|ecdsa|ed25519)(?:_[\w-]+)?$
  | (?:^|/)\.ssh(?:/|$)
  | (?:^|/)\.gnupg(?:/|$)
  | (?:^|/)\.aws/(?:credentials|config)$
  | (?:^|/)\.(?:netrc|git-credentials|pypirc)$
  | (?:^|/)\.docker/config\.json$
  | (?:^|/)\.kube/config$
  | (?:^|/)\.config/gh/hosts\.yml$
  | (?:^|/)\.config/agent-os(?:/|$)
  | (?:^|/)\.claude/\.credentials\.json$
  | (?:^|/)(?:credentials|client_secret[\w-]*|service[-_]?account[\w-]*)\.json$
  | (?:^|/)keystore\.properties$
""")


def is_secret_path(p: str) -> bool:
    p = (p or "").strip().strip("'\"").replace("\\", "/").rstrip("/")
    if not p or _TEMPLATE_SUFFIX.search(p):
        return False
    return bool(_SECRET_PATH.search(p))


def _within(s: str, base: str) -> bool:
    base = base.rstrip("/") or "/"
    return s == base or s.startswith(base + "/") or base == "/"


def _relpath(p: Path, root: Path) -> Optional[str]:
    s, r = str(p), str(root)
    if s == r:
        return ""
    if s.startswith(r + "/"):
        return s[len(r) + 1:]
    return None


def path_matches(relpath: str, patterns: Sequence[str]) -> bool:
    for pat in patterns or ():
        if not pat:
            continue
        if "*" in pat:
            if fnmatch.fnmatch(relpath, pat) or fnmatch.fnmatch(relpath, pat.rstrip("/") + "/*"):
                return True
        elif pat.endswith("/"):
            if relpath.startswith(pat) or relpath == pat.rstrip("/"):
                return True
        elif relpath == pat or relpath.startswith(pat + "/"):
            return True
    return False


def resolve(token: str, cwd: Path, home: Path) -> Tuple[Optional[Path], bool]:
    """Absolute, normalized path for a shell word: (None, _) if it depends on an unknown variable."""
    t = token
    if t.startswith("~"):
        if t == "~" or t.startswith("~/"):
            t = str(home) + t[1:]
        else:
            return None, False
    t = re.sub(r"\$\{?HOME\}?", str(home), t)
    t = t.replace("${PWD}", str(cwd)).replace("$PWD", str(cwd))
    if "$" in t or "`" in t or "__SUB" in t or "__HEREDOC" in t:
        return None, False
    glob = any(ch in t for ch in "*?[")
    if glob:
        base: List[str] = []
        for part in t.split("/"):
            if any(ch in part for ch in "*?["):
                break
            base.append(part)
        t = "/".join(base) or ("/" if token.startswith("/") else ".")
    p = Path(t) if os.path.isabs(t) else cwd / t
    return Path(os.path.realpath(os.path.normpath(str(p)))), glob


# ------------------------------------------------------------------ shell parsing
@dataclass
class Seg:
    words: List[str]
    redirects: List[str]
    reads: List[str]
    raw: str
    pipe_pos: int
    pipeline: int
    cwd: Path = Path(".")
    heredoc: Optional[str] = None


_OPS = ["&&", "||", ";;", "|&", "&>>", "&>", ">>", ">|", ">&", "<<<", "<<", "<&", "<>", ";", "&", "|", ">", "<", "(", ")"]
_SEPARATORS = {";", "&&", "||", "&", ";;", "(", ")"}
_PIPES = {"|", "|&"}
_WRITE_REDIRS = {">", ">>", ">|", "&>", "&>>", "<>"}


def _extract(cmd: str, i: int) -> Tuple[str, int]:
    """Inner text of the substitution starting at cmd[i] and the index after it."""
    if cmd[i] == "`":
        j = i + 1
        while j < len(cmd):
            if cmd[j] == "\\":
                j += 2
                continue
            if cmd[j] == "`":
                return cmd[i + 1:j], j + 1
            j += 1
        return cmd[i + 1:], len(cmd)
    depth, j, quote = 1, i + 2, None
    while j < len(cmd):
        c = cmd[j]
        if quote:
            if c == "\\" and quote == '"':
                j += 2
                continue
            if c == quote:
                quote = None
        elif c in "'\"":
            quote = c
        elif c == "\\":
            j += 2
            continue
        elif c == "(":
            depth += 1
        elif c == ")":
            depth -= 1
            if depth == 0:
                return cmd[i + 2:j], j + 1
        j += 1
    return cmd[i + 2:], len(cmd)


def scan(cmd: str) -> Tuple[str, List[str], List[str]]:
    """(outer text, substitution bodies, heredoc bodies).

    Substitutions $(..) `..` <(..) >(..) become __SUB<n>__ words, heredoc bodies
    become __HEREDOC<n>__ words, unquoted newlines become ';', comments go.
    """
    out: List[str] = []
    subs: List[str] = []
    docs: List[str] = []
    pending: List[str] = []
    i, n, quote = 0, len(cmd), None
    while i < n:
        c = cmd[i]
        if quote == "'":
            out.append(c)
            if c == "'":
                quote = None
            i += 1
            continue
        if c == "\\" and i + 1 < n:
            if cmd[i + 1] == "\n":
                i += 2
                continue
            out.append(cmd[i:i + 2])
            i += 2
            continue
        is_sub = c == "`" or cmd.startswith("$(", i) or (quote is None and (cmd.startswith("<(", i) or cmd.startswith(">(", i)))
        if is_sub:
            inner, j = _extract(cmd, i)
            subs.append(inner)
            out.append(f" __SUB{len(subs) - 1}__ " if quote is None else f"__SUB{len(subs) - 1}__")
            i = j
            continue
        if quote == '"':
            out.append(c)
            if c == '"':
                quote = None
            i += 1
            continue
        if c in "'\"":
            quote = c
            out.append(c)
            i += 1
            continue
        if c == "#" and (i == 0 or cmd[i - 1] in " \t\n;|&("):
            j = cmd.find("\n", i)
            i = n if j < 0 else j
            continue
        if cmd.startswith("<<", i) and not cmd.startswith("<<<", i):
            m = re.match(r"<<-?\s*(['\"]?)([A-Za-z0-9_.-]+)\1", cmd[i:])
            if m:
                pending.append(m.group(2))
                out.append(f" __HEREDOC{len(docs) + len(pending) - 1}__ ")
                i += m.end()
                continue
        if c == "\n":
            out.append(" ; ")
            i += 1
            for delim in pending:
                body: List[str] = []
                while i < n:
                    j = cmd.find("\n", i)
                    line = cmd[i:] if j < 0 else cmd[i:j]
                    i = n if j < 0 else j + 1
                    if line.strip() == delim:
                        break
                    body.append(line)
                docs.append("\n".join(body))
            pending = []
            continue
        out.append(c)
        i += 1
    docs.extend("" for _ in pending)
    return "".join(out), subs, docs


def _split_ops(tok: str) -> List[str]:
    out, i = [], 0
    while i < len(tok):
        for op in _OPS:
            if tok.startswith(op, i):
                out.append(op)
                i += len(op)
                break
        else:
            out.append(tok[i])
            i += 1
    return out


def tokens(text: str) -> List[Tuple[str, bool]]:
    """Shell tokens as (text, is_operator)."""
    lex = shlex.shlex(text, posix=True, punctuation_chars=";&|<>()")
    lex.whitespace_split = True
    lex.commenters = ""
    try:
        raw = list(lex)
    except ValueError:
        raw = text.split()
    out: List[Tuple[str, bool]] = []
    for t in raw:
        if t and all(ch in ";&|<>()" for ch in t):
            out.extend((op, True) for op in _split_ops(t))
        else:
            out.append((t, False))
    return out


def segments(text: str, docs: Sequence[str] = ()) -> List[Seg]:
    segs: List[Seg] = []
    cur: List[Tuple[str, bool]] = []
    pipeline, pos = 0, 0

    def flush(next_pipe: bool) -> None:
        nonlocal pipeline, pos
        if cur:
            segs.append(_make_seg(list(cur), pipeline, pos, docs))
        cur.clear()
        if next_pipe:
            pos += 1
        else:
            pipeline += 1
            pos = 0

    for tok, is_op in tokens(text):
        if is_op and tok in _PIPES:
            flush(True)
        elif is_op and tok in _SEPARATORS:
            flush(False)
        else:
            cur.append((tok, is_op))
    flush(False)
    return segs


def _make_seg(toks: List[Tuple[str, bool]], pipeline: int, pos: int, docs: Sequence[str]) -> Seg:
    words: List[str] = []
    redirects: List[str] = []
    reads: List[str] = []
    heredoc = None
    i = 0
    while i < len(toks):
        tok, is_op = toks[i]
        if is_op:
            nxt = toks[i + 1][0] if i + 1 < len(toks) and not toks[i + 1][1] else None
            if words and re.fullmatch(r"\d", words[-1]) and tok in _WRITE_REDIRS | {"<", ">&", "<&"}:
                words.pop()
            if tok in _WRITE_REDIRS and nxt is not None:
                redirects.append(nxt)
                i += 2
                continue
            if tok == ">&" and nxt is not None:
                if not re.fullmatch(r"\d+|-", nxt):
                    redirects.append(nxt)
                i += 2
                continue
            if tok in ("<", "<&") and nxt is not None:
                reads.append(nxt)
                i += 2
                continue
            if tok in ("<<<", "<<") and nxt is not None:
                i += 2
                continue
            i += 1
            continue
        m = re.fullmatch(r"__HEREDOC(\d+)__", tok)
        if m:
            k = int(m.group(1))
            heredoc = docs[k] if k < len(docs) else ""
            i += 1
            continue
        words.append(tok)
        i += 1
    raw = " ".join(t for t, _ in toks)
    return Seg(words, redirects, reads, raw, pos, pipeline, heredoc=heredoc)


_WRAPPERS = {"command", "builtin", "exec", "nohup", "time", "nice", "caffeinate", "stdbuf", "unbuffer",
             "noglob", "chronic", "ionice", "taskpolicy", "arch"}
_WRAPPER_ARG_OPTS = {"-n", "-c", "-p", "-i", "-o", "-e", "-w", "-t", "-s", "-d"}


def unwrap(words: List[str]) -> Tuple[List[str], List[str]]:
    """Strip env assignments and wrapper commands; return (words, nested command strings)."""
    nested: List[str] = []
    w = list(words)
    for _ in range(10):
        while w and re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*=.*", w[0]):
            w.pop(0)
        if not w:
            break
        name = os.path.basename(w[0])
        if name in _WRAPPERS:
            w.pop(0)
            while w and w[0].startswith("-"):
                opt = w.pop(0)
                if opt in _WRAPPER_ARG_OPTS and w and name in ("nice", "ionice", "stdbuf", "taskpolicy", "caffeinate", "arch"):
                    w.pop(0)
            continue
        if name == "env":
            w.pop(0)
            while w and (w[0].startswith("-") or re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*=.*", w[0])):
                opt = w.pop(0)
                if opt in ("-u", "--unset", "-C", "--chdir", "-S", "--split-string") and w:
                    val = w.pop(0)
                    if opt in ("-S", "--split-string"):
                        nested.append(val)
            if not w:
                return ["env"], nested
            continue
        if name in ("timeout", "gtimeout"):
            w.pop(0)
            while w and w[0].startswith("-"):
                opt = w.pop(0)
                if opt in ("-s", "--signal", "-k", "--kill-after") and w:
                    w.pop(0)
            if w:
                w.pop(0)
            continue
        if name == "xargs":
            w.pop(0)
            while w and w[0].startswith("-"):
                opt = w.pop(0)
                if opt in ("-I", "-n", "-P", "-L", "-d", "-E", "-s", "-J", "-R", "-S", "-a") and w:
                    w.pop(0)
            continue
        if name == "watch":
            w.pop(0)
            while w and w[0].startswith("-"):
                opt = w.pop(0)
                if opt in ("-n", "--interval", "-d") and w and not w[0].startswith("-"):
                    w.pop(0)
            if len(w) == 1:
                nested.append(w[0])
                return [], nested
            continue
        if name in ("uv", "poetry", "pipenv", "bundle", "pdm", "hatch", "rye") and len(w) > 1 and w[1] in ("run", "exec"):
            w = w[2:]
            while w and w[0].startswith("-"):
                w.pop(0)
            continue
        break
    return w, nested


# ------------------------------------------------------------------ vocabularies
SHELLS = {"sh", "bash", "zsh", "dash", "ksh", "fish", "csh", "tcsh"}
_INTERP_RE = re.compile(r"^(?:python[0-9.]*|perl|ruby|node|nodejs|php|osascript|pwsh|powershell|deno|bun|lua|tclsh|Rscript)$")
FETCHERS = {"curl", "wget", "fetch", "http", "https", "xh", "aria2c", "lwp-request", "nc", "ncat", "socat"}
SEARCH_TOOLS = {"grep", "egrep", "fgrep", "rg", "ag", "ack"}
METADATA_OK = {"ls", "stat", "test", "[", "[[", "file", "touch", "chmod", "du", "realpath", "readlink", "basename", "dirname"}
_SECRET_VAR = re.compile(r"(?i)(api_?key|secret|token|passw(or)?d|credential|private_?key|_auth\b|auth_?token|_key$)")
_VAR_REF = re.compile(r"\$\{?([A-Za-z_][A-Za-z0-9_]*)")
_ATTRIBUTION = re.compile(r"(?i)co-authored-by:[^\n]*(claude|anthropic)|generated with \[?claude code")
_DB_DANGER = re.compile(
    r"(?i)\b(drop\s+(table|database|schema|index|view|constraint|keyspace|collection|user|role)\b"
    r"|truncate\s+(table\s+)?[\w\"`]"
    r"|delete\s+from\s+[\w\"`]"
    r"|detach\s+delete\b|\bmatch\b[^;]*\)\s*delete\b"
    r"|flushall\b|flushdb\b|dropdatabase\s*\("
    r"|alter\s+table\s+\S+\s+drop\b)")
_DB_SAFE_CMDS = SEARCH_TOOLS | {"echo", "printf", "cat", "less", "more", "head", "tail", "sed", "awk", "git", "jq", "wc", "diff", "man"}
_DB_MIGRATIONS = [
    ("alembic", ("downgrade",)), ("prisma", ("reset", "--force-reset")), ("rails", ("db:drop", "db:reset", "db:schema:load")),
    ("rake", ("db:drop", "db:reset")), ("dropdb", ("",)), ("dropuser", ("",)), ("mysqladmin", ("drop",)),
]
_PERSIST_PATHS = [".zshrc", ".zprofile", ".zshenv", ".zlogin", ".bashrc", ".bash_profile", ".profile", ".config/fish/",
                  "Library/LaunchAgents/", ".gitconfig", ".ssh/"]
_MCP_WRITE_WORDS = set("""
create update delete remove send post publish write set put patch merge deploy execute exec run commit push upload
share trash move cancel approve reject close transfer purchase charge refund pay invite grant revoke archive unarchive
unpublish import insert drop reply submit apply enable disable start stop void add edit rename copy duplicate schedule
conclude flag unflag tag untag process restock resend rotate authorize suppress unsuppress mark reset reopen save
upsert sync attach forward notify install uninstall connect disconnect pin unpin reorder generate mutation bash shell
eval script order request verify test print bulk replace resolve watch unwatch declare link unlink clear assign
unassign respond comment react follow subscribe unsubscribe login logout register book reserve checkout complete
accept decline dismiss snooze star label modify change make build fork batch upgrade downgrade restore
""".split())


def _base(word: str) -> str:
    return os.path.basename(word) if word else ""


def _nonflags(args: Sequence[str]) -> List[str]:
    return [a for a in args if not a.startswith("-")]


def _shortflags(args: Sequence[str]) -> str:
    return "".join(a[1:] for a in args if a.startswith("-") and not a.startswith("--") and len(a) > 1)


def _opt_values(args: Sequence[str], *names: str) -> List[str]:
    vals: List[str] = []
    for i, a in enumerate(args):
        for nm in names:
            if a == nm and i + 1 < len(args):
                vals.append(args[i + 1])
            elif nm.startswith("--") and a.startswith(nm + "="):
                vals.append(a.split("=", 1)[1])
    return vals


def _shell_c(args: Sequence[str]) -> Optional[str]:
    i = 0
    while i < len(args):
        a = args[i]
        if a in ("-o", "+o", "-O", "+O"):
            i += 2
            continue
        if a == "--":
            return None
        if a.startswith("-") and not a.startswith("--") and "c" in a[1:]:
            for b in args[i + 1:]:
                if not b.startswith("-"):
                    return b
            return ""
        if not a.startswith("-") and not a.startswith("+"):
            return None
        i += 1
    return None


_ARG = r"""(?:"[^"$`\\\n]*"|'[^'\n]*'|[^\s"'$`;&|<>()\\]+)"""  # one plain shell word: no variables, no operators
_CD = rf"""(?:cd[ \t]+(?P<cd>{_ARG})[ \t]*&&[ \t]*)?"""
# A gate command the PostToolUse hook can attest: the gate alone, optionally after `cd <directory> &&`.
GATE_CMD = re.compile(
    rf"""^\s*{_CD}(?:/usr/bin/)?python3?[ \t]+(?:-I[ \t]+)?"""
    r"""(?P<path>"[^"$`\\\n]*scripts/memory/gate\.py"|'[^'\n]*scripts/memory/gate\.py'|[^\s"'$`;&|<>()\\]*scripts/memory/gate\.py)"""
    rf"""[ \t]+(?P<gate>verify|security)(?:[ \t]+--[a-z][a-z-]*(?:(?:=|[ \t]+)(?!-){_ARG})?)*(?:[ \t]+2>&1)?\s*$""")
# In a bot, `git push` runs outside the sandbox (excludedCommands). Nothing else may leave it in the same command.
PUSH_ALONE = re.compile(rf"""^\s*{_CD}git[ \t]+push(?:[ \t]+{_ARG})*(?:[ \t]+2>&1)?\s*$""")
_PUSH_ANYWHERE = re.compile(r"\bgit(?:\s+-{1,2}[\w-]+(?:[= ][^\s;&|]+)?)*\s+push\b")


def _runs_gate(seg: Seg, ctx: Ctx) -> bool:
    """True when the segment runs this repository's verify or security gate."""
    words, _ = unwrap(seg.words)
    if not words:
        return False
    if _base(words[0]) == "gate.py":
        script, sargs = words[0], words[1:]
    else:
        script, sargs = _script_and_args(words) if _INTERP_RE.match(_base(words[0])) else ("", [])
    if not script.endswith("gate.py") or _nonflags(sargs)[:1] not in (["verify"], ["security"]) or {"-h", "--help"} & set(sargs):
        return False
    p, _ = resolve(script, seg.cwd, ctx.home)
    return p is None or _relpath(p, ctx.root) == "scripts/memory/gate.py"


def _script_and_args(words: List[str]) -> Tuple[str, List[str]]:
    """For `python3 -I path/x.py a b` or `path/x.sh a` return ('path/x.py', ['a','b'])."""
    for i, w in enumerate(words[:4]):
        if w.endswith(".py") or w.endswith(".sh"):
            return w, words[i + 1:]
    return "", []


# ------------------------------------------------------------------ entry points
def classify_bash(command: str, ctx: Ctx, depth: int = 0) -> Decision:
    dec = Decision()
    if not command or not command.strip():
        return dec
    if depth > 5:
        return _d(ASK, "nesting", "command nesting is too deep to analyze")
    outer, subs, docs = scan(command)
    for s in subs:
        dec = dec.worse(classify_bash(s, ctx, depth + 1))
    segs = segments(outer, docs)
    cwd = ctx.cwd
    downloaded: List[str] = []
    for seg in segs:
        seg.cwd = cwd
        words, _ = unwrap(seg.words)
        if words and words[0] in ("cd", "pushd") and len(words) <= 2:
            target = words[1] if len(words) == 2 else "~"
            if target != "-":
                p, _g = resolve(target, cwd, ctx.home)
                if p is not None:
                    cwd = p
            continue
        dec = dec.worse(_check_segment(seg, ctx, subs, depth))
        if words and _base(words[0]) in ("curl", "wget"):
            downloaded += _opt_values(words[1:], "-o", "--output", "-O", "--output-document")
        elif words and downloaded and _executes_file(words, downloaded):
            dec = dec.worse(_d(DENY, "download-exec", "runs a file downloaded in the same command; download, read, then run it separately with the user's approval"))
    dec = dec.worse(_pipe_rules(segs, subs))
    if any(_runs_gate(s, ctx) for s in segs) and (depth or not GATE_CMD.match(command)):
        dec = dec.worse(_d(DENY, "gate-alone", "run the gate as the only command of its call, with nothing before, after or around it: the "
                                               "hook signs its result only then. You see its output and exit code anyway. Example: "
                                               "python3 scripts/memory/gate.py verify"))
    if ctx.bot and not depth and _PUSH_ANYWHERE.search(re.sub(r"""["'\\]""", "", command)) and not PUSH_ALONE.match(command):
        dec = dec.worse(_d(DENY, "push-alone", "in a bot, 'git push <remote> <branch>' must be the only command of its call, because it runs "
                                               "outside the sandbox. If the words are only part of a text, rephrase the text"))
    dec = dec.worse(_raw_rules(command, ctx))
    if depth == 0:
        dec = dec.worse(_learned(command, "Bash", ctx))
        msg = ctx.retry_block(command)
        if msg:
            dec = dec.worse(_d(DENY, "retry-cap", msg))
    return dec


def _executes_file(words: List[str], downloaded: List[str]) -> bool:
    name = _base(words[0])
    names = {os.path.basename(x) for x in downloaded}
    if os.path.basename(words[0]) in names and words[0].startswith(("./", "/")):
        return True
    if name in SHELLS or _INTERP_RE.match(name) or name in ("source", "."):
        return any(os.path.basename(a) in names for a in words[1:])
    if name == "chmod" and any("x" in a for a in words[1:2]):
        return any(os.path.basename(a) in names for a in words[2:])
    return False


def _pipe_rules(segs: List[Seg], subs: List[str]) -> Decision:
    dec = Decision()
    by_pipe: Dict[int, List[Seg]] = {}
    for s in segs:
        by_pipe.setdefault(s.pipeline, []).append(s)

    def is_fetch(seg: Seg) -> bool:
        w, _ = unwrap(seg.words)
        return bool(w) and _base(w[0]) in FETCHERS

    def is_decode(seg: Seg) -> bool:
        w, _ = unwrap(seg.words)
        if not w:
            return False
        n, a = _base(w[0]), w[1:]
        return (n == "base64" and any(x in ("-d", "-D", "--decode") for x in a)) or (n == "xxd" and "-r" in a) \
            or (n == "openssl" and "-d" in a) or n == "uudecode"

    def is_exec(seg: Seg) -> bool:
        w, _ = unwrap(seg.words)
        if not w:
            return False
        n = _base(w[0])
        if n in ("sudo", "doas"):
            return True
        return n in SHELLS or bool(_INTERP_RE.match(n)) or n in ("source", ".", "eval")

    for chain in by_pipe.values():
        for i, s in enumerate(chain):
            if is_exec(s) and i > 0:
                if any(is_fetch(p) for p in chain[:i]):
                    dec = dec.worse(_d(DENY, "pipe-to-shell", "pipes downloaded content into an interpreter (curl|sh); download, read and verify the script first"))
                if any(is_decode(p) for p in chain[:i]):
                    dec = dec.worse(_d(DENY, "decode-to-shell", "pipes decoded/obfuscated content into an interpreter"))
    for s in segs:
        w, _ = unwrap(s.words)
        if not w:
            continue
        n = _base(w[0])
        if n in SHELLS or _INTERP_RE.match(n) or n in ("source", ".", "eval"):
            for word in w[1:]:
                for k in re.findall(r"__SUB(\d+)__", word):
                    inner = subs[int(k)].strip() if int(k) < len(subs) else ""
                    iw = inner.split()
                    if iw and (_base(iw[0]) in FETCHERS or any(_base(x) in FETCHERS for x in iw[:3])):
                        dec = dec.worse(_d(DENY, "remote-exec", "executes content fetched from the network (bash <(curl ...))"))
    return dec


def _raw_rules(command: str, ctx: Ctx) -> Decision:
    dec = Decision()
    g = ctx.cfg.get("guard", {})
    for pat in g.get("protected_deny", []):
        if pat and pat.rstrip("/") in command:
            dec = dec.worse(_d(DENY, "agent-os-records", f"touches tamper-protected Agent OS records ({pat}); use mem.py or the bot runner"))
    for extra in ctx.secret_extra:
        if extra and extra in command:
            dec = dec.worse(_d(DENY, "agent-os-key", "touches the Agent OS signing key"))
    if re.search(r"(?P<f>[\w:]+)\s*\(\s*\)\s*\{\s*(?P=f)\s*\|\s*(?P=f)\s*&", command):
        dec = dec.worse(_d(DENY, "fork-bomb", "fork bomb"))
    if ".config/agent-os" in command:
        dec = dec.worse(_d(DENY, "agent-os-key", "touches the Agent OS signing key"))
    if re.search(r"\bgit\b[^;&|]*\bcommit\b|\bgh\s+pr\b", command) and _ATTRIBUTION.search(command):
        dec = dec.worse(_d(DENY, "attribution", "commit/PR text carries Claude/Anthropic attribution (CLAUDE.md rule 6)"))
    try:
        from secret_patterns import find_secrets  # local import keeps guard_rules importable alone
        hits = [f for f in find_secrets(command) if not f.rule.startswith("assigned-secret")]
    except Exception:  # pragma: no cover
        hits = []
    if hits:
        dec = dec.worse(_d(DENY, "secret-literal", f"the command contains a secret-like literal ({hits[0].rule}); ask the user to run it in their own terminal"))
    if re.search(r"(?i)(print|console\.log|json\.dumps?|pprint|puts|echo)[^;|&]{0,40}(os\.environ\b(?!\s*[\[.]\s*get|\s*\[)|process\.env\b(?!\s*\.)|ENV\.to_h|%ENV)", command):
        dec = dec.worse(_d(DENY, "env-dump", "prints the whole environment (may contain secrets)"))
    for pat in g.get("extra_deny_patterns", []) or []:
        try:
            if re.search(pat, command):
                dec = dec.worse(_d(DENY, "extra-deny", f"matches configured deny pattern {pat!r}"))
        except re.error:
            pass
    for pat in g.get("extra_ask_patterns", []) or []:
        try:
            if re.search(pat, command):
                dec = dec.worse(_d(ASK, "extra-ask", f"matches configured approval pattern {pat!r}"))
        except re.error:
            pass
    return dec


def _learned(target: str, tool: str, ctx: Ctx) -> Decision:
    dec = Decision()
    for g in ctx.guardrails or ():
        if g.get("status") not in ("active", "draft"):
            continue
        if g.get("tool", "Bash") not in ("*", tool):
            continue
        try:
            if not re.search(g.get("pattern", "(?!)"), target):
                continue
        except re.error:
            continue
        msg = f"learned guardrail {g.get('id')}: {g.get('reason', '')}"
        if g.get("status") == "active" and g.get("mode") == "deny":
            dec = dec.worse(_d(DENY, f"learned:{g.get('id')}", msg))
        elif g.get("status") == "active" and g.get("mode") == "ask":
            dec = dec.worse(_d(ASK, f"learned:{g.get('id')}", msg))
        else:
            dec = dec.worse(_note(f"Agent OS advisory ({msg}; draft, not enforced)"))
    return dec


# ------------------------------------------------------------------ per-segment rules
def _check_segment(seg: Seg, ctx: Ctx, subs: List[str], depth: int) -> Decision:
    words, nested = unwrap(seg.words)
    dec = Decision()
    for n in nested:
        dec = dec.worse(classify_bash(n, ctx, depth + 1))
    if not words:
        return dec.worse(_writes(seg, [], ctx))
    name, args = _base(words[0]), words[1:]
    sub_ctx = dataclasses.replace(ctx, cwd=seg.cwd)

    if name in ("sudo", "doas", "su", "run0", "pkexec"):
        return dec.worse(_d(DENY, "privilege", f"{name} escalates privileges; ask the user to run it themselves"))

    if name in SHELLS:
        c = _shell_c(args)
        if c is not None:
            dec = dec.worse(classify_bash(c, sub_ctx, depth + 1))
        elif seg.heredoc and not _nonflags(args):
            dec = dec.worse(classify_bash(seg.heredoc, sub_ctx, depth + 1))
    if name == "eval":
        dec = dec.worse(classify_bash(" ".join(args), sub_ctx, depth + 1))
    if name == "find":
        dec = dec.worse(_find(args, seg, ctx, depth))

    dec = dec.worse(_secret_refs(name, args, seg, ctx))
    dec = dec.worse(_env_dump(name, args, seg))
    dec = dec.worse(_destructive(name, args, seg, ctx))
    dec = dec.worse(_credential_cli(name, args))

    if name == "git":
        dec = dec.worse(_git(args, seg, sub_ctx))
    elif name == "gh":
        dec = dec.worse(_gh(args, sub_ctx))
    dec = dec.worse(_packages(name, args, seg, sub_ctx, depth))
    dec = dec.worse(_deploys(name, args, seg, sub_ctx, depth))
    dec = dec.worse(_network(name, args, seg))
    dec = dec.worse(_cloud(name, args))
    dec = dec.worse(_database(name, args, seg))
    dec = dec.worse(_persistence(name, args))
    dec = dec.worse(_agents(name, words, args, sub_ctx))
    dec = dec.worse(_writes(seg, words, ctx))
    if name in ("grep", "egrep") and any(a.startswith("-") and not a.startswith("--") and ("r" in a or "R" in a) for a in args):
        dec = dec.worse(_note("Agent OS: grep -r also reads .env files and prints their secrets; prefer the Grep tool or rg, which skip ignored files."))
    return dec


def _secret_refs(name: str, args: List[str], seg: Seg, ctx: Ctx) -> Decision:
    if name in ("echo", "printf", "print"):
        cands: List[str] = []
    elif name in SEARCH_TOOLS:
        cands = _search_paths(args)
        for v in _opt_values(args, "-g", "--glob", "--include", "--iglob"):
            if ".env" in v and not _TEMPLATE_SUFFIX.search(v):
                return _d(DENY, "secret-file", f"searches secret files ({v})")
    elif name == "git" and args[:1] == ["commit"]:
        cands = []
    else:
        cands = list(args)
    cands += seg.redirects + seg.reads
    hits: List[str] = []
    for tok in cands:
        pieces = {tok, tok.lstrip("@")}
        if "=" in tok:
            pieces.add(tok.split("=", 1)[1].lstrip("@"))
        if ":" in tok and not tok.startswith(("http:", "https:")):
            pieces.add(tok.split(":", 1)[1])
        for piece in pieces:
            if not piece:
                continue
            if is_secret_path(piece) or (ctx.secret_extra and piece in ctx.secret_extra):
                hits.append(piece)
    if not hits:
        return Decision()
    if name in METADATA_OK and not seg.redirects:
        return Decision()
    if name == "git" and args[:1] and args[0] in ("check-ignore", "ls-files", "status") or (name == "git" and args[:2] == ["rm", "--cached"]):
        return Decision()
    if name in ("cp", "install"):
        nf = _nonflags(args)
        if len(nf) >= 2 and all(_TEMPLATE_SUFFIX.search(s) for s in nf[:-1]) and not seg.redirects:
            return Decision()
    if name in ("find", "fd") and not any(a in ("-exec", "-execdir", "-ok", "-delete", "-x", "--exec") for a in args):
        return Decision()
    return _d(DENY, "secret-file", f"references a secret file ({hits[0]}); never read, copy or print secrets (CLAUDE.md rule 5)")


def _search_paths(args: List[str]) -> List[str]:
    out: List[str] = []
    explicit = any(a in ("-e", "--regexp", "-f", "--file") or a.startswith("--regexp=") for a in args)
    seen_pattern = explicit
    skip_next = {"-e", "--regexp", "-f", "--file", "-g", "--glob", "-t", "--type", "-T", "--type-not", "-A", "-B", "-C",
                 "-m", "--max-count", "--include", "--exclude", "--exclude-dir", "-d", "--directories", "--iglob", "-r", "--replace"}
    i = 0
    while i < len(args):
        a = args[i]
        if a in skip_next:
            i += 2
            continue
        if a.startswith("-"):
            i += 1
            continue
        if not seen_pattern:
            seen_pattern = True
        else:
            out.append(a)
        i += 1
    return out


def _env_dump(name: str, args: List[str], seg: Seg) -> Decision:
    if name == "env" and not args:
        return _d(DENY, "env-dump", "prints every environment variable (may contain secrets)")
    if name == "printenv":
        if not args or any(_SECRET_VAR.search(a) for a in args):
            return _d(DENY, "env-dump", "prints environment secrets")
    if name == "export" and (not args or args == ["-p"]):
        return _d(DENY, "env-dump", "prints every exported variable")
    if name == "set" and not args:
        return _d(DENY, "env-dump", "prints every shell variable")
    if name in ("declare", "typeset") and not _nonflags(args) and (not args or any(f in args for f in ("-p", "-x"))):
        return _d(DENY, "env-dump", "prints shell variables")
    if name == "ps" and ("-E" in args or (args and not args[0].startswith("-") and "e" in args[0] and args[0].isalpha())):
        return _d(DENY, "env-dump", "shows other processes' environments")
    if name in ("echo", "printf", "print", "puts", "say", "logger", "pbcopy", "cat", "tee", "wall"):
        for v in _VAR_REF.findall(seg.raw):
            if _SECRET_VAR.search(v):
                return _d(DENY, "secret-echo", f"prints the secret variable ${v}")
    return Decision()


def _destructive(name: str, args: List[str], seg: Seg, ctx: Ctx) -> Decision:
    dec = Decision()
    if name in ("rm", "shred", "srm"):
        recursive = "--recursive" in args or any(ch in _shortflags(args) for ch in "rR")
        if recursive:
            targets = [a for a in args if not a.startswith("-")]
            for t in targets:
                dec = dec.worse(_delete_risk(t, seg.cwd, ctx))
    if name == "rsync" and any(a.startswith("--delete") for a in args):
        nf = _nonflags(args)
        if nf and ":" not in nf[-1]:
            dec = dec.worse(_delete_risk(nf[-1], seg.cwd, ctx))
    if name == "chmod":
        nf = _nonflags(args)
        if nf and _world_writable(nf[0]):
            dec = dec.worse(_d(DENY, "chmod-world-writable", f"chmod {nf[0]} makes files world-writable; use the narrowest mode (e.g. 644/755/600)"))
    if name.startswith("mkfs") or name in ("fdisk", "sfdisk", "parted", "wipefs") or (name == "newfs_apfs"):
        dec = dec.worse(_d(DENY, "disk", "formats or repartitions a disk"))
    if name == "dd" and any(a.startswith("of=/dev/") for a in args):
        dec = dec.worse(_d(DENY, "disk", "dd writes to a raw device"))
    if name == "diskutil" and args and args[0].lower() in ("erasedisk", "erasevolume", "reformat", "partitiondisk", "zerodisk", "randomdisk", "secureerase", "apfs"):
        dec = dec.worse(_d(DENY, "disk", "diskutil erases or repartitions a disk"))
    if name in ("shutdown", "reboot", "halt", "poweroff"):
        dec = dec.worse(_d(DENY, "power", f"{name} stops the machine"))
    if name == "kill" and "-1" in args[1:]:
        dec = dec.worse(_d(DENY, "kill-all", "kills every process you own"))
    return dec


_SYSTEM_TOP = {"/", "/bin", "/sbin", "/usr", "/etc", "/var", "/private", "/private/var", "/private/etc", "/System", "/Library",
               "/Applications", "/Users", "/Volumes", "/opt", "/dev", "/cores", "/home", "/root", "/boot", "/lib", "/lib64",
               "/srv", "/mnt", "/proc", "/sys", "/run", "/snap", "/nix", "/tmp", "/private/tmp", "/var/folders", "/private/var/folders"}


def _delete_risk(token: str, cwd: Path, ctx: Ctx) -> Decision:
    p, glob = resolve(token, cwd, ctx.home)
    if p is None:
        return _d(DENY, "rm-variable", f"recursive delete of an unexpanded path ({token}); use a literal path")
    s, root, home = str(p), str(ctx.root), str(ctx.home)
    what = f"{token}" + (" (glob)" if glob else "")
    if s in _SYSTEM_TOP:
        return _d(DENY, "rm-system", f"recursive delete of a system directory ({what})")
    # Repository rules come before the temp-dir exemption: a clone that lives under a temp
    # dir (a bot workspace, the scratchpad) keeps its protection.
    if s == root or root.startswith(s.rstrip("/") + "/"):
        return _d(DENY, "rm-repo", f"recursive delete of the repository or its parent ({what})")
    if s == home or home.startswith(s.rstrip("/") + "/"):
        return _d(DENY, "rm-home", f"recursive delete of the home directory or its parent ({what})")
    if _within(s, root):
        rel = s[len(root) + 1:]
        parts = rel.split("/")
        if parts[0] == ".git":
            return _d(DENY, "rm-git", "recursive delete inside .git")
        g = ctx.cfg.get("guard", {})
        if path_matches(rel, g.get("protected_deny", [])):
            return _d(DENY, "agent-os-records", "deletes tamper-protected Agent OS records")
        if any(part in set(g.get("regenerable_dirs", [])) for part in parts):
            return Decision()
        return _d(ASK, "rm-project", f"recursive delete of project files ({rel})")
    for t in ctx.tmp_dirs:
        if t and _within(s, t) and s != t.rstrip("/"):
            return Decision()
    if _within(s, home):
        rel = s[len(home) + 1:]
        parts = rel.split("/")
        if len(parts) <= 1 or parts[0] in (".ssh", ".gnupg", ".aws", ".config", ".claude", "Library") and len(parts) <= 2:
            return _d(DENY, "rm-home", f"recursive delete of a top-level home directory ({what})")
        return _d(ASK, "rm-outside", f"recursive delete outside the repository ({what})")
    return _d(DENY, "rm-outside", f"recursive delete outside the repository and temp dirs ({what})")


def _world_writable(mode: str) -> bool:
    if re.fullmatch(r"[0-7]{3,4}", mode):
        return bool(int(mode[-1]) & 2)
    for clause in mode.split(","):
        m = re.fullmatch(r"([ugoa]*)([+=])([rwxXst]*)", clause)
        if m and "w" in m.group(3) and any(c in m.group(1) for c in "oa"):
            return True
    return False


def _find(args: List[str], seg: Seg, ctx: Ctx, depth: int) -> Decision:
    dec = Decision()
    roots = []
    for a in args:
        if a.startswith("-") or a in ("!", "(", ")"):
            break
        roots.append(a)
    roots = roots or ["."]
    if "-delete" in args:
        filtered = any(a in ("-name", "-iname", "-path", "-ipath", "-regex", "-iregex", "-newer", "-mtime", "-mmin",
                             "-size", "-empty", "-user", "-perm") for a in args)
        for r in roots:
            d = _delete_risk(r, seg.cwd, ctx)
            if filtered and d.action == DENY and d.rule in ("rm-repo", "rm-home", "rm-outside"):
                d = _d(ASK, "find-delete", f"find -delete removes the matching files under {r}")
            dec = dec.worse(d)
    i = 0
    while i < len(args):
        if args[i] in ("-exec", "-execdir", "-ok", "-okdir"):
            j = i + 1
            part = []
            while j < len(args) and args[j] not in (";", "+", "\\;"):
                part.append(args[j])
                j += 1
            if part:
                dec = dec.worse(classify_bash(" ".join(shlex.quote(x) for x in part), dataclasses.replace(ctx, cwd=seg.cwd), depth + 1))
            i = j
        i += 1
    return dec


def _credential_cli(name: str, args: List[str]) -> Decision:
    nf = _nonflags(args)
    first = nf[0] if nf else ""
    deny = False
    if name == "security" and first in ("dump-keychain", "export") or (name == "security" and first.startswith("find-") and ("-w" in args or "-g" in args)):
        deny = True
    elif name == "op" and (first in ("read", "inject") or nf[:2] in (["item", "get"], ["document", "get"])):
        deny = True
    elif name == "bw" and first in ("get", "export", "list"):
        deny = True
    elif name in ("pass", "gopass") and nf and first not in ("ls", "list", "find", "search", "init", "help", "version",
                                                         "git", "insert", "generate", "edit", "rm", "mv", "cp"):
        deny = True
    elif name == "lpass" and first == "show":
        deny = True
    elif name == "keyring" and first == "get":
        deny = True
    elif name == "gh" and nf[:2] == ["auth", "token"] or (name == "gh" and nf[:2] == ["auth", "status"] and ("-t" in args or "--show-token" in args)):
        deny = True
    elif name == "gcloud" and any("print-access-token" in a or "print-identity-token" in a for a in args):
        deny = True
    elif name == "az" and "get-access-token" in args:
        deny = True
    elif name == "aws" and nf[:1] == ["configure"] and len(nf) > 1 and nf[1] in ("get", "export-credentials"):
        deny = True
    elif name == "kubectl" and "config" in nf and "--raw" in args:
        deny = True
    elif name == "heroku" and first == "auth:token" or (name == "firebase" and first == "login:ci"):
        deny = True
    elif name == "git" and nf[:1] and nf[0].startswith("credential"):
        deny = True
    return _d(DENY, "credential-access", f"{name} {first} reads stored credentials") if deny else Decision()


# ------------------------------------------------------------------ git / gh
def _ship(ctx: Ctx, kind: str, ref: Optional[str], label: str) -> Decision:
    mode = ctx.cfg.get("ship_gate", {}).get("mode", "enforce")
    if mode == "off":
        return _d(ASK, f"ship:{kind}", f"{label} is irreversible; confirm")
    ok, detail = ctx.ship_status(kind, ref)
    if ok:
        return _d(ASK, f"ship:{kind}", f"{label}: ship gate passed ({detail}); human approval required")
    if mode == "warn":
        return _d(ASK, f"ship:{kind}", f"{label}: WARNING ship gate not satisfied ({detail})")
    return _d(DENY, "ship-gate", f"ship gate: {detail}. Run `python3 scripts/memory/gate.py verify --profile full` and "
                                 f"`python3 scripts/memory/gate.py security` on this exact tree first (CLAUDE.md rule 3)")


def _git(args: List[str], seg: Seg, ctx: Ctx) -> Decision:
    a = list(args)
    while a and a[0].startswith("-"):
        opt = a.pop(0)
        if opt in ("-C", "-c", "--git-dir", "--work-tree", "--namespace", "--exec-path", "--config-env") and a:
            val = a.pop(0)
            if opt in ("-c", "--config-env") and "hookspath" in val.lower():
                return _d(DENY, "git-hooks-bypass", "overrides core.hooksPath to skip repository hooks")
        elif "hookspath" in opt.lower():
            return _d(DENY, "git-hooks-bypass", "overrides core.hooksPath to skip repository hooks")
    if not a:
        return Decision()
    sub, rest = a[0], a[1:]
    flags = [x for x in rest if x.startswith("-")]
    pos = _nonflags(rest)
    if "--no-verify" in rest and sub in ("commit", "push", "merge", "rebase", "cherry-pick", "am", "pull", "revert"):
        return _d(DENY, "no-verify", "--no-verify skips repository hooks (CLAUDE.md rule 7)")
    if sub == "commit":
        i = 0
        while i < len(rest):
            t = rest[i]
            if t in ("-m", "-F", "-c", "-C", "-t", "--message", "--file", "--author", "--date", "--fixup", "--squash", "--trailer"):
                i += 2
                continue
            if t.startswith("-") and not t.startswith("--"):
                for ch in t[1:]:
                    if ch == "n":
                        return _d(DENY, "no-verify", "git commit -n skips repository hooks (CLAUDE.md rule 7)")
                    if ch in "mFcCtS":
                        break
            i += 1
        return Decision()
    if sub == "push":
        return _git_push(rest, ctx)
    if sub == "reset" and any(f in flags for f in ("--hard", "--merge", "--keep")):
        return _d(ASK, "git-discard", "git reset --hard discards uncommitted work")
    creating = any(f in flags for f in ("-b", "-B", "--orphan", "-t", "--track"))
    if sub == "checkout" and ("--" in rest or "." in pos or any(f in flags for f in ("-f", "--force", "-p", "--patch"))
                              or (len(pos) >= 2 and not creating)):
        return _d(ASK, "git-discard", "git checkout of paths overwrites working-tree changes")
    if sub == "switch" and any(f in flags for f in ("-f", "--force", "--discard-changes")):
        return _d(ASK, "git-discard", "git switch --force discards changes")
    if sub == "restore":
        staged = any(f in flags for f in ("--staged", "-S"))
        worktree = any(f in flags for f in ("--worktree", "-W"))
        if not staged or worktree:
            return _d(ASK, "git-discard", "git restore discards working-tree changes")
    if sub == "clean":
        sf = _shortflags(flags)
        if "n" in sf or "--dry-run" in flags:
            return Decision()
        if "f" in sf or "--force" in flags:
            return _d(ASK, "git-discard", "git clean -f deletes untracked files")
    if sub == "stash" and pos[:1] in (["drop"], ["clear"]):
        return _d(ASK, "git-discard", f"git stash {pos[0]} deletes stashed work")
    if sub == "branch" and ("-D" in flags or "-M" in flags or ("--delete" in flags and "--force" in flags) or ("-d" in flags and "-f" in flags)):
        return _d(ASK, "git-branch-delete", "force-deletes a branch")
    if sub == "tag" and any(f in flags for f in ("-d", "--delete", "-f", "--force")):
        return _d(ASK, "git-tag", "deletes or moves a tag")
    if sub in ("rebase", "filter-branch", "filter-repo", "replace"):
        return _d(ASK, "git-history", f"git {sub} rewrites history; never rewrite published commits")
    if sub == "reflog" and pos[:1] in (["expire"], ["delete"]):
        return _d(ASK, "git-history", "expires reflog entries (loses recovery points)")
    if (sub == "gc" and any(f.startswith("--prune") for f in flags)) or sub == "prune":
        return _d(ASK, "git-history", "prunes unreachable objects (loses recovery points)")
    if sub == "update-ref" and "-d" in flags:
        return _d(ASK, "git-history", "deletes a ref")
    if sub == "worktree" and pos[:1] == ["remove"] and any(f in flags for f in ("-f", "--force")):
        return _d(ASK, "git-discard", "force-removes a worktree")
    if sub == "config":
        reading = any(f.startswith("--get") or f in ("-l", "--list") for f in flags)
        if not reading and (any(f in flags for f in ("--global", "--system")) or any("hookspath" in p.lower() for p in pos)):
            return _d(ASK, "git-config", "changes global git config or core.hooksPath")
    if sub in ("send-email",) or (sub == "lfs" and pos[:1] == ["push"]):
        return _d(ASK, "network-write", f"git {sub} sends data to a remote")
    return Decision()


def _git_push(rest: List[str], ctx: Ctx) -> Decision:
    flags, pos = [], []
    it = iter(rest)
    for x in it:
        if x in ("-o", "--push-option", "--repo", "--receive-pack", "--exec"):
            next(it, None)
            continue
        (flags if x.startswith("-") else pos).append(x)
    sf = _shortflags(flags)
    if "--force" in flags or "f" in sf or "--mirror" in flags or any(p.startswith("+") for p in pos[1:]):
        return _d(DENY, "force-push", "force-push rewrites published history (CLAUDE.md rule 7)")
    if "--delete" in flags or "d" in sf or any(p.startswith(":") for p in pos[1:]):
        return _d(ASK, "push-delete", "deletes a remote branch or tag")
    lease = any(f.startswith("--force-with-lease") or f.startswith("--force-if-includes") for f in flags)
    refs = pos[1:] or ["HEAD"]
    dec = Decision()
    for r in refs:
        src = r.split(":", 1)[0] or "HEAD"
        dec = dec.worse(_ship(ctx, "push", src, f"git push ({src})"))
    if lease and dec.action != DENY:
        dec = Decision(ASK, "push-lease", dec.reason + "; --force-with-lease rewrites remote history", dec.context)
    return dec


_GH_READ = {"view", "list", "status", "diff", "checks", "download", "watch", "search", "browse", "clone", "checkout", "ls", ""}


def _gh(args: List[str], ctx: Ctx) -> Decision:
    pos = _nonflags(args)
    if not pos:
        return Decision()
    grp, act = pos[0], (pos[1] if len(pos) > 1 else "")
    if grp == "auth":
        if act in ("login", "logout", "refresh", "setup-git", "switch"):
            return _d(ASK, "account", f"gh auth {act} changes account credentials")
        return Decision()
    if grp == "pr":
        if act in ("create", "new"):
            return _ship(ctx, "pr", "HEAD", "gh pr create")
        if act == "merge":
            return _ship(ctx, "pr", "HEAD", "gh pr merge")
        if act in _GH_READ:
            return Decision()
        return _d(ASK, "github-write", f"gh pr {act} changes a pull request")
    if grp == "api":
        methods = [m.upper() for m in _opt_values(args, "-X", "--method")]
        fields = any(a in ("-f", "-F", "--field", "--raw-field", "--input") or a.startswith(("--field=", "--raw-field=", "--input=")) for a in args)
        if (methods and methods[-1] != "GET") or fields:
            return _d(ASK, "github-write", "gh api write request")
        return Decision()
    if grp in ("search", "status", "help", "version", "completion", "browse"):
        return Decision()
    if act in _GH_READ:
        return Decision()
    return _d(ASK, "github-write", f"gh {grp} {act} changes GitHub state")


# ------------------------------------------------------------------ packages, deploys, network, cloud
def _recurse_words(words: List[str], ctx: Ctx, depth: int) -> Decision:
    return classify_bash(" ".join(shlex.quote(w) for w in words), ctx, depth + 1) if words else Decision()


def _packages(name: str, args: List[str], seg: Seg, ctx: Ctx, depth: int) -> Decision:
    nf = _nonflags(args)
    sub = nf[0] if nf else ""
    if name in ("npm", "pnpm", "yarn", "bun"):
        prefix = (_opt_values(args, "--prefix", "-C", "--dir", "--cwd") or [None])[-1]
        cwd = ctx.cwd
        if prefix:
            p, _ = resolve(prefix, ctx.cwd, ctx.home)
            cwd = p or cwd
        cleaned, skip = [], False
        for a in args:
            if skip:
                skip = False
                continue
            if a in ("--prefix", "-C", "--dir", "--cwd", "--filter", "-w", "--workspace"):
                skip = True
                continue
            cleaned.append(a)
        nf = _nonflags(cleaned)
        sub = nf[0] if nf else ""
        rest = nf[1:]
        if sub in ("install", "i", "add", "in", "isntall") and not (name == "yarn" and sub == "install"):
            if rest:
                return _d(ASK, "dependency-add", f"adds dependencies ({', '.join(rest[:3])}); check each package first")
            if "-g" in cleaned or "--global" in cleaned:
                return _d(ASK, "dependency-add", "global install")
            return Decision()
        if name == "yarn" and sub == "global":
            return _d(ASK, "dependency-add", "global install")
        if sub in ("publish", "unpublish", "deprecate", "dist-tag", "owner", "access", "team", "token", "adduser",
                   "login", "logout", "org", "hook", "profile", "star", "unstar"):
            return _d(ASK, "registry-account", f"{name} {sub} changes the package registry or account")
        if sub in ("dlx",) or (sub in ("exec", "x") and any(a in ("-y", "--yes") for a in cleaned)):
            return _d(ASK, "remote-package-exec", f"{name} {sub} downloads and runs a package")
        if sub in ("exec", "x"):
            return _recurse_words([w for w in nf[1:]], dataclasses.replace(ctx, cwd=cwd), depth)
        script = None
        if sub in ("run", "run-script", "rum", "urn"):
            script = rest[0] if rest else None
        elif sub in ("test", "t", "start", "stop", "restart"):
            script = {"t": "test"}.get(sub, sub)
        elif name in ("yarn", "pnpm", "bun") and sub and sub not in ("install", "remove", "why", "info", "list", "outdated", "upgrade", "up", "audit", "init", "create", "link", "unlink", "cache", "config", "store", "patch"):
            script = sub
        if script:
            dec = Decision()
            found = False
            for nm in ("pre" + script, script, "post" + script):
                body = ctx.script_body(cwd, "npm", nm)
                if body:
                    found = True
                    dec = dec.worse(classify_bash(body, dataclasses.replace(ctx, cwd=cwd), depth + 1))
            if not found and name in ("yarn", "pnpm", "bun") and sub == script:
                dec = dec.worse(_recurse_words(nf, dataclasses.replace(ctx, cwd=cwd), depth))
            if re.search(r"(?i)deploy|publish|release", script) and dec.action == PASS:
                dec = dec.worse(_ship(ctx, "deploy", None, f"{name} run {script}"))
            return dec
        return Decision()
    if name in ("npx", "bunx", "pnpx"):
        if name != "npx" or any(a in ("-y", "--yes") for a in args) or any(a.startswith("--package") or a == "-p" for a in args):
            return _d(ASK, "remote-package-exec", f"{name} may download and run a package")
        return _recurse_words(nf, ctx, depth)
    if name in ("pip", "pip3") or re.fullmatch(r"pip3\.\d+", name) or (_INTERP_RE.match(name) and args[:2] == ["-m", "pip"]):
        pa = args[2:] if args[:2] == ["-m", "pip"] else args
        if pa[:1] == ["install"]:
            i, pkgs = 1, []
            while i < len(pa):
                x = pa[i]
                if x in ("-r", "--requirement", "-c", "--constraint", "-e", "--editable", "-t", "--target", "--index-url", "-i", "--extra-index-url"):
                    i += 2
                    continue
                if not x.startswith("-") and x not in (".", "./"):
                    pkgs.append(x)
                i += 1
            if pkgs:
                return _d(ASK, "dependency-add", f"installs packages ({', '.join(pkgs[:3])}); check each package first")
        return Decision()
    if name == "uv":
        if sub == "add" or (nf[:2] == ["pip", "install"] and len(nf) > 2 and not any(a in ("-r", "--requirement", "-e") for a in args)):
            return _d(ASK, "dependency-add", "adds Python packages")
        if nf[:1] == ["tool"] and len(nf) > 1 and nf[1] in ("install", "run"):
            return _d(ASK, "remote-package-exec", "uv tool installs or runs a package")
        return Decision()
    if name in ("uvx", "pipx"):
        if name == "pipx" and sub in ("list", ""):
            return Decision()
        return _d(ASK, "remote-package-exec", f"{name} downloads and runs a package")
    if name == "poetry" and sub == "add":
        return _d(ASK, "dependency-add", "adds Python packages")
    if name == "brew" and sub in ("install", "reinstall", "upgrade", "uninstall", "remove", "tap", "untap", "link", "unlink", "services", "cask"):
        return _d(ASK, "system-package", f"brew {sub} changes system packages")
    if (name == "cargo" and sub in ("install", "publish")) or (name == "go" and sub in ("install", "get")) or \
            (name == "gem" and sub in ("install", "push")) or (name == "composer" and sub in ("require", "global")) or \
            (name in ("apt", "apt-get", "yum", "dnf", "pacman", "zypper", "apk", "port") and sub in ("install", "remove", "purge", "-S", "add")) or \
            name == "mas":
        return _d(ASK, "system-package", f"{name} {sub} installs or publishes packages")
    return Decision()


_DEPLOY_CLIS = {"vercel", "netlify", "firebase", "fly", "flyctl", "heroku", "railway", "render", "surge", "amplify", "eas", "expo"}
_MUTATING_SUBS = {"deploy", "publish", "release", "up", "destroy", "delete", "remove", "rm", "create", "scale", "secrets",
                  "set", "unset", "rollback", "promote", "submit", "apply", "import", "restart", "stop", "start", "link"}


def _deploys(name: str, args: List[str], seg: Seg, ctx: Ctx, depth: int) -> Decision:
    nf = _nonflags(args)
    sub = nf[0] if nf else ""
    if name == "wrangler":
        if "--dry-run" in args or sub in ("dev", "tail", "whoami", "types", "build", "docs", "--version", "init", "generate", "check"):
            return Decision()
        if sub in ("deploy", "publish") or (sub == "pages" and "deploy" in nf) or (sub == "versions" and nf[1:2] == ["deploy"]):
            return _ship(ctx, "deploy", None, f"wrangler {' '.join(nf[:2])}")
        if sub in ("rollback", "delete", "login", "logout") or (sub == "versions" and nf[1:2] == ["upload"]):
            return _d(ASK, "deploy", f"wrangler {sub} changes the live Cloudflare account")
        if sub == "secret" and nf[1:2] and nf[1] in ("put", "delete", "bulk"):
            return _d(ASK, "deploy-secret", "changes a production secret")
        if sub == "d1" and ("--remote" in args or nf[1:2] == ["delete"]) and nf[1:2] and nf[1] in ("execute", "migrations", "delete", "import", "create"):
            return _d(ASK, "database-remote", "runs against the remote D1 database")
        if any(x in nf for x in ("put", "delete", "create", "bulk", "upload", "apply", "rename", "deploy")):
            return _d(ASK, "deploy", f"wrangler {' '.join(nf[:3])} changes Cloudflare resources")
        return Decision()
    if name in _DEPLOY_CLIS:
        if name == "vercel" and (not sub or sub in ("deploy", "--prod")):
            return _ship(ctx, "deploy", None, "vercel deploy")
        if sub in ("deploy", "publish", "release", "up", "submit"):
            return _ship(ctx, "deploy", None, f"{name} {sub}")
        if sub in _MUTATING_SUBS or any(x in nf for x in ("destroy", "delete", "set", "unset", "add", "rm")):
            return _d(ASK, "deploy", f"{name} {sub} changes a hosted service")
        return Decision()
    if name == "kubectl" and sub in ("apply", "delete", "create", "replace", "patch", "edit", "scale", "rollout", "set", "label", "annotate", "drain", "cordon", "taint", "expose", "autoscale"):
        return _d(ASK, "deploy", f"kubectl {sub} changes a cluster")
    if name == "helm" and sub in ("install", "upgrade", "uninstall", "rollback", "delete"):
        return _d(ASK, "deploy", f"helm {sub} changes a cluster")
    if name in ("terraform", "tofu") and sub in ("apply", "destroy", "import", "state", "taint", "untaint", "force-unlock"):
        return _d(ASK, "infra", f"{name} {sub} changes infrastructure")
    if name == "pulumi" and sub in ("up", "destroy", "refresh", "import", "state", "cancel"):
        return _d(ASK, "infra", f"pulumi {sub} changes infrastructure")
    if name in ("docker", "podman") and sub in ("push", "login", "logout"):
        return _d(ASK, "registry-account", f"{name} {sub} publishes or changes registry credentials")
    if name == "adb" and sub in ("install", "install-multiple", "uninstall", "push", "reboot", "root", "remount", "sideload", "disable-verity"):
        return _d(ASK, "device", f"adb {sub} changes a connected device")
    if name == "adb" and sub == "shell" and any(x in nf for x in ("pm", "rm", "settings", "reboot", "am", "cmd", "svc", "wm", "input")):
        return _d(ASK, "device", "adb shell changes a connected device")
    if name == "xcrun" and any(x in nf for x in ("notarytool", "altool")) and any(x in nf for x in ("submit", "upload-app", "upload-package")):
        return _d(ASK, "publish", "uploads a build to Apple")
    if name == "fastlane" or (name == "twine" and sub == "upload"):
        return _d(ASK, "publish", f"{name} publishes a release")
    if name in ("gradlew", "gradle") and any(re.match(r"(?i)(:?\w+:)*(publish|install|upload)", x) for x in nf):
        return _d(ASK, "device", "gradle publishes or installs a build")
    if name in ("make", "gmake"):
        dec = Decision()
        mdir = (_opt_values(args, "-C", "--directory") or [None])[-1]
        cwd = ctx.cwd
        if mdir:
            p, _ = resolve(mdir, ctx.cwd, ctx.home)
            cwd = p or cwd
        targets = [x for x in nf if "=" not in x and x != mdir]
        for t in targets:
            body = ctx.script_body(cwd, "make", t)
            if body:
                dec = dec.worse(classify_bash(body, dataclasses.replace(ctx, cwd=cwd), depth + 1))
            if re.search(r"(?i)deploy|release|publish", t) and dec.action == PASS:
                dec = dec.worse(_ship(ctx, "deploy", None, f"make {t}"))
        return dec
    return Decision()


def _is_local(url: str) -> bool:
    return bool(re.match(r"^(https?://)?(localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[::1\])(:\d+)?(/|$)", url))


def _network(name: str, args: List[str], seg: Seg) -> Decision:
    secret_var = any(_SECRET_VAR.search(v) for v in _VAR_REF.findall(seg.raw))
    if name == "curl":
        urls = [a for a in _nonflags(args) if re.match(
            r"^(https?|ftp)://|^(localhost|127\.0\.0\.1|0\.0\.0\.0)(:\d+)?(/|$)|^[\w.-]+\.[a-z]{2,}(:\d+)?(/|$)", a)]
        method = [m.upper() for m in _opt_values(args, "-X", "--request")]
        data = any(a.startswith(("--data", "--json", "--form", "--upload-file", "-d", "-F", "-T")) for a in args)
        local = bool(urls) and all(_is_local(u) for u in urls)
        if (data or (method and method[-1] not in ("GET", "HEAD", "OPTIONS"))) and not local:
            return _d(ASK, "network-write", "sends data to an external endpoint (network write)")
        if secret_var and not local:
            return _d(ASK, "network-secret", "sends a secret variable to an external endpoint")
        return Decision()
    if name == "wget":
        if any(a.startswith(("--post-data", "--post-file", "--method", "--body-data", "--body-file")) for a in args):
            return _d(ASK, "network-write", "sends data to an external endpoint (network write)")
        return _d(ASK, "network-secret", "sends a secret variable to an external endpoint") if secret_var else Decision()
    if name in ("http", "https", "xh"):
        nf = _nonflags(args)
        if (nf and nf[0].upper() in ("POST", "PUT", "PATCH", "DELETE")) or any(re.match(r"^[\w-]+(:=|=|@)", a) for a in nf[1:]):
            if not all(_is_local(u) for u in nf if "://" in u or u.startswith(":")):
                return _d(ASK, "network-write", "sends data to an external endpoint (network write)")
        return Decision()
    if name in ("nc", "ncat", "netcat", "socat", "telnet"):
        return _d(ASK, "network-raw", f"{name} opens a raw network connection")
    if name in ("ssh", "mosh", "sftp", "ftp", "tftp"):
        return _d(ASK, "network-remote", f"{name} connects to a remote host")
    if name == "scp" or (name == "rsync" and any(re.match(r"^[\w.@-]+:|^rsync://", a) for a in _nonflags(args))):
        return _d(ASK, "network-write", f"{name} copies files to or from a remote host")
    if name in ("ngrok", "cloudflared", "lt", "localtunnel", "tailscale") and any(x in args for x in ("http", "tcp", "tunnel", "funnel", "serve", "--url", "start")):
        return _d(ASK, "network-expose", f"{name} exposes a local service to the internet")
    if _INTERP_RE.match(name) and args[:2] == ["-m", "http.server"]:
        return _d(ASK, "network-expose", "python http.server serves this directory (including .env) on all interfaces")
    return Decision()


def _cloud(name: str, args: List[str]) -> Decision:
    nf = _nonflags(args)
    if name == "aws":
        if nf[:2] == ["sts", "get-caller-identity"] or nf[:2] == ["s3", "ls"]:
            return Decision()
        if len(nf) > 1 and re.match(r"^(describe|list|get|head|show|wait)(-|$)", nf[1]):
            return Decision()
        return _d(ASK, "cloud-billing", f"aws {' '.join(nf[:2])} may change cloud resources or billing")
    if name == "gcloud":
        if any(x in nf for x in ("billing",)) or any(re.match(r"^(create|delete|deploy|update|set|add-iam-policy-binding|remove-iam-policy-binding|enable|disable|link|unlink|submit|import|resize|start|stop|reset|undelete|purge)$", x) for x in nf):
            return _d(ASK, "cloud-billing", f"gcloud {' '.join(nf[:3])} changes cloud resources or billing")
        return Decision()
    if name == "az" and any(re.match(r"^(create|delete|update|set|deploy|start|stop|restart|assign|purge)$", x) for x in nf):
        return _d(ASK, "cloud-billing", f"az {' '.join(nf[:3])} changes cloud resources or billing")
    if name == "stripe" and nf[:1] not in ([], ["--version"], ["version"], ["help"]):
        return _d(ASK, "cloud-billing", "stripe CLI acts on a payments account")
    if name in ("doctl", "linode-cli", "hcloud", "scw", "oci", "ibmcloud", "vultr-cli") and any(
            re.match(r"^(create|delete|destroy|update|set|resize|power-off|reboot|apply)$", x) for x in nf):
        return _d(ASK, "cloud-billing", f"{name} changes cloud resources or billing")
    if name in ("gsutil", "rclone") and any(x in nf for x in ("cp", "mv", "rm", "rsync", "sync", "copy", "move", "delete", "purge", "rb", "mb")):
        return _d(ASK, "network-write", f"{name} copies or deletes cloud storage objects")
    return Decision()


def _database(name: str, args: List[str], seg: Seg) -> Decision:
    for tool, subs in _DB_MIGRATIONS:
        if name == tool and (subs == ("",) or any(s in args for s in subs)):
            return _d(ASK, "database-destructive", f"{name} {' '.join(args[:2])} drops or resets a database")
    if name in ("manage.py", "django-admin") or (args and args[0].endswith("manage.py")):
        if any(x in args for x in ("flush", "reset_db", "sqlflush")):
            return _d(ASK, "database-destructive", "drops or flushes a database")
    if name in _DB_SAFE_CMDS:
        return Decision()
    text = seg.raw + "\n" + (seg.heredoc or "")
    if _DB_DANGER.search(text):
        return _d(ASK, "database-destructive", "destructive database statement (DROP/TRUNCATE/DELETE/DETACH DELETE/FLUSH)")
    return Decision()


def _persistence(name: str, args: List[str]) -> Decision:
    nf = _nonflags(args)
    if name == "crontab" and not ("-l" in args and len(args) == 1):
        return _d(ASK, "persistence", "changes scheduled jobs (crontab)")
    if name == "launchctl" and nf[:1] and nf[0] in ("load", "unload", "bootstrap", "bootout", "enable", "disable", "submit", "remove", "kickstart", "setenv"):
        return _d(ASK, "persistence", f"launchctl {nf[0]} changes background services")
    if name in ("at", "batch"):
        return _d(ASK, "persistence", "schedules a deferred job")
    if name == "systemctl" and any(x in nf for x in ("enable", "start", "restart", "stop", "disable", "mask", "daemon-reload")):
        return _d(ASK, "persistence", "changes system services")
    if name == "osascript":
        return _d(ASK, "app-control", "AppleScript can control other apps and the UI")
    if name == "defaults" and nf[:1] in (["write"], ["delete"], ["import"]):
        return _d(ASK, "persistence", "changes macOS preferences")
    return Decision()


_DANGEROUS_CLAUDE_FLAGS = ("--dangerously-skip-permissions", "--allow-dangerously-skip-permissions", "--bare", "--safe-mode",
                           "--settings", "--setting-sources", "--disable-hooks", "--no-hooks")


def _agents(name: str, words: List[str], args: List[str], ctx: Ctx) -> Decision:
    if name == "claude":
        if args in ([], ["--version"], ["-v"], ["--help"], ["-h"], ["doctor"]) or args[:2] in (["mcp", "list"], ["config", "list"], ["config", "get"]):
            return Decision()
        bypass = any(a.startswith(_DANGEROUS_CLAUDE_FLAGS) for a in args) or any(
            a == "--permission-mode" and i + 1 < len(args) and args[i + 1] == "bypassPermissions" for i, a in enumerate(args)) or \
            any(a == "--permission-mode=bypassPermissions" for a in args)
        if bypass:
            return _d(DENY, "nested-claude-bypass", "nested Claude with permission, hook or settings overrides")
        return _d(ASK, "nested-claude", "starts a nested Claude session with its own permissions")
    script, sargs = _script_and_args(words)
    base = os.path.basename(script)
    sub = _nonflags(sargs)[:1]
    if base in ("runner.py", "run_agent.sh"):
        if sub and sub[0] in ("approve", "deny", "grant", "unlock"):
            return _d(DENY, "self-approval", "approvals and unlocking are a human decision through the bot runtime, never the agent's")
        if sub == ["run"]:
            return _d(ASK, "nested-claude", "starts a nested headless agent")
        if sub == ["serve"]:
            return _d(ASK, "bot-webhook", "starts the bot runner's webhook listener")
    if base == "mem.py" and _nonflags(sargs)[:1] == ["guardrail"]:
        act = _nonflags(sargs)[1:2]
        if act and act[0] in ("approve", "disable", "enable", "set-mode", "remove", "activate"):
            return _d(ASK, "guardrail-change", f"changes a deterministic guardrail ({act[0]}); a human decision")
    if base == "skill_scan.py" and "--install" in sargs:
        if ctx.bot:
            return _d(DENY, "skill-install", "skills are installed in an interactive session, not from a bot: the sandbox keeps .claude/skills/ read-only")
        return _d(ASK, "skill-install", "installs a third-party skill into .claude/skills/")
    return Decision()


# ------------------------------------------------------------------ writes
_DEV_SINKS = {"/dev/null", "/dev/stdout", "/dev/stderr", "/dev/tty", "-", ""}


def _write_targets(name: str, words: List[str], seg: Seg) -> List[str]:
    args = words[1:] if words else []
    t = list(seg.redirects)
    nf = _nonflags(args)
    if name in ("tee", "ed", "red", "ex", "vi", "vim", "nvim"):
        t += nf
    elif name in ("rm", "unlink", "rmdir", "shred", "srm", "touch", "mv", "trash"):
        t += nf
    elif name == "mkdir":
        t += [a for i, a in enumerate(args) if not a.startswith("-") and not (i > 0 and args[i - 1] == "-m")]
    elif name == "truncate":
        t += [a for i, a in enumerate(args) if not a.startswith("-") and not (i > 0 and args[i - 1] in ("-s", "--size", "-r"))]
    elif name in ("chmod", "chown", "chgrp", "chflags"):
        t += nf[1:]
    elif name in ("cp", "ln", "install", "rsync", "ditto"):
        tdir = _opt_values(args, "-t", "--target-directory")
        t += tdir if tdir else (nf[-1:] if len(nf) >= 2 else [])
    elif name in ("sed", "gsed") and any(a == "-i" or a.startswith("-i") or a.startswith("--in-place") or (a.startswith("-") and not a.startswith("--") and "i" in a) for a in args):
        files, i, script_seen = [], 0, any(a in ("-e", "-f", "--expression", "--file") for a in args)
        while i < len(args):
            a = args[i]
            if a in ("-e", "-f", "--expression", "--file"):
                i += 2
                continue
            if a == "-i" and i + 1 < len(args) and args[i + 1] == "":
                i += 2
                continue
            if a.startswith("-") or a == "":
                i += 1
                continue
            if not script_seen:
                script_seen = True
            else:
                files.append(a)
            i += 1
        t += files
    elif name in ("perl", "ruby") and any(a.startswith("-") and not a.startswith("--") and "i" in a for a in args):
        files, i = [], 0
        while i < len(args):
            a = args[i]
            if a in ("-e", "-E"):
                i += 2
                continue
            if not a.startswith("-"):
                files.append(a)
            i += 1
        t += files
    elif name == "dd":
        t += [a[3:] for a in args if a.startswith("of=")]
    elif name == "curl":
        t += _opt_values(args, "-o", "--output")
    elif name == "wget":
        t += _opt_values(args, "-O", "--output-document", "-P", "--directory-prefix")
    elif name == "git" and nf[:1] and nf[0] in ("rm", "mv"):
        t += nf[1:]
    elif name == "git" and nf[:1] and nf[0] in ("checkout", "restore") and "--" in args:
        t += args[args.index("--") + 1:]
    elif name == "tar" and args and "x" in (args[0].lstrip("-") if not args[0].startswith("--") else ""):
        t += _opt_values(args, "-C", "--directory")
    elif name == "unzip":
        t += _opt_values(args, "-d")
    return [x for x in t if x not in _DEV_SINKS and not x.startswith(("__SUB", "__HEREDOC", "&"))]


def write_decision(p: Path, ctx: Ctx, tool: str = "Bash") -> Decision:
    s = str(p)
    if is_secret_path(s) or s in ctx.secret_extra:
        return _d(DENY, "secret-file", f"writes a secret file ({s}); ask the user to edit it themselves")
    rel = _relpath(p, ctx.root)
    g = ctx.cfg.get("guard", {})
    if rel is not None:
        if rel == "":
            return Decision()
        if path_matches(rel, g.get("protected_deny", [])):
            return _d(DENY, "agent-os-records", f"{rel} is a tamper-protected Agent OS record; use mem.py or the bot runner")
        in_run = rel.startswith(".agent-memory/runs/")
        if ctx.agent_type == "builder" and in_run and rel.endswith("/plan.md") and tool == "Bash":
            return _d(DENY, "plan-scope", "the builder ticks criteria in plan.md with the Edit tool; any other change to the "
                                          "plan is the planner's (return needs_input)")
        if ctx.agent_type == "builder" and not in_run and not set(rel.split("/")) & set(g.get("regenerable_dirs", [])):
            ok, why = ctx.plan_scope(rel)
            if not ok:
                return _d(DENY, "plan-scope", f"the builder may only change files the plan lists, and {why}. Do not work "
                                              f"around this: stop and return needs_input so the plan can be corrected")
        if path_matches(rel, g.get("protected_ask", [])):
            return _protected(f"{rel} is a protected Agent OS surface (CLAUDE.md, protected surfaces)", ctx, tool)
        scope = (g.get("role_write_scopes") or {}).get(ctx.agent_type) if ctx.agent_type else None
        if scope is not None and not path_matches(rel, scope):
            return _d(DENY, "role-scope", f"the {ctx.agent_type} role may only write to {', '.join(scope)}")
        pg = ctx.cfg.get("plan_gate", {})
        if pg.get("mode", "enforce") != "off" and path_matches(rel, pg.get("production_paths", [])):
            ok, why = ctx.plan_status()
            if not ok:
                msg = (f"plan gate: {why}. Before editing {rel}, start a run with acceptance criteria: "
                       f"python3 scripts/memory/mem.py run start \"<title>\" --criteria \"<observable check>\" (CLAUDE.md rule 2)")
                return _note("Agent OS WARNING " + msg) if pg.get("mode") == "warn" else _d(DENY, "plan-gate", msg)
        return Decision()
    for t in ctx.tmp_dirs:
        if t and _within(s, t):
            return Decision()
    home = str(ctx.home)
    if re.match(re.escape(home) + r"/\.claude/(projects/[^/]+/memory|plans)(/|$)", s):
        return Decision()
    if _within(s, home):
        rel_home = s[len(home) + 1:]
        if any(rel_home == x.rstrip("/") or rel_home.startswith(x) for x in _PERSIST_PATHS):
            return _d(ASK, "persistence", f"writes a shell startup, launch-agent or credential file (~/{rel_home})")
    if s.startswith(("/Library/LaunchAgents", "/Library/LaunchDaemons", "/etc/")):
        return _d(ASK, "persistence", f"writes a system startup location ({s})")
    return _d(ASK, "outside-repo", f"writes outside the repository ({s})")


def _protected(what: str, ctx: Ctx, tool: str) -> Decision:
    if ctx.bot and tool == "Bash":  # an approval would not help: the sandbox blocks the write anyway
        return _d(DENY, "protected-surface", f"{what}, and the bot's sandbox keeps shell commands from writing to it. Use the Edit or "
                                             f"Write tool, which asks the user first")
    return _d(ASK, "protected-surface", what)


_PATCH_PATHS = re.compile(r"^(?:diff --git a/(\S+) b/(\S+)|(?:\+\+\+|---) ([^\t\n]+)|rename (?:from|to) (.+))", re.M)
_PATCH_READ_ONLY = {"--check", "--stat", "--numstat", "--summary", "--dry-run", "--abort", "--quit", "--skip",
                    "--show-current-patch", "--version", "--help"}
_INLINE_WRITE = re.compile(r"""(?x)
    open\s*\([^)]*,\s*(?:mode\s*=\s*)?["'][^"']*[wax+]
  | \.(?:write_text|write_bytes|unlink|rename|touch|rmdir|symlink_to|hardlink_to|chmod)\s*\(
  | \b(?:os|shutil)\.(?:copy\w*|move|rmtree|remove|unlink|rename|replace|truncate|symlink|link|chmod)\s*\(
  | \b(?:writeFile|appendFile|createWriteStream|copyFile|rename|rm|unlink|truncate|cp)(?:Sync)?\s*\(
  | \bFile\.(?:write|open|delete|rename)\b | \bfile_put_contents\b""")


def _patch_writes(is_git: bool, args: List[str], seg: Seg, ctx: Ctx) -> Decision:
    """git apply, git am and patch change whatever files the patch names: read it and judge each of them."""
    if set(args) & _PATCH_READ_ONLY and "--apply" not in args:
        return Decision()
    named = _nonflags(args)
    texts = [seg.heredoc] if seg.heredoc else []
    for f in named + seg.reads + _opt_values(args, "-i", "--input"):
        p, _ = resolve(f, seg.cwd, ctx.home)
        try:
            if p is not None and p.is_file() and p.stat().st_size < 5_000_000:
                texts.append(p.read_text(encoding="utf-8", errors="replace"))
        except OSError:
            continue
    targets = set()
    for groups in (g for text in texts for g in _PATCH_PATHS.findall(text)):
        for i, raw in enumerate(x.strip() for x in groups):
            if raw and raw != "/dev/null":
                targets.add(raw[2:] if i == 2 and raw[:2] in ("a/", "b/") else raw)
    if not targets:
        return _d(ASK, "patch-unreadable", "applies a patch whose contents the guard cannot read")
    if not is_git:
        targets |= set(named[:1])
    inside = _relpath(seg.cwd, ctx.root) is not None
    dec = Decision()
    for t in sorted(targets):
        for base in {str(seg.cwd), str(ctx.root)} if inside else {str(seg.cwd)}:
            dec = dec.worse(write_decision(Path(os.path.normpath(os.path.join(base, t))), ctx))
    return dec


_LITERAL = re.compile(r"""(?<=["'`])[^"'`\s\\]{3,300}(?=["'`])""")  # does not consume the quotes, so odd quotes cannot hide one


def _inline_writes(args: List[str], seg: Seg, ctx: Ctx) -> Decision:
    """Code given with -c, -e or a heredoc can write files that no shell rule sees. It counts when the code writes
    files and one of its strings (or arguments) is a protected path. A sentence that mentions such a path does not
    count, nor does a value in a mapping ({"where": "bot-adapter/x"})."""
    code = [args[i + 1] for i, a in enumerate(args[:-1]) if re.fullmatch(r"-[A-Za-z]*[ceEpr]|--eval|--print", a)]
    text = "\n".join(code + ([seg.heredoc] if seg.heredoc else []))
    if not text or not _INLINE_WRITE.search(text):
        return Decision()
    named = [m.group() for m in _LITERAL.finditer(text) if not text[max(0, m.start() - 9):m.start() - 1].rstrip().endswith(":")]
    named += [a for a in _nonflags(args) if not re.search(r"\s", a)]
    for raw in named:
        for base in (seg.cwd, ctx.root):
            p, _ = resolve(raw, base, ctx.home)
            rel = _relpath(p, ctx.root) if p is not None else None
            if rel and path_matches(rel, ctx.cfg.get("guard", {}).get("protected_ask", [])):
                return _protected(f"inline code that writes files names {rel}, a protected Agent OS surface", ctx, "Bash")
    return Decision()


def _writes(seg: Seg, words: List[str], ctx: Ctx) -> Decision:
    name = _base(words[0]) if words else ""
    dec = Decision()
    sub = _nonflags(words[1:])[:1]
    if name in ("patch", "gpatch"):
        dec = dec.worse(_patch_writes(False, words[1:], seg, ctx))
    elif name == "git" and sub and sub[0] in ("apply", "am"):
        dec = dec.worse(_patch_writes(True, words[words.index(sub[0]) + 1:], seg, ctx))
    elif _INTERP_RE.match(name):
        dec = dec.worse(_inline_writes(words[1:], seg, ctx))
    targets = _write_targets(name, words, seg)
    if name in ("cp", "install"):
        nf = _nonflags(words[1:])
        if len(nf) >= 2 and all(_TEMPLATE_SUFFIX.search(x) for x in nf[:-1]):
            targets = [x for x in targets if x != nf[-1]] + ([] if is_secret_path(nf[-1]) else [nf[-1]])
    for tok in targets:
        p, _ = resolve(tok, seg.cwd, ctx.home)
        if p is None:
            continue
        if name in ("chmod", "touch", "chown", "chgrp", "chflags") and is_secret_path(str(p)) and not seg.redirects:
            continue
        dec = dec.worse(write_decision(p, ctx))
    return dec


# ------------------------------------------------------------------ other tools
def classify_file(tool: str, tool_input: Dict, ctx: Ctx) -> Decision:
    dec = Decision()
    paths = [v for k in ("file_path", "notebook_path", "path") if isinstance((v := tool_input.get(k)), str) and v]
    if tool == "Grep":
        glob = tool_input.get("glob")
        if isinstance(glob, str) and re.search(r"(^|[/*{,])\.env(?![\w.]*\.(example|sample|template))|\.dev\.vars|\.pem\b|id_rsa|id_ed25519", glob):
            dec = dec.worse(_d(DENY, "secret-file", f"Grep over secret files ({glob})"))
    for raw in paths:
        p, _ = resolve(raw, ctx.cwd, ctx.home)
        if p is None:
            continue
        s = str(p)
        if is_secret_path(s) or is_secret_path(raw) or s in ctx.secret_extra:
            dec = dec.worse(_d(DENY, "secret-file", f"{tool} on a secret file ({raw}) is not allowed (CLAUDE.md rule 5)"))
            continue
        if tool in WRITE_TOOLS:
            dec = dec.worse(write_decision(p, ctx, tool))
        rel = _relpath(p, ctx.root)
        dec = dec.worse(_learned(rel if rel is not None else s, tool, ctx))
    return dec


def classify_mcp(tool_name: str, tool_input: Dict, ctx: Ctx) -> Decision:
    name = tool_name.split("__")[-1]
    words = {w for w in re.split(r"[_\-.\s]+|(?<=[a-z])(?=[A-Z])", name.lower()) if w}
    hit = sorted(words & _MCP_WRITE_WORDS)
    if hit:
        return _d(ASK, "mcp-write", f"external action via MCP ({tool_name}: {hit[0]}); confirm before it changes anything outside this machine")
    return Decision()


def classify_web(tool_name: str, tool_input: Dict) -> Decision:
    try:
        from secret_patterns import find_secrets
    except Exception:  # pragma: no cover
        return Decision()
    text = " ".join(str(tool_input.get(k, "")) for k in ("url", "query", "prompt"))
    hits = [f for f in find_secrets(text) if not f.rule.startswith("assigned-secret")]
    if hits:
        return _d(DENY, "exfiltration", f"{tool_name} input contains a secret-like value ({hits[0].rule})")
    return Decision()
