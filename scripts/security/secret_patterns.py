"""Secret detection and redaction shared by the Agent OS hooks and scanners.

Stdlib only, Python 3.9+. Detection is regex + entropy based: it catches known
token formats and high-entropy literals assigned to secret-looking names, and
deliberately ignores placeholders (`your_key_here`, `${VAR}`, `os.environ[...]`).
"""
from __future__ import annotations

import math
import re
from typing import List, NamedTuple

# (id, pattern) — specific formats first so a match gets the most precise label.
_TOKEN_PATTERNS = [
    ("private-key", r"-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----"),
    ("aws-access-key", r"\b(?:AKIA|ASIA|AGPA|AIDA|AROA|ANPA|ANVA|AIPA)[A-Z0-9]{16}\b"),
    ("github-token", r"\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36,}\b|\bgithub_pat_[A-Za-z0-9_]{50,}\b"),
    ("gitlab-token", r"\bglpat-[A-Za-z0-9_-]{20,}\b"),
    ("slack-token", r"\bxox[abposr]-[A-Za-z0-9-]{10,}\b"),
    ("slack-webhook", r"https://hooks\.slack\.com/services/T[A-Za-z0-9_]+/B[A-Za-z0-9_]+/[A-Za-z0-9_]+"),
    ("discord-webhook", r"https://(?:ptb\.|canary\.)?discord(?:app)?\.com/api/webhooks/\d+/[A-Za-z0-9_-]{30,}"),
    ("google-api-key", r"\bAIza[0-9A-Za-z_-]{35}\b"),
    ("google-oauth-secret", r"\bGOCSPX-[A-Za-z0-9_-]{20,}\b"),
    ("stripe-live-key", r"\b(?:sk|rk)_live_[A-Za-z0-9]{20,}\b"),
    ("anthropic-key", r"\bsk-ant-[a-z]+\d{2}-[A-Za-z0-9_-]{40,}\b"),
    ("openai-key", r"\bsk-(?:proj|svcacct|admin)-[A-Za-z0-9_-]{40,}\b"),
    ("sk-api-key", r"\bsk-[A-Za-z0-9]{32,}\b"),  # DeepSeek / OpenAI-compatible resellers
    ("groq-key", r"\bgsk_[A-Za-z0-9]{40,}\b"),
    ("huggingface-token", r"\bhf_[A-Za-z0-9]{30,}\b"),
    ("npm-token", r"\bnpm_[A-Za-z0-9]{36}\b"),
    ("sendgrid-key", r"\bSG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}\b"),
    ("telegram-bot-token", r"\b\d{8,10}:AA[A-Za-z0-9_-]{32,36}\b"),
    ("jwt", r"\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b"),
    ("credential-url", r"\b(?:neo4j(?:\+s|\+ssc)?|bolt|postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqps?|https?)://[^\s:/@'\"]{1,64}:[^\s:/@'\"]{6,}@[^\s/'\"]+"),
]
TOKEN_RES = [(pid, re.compile(p)) for pid, p in _TOKEN_PATTERNS]

_SECRET_NAME = r"[A-Za-z0-9_.-]*(?:api[_-]?key|apikey|secret|token|passwd|password|private[_-]?key|access[_-]?key|client[_-]?secret|auth[_-]?key|credential)[A-Za-z0-9_.-]*"
# Quoted literal assigned to a secret-looking name (code, JSON, YAML, TOML).
QUOTED_ASSIGN = re.compile(
    r"(?i)(?P<name>" + _SECRET_NAME + r")[\"']?\s*(?::|=|:=|=>)\s*[\"'`](?P<value>[^\"'`\s]{12,})[\"'`]"
)
# Unquoted dotenv / shell style line: API_KEY=abc123...
ENV_ASSIGN = re.compile(
    r"(?im)^\s*(?:export\s+)?(?P<name>[A-Z0-9_]*(?:KEY|SECRET|TOKEN|PASSWORD|PASSWD|CREDENTIAL)[A-Z0-9_]*)\s*=\s*(?P<value>[^\s\"'#]{12,})\s*$"
)
_PLACEHOLDER = re.compile(
    r"(?i)(your|example|changeme|change_me|dummy|sample|placeholder|xxxx|\*\*\*|<[^>]*>|\$\{|\{\{|process\.env|os\.environ|getenv|import\.meta|"
    r"redacted|not[-_]?set|todo|fixme|replace|insert|fake|mock|test[-_]?(key|token|secret)|lorem|null|none|undefined|^true$|^false$)"
)


class Finding(NamedTuple):
    rule: str
    line: int
    preview: str


def shannon_entropy(value: str) -> float:
    if not value:
        return 0.0
    counts = {}
    for ch in value:
        counts[ch] = counts.get(ch, 0) + 1
    n = len(value)
    return -sum((c / n) * math.log2(c / n) for c in counts.values())


def _looks_secret_value(value: str) -> bool:
    if _PLACEHOLDER.search(value):
        return False
    if len(set(value)) < 6:
        return False
    if value.startswith(("$", "%", "@", "/", "./", "http://localhost", "http://127.")):
        return False
    if re.fullmatch(r"[a-z_][a-z0-9_]*(\.[a-z_][a-z0-9_]*)+", value):  # dotted identifiers / attribute access
        return False
    if re.search(r"[(){}\[\],;<>]", value):  # code (calls, tuples, generics), not a credential
        return False
    if re.fullmatch(r"[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+", value):  # the NAME of an env var, e.g. token_env = "GITHUB_TOKEN"
        return False
    return shannon_entropy(value) >= 3.3


def mask(value: str) -> str:
    value = value.strip()
    if len(value) <= 8:
        return "*" * len(value)
    return value[:4] + "…" + "*" * 4 + f"({len(value)} chars)"


def find_secrets(text: str) -> List[Finding]:
    """Return findings with 1-based line numbers and masked previews."""
    findings: List[Finding] = []
    seen = set()

    def add(rule: str, start: int, raw: str) -> None:
        line = text.count("\n", 0, start) + 1
        key = (rule, line)
        if key not in seen:
            seen.add(key)
            findings.append(Finding(rule, line, mask(raw)))

    for rule, rx in TOKEN_RES:
        for m in rx.finditer(text):
            raw = m.group(0)
            if rule == "credential-url" and _PLACEHOLDER.search(raw):
                continue
            add(rule, m.start(), raw)
    for rx in (QUOTED_ASSIGN, ENV_ASSIGN):
        for m in rx.finditer(text):
            value = m.group("value")
            if _looks_secret_value(value):
                add("assigned-secret:" + m.group("name").lower()[:40], m.start("value"), value)
    findings.sort(key=lambda f: f.line)
    return findings


def redact(text: str) -> str:
    """Replace anything secret-looking with a [REDACTED:<rule>] marker."""
    if not text:
        return text
    for rule, rx in TOKEN_RES:
        text = rx.sub("[REDACTED:" + rule + "]", text)

    def _sub(m: "re.Match[str]") -> str:
        value = m.group("value")
        if not _looks_secret_value(value):
            return m.group(0)
        s, e = m.span("value")
        base = m.start(0)
        whole = m.group(0)
        return whole[: s - base] + "[REDACTED]" + whole[e - base:]

    text = QUOTED_ASSIGN.sub(_sub, text)
    text = ENV_ASSIGN.sub(_sub, text)
    return text
