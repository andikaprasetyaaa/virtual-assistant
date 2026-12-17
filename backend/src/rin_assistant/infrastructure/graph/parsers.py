"""Multi-AI Chat Export Parsers (ChatGPT, Claude, Gemini, Markdown, Generic JSON, ZIP)."""

from __future__ import annotations

import hashlib
import html
import io
import json
import re
import zipfile
from datetime import UTC, datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from rin_assistant.domain.entities.knowledge_graph import (
    AISource,
    NormalizedConversation,
    NormalizedMessage,
)

_HTML_TAG_RE = re.compile(r"<[^>]+>")
_MD_ROLE_RE = re.compile(
    r"^(?:#{1,4}\s*|\*\*)?(User|Human|You|Assistant|Claude|ChatGPT|Gemini|Model)(?:\*\*)?\s*:\s*(.*)$",
    re.IGNORECASE,
)


def _parse_timestamp(raw: Any) -> datetime | None:
    if raw is None or raw == "":
        return None
    if isinstance(raw, (int, float)):
        # Handle milliseconds vs seconds
        ts = float(raw)
        if ts > 1e12:
            ts /= 1000.0
        try:
            return datetime.fromtimestamp(ts, tz=UTC)
        except (OSError, ValueError):
            return None
    if isinstance(raw, str):
        s = raw.strip()
        if not s:
            return None
        if s.endswith("Z"):
            s = s[:-1] + "+00:00"
        try:
            dt = datetime.fromisoformat(s)
            return dt if dt.tzinfo else dt.replace(tzinfo=UTC)
        except ValueError:
            return None
    return None


def _strip_html(raw: str) -> str:
    text = _HTML_TAG_RE.sub(" ", raw)
    return re.sub(r"[ \t]+", " ", html.unescape(text)).strip()


def _normalize_role(raw: Any) -> str:
    val = str(raw or "").strip().lower()
    if val in {"user", "human", "you", "prompt"}:
        return "user"
    if val in {"assistant", "model", "claude", "chatgpt", "gemini", "ai", "bot"}:
        return "assistant"
    if val in {"system", "developer"}:
        return "system"
    return "user" if "user" in val or "human" in val else "assistant"


def _resolve_source_hint(hint: str) -> AISource | None:
    cleaned = hint.strip().lower()
    if not cleaned or cleaned == "auto":
        return None
    mapping = {
        "chatgpt": AISource.CHATGPT,
        "openai": AISource.CHATGPT,
        "claude": AISource.CLAUDE,
        "anthropic": AISource.CLAUDE,
        "gemini": AISource.GEMINI,
        "bard": AISource.GEMINI,
        "google": AISource.GEMINI,
        "deepseek": AISource.DEEPSEEK,
        "perplexity": AISource.PERPLEXITY,
        "markdown": AISource.MARKDOWN,
        "md": AISource.MARKDOWN,
        "generic": AISource.GENERIC_JSON,
        "generic_json": AISource.GENERIC_JSON,
        "json": AISource.GENERIC_JSON,
    }
    return mapping.get(cleaned)


def _extract_text_blocks(content: Any) -> str:
    if isinstance(content, str):
        return content.strip()
    if isinstance(content, list):
        parts: list[str] = []
        for item in content:
            if isinstance(item, str) and item.strip():
                parts.append(item.strip())
            elif isinstance(item, dict):
                item_type = str(item.get("type", "")).lower()
                if item_type in {"", "text", "output_text", "input_text"} and item.get("text"):
                    parts.append(str(item["text"]).strip())
                elif item.get("content") and isinstance(item["content"], str):
                    parts.append(item["content"].strip())
        return "\n".join(p for p in parts if p)
    if isinstance(content, dict):
        if "parts" in content and isinstance(content["parts"], list):
            return _extract_text_blocks(content["parts"])
        if isinstance(content.get("text"), str):
            return content["text"].strip()
    return ""


# ---------------------------------------------------------------------------
# Dedicated Platform Parsers
# ---------------------------------------------------------------------------


def _parse_chatgpt_items(items: list[dict[str, Any]]) -> list[NormalizedConversation]:
    convs: list[NormalizedConversation] = []
    for idx, item in enumerate(items):
        mapping = item.get("mapping")
        if not isinstance(mapping, dict) or not mapping:
            continue

        # Walk active branch backwards from current_node
        ordered_nodes: list[dict[str, Any]] = []
        current_id = item.get("current_node")
        seen: set[str] = set()
        while isinstance(current_id, str) and current_id in mapping and current_id not in seen:
            seen.add(current_id)
            node = mapping[current_id]
            if isinstance(node, dict):
                ordered_nodes.append(node)
                current_id = node.get("parent")
            else:
                break
        ordered_nodes.reverse()

        if not ordered_nodes:
            ordered_nodes = [
                n for n in mapping.values() if isinstance(n, dict)
            ]
            ordered_nodes.sort(
                key=lambda n: ((n.get("message") or {}).get("create_time") or 0)
            )

        messages: list[NormalizedMessage] = []
        for node in ordered_nodes:
            msg = node.get("message")
            if not isinstance(msg, dict):
                continue
            author = msg.get("author") or {}
            raw_role = str(author.get("role") or "").lower()
            if raw_role not in {"user", "assistant"}:
                continue
            text = _extract_text_blocks(msg.get("content"))
            if not text:
                continue
            messages.append(
                NormalizedMessage(
                    role=raw_role,
                    content=text,
                    timestamp=_parse_timestamp(msg.get("create_time")),
                )
            )

        if not messages:
            continue
        ext_id = str(item.get("id") or item.get("conversation_id") or f"chatgpt-{idx}")
        title = str(item.get("title") or "ChatGPT Conversation").strip() or "ChatGPT Conversation"
        convs.append(
            NormalizedConversation(
                source_ai=AISource.CHATGPT,
                external_id=ext_id,
                title=title,
                messages=messages,
                created_at=_parse_timestamp(item.get("create_time")),
                updated_at=_parse_timestamp(item.get("update_time")),
            )
        )
    return convs


def _parse_claude_items(items: list[dict[str, Any]]) -> list[NormalizedConversation]:
    convs: list[NormalizedConversation] = []
    for idx, item in enumerate(items):
        raw_msgs = item.get("chat_messages")
        if not isinstance(raw_msgs, list):
            continue
        messages: list[NormalizedMessage] = []
        for m in raw_msgs:
            if not isinstance(m, dict):
                continue
            sender = _normalize_role(m.get("sender") or m.get("role"))
            text = _extract_text_blocks(m.get("text") or m.get("content"))
            att_texts = [
                str(att.get("extracted_content") or "").strip()
                for att in (m.get("attachments") or [])
                if isinstance(att, dict) and att.get("extracted_content")
            ]
            combined = "\n\n".join(p for p in [text, *att_texts] if p).strip()
            if not combined:
                continue
            messages.append(
                NormalizedMessage(
                    role=sender,
                    content=combined,
                    timestamp=_parse_timestamp(m.get("created_at")),
                )
            )
        if not messages:
            continue
        ext_id = str(item.get("uuid") or item.get("id") or f"claude-{idx}")
        title = str(item.get("name") or item.get("title") or "Claude Conversation").strip() or "Claude Conversation"
        convs.append(
            NormalizedConversation(
                source_ai=AISource.CLAUDE,
                external_id=ext_id,
                title=title,
                messages=messages,
                created_at=_parse_timestamp(item.get("created_at")),
                updated_at=_parse_timestamp(item.get("updated_at")),
                metadata={"data_kind": "claude_conversation"},
            )
        )
    return convs


def _parse_claude_projects(items: list[dict[str, Any]]) -> list[NormalizedConversation]:
    """Parses Anthropic Claude `projects.json` exports into high-signal project documents."""
    convs: list[NormalizedConversation] = []
    for idx, proj in enumerate(items):
        if not isinstance(proj, dict):
            continue
        name = str(proj.get("name") or f"Claude Project #{idx + 1}").strip()
        desc = str(proj.get("description") or "").strip()
        prompt_tpl = str(proj.get("prompt_template") or "").strip()
        sections: list[str] = [f"Project Name: {name}"]
        if desc:
            sections.append(f"Description: {desc}")
        if prompt_tpl:
            sections.append(f"Custom Instructions / Prompt Template:\n{prompt_tpl}")

        for doc in proj.get("docs") or []:
            if not isinstance(doc, dict):
                continue
            dname = str(doc.get("filename") or "Project Doc").strip()
            dcontent = str(doc.get("content") or "").strip()
            if dcontent:
                sections.append(f"Document [{dname}]:\n{dcontent}")

        body = "\n\n".join(sections).strip()
        if len(body) < 40 or (not desc and not prompt_tpl and not proj.get("docs")):
            continue
        ext_id = f"proj:{proj.get('uuid') or hashlib.sha256(name.encode()).hexdigest()[:12]}"
        convs.append(
            NormalizedConversation(
                source_ai=AISource.CLAUDE,
                external_id=ext_id,
                title=f"Claude Project: {name}",
                messages=[NormalizedMessage(role="user", content=body, timestamp=_parse_timestamp(proj.get("created_at")))],
                created_at=_parse_timestamp(proj.get("created_at")),
                updated_at=_parse_timestamp(proj.get("updated_at")),
                metadata={"single_doc": True, "data_kind": "claude_project"},
            )
        )
    return convs


def _parse_claude_memories(data: Any) -> list[NormalizedConversation]:
    """Parses Anthropic Claude `memories.json` (`conversations_memory` / `project_memories`)."""
    entries = data if isinstance(data, list) else [data] if isinstance(data, dict) else []
    convs: list[NormalizedConversation] = []
    for idx, entry in enumerate(entries):
        if not isinstance(entry, dict):
            continue
        conv_mem = str(entry.get("conversations_memory") or "").strip()
        if conv_mem:
            ext_id = f"mem:conversations:{entry.get('account_uuid') or idx}"
            convs.append(
                NormalizedConversation(
                    source_ai=AISource.CLAUDE,
                    external_id=ext_id,
                    title="Claude Long-Term Conversations Memory",
                    messages=[NormalizedMessage(role="user", content=conv_mem)],
                    metadata={"single_doc": True, "data_kind": "claude_memory"},
                )
            )
        proj_mems = entry.get("project_memories")
        if isinstance(proj_mems, dict):
            for proj_uuid, mem_text in proj_mems.items():
                text = str(mem_text or "").strip()
                if not text:
                    continue
                convs.append(
                    NormalizedConversation(
                        source_ai=AISource.CLAUDE,
                        external_id=f"mem:proj:{proj_uuid}",
                        title=f"Claude Project Memory ({str(proj_uuid)[:8]})",
                        messages=[NormalizedMessage(role="user", content=text)],
                        metadata={"single_doc": True, "data_kind": "claude_project_memory"},
                    )
                )
    return convs


def _looks_like_claude_users_pii(items: list[dict[str, Any]]) -> bool:
    return bool(items) and all(
        ("email_address" in i or "verified_phone_number" in i)
        and "chat_messages" not in i
        and "docs" not in i
        and "conversations_memory" not in i
        for i in items
    )


def _parse_claude_json(parsed: Any, filename: str) -> list[NormalizedConversation]:
    items = parsed if isinstance(parsed, list) else parsed.get("conversations", [parsed]) if isinstance(parsed, dict) else []
    dict_items = [i for i in items if isinstance(i, dict)]
    if _looks_like_claude_users_pii(dict_items):
        return []
    if any("conversations_memory" in i or "project_memories" in i for i in dict_items):
        return _parse_claude_memories(parsed)
    if any("chat_messages" in i for i in dict_items):
        return _parse_claude_items(dict_items)
    if any(("docs" in i or "prompt_template" in i) and "name" in i for i in dict_items):
        return _parse_claude_projects(dict_items)
    return _parse_generic_json(parsed, AISource.CLAUDE, filename)


def _parse_gemini_payload(data: Any, filename: str) -> list[NormalizedConversation]:
    convs: list[NormalizedConversation] = []

    # (a) Google AI Studio JSON: {"chunkedPrompt": {"chunks": [...]}}
    if isinstance(data, dict) and isinstance(data.get("chunkedPrompt"), dict):
        chunks = data["chunkedPrompt"].get("chunks") or []
        messages: list[NormalizedMessage] = []
        for ch in chunks:
            if not isinstance(ch, dict):
                continue
            text = _extract_text_blocks(ch.get("text") or ch.get("parts"))
            if not text:
                continue
            messages.append(NormalizedMessage(role=_normalize_role(ch.get("role")), content=text))
        if messages:
            stem = Path(filename).stem
            ext_id = hashlib.sha256(f"{filename}:{stem}".encode()).hexdigest()[:16]
            convs.append(
                NormalizedConversation(
                    source_ai=AISource.GEMINI,
                    external_id=ext_id,
                    title=str(data.get("title") or stem or "AI Studio Conversation"),
                    messages=messages,
                )
            )
        return convs

    # (b) Google Takeout My Activity JSON list: [{"header": "Gemini Apps", "title": "Prompted ...", "safeHtmlItem": [...], "time": ...}]
    items = data if isinstance(data, list) else [data] if isinstance(data, dict) else []
    takeout_entries = [
        it for it in items if isinstance(it, dict) and ("safeHtmlItem" in it or "subtitles" in it or "header" in it)
    ]
    if takeout_entries and any("gemini" in str(it.get("header", "")).lower() or "bard" in str(it.get("header", "")).lower() or "safeHtmlItem" in it for it in takeout_entries):
        for idx, entry in enumerate(takeout_entries):
            prompt_raw = str(entry.get("title") or "").strip()
            for prefix in ("Prompted ", "Asked "):
                if prompt_raw.startswith(prefix):
                    prompt_raw = prompt_raw[len(prefix):].strip()
            html_items = entry.get("safeHtmlItem") or []
            answer_parts = [
                _strip_html(str(h.get("html") or ""))
                for h in html_items
                if isinstance(h, dict) and h.get("html")
            ]
            answer = "\n".join(p for p in answer_parts if p)
            msgs: list[NormalizedMessage] = []
            ts = _parse_timestamp(entry.get("time"))
            if prompt_raw:
                msgs.append(NormalizedMessage(role="user", content=prompt_raw, timestamp=ts))
            if answer:
                msgs.append(NormalizedMessage(role="assistant", content=answer, timestamp=ts))
            if not msgs:
                continue
            ext_id = hashlib.sha256(f"{idx}:{prompt_raw}:{entry.get('time', '')}".encode()).hexdigest()[:16]
            convs.append(
                NormalizedConversation(
                    source_ai=AISource.GEMINI,
                    external_id=ext_id,
                    title=(prompt_raw[:72] or f"Gemini Activity #{idx + 1}"),
                    messages=msgs,
                    created_at=ts,
                )
            )
        return convs

    # (c) Generic Gemini conversations list / dict with model/user roles
    return _parse_generic_json(data, AISource.GEMINI, filename)


def _parse_generic_json(
    data: Any,
    source_ai: AISource,
    filename: str,
) -> list[NormalizedConversation]:
    if isinstance(data, dict):
        if isinstance(data.get("conversations"), list):
            items = data["conversations"]
        elif isinstance(data.get("messages"), list):
            items = [data]
        elif isinstance(data.get("history"), list):
            items = [{"title": Path(filename).stem, "messages": data["history"]}]
        else:
            items = []
    elif isinstance(data, list):
        items = data
    else:
        return []

    # Handle bare list of messages: [{"role": "user", "content": "..."}, ...]
    if items and all(isinstance(x, dict) and ("role" in x or "sender" in x) and ("content" in x or "text" in x or "parts" in x) for x in items):
        items = [{"title": Path(filename).stem, "messages": items}]

    convs: list[NormalizedConversation] = []
    for idx, item in enumerate(items):
        if not isinstance(item, dict):
            continue
        raw_msgs = item.get("messages") or item.get("turns") or item.get("history") or []
        if not isinstance(raw_msgs, list):
            continue
        messages: list[NormalizedMessage] = []
        for m in raw_msgs:
            if not isinstance(m, dict):
                continue
            role = _normalize_role(m.get("role") or m.get("sender") or m.get("author"))
            text = _extract_text_blocks(m.get("content") or m.get("text") or m.get("parts"))
            if not text:
                continue
            messages.append(
                NormalizedMessage(
                    role=role,
                    content=text,
                    timestamp=_parse_timestamp(m.get("timestamp") or m.get("created_at")),
                )
            )
        if not messages:
            continue
        title = str(item.get("title") or item.get("name") or Path(filename).stem or f"Chat #{idx + 1}").strip()
        ext_id = str(
            item.get("id")
            or item.get("uuid")
            or hashlib.sha256(f"{filename}:{idx}:{title}".encode()).hexdigest()[:16]
        )
        convs.append(
            NormalizedConversation(
                source_ai=source_ai,
                external_id=ext_id,
                title=title,
                messages=messages,
                created_at=_parse_timestamp(item.get("created_at") or item.get("create_time")),
                updated_at=_parse_timestamp(item.get("updated_at") or item.get("update_time")),
            )
        )
    return convs


def _parse_markdown_or_text(filename: str, text: str, source_ai: AISource) -> list[NormalizedConversation]:
    cleaned = text.strip()
    if not cleaned:
        return []

    messages: list[NormalizedMessage] = []
    current_role: str | None = None
    buffer: list[str] = []

    for line in cleaned.splitlines():
        match = _MD_ROLE_RE.match(line.strip())
        if match:
            if current_role is not None and buffer:
                body = "\n".join(buffer).strip()
                if body:
                    messages.append(NormalizedMessage(role=current_role, content=body))
            current_role = _normalize_role(match.group(1))
            rest = match.group(2).strip()
            buffer = [rest] if rest else []
        else:
            buffer.append(line)

    if current_role is not None and buffer:
        body = "\n".join(buffer).strip()
        if body:
            messages.append(NormalizedMessage(role=current_role, content=body))

    # If no explicit role headers exist, ingest the entire note as a single knowledge document
    if not messages:
        messages = [NormalizedMessage(role="user", content=cleaned)]

    stem = Path(filename).stem.replace("_", " ").replace("-", " ").strip() or "Markdown Note"
    ext_id = hashlib.sha256(f"{filename}:{cleaned[:256]}".encode()).hexdigest()[:16]
    return [
        NormalizedConversation(
            source_ai=source_ai,
            external_id=ext_id,
            title=stem,
            messages=messages,
        )
    ]


# ---------------------------------------------------------------------------
# Public Entrypoints with Auto-Detection & ZIP Archive Support
# ---------------------------------------------------------------------------


# ---------------------------------------------------------------------------
# Google Takeout "My Activity" HTML (Gemini Apps), any account language
# ---------------------------------------------------------------------------

_GEMINI_ACTIVITY_PRODUCTS = frozenset({"gemini apps", "aplikasi gemini", "bard"})
_ACTIVITY_PROMPT_PREFIXES = ("Meminta ", "Prompted ", "Asked ", "Bertanya ")
_ACTIVITY_BODY_MARK = 'mdl-typography--body-1">'
_ACTIVITY_RIGHT_CELL = "mdl-typography--body-1 mdl-typography--text-right"
_ACTIVITY_HEADER_RE = re.compile(r'class="mdl-typography--title">(.*?)<br', re.DOTALL)
_GEMINI_APP_LINK_RE = re.compile(r"https://gemini\.google\.com/app/([0-9A-Za-z_-]+)")
_MONTHS = {
    "jan": 1, "feb": 2, "mar": 3, "apr": 4, "mei": 5, "may": 5, "jun": 6, "jul": 7,
    "agu": 8, "agt": 8, "aug": 8, "sep": 9, "okt": 10, "oct": 10, "nov": 11, "des": 12, "dec": 12,
}
_TZ_OFFSETS = {"WIB": 7, "WITA": 8, "WIT": 9, "UTC": 0, "GMT": 0, "SGT": 8, "PST": -8, "PDT": -7}
# "16 Des 2026, 09.58.15 WITA"
_ACTIVITY_DATE_ID_RE = re.compile(
    r"<br>\s*(\d{1,2}) ([A-Za-z]{3})\.? (\d{4}), (\d{1,2})[.:](\d{2})[.:](\d{2}) ([A-Z]{2,5})\s*<br>"
)
# "Dec 16, 2026, 9:58:15 AM WITA"
_ACTIVITY_DATE_EN_RE = re.compile(
    r"<br>\s*([A-Za-z]{3})\.? (\d{1,2}), (\d{4}), (\d{1,2}):(\d{2}):(\d{2})\s*([AP]M) ([A-Z]{2,5})\s*<br>"
)


def _html_to_text(raw: str) -> str:
    """HTML answer → plain text that keeps paragraphs, list items and table cells apart."""
    text = re.sub(r"(?i)<br\s*/?>", "\n", raw)
    text = re.sub(r"(?i)</t[dh]>", " | ", text)
    text = re.sub(r"(?i)<li[^>]*>", "\n- ", text)
    text = re.sub(r"(?i)</(?:p|div|h[1-6]|tr|pre|blockquote|table|ul|ol)>", "\n", text)
    text = _HTML_TAG_RE.sub("", text)
    text = html.unescape(text).replace("\xa0", " ")
    text = re.sub(r"[ \t]+", " ", text)
    text = re.sub(r" *\n *", "\n", text)
    return re.sub(r"\n{3,}", "\n\n", text).strip()


def _activity_timestamp(body: str) -> tuple[datetime | None, int, int] | None:
    """Finds the entry's date line. Returns ``(timestamp, start, end)`` of that line in ``body``."""
    m = _ACTIVITY_DATE_ID_RE.search(body)
    if m:
        day, mon, year, hh, mm, ss, tz = m.groups()
        hour = int(hh)
    else:
        m = _ACTIVITY_DATE_EN_RE.search(body)
        if not m:
            return None
        mon, day, year, hh, mm, ss, ampm, tz = m.groups()
        hour = int(hh) % 12 + (12 if ampm == "PM" else 0)
    month = _MONTHS.get(mon.lower())
    ts: datetime | None = None
    if month:
        offset = timezone(timedelta(hours=_TZ_OFFSETS.get(tz, 0)))
        try:
            ts = datetime(int(year), month, int(day), hour, int(mm), int(ss), tzinfo=offset).astimezone(UTC)
        except ValueError:
            ts = None
    return ts, m.start(), m.end()


def looks_like_gemini_activity_html(text: str) -> bool:
    head = text[:200_000]
    return "outer-cell" in head and any(
        _html_to_text(h).lower() in _GEMINI_ACTIVITY_PRODUCTS for h in _ACTIVITY_HEADER_RE.findall(head)[:5]
    )


def _title_from_prompt(prompt: str) -> str:
    """Takeout keeps no chat titles: use the first meaningful line of the opening prompt."""
    for line in prompt.splitlines():
        line = line.strip().lstrip("-*#>• ").strip()
        if len(line) >= 12:
            return line[:80]
    flat = re.sub(r"\s+", " ", prompt).strip()
    return flat[:80] or "Gemini Chat"


def _parse_gemini_activity_html(text: str) -> list[NormalizedConversation]:
    """Google Takeout → My Activity → Gemini Apps (``MyActivity.html`` / ``AktivitasSaya.html``).

    Each entry holds one prompt and Gemini's answer, newest first. Entries are grouped back into
    conversations by their ``gemini.google.com/app/<id>`` link. Entries that are not prompts
    (deleted prompts, created canvases, other Google products) are skipped.
    """
    turns: dict[str, list[tuple[datetime | None, str, str]]] = {}
    for cell in text.split('<div class="outer-cell')[1:]:
        header = _ACTIVITY_HEADER_RE.search(cell)
        if not header or _html_to_text(header.group(1)).lower() not in _GEMINI_ACTIVITY_PRODUCTS:
            continue
        start = cell.find(_ACTIVITY_BODY_MARK)
        if start == -1:
            continue
        start += len(_ACTIVITY_BODY_MARK)
        end = cell.find(_ACTIVITY_RIGHT_CELL, start)
        body = cell[start : end if end != -1 else len(cell)]
        body = body[: body.rfind("</div>")] if "</div>" in body else body
        found = _activity_timestamp(body)
        if not found:
            continue
        ts, date_start, date_end = found
        prompt = _html_to_text(body[:date_start])
        prefix = next((p for p in _ACTIVITY_PROMPT_PREFIXES if prompt.startswith(p)), None)
        if prefix is None:
            continue
        prompt = prompt[len(prefix) :].strip()
        answer = _html_to_text(body[date_end:])
        if not prompt:
            continue
        link = _GEMINI_APP_LINK_RE.search(cell)
        key = link.group(1) if link else "solo-" + hashlib.sha256(f"{prompt}:{ts}".encode()).hexdigest()[:16]
        turns.setdefault(key, []).append((ts, prompt, answer))

    epoch = datetime.min.replace(tzinfo=UTC)
    convs: list[NormalizedConversation] = []
    for key, items in turns.items():
        items.sort(key=lambda t: t[0] or epoch)
        messages: list[NormalizedMessage] = []
        for ts, prompt, answer in items:
            messages.append(NormalizedMessage(role="user", content=prompt, timestamp=ts))
            if answer:
                messages.append(NormalizedMessage(role="assistant", content=answer, timestamp=ts))
        stamps = [t[0] for t in items if t[0]]
        convs.append(
            NormalizedConversation(
                source_ai=AISource.GEMINI,
                external_id=key,
                title=_title_from_prompt(items[0][1]),
                messages=messages,
                created_at=min(stamps) if stamps else None,
                updated_at=max(stamps) if stamps else None,
            )
        )
    return convs


def _parse_chatgpt_memory_summaries(items: list[dict[str, Any]]) -> list[NormalizedConversation]:
    """ChatGPT ``conversation_summaries.json``: ``[{"<id>": "{\\"memory\\": \\"...\\"}"}]``."""
    convs: list[NormalizedConversation] = []
    for item in items:
        for key, raw in item.items():
            try:
                memory = str(json.loads(raw).get("memory") or "").strip()
            except (json.JSONDecodeError, AttributeError):
                continue
            if memory:
                convs.append(
                    NormalizedConversation(
                        source_ai=AISource.CHATGPT,
                        external_id=f"memory:{key}",
                        title="ChatGPT Memory: ringkasan percakapan Andika",
                        messages=[NormalizedMessage(role="system", content=memory)],
                        metadata={"single_doc": True, "data_kind": "chatgpt_memory"},
                    )
                )
    return convs


def _looks_like_chatgpt_memory_summaries(items: list[dict[str, Any]]) -> bool:
    return bool(items) and all(
        len(i) == 1 and isinstance(v := next(iter(i.values())), str) and v.lstrip().startswith('{"memory"')
        for i in items
    )


def parse_export_bytes(
    filename: str,
    data: bytes,
    source_hint: str = "auto",
) -> list[NormalizedConversation]:
    """Parses raw export bytes (`.zip`, `.json`, `.md`, `.txt`) into normalized conversations."""
    lower_name = filename.lower()
    explicit_source = _resolve_source_hint(source_hint)

    if lower_name.endswith(".zip"):
        conversations: list[NormalizedConversation] = []
        with zipfile.ZipFile(io.BytesIO(data)) as zf:
            for info in zf.infolist():
                if info.is_dir():
                    continue
                inner_name = info.filename
                base = Path(inner_name).name
                if inner_name.startswith("__MACOSX/") or base.startswith("."):
                    continue
                if not any(inner_name.lower().endswith(ext) for ext in (".json", ".md", ".txt", ".html")):
                    continue
                raw_inner = zf.read(info)
                conversations.extend(parse_export_bytes(inner_name, raw_inner, source_hint=source_hint))
        return conversations

    text = data.decode("utf-8", errors="ignore").strip()
    if not text:
        return []

    if lower_name.endswith((".html", ".htm")):
        # Only Google Takeout Gemini activity; any other HTML page is not a chat export.
        return _parse_gemini_activity_html(text) if looks_like_gemini_activity_html(text) else []

    if lower_name.endswith((".md", ".markdown", ".txt")) and not text.lstrip().startswith(("{", "[")):
        return _parse_markdown_or_text(filename, text, explicit_source or AISource.MARKDOWN)

    try:
        parsed = json.loads(text)
    except json.JSONDecodeError:
        return _parse_markdown_or_text(filename, text, explicit_source or AISource.MARKDOWN)

    # Explicit source hint wins if provided
    if explicit_source == AISource.CHATGPT:
        items = parsed if isinstance(parsed, list) else parsed.get("conversations", [parsed])
        dict_items = [i for i in items if isinstance(i, dict)]
        if _looks_like_chatgpt_memory_summaries(dict_items):
            return _parse_chatgpt_memory_summaries(dict_items)
        convs = _parse_chatgpt_items([i for i in items if isinstance(i, dict)])
        return convs or _parse_generic_json(parsed, AISource.CHATGPT, filename)

    if explicit_source == AISource.CLAUDE:
        return _parse_claude_json(parsed, filename)

    if explicit_source == AISource.GEMINI:
        return _parse_gemini_payload(parsed, filename)

    if explicit_source is not None:
        return _parse_generic_json(parsed, explicit_source, filename)

    # Auto-detection from JSON structure
    if isinstance(parsed, list):
        dict_items = [i for i in parsed if isinstance(i, dict)]
        if _looks_like_claude_users_pii(dict_items):
            return []
        if _looks_like_chatgpt_memory_summaries(dict_items):
            return _parse_chatgpt_memory_summaries(dict_items)
        if any("mapping" in i for i in dict_items):
            return _parse_chatgpt_items(dict_items)
        if any("chat_messages" in i for i in dict_items):
            return _parse_claude_items(dict_items)
        if any("conversations_memory" in i or "project_memories" in i for i in dict_items):
            return _parse_claude_memories(parsed)
        if any(("docs" in i or "prompt_template" in i) and "name" in i for i in dict_items):
            return _parse_claude_projects(dict_items)
        if any("safeHtmlItem" in i or "gemini" in str(i.get("header", "")).lower() or "bard" in str(i.get("header", "")).lower() for i in dict_items):
            return _parse_gemini_payload(parsed, filename)
        return _parse_generic_json(parsed, AISource.GENERIC_JSON, filename)

    if isinstance(parsed, dict):
        if _looks_like_claude_users_pii([parsed]):
            return []
        if "mapping" in parsed:
            return _parse_chatgpt_items([parsed])
        if "chat_messages" in parsed:
            return _parse_claude_items([parsed])
        if "conversations_memory" in parsed or "project_memories" in parsed:
            return _parse_claude_memories(parsed)
        if ("docs" in parsed or "prompt_template" in parsed) and "name" in parsed:
            return _parse_claude_projects([parsed])
        if "chunkedPrompt" in parsed or "safeHtmlItem" in parsed:
            return _parse_gemini_payload(parsed, filename)
        if isinstance(parsed.get("conversations"), list):
            inner = [i for i in parsed["conversations"] if isinstance(i, dict)]
            if any("mapping" in i for i in inner):
                return _parse_chatgpt_items(inner)
            if any("chat_messages" in i for i in inner):
                return _parse_claude_items(inner)
        return _parse_generic_json(parsed, AISource.GENERIC_JSON, filename)

    return []


# Files that ship inside exports but hold no knowledge (e.g. ChatGPT's license notices).
_NOT_KNOWLEDGE_FILES = frozenset({"third_party_notices.txt"})


def parse_export_path(path: Path, source_hint: str = "auto") -> list[NormalizedConversation]:
    """Parses a local file (`.zip`, `.json`, `.md`, `.txt`) or directory recursively."""
    if not path.exists():
        raise FileNotFoundError(f"Export path not found: {path}")

    if path.is_file():
        return parse_export_bytes(path.name, path.read_bytes(), source_hint=source_hint)

    conversations: list[NormalizedConversation] = []
    for file_path in sorted(path.rglob("*")):
        if not file_path.is_file() or file_path.name.startswith("."):
            continue
        if file_path.name.lower() in _NOT_KNOWLEDGE_FILES:
            continue
        if file_path.suffix.lower() not in {".zip", ".json", ".md", ".markdown", ".txt", ".html", ".htm"}:
            continue
        conversations.extend(
            parse_export_bytes(file_path.name, file_path.read_bytes(), source_hint=source_hint)
        )
    return conversations
