#!/usr/bin/env python3
"""Checks that the role agents match the specification they were written for.

    python3 -I scripts/security/agent_contract.py [--verbose]

fixtures/agent_contract.json holds, per role, the sentence from the original specification, the
exact tool allowlist, the preloaded skills, the write scope and the duties that sentence implies.
On top of that, every mem.py, gate.py and runner command quoted in an agent file, CLAUDE.md, a
rule, a skill or a playbook is parsed with the real argument parser, so no prompt can tell an
agent to run something that does not exist. selftest.py runs the same checks. Exit 1 on failure.
"""
from __future__ import annotations

import argparse
import contextlib
import importlib.util
import io
import json
import re
import shlex
import sys
from pathlib import Path
from typing import Any, Dict, Iterator, List, Tuple

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(ROOT / "scripts" / "memory"))
import memlib as M  # noqa: E402

CONTRACT = HERE / "fixtures" / "agent_contract.json"
PARSED = {"mem.py": "scripts/memory/mem.py", "gate.py": "scripts/memory/gate.py",
          "runner.py": "bot-adapter/runner.py", "run_agent.sh": "bot-adapter/runner.py"}
COMMAND = re.compile(r"(?:^|[\s/(])(mem\.py|gate\.py|runner\.py|run_agent\.sh)(?=\s|$)(.*)$")
FLAGGED = re.compile(r"(scripts/(?:security|memory)/[\w-]+\.py)\b(.*)$")
Row = Tuple[str, str, bool, str]


# ------------------------------------------------------------------ reading prompts
def frontmatter(path: Path) -> Dict[str, Any]:
    """Top-level frontmatter keys; block lists ('- item') become Python lists."""
    text = path.read_text(encoding="utf-8")
    if not text.startswith("---\n"):
        return {}
    fm: Dict[str, Any] = {}
    key = ""
    for line in text[4:text.find("\n---", 4)].splitlines():
        item = re.match(r"\s+-\s+(.+)$", line)
        if item and key:
            fm[key] = (fm[key] if isinstance(fm[key], list) else []) + [item.group(1).strip()]
        elif ":" in line and not line.startswith(" "):
            key, value = line.split(":", 1)
            key = key.strip()
            fm[key] = value.strip()
    return fm


def split_list(value: Any) -> List[str]:
    """'A(x, y), B' -> ['A(x, y)', 'B']; lists pass through."""
    if isinstance(value, list):
        return value
    return [x.strip() for x in re.split(r",\s*(?![^()]*\))", value or "") if x.strip()]


def code_spans(text: str) -> List[str]:
    """Code spans, fenced lines (comments dropped) and 'single-quoted' commands of a Markdown text."""
    text = re.sub(r"\\\n\s*", " ", text)
    spans: List[str] = []

    def fence(m: "re.Match[str]") -> str:
        spans.extend(re.sub(r"\s#\s.*$", "", ln) for ln in m.group(1).splitlines())
        return "\n"

    text = re.sub(r"```[\w-]*\n(.*?)```", fence, text, flags=re.S)
    for line in text.splitlines():
        spans += re.findall(r"`([^`]+)`", line)
        spans += re.findall(r"(?<!\w)'([^']+)'(?!\w)", re.sub(r"`[^`]+`", " ", line))
    return [part for s in spans for part in re.split(r"\s(?:&&|;|\|)\s", s)]


# ------------------------------------------------------------------ parsing quoted commands
class _Bad(Exception):
    pass


def _parsers() -> Dict[str, argparse.ArgumentParser]:
    out = {}
    for rel in sorted(set(PARSED.values())):
        path = ROOT / rel
        if not path.exists():
            continue
        spec = importlib.util.spec_from_file_location("contract_" + path.stem, str(path))
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        if hasattr(mod, "build_parser"):
            out[rel] = mod.build_parser()
    return out


def variants(args: str) -> Iterator[List[str]]:
    """Concrete argument lists for a documented command. <a|b> and A|B|C are alternatives, any other
    <placeholder> becomes 1 (valid as text and as a number), [optional] parts are included."""
    groups: List[List[str]] = []

    def alt(options: List[str]) -> str:
        groups.append(options)
        return f"\x00{len(groups) - 1}\x00"

    args = re.sub(r"([\"'])(?:\.\.\.|…)\1", "1", args)  # a quoted "..." is a value; a bare ... elides arguments
    args = re.sub(r"<([^<>]+)>", lambda m: alt([x.strip() for x in m.group(1).split("|")]) if "|" in m.group(1) else "1", args)
    args = args.replace("[", " ").replace("]", " ")
    args = re.sub(r"(?<![\w'\"|\\])[\w*.-]+(?:\|[\w*.-]+)+(?![\w'\"|])", lambda m: alt(m.group(0).split("|")), args)
    picks = [[0] * len(groups)]
    picks += [[j if k == i else 0 for k in range(len(groups))] for i, g in enumerate(groups) for j in range(1, len(g))]
    for pick in picks:
        yield shlex.split(re.sub(r"\x00(\d+)\x00", lambda m: groups[int(m.group(1))][pick[int(m.group(1))]], args))


def _parse(parser: argparse.ArgumentParser, argv: List[str]) -> str:
    def fail(_self: argparse.ArgumentParser, message: str) -> None:
        raise _Bad(message)

    saved = argparse.ArgumentParser.error
    argparse.ArgumentParser.error = fail  # type: ignore[assignment,method-assign]
    try:
        with contextlib.redirect_stdout(io.StringIO()):
            parser.parse_args(argv)
        return ""
    except _Bad as exc:
        return str(exc)
    except SystemExit:  # --help
        return ""
    finally:
        argparse.ArgumentParser.error = saved  # type: ignore[method-assign]


def command_problem(parser: argparse.ArgumentParser, script: str, args: str) -> str:
    """'' when every documented variant parses. A bare mention ('mem.py run start') or an elided
    command ('mem.py mistake log ...') may leave out required arguments."""
    try:
        options = list(variants(args))
    except ValueError as exc:
        return f"{script} {args}: {exc}"
    for argv in options:
        elided = any(a in ("...", "…") for a in argv)
        argv = [a for a in argv if a not in ("...", "…")]
        mention = elided or all(re.fullmatch(r"[a-z][a-z-]*", a) for a in argv)
        problem = _parse(parser, argv)
        if problem and not (mention and "required" in problem):
            return f"{script} {' '.join(argv)}: {problem}"
    return ""


# ------------------------------------------------------------------ checks
def agent_checks() -> List[Row]:
    rows: List[Row] = []

    def add(role: str, name: str, ok: Any, detail: str = "") -> None:
        rows.append((role, name, bool(ok), "" if ok else detail))

    roles = json.loads(CONTRACT.read_text(encoding="utf-8"))["roles"]
    scopes = M.load_config()["guard"].get("role_write_scopes", {})
    files = {f.stem: f for f in sorted((ROOT / ".claude" / "agents").glob("*.md"))}
    skills = {d.name: frontmatter(d / "SKILL.md") for d in sorted((ROOT / ".claude" / "skills").iterdir())
              if (d / "SKILL.md").exists()}
    user_only = {n for n, fm in skills.items() if str(fm.get("disable-model-invocation", "")).lower() == "true"}
    add("roles", "the contract covers exactly the 7 roles", tuple(roles) == M.ROLES, f"{tuple(roles)} != {M.ROLES}")
    for name in sorted(set(files) - set(roles)):
        add(name, "agent has a contract", False, "add it to fixtures/agent_contract.json or remove the file")
    for role, want in roles.items():
        if role not in files:
            add(role, "agent file exists", False, f".claude/agents/{role}.md is missing")
            continue
        text = files[role].read_text(encoding="utf-8")
        body = text[text.find("\n---", 4) + 4:]
        fm = frontmatter(files[role])
        tools, preload = split_list(fm.get("tools")), split_list(fm.get("skills"))
        add(role, "frontmatter has the name and when to use it", fm.get("name") == role and len(fm.get("description", "")) > 60)
        add(role, "explicit tool allowlist equals the contract", tools == want["tools"], f"has {tools}; contract {want['tools']}")
        add(role, "preloaded skills equal the contract", preload == want["preload"], f"has {preload}; contract {want['preload']}")
        for sk in preload:
            add(role, f"preloaded skill {sk} is installed and loadable", sk in skills and sk not in user_only)
        for sk in sorted({s for s in re.findall(r"`([a-z0-9-]+)`", body) if s in skills} - set(preload)):
            add(role, f"can load the skill it names: {sk}", "Skill" in tools and sk not in user_only,
                "not preloaded, and " + ("only the user can start it" if sk in user_only else "the Skill tool is not in its tools"))
        if want["writes"] == "plan":
            add(role, "writes are limited to the plan by the guard", role not in scopes, "remove the fixed scope")
        else:
            add(role, "write scope in agent-os.json equals the contract", scopes.get(role) == want["writes"],
                f"has {scopes.get(role)}; contract {want['writes']}")
        for duty, pattern in want["duties"].items():
            add(role, duty, re.search(pattern, body, re.I | re.M), f"nothing in the prompt matches /{pattern}/")
        _h, problem = M.parse_handoff(body, role)
        add(role, "shows a valid JSON handoff", not problem, problem)
    return rows


def _documents() -> List[Path]:
    docs = sorted((ROOT / ".claude" / "agents").glob("*.md")) + [ROOT / "CLAUDE.md"]
    docs += sorted((ROOT / ".claude" / "rules").glob("*.md")) + sorted((ROOT / ".claude" / "skills").glob("**/*.md"))
    docs += [ROOT / ".agent-memory" / "README.md", ROOT / "bot-adapter" / "README.md"]
    docs += sorted((ROOT / ".agent-memory" / "playbooks").glob("*.md"))
    return [d for d in docs if d.exists()]


def command_checks() -> List[Row]:
    rows: List[Row] = []
    parsers = _parsers()
    for rel in sorted(set(PARSED.values())):
        if (ROOT / rel).exists():
            rows.append(("commands", f"{rel} exposes its argument parser", rel in parsers, "no build_parser()"))
    pkg = ROOT / "frontend" / "package.json"
    npm = set(json.loads(pkg.read_text(encoding="utf-8")).get("scripts", {})) if pkg.exists() else set()
    for doc in _documents():
        where = doc.relative_to(ROOT).as_posix()
        ours = "/skills/" not in where  # third-party skill text may mention scripts of its own
        text = doc.read_text(encoding="utf-8")
        seen = set()
        for span in code_spans(text):
            m = COMMAND.search(span)
            if m and PARSED[m.group(1)] in parsers and (m.group(1), m.group(2)) not in seen:
                seen.add((m.group(1), m.group(2)))
                problem = command_problem(parsers[PARSED[m.group(1)]], m.group(1), m.group(2).strip())
                rows.append((where, f"{m.group(1)}{m.group(2)}"[:90], not problem, problem))
            m = FLAGGED.search(span)
            if m and m.group(1) not in PARSED.values() and (ROOT / m.group(1)).exists():
                src = (ROOT / m.group(1)).read_text(encoding="utf-8")
                for flag in re.findall(r"(?<!\S)(--[a-z][a-z-]*)", m.group(2)):
                    rows.append((where, f"{m.group(1)} {flag}", f'"{flag}"' in src, "the script has no such option"))
            for script in re.findall(r"\bnpm run ([\w:-]+)", span) if ours and npm else []:
                rows.append((where, f"npm run {script}", script in npm, "not in frontend/package.json"))
        for path in sorted(set(re.findall(r"(?<![\w/.-])((?:scripts/(?:security|memory)|bot-adapter)/[\w./-]*\w)", text))) if ours else []:
            if not path.endswith("openbot.config.json"):  # created by the user, git-ignored
                rows.append((where, f"{path} exists", (ROOT / path).exists() or bool(list(ROOT.glob(path + "*"))), "no such file"))
    return rows


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--verbose", action="store_true", help="print every check, not only failures")
    a = ap.parse_args()
    roles = json.loads(CONTRACT.read_text(encoding="utf-8"))["roles"]
    rows = agent_checks()
    for role, want in roles.items():
        mine = [r for r in rows if r[0] == role]
        good = sum(r[2] for r in mine)
        print(f"{'OK  ' if good == len(mine) else 'FAIL'} {role}: {good}/{len(mine)} checks · {want['spec']}")
        for _r, name, ok, detail in mine:
            if a.verbose or not ok:
                print(f"       {'ok  ' if ok else 'FAIL'} {name}" + (f" -> {detail}" if detail else ""))
    other = [r for r in rows if r[0] not in roles] + command_checks()
    good = sum(r[2] for r in other)
    print(f"{'OK  ' if good == len(other) else 'FAIL'} commands, options and paths quoted in prompts and docs: {good}/{len(other)}")
    for where, name, ok, detail in other:
        if a.verbose or not ok:
            print(f"       {'ok  ' if ok else 'FAIL'} {where}: {name}" + (f" -> {detail}" if detail else ""))
    return 0 if all(r[2] for r in rows + other) else 1


if __name__ == "__main__":
    sys.exit(main())
