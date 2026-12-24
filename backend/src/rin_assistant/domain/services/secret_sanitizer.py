"""Secret & Credential Redaction Service for Historical Chat Exports."""

from __future__ import annotations

import re

_REDACTED = "[REDACTED_SECRET]"

_SECRET_RULES: tuple[tuple[re.Pattern[str], str], ...] = (
    # PEM private keys
    (
        re.compile(r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----"),
        _REDACTED,
    ),
    # Anthropic / OpenAI / Google / GitHub / AWS / Slack keys
    (re.compile(r"\bsk-ant-[A-Za-z0-9_-]{16,}\b"), _REDACTED),
    (re.compile(r"\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{20,}\b"), _REDACTED),
    (re.compile(r"\bAIza[0-9A-Za-z_-]{20,}\b"), _REDACTED),
    (re.compile(r"\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b"), _REDACTED),
    (re.compile(r"\bgithub_pat_[A-Za-z0-9_]{20,}\b"), _REDACTED),
    (re.compile(r"\bAKIA[0-9A-Z]{16}\b"), _REDACTED),
    (re.compile(r"\bxox[baprs]-[0-9A-Za-z-]{10,}\b"), _REDACTED),
    # Groq / Hugging Face / GitLab / xAI / Stripe keys and Telegram bot tokens
    (re.compile(r"\bgsk_[A-Za-z0-9]{20,}\b"), _REDACTED),
    (re.compile(r"\bhf_[A-Za-z0-9]{30,}\b"), _REDACTED),
    (re.compile(r"\bglpat-[A-Za-z0-9_-]{20,}\b"), _REDACTED),
    (re.compile(r"\bxai-[A-Za-z0-9]{20,}\b"), _REDACTED),
    (re.compile(r"\b(?:sk|rk)_live_[A-Za-z0-9]{20,}\b"), _REDACTED),
    (re.compile(r"\b\d{8,10}:AA[A-Za-z0-9_-]{30,}\b"), _REDACTED),
    # Bearer JWTs / raw JWTs
    (re.compile(r"\bBearer\s+eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b", re.IGNORECASE), f"Bearer {_REDACTED}"),
    (re.compile(r"\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b"), _REDACTED),
    # Database / Neo4j / URI credentials: scheme://user:password@host
    (re.compile(r"([a-zA-Z][a-zA-Z0-9+.-]*://[^:\s/@]+:)([^@\s]+)(@)"), rf"\g<1>{_REDACTED}\g<3>"),
    # Explicit key/password/token/secret assignments
    (
        re.compile(
            r"(?i)\b((?:api_?key|secret_?key|access_?token|auth_?token|password|passwd|neo4j_password|google_api_key|openai_api_key)\s*[:=]\s*['\"]?)([^\s'\",;]{8,})(['\"]?)"
        ),
        rf"\g<1>{_REDACTED}\g<3>",
    ),
)


def sanitize_secrets(text: str) -> str:
    """Redacts API keys, passwords, JWTs, private keys, and URL credentials from text."""
    if not text:
        return text
    cleaned = text
    for pattern, replacement in _SECRET_RULES:
        cleaned = pattern.sub(replacement, cleaned)
    return cleaned


# Documents and commit messages show setup steps, so they carry credential formats chats rarely do.
# Kept apart from ``_SECRET_RULES``: changing those would re-embed every stored chat.
_DOCUMENT_RULES: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"\bshp(?:at|ca|pa|ss|tka)_[A-Fa-f0-9]{16,}\b"), _REDACTED),
    (re.compile(r"https://hooks\.slack\.com/services/\S+"), _REDACTED),
    (re.compile(r"https://(?:ptb\.|canary\.)?discord(?:app)?\.com/api/webhooks/\S+"), _REDACTED),
    (re.compile(r"https://script\.google\.com/macros/s/[A-Za-z0-9_-]{20,}\S*"), _REDACTED),
    (re.compile(r"\bGOCSPX-[A-Za-z0-9_-]{16,}"), _REDACTED),
    (re.compile(r"\bya29\.[A-Za-z0-9_-]{20,}"), _REDACTED),
    (re.compile(r"\bnpm_[A-Za-z0-9]{30,}\b"), _REDACTED),
    (re.compile(r"\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}"), _REDACTED),
    (re.compile(r"\b(?:AKIA|ASIA|AROA|AIDA)[A-Z0-9]{16}\b"), _REDACTED),
    # NAME_WITH_KEY=value, in any case and with any prefix. A value without a digit is a word or a
    # placeholder ("your-token-here"), which is worth keeping because it explains the setup.
    (
        re.compile(
            r"(?i)\b([\w-]*(?:key|token|secret|passwd|password|pwd|credential|pin)[\w-]*[`'\"]?\s*[:=]\s*[`'\"]?)"
            r"(?=[^\s`'\",;]*\d)(?!\d{1,3}\b)(?!process\.|os\.|env\.|\$|<|\[REDACTED|https?:)([^\s`'\",;(){}]{6,})"
        ),
        rf"\g<1>{_REDACTED}",
    ),
)


def sanitize_document(text: str) -> str:
    """``sanitize_secrets`` plus the formats that turn up in project documentation."""
    cleaned = sanitize_secrets(text)
    for pattern, replacement in _DOCUMENT_RULES:
        cleaned = pattern.sub(replacement, cleaned)
    return cleaned
