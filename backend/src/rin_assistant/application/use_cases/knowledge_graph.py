"""Knowledge Graph Use Cases: Multi-AI Chat Ingestion, Secret Sanitization & Hybrid Query."""

from __future__ import annotations

import logging
from dataclasses import replace
from pathlib import Path
from typing import Any

from rin_assistant.domain.entities.knowledge_graph import (
    AISource,
    GraphSearchHit,
    GraphStats,
    ImportBatchReport,
    NormalizedConversation,
    NormalizedMessage,
)
from rin_assistant.domain.ports.knowledge_graph import (
    GraphExtractorPort,
    IngestionCheckpointRepository,
    KnowledgeGraphRepository,
)
from rin_assistant.domain.services.secret_sanitizer import sanitize_secrets
from rin_assistant.infrastructure.graph.parsers import parse_export_bytes, parse_export_path

logger = logging.getLogger(__name__)


class KnowledgeGraphUseCase:
    """Orchestrates Multi-AI chat export ingestion and hybrid Neo4j AuraDB querying."""

    def __init__(
        self,
        graph_repo: KnowledgeGraphRepository,
        extractor: GraphExtractorPort,
        checkpoints: IngestionCheckpointRepository,
    ) -> None:
        self._graph = graph_repo
        self._extractor = extractor
        self._checkpoints = checkpoints

    @property
    def is_enabled(self) -> bool:
        return self._graph.is_enabled

    async def verify_connectivity(self) -> tuple[bool, str]:
        return await self._graph.verify_connectivity()

    def _sanitize_conversation(self, conv: NormalizedConversation) -> NormalizedConversation:
        sanitized_msgs = [
            NormalizedMessage(
                role=m.role,
                content=sanitize_secrets(m.content),
                timestamp=m.timestamp,
            )
            for m in conv.messages
        ]
        return replace(
            conv,
            title=sanitize_secrets(conv.title),
            messages=sanitized_msgs,
        )

    def _is_trivial(self, conv: NormalizedConversation) -> bool:
        if conv.total_chars < 60:
            return True
        if conv.source_ai != AISource.MARKDOWN and not conv.metadata.get("single_doc") and len(conv.messages) < 2:
            return True
        return False

    async def import_export_bytes(
        self,
        filename: str,
        data: bytes,
        *,
        source_hint: str = "auto",
        dry_run: bool = False,
        force: bool = False,
        max_conversations: int | None = None,
    ) -> ImportBatchReport:
        conversations = parse_export_bytes(filename, data, source_hint=source_hint)
        return await self.import_conversations(
            conversations,
            source_label=source_hint,
            dry_run=dry_run,
            force=force,
            max_conversations=max_conversations,
        )

    async def import_export_path(
        self,
        path: Path,
        *,
        source_hint: str = "auto",
        dry_run: bool = False,
        force: bool = False,
        max_conversations: int | None = None,
    ) -> ImportBatchReport:
        conversations = parse_export_path(path, source_hint=source_hint)
        return await self.import_conversations(
            conversations,
            source_label=source_hint,
            dry_run=dry_run,
            force=force,
            max_conversations=max_conversations,
        )

    async def import_conversations(
        self,
        conversations: list[NormalizedConversation],
        *,
        source_label: str = "auto",
        dry_run: bool = False,
        force: bool = False,
        max_conversations: int | None = None,
    ) -> ImportBatchReport:
        selected = conversations[:max_conversations] if max_conversations else conversations
        detected_sources = sorted({c.source_ai.value for c in selected})
        effective_source = (
            ",".join(detected_sources) if detected_sources else source_label
        )

        if not dry_run and not self._graph.is_enabled:
            return ImportBatchReport(
                source_ai=effective_source,
                total_conversations=len(selected),
                imported_conversations=0,
                skipped_duplicates=0,
                skipped_trivial=0,
                failed_conversations=0,
                entities_upserted=0,
                relations_upserted=0,
                errors=[
                    "Neo4j AuraDB is disabled. Set NEO4J_ENABLED=true, NEO4J_URI, and NEO4J_PASSWORD in .env, or run with dry_run=true."
                ],
                dry_run=False,
            )

        imported = 0
        skipped_dup = 0
        skipped_trivial = 0
        failed = 0
        entities_total = 0
        relations_total = 0
        errors: list[str] = []

        for conv in selected:
            clean_conv = self._sanitize_conversation(conv)
            if self._is_trivial(clean_conv):
                skipped_trivial += 1
                continue

            chash = clean_conv.content_hash()
            if not force:
                prev_hash = await self._checkpoints.get_hash(
                    clean_conv.source_ai.value, clean_conv.external_id
                )
                if prev_hash == chash:
                    skipped_dup += 1
                    continue

            try:
                knowledge = await self._extractor.extract(clean_conv)
                if dry_run:
                    entities_total += len(knowledge.entities)
                    relations_total += len(knowledge.relations)
                    imported += 1
                    continue

                ent_cnt, rel_cnt = await self._graph.upsert_extracted_knowledge(knowledge)
                await self._checkpoints.mark_ingested(
                    source_ai=clean_conv.source_ai.value,
                    external_id=clean_conv.external_id,
                    content_hash=chash,
                    title=clean_conv.title,
                    entity_count=ent_cnt,
                    relation_count=rel_cnt,
                )
                entities_total += ent_cnt
                relations_total += rel_cnt
                imported += 1
            except Exception as exc:
                failed += 1
                msg = f"[{clean_conv.source_ai.value}:{clean_conv.external_id}] {exc}"
                logger.warning("Failed to ingest conversation %s", msg)
                errors.append(msg)

        return ImportBatchReport(
            source_ai=effective_source,
            total_conversations=len(selected),
            imported_conversations=imported,
            skipped_duplicates=skipped_dup,
            skipped_trivial=skipped_trivial,
            failed_conversations=failed,
            entities_upserted=entities_total,
            relations_upserted=relations_total,
            errors=errors[:20],
            dry_run=dry_run,
        )

    async def search_graph(
        self,
        query: str,
        *,
        source_ai: str | None = None,
        limit: int = 8,
        hops: int = 1,
    ) -> list[GraphSearchHit]:
        if not self._graph.is_enabled or not query.strip():
            return []
        vec = await self._extractor.embed_text(query)
        return await self._graph.search_graph(
            query,
            query_embedding=vec,
            source_ai=source_ai,
            limit=limit,
            hops=hops,
        )

    async def explore_entity(
        self,
        entity_name: str,
        *,
        hops: int = 2,
        limit: int = 25,
    ) -> dict[str, Any]:
        if not self._graph.is_enabled:
            return {"found": False, "entity": None, "neighbors": [], "edges": []}
        return await self._graph.get_entity_neighborhood(
            entity_name, hops=hops, limit=limit
        )

    async def get_stats(self) -> GraphStats:
        return await self._graph.get_stats()

    async def get_subgraph(
        self,
        *,
        source_ai: str | None = None,
        limit: int = 80,
    ) -> dict[str, Any]:
        return await self._graph.get_subgraph(source_ai=source_ai, limit=limit)

    async def list_imports(
        self,
        *,
        source_ai: str | None = None,
        limit: int = 100,
    ) -> list[dict[str, Any]]:
        return await self._checkpoints.list_ingested(source_ai=source_ai, limit=limit)
