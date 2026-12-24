"""Turns Andika's software projects into nodes, passages and links in the knowledge graph."""

from __future__ import annotations

import asyncio

from rin_assistant.application.use_cases.knowledge_embedding import KnowledgeEmbeddingUseCase
from rin_assistant.domain.entities.knowledge_graph import (
    AISource,
    KnowledgeChunk,
    NormalizedConversation,
    NormalizedMessage,
)
from rin_assistant.domain.entities.project_knowledge import (
    ProjectKnowledge,
    ProjectPassageHit,
    ProjectSyncReport,
)
from rin_assistant.domain.ports.knowledge_graph import TextEmbedderPort
from rin_assistant.domain.ports.project_graph import ProjectGraphRepository
from rin_assistant.domain.services.knowledge_chunker import sanitize_conversation
from rin_assistant.domain.services.secret_sanitizer import sanitize_document


def redact_project(project: ProjectKnowledge) -> ProjectKnowledge:
    """Redacts credentials in every text of the project, in place, before anything leaves the Mac."""
    project.summary = sanitize_document(project.summary)
    project.recent_commits = [sanitize_document(c) for c in project.recent_commits]
    for doc in project.documents:
        doc.title = sanitize_document(doc.title)
        doc.text = sanitize_document(doc.text)
    return project


def project_conversations(project: ProjectKnowledge) -> list[NormalizedConversation]:
    """Each project document as a single-message conversation, the unit the archive stores."""
    return [
        NormalizedConversation(
            source_ai=AISource.PROJECT,
            external_id=f"{project.slug}/{doc.doc_id}",
            title=doc.title,
            messages=[NormalizedMessage(role="document", content=doc.text, timestamp=doc.updated_at)],
            created_at=doc.updated_at,
            updated_at=doc.updated_at,
            metadata={"single_doc": True, "data_kind": doc.kind.value},
        )
        for doc in project.documents
    ]


class ProjectKnowledgeUseCase:
    def __init__(
        self,
        embedding: KnowledgeEmbeddingUseCase,
        embedder: TextEmbedderPort,
        graph: ProjectGraphRepository | None,
        *,
        link_min_similarity: float = 0.74,
        link_top_k: int = 5,
    ) -> None:
        self._embedding = embedding
        self._embedder = embedder
        self._graph = graph
        self._link_min = link_min_similarity
        self._top_k = link_top_k

    def preview(self, project: ProjectKnowledge) -> list[tuple[NormalizedConversation, list[KnowledgeChunk]]]:
        """Exactly what ``sync`` would upload, after redaction. Touches neither network nor model."""
        conversations = map(sanitize_conversation, project_conversations(redact_project(project)))
        return [(conv, self._embedding.chunk(conv)) for conv in conversations]

    def _require_graph(self) -> ProjectGraphRepository:
        if self._graph is None:
            raise RuntimeError("Neo4j AuraDB is disabled: set NEO4J_ENABLED, NEO4J_URI and NEO4J_PASSWORD.")
        return self._graph

    async def sync(self, project: ProjectKnowledge, *, force: bool = False) -> ProjectSyncReport:
        graph = self._require_graph()
        conversations = project_conversations(redact_project(project))
        done = await self._embedding.embed_conversations(conversations, force=force)
        report = ProjectSyncReport(
            slug=project.slug,
            documents=len(project.documents),
            passages=done.chunks_written,
            unchanged=done.skipped_duplicates,
            errors=list(done.errors),
        )
        missing = await graph.upsert_project(project)
        if missing and not done.errors:
            # The local checkpoint says "embedded" but the graph has no passages: the project was
            # forgotten, or the database was reset. Embed exactly those again.
            wanted = {f"{project.slug}/{doc_id}" for doc_id in missing}
            again = await self._embedding.embed_conversations(
                [c for c in conversations if c.external_id in wanted], force=True
            )
            report.passages += again.chunks_written
            report.unchanged = max(0, report.unchanged - again.embedded_conversations)
            report.errors += again.errors
            missing = await graph.upsert_project(project)
        if missing:
            report.errors.append(f"[{project.slug}] not stored: {', '.join(missing[:5])}")
        report.removed = len(await graph.prune_documents(project.slug, [d.doc_id for d in project.documents]))
        report.links = await graph.link_documents(
            project.slug, min_similarity=self._link_min, top_k=self._top_k
        )
        return report

    async def forget(self, slug: str) -> int:
        return await self._require_graph().remove_project(slug)

    async def list_projects(self) -> list[dict[str, object]]:
        return await self._require_graph().list_projects()

    async def search(self, query: str, *, project: str | None = None, limit: int = 8) -> list[ProjectPassageHit]:
        graph = self._require_graph()
        vec = await asyncio.to_thread(self._embedder.embed_query, query.strip())
        return await graph.search_passages(vec, project=project, limit=limit)
