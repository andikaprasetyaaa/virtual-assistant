"""Long-Term Memory and Extensible Knowledge Base (RAG) Use Cases."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime
from pathlib import Path

from rin_assistant.domain.entities.memory import (
    KnowledgeChunk,
    KnowledgeDocument,
    MemoryCategory,
    MemoryItem,
)
from rin_assistant.domain.ports.repositories import KnowledgeRepository, MemoryRepository


def _chunk_text(text: str, chunk_size: int = 700, overlap: int = 120) -> list[str]:
    """Splits text into overlapping semantic-friendly chunks along paragraph/sentence boundaries."""
    cleaned = text.strip()
    if not cleaned:
        return []
    if len(cleaned) <= chunk_size:
        return [cleaned]

    chunks: list[str] = []
    start = 0
    length = len(cleaned)
    while start < length:
        end = min(start + chunk_size, length)
        if end < length:
            split_at = cleaned.rfind("\n\n", start + chunk_size // 2, end)
            if split_at == -1:
                split_at = cleaned.rfind(". ", start + chunk_size // 2, end)
            if split_at != -1:
                end = split_at + 1
        piece = cleaned[start:end].strip()
        if piece:
            chunks.append(piece)
        if end >= length:
            break
        start = max(end - overlap, start + 1)
    return chunks


class MemoryAndKnowledgeUseCase:
    """Manages personal long-term memory and extensible RAG documents."""

    def __init__(
        self,
        memory_repo: MemoryRepository,
        knowledge_repo: KnowledgeRepository,
    ) -> None:
        self._memory = memory_repo
        self._knowledge = knowledge_repo

    # --- Long-Term Personal Memory ---

    async def remember(
        self,
        *,
        content: str,
        category: MemoryCategory = MemoryCategory.FACT,
        importance: int = 3,
        tags: list[str] | None = None,
        user_id: str = "owner",
        source: str = "conversation",
    ) -> MemoryItem:
        item = MemoryItem(
            id=uuid.uuid4().hex,
            user_id=user_id,
            category=category,
            content=content.strip(),
            importance=max(1, min(5, importance)),
            tags=tags or [],
            source=source,
        )
        return await self._memory.add(item)

    async def recall(
        self,
        query: str,
        *,
        user_id: str = "owner",
        limit: int = 6,
    ) -> list[MemoryItem]:
        return await self._memory.search(query, user_id=user_id, limit=limit)

    async def list_memories(
        self,
        *,
        user_id: str = "owner",
        category: MemoryCategory | None = None,
        limit: int = 100,
    ) -> list[MemoryItem]:
        return await self._memory.list_memories(
            user_id=user_id, category=category, limit=limit
        )

    async def forget(self, memory_id: str) -> bool:
        return await self._memory.delete(memory_id)

    # --- Knowledge Base (RAG) ---

    async def ingest_document(
        self,
        *,
        title: str,
        content: str,
        source_path: str = "manual",
        tags: list[str] | None = None,
    ) -> KnowledgeDocument:
        doc_id = uuid.uuid5(uuid.NAMESPACE_URL, f"{source_path}:{title}").hex
        now = datetime.now(UTC)
        pieces = _chunk_text(content)
        chunks = [
            KnowledgeChunk(
                id=f"{doc_id}_{idx}",
                document_id=doc_id,
                document_title=title.strip(),
                chunk_index=idx,
                content=piece,
            )
            for idx, piece in enumerate(pieces)
        ]
        doc = KnowledgeDocument(
            id=doc_id,
            title=title.strip(),
            content=content.strip(),
            source_path=source_path,
            tags=tags or [],
            chunk_count=len(chunks),
            created_at=now,
            updated_at=now,
        )
        return await self._knowledge.upsert_document(doc, chunks)

    async def sync_directory(self, directory: Path) -> int:
        """Indexes `.md`, `.txt`, and `.json` files placed in the user's knowledge directory."""
        if not directory.exists():
            return 0
        count = 0
        for ext in ("*.md", "*.txt", "*.json"):
            for path in sorted(directory.rglob(ext)):
                if path.name.startswith("."):
                    continue
                content = path.read_text(encoding="utf-8", errors="ignore").strip()
                if not content:
                    continue
                rel = str(path.relative_to(directory))
                await self.ingest_document(
                    title=path.stem.replace("_", " ").replace("-", " ").title(),
                    content=content,
                    source_path=rel,
                    tags=[path.suffix.lstrip(".")],
                )
                count += 1
        return count

    async def search_knowledge(self, query: str, limit: int = 5) -> list[KnowledgeChunk]:
        return await self._knowledge.search_chunks(query, limit=limit)

    async def list_documents(self, limit: int = 100) -> list[KnowledgeDocument]:
        return await self._knowledge.list_documents(limit=limit)

    async def delete_document(self, document_id: str) -> bool:
        return await self._knowledge.delete_document(document_id)
