"""Splits a project document into passages for embedding.

Unlike the chat chunker, nothing is cut away: a design document matters in full. Passages follow
the headings, and each one starts with the heading path it came from, so a passage found on its
own still says which part of which document it is.
"""

from __future__ import annotations

import re

from rin_assistant.domain.entities.knowledge_graph import KnowledgeChunk, NormalizedConversation

# Bump when the passage format changes, so a re-run re-embeds every project document.
DOC_CHUNKER_VERSION = "doc-v1"

_HEADING = re.compile(r"^(#{1,6})\s+(.+?)\s*#*\s*$")
_FENCE = re.compile(r"^\s*(```|~~~)")


def _blocks(text: str) -> list[tuple[str, str, bool]]:
    """``(heading path, block, is_heading)`` in order. A fenced code block is one block."""
    out: list[tuple[str, str, bool]] = []
    path: list[tuple[int, str]] = []
    lines: list[str] = []
    fence: str | None = None

    def crumb() -> str:
        return " > ".join(title for _, title in path)

    def flush() -> None:
        body = "\n".join(lines).strip("\n")
        if body.strip():
            out.append((crumb(), body, False))
        lines.clear()

    for line in text.replace("\r\n", "\n").split("\n"):
        mark = _FENCE.match(line)
        if fence:
            lines.append(line)
            if mark and mark.group(1) == fence:
                fence = None
                flush()
            continue
        if mark:
            flush()
            fence = mark.group(1)
            lines.append(line)
            continue
        heading = _HEADING.match(line)
        if heading:
            flush()
            level = len(heading.group(1))
            while path and path[-1][0] >= level:
                path.pop()
            path.append((level, heading.group(2).strip()))
            out.append((crumb(), line.strip(), True))
        elif not line.strip():
            flush()
        else:
            lines.append(line)
    flush()
    return out


def _split_long(block: str, limit: int) -> list[str]:
    """Breaks an oversized block on line ends, and a single oversized line on spaces."""
    parts: list[str] = []
    current = ""
    for line in block.split("\n"):
        while len(line) > limit:
            cut = line.rfind(" ", int(limit * 0.6), limit)
            cut = cut if cut > 0 else limit
            if current:
                parts.append(current)
                current = ""
            parts.append(line[:cut])
            line = line[cut:].lstrip()
        if current and len(current) + 1 + len(line) > limit:
            parts.append(current)
            current = line
        else:
            current = f"{current}\n{line}" if current else line
    if current.strip():
        parts.append(current)
    return parts


def split_document(text: str, *, target_chars: int = 1800) -> list[str]:
    passages: list[str] = []
    parts: list[str] = []
    size = 0
    lead: str | None = None  # heading path of the passage's first block

    def flush() -> None:
        nonlocal parts, size, lead
        # A heading with nothing under it yet belongs to the next passage, not to this one.
        carried: list[str] = []
        while parts and _HEADING.match(parts[-1]):
            carried.insert(0, parts.pop())
        if parts:
            body = "\n\n".join(parts)
            passages.append(f"[{lead}]\n{body}" if lead else body)
        parts, size, lead = carried, sum(len(p) + 2 for p in carried), None

    for crumb, block, is_heading in _blocks(text):
        major = is_heading and crumb.count(" > ") <= 1
        if major and size > target_chars * 0.4:
            flush()
        for piece in _split_long(block, target_chars) if len(block) > target_chars else [block]:
            if parts and size + len(piece) > target_chars:
                flush()
            if lead is None:
                lead = crumb
            parts.append(piece)
            size += len(piece) + 2
    if parts:
        body = "\n\n".join(parts)
        passages.append(f"[{lead}]\n{body}" if lead else body)
    return passages


def chunk_document(conv: NormalizedConversation, *, target_chars: int = 1800) -> list[KnowledgeChunk]:
    chunks: list[KnowledgeChunk] = []
    for msg in conv.messages:
        for passage in split_document(msg.content, target_chars=target_chars):
            chunks.append(
                KnowledgeChunk(index=len(chunks), text=passage, started_at=msg.timestamp or conv.created_at)
            )
    return chunks
