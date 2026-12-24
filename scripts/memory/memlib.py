"""Agent OS core library: paths, config, JSONL store, runs, tree fingerprints,
HMAC signing, failure signatures, mistakes and approvals.

Stdlib only, Python 3.9+. Imported by scripts/memory/*.py, scripts/security/hook.py
and bot-adapter/runner.py. Nothing here talks to the network.

Test isolation: AGENT_OS_MEMORY_DIR, AGENT_OS_CONFIG, AGENT_OS_LEARNED_RULES and
AGENT_OS_KEY_FILE redirect state so self-tests never touch the real memory.
"""
from __future__ import annotations

import contextlib
import datetime as dt
import fcntl
import hashlib
import hmac
import json
import os
import re
import secrets as _secrets
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Any, Callable, Dict, Iterable, Iterator, List, Optional, Tuple

ROOT = Path(__file__).resolve().parents[2]
SECURITY_DIR = ROOT / "scripts" / "security"
MEM = Path(os.environ["AGENT_OS_MEMORY_DIR"]).resolve() if os.environ.get("AGENT_OS_MEMORY_DIR") else ROOT / ".agent-memory"
CONFIG_FILE = Path(os.environ["AGENT_OS_CONFIG"]) if os.environ.get("AGENT_OS_CONFIG") else ROOT / ".claude" / "agent-os.json"
LEARNED_RULES_MD = (Path(os.environ["AGENT_OS_LEARNED_RULES"]) if os.environ.get("AGENT_OS_LEARNED_RULES")
                    else ROOT / ".claude" / "rules" / "learned-guardrails.md")

EPISODES = MEM / "episodes.jsonl"
MISTAKES = MEM / "mistakes.jsonl"
REWARDS = MEM / "reward_log.jsonl"
TOOL_EVENTS = MEM / "tool_events.jsonl"
ATTESTATIONS = MEM / "attestations.jsonl"
GUARDRAILS = MEM / "guardrails.json"
APPROVALS = MEM / "approvals"
RUNS = MEM / "runs"
ACTIVE_FILE = RUNS / "ACTIVE"
KNOWLEDGE = MEM / "knowledge"
PLAYBOOKS = MEM / "playbooks"
VIEWS = MEM / "views"
ARCHIVE = MEM / "archive"
GATES = MEM / "gates"
DEBUG = MEM / "debug"
LOCKS = MEM / "locks"

if str(SECURITY_DIR) not in sys.path:
    sys.path.insert(0, str(SECURITY_DIR))
from secret_patterns import redact  # noqa: E402  (shared redaction)

DEFAULT_CONFIG: Dict[str, Any] = {
    "base_ref": "origin/main",
    "plan_gate": {"mode": "enforce", "production_paths": [], "min_acceptance_criteria": 1},
    "ship_gate": {"mode": "enforce", "require": ["verify", "security"], "require_verify_profile": "quick"},
    "fingerprint_exclude": [".agent-memory"],
    "verify": {"areas": []},
    "security": {"checks": [], "require_auditor_verdict_for_risk": ["med", "high"], "secret_scan_ignore": []},
    "retry": {"max_per_signature": 3},
    "reward": {
        "weights": {"task_success": 2.0, "first_pass_verification": 1.0, "security_clean": 1.0,
                    "human_intervention": -0.5, "retry": -0.25},
        "free_retries": 1,
    },
    "memory": {"digest_max_lines": 40, "episodes_keep": 300, "tool_events_keep_days": 30, "promote_recurrence": 2,
               "rewards_keep": 500, "mistakes_stale_days": 180},
    "guard": {
        "regenerable_dirs": ["node_modules", "dist", "build", ".venv", "__pycache__"],
        "protected_ask": [], "protected_deny": [], "role_write_scopes": {},
        "approval_ttl_minutes": 30, "extra_ask_patterns": [], "extra_deny_patterns": [],
    },
}

_CONFIG_CACHE: Optional[Dict[str, Any]] = None
SEVERITY_RANK = {"low": 0, "med": 1, "high": 2}


# ---------------------------------------------------------------- basics
def now() -> dt.datetime:
    return dt.datetime.now(dt.timezone.utc)


def now_iso() -> str:
    return now().strftime("%Y-%m-%dT%H:%M:%SZ")


def parse_iso(value: str) -> Optional[dt.datetime]:
    try:
        return dt.datetime.strptime(value, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=dt.timezone.utc)
    except (TypeError, ValueError):
        return None


def sha(text: str, n: int = 12) -> str:
    return hashlib.sha256(text.encode("utf-8", "replace")).hexdigest()[:n]


def slugify(text: str, max_len: int = 40) -> str:
    s = re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")
    return (s[:max_len].rstrip("-")) or "task"


def _deep_merge(base: Dict[str, Any], override: Dict[str, Any]) -> Dict[str, Any]:
    out = dict(base)
    for k, v in override.items():
        if isinstance(v, dict) and isinstance(out.get(k), dict):
            out[k] = _deep_merge(out[k], v)
        else:
            out[k] = v
    return out


def load_config(refresh: bool = False) -> Dict[str, Any]:
    global _CONFIG_CACHE
    if _CONFIG_CACHE is None or refresh:
        data: Dict[str, Any] = {}
        if CONFIG_FILE.exists():
            data = json.loads(CONFIG_FILE.read_text(encoding="utf-8"))
        _CONFIG_CACHE = _deep_merge(DEFAULT_CONFIG, data)
    return _CONFIG_CACHE


def rel(path: str) -> str:
    """Repository-relative POSIX path ('' when outside the repository)."""
    p = Path(path).expanduser()
    if not p.is_absolute():
        p = ROOT / p
    try:
        return Path(os.path.realpath(str(p))).relative_to(Path(os.path.realpath(str(ROOT)))).as_posix()
    except ValueError:
        return ""


def path_matches(relpath: str, patterns: Iterable[str]) -> bool:
    """Prefix match for entries ending in '/', glob match when '*' present, else exact or directory prefix."""
    import fnmatch
    for pat in patterns:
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


# ---------------------------------------------------------------- locking + JSONL store
@contextlib.contextmanager
def file_lock(name: str = "memory", timeout: float = 10.0) -> Iterator[None]:
    """Exclusive advisory lock for read-modify-write cycles on memory files."""
    LOCKS.mkdir(parents=True, exist_ok=True)
    fh = open(LOCKS / f"{name}.lock", "a+")
    deadline = time.time() + timeout
    while True:
        try:
            fcntl.flock(fh.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
            break
        except BlockingIOError:
            if time.time() > deadline:
                fh.close()
                raise TimeoutError(f"lock {name} busy")
            time.sleep(0.05)
    try:
        yield
    finally:
        fcntl.flock(fh.fileno(), fcntl.LOCK_UN)
        fh.close()


def append_jsonl(path: Path, record: Dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    line = json.dumps(record, ensure_ascii=False, separators=(",", ":")) + "\n"
    with open(path, "a", encoding="utf-8") as fh:
        fcntl.flock(fh.fileno(), fcntl.LOCK_EX)
        try:
            fh.write(line)
            fh.flush()
        finally:
            fcntl.flock(fh.fileno(), fcntl.LOCK_UN)


def _parse_lines(lines: Iterable[str]) -> List[Dict[str, Any]]:
    out = []
    for ln in lines:
        ln = ln.strip()
        if not ln:
            continue
        try:
            obj = json.loads(ln)
        except json.JSONDecodeError:
            continue
        if isinstance(obj, dict):
            out.append(obj)
    return out


def read_jsonl(path: Path, tail: Optional[int] = None) -> List[Dict[str, Any]]:
    if not path.exists():
        return []
    with open(path, "r", encoding="utf-8", errors="replace") as fh:
        lines = fh.readlines()
    return _parse_lines(lines[-tail:] if tail else lines)


def read_jsonl_tail(path: Path, max_bytes: int = 512 * 1024) -> List[Dict[str, Any]]:
    """Records from the last max_bytes of a JSONL file (cheap on large logs)."""
    if not path.exists():
        return []
    size = path.stat().st_size
    with open(path, "rb") as fh:
        if size > max_bytes:
            fh.seek(size - max_bytes)
            fh.readline()
        data = fh.read().decode("utf-8", "replace")
    return _parse_lines(data.splitlines())


def rewrite_jsonl(path: Path, records: Iterable[Dict[str, Any]]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=str(path.parent), prefix=path.name, suffix=".tmp")
    with os.fdopen(fd, "w", encoding="utf-8") as out:
        for r in records:
            out.write(json.dumps(r, ensure_ascii=False, separators=(",", ":")) + "\n")
    os.replace(tmp, path)


def write_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=str(path.parent), prefix=path.name, suffix=".tmp")
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        json.dump(data, fh, ensure_ascii=False, indent=2)
        fh.write("\n")
    os.replace(tmp, path)


def write_text(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=str(path.parent), prefix=path.name, suffix=".tmp")
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        fh.write(text)
    os.replace(tmp, path)


def read_json(path: Path, default: Any = None) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return default


# ---------------------------------------------------------------- layout
LEARNED_HEADER = """# Learned guardrails

Rules drafted from repeated or high-severity mistakes by `python3 scripts/memory/mem.py promote`.
Every session reads them as guidance. A deterministic block listed here stays advisory until the
user activates it with `python3 scripts/memory/mem.py guardrail approve <id>`.

<!-- agent-os:learned:start -->
<!-- agent-os:learned:end -->
"""


def ensure_layout() -> None:
    for d in (MEM, RUNS, KNOWLEDGE, PLAYBOOKS, VIEWS, ARCHIVE, APPROVALS, GATES, LOCKS):
        d.mkdir(parents=True, exist_ok=True)
    if not GUARDRAILS.exists():
        write_json(GUARDRAILS, {"version": 1, "guardrails": []})
    if not LEARNED_RULES_MD.exists():
        write_text(LEARNED_RULES_MD, LEARNED_HEADER)


# ---------------------------------------------------------------- runs
def new_run_id(title: str) -> str:
    return now().strftime("%Y%m%d-%H%M%S") + "-" + slugify(title, 32)


def run_dir(run_id: str) -> Path:
    if not re.fullmatch(r"[A-Za-z0-9._-]+", run_id or "") or run_id in (".", ".."):
        raise ValueError(f"invalid run id: {run_id!r}")
    return RUNS / run_id


def active_run_id() -> Optional[str]:
    try:
        rid = ACTIVE_FILE.read_text(encoding="utf-8").strip()
    except OSError:
        return None
    if rid and re.fullmatch(r"[A-Za-z0-9._-]+", rid) and (RUNS / rid / "run.json").exists():
        return rid
    return None


def set_active_run(run_id: Optional[str]) -> None:
    RUNS.mkdir(parents=True, exist_ok=True)
    if run_id:
        write_text(ACTIVE_FILE, run_id + "\n")
    elif ACTIVE_FILE.exists():
        ACTIVE_FILE.unlink()


def load_run(run_id: str) -> Dict[str, Any]:
    return read_json(run_dir(run_id) / "run.json", {}) or {}


def save_run(run_id: str, data: Dict[str, Any]) -> None:
    data["updated"] = now_iso()
    write_json(run_dir(run_id) / "run.json", data)


_CRITERION = re.compile(r"^\s*[-*]\s+\[( |x|X)\]\s+(?P<text>\S.*)$")


def plan_criteria(run_id: str) -> List[str]:
    """Filled-in checklist items of a run's plan.md (template placeholders excluded)."""
    plan = run_dir(run_id) / "plan.md"
    if not plan.exists():
        return []
    out = []
    for line in plan.read_text(encoding="utf-8", errors="replace").splitlines():
        m = _CRITERION.match(line)
        if not m:
            continue
        text = m.group("text").strip()
        if re.fullmatch(r"<[^>]*>", text) or len(text) < 4:
            continue
        out.append(text)
    return out


def plan_files(run_id: str) -> List[str]:
    """Paths the run's plan lets the builder change."""
    plan = run_dir(run_id) / "plan.md"
    return files_in_plan(plan.read_text(encoding="utf-8", errors="replace")) if plan.exists() else []


def files_in_plan(text: str) -> List[str]:
    """Paths in the Touchpoints section plus every task's 'Files:' line. An entry ending in '/' covers the
    directory; '*' works as a glob."""
    out: List[str] = []
    section = ""
    for line in text.splitlines():
        if line.startswith("#"):
            section = line.lstrip("# ").strip().lower()
            continue
        if not (section.startswith("touchpoints") or re.match(r"\s*[-*]\s*Files\s*:", line)):
            continue
        for tok in re.findall(r"[\w.@*-]+(?:/[\w.@*-]+)*/?", line):
            tok = tok[2:] if tok.startswith("./") else tok
            if ("/" in tok or re.search(r"\w\.\w+$", tok)) and tok.strip("*./") and tok not in out:
                out.append(tok)
    return out


# ---------------------------------------------------------------- handoffs between role agents
ROLES = ("orchestrator", "planner", "builder", "verifier", "security-auditor", "shipper", "learner")
HANDOFF_STATUS = ("pass", "fail", "blocked", "needs_input")
HANDOFF_FIELDS = {"agent": str, "run_id": str, "status": str, "summary": str, "artifacts": list, "evidence": list,
                  "failure_signatures": list, "next": str}
_HANDOFF_BLOCK = re.compile(r"```json[ \t]*\n(.*?)\n[ \t]*```", re.S | re.I)


def parse_handoff(text: str, agent: str = "") -> Tuple[Optional[Dict[str, Any]], str]:
    """The handoff contract (CLAUDE.md): the last ```json block of a role agent's final message.
    Returns (handoff, "") or (None, what is wrong with it)."""
    blocks = _HANDOFF_BLOCK.findall(text or "")
    if not blocks:
        return None, "the message has no ```json handoff block"
    try:
        h = json.loads(blocks[-1])
    except json.JSONDecodeError as exc:
        return None, f"the handoff block is not valid JSON ({exc.msg}, line {exc.lineno})"
    if not isinstance(h, dict):
        return None, "the handoff block is not a JSON object"
    for key, typ in HANDOFF_FIELDS.items():
        if key not in h:
            return None, f"the handoff has no {key!r}"
        if h[key] is None and key in ("run_id", "next"):
            h[key] = ""
        if not isinstance(h[key], typ):
            return None, f"handoff field {key!r} must be a {'list' if typ is list else 'string'}"
    if h["status"] not in HANDOFF_STATUS:
        return None, f"handoff status {h['status']!r} is not one of {', '.join(HANDOFF_STATUS)}"
    if agent and h["agent"] != agent:
        return None, f"handoff agent is {h['agent']!r}, expected {agent!r}"
    return h, ""


def strip_handoff(text: str) -> str:
    """The message without its trailing handoff block (for people reading a chat)."""
    last = None
    for last in _HANDOFF_BLOCK.finditer(text or ""):
        pass
    return (text[:last.start()] + text[last.end():]).strip() if last else text


def record_handoff(handoff: Dict[str, Any], session_id: str = "") -> Optional[str]:
    """Append a valid handoff to its run (runs/<id>/handoffs.jsonl); returns the run id, or None without a run."""
    rid = handoff.get("run_id") or ""
    if not (re.fullmatch(r"[A-Za-z0-9._-]+", rid) and (RUNS / rid / "run.json").exists()):
        rid = active_run_id() or ""
    if not rid:
        return None
    clean = json.loads(redact(json.dumps(handoff, ensure_ascii=False)))
    append_jsonl(run_dir(rid) / "handoffs.jsonl", dict(clean, ts=now_iso(), run_id=rid, session_id=session_id))
    return rid


# ---------------------------------------------------------------- git + fingerprints
def git(*args: str, env: Optional[Dict[str, str]] = None, check: bool = True, timeout: int = 60) -> str:
    full_env = dict(os.environ)
    if env:
        full_env.update(env)
    proc = subprocess.run(["git", *args], cwd=str(ROOT), env=full_env, capture_output=True,
                          text=True, timeout=timeout)
    if check and proc.returncode != 0:
        raise RuntimeError(f"git {' '.join(args)} failed: {proc.stderr.strip()[:300]}")
    return proc.stdout.strip()


def _excludes() -> List[str]:
    return [e.rstrip("/") for e in load_config().get("fingerprint_exclude", []) if e]


def tree_fingerprint(source: str = "worktree") -> Optional[str]:
    """Content-addressed tree id of the working tree (source='worktree') or of a ref.

    Built in a throwaway index, so the real index is untouched; Agent OS
    bookkeeping paths are excluded so they never change the fingerprint.
    """
    if not (ROOT / ".git").exists():
        return None
    fd, tmp_index = tempfile.mkstemp(prefix="agentos-index-")
    os.close(fd)
    env = {"GIT_INDEX_FILE": tmp_index}
    excl = _excludes()
    try:
        if source == "worktree":
            real_index = ROOT / ".git" / "index"
            if real_index.exists():
                shutil.copyfile(real_index, tmp_index)
            else:
                os.unlink(tmp_index)
            # No ':(exclude)' pathspecs here: git exits 1 when one names a git-ignored path
            # (e.g. .wrangler). Excluded paths are dropped from the throwaway index below.
            git("add", "-A", "--", ".", env=env, timeout=120)
        else:
            os.unlink(tmp_index)
            git("read-tree", source, env=env)
        if excl:
            git("rm", "-r", "--cached", "-q", "--ignore-unmatch", "--", *excl, env=env)
        return git("write-tree", env=env)
    except (RuntimeError, subprocess.TimeoutExpired, OSError):
        return None
    finally:
        try:
            os.unlink(tmp_index)
        except OSError:
            pass


def merge_base(base_ref: Optional[str] = None) -> Optional[str]:
    base_ref = base_ref or load_config().get("base_ref") or "origin/main"
    for ref in (base_ref, "main"):
        try:
            return git("merge-base", "HEAD", ref)
        except RuntimeError:
            continue
    return None


def changed_files(base: Optional[str]) -> List[str]:
    """Files changed against base (committed, staged, unstaged) plus untracked, minus excluded paths."""
    files = set()
    if base:
        out = git("diff", "--name-only", base, check=False)
        files.update(x for x in out.splitlines() if x)
    out = git("ls-files", "--others", "--exclude-standard", check=False)
    files.update(x for x in out.splitlines() if x)
    excl = _excludes()
    return sorted(f for f in files if not path_matches(f, excl))


# ---------------------------------------------------------------- signing
def key_file() -> Path:
    env = os.environ.get("AGENT_OS_KEY_FILE")
    if env:
        return Path(env).expanduser()
    return Path.home() / ".config" / "agent-os" / (sha(str(ROOT), 16) + ".key")


def _key() -> bytes:
    kf = key_file()
    if not kf.exists():
        kf.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        try:
            fd = os.open(str(kf), os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(fd, "w") as fh:
                fh.write(_secrets.token_hex(32))
        except FileExistsError:
            pass
    for _ in range(20):
        data = kf.read_text().strip()
        if data:
            return data.encode()
        time.sleep(0.02)
    raise RuntimeError("Agent OS key file is empty")


def _canonical(record: Dict[str, Any]) -> bytes:
    body = {k: v for k, v in record.items() if k != "sig"}
    return json.dumps(body, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()


def sign(record: Dict[str, Any]) -> Dict[str, Any]:
    record = dict(record)
    record["sig"] = hmac.new(_key(), _canonical(record), hashlib.sha256).hexdigest()
    return record


def verify_sig(record: Dict[str, Any]) -> bool:
    sig = record.get("sig")
    if not isinstance(sig, str):
        return False
    expected = hmac.new(_key(), _canonical(record), hashlib.sha256).hexdigest()
    return hmac.compare_digest(sig, expected)


def sig_ok(record: Dict[str, Any]) -> bool:
    """verify_sig for reports and rewards. The bot tiers' sandbox may not read the signing key; a record then counts
    as logged. Gates and approvals run in the hook, outside the sandbox, and always use verify_sig."""
    try:
        return verify_sig(record)
    except OSError:
        return True


# ---------------------------------------------------------------- attestations
def gate_status(tree: Optional[str], valid: Callable[[Dict[str, Any]], bool] = verify_sig) -> Dict[str, Optional[Dict[str, Any]]]:
    """Latest valid (signed) attestation per gate for this exact tree."""
    gates: Dict[str, Optional[Dict[str, Any]]] = {g: None for g in ("verify", "security")}
    if not tree:
        return gates
    for rec in read_jsonl(ATTESTATIONS):
        g = rec.get("gate")
        if g in gates and rec.get("tree") == tree and valid(rec):
            gates[g] = rec
    return gates


# ---------------------------------------------------------------- failure signatures
_NOISE = [
    (re.compile(r"0x[0-9a-fA-F]+"), "<hex>"),
    (re.compile(r"\b[0-9a-f]{7,40}\b"), "<sha>"),
    (re.compile(r"(/[^\s:'\"]+)+"), "<path>"),
    (re.compile(r"\d+(\.\d+)?"), "<n>"),
    (re.compile(r"\s+"), " "),
]


def normalize_command(cmd: str) -> str:
    return re.sub(r"\s+", " ", (cmd or "").strip())


def cmd_hash(cmd: str) -> str:
    return sha(normalize_command(cmd), 16)


def error_class(text: str) -> str:
    """Stable class for an error: the last meaningful line with numbers, hashes and paths masked."""
    lines = [ln.strip() for ln in (text or "").splitlines() if ln.strip()]
    pick = ""
    for ln in reversed(lines[-40:]):
        if re.search(r"(error|exception|failed|failure|not found|denied|traceback|fatal|refused|timed out|E\d{3,})", ln, re.I):
            pick = ln
            break
    if not pick and lines:
        pick = lines[-1]
    for rx, rep in _NOISE:
        pick = rx.sub(rep, pick)
    return pick.lower()[:160]


def failure_signature(tool: str, target: str, error_text: str) -> str:
    return f"{tool}:{sha(normalize_command(target), 10)}:{sha(error_class(error_text), 8)}"


def recent_command_runs(session_id: str, chash: str, window: int = 3) -> List[Dict[str, Any]]:
    """Last `window` executions of one command in one session (newest last)."""
    events = [e for e in read_jsonl_tail(TOOL_EVENTS)
              if e.get("session_id") == session_id and e.get("cmd_hash") == chash
              and e.get("event") in ("tool_ok", "tool_failure")]
    return events[-window:]


def log_event(event: str, **fields: Any) -> None:
    rec: Dict[str, Any] = {"ts": now_iso(), "event": event}
    for k, v in fields.items():
        if isinstance(v, str):
            v = redact(v)[:2000]
        rec[k] = v
    try:
        append_jsonl(TOOL_EVENTS, rec)
    except OSError:
        pass


# ---------------------------------------------------------------- mistakes
def log_mistake(signature: str, root_cause: str, missed_signal: str, corrective_action: str,
                severity: str = "med", run_id: Optional[str] = None, source: str = "agent",
                guard: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """Insert or update a mistake by signature; recurrence_count counts occurrences."""
    severity = severity if severity in SEVERITY_RANK else "med"
    run_id = run_id or active_run_id()
    with file_lock("mistakes"):
        recs = read_jsonl(MISTAKES)
        for r in recs:
            if r.get("error_signature") == signature:
                for k in ("dismissed", "dismissed_at"):  # it happened again, so it counts again
                    r.pop(k, None)
                r["recurrence_count"] = int(r.get("recurrence_count", 1)) + 1
                r["last_seen"] = now_iso()
                for k, v in (("root_cause", root_cause), ("missed_signal", missed_signal),
                             ("corrective_action", corrective_action)):
                    if v:
                        r[k] = redact(v)[:600]
                if SEVERITY_RANK[severity] > SEVERITY_RANK.get(r.get("severity", "low"), 0):
                    r["severity"] = severity
                if run_id and run_id not in r.setdefault("run_ids", []):
                    r["run_ids"] = (r["run_ids"] + [run_id])[-20:]
                if guard:
                    r["guard"] = guard
                rewrite_jsonl(MISTAKES, recs)
                return r
        rec = {
            "id": "M-" + sha(signature, 6), "error_signature": signature[:200],
            "root_cause": redact(root_cause)[:600], "missed_signal": redact(missed_signal)[:600],
            "corrective_action": redact(corrective_action)[:600], "severity": severity,
            "recurrence_count": 1, "first_seen": now_iso(), "last_seen": now_iso(),
            "run_ids": [run_id] if run_id else [], "source": source, "guard": guard or None, "promoted": False,
        }
        recs.append(rec)
        rewrite_jsonl(MISTAKES, recs)
        return rec


# ---------------------------------------------------------------- approvals (bot mode)
def action_hash(tool: str, target: str) -> str:
    return sha(tool + "\x00" + normalize_command(target), 16)


def request_approval(*, session_id: str, tool: str, target: str, reason: str, rule: str) -> Dict[str, Any]:
    ah = action_hash(tool, target)
    with file_lock("approvals"):
        for rec in read_jsonl(APPROVALS / "pending.jsonl"):
            if rec.get("action_hash") == ah and rec.get("session_id") == session_id and rec.get("status") == "pending":
                return rec
        rec = {
            "id": "A-" + sha(ah + session_id + now_iso() + _secrets.token_hex(4), 6), "ts": now_iso(),
            "status": "pending", "session_id": session_id, "run_id": active_run_id(), "tool": tool,
            "action": redact(normalize_command(target))[:500], "action_hash": ah, "reason": redact(reason)[:500],
            "rule": rule,
        }
        append_jsonl(APPROVALS / "pending.jsonl", rec)
        return rec


def consume_grant(session_id: str, tool: str, target: str) -> Optional[Dict[str, Any]]:
    """Use (once) a signed, unexpired grant for this exact action in this session."""
    ah = action_hash(tool, target)
    with file_lock("approvals"):
        used = {r.get("id") for r in read_jsonl(APPROVALS / "used.jsonl")}
        for g in reversed(read_jsonl(APPROVALS / "granted.jsonl")):
            if g.get("action_hash") != ah or g.get("id") in used or g.get("decision") != "approve":
                continue
            if g.get("session_id") != session_id:
                continue
            exp = parse_iso(g.get("expires_at", ""))
            if not exp or exp < now() or not verify_sig(g):
                continue
            append_jsonl(APPROVALS / "used.jsonl", {"id": g["id"], "ts": now_iso(), "session_id": session_id})
            return g
    return None
