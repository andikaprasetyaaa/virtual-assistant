"""Custom Google ADK BaseMemoryService backed by RIN's SQLite MemoryRepository."""

from __future__ import annotations

import uuid
from typing import override

from google.adk.memory import BaseMemoryService
from google.adk.memory.base_memory_service import SearchMemoryResponse
from google.adk.memory.memory_entry import MemoryEntry
from google.adk.sessions import Session
from google.genai import types

from rin_assistant.domain.entities.memory import MemoryCategory, MemoryItem
from rin_assistant.domain.ports.repositories import MemoryRepository


class SQLiteADKMemoryService(BaseMemoryService):
    """Bridges Google ADK's memory protocol to Clean Architecture's SQLite MemoryRepository."""

    def __init__(self, memory_repo: MemoryRepository) -> None:
        self._repo = memory_repo

    @override
    async def add_session_to_memory(self, session: Session) -> None:
        user_id = session.user_id or "owner"
        for event in session.events:
            content = getattr(event, "content", None)
            if not content or not getattr(content, "parts", None):
                continue
            author = getattr(event, "author", "user")
            if author != "user":
                continue
            text = " ".join(
                p.text.strip() for p in content.parts if getattr(p, "text", None)
            ).strip()
            if len(text) < 18:
                continue
            # Persist notable personal statements as episodic memory
            await self._repo.add(
                MemoryItem(
                    id=uuid.uuid4().hex,
                    user_id=user_id,
                    category=MemoryCategory.EPISODIC,
                    content=text[:400],
                    importance=2,
                    tags=["adk_session", session.id],
                    source="adk_session",
                )
            )

    @override
    async def search_memory(
        self, *, app_name: str, user_id: str, query: str
    ) -> SearchMemoryResponse:
        items = await self._repo.search(query, user_id=user_id or "owner", limit=6)
        entries = [
            MemoryEntry(
                id=item.id,
                author=item.source,
                timestamp=item.created_at.isoformat(),
                custom_metadata={
                    "category": item.category.value,
                    "importance": item.importance,
                    "tags": item.tags,
                },
                content=types.Content(
                    role="user",
                    parts=[types.Part(text=f"[{item.category.value}] {item.content}")],
                ),
            )
            for item in items
        ]
        return SearchMemoryResponse(memories=entries)
