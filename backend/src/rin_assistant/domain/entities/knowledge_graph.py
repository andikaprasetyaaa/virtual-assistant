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
    # Documents of Andika's own software projects (see ProjectKnowledge), not a chat.
    PROJECT = "project"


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

ONTOLOGY_SCHEMA: dict[str, Any] = {
    "version": "1.0",
    "node_types": [
        {
            "label": "Person",
            "color": "#f472b6",
            "description": "User, creator, teammate, or named individual referenced in conversations.",
        },
        {
            "label": "Project",
            "color": "#38bdf8",
            "description": "Software system, repository, product, or ongoing engineering initiative.",
        },
        {
            "label": "Technology",
            "color": "#34d399",
            "description": "Programming language, framework, database, cloud platform, or AI model.",
        },
        {
            "label": "Tool",
            "color": "#fbbf24",
            "description": "CLI, SDK, IDE, bot platform, or external API/automation utility.",
        },
        {
            "label": "Concept",
            "color": "#a78bfa",
            "description": "Architectural pattern, methodology, ML paradigm, or domain concept.",
        },
        {
            "label": "Goal",
            "color": "#fb7185",
            "description": "Personal, technical, career, or training objective.",
        },
        {
            "label": "Preference",
            "color": "#2dd4bf",
            "description": "Working style, UX/communication rule, or engineering taste.",
        },
        {
            "label": "Decision",
            "color": "#f97316",
            "description": "Explicit technical or strategic choice recorded across sessions.",
        },
        {
            "label": "Organization",
            "color": "#94a3b8",
            "description": "Company, lab, community, or team.",
        },
        {
            "label": "Topic",
            "color": "#818cf8",
            "description": "Broader subject domain or recurring knowledge theme.",
        },
    ],
    "provenance_nodes": [
        {
            "label": "Conversation",
            "properties": ["conv_key", "source_ai", "title", "summary", "data_kind", "is_dummy"],
            "description": "Imported chat session, Claude Project, or Claude Memory snapshot.",
        },
        {
            "label": "AISource",
            "properties": ["name"],
            "description": "Origin AI platform (claude, chatgpt, gemini, rin, etc.).",
        },
    ],
    "relation_types": [
        {"type": "USES", "domain": ["Person", "Project"], "range": ["Technology", "Tool", "Concept"], "description": "Actively uses a technology or tool."},
        {"type": "WORKS_ON", "domain": ["Person", "Organization"], "range": ["Project", "Goal", "Topic"], "description": "Builds, owns, or works on an initiative."},
        {"type": "PREFERS", "domain": ["Person"], "range": ["Preference", "Technology", "Concept"], "description": "Favored approach, rule, or stack."},
        {"type": "DECIDED", "domain": ["Person", "Project"], "range": ["Decision", "Technology", "Concept"], "description": "Made a concrete technical or product decision."},
        {"type": "SOLVED_WITH", "domain": ["Project", "Topic", "Concept"], "range": ["Technology", "Concept", "Tool"], "description": "Resolved a blocker or bug using a technique/tool."},
        {"type": "LEARNED", "domain": ["Person"], "range": ["Concept", "Technology", "Topic"], "description": "Acquired skill, insight, or domain knowledge."},
        {"type": "BUILT_WITH", "domain": ["Project", "Tool"], "range": ["Technology", "Tool", "Concept"], "description": "Implementation stack of a system."},
        {"type": "PART_OF", "domain": ["Project", "Concept", "Tool", "Technology"], "range": ["Project", "Topic", "Concept"], "description": "Component or subsystem membership."},
        {"type": "RELATES_TO", "domain": ["Concept", "Topic", "Project"], "range": ["Concept", "Topic", "Project"], "description": "Semantic association across topics."},
        {"type": "DEPENDS_ON", "domain": ["Project", "Technology", "Tool"], "range": ["Technology", "Tool", "Concept"], "description": "Runtime or architectural dependency."},
        {"type": "COMPARED_WITH", "domain": ["Technology", "Concept", "Tool"], "range": ["Technology", "Concept", "Tool"], "description": "Evaluated trade-offs between alternatives."},
        {"type": "AVOIDS", "domain": ["Person", "Project"], "range": ["Technology", "Concept", "Preference"], "description": "Explicitly rejected or avoided anti-pattern."},
        {"type": "SUPERSEDES", "domain": ["Decision", "Technology", "Concept"], "range": ["Decision", "Technology", "Concept"], "description": "Replaces an older decision or tech choice."},
        {"type": "GOAL_OF", "domain": ["Goal", "Project"], "range": ["Person", "Organization", "Project"], "description": "Objective owned by a person or initiative."},
        {"type": "BELONGS_TO", "domain": ["Project", "Goal", "Preference"], "range": ["Person", "Organization", "Topic"], "description": "Ownership or domain classification."},
        {"type": "COLLABORATES_WITH", "domain": ["Person", "Organization"], "range": ["Person", "Organization", "Project"], "description": "Working or organizational collaboration."},
    ],
}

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
    metadata: dict[str, Any] = field(default_factory=dict)


def validate_ontology_subgraph(knowledge: ExtractedKnowledge) -> list[str]:
    """Validates an ExtractedKnowledge subgraph against the canonical KG ontology.

    Returns a list of validation error messages (empty list means valid).
    """
    errors: list[str] = []
    valid_entity_types = {et.value for et in EntityType}
    entity_keys: set[str] = set()

    for idx, ent in enumerate(knowledge.entities):
        if not ent.canonical_key or ent.canonical_key != normalize_entity_key(ent.canonical_key):
            errors.append(f"entity[{idx}] invalid canonical_key: {ent.canonical_key!r}")
        if ent.entity_type.value not in valid_entity_types:
            errors.append(f"entity[{idx}] unknown entity_type: {ent.entity_type!r}")
        entity_keys.add(ent.canonical_key)

    for idx, rel in enumerate(knowledge.relations):
        if rel.relation_type not in ALLOWED_RELATION_TYPES:
            errors.append(f"relation[{idx}] invalid relation_type: {rel.relation_type!r}")
        if not rel.source_key or not rel.target_key:
            errors.append(f"relation[{idx}] missing source_key or target_key")
        elif rel.source_key == rel.target_key:
            errors.append(f"relation[{idx}] self-loop on {rel.source_key!r}")
        if rel.source_key not in entity_keys:
            errors.append(f"relation[{idx}] dangling source_key: {rel.source_key!r}")
        if rel.target_key not in entity_keys:
            errors.append(f"relation[{idx}] dangling target_key: {rel.target_key!r}")

    return errors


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
    chunk_count: int = 0
    embedded_conversation_count: int = 0
    similar_link_count: int = 0


@dataclass(slots=True)
class ConversationLinkReport:
    """Summary of rebuilding SIMILAR_TO links between embedded conversations."""

    conversations_linked: int
    links_written: int
    vectors_backfilled: int
    min_similarity: float
    top_k: int


@dataclass(slots=True)
class KnowledgeChunk:
    """A passage of one conversation, sized for embedding and semantic retrieval."""

    index: int
    text: str
    started_at: datetime | None = None


@dataclass(slots=True)
class KnowledgeChunkHit:
    """Semantic search result: one passage of a past AI conversation."""

    chunk_key: str
    conv_key: str
    conversation_title: str
    source_ai: str
    chunk_index: int
    text: str
    score: float
    started_at: str | None = None


@dataclass(slots=True)
class EmbeddingBatchReport:
    """Summary of a knowledge embedding run (chunk + embed + store)."""

    total_conversations: int
    embedded_conversations: int
    skipped_duplicates: int
    skipped_trivial: int
    failed_conversations: int
    chunks_written: int
    embedding_model: str
    dry_run: bool = False
    errors: list[str] = field(default_factory=list)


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
