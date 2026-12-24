"""Semantic memory: embed past AI conversations into AuraDB chunks and search them by meaning.

Embedded conversations are also linked to each other (SIMILAR_TO) when their overall vectors are
close, so related chats from different AIs and different months show up as one neighbourhood.

Unlike the Gemini knowledge-graph import, nothing here calls a cloud model: chunks are embedded
by a local model (see ``SentenceTransformerEmbedder``). Runs are resumable and idempotent: a
conversation is re-embedded only when its content, the model or the chunker changed.
"""

from __future__ import annotations

import asyncio
import hashlib
import logging
import time
from collections.abc import Callable
from dataclasses import dataclass

from rin_assistant.domain.entities.knowledge_graph import (
    AISource,
    ConversationLinkReport,
    EmbeddingBatchReport,
    KnowledgeChunk,
    KnowledgeChunkHit,
    NormalizedConversation,
)
from rin_assistant.domain.ports.knowledge_graph import (
    IngestionCheckpointRepository,
    KnowledgeGraphRepository,
    TextEmbedderPort,
)
from rin_assistant.domain.services.document_chunker import DOC_CHUNKER_VERSION, chunk_document
from rin_assistant.domain.services.knowledge_chunker import (
    CHUNKER_VERSION,
    chunk_conversation,
    embedding_input,
    is_trivial_conversation,
    sanitize_conversation,
)

logger = logging.getLogger(__name__)

# Checkpoints share the import table; this prefix keeps them apart from Gemini graph imports.
CHECKPOINT_PREFIX = "embed:"


@dataclass(slots=True)
class EmbeddingProgress:
    conversations_done: int
    conversations_total: int
    chunks_written: int
    elapsed_seconds: float


class KnowledgeEmbeddingUseCase:
    def __init__(
        self,
        graph_repo: KnowledgeGraphRepository,
        embedder: TextEmbedderPort,
        checkpoints: IngestionCheckpointRepository,
        *,
        max_message_chars: int = 1500,
        target_chunk_chars: int = 2000,
        chunks_per_batch: int = 256,
    ) -> None:
        self._graph = graph_repo
        self._embedder = embedder
        self._checkpoints = checkpoints
        self._max_message_chars = max_message_chars
        self._target_chunk_chars = target_chunk_chars
        self._chunks_per_batch = chunks_per_batch

    def _fingerprint(self, conv: NormalizedConversation) -> str:
        h = hashlib.sha256(conv.content_hash().encode())
        if conv.source_ai is AISource.PROJECT:
            h.update(f"|{self._embedder.model_name}|{DOC_CHUNKER_VERSION}".encode())
            return h.hexdigest()
        # Changing this line re-embeds every stored chat on the next run.
        h.update(
            f"|{self._embedder.model_name}|{CHUNKER_VERSION}|{self._max_message_chars}|{self._target_chunk_chars}".encode()
        )
        return h.hexdigest()

    def chunk(self, conv: NormalizedConversation) -> list[KnowledgeChunk]:
        if conv.source_ai is AISource.PROJECT:
            return chunk_document(conv)
        return chunk_conversation(
            conv, max_message_chars=self._max_message_chars, target_chars=self._target_chunk_chars
        )

    async def embed_conversations(
        self,
        conversations: list[NormalizedConversation],
        *,
        dry_run: bool = False,
        force: bool = False,
        max_conversations: int | None = None,
        on_progress: Callable[[EmbeddingProgress], None] | None = None,
    ) -> EmbeddingBatchReport:
        selected = conversations[:max_conversations] if max_conversations else conversations
        report = EmbeddingBatchReport(
            total_conversations=len(selected),
            embedded_conversations=0,
            skipped_duplicates=0,
            skipped_trivial=0,
            failed_conversations=0,
            chunks_written=0,
            embedding_model=self._embedder.model_name,
            dry_run=dry_run,
        )
        if not dry_run and not self._graph.is_enabled:
            report.errors.append("Neo4j AuraDB is disabled: set NEO4J_ENABLED, NEO4J_URI and NEO4J_PASSWORD.")
            return report

        pending: list[tuple[NormalizedConversation, list[KnowledgeChunk], str]] = []
        for raw in selected:
            conv = sanitize_conversation(raw)
            if is_trivial_conversation(conv):
                report.skipped_trivial += 1
                continue
            fingerprint = self._fingerprint(conv)
            if not force and not dry_run:
                prev = await self._checkpoints.get_hash(CHECKPOINT_PREFIX + conv.source_ai.value, conv.external_id)
                if prev == fingerprint:
                    report.skipped_duplicates += 1
                    continue
            chunks = self.chunk(conv)
            if chunks:
                pending.append((conv, chunks, fingerprint))
            else:
                report.skipped_trivial += 1

        if dry_run:
            report.embedded_conversations = len(pending)
            report.chunks_written = sum(len(c) for _, c, _ in pending)
            return report

        started = time.monotonic()
        done = 0
        batch: list[tuple[NormalizedConversation, list[KnowledgeChunk], str]] = []
        batch_chunks = 0
        for i, item in enumerate(pending):
            batch.append(item)
            batch_chunks += len(item[1])
            if batch_chunks < self._chunks_per_batch and i < len(pending) - 1:
                continue
            written, failed = await self._store_batch(batch, report)
            report.chunks_written += written
            report.embedded_conversations += len(batch) - failed
            report.failed_conversations += failed
            done += len(batch)
            batch, batch_chunks = [], 0
            if on_progress:
                on_progress(
                    EmbeddingProgress(done, len(pending), report.chunks_written, time.monotonic() - started)
                )
        return report

    async def _store_batch(
        self,
        batch: list[tuple[NormalizedConversation, list[KnowledgeChunk], str]],
        report: EmbeddingBatchReport,
    ) -> tuple[int, int]:
        """Embeds and writes one batch. Returns ``(chunks_written, conversations_failed)``."""
        try:
            texts = [embedding_input(conv.title, ch.text) for conv, chunks, _ in batch for ch in chunks]
            vectors = await asyncio.to_thread(self._embedder.embed_documents, texts)
            items = []
            pos = 0
            for conv, chunks, _ in batch:
                items.append((conv, chunks, vectors[pos : pos + len(chunks)]))
                pos += len(chunks)
            written = await self._graph.replace_conversation_chunks(
                items, embedding_model=self._embedder.model_name
            )
        except Exception as exc:
            if len(batch) > 1:
                # Retry one by one so a single bad conversation cannot sink its whole batch.
                written = failed = 0
                for item in batch:
                    w, f = await self._store_batch([item], report)
                    written += w
                    failed += f
                return written, failed
            conv = batch[0][0]
            msg = f"[{conv.source_ai.value}:{conv.external_id}] {exc}"
            logger.warning("Embedding failed for %s", msg)
            report.errors.append(msg)
            return 0, 1

        for conv, chunks, fingerprint in batch:
            await self._checkpoints.mark_ingested(
                source_ai=CHECKPOINT_PREFIX + conv.source_ai.value,
                external_id=conv.external_id,
                content_hash=fingerprint,
                title=conv.title,
                entity_count=len(chunks),
                relation_count=0,
            )
        return written, 0

    async def link_similar_conversations(
        self,
        *,
        min_similarity: float = 0.85,
        top_k: int = 5,
        note_min_similarity: float = 0.70,
    ) -> ConversationLinkReport:
        """Rebuilds SIMILAR_TO links between all embedded conversations."""
        if not self._graph.is_enabled:
            return ConversationLinkReport(0, 0, 0, min_similarity, top_k)
        # Chats embedded before conversation vectors existed get theirs from the stored chunks.
        backfilled = await self._graph.backfill_conversation_embeddings()
        linked, links = await self._graph.link_similar_conversations(
            min_similarity=min_similarity,
            top_k=top_k,
            note_min_similarity=note_min_similarity,
        )
        return ConversationLinkReport(
            conversations_linked=linked,
            links_written=links,
            vectors_backfilled=backfilled,
            min_similarity=min_similarity,
            top_k=top_k,
        )

    async def search(
        self,
        query: str,
        *,
        source_ai: str | None = None,
        limit: int = 8,
    ) -> list[KnowledgeChunkHit]:
        if not self._graph.is_enabled or not query.strip():
            return []
        vec = await asyncio.to_thread(self._embedder.embed_query, query.strip())
        return await self._graph.search_chunks(vec, source_ai=source_ai, limit=limit)
