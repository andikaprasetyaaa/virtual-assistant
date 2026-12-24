"""Port for the project part of the knowledge graph (separate from the chat archive port)."""

from __future__ import annotations

from abc import ABC, abstractmethod
from typing import Any

from rin_assistant.domain.entities.project_knowledge import ProjectKnowledge, ProjectPassageHit


class ProjectGraphRepository(ABC):
    @abstractmethod
    async def initialize(self) -> None: ...

    @abstractmethod
    async def upsert_project(self, project: ProjectKnowledge) -> list[str]:
        """Writes the project node and its technologies, and ties its embedded documents to it.

        Returns the ids of documents that have no passages stored, so the caller can embed them.
        """

    @abstractmethod
    async def prune_documents(self, slug: str, keep_doc_ids: list[str]) -> list[str]:
        """Deletes documents (and passages) no longer in the project. Returns their ids."""

    @abstractmethod
    async def remove_project(self, slug: str) -> int:
        """Deletes the project with everything it owns. Returns how many documents went."""

    @abstractmethod
    async def link_documents(self, slug: str, *, min_similarity: float, top_k: int) -> int:
        """Rebuilds SIMILAR_TO from this project's documents to past chats and other projects."""

    @abstractmethod
    async def list_projects(self) -> list[dict[str, Any]]: ...

    @abstractmethod
    async def search_passages(
        self, query_embedding: list[float], *, project: str | None = None, limit: int = 8
    ) -> list[ProjectPassageHit]:
        """Passages of project documents closest to the query, best first."""
