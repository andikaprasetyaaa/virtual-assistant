"""Project nodes in AuraDB: ``(:CodeProject)-[:HAS_DOC]->(:ProjectDoc)-[:HAS_CHUNK]->(:ProjectChunk)``.

Labels matter here. The Worker's public graph endpoints return every ``:Entity`` (some of which
also carry ``:Project`` and ``:Technology``), so project knowledge uses labels of its own and is
never an ``:Entity``: only the owner-only queries can reach it.

A project document is also a ``:Conversation`` and its passages are also ``:Chunk``, so the
existing archive search and SIMILAR_TO links cover projects and past chats alike. Projects are tied
to each other by the ``:Tech`` nodes they share; a link from their average vectors was tried and
dropped, because any two sets of English technical documents score alike.
"""

from __future__ import annotations

import logging
from datetime import datetime
from typing import Any

from rin_assistant.domain.entities.knowledge_graph import AISource, normalize_entity_key
from rin_assistant.domain.entities.project_knowledge import ProjectKnowledge, ProjectPassageHit
from rin_assistant.domain.ports.project_graph import ProjectGraphRepository
from rin_assistant.infrastructure.graph.neo4j_adapter import (
    CONVERSATION_VECTOR_INDEX,
    Neo4jAuraKnowledgeGraphRepository,
)

logger = logging.getLogger(__name__)

PROJECT_CHUNK_VECTOR_INDEX = "rin_project_chunk_embedding"


def project_doc_key(slug: str, doc_id: str) -> str:
    return f"{AISource.PROJECT.value}:{slug}/{doc_id}"


def _iso(value: datetime | None) -> str | None:
    return value.isoformat() if value else None


class Neo4jProjectGraphRepository(ProjectGraphRepository):
    def __init__(self, graph: Neo4jAuraKnowledgeGraphRepository, *, embedding_dim: int) -> None:
        self._graph = graph
        self._dim = embedding_dim

    async def initialize(self) -> None:
        async with self._graph.session() as session:
            for statement in (
                "CREATE CONSTRAINT rin_code_project_slug IF NOT EXISTS FOR (p:CodeProject) REQUIRE p.slug IS UNIQUE",
                "CREATE CONSTRAINT rin_tech_key IF NOT EXISTS FOR (t:Tech) REQUIRE t.key IS UNIQUE",
                "CREATE INDEX rin_project_chunk_project IF NOT EXISTS FOR (k:ProjectChunk) ON (k.project)",
                "CREATE INDEX rin_project_doc_project IF NOT EXISTS FOR (c:ProjectDoc) ON (c.project)",
                f"CREATE VECTOR INDEX {PROJECT_CHUNK_VECTOR_INDEX} IF NOT EXISTS "
                "FOR (k:ProjectChunk) ON (k.embedding) "
                "OPTIONS {indexConfig: {`vector.dimensions`: $dim, `vector.similarity_function`: 'cosine'}}",
            ):
                await (await session.run(statement, dim=self._dim)).consume()

    async def upsert_project(self, project: ProjectKnowledge) -> list[str]:
        docs = [
            {
                "key": project_doc_key(project.slug, d.doc_id),
                "doc_id": d.doc_id,
                "kind": d.kind.value,
                "summary": " ".join(d.text.split())[:300],
            }
            for d in project.documents
        ]
        stack = [{"key": normalize_entity_key(t), "name": t} for t in project.stack]
        props = {
            "name": project.name,
            "aliases": project.aliases,
            "summary": project.summary,
            "path": project.path,
            "repo": project.repo,
            "scope": project.scope.value,
            "stack": project.stack,
            "languages": [f"{name} {count}" for name, count in project.languages.items()],
            "commit_count": project.commit_count,
            "recent_commits": project.recent_commits,
            "files": project.files,
            "doc_count": len(docs),
        }
        async with self._graph.session() as session:
            await (
                await session.run(
                    """
                    MERGE (p:CodeProject {slug: $slug})
                    ON CREATE SET p.created_at = datetime()
                    SET p += $props,
                        p.first_commit_at = datetime($first_commit_at),
                        p.last_commit_at = datetime($last_commit_at),
                        p.updated_at = datetime()
                    """,
                    slug=project.slug,
                    props=props,
                    first_commit_at=_iso(project.first_commit_at),
                    last_commit_at=_iso(project.last_commit_at),
                )
            ).consume()
            stored = await session.run(
                """
                MATCH (p:CodeProject {slug: $slug})
                UNWIND $docs AS d
                MATCH (c:Conversation {conv_key: d.key})-[:HAS_CHUNK]->(k:Chunk)
                SET c:ProjectDoc, c.project = $slug, c.doc_path = d.doc_id,
                    c.data_kind = d.kind, c.summary = d.summary,
                    k:ProjectChunk, k.project = $slug
                MERGE (p)-[:HAS_DOC]->(c)
                RETURN DISTINCT d.doc_id AS doc_id
                """,
                slug=project.slug,
                docs=docs,
            )
            present = {str(rec["doc_id"]) async for rec in stored}
            await (
                await session.run("MATCH (:CodeProject {slug: $slug})-[u:USES]->(:Tech) DELETE u", slug=project.slug)
            ).consume()
            await (
                await session.run(
                    """
                    MATCH (p:CodeProject {slug: $slug})
                    UNWIND $stack AS row
                    MERGE (t:Tech {key: row.key})
                    ON CREATE SET t.name = row.name
                    MERGE (p)-[:USES]->(t)
                    """,
                    slug=project.slug,
                    stack=stack,
                )
            ).consume()
        return [d.doc_id for d in project.documents if d.doc_id not in present]

    async def prune_documents(self, slug: str, keep_doc_ids: list[str]) -> list[str]:
        keep = [project_doc_key(slug, d) for d in keep_doc_ids]
        async with self._graph.session() as session:
            res = await session.run(
                """
                MATCH (c:Conversation)
                WHERE c.conv_key STARTS WITH $prefix AND NOT c.conv_key IN $keep
                RETURN c.conv_key AS key
                """,
                prefix=project_doc_key(slug, ""),
                keep=keep,
            )
            gone = [str(rec["key"]) async for rec in res]
            await self._delete_documents(session, gone)
        return [key.removeprefix(project_doc_key(slug, "")) for key in gone]

    async def remove_project(self, slug: str) -> int:
        removed = await self.prune_documents(slug, [])
        async with self._graph.session() as session:
            await (await session.run("MATCH (p:CodeProject {slug: $slug}) DETACH DELETE p", slug=slug)).consume()
            await (await session.run("MATCH (t:Tech) WHERE NOT (t)<-[:USES]-() DELETE t")).consume()
        return len(removed)

    @staticmethod
    async def _delete_documents(session: Any, keys: list[str]) -> None:
        for start in range(0, len(keys), 50):
            await (
                await session.run(
                    """
                    UNWIND $keys AS key
                    MATCH (c:Conversation {conv_key: key})
                    OPTIONAL MATCH (c)-[:HAS_CHUNK]->(k:Chunk)
                    DETACH DELETE k, c
                    """,
                    keys=keys[start : start + 50],
                )
            ).consume()

    async def link_documents(self, slug: str, *, min_similarity: float, top_k: int) -> int:
        async with self._graph.session() as session:
            await (await session.run(f"CALL db.awaitIndex('{CONVERSATION_VECTOR_INDEX}', 300)")).consume()
            await (
                await session.run("MATCH (:ProjectDoc {project: $slug})-[r:SIMILAR_TO]-() DELETE r", slug=slug)
            ).consume()
            # The nearest neighbours of a document are mostly its own siblings, so look further out
            # than top_k and keep the best ones outside the project.
            res = await session.run(
                f"""
                MATCH (a:ProjectDoc {{project: $slug}}) WHERE a.embedding IS NOT NULL
                CALL db.index.vector.queryNodes('{CONVERSATION_VECTOR_INDEX}', $pool, a.embedding)
                YIELD node AS b, score
                WITH a, b, 2 * score - 1 AS sim
                WHERE sim >= $min_sim AND coalesce(b.project, '') <> $slug
                ORDER BY sim DESC
                WITH a, collect({{node: b, sim: sim}})[..$top_k] AS best
                UNWIND best AS hit
                WITH a, hit.node AS b, hit.sim AS sim
                WITH CASE WHEN a.conv_key < b.conv_key THEN a ELSE b END AS x,
                     CASE WHEN a.conv_key < b.conv_key THEN b ELSE a END AS y, sim
                MERGE (x)-[r:SIMILAR_TO]->(y)
                SET r.similarity = round(sim, 4), r.linked_at = datetime()
                RETURN count(DISTINCT r) AS links
                """,
                slug=slug,
                pool=60 + top_k,
                min_sim=min_similarity,
                top_k=top_k,
            )
            row = await res.single()
        return int(row["links"]) if row else 0

    async def list_projects(self) -> list[dict[str, Any]]:
        async with self._graph.session() as session:
            res = await session.run(
                """
                MATCH (p:CodeProject)
                OPTIONAL MATCH (p)-[:HAS_DOC]->(c:ProjectDoc)
                RETURN p.slug AS slug, p.name AS name, p.scope AS scope, p.stack AS stack,
                       toString(p.last_commit_at) AS last_commit_at,
                       count(c) AS documents, sum(coalesce(c.chunk_count, 0)) AS passages
                ORDER BY slug
                """
            )
            return [dict(rec) async for rec in res]

    async def search_passages(
        self, query_embedding: list[float], *, project: str | None = None, limit: int = 8
    ) -> list[ProjectPassageHit]:
        fields = """
            MATCH (c:ProjectDoc)-[:HAS_CHUNK]->(k)
            RETURN k.project AS project, c.doc_path AS doc_path, c.data_kind AS kind, c.title AS title,
                   k.text AS text, 2 * score - 1 AS score
            ORDER BY score DESC
        """
        if project:
            # Exact comparison: a few hundred passages at most, and the shared index would mostly
            # return other projects' passages.
            query = f"""
                MATCH (k:ProjectChunk {{project: $project}})
                WITH k, vector.similarity.cosine(k.embedding, $vec) AS score
                ORDER BY score DESC LIMIT $limit
                {fields}
            """
        else:
            query = f"""
                CALL db.index.vector.queryNodes('{PROJECT_CHUNK_VECTOR_INDEX}', $limit, $vec)
                YIELD node AS k, score
                {fields}
            """
        async with self._graph.session() as session:
            res = await session.run(query, vec=query_embedding, project=project, limit=limit)
            return [
                ProjectPassageHit(
                    project=str(r["project"]),
                    doc_path=str(r["doc_path"]),
                    kind=str(r["kind"]),
                    title=str(r["title"]),
                    text=str(r["text"]),
                    score=round(float(r["score"]), 4),
                )
                async for r in res
            ]
