"""Long-term memory and extensible RAG knowledge base entities."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import UTC, datetime
from enum import StrEnum


class MemoryCategory(StrEnum):
    PREFERENCE = "preference"
    HABIT = "habit"
    GOAL = "goal"
    CONSTRAINT = "constraint"
    DECISION = "decision"
    FACT = "fact"
    EPISODIC = "episodic"


@dataclass(slots=True)
class MemoryItem:
    """Persistent long-term personal memory entry."""

    id: str
    user_id: str
    category: MemoryCategory
    content: str
    importance: int = 3  # 1..5
    tags: list[str] = field(default_factory=list)
    source: str = "conversation"
    created_at: datetime = field(default_factory=lambda: datetime.now(UTC))
    last_accessed_at: datetime = field(default_factory=lambda: datetime.now(UTC))


@dataclass(slots=True)
class KnowledgeDocument:
    """User-supplied knowledge document for future RAG grounding."""

    id: str
    title: str
    content: str
    source_path: str = "manual"
    tags: list[str] = field(default_factory=list)
    chunk_count: int = 0
    created_at: datetime = field(default_factory=lambda: datetime.now(UTC))
    updated_at: datetime = field(default_factory=lambda: datetime.now(UTC))


@dataclass(slots=True)
class KnowledgeChunk:
    """Indexed text chunk returned from Knowledge Base semantic search."""

    id: str
    document_id: str
    document_title: str
    chunk_index: int
    content: str
    score: float = 0.0
