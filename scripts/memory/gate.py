#!/usr/bin/env python3
"""Agent OS gates: verify, security, status.

    python3 scripts/memory/gate.py verify [--profile quick|full] [--manual-ok AREA]... [--area NAME]... [--all]
    python3 scripts/memory/gate.py security
    python3 scripts/memory/gate.py status [--json]

verify and security run the checks configured in .claude/agent-os.json against the
files changed since the merge-base with base_ref, write results into the active run,
and end with one machine-readable line:

    AGENT_OS_GATE {"gate": "...", "status": "pass|fail", "tree_start": "...", "tree_end": "...", ...}

The PostToolUse hook turns that line into a signed attestation when it sees exactly
this command run, alone in its call. gate.py never writes attestations itself, so its
output cannot be replayed into one. Check output goes to log files, not to stdout.

Two cases end without that line, because they prove nothing about the change:
nothing differs from the base (exit 2), and --area leaves out an area the change
affects (a partial check; a failure in it still counts).
"""
from __future__ import annotations

import argparse
import json
import os
import signal
import subprocess
import sys
import time
from pathlib import Path
from typing import Any, Dict, List, Optional

sys.path.insert(0, str(Path(__file__).resolve().parent))
import memlib as M  # noqa: E402

MARK = "AGENT_OS_GATE"


def _tail(text: str, n: int = 12) -> List[str]:
    lines = [ln.replace(MARK, "AGENT_OS_G4TE") for ln in text.splitlines() if ln.strip()]
    return [M.redact(ln)[:240] for ln in lines[-n:]]


def run_check(name: str, spec: Dict[str, Any], base: Optional[str], log_dir: Path) -> Dict[str, Any]:
    argv = [str(a).replace("{base}", base or "HEAD") for a in spec["argv"]]
    cwd = (M.ROOT / spec.get("cwd", ".")).resolve()
    env = dict(os.environ)
    env.update({k: str(v) for k, v in (spec.get("env") or {}).items()})
    timeout = int(spec.get("timeout", 600))
    log_dir.mkdir(parents=True, exist_ok=True)
    log = log_dir / f"{name}.log"
    t0 = time.time()
    code: Optional[int] = None
    try:
        proc = subprocess.Popen(argv, cwd=str(cwd), env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                start_new_session=True)
        try:
            out_b, _ = proc.communicate(timeout=timeout)
            code = proc.returncode
            status = "pass" if code == 0 else "fail"
        except subprocess.TimeoutExpired:
            try:
                os.killpg(proc.pid, signal.SIGKILL)
            except OSError:
                pass
            out_b, _ = proc.communicate()
            status = "timeout"
            out_b = (out_b or b"") + f"\n[agent-os] timed out after {timeout}s\n".encode()
        out = (out_b or b"").decode("utf-8", "replace")
    except FileNotFoundError:
        status, out = "error", f"[agent-os] command not found: {argv[0]} (cwd {cwd})\n"
    except OSError as exc:
        status, out = "error", f"[agent-os] could not start {argv[0]}: {exc}\n"
    log.write_text(M.redact(out), encoding="utf-8")
    return {"name": name, "status": status, "exit": code, "seconds": round(time.time() - t0, 1),
            "log": M.rel(str(log)) or str(log), "tail": _tail(out) if status != "pass" else []}


def _log_dir(run_id: Optional[str], gate: str) -> Path:
    stamp = time.strftime("%Y%m%d-%H%M%S")
    return (M.run_dir(run_id) / "logs" / f"{gate}-{stamp}") if run_id else (M.GATES / "logs" / f"{gate}-{stamp}")


def _print_check(r: Dict[str, Any]) -> None:
    mark = {"pass": "PASS", "fail": "FAIL", "timeout": "TIME", "error": "ERR ", "skipped": "SKIP",
            "manual": "TODO", "manual-ok": "ACK "}.get(r["status"], r["status"])
    extra = f" ({r['seconds']}s)" if "seconds" in r else ""
    print(f"  [{mark}] {r.get('area', '')}{'/' if r.get('area') else ''}{r['name']}{extra}"
          + (f"  log: {r['log']}" if r.get("log") and r["status"] not in ("pass", "skipped") else ""))
    for ln in r.get("tail", [])[-8:]:
        print(f"         | {ln}")


def _finish(gate: str, status: str, tree_start: Optional[str], run_id: Optional[str], profile: Optional[str],
            results: List[Dict[str, Any]], reasons: List[str], extra: Dict[str, Any], note: str = "") -> int:
    tree_end = M.tree_fingerprint("worktree")
    if tree_start != tree_end:
        status = "fail"
        reasons.append("the working tree changed while the gate ran (a check rewrote files?)")
    summary = "; ".join(reasons) if reasons else note or f"all {gate} checks passed"
    record = {"gate": gate, "status": status, "tree_start": tree_start, "tree_end": tree_end, "run_id": run_id,
              "profile": profile, "summary": summary, "ts": M.now_iso(),
              "checks": [{k: r.get(k) for k in ("area", "name", "status", "seconds", "log", "blocking")} for r in results]}
    record.update(extra)
    M.write_json(M.GATES / f"last-{gate}.json", record)
    if run_id:
        M.write_json(M.run_dir(run_id) / ("verification.json" if gate == "verify" else "security.json"), record)
        run = M.load_run(run_id)
        run.setdefault("gates", {})[gate] = {"status": status, "tree": tree_end, "ts": record["ts"], "profile": profile}
        M.save_run(run_id, run)
    print(f"{gate}: {status.upper()} for tree {(tree_end or '?')[:10]}" + (f" (run {run_id})" if run_id else ""))
    if reasons:
        for r in reasons:
            print(f"  - {r}")
    marker = {k: record[k] for k in ("gate", "status", "tree_start", "tree_end", "run_id", "profile", "summary")}
    marker["checks"] = [{"area": c.get("area"), "name": c.get("name"), "status": c.get("status")} for c in record["checks"]]
    print(f"{MARK} {json.dumps(marker, separators=(',', ':'))}")
    return 0 if status == "pass" else 1


def cmd_verify(a: argparse.Namespace) -> int:
    cfg = M.load_config()
    tree_start = M.tree_fingerprint("worktree")
    base = M.merge_base()
    changed = M.changed_files(base)
    run_id = a.run or M.active_run_id()
    areas = cfg["verify"].get("areas", [])
    names = [x["name"] for x in areas]
    unknown = sorted(set(a.area or []) - set(names))
    if unknown:
        print(f"verify: unknown area {', '.join(unknown)}; use one of: {', '.join(names)}")
        return 2
    if not (changed or a.area or a.all):
        print(f"verify: nothing differs from {(base or 'HEAD')[:10]}, so there is nothing to verify and no result was recorded. "
              f"To check anyway: --area <{'|'.join(names)}> or --all")
        return 2
    affected = [x for x in areas if any(M.path_matches(f, x.get("paths", [])) for f in changed)]
    selected = [x for x in areas if x["name"] in a.area] if a.area else list(areas) if a.all else affected
    left_out = [x["name"] for x in affected if x not in selected]
    print(f"verify: {len(changed)} changed file(s) since {(base or 'HEAD')[:10]}; areas: "
          f"{', '.join(x['name'] for x in selected) or 'none'}; profile {a.profile}")
    log_dir = _log_dir(run_id, "verify")
    results: List[Dict[str, Any]] = []
    reasons: List[str] = []
    for area in selected:
        if area.get("manual"):
            ok = area["name"] in (a.manual_ok or [])
            r = {"area": area["name"], "name": "manual", "status": "manual-ok" if ok else "manual"}
            results.append(r)
            _print_check(r)
            if not ok:
                reasons.append(f"{area['name']} needs manual verification: {area['manual']} "
                               f"Then re-run with --manual-ok {area['name']}.")
            continue
        for check in area.get("checks", []):
            if check.get("profile", "quick") == "full" and a.profile != "full":
                r = {"area": area["name"], "name": check["name"], "status": "skipped"}
            else:
                r = run_check(f"verify-{area['name']}-{check['name']}", check, base, log_dir)
                r["area"] = area["name"]
                if r["status"] != "pass":
                    reasons.append(f"{area['name']}/{check['name']} {r['status']} (see {r['log']})")
            results.append(r)
            _print_check(r)
    if left_out and not reasons:
        print(f"verify: these checks passed, but the change also affects {', '.join(left_out)}. This is a partial check and no "
              f"result was recorded: run the gate without --area before you rely on it.")
        return 0
    note = "" if selected else "no check applies: the changed files affect no verification area"
    if note:
        print(f"  - {note}")
    status = "fail" if reasons else "pass"
    return _finish("verify", status, tree_start, run_id, a.profile, results, reasons,
                   {"changed_files": len(changed), "areas": [x["name"] for x in selected]}, note)


def cmd_security(a: argparse.Namespace) -> int:
    cfg = M.load_config()
    tree_start = M.tree_fingerprint("worktree")
    base = M.merge_base()
    changed = M.changed_files(base)
    run_id = a.run or M.active_run_id()
    log_dir = _log_dir(run_id, "security")
    results: List[Dict[str, Any]] = []
    reasons: List[str] = []
    warnings: List[str] = []
    print(f"security: {len(changed)} changed file(s) since {(base or 'HEAD')[:10]}")
    for check in cfg["security"].get("checks", []):
        when = check.get("when_paths")
        if when and not any(M.path_matches(f, when) for f in changed):
            r = {"name": check["name"], "status": "skipped", "blocking": check.get("blocking", True)}
        else:
            r = run_check(f"security-{check['name']}", check, base, log_dir)
            r["blocking"] = check.get("blocking", True)
            if r["status"] != "pass":
                (reasons if r["blocking"] else warnings).append(f"{check['name']} {r['status']} (see {r['log']})")
        results.append(r)
        _print_check(r)
    prod = cfg["plan_gate"].get("production_paths", [])
    touches_prod = any(M.path_matches(f, prod) for f in changed)
    risk = None
    if run_id:
        run = M.load_run(run_id)
        risk = run.get("risk")
        if risk in cfg["security"].get("require_auditor_verdict_for_risk", []):
            v = (run.get("verdicts") or {}).get("security")
            if not v:
                reasons.append(f"risk is {risk}: the security-auditor must record a verdict "
                               f"(python3 scripts/memory/mem.py run verdict security --status <pass|fail> --findings <n> --high <n>)")
            elif v.get("status") != "pass" or int(v.get("high", 0)) > 0:
                reasons.append(f"the security-auditor verdict is {v.get('status')} with {v.get('high', 0)} open HIGH finding(s)")
            elif v.get("tree") != tree_start:
                reasons.append("the security-auditor verdict was recorded for an older tree; review the latest changes and record it again")
    elif touches_prod:
        reasons.append("production code changed but there is no active run; start or resume one (mem.py run start / run use)")
    for w in warnings:
        print(f"  ! warning: {w}")
    status = "fail" if reasons else "pass"
    return _finish("security", status, tree_start, run_id, None, results, reasons,
                   {"changed_files": len(changed), "risk": risk, "warnings": warnings})


def cmd_status(a: argparse.Namespace) -> int:
    wt, head = M.tree_fingerprint("worktree"), M.tree_fingerprint("HEAD")
    rid = M.active_run_id()
    out: Dict[str, Any] = {"worktree": wt, "head": head, "active_run": rid, "gates": {}}
    for label, tree in (("worktree", wt), ("HEAD", head)):
        st = M.gate_status(tree, M.sig_ok)
        out["gates"][label] = {g: (r or {}).get("status", "missing") for g, r in st.items()}
        out["gates"][label]["verify_profile"] = (st.get("verify") or {}).get("profile")
    if rid:
        run = M.load_run(rid)
        out["run"] = {"title": run.get("title"), "risk": run.get("risk"), "phase": run.get("phase"),
                      "criteria": len(M.plan_criteria(rid)), "verdicts": run.get("verdicts", {})}
    if a.json:
        print(json.dumps(out, indent=2))
        return 0
    print(f"working tree {(wt or '?')[:10]}  HEAD tree {(head or '?')[:10]}" + ("  (clean)" if wt == head else "  (uncommitted changes)"))
    for label in ("worktree", "HEAD"):
        g = out["gates"][label]
        print(f"  {label:8} verify={g['verify']}{' (' + g['verify_profile'] + ')' if g.get('verify_profile') else ''}  security={g['security']}")
    if rid:
        r = out["run"]
        print(f"active run {rid}: {r['title']} · risk {r['risk']} · phase {r['phase']} · {r['criteria']} criteria"
              + (f" · verdicts {json.dumps(r['verdicts'])}" if r["verdicts"] else ""))
    else:
        print("no active run")
    return 0


def build_parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    v = sub.add_parser("verify", help="run the verification checks for the changed areas")
    v.add_argument("--profile", choices=["quick", "full"], default="quick")
    v.add_argument("--area", action="append", help="run this area only (repeatable), for a baseline or a quick check")
    v.add_argument("--all", action="store_true", help="run every area")
    v.add_argument("--manual-ok", action="append", metavar="AREA", help="acknowledge a manual-only area as verified")
    v.add_argument("--run", help="run id (default: active run)")
    s = sub.add_parser("security", help="run the security checks")
    s.add_argument("--run")
    st = sub.add_parser("status", help="show gate status for the working tree and HEAD")
    st.add_argument("--json", action="store_true")
    return ap


def main(argv: Optional[List[str]] = None) -> int:
    a = build_parser().parse_args(argv)
    M.ensure_layout()
    return {"verify": cmd_verify, "security": cmd_security, "status": cmd_status}[a.cmd](a)


if __name__ == "__main__":
    sys.exit(main())
