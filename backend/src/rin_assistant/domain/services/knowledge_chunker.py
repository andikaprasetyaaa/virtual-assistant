"""Splits imported AI conversations into passages sized for embedding and semantic search.

Messages are packed in order into chunks of about ``target_chars``. Each message is cut to
``max_message_chars`` first, so pasted datasets or huge code dumps cannot flood the index:
what matters for recall is the question and the gist of the answer, not 50 pasted articles.
"""

from __future__ import annotations

from dataclasses import replace

from rin_assistant.domain.entities.knowledge_graph import (
    KnowledgeChunk,
    NormalizedConversation,
    NormalizedMessage,
)
from rin_assistant.domain.services.secret_sanitizer import sanitize_secrets

# Bump when the chunk format changes, so a re-run re-embeds every conversation.
CHUNKER_VERSION = "v1"

_AI_LABELS = {
    "chatgpt": "ChatGPT",
    "claude": "Claude",
    "gemini": "Gemini",
    "deepseek": "DeepSeek",
    "perplexity": "Perplexity",
    "rin": "Rin",
}


def sanitize_conversation(conv: NormalizedConversation) -> NormalizedConversation:
    """Returns a copy of ``conv`` with API keys, passwords and tokens redacted."""
    return replace(
        conv,
        title=sanitize_secrets(conv.title),
        messages=[
            NormalizedMessage(role=m.role, content=sanitize_secrets(m.content), timestamp=m.timestamp)
            for m in conv.messages
        ],
    )


def is_trivial_conversation(conv: NormalizedConversation) -> bool:
    """Too short to carry knowledge: under 60 characters, or a lone message that is not a document."""
    if conv.total_chars < 60:
        return True
    return conv.source_ai.value != "markdown" and not conv.metadata.get("single_doc") and len(conv.messages) < 2


def _truncate(text: str, limit: int) -> str:
    text = text.strip()
    if len(text) <= limit:
        return text
    cut = text.rfind(" ", int(limit * 0.8), limit)
    head = text[: cut if cut > 0 else limit].rstrip()
    return f"{head} …[+{len(text) - len(head)} karakter dipotong]"


def _speaker(role: str, source_ai: str) -> str:
    if role == "user":
        return "Andika"
    if role == "assistant":
        return _AI_LABELS.get(source_ai, "AI")
    return "Catatan"


def chunk_conversation(
    conv: NormalizedConversation,
    *,
    max_message_chars: int = 1500,
    target_chars: int = 2000,
) -> list[KnowledgeChunk]:
    """Packs the conversation's messages, in order, into passages of about ``target_chars``."""
    chunks: list[KnowledgeChunk] = []
    parts: list[str] = []
    size = 0
    started_at = None

    def flush() -> None:
        nonlocal parts, size, started_at
        if parts:
            chunks.append(KnowledgeChunk(index=len(chunks), text="\n\n".join(parts), started_at=started_at))
        parts, size, started_at = [], 0, None

    for msg in conv.messages:
        body = _truncate(msg.content, max_message_chars)
        if not body:
            continue
        line = f"{_speaker(msg.role, conv.source_ai.value)}: {body}"
        if parts and size + len(line) > target_chars:
            flush()
        if not parts:
            started_at = msg.timestamp or conv.created_at
        parts.append(line)
        size += len(line) + 2
    flush()
    return chunks


def embedding_input(title: str, chunk_text: str) -> str:
    """Text actually embedded: the title gives each passage its topic."""
    return f"Judul: {title.strip()}\n\n{chunk_text}" if title.strip() else chunk_text
