"""Knowledge Graph Domain Entities & Normalization Helpers for Multi-AI Memory."""

from __future__ import annotations

import hashlib
import re
from dataclasses import dataclass, field
from datetime import UTC, datetime
from enum import StrEnum
from typing import Any


class AISource(StrEnum):
    CHATGPT = "chatgpt"
    CLAUDE = "claude"
    GEMINI = "gemini"
    DEEPSEEK = "deepseek"
    PERPLEXITY = "perplexity"
    MARKDOWN = "markdown"
    GENERIC_JSON = "generic_json"
    RIN = "rin"


class EntityType(StrEnum):
    PERSON = "Person"
    PROJECT = "Project"
    TECHNOLOGY = "Technology"
    CONCEPT = "Concept"
    GOAL = "Goal"
    PREFERENCE = "Preference"
    DECISION = "Decision"
    ORGANIZATION = "Organization"
    TOOL = "Tool"
    TOPIC = "Topic"


ALLOWED_RELATION_TYPES: frozenset[str] = frozenset(
    {
        "USES",
        "WORKS_ON",
        "PREFERS",
        "DECIDED",
        "SOLVED_WITH",
        "LEARNED",
        "BUILT_WITH",
        "PART_OF",
        "RELATES_TO",
        "DEPENDS_ON",
        "COMPARED_WITH",
        "AVOIDS",
        "SUPERSEDES",
        "GOAL_OF",
        "BELONGS_TO",
        "COLLABORATES_WITH",
    }
)

_WHITESPACE_RE = re.compile(r"\s+")
_PUNCT_EDGE_RE = re.compile(r"^[\W_]+|[\W_]+$", re.UNICODE)
_NON_ALNUM_SEP_RE = re.compile(r"[^\w\s+#./-]", re.UNICODE)
_REL_CLEAN_RE = re.compile(r"[^A-Z0-9_]+")


def normalize_entity_key(name: str) -> str:
    """Produces a stable canonical key for cross-AI entity resolution.

    Examples: "Neo4j ", "neo4j", "NEO4J!" -> "neo4j"
    """
    cleaned = _NON_ALNUM_SEP_RE.sub(" ", name.strip().lower())
    cleaned = _WHITESPACE_RE.sub(" ", cleaned).strip()
    cleaned = _PUNCT_EDGE_RE.sub("", cleaned)
    return cleaned


def sanitize_relation_type(raw: str) -> tuple[str, str]:
    """Maps an arbitrary relation verb to the strict Cypher relationship allowlist.

    Returns ``(cypher_rel_type, original_label)`` where ``cypher_rel_type`` is
    guaranteed to be a member of ``ALLOWED_RELATION_TYPES``.
    """
    original = raw.strip()
    normalized = _REL_CLEAN_RE.sub("_", original.upper().replace("-", "_").replace(" ", "_")).strip("_")
    if normalized in ALLOWED_RELATION_TYPES:
        return normalized, original or normalized
    return "RELATES_TO", original or "RELATES_TO"


@dataclass(slots=True)
class NormalizedMessage:
    """Normalized turn inside an imported AI conversation."""

    role: str  # "user" | "assistant" | "system"
    content: str
    timestamp: datetime | None = None


@dataclass(slots=True)
class NormalizedConversation:
    """Unified conversation structure across ChatGPT, Claude, Gemini, and Markdown exports."""

    source_ai: AISource
    external_id: str
    title: str
    messages: list[NormalizedMessage] = field(default_factory=list)
    created_at: datetime | None = None
    updated_at: datetime | None = None
    metadata: dict[str, Any] = field(default_factory=dict)

    @property
    def total_chars(self) -> int:
        return sum(len(m.content) for m in self.messages)

    def content_hash(self) -> str:
        """Deterministic SHA-256 hash of normalized content for idempotent re-imports."""
        h = hashlib.sha256()
        h.update(self.source_ai.value.encode("utf-8"))
        h.update(b"\x00")
        h.update(self.title.strip().encode("utf-8"))
        for msg in self.messages:
            h.update(b"\x00")
            h.update(msg.role.encode("utf-8"))
            h.update(b":")
            h.update(msg.content.strip().encode("utf-8"))
        return h.hexdigest()

    def to_transcript(self, max_chars: int = 24000) -> str:
        """Formats the conversation into a compact transcript bounded by ``max_chars``."""
        lines: list[str] = []
        used = 0
        for msg in self.messages:
            role_label = "User" if msg.role == "user" else ("Assistant" if msg.role == "assistant" else "System")
            entry = f"[{role_label}]: {msg.content.strip()}"
            if used + len(entry) > max_chars:
                remaining = max_chars - used
                if remaining > 120:
                    lines.append(entry[:remaining] + "...")
                break
            lines.append(entry)
            used += len(entry) + 1
        return "\n".join(lines)


@dataclass(slots=True)
class GraphEntity:
    """Canonical entity node in the cross-AI Knowledge Graph."""

    canonical_key: str
    name: str
    entity_type: EntityType
    summary: str = ""
    aliases: list[str] = field(default_factory=list)
    source_ais: list[str] = field(default_factory=list)
    confidence: float = 0.8
    embedding: list[float] | None = None


@dataclass(slots=True)
class GraphRelation:
    """Directed typed fact/edge linking two canonical entities with provenance."""

    source_key: str
    target_key: str
    relation_type: str
    fact: str
    source_ai: AISource
    conversation_id: str
    label: str = ""
    confidence: float = 0.8
    observed_at: datetime | None = None


@dataclass(slots=True)
class ExtractedKnowledge:
    """Structured subgraph extracted from a single conversation."""

    conversation_id: str
    source_ai: AISource
    conversation_title: str
    summary: str
    entities: list[GraphEntity] = field(default_factory=list)
    relations: list[GraphRelation] = field(default_factory=list)
    key_facts: list[str] = field(default_factory=list)
    observed_at: datetime = field(default_factory=lambda: datetime.now(UTC))


@dataclass(slots=True)
class GraphSearchHit:
    """Hybrid search result with connected graph neighbors and AI source provenance."""

    canonical_key: str
    name: str
    entity_type: str
    summary: str
    source_ais: list[str]
    score: float
    connections: list[dict[str, Any]] = field(default_factory=list)


@dataclass(slots=True)
class GraphStats:
    """Knowledge Graph health & summary metrics."""

    connected: bool
    backend: str
    entity_count: int = 0
    relation_count: int = 0
    conversation_count: int = 0
    sources: dict[str, int] = field(default_factory=dict)
    entity_types: dict[str, int] = field(default_factory=dict)


@dataclass(slots=True)
class ImportBatchReport:
    """Summary of a Multi-AI export import run."""

    source_ai: str
    total_conversations: int
    imported_conversations: int
    skipped_duplicates: int
    skipped_trivial: int
    failed_conversations: int
    entities_upserted: int
    relations_upserted: int
    errors: list[str] = field(default_factory=list)
    dry_run: bool = False
