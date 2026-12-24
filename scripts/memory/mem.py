#!/usr/bin/env python3
"""Agent OS memory CLI.

Runs and plans      run start|status|phase|task|verdict|close|list|use, retry
Episodic memory     episode log, recall
Semantic memory     knowledge add|list|remove (deduplicated, pruned, never append-only)
Procedural memory   playbook add|list|show
Learning loop       mistake log|dismiss, reflect, promote, guardrail list|approve|disable|set-mode
Maintenance         prune [--dry-run] (also: scripts/memory/memory-prune), report, digest, init

Examples
  python3 scripts/memory/mem.py run start "Fix STT timeout" --risk med --criteria "pytest tests/test_stt.py passes"
  python3 scripts/memory/mem.py recall "wrangler deploy"
  python3 scripts/memory/mem.py mistake log --signature "verify:pytest:missing-env" --root-cause "..." \
      --missed-signal "..." --corrective-action "..." --severity med
  python3 scripts/memory/mem.py report
"""
from __future__ import annotations

import argparse
import datetime as dt
import getpass
import json
import math
import os
import re
import sys
from collections import Counter
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

sys.path.insert(0, str(Path(__file__).resolve().parent))
import memlib as M  # noqa: E402

PHASES = ["intake", "plan", "implement", "verify", "security", "ship", "reflect", "blocked", "closed"]
OUTCOMES = ["success", "partial", "failed", "abandoned"]
GUARD_TOOLS = ["Bash", "Read", "Edit", "Write", "NotebookEdit", "Grep", "Glob", "*"]
STOP = set("the a an and or of to in on for with is are be this that it as at by from into via not no use run".split())
MANAGED_START, MANAGED_END = "<!-- agent-os:learned:start -->", "<!-- agent-os:learned:end -->"
SAFE_SAMPLES = ["ls", "git status", "git diff", "python3 scripts/memory/mem.py report", "cd backend && .venv/bin/pytest -q",
                "npm run typecheck", "cat README.md"]


def die(msg: str, code: int = 2) -> int:
    print(f"error: {msg}", file=sys.stderr)
    return code


def _today() -> str:
    return dt.date.today().isoformat()


def _need_run(rid: Optional[str]) -> str:
    rid = rid or M.active_run_id()
    if not rid:
        raise SystemExit(die("no active run (start one with: mem.py run start \"<title>\")"))
    if not (M.run_dir(rid) / "run.json").exists():
        raise SystemExit(die(f"unknown run {rid}"))
    return rid


# ================================================================== runs
def render_plan(rid: str, title: str, risk: str, criteria: List[str], commits: bool) -> str:
    crit = "\n".join(f"  - [ ] {c}" for c in criteria) if criteria else "  - [ ] <observable, testable condition>"
    return f"""# {title}
Run: {rid} · Risk: {risk} · Commits authorized: {"yes" if commits else "no"}

## Goal
{title}

## Context and constraints
<facts with file:line evidence>

## Design
<architecture: components, interfaces and data flow; each decision with its reason>

## Touchpoints
<files to create or modify; tests to add>

## Edge cases and failure modes
<at least 3 when risk is med or high>

## Tasks
### T1: {title}
- Owner: builder · Depends on: none · Size: S
- Files: <paths>
- Acceptance criteria:
{crit}
- Verify: `python3 scripts/memory/gate.py verify` → PASS

## Out of scope
## Risks and rollback
## Open questions
"""


def cmd_run_start(a: argparse.Namespace) -> int:
    M.ensure_layout()
    rid = M.new_run_id(a.title)
    d = M.run_dir(rid)
    d.mkdir(parents=True, exist_ok=False)
    prev = M.active_run_id()
    run = {"id": rid, "title": a.title, "risk": a.risk, "status": "open", "phase": "plan", "created": M.now_iso(),
           "commits_authorized": bool(a.commits_authorized), "tasks": {}, "verdicts": {}, "retries": {},
           "phase_log": [{"phase": "plan", "ts": M.now_iso()}], "previous_active": prev}
    M.save_run(rid, run)
    M.write_text(d / "plan.md", render_plan(rid, a.title, a.risk, a.criteria or [], a.commits_authorized))
    M.set_active_run(rid)
    n = len(M.plan_criteria(rid))
    print(f"run {rid} started (risk {a.risk}); plan: {M.rel(str(d / 'plan.md'))}")
    print(f"acceptance criteria filled: {n}" + ("" if n else " -> fill at least one '- [ ]' criterion before editing production code"))
    if prev:
        print(f"note: run {prev} was active; switch back with: mem.py run use {prev}")
    return 0


def cmd_run_status(a: argparse.Namespace) -> int:
    rid = a.run or M.active_run_id()
    if not rid:
        print("no active run")
        return 0
    run = M.load_run(rid)
    info = {"id": rid, "title": run.get("title"), "risk": run.get("risk"), "status": run.get("status"),
            "phase": run.get("phase"), "criteria": M.plan_criteria(rid), "tasks": run.get("tasks", {}),
            "verdicts": run.get("verdicts", {}), "gates": run.get("gates", {}), "retries": run.get("retries", {}),
            "commits_authorized": run.get("commits_authorized")}
    if a.json:
        print(json.dumps(info, indent=2))
        return 0
    print(f"{rid}: {info['title']}\n  risk {info['risk']} · phase {info['phase']} · status {info['status']} · "
          f"commits authorized: {'yes' if info['commits_authorized'] else 'no'}")
    print(f"  criteria ({len(info['criteria'])}): " + "; ".join(info["criteria"][:6]))
    for k, v in info["tasks"].items():
        print(f"  task {k}: {v.get('status')}" + (f" ({v.get('note')})" if v.get("note") else ""))
    for k, v in info["gates"].items():
        print(f"  gate {k}: {v.get('status')} tree {str(v.get('tree'))[:10]}")
    for k, v in info["verdicts"].items():
        print(f"  verdict {k}: {v.get('status')} findings={v.get('findings')} high={v.get('high')}")
    if info["retries"]:
        print("  retries: " + ", ".join(f"{k}×{v}" for k, v in info["retries"].items()))
    return 0


def cmd_run_phase(a: argparse.Namespace) -> int:
    rid = _need_run(a.run)
    run = M.load_run(rid)
    run["phase"] = a.phase
    run.setdefault("phase_log", []).append({"phase": a.phase, "ts": M.now_iso(), "note": a.note or ""})
    M.save_run(rid, run)
    print(f"{rid}: phase -> {a.phase}")
    return 0


def cmd_run_task(a: argparse.Namespace) -> int:
    rid = _need_run(a.run)
    run = M.load_run(rid)
    run.setdefault("tasks", {})[a.task] = {"status": a.status, "note": a.note or "", "ts": M.now_iso()}
    M.save_run(rid, run)
    print(f"{rid}: {a.task} -> {a.status}")
    return 0


def cmd_run_verdict(a: argparse.Namespace) -> int:
    rid = _need_run(a.run)
    if a.high > a.findings or min(a.high, a.findings) < 0:
        return die("--findings counts every open finding, so it cannot be lower than --high")
    if a.status == "pass" and a.high:
        return die(f"{a.high} open CRITICAL or HIGH finding(s) cannot be a pass; record --status fail")
    run = M.load_run(rid)
    tree = M.tree_fingerprint("worktree")
    run.setdefault("verdicts", {})[a.gate] = {"status": a.status, "findings": a.findings, "high": a.high,
                                               "note": a.note or "", "tree": tree, "ts": M.now_iso()}
    M.save_run(rid, run)
    print(f"{rid}: {a.gate} verdict {a.status} (findings {a.findings}, high {a.high}) for tree {(tree or '?')[:10]}")
    return 0


def cmd_run_note(a: argparse.Namespace) -> int:
    """Lessons and proposed rule, hook or test changes, collected in the run's reflection.json."""
    from secret_patterns import find_secrets
    if not (a.lesson or a.proposal):
        return die("give at least one --lesson or --proposal")
    if find_secrets("\n".join((a.lesson or []) + (a.proposal or []))):
        return die("the note looks like it contains a secret; describe it, never include the value")
    rid = _need_run(a.run)
    path = M.run_dir(rid) / "reflection.json"
    data = M.read_json(path, {}) or {"run_id": rid}
    for key, items in (("lessons", a.lesson), ("proposals", a.proposal)):
        have = data.setdefault(key, [])
        have += [t for t in (" ".join(i.split()) for i in items or []) if t and t not in have]
    M.write_json(path, data)
    print(f"{rid}: {len(data['lessons'])} lesson(s), {len(data['proposals'])} proposal(s) in {M.rel(str(path)) or path}")
    return 0


def _plan_goal(rid: str) -> str:
    plan = M.run_dir(rid) / "plan.md"
    text = plan.read_text(encoding="utf-8", errors="replace") if plan.exists() else ""
    m = re.search(r"^## Goal[^\n]*\n(.*?)(?=^## |\Z)", text, re.S | re.M)
    return M.redact(" ".join(m.group(1).split()))[:300] if m else ""


def _run_actions(rid: str, run: Dict[str, Any], extra: List[str]) -> List[str]:
    """What was done, oldest first: agent handoffs, tasks and gate results, then the caller's own notes."""
    acts = [(str(h.get("ts", "")), f"{h.get('agent')} {h.get('status')}: {h.get('summary')}")
            for h in M.read_jsonl(M.run_dir(rid) / "handoffs.jsonl")]
    acts += [(str(t.get("ts", "")), f"{tid} {t.get('status')}" + (f": {t['note']}" if t.get("note") else ""))
             for tid, t in (run.get("tasks") or {}).items()]
    acts += [(str(r.get("ts", "")), f"{r.get('gate')} gate {r.get('status')}")
             for r in M.read_jsonl(M.ATTESTATIONS) if r.get("run_id") == rid and M.sig_ok(r)]
    texts = [t for _ts, t in sorted(acts, key=lambda x: x[0])] + list(extra)
    return [M.redact(" ".join(t.split()))[:200] for t in texts][-20:]


def _session_usage(rid: str, run: Dict[str, Any]) -> Tuple[Dict[str, int], Optional[Dict[str, int]]]:
    """Tool calls and tokens since the run started, counted from Claude Code's own transcripts (subagents
    included). Only tool names and numbers are read out. Without a transcript the tool names come from the
    hook log and the tokens are None: unknown, not zero."""
    events = [e for e in M.read_jsonl(M.TOOL_EVENTS) if e.get("run_id") == rid]
    start = str(run.get("created", ""))[:19]
    base = Path(os.environ.get("CLAUDE_CONFIG_DIR") or Path.home() / ".claude") / "projects"
    usage: Dict[str, Dict[str, Any]] = {}
    calls: Dict[str, str] = {}
    for sid in sorted({str(e.get("session_id") or "") for e in events}):
        if not re.fullmatch(r"[A-Za-z0-9-]{8,64}", sid):
            continue
        for f in list(base.glob(f"*/{sid}.jsonl")) + list(base.glob(f"*/{sid}/subagents/**/*.jsonl")):
            try:
                with f.open(encoding="utf-8", errors="replace") as fh:
                    for line in fh:
                        if '"assistant"' not in line:
                            continue
                        try:
                            d = json.loads(line)
                        except json.JSONDecodeError:
                            continue
                        if d.get("type") != "assistant" or str(d.get("timestamp", ""))[:19] < start:
                            continue
                        msg = d.get("message") or {}
                        if isinstance(msg.get("usage"), dict):  # one response spans several lines with the same id
                            usage[str(msg.get("id") or d.get("uuid"))] = msg["usage"]
                        for b in msg.get("content") or []:
                            if isinstance(b, dict) and b.get("type") == "tool_use":
                                calls[str(b.get("id"))] = str(b.get("name"))
            except OSError:
                continue
    if not usage:
        return dict(Counter(str(e["tool"]) for e in events if e.get("tool"))), None

    def total(key: str) -> int:
        return sum(int(u.get(key) or 0) for u in usage.values())

    return dict(Counter(calls.values()).most_common()), {
        "input": total("input_tokens"), "output": total("output_tokens"),
        "cache_read": total("cache_read_input_tokens"), "cache_write": total("cache_creation_input_tokens")}


def cmd_run_close(a: argparse.Namespace) -> int:
    rid = _need_run(a.run)
    run = M.load_run(rid)
    final = [r for r in M.read_jsonl(M.REWARDS) if r.get("run_id") == rid and r.get("trigger", "run") == "run"]
    known = int(final[-1].get("human_interventions", 0)) if final else 0
    wanted = known if a.interventions is None else a.interventions
    scored_now = not final or final[-1].get("outcome") != a.outcome or wanted != known
    if scored_now:  # every finished run gets scored, also when nobody ran `reflect`
        final.append(evaluate(rid, a.outcome, wanted))
    run.update({"status": "closed", "phase": "closed", "outcome": a.outcome, "closed": M.now_iso()})
    M.save_run(rid, run)
    base = M.merge_base()
    m = _run_metrics(rid)
    tools, tokens = _session_usage(rid, run)
    M.append_jsonl(M.EPISODES, {
        "ts": M.now_iso(), "run_id": rid, "title": run.get("title"), "risk": run.get("risk"), "outcome": a.outcome,
        "summary": M.redact(a.summary or run.get("title", ""))[:800],
        "plan": {"goal": _plan_goal(rid), "criteria": M.plan_criteria(rid)[:12],
                 "tasks": {k: v.get("status") for k, v in (run.get("tasks") or {}).items()}},
        "actions": _run_actions(rid, run, a.action or []),
        "tools_used": tools,
        "cost": {"tokens": tokens, "retries": m["retries"], "tool_failures": m["tool_failures"], "verify_runs": m["verify_runs"]},
        "tags": a.tag or [], "reward": final[-1]["reward"],
        "files_changed": len(M.changed_files(base)) if base else None})
    if M.active_run_id() == rid:
        prev = run.get("previous_active")
        M.set_active_run(prev if prev and (M.RUNS / prev / "run.json").exists() and M.load_run(prev).get("status") == "open" else None)
    build_digest(write=True)
    print(f"{rid} closed ({a.outcome}); episode recorded; reward {final[-1]['reward']}"
          + (f" (scored now with {wanted} human interventions)" if scored_now else ""))
    return 0


def cmd_run_list(a: argparse.Namespace) -> int:
    active = M.active_run_id()
    rows = []
    for d in sorted(M.RUNS.glob("*/run.json")):
        r = M.read_json(d, {}) or {}
        rows.append(r)
    for r in rows[-a.limit:]:
        mark = "*" if r.get("id") == active else " "
        print(f"{mark} {r.get('id')}  {r.get('status'):6}  {r.get('phase', ''):9}  risk {r.get('risk')}  {r.get('title')}")
    if not rows:
        print("no runs yet")
    return 0


def cmd_run_use(a: argparse.Namespace) -> int:
    if not (M.run_dir(a.run_id) / "run.json").exists():
        return die(f"unknown run {a.run_id}")
    M.set_active_run(a.run_id)
    print(f"active run -> {a.run_id}")
    return 0


def cmd_retry(a: argparse.Namespace) -> int:
    maxn = int(M.load_config()["retry"].get("max_per_signature", 3))
    rid = M.active_run_id()
    if rid:
        run = M.load_run(rid)
        n = int(run.setdefault("retries", {}).get(a.signature, 0)) + 1
        run["retries"][a.signature] = n
        if n > maxn:  # the hook refuses new builder work until the phase moves on
            run["phase"] = "blocked"
            run.setdefault("phase_log", []).append({"phase": "blocked", "ts": M.now_iso(), "note": f"retry cap: {a.signature}"})
        M.save_run(rid, run)
    else:
        store = M.read_json(M.MEM / "retries.json", {}) or {}
        n = int(store.get(a.signature, 0)) + 1
        store[a.signature] = n
        M.write_json(M.MEM / "retries.json", store)
    M.log_event("retry", signature=a.signature, attempt=n, run_id=rid, note=a.note or "")
    if n > maxn:
        print(f"BLOCKED: {a.signature} has been attempted {n} times (max {maxn}). Stop and escalate with evidence.")
        return 3
    print(f"attempt {n}/{maxn} for {a.signature}")
    return 0


# ================================================================== episodes, mistakes, rewards
def cmd_episode_log(a: argparse.Namespace) -> int:
    M.append_jsonl(M.EPISODES, {"ts": M.now_iso(), "run_id": a.run or M.active_run_id(), "title": a.title,
                                "outcome": a.outcome, "summary": M.redact(a.summary or "")[:800], "tags": a.tag or []})
    print("episode recorded")
    return 0


def _validate_guard(pattern: str, example: Optional[str]) -> Optional[str]:
    if len(pattern) > 300:
        return "guard pattern longer than 300 characters"
    try:
        rx = re.compile(pattern)
    except re.error as exc:
        return f"guard pattern does not compile: {exc}"
    if rx.search(""):
        return "guard pattern matches the empty string (would block everything)"
    broad = [s for s in SAFE_SAMPLES if rx.search(s)]
    if broad:
        return f"guard pattern is too broad: it matches harmless commands like {broad[0]!r}"
    if example and not rx.search(example):
        return "guard pattern does not match its own example"
    return None


def cmd_mistake_log(a: argparse.Namespace) -> int:
    guard = None
    if a.guard_pattern:
        err = _validate_guard(a.guard_pattern, a.guard_example)
        if err:
            return die(err)
        guard = {"pattern": a.guard_pattern, "tool": a.guard_tool, "mode": a.guard_mode, "example": a.guard_example}
    rec = M.log_mistake(a.signature, a.root_cause, a.missed_signal, a.corrective_action, a.severity,
                        run_id=a.run, source="agent", guard=guard)
    print(f"mistake {rec['id']} {rec['error_signature']} seen {rec['recurrence_count']}x (severity {rec['severity']})")
    drafted = promote_due()
    _print_drafts(drafted)
    if rec.get("promoted") and not rec.get("guard") and rec["id"] not in {m["id"] for m in drafted}:
        print("  it came back although a rule exists: add a deterministic guard (--guard-pattern) or a test that catches it")
    return 0


def cmd_mistake_dismiss(a: argparse.Namespace) -> int:
    """Take back a mistake that was not one (for example a secret-scan false positive)."""
    with M.file_lock("mistakes"):
        recs = M.read_jsonl(M.MISTAKES)
        m = next((r for r in recs if r.get("id") == a.id), None)
        if m is None:
            return die(f"no mistake {a.id}")
        data = _guardrails()
        own = [g for g in data["guardrails"] if g.get("source_mistake") == a.id]
        if any(g.get("status") == "active" for g in own):
            return die(f"{a.id} has an active guard; only the user can turn it off: mem.py guardrail disable {own[0]['id']}")
        m.update(dismissed=M.redact(a.reason)[:300], dismissed_at=M.now_iso(), promoted=False, recurrence_count=0)
        data["guardrails"] = [g for g in data["guardrails"] if g not in own]
        M.rewrite_jsonl(M.MISTAKES, recs)
        M.write_json(M.GUARDRAILS, data)
    render_learned_rules()
    build_digest(write=True)
    print(f"mistake {a.id} dismissed: {a.reason}")
    return 0


def _mistakes() -> List[Dict[str, Any]]:
    """Mistakes that stand (not dismissed), most recurrent and most severe first."""
    return sorted((m for m in M.read_jsonl(M.MISTAKES) if not m.get("dismissed")),
                  key=lambda m: (-int(m.get("recurrence_count", 1)), -M.SEVERITY_RANK.get(m.get("severity"), 0)))


def _run_metrics(rid: Optional[str]) -> Dict[str, Any]:
    if not rid:
        return {"first_pass_verification": 0, "verify_runs": 0, "security_clean": 0, "retries": 0, "tool_failures": 0,
                "guard_denials": 0, "approvals_requested": 0, "top_failures": []}
    run = M.load_run(rid)
    atts = sorted((r for r in M.read_jsonl(M.ATTESTATIONS) if r.get("run_id") == rid and M.sig_ok(r)),
                  key=lambda r: r.get("ts", ""))
    ver = [r for r in atts if r.get("gate") == "verify"]
    sec = [r for r in atts if r.get("gate") == "security"]
    events = [e for e in M.read_jsonl(M.TOOL_EVENTS) if e.get("run_id") == rid]
    failures = [e for e in events if e.get("event") == "tool_failure"]
    repeat_failures = sum(1 for e in failures if int(e.get("count", 1)) > 1)
    explicit_retries = sum(int(v) for v in (run.get("retries") or {}).values())
    verdict = (run.get("verdicts") or {}).get("security") or {}
    return {
        "first_pass_verification": int(bool(ver) and ver[0].get("status") == "pass"),
        "verify_runs": len(ver),
        "security_clean": int(bool(sec) and sec[-1].get("status") == "pass" and int(verdict.get("high", 0) or 0) == 0),
        "retries": explicit_retries + repeat_failures,
        "tool_failures": len(failures),
        "guard_denials": sum(1 for e in events if e.get("event") == "guard_decision" and e.get("action") == "deny"),
        "approvals_requested": sum(1 for e in events if e.get("event") == "approval_requested"),
        "top_failures": Counter(e.get("signature") for e in failures).most_common(5),
    }


def evaluate(rid: Optional[str], outcome: str, interventions: int = 0, trigger: str = "run") -> Dict[str, Any]:
    """Append one structured evaluation to reward_log.jsonl. The three 0/1 scores earn reward; human corrections
    and retry loops cost it (retry_efficiency is 0 at best, negative when the run looped). trigger is "run" for a
    finished run and "<gate>-failed" when the hook saw a gate fail."""
    cfg = M.load_config()["reward"]
    w = cfg["weights"]
    m = _run_metrics(rid)
    scores = {"task_success": int(outcome == "success"), "first_pass_verification": m["first_pass_verification"],
              "security_clean": m["security_clean"]}
    human = round(w["human_intervention"] * interventions, 3) + 0.0  # + 0.0 turns -0.0 into 0.0
    loops = round(w["retry"] * max(0, m["retries"] - int(cfg.get("free_retries", 1))), 3) + 0.0
    rec = {"ts": M.now_iso(), "run_id": rid, "trigger": trigger, "outcome": outcome, **scores,
           "human_interventions": interventions, "human_penalty": human, "retries": m["retries"], "retry_efficiency": loops,
           "reward": round(sum(w[k] * v for k, v in scores.items()) + human + loops, 3), "weights": w}
    M.append_jsonl(M.REWARDS, rec)
    return rec


def cmd_reflect(a: argparse.Namespace) -> int:
    rid = _need_run(a.run)
    run = M.load_run(rid)
    outcome = a.outcome or run.get("outcome")
    if not outcome:
        return die(f"say how the run ended: --outcome {'|'.join(OUTCOMES)}")
    rec = evaluate(rid, outcome, a.interventions)
    m = _run_metrics(rid)
    path = M.run_dir(rid) / "reflection.json"
    existing = M.read_json(path, {}) or {}
    existing.update({"run_id": rid, "metrics": {k: v for k, v in m.items() if k != "top_failures"},
                     "top_failure_signatures": m["top_failures"], "reward": rec, "note": a.note or existing.get("note", "")})
    existing.setdefault("lessons", [])
    existing.setdefault("proposals", [])
    M.write_json(path, existing)
    if run.get("status") == "closed":  # reflected after closing: the episode keeps the latest reward
        eps = M.read_jsonl(M.EPISODES)
        for e in eps:
            if e.get("run_id") == rid:
                e["reward"] = rec["reward"]
        M.rewrite_jsonl(M.EPISODES, eps)
    else:
        run["phase"] = "reflect"
        M.save_run(rid, run)
    print(f"{rid}: reward {rec['reward']} (task success {rec['task_success']}, first-pass verification "
          f"{rec['first_pass_verification']}, security clean {rec['security_clean']}, human interventions "
          f"{a.interventions} -> {rec['human_penalty']}, retries {m['retries']} -> {rec['retry_efficiency']})")
    if m["top_failures"]:
        print("  failure signatures: " + ", ".join(f"{s}×{n}" for s, n in m["top_failures"] if s))
        print("  log the root cause of each real one with `mem.py mistake log ...`; recurring and HIGH ones become draft rules.")
    print(f"  reflection: {M.rel(str(path))}")
    return 0


# ================================================================== knowledge
_FACT = re.compile(r"^- \[(?P<id>K-[0-9a-f]{6})\] (?P<fact>.+?) — source: (?P<source>.+) \(verified (?P<date>\d{4}-\d{2}-\d{2})\)$")


def _topic_path(topic: str) -> Path:
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,40}", topic):
        raise SystemExit(die("topic must be lowercase letters, digits and dashes"))
    return M.KNOWLEDGE / f"{topic}.md"


def _read_facts(path: Path) -> List[Dict[str, str]]:
    if not path.exists():
        return []
    out = []
    for line in path.read_text(encoding="utf-8").splitlines():
        m = _FACT.match(line.strip())
        if m:
            out.append(m.groupdict())
    return out


def _write_facts(path: Path, topic: str, facts: List[Dict[str, str]]) -> None:
    lines = [f"# Knowledge: {topic}", "",
             "<!-- Managed by scripts/memory/mem.py (knowledge add/remove, prune). One verified fact per line. -->", ""]
    lines += [f"- [{f['id']}] {f['fact']} — source: {f['source']} (verified {f['date']})" for f in facts]
    M.write_text(path, "\n".join(lines) + "\n")


def _tokens(text: str) -> List[str]:
    return [w for w in re.findall(r"[a-z0-9]+", text.lower()) if len(w) > 1 and w not in STOP]


def _similar(a: str, b: str) -> bool:
    ta, tb = set(_tokens(a)), set(_tokens(b))
    if not ta or not tb:
        return a.strip().lower() == b.strip().lower()
    inter = len(ta & tb)
    return inter / len(ta | tb) >= 0.8 or (inter / min(len(ta), len(tb)) >= 0.9 and min(len(ta), len(tb)) >= 4)


def cmd_knowledge_add(a: argparse.Namespace) -> int:
    from secret_patterns import find_secrets
    if find_secrets(a.fact + " " + a.source):
        return die("the fact or source looks like it contains a secret; store a description, never the value")
    path = _topic_path(a.topic)
    with M.file_lock("knowledge"):
        facts = _read_facts(path)
        new = {"id": "K-" + M.sha(a.topic + a.fact, 6), "fact": " ".join(a.fact.split()), "source": " ".join(a.source.split()),
               "date": _today()}
        replaced = [f for f in facts if _similar(f["fact"], new["fact"])]
        facts = [f for f in facts if f not in replaced] + [new]
        _write_facts(path, a.topic, facts)
    if replaced:
        print(f"updated {new['id']} in {a.topic} (replaced {', '.join(f['id'] for f in replaced)})")
    else:
        print(f"added {new['id']} to {a.topic}")
    return 0


def cmd_knowledge_list(a: argparse.Namespace) -> int:
    paths = [_topic_path(a.topic)] if a.topic else sorted(M.KNOWLEDGE.glob("*.md"))
    for p in paths:
        facts = _read_facts(p)
        print(f"## {p.stem} ({len(facts)})")
        for f in facts:
            print(f"- [{f['id']}] {f['fact']}  (source: {f['source']}; {f['date']})")
    return 0


def cmd_knowledge_remove(a: argparse.Namespace) -> int:
    with M.file_lock("knowledge"):
        for p in M.KNOWLEDGE.glob("*.md"):
            facts = _read_facts(p)
            keep = [f for f in facts if f["id"] != a.id]
            if len(keep) != len(facts):
                _write_facts(p, p.stem, keep)
                print(f"removed {a.id} from {p.stem}")
                return 0
    return die(f"no fact {a.id}")


# ================================================================== playbooks
def cmd_playbook_add(a: argparse.Namespace) -> int:
    from secret_patterns import find_secrets
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,60}", a.slug):
        return die("slug must be lowercase letters, digits and dashes")
    if a.from_file:
        body = Path(a.from_file).read_text(encoding="utf-8")
    elif a.step:
        body = f"# {a.title or a.slug}\n\n" + "\n".join(f"{i}. {s}" for i, s in enumerate(a.step, 1)) + "\n"
    else:
        return die("give --from-file or at least one --step")
    if len(body) > 20000:
        return die("playbook longer than 20 KB; keep playbooks short and procedural")
    if find_secrets(body):
        return die("the playbook looks like it contains a secret")
    if not body.lstrip().startswith("#"):
        body = f"# {a.title or a.slug}\n\n{body}"
    footer = f"\n<!-- updated {_today()}" + (f" from run {a.run}" if a.run else "") + " -->\n"
    body = re.sub(r"\n<!-- updated .*? -->\n?$", "", body.rstrip("\n") + "\n")
    M.write_text(M.PLAYBOOKS / f"{a.slug}.md", body.rstrip("\n") + "\n" + footer)
    print(f"playbook {a.slug} saved")
    return 0


def cmd_playbook_list(a: argparse.Namespace) -> int:
    for p in sorted(M.PLAYBOOKS.glob("*.md")):
        first = next((ln.lstrip("# ").strip() for ln in p.read_text(encoding="utf-8").splitlines() if ln.startswith("#")), p.stem)
        print(f"{p.stem}: {first}")
    return 0


def cmd_playbook_show(a: argparse.Namespace) -> int:
    p = M.PLAYBOOKS / f"{a.slug}.md"
    if not p.exists():
        return die(f"no playbook {a.slug}")
    print(p.read_text(encoding="utf-8"))
    return 0


# ================================================================== recall (BM25-lite)
def _documents() -> List[Tuple[str, str, str]]:
    docs: List[Tuple[str, str, str]] = []
    for e in M.read_jsonl(M.EPISODES):
        docs.append(("episode", e.get("run_id") or e.get("ts", ""),
                     f"{e.get('title', '')}. {e.get('summary', '')} [{e.get('outcome')}] {' '.join(e.get('tags') or [])}"))
    for p in sorted(M.KNOWLEDGE.glob("*.md")):
        for f in _read_facts(p):
            docs.append(("knowledge", f"{p.stem}:{f['id']}", f"{f['fact']} (source: {f['source']})"))
    for p in sorted(M.PLAYBOOKS.glob("*.md")):
        docs.append(("playbook", p.stem, p.read_text(encoding="utf-8")[:4000]))
    for m in _mistakes():
        docs.append(("mistake", m.get("id", ""), f"{m.get('error_signature')}: {m.get('root_cause')} -> {m.get('corrective_action')}"))
    return docs


def recall(query: str, k: int = 8) -> List[Tuple[float, str, str, str]]:
    docs = _documents()
    q = _tokens(query)
    if not docs or not q:
        return []
    toks = [_tokens(d[2]) for d in docs]
    n = len(docs)
    avg = sum(len(t) for t in toks) / n or 1.0
    df = Counter(w for t in toks for w in set(t))
    scored = []
    for (src, ref, text), t in zip(docs, toks):
        tf = Counter(t)
        s = 0.0
        for w in q:
            if w not in tf:
                continue
            idf = math.log(1 + (n - df[w] + 0.5) / (df[w] + 0.5))
            s += idf * tf[w] * 2.2 / (tf[w] + 1.2 * (0.25 + 0.75 * len(t) / avg))
        if s > 0:
            scored.append((s, src, ref, text))
    return sorted(scored, key=lambda x: -x[0])[:k]


def cmd_recall(a: argparse.Namespace) -> int:
    hits = recall(a.query, a.k)
    if not hits:
        print("no matching memory")
        return 0
    for s, src, ref, text in hits:
        snippet = " ".join(text.split())[:220]
        print(f"[{src}] {ref} (score {s:.2f})\n    {snippet}")
    return 0


# ================================================================== promotion + guardrails
def _guardrails() -> Dict[str, Any]:
    data = M.read_json(M.GUARDRAILS, None)
    return data if isinstance(data, dict) and isinstance(data.get("guardrails"), list) else {"version": 1, "guardrails": []}


def render_learned_rules() -> None:
    mistakes = [m for m in M.read_jsonl(M.MISTAKES) if m.get("promoted")]
    guards = {g.get("source_mistake"): g for g in _guardrails()["guardrails"]}
    blocks = []
    for m in sorted(mistakes, key=lambda m: (-M.SEVERITY_RANK.get(m.get("severity"), 0), -int(m.get("recurrence_count", 1)))):
        g = guards.get(m.get("id"))
        lines = [f"### {m.get('rule_id')} · {m.get('error_signature')} (severity {m.get('severity')}, seen {m.get('recurrence_count')}x)",
                 f"- **Do:** {m.get('corrective_action')}",
                 f"- **Why:** {m.get('root_cause')}",
                 f"- **Watch for:** {m.get('missed_signal')}"]
        if g:
            state = "ACTIVE" if g.get("status") == "active" else ("disabled" if g.get("status") == "disabled"
                                                                   else "draft, awaiting the user's approval")
            lines.append(f"- **Deterministic guard:** {g['id']} — `{g.get('pattern')}` on {g.get('tool')}, mode {g.get('mode')} ({state})")
        blocks.append("\n".join(lines))
    body = "\n\n".join(blocks) if blocks else "_No learned guardrails yet._"
    path = M.LEARNED_RULES_MD
    text = path.read_text(encoding="utf-8") if path.exists() else M.LEARNED_HEADER
    if MANAGED_START not in text or MANAGED_END not in text:
        text = M.LEARNED_HEADER
    head, rest = text.split(MANAGED_START, 1)
    _, tail = rest.split(MANAGED_END, 1)
    M.write_text(path, f"{head}{MANAGED_START}\n{body}\n{MANAGED_END}{tail}")


def promote_due(dry_run: bool = False) -> List[Dict[str, Any]]:
    """Draft a rule, plus its deterministic guard when one was proposed, for every mistake that recurred or is
    HIGH. Runs by itself after each logged mistake. It only drafts: turning a guard into a hard block stays the
    user's decision (guardrail approve)."""
    thr = int(M.load_config()["memory"].get("promote_recurrence", 2))
    drafted = []
    with M.file_lock("mistakes"):
        mistakes = M.read_jsonl(M.MISTAKES)
        data = _guardrails()
        guarded = {g.get("source_mistake") for g in data["guardrails"]}
        for m in mistakes:
            if m.get("dismissed") or (int(m.get("recurrence_count", 1)) < thr and m.get("severity") != "high"):
                continue
            guard = m.get("guard") or {}
            new_guard = bool(guard.get("pattern")) and m["id"] not in guarded
            if m.get("promoted") and not new_guard:
                continue
            drafted.append(m)
            if dry_run:
                continue
            m["promoted"], m["promoted_at"], m["rule_id"] = True, m.get("promoted_at") or M.now_iso(), "LG-" + m["id"][2:]
            if new_guard:
                data["guardrails"].append({
                    "id": "G-" + m["id"][2:], "source_mistake": m["id"], "signature": m.get("error_signature"),
                    "pattern": guard["pattern"], "tool": guard.get("tool") or "Bash", "mode": guard.get("mode") or "ask",
                    "example": guard.get("example"), "reason": m.get("corrective_action"), "status": "draft",
                    "created": M.now_iso()})
        if drafted and not dry_run:
            M.rewrite_jsonl(M.MISTAKES, mistakes)
            M.write_json(M.GUARDRAILS, data)
    if not dry_run:
        render_learned_rules()
        build_digest(write=True)
    return drafted


def _print_drafts(drafted: List[Dict[str, Any]], dry_run: bool = False) -> None:
    for m in drafted:
        gid = "G-" + m["id"][2:]
        print(f"{'would draft' if dry_run else 'drafted'} rule LG-{m['id'][2:]} for {m['error_signature']}"
              + (f" + deterministic guard {gid} (draft; the user activates it with "
                 f"`python3 scripts/memory/mem.py guardrail approve {gid}`)" if (m.get("guard") or {}).get("pattern") else ""))
    if drafted and not dry_run:
        print(f"rules: {M.rel(str(M.LEARNED_RULES_MD)) or M.LEARNED_RULES_MD}")


def cmd_promote(a: argparse.Namespace) -> int:
    drafted = promote_due(a.dry_run)
    _print_drafts(drafted, a.dry_run)
    if not drafted:
        print("nothing new to promote (threshold: seen "
              f"{int(M.load_config()['memory'].get('promote_recurrence', 2))}x or severity high)")
    return 0


def cmd_guardrail_list(a: argparse.Namespace) -> int:
    gs = _guardrails()["guardrails"]
    if not gs:
        print("no guardrails")
    for g in gs:
        print(f"{g['id']} [{g.get('status')}] mode {g.get('mode')} on {g.get('tool')}: /{g.get('pattern')}/  {g.get('reason', '')[:80]}")
    return 0


def _update_guardrail(gid: str, **changes: Any) -> int:
    with M.file_lock("mistakes"):
        data = _guardrails()
        for g in data["guardrails"]:
            if g.get("id") == gid:
                if changes.get("status") == "active":
                    err = _validate_guard(g.get("pattern", ""), g.get("example"))
                    if err:
                        return die(f"cannot activate {gid}: {err}")
                g.update(changes)
                M.write_json(M.GUARDRAILS, data)
                break
        else:
            return die(f"no guardrail {gid}")
    render_learned_rules()
    print(f"{gid}: " + ", ".join(f"{k}={v}" for k, v in changes.items() if k in ("status", "mode")))
    return 0


def cmd_guardrail_approve(a: argparse.Namespace) -> int:
    changes: Dict[str, Any] = {"status": "active", "approved_at": M.now_iso(), "approved_by": getpass.getuser()}
    if a.mode:
        changes["mode"] = a.mode
    return _update_guardrail(a.id, **changes)


def cmd_guardrail_disable(a: argparse.Namespace) -> int:
    return _update_guardrail(a.id, status="disabled", disabled_at=M.now_iso())


def cmd_guardrail_set_mode(a: argparse.Namespace) -> int:
    return _update_guardrail(a.id, mode=a.mode)


# ================================================================== prune
def cmd_prune(a: argparse.Namespace) -> int:
    cfg = M.load_config()["memory"]
    dry = a.dry_run
    report: List[str] = []
    stamp = _today()
    with M.file_lock("prune"):
        eps = M.read_jsonl(M.EPISODES)
        keep = int(cfg.get("episodes_keep", 300))
        if len(eps) > keep:
            old, eps_keep = eps[:-keep], eps[-keep:]
            report.append(f"episodes: archive {len(old)}, keep {len(eps_keep)}")
            if not dry:
                for e in old:
                    M.append_jsonl(M.ARCHIVE / f"episodes-{stamp}.jsonl", e)
                M.rewrite_jsonl(M.EPISODES, eps_keep)
        cutoff = M.now() - dt.timedelta(days=int(cfg.get("tool_events_keep_days", 30)))
        evs = M.read_jsonl(M.TOOL_EVENTS)
        fresh = [e for e in evs if (M.parse_iso(e.get("ts", "")) or M.now()) >= cutoff]
        if len(fresh) != len(evs):
            dropped = [e for e in evs if e not in fresh]
            report.append(f"tool events: drop {len(dropped)} older than {cfg.get('tool_events_keep_days', 30)} days "
                          f"(summary archived)")
            if not dry:
                M.append_jsonl(M.ARCHIVE / "tool-events-summary.jsonl", {
                    "ts": M.now_iso(), "dropped": len(dropped),
                    "by_event": dict(Counter(e.get("event") for e in dropped)),
                    "top_failures": Counter(e.get("signature") for e in dropped if e.get("event") == "tool_failure").most_common(10)})
                M.rewrite_jsonl(M.TOOL_EVENTS, fresh)
        atts = M.read_jsonl(M.ATTESTATIONS)
        if len(atts) > 500:
            report.append(f"attestations: keep newest 500 of {len(atts)}")
            if not dry:
                M.rewrite_jsonl(M.ATTESTATIONS, atts[-500:])
        rewards = M.read_jsonl(M.REWARDS)
        keep_r = int(cfg.get("rewards_keep", 500))
        if len(rewards) > keep_r:
            report.append(f"evaluations: archive {len(rewards) - keep_r}, keep {keep_r}")
            if not dry:
                for r in rewards[:-keep_r]:
                    M.append_jsonl(M.ARCHIVE / f"rewards-{stamp}.jsonl", r)
                M.rewrite_jsonl(M.REWARDS, rewards[-keep_r:])
        stale_days = int(cfg.get("mistakes_stale_days", 180))
        mistakes = M.read_jsonl(M.MISTAKES)
        stale = [m for m in mistakes if not m.get("promoted") and (M.parse_iso(m.get("last_seen", "")) or M.now())
                 < M.now() - dt.timedelta(days=30 if m.get("dismissed") else stale_days)]
        if stale:
            report.append(f"mistakes: archive {len(stale)} (one-offs not seen for {stale_days} days, or dismissed over 30 days ago)")
            if not dry:
                for m in stale:
                    M.append_jsonl(M.ARCHIVE / f"mistakes-{stamp}.jsonl", m)
                M.rewrite_jsonl(M.MISTAKES, [m for m in mistakes if m not in stale])
        week = M.now() - dt.timedelta(days=7)
        for name in ("granted.jsonl", "used.jsonl", "decisions.jsonl"):
            recs = M.read_jsonl(M.APPROVALS / name)
            fresh_r = [r for r in recs if (M.parse_iso(r.get("ts", "")) or M.now()) >= week]
            if len(fresh_r) != len(recs):
                report.append(f"approvals/{name}: drop {len(recs) - len(fresh_r)} older than 7 days")
                if not dry:
                    M.rewrite_jsonl(M.APPROVALS / name, fresh_r)
        pend = M.read_jsonl(M.APPROVALS / "pending.jsonl")
        ttl = dt.timedelta(minutes=int(M.load_config()["guard"].get("approval_ttl_minutes", 30)) * 4)
        changed = 0
        for r in pend:
            if r.get("status") == "pending" and (M.parse_iso(r.get("ts", "")) or M.now()) < M.now() - ttl:
                r["status"] = "expired"
                changed += 1
        pend_keep = [r for r in pend if r.get("status") == "pending" or (M.parse_iso(r.get("ts", "")) or M.now()) >= week]
        if changed or len(pend_keep) != len(pend):
            report.append(f"approvals/pending: expire {changed}, drop {len(pend) - len(pend_keep)} old")
            if not dry:
                M.rewrite_jsonl(M.APPROVALS / "pending.jsonl", pend_keep)
        for p in sorted(M.KNOWLEDGE.glob("*.md")):
            facts = _read_facts(p)
            out: List[Dict[str, str]] = []
            for f in facts:
                out = [g for g in out if not _similar(g["fact"], f["fact"])] + [f]
            out = out[-80:]
            if len(out) != len(facts):
                report.append(f"knowledge/{p.stem}: {len(facts)} -> {len(out)} facts (deduplicated/capped)")
                if not dry:
                    _write_facts(p, p.stem, out)
        month = M.now() - dt.timedelta(days=30)
        for rj in sorted(M.RUNS.glob("*/run.json")):
            r = M.read_json(rj, {}) or {}
            logs = rj.parent / "logs"
            if r.get("status") == "closed" and logs.exists() and (M.parse_iso(r.get("closed", "")) or M.now()) < month:
                report.append(f"runs/{r.get('id')}: delete gate logs (closed over 30 days ago)")
                if not dry:
                    for f in sorted(logs.rglob("*"), reverse=True):
                        f.unlink() if f.is_file() else f.rmdir()
                    logs.rmdir()
        if M.DEBUG.exists():
            for f in M.DEBUG.glob("*"):
                if f.is_file() and dt.datetime.fromtimestamp(f.stat().st_mtime, dt.timezone.utc) < week:
                    report.append(f"debug/{f.name}: delete (older than 7 days)")
                    if not dry:
                        f.unlink()
    if not dry:
        build_digest(write=True)
    print(("prune (dry run):" if dry else "prune:") + (" nothing to do" if not report else ""))
    for line in report:
        print(f"  - {line}")
    return 0


# ================================================================== views: report + digest
def build_report() -> str:
    rewards = M.read_jsonl(M.REWARDS)
    last: Dict[Any, Dict[str, Any]] = {}
    for r in rewards:
        if r.get("trigger", "run") == "run":  # one row per run: its latest evaluation
            last.pop(r.get("run_id"), None)
            last[r.get("run_id")] = r
    recent = list(last.values())[-10:]
    mistakes = _mistakes()
    dismissed = sum(1 for m in M.read_jsonl(M.MISTAKES) if m.get("dismissed"))
    guards = _guardrails()["guardrails"]
    week = M.now() - dt.timedelta(days=7)
    evs = [e for e in M.read_jsonl(M.TOOL_EVENTS) if (M.parse_iso(e.get("ts", "")) or M.now()) >= week]
    thr = int(M.load_config()["memory"].get("promote_recurrence", 2))
    out = [f"# Agent OS report", f"Generated {M.now_iso()}", ""]
    out.append("## Outcomes (last 10 reflected runs)")
    if recent:
        avg = lambda k: sum(float(r.get(k, 0) or 0) for r in recent) / len(recent)  # noqa: E731
        out += [f"- runs: {len(recent)} · mean reward {avg('reward'):.2f}",
                f"- task success {avg('task_success'):.0%} · first-pass verification {avg('first_pass_verification'):.0%} · "
                f"security clean {avg('security_clean'):.0%}",
                f"- mean retries {avg('retries'):.1f} · mean human interventions {avg('human_interventions'):.1f}"]
    else:
        out.append("- no finished runs yet (`mem.py run close` scores a run)")
    out.append(f"- evaluations after a failed gate: {len(rewards) - sum(1 for r in rewards if r.get('trigger', 'run') == 'run')}")
    out += ["", "## Mistakes by recurrence"]
    if mistakes:
        out.append("| id | signature | severity | seen | promoted | corrective action |")
        out.append("|---|---|---|---|---|---|")
        for m in mistakes[:15]:
            out.append(f"| {m.get('id')} | `{m.get('error_signature')}` | {m.get('severity')} | {m.get('recurrence_count')} | "
                       f"{'yes' if m.get('promoted') else 'no'} | {str(m.get('corrective_action'))[:90]} |")
    else:
        out.append("- none logged")
    if dismissed:
        out.append(f"- dismissed as false positives: {dismissed}")
    due = [m for m in mistakes if not m.get("promoted") and (int(m.get("recurrence_count", 1)) >= thr or m.get("severity") == "high")]
    out += ["", "## Guardrails"]
    out.append(f"- active: {sum(1 for g in guards if g.get('status') == 'active')} · drafts awaiting approval: "
               f"{sum(1 for g in guards if g.get('status') == 'draft')} · disabled: {sum(1 for g in guards if g.get('status') == 'disabled')}")
    for g in guards:
        if g.get("status") == "draft":
            out.append(f"  - {g['id']} `{g.get('pattern')}` ({g.get('mode')}): approve with "
                       f"`python3 scripts/memory/mem.py guardrail approve {g['id']}`")
    out += ["", "## Last 7 days"]
    fails = Counter(e.get("signature") for e in evs if e.get("event") == "tool_failure")
    out.append(f"- tool failures: {sum(fails.values())}" + (" · top: " + ", ".join(f"`{s}`×{n}" for s, n in fails.most_common(5)) if fails else ""))
    dec = Counter(f"{e.get('action')}:{e.get('rule')}" for e in evs if e.get("event") == "guard_decision")
    out.append(f"- guard decisions: {sum(dec.values())}" + (" · " + ", ".join(f"{k}×{n}" for k, n in dec.most_common(8)) if dec else ""))
    leaks = sum(1 for e in evs if e.get("event") in ("secret_in_output", "secret_in_file"))
    errors = sum(1 for e in evs if e.get("event") == "guard_error")
    out.append(f"- secret alerts: {leaks} · guard errors: {errors}")
    pending = [r for r in M.read_jsonl(M.APPROVALS / "pending.jsonl") if r.get("status") == "pending"]
    out.append(f"- pending approvals: {len(pending)}")
    out += ["", "## Next actions"]
    acts = []
    if due:
        acts.append(f"- {len(due)} mistake(s) due for promotion: `python3 scripts/memory/mem.py promote`")
    if any(g.get("status") == "draft" for g in guards):
        acts.append("- review the draft guardrails above; only the user approves them")
    if errors:
        acts.append("- investigate guard errors in .agent-memory/tool_events.jsonl (event guard_error)")
    if leaks:
        acts.append("- check secret alerts and rotate any real credential that leaked")
    out += acts or ["- nothing pending"]
    return "\n".join(out) + "\n"


def cmd_report(a: argparse.Namespace) -> int:
    text = build_report()
    M.write_text(M.VIEWS / "REPORT.md", text)
    if a.json:
        print(json.dumps({"report_path": str(M.VIEWS / "REPORT.md"), "markdown": text}))
    else:
        print(text)
    return 0


def build_digest(write: bool = False) -> str:
    maxl = int(M.load_config()["memory"].get("digest_max_lines", 40))
    out = ["# Agent OS memory digest (CLAUDE.md protocol applies)"]
    rid = M.active_run_id()
    if rid:
        r = M.load_run(rid)
        gates = r.get("gates", {})
        out.append(f"Active run: {rid} · {r.get('title')} · risk {r.get('risk')} · phase {r.get('phase')} · "
                   f"{len(M.plan_criteria(rid))} criteria · verify {gates.get('verify', {}).get('status', '-')} · "
                   f"security {gates.get('security', {}).get('status', '-')}")
    else:
        out.append("Active run: none (production edits need `mem.py run start \"<title>\" --criteria \"<check>\"`)")
    guards = _guardrails()["guardrails"]
    act = sum(1 for g in guards if g.get("status") == "active")
    draft = [g["id"] for g in guards if g.get("status") == "draft"]
    out.append(f"Guardrails: {act} active" + (f", {len(draft)} draft awaiting the user ({', '.join(draft[:5])})" if draft else ""))
    mistakes = _mistakes()
    if mistakes:
        out.append("Top lessons:")
        for m in mistakes[:6]:
            out.append(f"- `{m.get('error_signature')}` ({m.get('recurrence_count')}x, {m.get('severity')}): "
                       f"{str(m.get('corrective_action'))[:140]}")
    eps = M.read_jsonl(M.EPISODES)[-5:]
    if eps:
        out.append("Recent runs:")
        for e in reversed(eps):
            rw = e.get("reward")
            out.append(f"- {str(e.get('ts', ''))[:10]} {str(e.get('title'))[:70]} -> {e.get('outcome')}"
                       + (f" (reward {rw})" if rw is not None else ""))
    topics = [f"{p.stem} ({len(_read_facts(p))})" for p in sorted(M.KNOWLEDGE.glob("*.md"))]
    books = [p.stem for p in sorted(M.PLAYBOOKS.glob("*.md"))]
    if topics:
        out.append("Knowledge: " + ", ".join(topics))
    if books:
        out.append("Playbooks: " + ", ".join(books))
    pending = [r for r in M.read_jsonl(M.APPROVALS / "pending.jsonl") if r.get("status") == "pending"]
    if pending:
        out.append(f"Pending approvals: {len(pending)} (bot mode)")
    out.append('More: `python3 scripts/memory/mem.py recall "<query>"` · gates: `python3 scripts/memory/gate.py status`')
    text = "\n".join(out[:maxl]) + "\n"
    if write:
        M.write_text(M.VIEWS / "MEMORY_DIGEST.md", text)
    return text


def cmd_digest(a: argparse.Namespace) -> int:
    print(build_digest(write=True), end="")
    return 0


def cmd_init(a: argparse.Namespace) -> int:
    M.ensure_layout()
    build_digest(write=True)
    print(f"memory ready at {M.MEM}")
    return 0


# ================================================================== CLI
def build_parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(prog="mem.py", description="Agent OS memory CLI",
                                 formatter_class=argparse.RawDescriptionHelpFormatter, epilog=__doc__)
    sub = ap.add_subparsers(dest="cmd", required=True)

    sub.add_parser("init").set_defaults(fn=cmd_init)

    run = sub.add_parser("run").add_subparsers(dest="sub", required=True)
    p = run.add_parser("start")
    p.add_argument("title")
    p.add_argument("--risk", choices=["low", "med", "high"], default="low")
    p.add_argument("--criteria", action="append", help="acceptance criterion (repeatable); fast path for small changes")
    p.add_argument("--commits-authorized", action="store_true")
    p.set_defaults(fn=cmd_run_start)
    p = run.add_parser("status")
    p.add_argument("--run")
    p.add_argument("--json", action="store_true")
    p.set_defaults(fn=cmd_run_status)
    p = run.add_parser("phase")
    p.add_argument("phase", choices=PHASES)
    p.add_argument("--note")
    p.add_argument("--run")
    p.set_defaults(fn=cmd_run_phase)
    p = run.add_parser("task")
    p.add_argument("task")
    p.add_argument("--status", choices=["todo", "doing", "done", "blocked"], required=True)
    p.add_argument("--note")
    p.add_argument("--run")
    p.set_defaults(fn=cmd_run_task)
    p = run.add_parser("verdict")
    p.add_argument("gate", choices=["security", "verify"])
    p.add_argument("--status", choices=["pass", "fail"], required=True)
    p.add_argument("--findings", type=int, required=True, help="open findings of any severity")
    p.add_argument("--high", type=int, required=True, help="open CRITICAL and HIGH findings")
    p.add_argument("--note")
    p.add_argument("--run")
    p.set_defaults(fn=cmd_run_verdict)
    p = run.add_parser("note", help="add lessons and proposed rule, hook or test changes to reflection.json")
    p.add_argument("--lesson", action="append", help="what was learned (repeatable)")
    p.add_argument("--proposal", action="append", help="what to change, where, and which mistake it prevents (repeatable)")
    p.add_argument("--run")
    p.set_defaults(fn=cmd_run_note)
    p = run.add_parser("close")
    p.add_argument("--outcome", choices=OUTCOMES, required=True)
    p.add_argument("--summary")
    p.add_argument("--interventions", type=int, help="times a human had to correct the run (default: what `reflect` recorded)")
    p.add_argument("--action", action="append", help="something the run did that no handoff, task or gate shows (repeatable)")
    p.add_argument("--tag", action="append")
    p.add_argument("--run")
    p.set_defaults(fn=cmd_run_close)
    p = run.add_parser("list")
    p.add_argument("--limit", type=int, default=20)
    p.set_defaults(fn=cmd_run_list)
    p = run.add_parser("use")
    p.add_argument("run_id")
    p.set_defaults(fn=cmd_run_use)

    p = sub.add_parser("retry", help="count an attempt for a failure signature; exit 3 past the cap")
    p.add_argument("signature")
    p.add_argument("--note")
    p.set_defaults(fn=cmd_retry)

    ep = sub.add_parser("episode").add_subparsers(dest="sub", required=True)
    p = ep.add_parser("log")
    p.add_argument("--title", required=True)
    p.add_argument("--outcome", choices=OUTCOMES, required=True)
    p.add_argument("--summary")
    p.add_argument("--tag", action="append")
    p.add_argument("--run")
    p.set_defaults(fn=cmd_episode_log)

    mk = sub.add_parser("mistake").add_subparsers(dest="sub", required=True)
    p = mk.add_parser("log")
    p.add_argument("--signature", required=True, help="stable id, e.g. verify:pytest:missing-env")
    p.add_argument("--root-cause", required=True)
    p.add_argument("--missed-signal", required=True)
    p.add_argument("--corrective-action", required=True)
    p.add_argument("--severity", choices=["low", "med", "high"], default="med")
    p.add_argument("--guard-pattern", help="regex for a deterministic guard (drafted on promotion)")
    p.add_argument("--guard-tool", default="Bash", choices=GUARD_TOOLS, help="the tool whose command or file path the pattern matches")
    p.add_argument("--guard-mode", choices=["ask", "deny"], default="ask")
    p.add_argument("--guard-example", help="a command the guard must match")
    p.add_argument("--run")
    p.set_defaults(fn=cmd_mistake_log)
    p = mk.add_parser("dismiss", help="take back a false positive; its draft rule goes away")
    p.add_argument("id", help="M-1a2b3c")
    p.add_argument("--reason", required=True)
    p.set_defaults(fn=cmd_mistake_dismiss)

    p = sub.add_parser("reflect", help="compute and log the reward for a run")
    p.add_argument("--run")
    p.add_argument("--outcome", choices=OUTCOMES)
    p.add_argument("--interventions", type=int, default=0, help="times a human had to correct or unblock the run")
    p.add_argument("--note")
    p.set_defaults(fn=cmd_reflect)

    kn = sub.add_parser("knowledge").add_subparsers(dest="sub", required=True)
    p = kn.add_parser("add")
    p.add_argument("--topic", required=True)
    p.add_argument("--fact", required=True)
    p.add_argument("--source", required=True, help="evidence: file:line, command output, URL")
    p.set_defaults(fn=cmd_knowledge_add)
    p = kn.add_parser("list")
    p.add_argument("--topic")
    p.set_defaults(fn=cmd_knowledge_list)
    p = kn.add_parser("remove")
    p.add_argument("--id", required=True)
    p.set_defaults(fn=cmd_knowledge_remove)

    pb = sub.add_parser("playbook").add_subparsers(dest="sub", required=True)
    p = pb.add_parser("add")
    p.add_argument("slug")
    p.add_argument("--from-file")
    p.add_argument("--title")
    p.add_argument("--step", action="append")
    p.add_argument("--run")
    p.set_defaults(fn=cmd_playbook_add)
    pb.add_parser("list").set_defaults(fn=cmd_playbook_list)
    p = pb.add_parser("show")
    p.add_argument("slug")
    p.set_defaults(fn=cmd_playbook_show)

    p = sub.add_parser("recall")
    p.add_argument("query")
    p.add_argument("--k", type=int, default=8)
    p.set_defaults(fn=cmd_recall)

    p = sub.add_parser("promote", help="draft rules/guards from repeated or high-severity mistakes")
    p.add_argument("--dry-run", action="store_true")
    p.set_defaults(fn=cmd_promote)

    gr = sub.add_parser("guardrail").add_subparsers(dest="sub", required=True)
    gr.add_parser("list").set_defaults(fn=cmd_guardrail_list)
    p = gr.add_parser("approve", help="activate a drafted guard (the user's decision)")
    p.add_argument("id")
    p.add_argument("--mode", choices=["ask", "deny"])
    p.set_defaults(fn=cmd_guardrail_approve)
    p = gr.add_parser("disable")
    p.add_argument("id")
    p.set_defaults(fn=cmd_guardrail_disable)
    p = gr.add_parser("set-mode")
    p.add_argument("id")
    p.add_argument("mode", choices=["ask", "deny"])
    p.set_defaults(fn=cmd_guardrail_set_mode)

    p = sub.add_parser("prune")
    p.add_argument("--dry-run", action="store_true")
    p.set_defaults(fn=cmd_prune)
    p = sub.add_parser("report", help="mistake review and outcome report")
    p.add_argument("--json", action="store_true")
    p.set_defaults(fn=cmd_report)
    sub.add_parser("digest").set_defaults(fn=cmd_digest)
    return ap


def main(argv: Optional[List[str]] = None) -> int:
    a = build_parser().parse_args(argv)
    M.ensure_layout()
    return int(a.fn(a) or 0)


if __name__ == "__main__":
    sys.exit(main())
