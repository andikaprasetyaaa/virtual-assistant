"""Neo4j AuraDB Adapter & Disabled Null Implementation for KnowledgeGraphRepository."""

from __future__ import annotations

import logging
from collections import defaultdict
from datetime import UTC, datetime
from typing import Any

import certifi
from neo4j import (
    AsyncDriver,
    AsyncGraphDatabase,
    AsyncSession,
    NotificationDisabledClassification,
    TrustCustomCAs,
)

from rin_assistant.config import Settings
from rin_assistant.domain.entities.knowledge_graph import (
    ALLOWED_RELATION_TYPES,
    EntityType,
    ExtractedKnowledge,
    GraphSearchHit,
    GraphStats,
    KnowledgeChunk,
    KnowledgeChunkHit,
    NormalizedConversation,
    normalize_entity_key,
    sanitize_relation_type,
)
from rin_assistant.domain.ports.knowledge_graph import KnowledgeGraphRepository
from rin_assistant.domain.services.vector_math import mean_unit_vector

logger = logging.getLogger(__name__)


class NullKnowledgeGraphRepository(KnowledgeGraphRepository):
    """Graceful no-op repository used when `NEO4J_ENABLED=false` or credentials are absent."""

    @property
    def is_enabled(self) -> bool:
        return False

    async def initialize(self) -> None:
        return None

    async def close(self) -> None:
        return None

    async def verify_connectivity(self) -> tuple[bool, str]:
        return False, "Neo4j AuraDB is disabled (set NEO4J_ENABLED=true, NEO4J_URI, NEO4J_PASSWORD)."

    async def upsert_extracted_knowledge(self, knowledge: ExtractedKnowledge) -> tuple[int, int]:
        return 0, 0

    async def search_graph(
        self,
        query: str,
        *,
        query_embedding: list[float] | None = None,
        source_ai: str | None = None,
        limit: int = 8,
        hops: int = 1,
    ) -> list[GraphSearchHit]:
        return []

    async def get_entity_neighborhood(
        self,
        entity_name: str,
        *,
        hops: int = 2,
        limit: int = 25,
    ) -> dict[str, Any]:
        return {"found": False, "entity": None, "neighbors": [], "edges": []}

    async def get_stats(self) -> GraphStats:
        return GraphStats(connected=False, backend="disabled")

    async def get_subgraph(
        self,
        *,
        source_ai: str | None = None,
        limit: int = 80,
    ) -> dict[str, Any]:
        return {"nodes": [], "edges": []}


    async def replace_conversation_chunks(
        self,
        items: list[tuple[NormalizedConversation, list[KnowledgeChunk], list[list[float]]]],
        *,
        embedding_model: str,
    ) -> int:
        return 0

    async def search_chunks(
        self,
        query_embedding: list[float],
        *,
        source_ai: str | None = None,
        limit: int = 8,
        max_per_conversation: int = 2,
    ) -> list[KnowledgeChunkHit]:
        return []

    async def backfill_conversation_embeddings(self) -> int:
        return 0

    async def link_similar_conversations(
        self,
        *,
        min_similarity: float,
        top_k: int,
        note_min_similarity: float | None = None,
    ) -> tuple[int, int]:
        return 0, 0


CHUNK_VECTOR_INDEX = "rin_chunk_embedding"
CONVERSATION_VECTOR_INDEX = "rin_conversation_embedding"


def _iso(dt: datetime | None) -> str | None:
    return dt.isoformat() if dt else None


class Neo4jAuraKnowledgeGraphRepository(KnowledgeGraphRepository):
    """Async Neo4j AuraDB adapter using Bolt TLS (`neo4j+s://...`) and pure Cypher."""

    def __init__(self, settings: Settings) -> None:
        self._settings = settings
        self._driver: AsyncDriver | None = None

    @property
    def is_enabled(self) -> bool:
        return self._settings.has_neo4j_config

    def _ensure_driver(self) -> AsyncDriver:
        if self._driver is None:
            uri = self._settings.neo4j_uri.strip()
            auth = (
                self._settings.neo4j_username.strip(),
                self._settings.neo4j_password.strip(),
            )
            if uri.startswith(("neo4j+s://", "bolt+s://")):
                base_uri = uri.replace("+s://", "://", 1)
                self._driver = AsyncGraphDatabase.driver(
                    base_uri,
                    auth=auth,
                    encrypted=True,
                    trusted_certificates=TrustCustomCAs(certifi.where()),
                )
            else:
                self._driver = AsyncGraphDatabase.driver(uri, auth=auth)
        return self._driver

    async def initialize(self) -> None:
        if not self.is_enabled:
            return
        driver = self._ensure_driver()
        await driver.verify_connectivity()
        schema_statements = [
            "CREATE CONSTRAINT rin_entity_key IF NOT EXISTS FOR (e:Entity) REQUIRE e.canonical_key IS UNIQUE",
            "CREATE CONSTRAINT rin_conv_key IF NOT EXISTS FOR (c:Conversation) REQUIRE c.conv_key IS UNIQUE",
            "CREATE CONSTRAINT rin_source_name IF NOT EXISTS FOR (s:AISource) REQUIRE s.name IS UNIQUE",
            "CREATE INDEX rin_entity_type_idx IF NOT EXISTS FOR (e:Entity) ON (e.entity_type)",
            "CREATE FULLTEXT INDEX rin_entity_fulltext IF NOT EXISTS FOR (e:Entity) ON EACH [e.name, e.summary, e.aliases_text]",
            (
                "CREATE VECTOR INDEX rin_entity_embedding IF NOT EXISTS "
                "FOR (e:Entity) ON (e.embedding) "
                "OPTIONS {indexConfig: {`vector.dimensions`: $dim, `vector.similarity_function`: 'cosine'}}"
            ),
            "CREATE CONSTRAINT rin_chunk_key IF NOT EXISTS FOR (k:Chunk) REQUIRE k.chunk_key IS UNIQUE",
            "CREATE INDEX rin_chunk_conv_idx IF NOT EXISTS FOR (k:Chunk) ON (k.conv_key)",
            (
                f"CREATE VECTOR INDEX {CHUNK_VECTOR_INDEX} IF NOT EXISTS "
                "FOR (k:Chunk) ON (k.embedding) "
                "OPTIONS {indexConfig: {`vector.dimensions`: $chunk_dim, `vector.similarity_function`: 'cosine'}}"
            ),
            (
                f"CREATE VECTOR INDEX {CONVERSATION_VECTOR_INDEX} IF NOT EXISTS "
                "FOR (c:Conversation) ON (c.embedding) "
                "OPTIONS {indexConfig: {`vector.dimensions`: $chunk_dim, `vector.similarity_function`: 'cosine'}}"
            ),
        ]
        async with driver.session(database=self._settings.neo4j_database) as session:
            for stmt in schema_statements:
                try:
                    await session.run(
                        stmt,
                        dim=self._settings.graph_embedding_dim,
                        chunk_dim=self._settings.knowledge_embedding_dim,
                    )
                except Exception as exc:
                    logger.warning("Neo4j schema/index statement skipped (%s): %s", stmt[:48], exc)

    def session(self) -> AsyncSession:
        """A session on the configured database, for the other repositories that share this driver."""
        return self._ensure_driver().session(
            database=self._settings.neo4j_database,
            notifications_disabled_classifications=[NotificationDisabledClassification.DEPRECATION],
        )

    async def close(self) -> None:
        if self._driver is not None:
            await self._driver.close()
            self._driver = None

    async def verify_connectivity(self) -> tuple[bool, str]:
        if not self.is_enabled:
            return False, "Neo4j AuraDB is disabled in configuration."
        try:
            driver = self._ensure_driver()
            await driver.verify_connectivity()
            return True, f"Connected to Neo4j AuraDB ({self._settings.neo4j_uri})"
        except Exception as exc:
            return False, f"Neo4j AuraDB connection failed: {exc}"

    async def upsert_extracted_knowledge(self, knowledge: ExtractedKnowledge) -> tuple[int, int]:
        if not self.is_enabled:
            return 0, 0
        driver = self._ensure_driver()
        conv_key = f"{knowledge.source_ai.value}:{knowledge.conversation_id}"
        observed_iso = (knowledge.observed_at or datetime.now(UTC)).isoformat()

        valid_labels = {et.value for et in EntityType}
        grouped_entities: dict[str, list[dict[str, Any]]] = defaultdict(list)
        total_entities = 0
        for e in knowledge.entities:
            if not e.canonical_key:
                continue
            label = e.entity_type.value if e.entity_type.value in valid_labels else "Concept"
            grouped_entities[label].append(
                {
                    "canonical_key": e.canonical_key,
                    "name": e.name,
                    "entity_type": label,
                    "summary": e.summary,
                    "aliases": e.aliases,
                    "confidence": e.confidence,
                    "embedding": e.embedding,
                }
            )
            total_entities += 1

        is_dummy = bool(
            knowledge.metadata.get("is_dummy")
            or str(knowledge.conversation_id).startswith("dummy:")
        )
        data_kind = str(knowledge.metadata.get("data_kind") or "conversation")

        grouped_rels: dict[str, list[dict[str, Any]]] = defaultdict(list)
        total_rels = 0
        for rel in knowledge.relations:
            cypher_rel, orig_label = sanitize_relation_type(rel.relation_type)
            if cypher_rel not in ALLOWED_RELATION_TYPES:
                cypher_rel = "RELATES_TO"
            grouped_rels[cypher_rel].append(
                {
                    "source_key": rel.source_key,
                    "target_key": rel.target_key,
                    "fact": rel.fact,
                    "label": rel.label or orig_label,
                    "confidence": rel.confidence,
                    "observed_at": (
                        rel.observed_at or knowledge.observed_at or datetime.now(UTC)
                    ).isoformat(),
                }
            )
            total_rels += 1

        async with driver.session(database=self._settings.neo4j_database) as session:
            # 1. Conversation + AISource provenance nodes
            await session.run(
                """
                MERGE (s:AISource {name: $source_ai})
                MERGE (c:Conversation {conv_key: $conv_key})
                ON CREATE SET c.created_at = datetime($observed_at)
                SET c.external_id = $external_id,
                    c.source_ai = $source_ai,
                    c.title = $title,
                    c.summary = $summary,
                    c.key_facts = $key_facts,
                    c.data_kind = $data_kind,
                    c.is_dummy = $is_dummy,
                    c.updated_at = datetime()
                MERGE (c)-[:FROM_SOURCE]->(s)
                """,
                conv_key=conv_key,
                external_id=knowledge.conversation_id,
                source_ai=knowledge.source_ai.value,
                title=knowledge.conversation_title,
                summary=knowledge.summary,
                key_facts=knowledge.key_facts,
                data_kind=data_kind,
                is_dummy=is_dummy,
                observed_at=observed_iso,
            )

            # 2. Canonical Entities with secondary Ontology label (:Entity:<EntityType>) + MENTIONED_IN edge
            for entity_label, rows in grouped_entities.items():
                # Safe: entity_label is strictly validated against EntityType enum values
                entity_cypher = f"""
                    UNWIND $rows AS row
                    MERGE (e:Entity {{canonical_key: row.canonical_key}})
                    ON CREATE SET
                        e.name = row.name,
                        e.entity_type = row.entity_type,
                        e.summary = row.summary,
                        e.aliases = row.aliases,
                        e.source_ais = [$source_ai],
                        e.mention_count = 1,
                        e.confidence = row.confidence,
                        e.created_at = datetime()
                    ON MATCH SET
                        e.entity_type = coalesce(e.entity_type, row.entity_type),
                        e.summary = CASE
                            WHEN size(coalesce(row.summary, '')) > size(coalesce(e.summary, ''))
                            THEN row.summary
                            ELSE e.summary
                        END,
                        e.aliases = reduce(
                            acc = [],
                            x IN (coalesce(e.aliases, []) + row.aliases) |
                            CASE WHEN x IN acc THEN acc ELSE acc + x END
                        ),
                        e.source_ais = CASE
                            WHEN e.source_ais IS NULL THEN [$source_ai]
                            WHEN NOT $source_ai IN e.source_ais THEN e.source_ais + $source_ai
                            ELSE e.source_ais
                        END,
                        e.mention_count = coalesce(e.mention_count, 0) + 1,
                        e.confidence = CASE
                            WHEN row.confidence > coalesce(e.confidence, 0.0) THEN row.confidence
                            ELSE e.confidence
                        END
                    SET e:{entity_label},
                        e.updated_at = datetime(),
                        e.aliases_text = reduce(acc = '', a IN coalesce(e.aliases, []) | acc + ' ' + a),
                        e.embedding = CASE
                            WHEN row.embedding IS NOT NULL THEN row.embedding
                            ELSE e.embedding
                        END
                    WITH e
                    MATCH (c:Conversation {{conv_key: $conv_key}})
                    MERGE (e)-[:MENTIONED_IN]->(c)
                """
                await session.run(
                    entity_cypher,
                    rows=rows,
                    source_ai=knowledge.source_ai.value,
                    conv_key=conv_key,
                )

            # 3. Typed Relations grouped by allowlisted Cypher relationship type
            for rel_type, rows in grouped_rels.items():
                # Safe: rel_type is strictly checked against ALLOWED_RELATION_TYPES
                cypher = f"""
                    UNWIND $rows AS row
                    MATCH (a:Entity {{canonical_key: row.source_key}})
                    MATCH (b:Entity {{canonical_key: row.target_key}})
                    MERGE (a)-[r:{rel_type} {{conversation_id: $conv_key}}]->(b)
                    SET r.fact = row.fact,
                        r.label = row.label,
                        r.source_ai = $source_ai,
                        r.confidence = row.confidence,
                        r.observed_at = datetime(row.observed_at),
                        r.updated_at = datetime()
                """
                await session.run(
                    cypher,
                    rows=rows,
                    conv_key=conv_key,
                    source_ai=knowledge.source_ai.value,
                )

        return total_entities, total_rels

    async def replace_conversation_chunks(
        self,
        items: list[tuple[NormalizedConversation, list[KnowledgeChunk], list[list[float]]]],
        *,
        embedding_model: str,
    ) -> int:
        if not self.is_enabled or not items:
            return 0
        convs: list[dict[str, Any]] = []
        rows: list[dict[str, Any]] = []
        for conv, chunks, vectors in items:
            if len(chunks) != len(vectors):
                raise ValueError(f"{conv.external_id}: {len(chunks)} chunks but {len(vectors)} vectors")
            conv_key = f"{conv.source_ai.value}:{conv.external_id}"
            stamps = [m.timestamp for m in conv.messages if m.timestamp]
            first_user = next((m.content for m in conv.messages if m.role == "user"), "")
            convs.append(
                {
                    "conv_key": conv_key,
                    "external_id": conv.external_id,
                    "source_ai": conv.source_ai.value,
                    "title": conv.title,
                    "summary": (first_user or conv.title)[:300],
                    "data_kind": str(conv.metadata.get("data_kind") or "conversation"),
                    "started_at": _iso(conv.created_at or (min(stamps) if stamps else None)),
                    "last_message_at": _iso(conv.updated_at or (max(stamps) if stamps else None)),
                    "message_count": len(conv.messages),
                    "chunk_count": len(chunks),
                    "embedding": mean_unit_vector(vectors),
                }
            )
            for chunk, vec in zip(chunks, vectors, strict=True):
                rows.append(
                    {
                        "chunk_key": f"{conv_key}#{chunk.index}",
                        "conv_key": conv_key,
                        "source_ai": conv.source_ai.value,
                        "title": conv.title,
                        "idx": chunk.index,
                        "text": chunk.text,
                        "started_at": _iso(chunk.started_at),
                        "embedding": vec,
                    }
                )

        async def write(tx: Any) -> None:
            await (
                await tx.run(
                    """
                    UNWIND $convs AS cv
                    MERGE (s:AISource {name: cv.source_ai})
                    MERGE (c:Conversation {conv_key: cv.conv_key})
                    ON CREATE SET c.created_at = coalesce(datetime(cv.started_at), datetime())
                    SET c.external_id = cv.external_id,
                        c.source_ai = cv.source_ai,
                        c.title = cv.title,
                        c.summary = coalesce(c.summary, cv.summary),
                        c.data_kind = coalesce(c.data_kind, cv.data_kind),
                        c.is_dummy = false,
                        c.started_at = datetime(cv.started_at),
                        c.last_message_at = datetime(cv.last_message_at),
                        c.message_count = cv.message_count,
                        c.chunk_count = cv.chunk_count,
                        c.embedding_model = $model,
                        c.embedded_at = datetime(),
                        c.updated_at = datetime()
                    MERGE (c)-[:FROM_SOURCE]->(s)
                    WITH c, cv
                    CALL db.create.setNodeVectorProperty(c, 'embedding', cv.embedding)
                    """,
                    convs=convs,
                    model=embedding_model,
                )
            ).consume()
            # Drop chunks from an earlier run: the conversation may now split differently.
            await (
                await tx.run(
                    "MATCH (k:Chunk) WHERE k.conv_key IN $keys DETACH DELETE k",
                    keys=[c["conv_key"] for c in convs],
                )
            ).consume()
            for start in range(0, len(rows), 100):
                # setNodeVectorProperty stores the vector as float32: half the space of a float list.
                await (
                    await tx.run(
                        """
                        UNWIND $rows AS row
                        MATCH (c:Conversation {conv_key: row.conv_key})
                        CREATE (k:Chunk {
                            chunk_key: row.chunk_key,
                            conv_key: row.conv_key,
                            source_ai: row.source_ai,
                            title: row.title,
                            idx: row.idx,
                            text: row.text,
                            started_at: datetime(row.started_at),
                            embedding_model: $model
                        })
                        CREATE (c)-[:HAS_CHUNK]->(k)
                        WITH k, row
                        CALL db.create.setNodeVectorProperty(k, 'embedding', row.embedding)
                        """,
                        rows=rows[start : start + 100],
                        model=embedding_model,
                    )
                ).consume()

        driver = self._ensure_driver()
        async with driver.session(database=self._settings.neo4j_database) as session:
            await session.execute_write(write)
        return len(rows)

    async def search_chunks(
        self,
        query_embedding: list[float],
        *,
        source_ai: str | None = None,
        limit: int = 8,
        max_per_conversation: int = 2,
    ) -> list[KnowledgeChunkHit]:
        if not self.is_enabled or not query_embedding:
            return []
        limit = max(1, min(limit, 30))
        driver = self._ensure_driver()
        hits: list[KnowledgeChunkHit] = []
        per_conv: dict[str, int] = defaultdict(int)
        # db.index.vector.queryNodes is deprecated on newer Neo4j (SEARCH clause) but is what
        # Aura 5.27 runs; keep its deprecation notice out of every search's log.
        async with driver.session(
            database=self._settings.neo4j_database,
            notifications_disabled_classifications=[NotificationDisabledClassification.DEPRECATION],
        ) as session:
            res = await session.run(
                f"""
                CALL db.index.vector.queryNodes('{CHUNK_VECTOR_INDEX}', $top_k, $vec)
                YIELD node AS k, score
                WHERE $source_ai IS NULL OR k.source_ai = $source_ai
                RETURN k.chunk_key AS chunk_key, k.conv_key AS conv_key, k.title AS title,
                       k.source_ai AS source_ai, k.idx AS idx, k.text AS text,
                       toString(k.started_at) AS started_at, score
                ORDER BY score DESC
                """,
                top_k=min(200, limit * 6),
                vec=query_embedding,
                source_ai=source_ai.strip().lower() if source_ai else None,
            )
            async for rec in res:
                conv_key = str(rec["conv_key"])
                if per_conv[conv_key] >= max_per_conversation:
                    continue
                per_conv[conv_key] += 1
                hits.append(
                    KnowledgeChunkHit(
                        chunk_key=str(rec["chunk_key"]),
                        conv_key=conv_key,
                        conversation_title=str(rec["title"] or ""),
                        source_ai=str(rec["source_ai"] or ""),
                        chunk_index=int(rec["idx"] or 0),
                        text=str(rec["text"] or ""),
                        score=round(float(rec["score"]), 4),
                        started_at=rec["started_at"],
                    )
                )
                if len(hits) >= limit:
                    break
        return hits

    async def backfill_conversation_embeddings(self) -> int:
        if not self.is_enabled:
            return 0
        driver = self._ensure_driver()
        async with driver.session(database=self._settings.neo4j_database) as session:
            res = await session.run(
                "MATCH (c:Conversation) WHERE c.chunk_count > 0 AND c.embedding IS NULL RETURN c.conv_key AS key"
            )
            keys = [str(rec["key"]) async for rec in res]
            filled = 0
            for start in range(0, len(keys), 50):
                res = await session.run(
                    """
                    UNWIND $keys AS key
                    MATCH (:Conversation {conv_key: key})-[:HAS_CHUNK]->(k:Chunk)
                    WHERE k.embedding IS NOT NULL
                    RETURN key, collect(k.embedding) AS vectors
                    """,
                    keys=keys[start : start + 50],
                )
                rows = [
                    {"key": rec["key"], "embedding": mean_unit_vector(rec["vectors"])}
                    async for rec in res
                    if rec["vectors"]
                ]
                if not rows:
                    continue
                await (
                    await session.run(
                        """
                        UNWIND $rows AS row
                        MATCH (c:Conversation {conv_key: row.key})
                        CALL db.create.setNodeVectorProperty(c, 'embedding', row.embedding)
                        """,
                        rows=rows,
                    )
                ).consume()
                filled += len(rows)
        return filled

    async def link_similar_conversations(
        self,
        *,
        min_similarity: float,
        top_k: int,
        note_min_similarity: float | None = None,
    ) -> tuple[int, int]:
        if not self.is_enabled:
            return 0, 0
        note_min = min_similarity if note_min_similarity is None else note_min_similarity
        driver = self._ensure_driver()
        async with driver.session(
            database=self._settings.neo4j_database,
            notifications_disabled_classifications=[NotificationDisabledClassification.DEPRECATION],
        ) as session:
            # The index is created by initialize(); a fresh one must finish populating first.
            await (await session.run(f"CALL db.awaitIndex('{CONVERSATION_VECTOR_INDEX}', 600)")).consume()
            res = await session.run(
                "MATCH (c:Conversation) WHERE c.embedding IS NOT NULL RETURN c.conv_key AS key ORDER BY key"
            )
            keys = [str(rec["key"]) async for rec in res]
            # Rebuilt from scratch every time: a changed conversation also changes who its
            # neighbours' nearest conversations are.
            await (await session.run("MATCH ()-[r:SIMILAR_TO]->() DELETE r")).consume()
            for start in range(0, len(keys), 200):
                # Vector index scores are (1 + cosine) / 2; links keep the plain cosine. Each pair
                # gets one link, pointing from the smaller conv_key to the larger.
                await (
                    await session.run(
                        f"""
                        UNWIND $keys AS key
                        MATCH (a:Conversation {{conv_key: key}})
                        CALL db.index.vector.queryNodes('{CONVERSATION_VECTOR_INDEX}', $k, a.embedding)
                        YIELD node AS b, score
                        WITH a, b, 2 * score - 1 AS sim
                        WHERE b <> a
                          AND (a.project IS NULL OR b.project IS NULL OR a.project <> b.project)
                          AND sim >= CASE WHEN a.source_ai = 'project' OR b.source_ai = 'project'
                                          THEN $project_min_sim
                                          WHEN a.source_ai = 'rin' OR b.source_ai = 'rin'
                                          THEN $note_min_sim ELSE $min_sim END
                        WITH CASE WHEN a.conv_key < b.conv_key THEN a ELSE b END AS x,
                             CASE WHEN a.conv_key < b.conv_key THEN b ELSE a END AS y, sim
                        MERGE (x)-[r:SIMILAR_TO]->(y)
                        SET r.similarity = round(sim, 4), r.linked_at = datetime()
                        """,
                        keys=keys[start : start + 200],
                        k=top_k + 1,
                        min_sim=min_similarity,
                        note_min_sim=note_min,
                        project_min_sim=self._settings.project_link_min_similarity,
                    )
                ).consume()
            res = await session.run(
                """
                OPTIONAL MATCH (:Conversation)-[r:SIMILAR_TO]->(:Conversation)
                WITH count(r) AS links
                OPTIONAL MATCH (c:Conversation) WHERE EXISTS { (c)-[:SIMILAR_TO]-() }
                RETURN links, count(c) AS linked
                """
            )
            row = await res.single()
        if not row:
            return 0, 0
        return int(row["linked"]), int(row["links"])

    async def clear_dummy_data(self) -> dict[str, int]:
        """Removes seeded dummy conversations, dummy edges, and orphaned entities cleanly."""
        if not self.is_enabled:
            return {"conversations_deleted": 0, "relations_deleted": 0, "entities_pruned": 0}
        driver = self._ensure_driver()
        async with driver.session(database=self._settings.neo4j_database) as session:
            rel_res = await session.run(
                """
                MATCH (:Entity)-[r]->(:Entity)
                WHERE r.conversation_id STARTS WITH 'dummy:'
                   OR split(coalesce(r.conversation_id, ''), ':')[1] STARTS WITH 'dummy'
                DELETE r
                RETURN count(r) AS cnt
                """
            )
            rel_row = await rel_res.single()

            conv_res = await session.run(
                """
                MATCH (c:Conversation)
                WHERE c.is_dummy = true OR c.external_id STARTS WITH 'dummy:'
                DETACH DELETE c
                RETURN count(c) AS cnt
                """
            )
            conv_row = await conv_res.single()

            ent_res = await session.run(
                """
                MATCH (e:Entity)
                WHERE NOT (e)-[:MENTIONED_IN]->(:Conversation)
                DETACH DELETE e
                RETURN count(e) AS cnt
                """
            )
            ent_row = await ent_res.single()

        return {
            "conversations_deleted": int(conv_row["cnt"]) if conv_row else 0,
            "relations_deleted": int(rel_row["cnt"]) if rel_row else 0,
            "entities_pruned": int(ent_row["cnt"]) if ent_row else 0,
        }

    async def search_graph(
        self,
        query: str,
        *,
        query_embedding: list[float] | None = None,
        source_ai: str | None = None,
        limit: int = 8,
        hops: int = 1,
    ) -> list[GraphSearchHit]:
        if not self.is_enabled or not query.strip():
            return []
        driver = self._ensure_driver()
        scores: dict[str, dict[str, Any]] = {}

        async with driver.session(database=self._settings.neo4j_database) as session:
            # 1. Optional Vector Index Search
            if query_embedding:
                try:
                    res = await session.run(
                        """
                        CALL db.index.vector.queryNodes('rin_entity_embedding', $top_k, $vec)
                        YIELD node AS e, score
                        WHERE $source_ai IS NULL OR $source_ai IN coalesce(e.source_ais, [])
                        RETURN e.canonical_key AS canonical_key,
                               e.name AS name,
                               e.entity_type AS entity_type,
                               coalesce(e.summary, '') AS summary,
                               coalesce(e.source_ais, []) AS source_ais,
                               score
                        """,
                        top_k=max(limit * 2, 10),
                        vec=query_embedding,
                        source_ai=source_ai.strip().lower() if source_ai else None,
                    )
                    async for rec in res:
                        k = rec["canonical_key"]
                        scores[k] = {
                            "canonical_key": k,
                            "name": rec["name"],
                            "entity_type": rec["entity_type"] or "Concept",
                            "summary": rec["summary"],
                            "source_ais": list(rec["source_ais"] or []),
                            "score": float(rec["score"]),
                        }
                except Exception as exc:
                    logger.debug("Vector search skipped/unavailable: %s", exc)

            # 2. Fulltext Index Search (with CONTAINS fallback)
            try:
                ft_res = await session.run(
                    """
                    CALL db.index.fulltext.queryNodes('rin_entity_fulltext', $q)
                    YIELD node AS e, score
                    WHERE $source_ai IS NULL OR $source_ai IN coalesce(e.source_ais, [])
                    RETURN e.canonical_key AS canonical_key,
                           e.name AS name,
                           e.entity_type AS entity_type,
                           coalesce(e.summary, '') AS summary,
                           coalesce(e.source_ais, []) AS source_ais,
                           score
                    LIMIT $limit
                    """,
                    q=query.strip(),
                    source_ai=source_ai.strip().lower() if source_ai else None,
                    limit=max(limit * 2, 10),
                )
                async for rec in ft_res:
                    k = rec["canonical_key"]
                    ft_score = min(1.0, float(rec["score"]) / 5.0)
                    if k in scores:
                        scores[k]["score"] = round(scores[k]["score"] + ft_score * 0.5, 4)
                    else:
                        scores[k] = {
                            "canonical_key": k,
                            "name": rec["name"],
                            "entity_type": rec["entity_type"] or "Concept",
                            "summary": rec["summary"],
                            "source_ais": list(rec["source_ais"] or []),
                            "score": round(ft_score, 4),
                        }
            except Exception as exc:
                logger.debug("Fulltext search fallback to CONTAINS: %s", exc)

            if not scores:
                q_low = query.strip().lower()
                fallback_res = await session.run(
                    """
                    MATCH (e:Entity)
                    WHERE (toLower(e.name) CONTAINS $q
                           OR toLower(coalesce(e.summary, '')) CONTAINS $q
                           OR toLower(coalesce(e.aliases_text, '')) CONTAINS $q)
                      AND ($source_ai IS NULL OR $source_ai IN coalesce(e.source_ais, []))
                    RETURN e.canonical_key AS canonical_key,
                           e.name AS name,
                           e.entity_type AS entity_type,
                           coalesce(e.summary, '') AS summary,
                           coalesce(e.source_ais, []) AS source_ais,
                           coalesce(e.mention_count, 1) AS mentions
                    ORDER BY mentions DESC
                    LIMIT $limit
                    """,
                    q=q_low,
                    source_ai=source_ai.strip().lower() if source_ai else None,
                    limit=limit,
                )
                async for rec in fallback_res:
                    k = rec["canonical_key"]
                    scores[k] = {
                        "canonical_key": k,
                        "name": rec["name"],
                        "entity_type": rec["entity_type"] or "Concept",
                        "summary": rec["summary"],
                        "source_ais": list(rec["source_ais"] or []),
                        "score": 0.65,
                    }

            ranked = sorted(scores.values(), key=lambda d: d["score"], reverse=True)[:limit]
            if not ranked:
                return []

            # 3. 1-hop Neighbor Traversal for connected context
            keys = [r["canonical_key"] for r in ranked]
            conn_map: dict[str, list[dict[str, Any]]] = defaultdict(list)
            rel_res = await session.run(
                """
                MATCH (e:Entity)-[r]-(n:Entity)
                WHERE e.canonical_key IN $keys AND type(r) <> 'MENTIONED_IN'
                RETURN e.canonical_key AS src_key,
                       type(r) AS rel_type,
                       coalesce(r.fact, '') AS fact,
                       coalesce(r.source_ai, '') AS source_ai,
                       startNode(r).canonical_key = e.canonical_key AS outgoing,
                       n.name AS neighbor_name,
                       n.entity_type AS neighbor_type
                LIMIT $max_edges
                """,
                keys=keys,
                max_edges=limit * 8,
            )
            async for rec in rel_res:
                conn_map[rec["src_key"]].append(
                    {
                        "relation": rec["rel_type"],
                        "direction": "out" if rec["outgoing"] else "in",
                        "target": rec["neighbor_name"],
                        "target_type": rec["neighbor_type"] or "Concept",
                        "fact": rec["fact"],
                        "source_ai": rec["source_ai"],
                    }
                )

        return [
            GraphSearchHit(
                canonical_key=item["canonical_key"],
                name=item["name"],
                entity_type=item["entity_type"],
                summary=item["summary"],
                source_ais=item["source_ais"],
                score=round(float(item["score"]), 4),
                connections=conn_map.get(item["canonical_key"], [])[:10],
            )
            for item in ranked
        ]

    async def get_entity_neighborhood(
        self,
        entity_name: str,
        *,
        hops: int = 2,
        limit: int = 25,
    ) -> dict[str, Any]:
        if not self.is_enabled or not entity_name.strip():
            return {"found": False, "entity": None, "neighbors": [], "edges": []}
        driver = self._ensure_driver()
        key = normalize_entity_key(entity_name)
        clamped_hops = max(1, min(3, hops))

        async with driver.session(database=self._settings.neo4j_database) as session:
            ent_res = await session.run(
                """
                MATCH (e:Entity)
                WHERE e.canonical_key = $key
                   OR toLower(e.name) = $raw_low
                   OR toLower(coalesce(e.aliases_text, '')) CONTAINS $raw_low
                RETURN e.canonical_key AS canonical_key,
                       e.name AS name,
                       e.entity_type AS entity_type,
                       coalesce(e.summary, '') AS summary,
                       coalesce(e.source_ais, []) AS source_ais,
                       coalesce(e.aliases, []) AS aliases,
                       coalesce(e.mention_count, 1) AS mention_count
                LIMIT 1
                """,
                key=key,
                raw_low=entity_name.strip().lower(),
            )
            ent_rec = await ent_res.single()
            if ent_rec is None:
                return {"found": False, "entity": None, "neighbors": [], "edges": []}

            root_key = ent_rec["canonical_key"]
            entity_data = {
                "canonical_key": root_key,
                "name": ent_rec["name"],
                "entity_type": ent_rec["entity_type"] or "Concept",
                "summary": ent_rec["summary"],
                "source_ais": list(ent_rec["source_ais"] or []),
                "aliases": list(ent_rec["aliases"] or []),
                "mention_count": int(ent_rec["mention_count"] or 1),
            }

            path_query = f"""
                MATCH p = (e:Entity {{canonical_key: $root_key}})-[*1..{clamped_hops}]-(n:Entity)
                WHERE ALL(r IN relationships(p) WHERE type(r) <> 'MENTIONED_IN')
                WITH relationships(p) AS rels, nodes(p) AS nds
                UNWIND rels AS r
                WITH DISTINCT r, startNode(r) AS a, endNode(r) AS b
                RETURN a.canonical_key AS source_key,
                       a.name AS source_name,
                       a.entity_type AS source_type,
                       b.canonical_key AS target_key,
                       b.name AS target_name,
                       b.entity_type AS target_type,
                       type(r) AS relation_type,
                       coalesce(r.fact, '') AS fact,
                       coalesce(r.source_ai, '') AS source_ai
                LIMIT $limit
            """
            edge_res = await session.run(path_query, root_key=root_key, limit=limit)
            edges: list[dict[str, Any]] = []
            neighbors_map: dict[str, dict[str, Any]] = {}
            async for rec in edge_res:
                edges.append(
                    {
                        "source": rec["source_key"],
                        "source_name": rec["source_name"],
                        "target": rec["target_key"],
                        "target_name": rec["target_name"],
                        "relation_type": rec["relation_type"],
                        "fact": rec["fact"],
                        "source_ai": rec["source_ai"],
                    }
                )
                for k_col, n_col, t_col in (
                    ("source_key", "source_name", "source_type"),
                    ("target_key", "target_name", "target_type"),
                ):
                    nk = rec[k_col]
                    if nk != root_key and nk not in neighbors_map:
                        neighbors_map[nk] = {
                            "canonical_key": nk,
                            "name": rec[n_col],
                            "entity_type": rec[t_col] or "Concept",
                        }

        return {
            "found": True,
            "entity": entity_data,
            "neighbors": list(neighbors_map.values()),
            "edges": edges,
        }

    async def get_stats(self) -> GraphStats:
        if not self.is_enabled:
            return GraphStats(connected=False, backend="disabled")
        driver = self._ensure_driver()
        try:
            async with driver.session(database=self._settings.neo4j_database) as session:
                counts_res = await session.run(
                    """
                    OPTIONAL MATCH (e:Entity)
                    WITH count(e) AS entities
                    OPTIONAL MATCH (c:Conversation)
                    WITH entities, count(c) AS conversations
                    OPTIONAL MATCH (:Entity)-[r]->(:Entity)
                    RETURN entities, conversations, count(r) AS relations
                    """
                )
                counts = await counts_res.single()

                src_res = await session.run(
                    """
                    MATCH (c:Conversation)
                    RETURN c.source_ai AS source_ai, count(c) AS cnt
                    """
                )
                sources: dict[str, int] = {}
                async for rec in src_res:
                    if rec["source_ai"]:
                        sources[str(rec["source_ai"])] = int(rec["cnt"])

                type_res = await session.run(
                    """
                    MATCH (e:Entity)
                    RETURN coalesce(e.entity_type, 'Concept') AS etype, count(e) AS cnt
                    """
                )
                entity_types: dict[str, int] = {}
                async for rec in type_res:
                    entity_types[str(rec["etype"])] = int(rec["cnt"])

                chunk_res = await session.run(
                    """
                    OPTIONAL MATCH (k:Chunk)
                    WITH count(k) AS chunks
                    OPTIONAL MATCH (c:Conversation) WHERE c.chunk_count > 0
                    WITH chunks, count(c) AS embedded
                    OPTIONAL MATCH (:Conversation)-[l:SIMILAR_TO]->(:Conversation)
                    RETURN chunks, embedded, count(l) AS links
                    """
                )
                chunk_row = await chunk_res.single()

            return GraphStats(
                connected=True,
                backend="neo4j_aura",
                entity_count=int(counts["entities"]) if counts else 0,
                relation_count=int(counts["relations"]) if counts else 0,
                conversation_count=int(counts["conversations"]) if counts else 0,
                sources=sources,
                entity_types=entity_types,
                chunk_count=int(chunk_row["chunks"]) if chunk_row else 0,
                embedded_conversation_count=int(chunk_row["embedded"]) if chunk_row else 0,
                similar_link_count=int(chunk_row["links"]) if chunk_row else 0,
            )
        except Exception as exc:
            logger.warning("Neo4j get_stats failed: %s", exc)
            return GraphStats(connected=False, backend="neo4j_aura")

    async def get_subgraph(
        self,
        *,
        source_ai: str | None = None,
        limit: int = 80,
    ) -> dict[str, Any]:
        if not self.is_enabled:
            return {"nodes": [], "edges": []}
        driver = self._ensure_driver()
        src_filter = source_ai.strip().lower() if source_ai else None

        async with driver.session(database=self._settings.neo4j_database) as session:
            node_res = await session.run(
                """
                MATCH (e:Entity)
                WHERE $source_ai IS NULL OR $source_ai IN coalesce(e.source_ais, [])
                RETURN e.canonical_key AS id,
                       e.name AS label,
                       coalesce(e.entity_type, 'Concept') AS entity_type,
                       coalesce(e.summary, '') AS summary,
                       coalesce(e.source_ais, []) AS source_ais,
                       coalesce(e.mention_count, 1) AS mention_count
                ORDER BY mention_count DESC
                LIMIT $limit
                """,
                source_ai=src_filter,
                limit=limit,
            )
            nodes = [
                {
                    "id": rec["id"],
                    "label": rec["label"],
                    "entity_type": rec["entity_type"],
                    "summary": rec["summary"],
                    "source_ais": list(rec["source_ais"] or []),
                    "mention_count": int(rec["mention_count"] or 1),
                }
                async for rec in node_res
            ]
            node_ids = [n["id"] for n in nodes]
            edges: list[dict[str, Any]] = []
            if node_ids:
                edge_res = await session.run(
                    """
                    MATCH (a:Entity)-[r]->(b:Entity)
                    WHERE a.canonical_key IN $ids AND b.canonical_key IN $ids
                      AND ($source_ai IS NULL OR r.source_ai = $source_ai)
                    RETURN a.canonical_key AS source,
                           b.canonical_key AS target,
                           type(r) AS relation_type,
                           coalesce(r.fact, '') AS fact,
                           coalesce(r.source_ai, '') AS source_ai
                    LIMIT $edge_limit
                    """,
                    ids=node_ids,
                    source_ai=src_filter,
                    edge_limit=limit * 3,
                )
                edges = [
                    {
                        "source": rec["source"],
                        "target": rec["target"],
                        "relation_type": rec["relation_type"],
                        "fact": rec["fact"],
                        "source_ai": rec["source_ai"],
                    }
                    async for rec in edge_res
                ]
        return {"nodes": nodes, "edges": edges}
