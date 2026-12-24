"""Domain Ports for Neo4j Knowledge Graph, LLM Extraction, and Import Checkpoints."""

from __future__ import annotations

from abc import ABC, abstractmethod
from typing import Any

from rin_assistant.domain.entities.knowledge_graph import (
    ExtractedKnowledge,
    GraphSearchHit,
    GraphStats,
    KnowledgeChunk,
    KnowledgeChunkHit,
    NormalizedConversation,
)


class KnowledgeGraphRepository(ABC):
    """Port for persisting and querying cross-AI Knowledge Graph nodes & relations."""

    @property
    @abstractmethod
    def is_enabled(self) -> bool: ...

    @abstractmethod
    async def initialize(self) -> None: ...

    @abstractmethod
    async def close(self) -> None: ...

    @abstractmethod
    async def verify_connectivity(self) -> tuple[bool, str]: ...

    @abstractmethod
    async def upsert_extracted_knowledge(self, knowledge: ExtractedKnowledge) -> tuple[int, int]:
        """Persists extracted entities & relations. Returns ``(entities_upserted, relations_upserted)``."""
        ...

    @abstractmethod
    async def search_graph(
        self,
        query: str,
        *,
        query_embedding: list[float] | None = None,
        source_ai: str | None = None,
        limit: int = 8,
        hops: int = 1,
    ) -> list[GraphSearchHit]: ...

    @abstractmethod
    async def get_entity_neighborhood(
        self,
        entity_name: str,
        *,
        hops: int = 2,
        limit: int = 25,
    ) -> dict[str, Any]: ...

    @abstractmethod
    async def get_stats(self) -> GraphStats: ...

    @abstractmethod
    async def get_subgraph(
        self,
        *,
        source_ai: str | None = None,
        limit: int = 80,
    ) -> dict[str, Any]: ...

    @abstractmethod
    async def replace_conversation_chunks(
        self,
        items: list[tuple[NormalizedConversation, list[KnowledgeChunk], list[list[float]]]],
        *,
        embedding_model: str,
    ) -> int:
        """Stores each conversation with its chunks and their vectors, replacing chunks from
        an earlier run of the same conversation. Returns the number of chunks written."""
        ...

    @abstractmethod
    async def search_chunks(
        self,
        query_embedding: list[float],
        *,
        source_ai: str | None = None,
        limit: int = 8,
        max_per_conversation: int = 2,
    ) -> list[KnowledgeChunkHit]: ...

    @abstractmethod
    async def backfill_conversation_embeddings(self) -> int:
        """Gives each embedded conversation that lacks one a conversation vector (the mean of its
        chunk vectors). Returns how many conversations were filled."""
        ...

    @abstractmethod
    async def link_similar_conversations(
        self,
        *,
        min_similarity: float,
        top_k: int,
        note_min_similarity: float | None = None,
    ) -> tuple[int, int]:
        """Rebuilds SIMILAR_TO between conversations from their vectors: each one links to its
        ``top_k`` nearest conversations whose cosine similarity is at least ``min_similarity``
        (``note_min_similarity`` when either side is a note Rin saved, source "rin";
        the adapter's own threshold when either side is a project document, and never between two
        documents of the same project, which their project node already ties together).
        Returns ``(conversations_linked, links_written)``."""
        ...


class TextEmbedderPort(ABC):
    """Port for turning text into dense vectors (documents at import time, queries at search time)."""

    @property
    @abstractmethod
    def model_name(self) -> str: ...

    @property
    @abstractmethod
    def dimension(self) -> int: ...

    @abstractmethod
    def embed_documents(self, texts: list[str]) -> list[list[float]]: ...

    @abstractmethod
    def embed_query(self, text: str) -> list[float]: ...


class GraphExtractorPort(ABC):
    """Port for extracting structured entities, relations, and embeddings from conversations."""

    @abstractmethod
    async def extract(self, conversation: NormalizedConversation) -> ExtractedKnowledge: ...

    @abstractmethod
    async def embed_text(self, text: str) -> list[float] | None: ...


class IngestionCheckpointRepository(ABC):
    """Port for idempotent, resumable Multi-AI export tracking."""

    @abstractmethod
    async def get_hash(self, source_ai: str, external_id: str) -> str | None: ...

    @abstractmethod
    async def mark_ingested(
        self,
        source_ai: str,
        external_id: str,
        content_hash: str,
        title: str,
        entity_count: int,
        relation_count: int,
    ) -> None: ...

    @abstractmethod
    async def list_ingested(
        self,
        *,
        source_ai: str | None = None,
        limit: int = 100,
    ) -> list[dict[str, Any]]: ...
