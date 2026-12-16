"""Gemini Structured Knowledge Graph Extractor + Embedding Generator + Heuristic Fallback."""

from __future__ import annotations

import logging
import re
from collections import Counter

from google import genai
from google.genai import types
from pydantic import BaseModel, Field

from rin_assistant.config import Settings
from rin_assistant.domain.entities.knowledge_graph import (
    EntityType,
    ExtractedKnowledge,
    GraphEntity,
    GraphRelation,
    NormalizedConversation,
    normalize_entity_key,
    sanitize_relation_type,
)
from rin_assistant.domain.ports.knowledge_graph import GraphExtractorPort

logger = logging.getLogger(__name__)

_BACKTICK_TERM_RE = re.compile(r"`([A-Za-z0-9_./+#-]{2,40})`")
_PROPER_NOUN_RE = re.compile(r"\b([A-Z][A-Za-z0-9+.#-]{2,}(?:\s+[A-Z][A-Za-z0-9+.#-]{2,}){0,2})\b")
_STOP_PROPER = frozenset(
    {
        "User",
        "Assistant",
        "Claude",
        "ChatGPT",
        "Gemini",
        "System",
        "Hello",
        "Thanks",
        "Please",
        "Note",
        "Summary",
        "The",
        "This",
        "That",
        "What",
        "How",
        "Why",
        "When",
        "Where",
        "Here",
        "Sure",
        "Yes",
        "No",
        "Saya",
        "Kamu",
        "Aku",
        "Kita",
        "Halo",
        "Bisa",
        "Tolong",
        "Untuk",
    }
)


class _LLMExtractedEntity(BaseModel):
    name: str = Field(..., description="Canonical human-readable entity name")
    entity_type: str = Field(
        default="Concept",
        description="One of: Person, Project, Technology, Concept, Goal, Preference, Decision, Organization, Tool, Topic",
    )
    summary: str = Field(default="", description="Concise 1-sentence factual description")
    aliases: list[str] = Field(default_factory=list, description="Alternative names or abbreviations")
    confidence: float = Field(default=0.85, ge=0.0, le=1.0)


class _LLMExtractedRelation(BaseModel):
    source_name: str = Field(..., description="Source entity name matching an extracted entity")
    target_name: str = Field(..., description="Target entity name matching an extracted entity")
    relation_type: str = Field(
        default="RELATES_TO",
        description=(
            "One of: USES, WORKS_ON, PREFERS, DECIDED, SOLVED_WITH, LEARNED, BUILT_WITH, "
            "PART_OF, RELATES_TO, DEPENDS_ON, COMPARED_WITH, AVOIDS, SUPERSEDES, GOAL_OF, "
            "BELONGS_TO, COLLABORATES_WITH"
        ),
    )
    fact: str = Field(default="", description="Short factual statement describing this connection")
    confidence: float = Field(default=0.85, ge=0.0, le=1.0)


class _LLMExtractionPayload(BaseModel):
    conversation_summary: str = Field(default="")
    key_facts: list[str] = Field(default_factory=list)
    entities: list[_LLMExtractedEntity] = Field(default_factory=list)
    relations: list[_LLMExtractedRelation] = Field(default_factory=list)


def _coerce_entity_type(raw: str) -> EntityType:
    cleaned = raw.strip().lower()
    for et in EntityType:
        if et.value.lower() == cleaned:
            return et
    if "tech" in cleaned or "lang" in cleaned or "framework" in cleaned or "db" in cleaned:
        return EntityType.TECHNOLOGY
    if "proj" in cleaned or "app" in cleaned:
        return EntityType.PROJECT
    if "pref" in cleaned:
        return EntityType.PREFERENCE
    if "decis" in cleaned:
        return EntityType.DECISION
    if "goal" in cleaned:
        return EntityType.GOAL
    if "person" in cleaned or "user" in cleaned:
        return EntityType.PERSON
    if "org" in cleaned or "company" in cleaned:
        return EntityType.ORGANIZATION
    if "tool" in cleaned:
        return EntityType.TOOL
    return EntityType.CONCEPT


def _chunk_transcript(transcript: str, chunk_size: int = 16000) -> list[str]:
    if len(transcript) <= chunk_size:
        return [transcript]
    chunks: list[str] = []
    start = 0
    while start < len(transcript):
        end = min(start + chunk_size, len(transcript))
        if end < len(transcript):
            nl = transcript.rfind("\n", start + chunk_size // 2, end)
            if nl != -1:
                end = nl + 1
        piece = transcript[start:end].strip()
        if piece:
            chunks.append(piece)
        if end >= len(transcript):
            break
        start = end
    return chunks


class GeminiGraphExtractor(GraphExtractorPort):
    """Extracts structured Knowledge Graph nodes, relations, and embeddings via Gemini."""

    def __init__(self, settings: Settings) -> None:
        self._settings = settings

    async def embed_text(self, text: str) -> list[float] | None:
        cleaned = text.strip()
        if not self._settings.has_gemini_key or not cleaned:
            return None
        try:
            client = genai.Client(api_key=self._settings.google_api_key)
            resp = await client.aio.models.embed_content(
                model=self._settings.graph_embedding_model,
                contents=cleaned[:4000],
                config=types.EmbedContentConfig(
                    output_dimensionality=self._settings.graph_embedding_dim
                ),
            )
            if resp.embeddings and resp.embeddings[0].values:
                return [float(v) for v in resp.embeddings[0].values]
        except Exception as exc:
            logger.debug("Gemini embedding unavailable/failed (%s); continuing without vector", exc)
        return None

    async def extract(self, conversation: NormalizedConversation) -> ExtractedKnowledge:
        if not self._settings.has_gemini_key:
            return self._heuristic_extract(conversation)

        try:
            transcript = conversation.to_transcript(max_chars=48000)
            chunks = _chunk_transcript(transcript, chunk_size=16000)
            merged_entities: dict[str, GraphEntity] = {}
            merged_relations: list[GraphRelation] = []
            summaries: list[str] = []
            key_facts: list[str] = []

            client = genai.Client(api_key=self._settings.google_api_key)
            model_name = self._settings.effective_graph_extraction_model

            for idx, chunk in enumerate(chunks[:4]):
                prompt = (
                    "Extract durable personal knowledge from this AI chat conversation into a clean Knowledge Graph.\n"
                    f"Source AI: {conversation.source_ai.value}\n"
                    f"Conversation Title: {conversation.title}\n"
                    f"Chunk {idx + 1}/{len(chunks[:4])}:\n\n"
                    f"{chunk}\n\n"
                    "Guidelines:\n"
                    "- Focus on durable entities: Person, Project, Technology, Tool, Concept, Goal, Preference, Decision, Organization, Topic.\n"
                    "- Use canonical names (e.g. 'Neo4j' not 'neo4j database', 'Python' not 'python3') so nodes merge across AIs.\n"
                    "- Skip ephemeral greetings, generic filler, or throwaway error line numbers.\n"
                    "- Keep summaries concise (1 sentence) in clear English or Indonesian.\n"
                    "- Extract up to 15 high-signal entities and 20 factual relations using ONLY these relation types: "
                    "USES, WORKS_ON, PREFERS, DECIDED, SOLVED_WITH, LEARNED, BUILT_WITH, PART_OF, RELATES_TO, "
                    "DEPENDS_ON, COMPARED_WITH, AVOIDS, SUPERSEDES, GOAL_OF, BELONGS_TO, COLLABORATES_WITH.\n"
                    'Return ONLY valid JSON matching: {"conversation_summary":"...","key_facts":["..."],'
                    '"entities":[{"name":"...","entity_type":"Technology","summary":"...","aliases":["..."],"confidence":0.9}],'
                    '"relations":[{"source_name":"...","target_name":"...","relation_type":"USES","fact":"...","confidence":0.9}]}'
                )
                resp = await client.aio.models.generate_content(
                    model=model_name,
                    contents=prompt,
                    config=types.GenerateContentConfig(
                        temperature=0.1,
                        response_mime_type="application/json",
                    ),
                )
                raw_text = (resp.text or "").strip()
                raw_text = re.sub(r"^```(?:json)?\s*|\s*```$", "", raw_text, flags=re.IGNORECASE).strip()
                if not raw_text:
                    continue
                payload = _LLMExtractionPayload.model_validate_json(raw_text)
                if payload.conversation_summary:
                    summaries.append(payload.conversation_summary.strip())
                key_facts.extend(f.strip() for f in payload.key_facts if f.strip())

                for ent in payload.entities:
                    key = normalize_entity_key(ent.name)
                    if not key or len(key) < 2:
                        continue
                    aliases = sorted({a.strip() for a in ent.aliases if a.strip() and a.strip() != ent.name.strip()})
                    if key in merged_entities:
                        existing = merged_entities[key]
                        if ent.summary and len(ent.summary) > len(existing.summary):
                            existing.summary = ent.summary.strip()
                        existing.aliases = sorted(set(existing.aliases) | set(aliases))
                        existing.confidence = max(existing.confidence, float(ent.confidence))
                    else:
                        merged_entities[key] = GraphEntity(
                            canonical_key=key,
                            name=ent.name.strip(),
                            entity_type=_coerce_entity_type(ent.entity_type),
                            summary=ent.summary.strip(),
                            aliases=aliases,
                            source_ais=[conversation.source_ai.value],
                            confidence=float(ent.confidence),
                        )

                for rel in payload.relations:
                    src_key = normalize_entity_key(rel.source_name)
                    tgt_key = normalize_entity_key(rel.target_name)
                    if not src_key or not tgt_key or src_key == tgt_key:
                        continue
                    if src_key not in merged_entities:
                        merged_entities[src_key] = GraphEntity(
                            canonical_key=src_key,
                            name=rel.source_name.strip(),
                            entity_type=EntityType.CONCEPT,
                            source_ais=[conversation.source_ai.value],
                        )
                    if tgt_key not in merged_entities:
                        merged_entities[tgt_key] = GraphEntity(
                            canonical_key=tgt_key,
                            name=rel.target_name.strip(),
                            entity_type=EntityType.CONCEPT,
                            source_ais=[conversation.source_ai.value],
                        )
                    rel_type, orig_label = sanitize_relation_type(rel.relation_type)
                    merged_relations.append(
                        GraphRelation(
                            source_key=src_key,
                            target_key=tgt_key,
                            relation_type=rel_type,
                            label=orig_label,
                            fact=rel.fact.strip() or f"{rel.source_name} {orig_label.lower()} {rel.target_name}",
                            source_ai=conversation.source_ai,
                            conversation_id=conversation.external_id,
                            confidence=float(rel.confidence),
                            observed_at=conversation.updated_at or conversation.created_at,
                        )
                    )

            # Generate embeddings for extracted entities (best-effort)
            for ent in merged_entities.values():
                embed_input = f"{ent.name} ({ent.entity_type.value}): {ent.summary}".strip()
                ent.embedding = await self.embed_text(embed_input)

            if not merged_entities:
                return self._heuristic_extract(conversation)

            return ExtractedKnowledge(
                conversation_id=conversation.external_id,
                source_ai=conversation.source_ai,
                conversation_title=conversation.title,
                summary=" ".join(summaries[:2]).strip() or conversation.title,
                entities=list(merged_entities.values()),
                relations=self._dedupe_relations(merged_relations),
                key_facts=list(dict.fromkeys(key_facts))[:10],
                observed_at=conversation.updated_at or conversation.created_at or ExtractedKnowledge.__dataclass_fields__["observed_at"].default_factory(),
            )
        except Exception as exc:
            logger.warning(
                "Gemini graph extraction failed for '%s' (%s); falling back to heuristic extractor",
                conversation.title,
                exc,
            )
            return self._heuristic_extract(conversation)

    def _dedupe_relations(self, relations: list[GraphRelation]) -> list[GraphRelation]:
        seen: set[tuple[str, str, str]] = set()
        unique: list[GraphRelation] = []
        for rel in relations:
            sig = (rel.source_key, rel.target_key, rel.relation_type)
            if sig in seen:
                continue
            seen.add(sig)
            unique.append(rel)
        return unique

    def _heuristic_extract(self, conversation: NormalizedConversation) -> ExtractedKnowledge:
        """Deterministic offline entity & co-occurrence extractor for tests and no-key mode."""
        transcript = conversation.to_transcript(max_chars=12000)
        counts: Counter[str] = Counter()
        display_names: dict[str, str] = {}
        types_map: dict[str, EntityType] = {}

        # 1. Backtick code/technology terms
        for match in _BACKTICK_TERM_RE.findall(transcript):
            cleaned = match.strip()
            key = normalize_entity_key(cleaned)
            if key and len(key) >= 2 and "/" not in key:
                counts[key] += 2
                display_names.setdefault(key, cleaned)
                types_map.setdefault(key, EntityType.TECHNOLOGY)

        # 2. Proper nouns / capitalized terms
        for match in _PROPER_NOUN_RE.findall(f"{conversation.title}\n{transcript}"):
            cleaned = match.strip()
            if cleaned in _STOP_PROPER or len(cleaned) < 3:
                continue
            key = normalize_entity_key(cleaned)
            if not key or key in {"user", "assistant", "system"}:
                continue
            counts[key] += 1
            display_names.setdefault(key, cleaned)
            types_map.setdefault(key, EntityType.CONCEPT)

        # Ensure conversation title yields at least one anchor topic if needed
        if not counts and conversation.title.strip():
            title_key = normalize_entity_key(conversation.title[:60])
            if title_key:
                counts[title_key] = 1
                display_names[title_key] = conversation.title[:60].strip()
                types_map[title_key] = EntityType.TOPIC

        top_keys = [k for k, _ in counts.most_common(10)]
        entities = [
            GraphEntity(
                canonical_key=k,
                name=display_names[k],
                entity_type=types_map.get(k, EntityType.CONCEPT),
                summary=f"Discussed in {conversation.source_ai.value} chat '{conversation.title}'.",
                source_ais=[conversation.source_ai.value],
                confidence=0.6,
            )
            for k in top_keys
        ]

        relations: list[GraphRelation] = []
        if len(entities) >= 2:
            anchor = entities[0]
            for other in entities[1:6]:
                relations.append(
                    GraphRelation(
                        source_key=anchor.canonical_key,
                        target_key=other.canonical_key,
                        relation_type="RELATES_TO",
                        label="DISCUSSED_WITH",
                        fact=f"{anchor.name} and {other.name} were discussed together in '{conversation.title}'.",
                        source_ai=conversation.source_ai,
                        conversation_id=conversation.external_id,
                        confidence=0.55,
                        observed_at=conversation.updated_at or conversation.created_at,
                    )
                )

        first_user_msg = next((m.content for m in conversation.messages if m.role == "user"), "")
        summary = first_user_msg[:220].strip() or conversation.title
        return ExtractedKnowledge(
            conversation_id=conversation.external_id,
            source_ai=conversation.source_ai,
            conversation_title=conversation.title,
            summary=summary,
            entities=entities,
            relations=relations,
            key_facts=[summary] if summary else [],
            observed_at=conversation.updated_at or conversation.created_at or ExtractedKnowledge.__dataclass_fields__["observed_at"].default_factory(),
        )
