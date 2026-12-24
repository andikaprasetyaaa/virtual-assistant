#!/usr/bin/env python3
"""Scan files for committed-looking secrets. Exit 1 when anything is found.

    python3 -I scripts/security/secret_scan.py [PATH ...]          files or directories
    python3 -I scripts/security/secret_scan.py --diff origin/main  files changed since a ref + untracked
    python3 -I scripts/security/secret_scan.py --staged            files in the index

Values are never printed in full: each finding shows the rule, file, line and a
masked preview. A line containing `agent-os: allow-secret` is skipped. A secret
*file* (.env, keys) that git would track is reported without reading it.
"""
from __future__ import annotations

import argparse
import fnmatch
import json
import os
import subprocess
import sys
from pathlib import Path
from typing import Dict, List

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE.parent / "memory"))
import memlib as M  # noqa: E402
from guard_rules import is_secret_path  # noqa: E402
from secret_patterns import find_secrets  # noqa: E402

ALLOW_MARKERS = ("agent-os: allow-secret", "pragma: allowlist secret")
SKIP_DIRS = {".git", "node_modules", ".venv", "venv", "__pycache__", "dist", "build", ".wrangler", ".agent-memory",
             ".pytest_cache", ".ruff_cache", ".mypy_cache", ".gradle", ".build"}
MAX_BYTES = 2_000_000


def _git(*args: str) -> List[str]:
    r = subprocess.run(["git", *args], cwd=str(M.ROOT), capture_output=True, text=True)
    return [x for x in r.stdout.splitlines() if x] if r.returncode == 0 else []


def collect(a: argparse.Namespace) -> List[Path]:
    files: List[Path] = []
    if a.diff:
        names = set(_git("diff", "--name-only", a.diff)) | set(_git("ls-files", "--others", "--exclude-standard"))
        files += [M.ROOT / n for n in sorted(names)]
    if a.staged:
        files += [M.ROOT / n for n in _git("diff", "--cached", "--name-only")]
    for p in a.paths:
        pp = Path(p)
        if pp.is_dir():
            for dp, dn, fn in os.walk(pp):
                dn[:] = [d for d in dn if d not in SKIP_DIRS]
                files += [Path(dp) / f for f in fn]
        else:
            files.append(pp)
    seen, out = set(), []
    for f in files:
        key = str(f.resolve()) if f.exists() else str(f)
        if key not in seen:
            seen.add(key)
            out.append(f)
    return out


def scan_file(path: Path, ignore: List[str]) -> List[Dict[str, object]]:
    rel = M.rel(str(path)) or str(path)
    if any(fnmatch.fnmatch(rel, pat) for pat in ignore):
        return []
    if not path.is_file():
        return []
    if is_secret_path(rel):
        return [{"file": rel, "line": 0, "rule": "secret-file", "preview": "secret file is not git-ignored"}]
    try:
        if path.stat().st_size > MAX_BYTES:
            return []
        raw = path.read_bytes()
    except OSError:
        return []
    if b"\x00" in raw[:8192]:
        return []
    text = raw.decode("utf-8", "replace")
    lines = text.splitlines()
    out = []
    for f in find_secrets(text):
        if 0 < f.line <= len(lines) and any(mk in lines[f.line - 1] for mk in ALLOW_MARKERS):
            continue
        out.append({"file": rel, "line": f.line, "rule": f.rule, "preview": f.preview})
    return out


def main(argv: List[str] = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("paths", nargs="*")
    ap.add_argument("--diff", metavar="REF")
    ap.add_argument("--staged", action="store_true")
    ap.add_argument("--json", action="store_true")
    a = ap.parse_args(argv)
    if not (a.paths or a.diff or a.staged):
        ap.error("give paths, --diff REF or --staged")
    ignore = list(M.load_config()["security"].get("secret_scan_ignore", []) or [])
    files = collect(a)
    findings = [f for p in files for f in scan_file(p, ignore)]
    if a.json:
        print(json.dumps({"files": len(files), "findings": findings}, indent=2))
    else:
        for f in findings:
            print(f"{f['file']}:{f['line']}: {f['rule']} {f['preview']}")
        print(f"secret scan: {len(files)} file(s), {len(findings)} finding(s)")
    return 1 if findings else 0


if __name__ == "__main__":
    sys.exit(main())
