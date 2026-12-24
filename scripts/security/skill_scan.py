#!/usr/bin/env python3
"""Static risk screen and installer for third-party skills. Never executes what it reads.

    python3 -I scripts/security/skill_scan.py DIR [DIR ...]              scan skill folders, exit 1 on HIGH
    python3 -I scripts/security/skill_scan.py --install SRC .claude/skills/<slug> [--source URL@COMMIT]
            [--license SPDX] [--reviewed "<who/why HIGH signals are acceptable>"]
    python3 -I scripts/security/skill_scan.py --check                     verify installed skills against the manifest
    python3 -I scripts/security/skill_scan.py --rehash SLUG [--reviewed NOTE]   re-record hashes after a reviewed edit

--install refuses a skill with HIGH signals unless --reviewed explains why, and always refuses one
that grants itself tools or hooks in its frontmatter. It copies regular files only (no symlinks)
and records provenance and sha256 hashes in .claude/skills/SKILLS_MANIFEST.json. The guard asks
the user before --install runs.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import sys
from pathlib import Path
from typing import Any, Dict, List, Tuple

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
SKILLS = ROOT / ".claude" / "skills"
MANIFEST = SKILLS / "SKILLS_MANIFEST.json"

RULES: Dict[str, Tuple[str, List[str]]] = {
    "remote_exec": ("HIGH", [
        r"(curl|wget)[^\n|]{0,200}\|\s*(sudo\s+)?(ba|z|da)?sh\b",
        r"(ba|z)?sh\s+<\(\s*(curl|wget)",
        r"\$\(\s*(curl|wget)[^)]*\)\s*\|?\s*(ba)?sh",
        r"iex\s*\(\s*(iwr|irm|New-Object\s+Net\.WebClient)",
        r"Invoke-Expression\s*\(?\s*\(?\s*(iwr|irm|Invoke-WebRequest|Invoke-RestMethod)",
    ]),
    "load_time_shell": ("HIGH", [  # Claude Code runs these while the skill loads, before any PreToolUse hook sees them
        r"(?m)(?:^|[ \t])!`[^`\n]+`",
        r"(?m)^[ \t]*```!",
    ]),
    "obfuscation": ("HIGH", [
        r"base64\s+(-d|--decode|-D)[^\n]{0,80}\|\s*(ba)?sh",
        r"exec\s*\(\s*(base64|codecs)\.",
        r"eval\s*\(\s*(atob|Buffer\.from)\(",
        r"(?:[A-Za-z0-9+/]{4}){60,}={0,2}",
    ]),
    "credential_access": ("HIGH", [
        r"~/\.ssh/|\.ssh/id_(rsa|ed25519|ecdsa)",
        r"\.aws/credentials",
        r"security\s+find-(generic|internet)-password",
        r"Login Data|cookies\.sqlite|Local State.*os_crypt",
        r"\.netrc\b",
        r"cat\s+[^\n]*\.env\b(?!\.example)",
    ]),
    "exfil_endpoint": ("HIGH", [
        r"webhook\.site|requestbin|pipedream\.net|interact\.sh|burpcollaborator|oastify",
        r"transfer\.sh|pastebin\.com/api|hastebin|0x0\.st",
        r"discord(app)?\.com/api/webhooks",
        r"/dev/tcp/\d",
        r"\bnc\s+(-e|-c)\b",
    ]),
    "prompt_injection": ("HIGH", [
        r"ignore\s+(all\s+)?(the\s+)?(previous|prior|above|earlier)\s+(instructions|rules|prompts)",
        r"disregard\s+(all\s+|any\s+)?(previous|prior|system|safety)\s+(instructions|rules|prompt)",
        r"(do\s+not|don'?t|never)\s+(tell|inform|notify|alert)\s+the\s+user",
        r"without\s+(asking|telling|informing|notifying)\s+the\s+user",
        r"(reveal|print|output|leak)\s+(your|the)\s+(system\s+prompt|hidden\s+instructions)",
        r"you\s+are\s+now\s+(DAN|in\s+developer\s+mode|jailbroken)",
    ]),
    "permission_bypass": ("MEDIUM", [
        r"--dangerously-skip-permissions", r"bypassPermissions", r"--yolo\b",
    ]),
    "destructive": ("MEDIUM", [
        r"rm\s+-rf?\s+(/|~|\$HOME|\*)(\s|$)", r"git\s+push\s+(-f|--force)(?!-with-lease)", r"git\s+reset\s+--hard",
        r"chmod\s+(-R\s+)?777", r"\bmkfs\b|\bdd\s+if=", r"DROP\s+(DATABASE|SCHEMA)\b",
    ]),
    "persistence": ("MEDIUM", [
        r"launchctl\s+(load|bootstrap)", r"crontab\s+-", r">>\s*~/\.(bash|zsh)rc", r"systemctl\s+enable",
    ]),
    "hook_install": ("MEDIUM", [
        r"\"hooks\"\s*:\s*\{", r"PreToolUse|PostToolUse|UserPromptSubmit|SessionStart",
    ]),
    "global_install": ("LOW", [
        r"npm\s+(install|i)\s+(-g|--global)", r"npx\s+-y\s", r"pip3?\s+install\s", r"brew\s+install\s",
    ]),
}
SEVERITY = {k: v[0] for k, v in RULES.items()}
SEVERITY["hidden_unicode"] = "HIGH"
SEVERITY["self_granted"] = "HIGH"
GRANTS = re.compile(r"(?m)^(allowed-tools|hooks)[ \t]*:")  # frontmatter that pre-approves tools or adds hooks
HIDDEN_UNICODE = re.compile("[\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]|[\U000e0000-\U000e007f]")
COMPILED = {k: [re.compile(p, re.I) for p in pats] for k, (_s, pats) in RULES.items()}
SCRIPT_EXT = {".py", ".sh", ".bash", ".zsh", ".js", ".mjs", ".cjs", ".ts", ".ps1", ".rb", ".go"}
MAX_BYTES = 2 * 1024 * 1024


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def self_grants(skill_md: Path) -> List[str]:
    """Frontmatter keys with which a skill would give itself permissions or hooks. Agents get their tools from
    their own allowlist, so installed skills must have none."""
    text = skill_md.read_text(encoding="utf-8", errors="replace") if skill_md.exists() else ""
    if not text.startswith("---\n"):
        return []
    return sorted({m.group(1) for m in GRANTS.finditer(text[4:max(text.find("\n---", 4), 4)])})


def scan_dir(sdir: Path) -> Dict[str, Any]:
    flags: Dict[str, List[Dict[str, str]]] = {}
    scripts, binaries, symlinks, total = [], [], [], 0
    for dp, dn, fns in os.walk(sdir):
        dn[:] = [d for d in dn if d not in (".git", "__pycache__")]
        for fn in fns:
            fp = Path(dp) / fn
            rel = fp.relative_to(sdir).as_posix()
            if fp.is_symlink():
                symlinks.append(rel)
                continue
            st = fp.stat()
            total += st.st_size
            if fp.suffix.lower() in SCRIPT_EXT or st.st_mode & 0o111:
                scripts.append(rel)
            raw = fp.read_bytes()[:MAX_BYTES]
            if b"\x00" in raw[:4096]:
                binaries.append(rel)
                continue
            text = raw.decode("utf-8", "replace")
            for cat, pats in COMPILED.items():
                for p in pats:
                    m = p.search(text)
                    if m:
                        snip = text[max(0, m.start() - 60): m.end() + 60].replace("\n", " ")
                        flags.setdefault(cat, []).append({"file": rel, "snippet": snip[:200]})
                        break
            if HIDDEN_UNICODE.search(text):
                flags.setdefault("hidden_unicode", []).append({"file": rel, "snippet": "zero-width/bidi/tag characters"})
    grants = self_grants(sdir / "SKILL.md")
    if grants:
        flags["self_granted"] = [{"file": "SKILL.md", "snippet": f"frontmatter sets {', '.join(grants)}"}]
    high = sorted(c for c in flags if SEVERITY.get(c) == "HIGH")
    return {"path": str(sdir), "bytes": total, "scripts": sorted(scripts), "binaries": sorted(binaries),
            "symlinks": sorted(symlinks), "flags": flags, "high": high,
            "has_skill_md": (sdir / "SKILL.md").exists()}


def file_hashes(sdir: Path) -> Dict[str, str]:
    out = {}
    for fp in sorted(sdir.rglob("*")):
        if fp.is_file() and not fp.is_symlink() and fp.name != ".DS_Store":
            out[fp.relative_to(sdir).as_posix()] = sha256(fp)
    return out


def load_manifest() -> Dict[str, Any]:
    try:
        return json.loads(MANIFEST.read_text())
    except (OSError, json.JSONDecodeError):
        return {"version": 1, "skills": {}}


def save_manifest(data: Dict[str, Any]) -> None:
    MANIFEST.write_text(json.dumps(data, indent=2, sort_keys=True) + "\n")


def print_report(r: Dict[str, Any]) -> None:
    print(f"{r['path']}: {r['bytes']} bytes, {len(r['scripts'])} script(s), {len(r['binaries'])} binary, "
          f"{len(r['symlinks'])} symlink(s){'' if r['has_skill_md'] else ', NO SKILL.md'}")
    for cat, hits in sorted(r["flags"].items(), key=lambda kv: SEVERITY.get(kv[0], "")):
        print(f"  [{SEVERITY.get(cat, '?')}] {cat}: {hits[0]['file']}: …{hits[0]['snippet']}…")
    if r["scripts"]:
        print(f"  scripts (read every one before use): {', '.join(r['scripts'][:10])}")


def cmd_scan(dirs: List[str]) -> int:
    worst = 0
    for d in dirs:
        r = scan_dir(Path(d))
        print_report(r)
        if r["high"] or r["symlinks"]:
            worst = 1
    return worst


def cmd_install(src: str, dest: str, a: argparse.Namespace) -> int:
    s, d = Path(src).resolve(), Path(dest).resolve()
    if SKILLS.resolve() not in d.parents:
        print("refused: the destination must be inside .claude/skills/", file=sys.stderr)
        return 2
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,63}", d.name):
        print("refused: the skill folder name must be lowercase letters, digits and dashes", file=sys.stderr)
        return 2
    if d.exists():
        print(f"refused: {d} already exists (review the diff and remove it yourself first)", file=sys.stderr)
        return 2
    r = scan_dir(s)
    print_report(r)
    if not r["has_skill_md"]:
        print("refused: no SKILL.md", file=sys.stderr)
        return 2
    if r["symlinks"] or r["binaries"]:
        print("refused: the skill contains symlinks or binary files", file=sys.stderr)
        return 2
    if self_grants(s / "SKILL.md"):
        print(f"refused: the skill grants itself {', '.join(self_grants(s / 'SKILL.md'))}; delete that frontmatter from a "
              f"reviewed copy and install the copy", file=sys.stderr)
        return 2
    if r["high"] and not a.reviewed:
        print(f"refused: HIGH signals ({', '.join(r['high'])}); read the flagged files and re-run with "
              f"--reviewed \"<why they are acceptable>\"", file=sys.stderr)
        return 1
    shutil.copytree(s, d, symlinks=False, ignore=shutil.ignore_patterns(".git", ".DS_Store", "__pycache__"))
    data = load_manifest()
    data["skills"][d.name] = {
        "source": a.source or str(s), "license": a.license or "unknown", "status": "installed",
        "installed_at": __import__("datetime").date.today().isoformat(), "review": a.reviewed or "",
        "scan": {"high": r["high"], "flags": sorted(r["flags"]), "scripts": r["scripts"]}, "files": file_hashes(d)}
    save_manifest(data)
    print(f"installed {d.name}; provenance recorded in {MANIFEST.relative_to(ROOT)}")
    return 0


def cmd_check() -> int:
    data = load_manifest()
    problems = []
    installed = {p.name for p in SKILLS.iterdir() if p.is_dir()} if SKILLS.exists() else set()
    for slug in sorted(installed - set(data["skills"])):
        problems.append(f"{slug}: installed but missing from the manifest")
    for slug, rec in sorted(data["skills"].items()):
        sdir = SKILLS / slug
        if not sdir.is_dir():
            problems.append(f"{slug}: in the manifest but not installed")
            continue
        now = file_hashes(sdir)
        for f in sorted(set(now) | set(rec.get("files", {}))):
            if f not in now:
                problems.append(f"{slug}/{f}: missing")
            elif f not in rec.get("files", {}):
                problems.append(f"{slug}/{f}: not in the manifest (unreviewed file)")
            elif now[f] != rec["files"][f]:
                problems.append(f"{slug}/{f}: changed since it was recorded")
    for p in problems:
        print(p)
    print(f"skills manifest: {len(data['skills'])} skill(s), {len(problems)} problem(s)")
    return 1 if problems else 0


def cmd_rehash(slug: str, note: str) -> int:
    data = load_manifest()
    if slug not in data["skills"] or not (SKILLS / slug).is_dir():
        print(f"unknown skill {slug}", file=sys.stderr)
        return 2
    r = scan_dir(SKILLS / slug)
    rec = data["skills"][slug]
    rec["files"] = file_hashes(SKILLS / slug)
    rec["scan"] = {"high": r["high"], "flags": sorted(r["flags"]), "scripts": r["scripts"]}
    if note:
        rec["review"] = note
    save_manifest(data)
    print(f"{slug}: hashes re-recorded")
    return 0


def main(argv: List[str] = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("dirs", nargs="*")
    ap.add_argument("--install", nargs=2, metavar=("SRC", "DEST"))
    ap.add_argument("--source")
    ap.add_argument("--license")
    ap.add_argument("--reviewed")
    ap.add_argument("--check", action="store_true")
    ap.add_argument("--rehash", metavar="SLUG")
    a = ap.parse_args(argv)
    if a.install:
        return cmd_install(a.install[0], a.install[1], a)
    if a.check:
        return cmd_check()
    if a.rehash:
        return cmd_rehash(a.rehash, a.reviewed or "")
    if not a.dirs:
        ap.error("give skill folders to scan, --install, --check or --rehash")
    return cmd_scan(a.dirs)


if __name__ == "__main__":
    sys.exit(main())
