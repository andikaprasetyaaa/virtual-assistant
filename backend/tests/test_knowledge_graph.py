"""Tests for Multi-AI Chat Importer, Secret Sanitizer, Knowledge Graph Use Case, API & CLI."""

from __future__ import annotations

import io
import json
import zipfile
from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient

from rin_assistant.application.use_cases.knowledge_graph import KnowledgeGraphUseCase
from rin_assistant.config import Settings
from rin_assistant.domain.entities.knowledge_graph import (
    AISource,
    EntityType,
    ExtractedKnowledge,
    GraphEntity,
    GraphRelation,
    GraphSearchHit,
    GraphStats,
    KnowledgeChunk,
    KnowledgeChunkHit,
    NormalizedConversation,
    NormalizedMessage,
    normalize_entity_key,
    sanitize_relation_type,
    validate_ontology_subgraph,
)
from rin_assistant.domain.ports.knowledge_graph import (
    GraphExtractorPort,
    KnowledgeGraphRepository,
)
from rin_assistant.domain.services.secret_sanitizer import sanitize_secrets
from rin_assistant.domain.services.vector_math import cosine_similarity, mean_unit_vector
from rin_assistant.infrastructure.graph.gemini_extractor import GeminiGraphExtractor
from rin_assistant.infrastructure.graph.parsers import parse_export_bytes
from rin_assistant.infrastructure.persistence.database import AsyncSQLiteDatabase
from rin_assistant.infrastructure.persistence.sqlite_repositories import (
    SQLiteIngestionCheckpointRepository,
)
from rin_assistant.interfaces.api.app import create_app
from rin_assistant.interfaces.cli import import_chats as cli_import_chats


class FakeKnowledgeGraphRepository(KnowledgeGraphRepository):
    """In-memory graph repository verifying cross-AI node merging and traversal."""

    def __init__(self, *, enabled: bool = True) -> None:
        self._enabled = enabled
        self.entities: dict[str, dict[str, Any]] = {}
        self.relations: list[dict[str, Any]] = []
        self.conversations: dict[str, dict[str, Any]] = {}
        self.chunks: dict[str, dict[str, Any]] = {}
        self.links: dict[tuple[str, str], float] = {}

    @property
    def is_enabled(self) -> bool:
        return self._enabled

    async def initialize(self) -> None:
        return None

    async def close(self) -> None:
        return None

    async def verify_connectivity(self) -> tuple[bool, str]:
        return (True, "Fake connected") if self._enabled else (False, "Disabled")

    async def upsert_extracted_knowledge(self, knowledge: ExtractedKnowledge) -> tuple[int, int]:
        conv_key = f"{knowledge.source_ai.value}:{knowledge.conversation_id}"
        self.conversations[conv_key] = {
            "source_ai": knowledge.source_ai.value,
            "title": knowledge.conversation_title,
        }
        for ent in knowledge.entities:
            existing = self.entities.get(ent.canonical_key)
            if existing is None:
                self.entities[ent.canonical_key] = {
                    "canonical_key": ent.canonical_key,
                    "name": ent.name,
                    "entity_type": ent.entity_type.value,
                    "summary": ent.summary,
                    "source_ais": [knowledge.source_ai.value],
                    "mention_count": 1,
                }
            else:
                if knowledge.source_ai.value not in existing["source_ais"]:
                    existing["source_ais"].append(knowledge.source_ai.value)
                existing["mention_count"] += 1
                if len(ent.summary) > len(existing["summary"]):
                    existing["summary"] = ent.summary

        for rel in knowledge.relations:
            self.relations.append(
                {
                    "source": rel.source_key,
                    "target": rel.target_key,
                    "relation_type": rel.relation_type,
                    "fact": rel.fact,
                    "source_ai": knowledge.source_ai.value,
                    "conversation_id": conv_key,
                }
            )
        return len(knowledge.entities), len(knowledge.relations)

    async def search_graph(
        self,
        query: str,
        *,
        query_embedding: list[float] | None = None,
        source_ai: str | None = None,
        limit: int = 8,
        hops: int = 1,
    ) -> list[GraphSearchHit]:
        q_low = query.strip().lower()
        hits: list[GraphSearchHit] = []
        for ent in self.entities.values():
            if source_ai and source_ai.lower() not in ent["source_ais"]:
                continue
            if q_low in ent["name"].lower() or q_low in ent["summary"].lower():
                conns = [
                    {
                        "relation": r["relation_type"],
                        "direction": "out" if r["source"] == ent["canonical_key"] else "in",
                        "target": (
                            self.entities[r["target"]]["name"]
                            if r["source"] == ent["canonical_key"]
                            else self.entities[r["source"]]["name"]
                        ),
                        "fact": r["fact"],
                        "source_ai": r["source_ai"],
                    }
                    for r in self.relations
                    if r["source"] == ent["canonical_key"] or r["target"] == ent["canonical_key"]
                ]
                hits.append(
                    GraphSearchHit(
                        canonical_key=ent["canonical_key"],
                        name=ent["name"],
                        entity_type=ent["entity_type"],
                        summary=ent["summary"],
                        source_ais=list(ent["source_ais"]),
                        score=0.95,
                        connections=conns,
                    )
                )
        return hits[:limit]

    async def get_entity_neighborhood(
        self,
        entity_name: str,
        *,
        hops: int = 2,
        limit: int = 25,
    ) -> dict[str, Any]:
        key = normalize_entity_key(entity_name)
        ent = self.entities.get(key)
        if ent is None:
            return {"found": False, "entity": None, "neighbors": [], "edges": []}
        edges = [r for r in self.relations if r["source"] == key or r["target"] == key][:limit]
        neighbor_keys = {
            r["target"] if r["source"] == key else r["source"]
            for r in edges
        }
        neighbors = [self.entities[nk] for nk in neighbor_keys if nk in self.entities]
        return {"found": True, "entity": ent, "neighbors": neighbors, "edges": edges}

    async def get_stats(self) -> GraphStats:
        sources: dict[str, int] = {}
        for c in self.conversations.values():
            sources[c["source_ai"]] = sources.get(c["source_ai"], 0) + 1
        return GraphStats(
            connected=self._enabled,
            backend="neo4j_aura" if self._enabled else "disabled",
            entity_count=len(self.entities),
            relation_count=len(self.relations),
            conversation_count=len(self.conversations),
            sources=sources,
            chunk_count=len(self.chunks),
            similar_link_count=len(self.links),
        )

    async def get_subgraph(
        self, *, source_ai: str | None = None, limit: int = 80
    ) -> dict[str, Any]:
        nodes = [
            {"id": e["canonical_key"], "label": e["name"], "source_ais": e["source_ais"]}
            for e in self.entities.values()
            if not source_ai or source_ai in e["source_ais"]
        ][:limit]
        return {"nodes": nodes, "edges": self.relations[:limit]}


    async def replace_conversation_chunks(
        self,
        items: list[tuple[NormalizedConversation, list[KnowledgeChunk], list[list[float]]]],
        *,
        embedding_model: str,
    ) -> int:
        written = 0
        for conv, chunks, vectors in items:
            conv_key = f"{conv.source_ai.value}:{conv.external_id}"
            self.conversations[conv_key] = {
                "source_ai": conv.source_ai.value,
                "title": conv.title,
                "embedding": mean_unit_vector(vectors),
            }
            self.chunks = {k: v for k, v in self.chunks.items() if v["conv_key"] != conv_key}
            for chunk, vec in zip(chunks, vectors, strict=True):
                self.chunks[f"{conv_key}#{chunk.index}"] = {
                    "conv_key": conv_key,
                    "title": conv.title,
                    "source_ai": conv.source_ai.value,
                    "idx": chunk.index,
                    "text": chunk.text,
                    "embedding": vec,
                    "model": embedding_model,
                }
                written += 1
        return written

    async def search_chunks(
        self,
        query_embedding: list[float],
        *,
        source_ai: str | None = None,
        limit: int = 8,
        max_per_conversation: int = 2,
    ) -> list[KnowledgeChunkHit]:
        scored = sorted(
            (
                (sum(a * b for a, b in zip(query_embedding, c["embedding"], strict=True)), key, c)
                for key, c in self.chunks.items()
                if not source_ai or c["source_ai"] == source_ai
            ),
            key=lambda t: t[0],
            reverse=True,
        )
        hits: list[KnowledgeChunkHit] = []
        per_conv: dict[str, int] = {}
        for score, key, c in scored:
            if per_conv.get(c["conv_key"], 0) >= max_per_conversation:
                continue
            per_conv[c["conv_key"]] = per_conv.get(c["conv_key"], 0) + 1
            hits.append(
                KnowledgeChunkHit(
                    chunk_key=key,
                    conv_key=c["conv_key"],
                    conversation_title=c["title"],
                    source_ai=c["source_ai"],
                    chunk_index=c["idx"],
                    text=c["text"],
                    score=round(score, 4),
                )
            )
        return hits[:limit]

    async def backfill_conversation_embeddings(self) -> int:
        filled = 0
        for key, conv in self.conversations.items():
            vectors = [c["embedding"] for c in self.chunks.values() if c["conv_key"] == key]
            if vectors and not conv.get("embedding"):
                conv["embedding"] = mean_unit_vector(vectors)
                filled += 1
        return filled

    async def link_similar_conversations(
        self, *, min_similarity: float, top_k: int, note_min_similarity: float | None = None
    ) -> tuple[int, int]:
        note_min = min_similarity if note_min_similarity is None else note_min_similarity
        vecs = {k: c["embedding"] for k, c in self.conversations.items() if c.get("embedding")}
        self.links = {}
        for a, va in vecs.items():
            nearest = sorted(
                ((cosine_similarity(va, vb), b) for b, vb in vecs.items() if b != a), reverse=True
            )[:top_k]
            for sim, b in nearest:
                is_note = a.startswith("rin:") or b.startswith("rin:")
                if sim >= (note_min if is_note else min_similarity):
                    self.links[(min(a, b), max(a, b))] = round(sim, 4)
        linked = {key for pair in self.links for key in pair}
        return len(linked), len(self.links)


class StubGraphExtractor(GraphExtractorPort):
    async def embed_text(self, text: str) -> list[float] | None:
        return [0.1, 0.2, 0.3]

    async def extract(self, conversation: NormalizedConversation) -> ExtractedKnowledge:
        return ExtractedKnowledge(
            conversation_id=conversation.external_id,
            source_ai=conversation.source_ai,
            conversation_title=conversation.title,
            summary=f"Summary of {conversation.title}",
            entities=[
                GraphEntity(
                    canonical_key="neo4j",
                    name="Neo4j",
                    entity_type=EntityType.TECHNOLOGY,
                    summary=f"Graph DB mentioned in {conversation.source_ai.value}",
                    source_ais=[conversation.source_ai.value],
                ),
                GraphEntity(
                    canonical_key="rin",
                    name="RIN",
                    entity_type=EntityType.PROJECT,
                    summary="Personal virtual assistant project",
                    source_ais=[conversation.source_ai.value],
                ),
            ],
            relations=[
                GraphRelation(
                    source_key="rin",
                    target_key="neo4j",
                    relation_type="USES",
                    fact=f"RIN uses Neo4j (from {conversation.source_ai.value})",
                    source_ai=conversation.source_ai,
                    conversation_id=conversation.external_id,
                )
            ],
        )


def _zip_bytes(filename: str, payload: bytes) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr(filename, payload)
    return buf.getvalue()


def test_parsers_chatgpt_claude_gemini_markdown_and_zip() -> None:
    # 1. ChatGPT tree mapping inside ZIP
    chatgpt_export = [
        {
            "id": "gpt-conv-1",
            "title": "Arsitektur Neo4j RIN",
            "create_time": 1730000000,
            "current_node": "node-3",
            "mapping": {
                "node-1": {"id": "node-1", "parent": None, "message": None},
                "node-2": {
                    "id": "node-2",
                    "parent": "node-1",
                    "message": {
                        "author": {"role": "user"},
                        "create_time": 1730000001,
                        "content": {"content_type": "text", "parts": ["Bisa pakai Neo4j Aura untuk RIN?"]},
                    },
                },
                "node-3": {
                    "id": "node-3",
                    "parent": "node-2",
                    "message": {
                        "author": {"role": "assistant"},
                        "create_time": 1730000005,
                        "content": {"content_type": "text", "parts": ["Bisa banget, pakai AuraDB Free dan Bolt TLS."]},
                    },
                },
            },
        }
    ]
    gpt_zip = _zip_bytes("conversations.json", json.dumps(chatgpt_export).encode("utf-8"))
    gpt_convs = parse_export_bytes("chatgpt.zip", gpt_zip)
    assert len(gpt_convs) == 1
    assert gpt_convs[0].source_ai == AISource.CHATGPT
    assert len(gpt_convs[0].messages) == 2
    assert gpt_convs[0].messages[0].role == "user"

    # 2. Claude chat_messages export inside ZIP
    claude_export = [
        {
            "uuid": "claude-uuid-1",
            "name": "Clean Architecture Python",
            "created_at": "2026-01-10T10:00:00Z",
            "chat_messages": [
                {"sender": "human", "text": "Gimana cara integrasi Neo4j ke FastAPI Clean Architecture?"},
                {
                    "sender": "assistant",
                    "content": [{"type": "text", "text": "Buat Port di domain lalu adapter di infrastructure."}],
                },
            ],
        }
    ]
    claude_zip = _zip_bytes("conversations.json", json.dumps(claude_export).encode("utf-8"))
    claude_convs = parse_export_bytes("claude.zip", claude_zip)
    assert len(claude_convs) == 1
    assert claude_convs[0].source_ai == AISource.CLAUDE
    assert [m.role for m in claude_convs[0].messages] == ["user", "assistant"]

    # 3. Gemini Google Takeout + AI Studio
    takeout = [
        {
            "header": "Gemini Apps",
            "title": "Prompted Explain Cypher MERGE",
            "time": "2026-02-01T12:00:00Z",
            "safeHtmlItem": [{"html": "<p>Cypher <b>MERGE</b> prevents duplicate nodes.</p>"}],
        }
    ]
    gem_convs = parse_export_bytes("MyActivity.json", json.dumps(takeout).encode("utf-8"))
    assert len(gem_convs) == 1
    assert gem_convs[0].source_ai == AISource.GEMINI
    assert "<p>" not in gem_convs[0].messages[1].content

    ai_studio = {
        "title": "Gemini Embeddings",
        "chunkedPrompt": {
            "chunks": [
                {"role": "user", "text": "Which embedding model for Neo4j vector index?"},
                {"role": "model", "text": "Use gemini-embedding-001 with 768 dimensions."},
            ]
        },
    }
    studio_convs = parse_export_bytes("studio.json", json.dumps(ai_studio).encode("utf-8"), source_hint="gemini")
    assert len(studio_convs) == 1
    assert studio_convs[0].messages[1].role == "assistant"

    # 4. Markdown log
    md_text = b"## User:\nAku lebih suka Python dan FastAPI.\n\n## Assistant:\nDicatat, preferensi Python & FastAPI."
    md_convs = parse_export_bytes("notes.md", md_text)
    assert len(md_convs) == 1
    assert md_convs[0].source_ai == AISource.MARKDOWN
    assert len(md_convs[0].messages) == 2


def test_secret_sanitizer_and_cypher_safety() -> None:
    raw = (
        "Here is my openai key sk-proj-1234567890abcdefghij123456 "
        "and google key AIzaSyDummyKey1234567890abcdefgh "
        "and neo4j+s://neo4j:SuperSecretPass99@abc.databases.neo4j.io "
        "and password=MyTopSecretPassword123"
    )
    cleaned = sanitize_secrets(raw)
    assert "sk-proj-" not in cleaned
    assert "AIzaSyDummy" not in cleaned
    assert "SuperSecretPass99" not in cleaned
    assert "MyTopSecretPassword123" not in cleaned
    assert "[REDACTED_SECRET]" in cleaned

    assert normalize_entity_key("  Neo4j! ") == "neo4j"
    rel_safe, orig = sanitize_relation_type("MATCH (n) DETACH DELETE n")
    assert rel_safe == "RELATES_TO"
    assert "DETACH" in orig
    rel_valid, _ = sanitize_relation_type("solved-with")
    assert rel_valid == "SOLVED_WITH"


async def test_knowledge_graph_use_case_cross_ai_merge_and_checkpoints(tmp_path: Path) -> None:
    db = AsyncSQLiteDatabase(tmp_path / "kg.db")
    await db.connect()
    try:
        checkpoints = SQLiteIngestionCheckpointRepository(db)
        fake_repo = FakeKnowledgeGraphRepository(enabled=True)
        uc = KnowledgeGraphUseCase(fake_repo, StubGraphExtractor(), checkpoints)

        convs = [
            NormalizedConversation(
                source_ai=AISource.CHATGPT,
                external_id="gpt-1",
                title="Neo4j setup",
                messages=[
                    NormalizedMessage(role="user", content="Let us use Neo4j Aura for RIN assistant knowledge graph."),
                    NormalizedMessage(role="assistant", content="Great choice, Neo4j fits RIN graph queries well."),
                ],
            ),
            NormalizedConversation(
                source_ai=AISource.CLAUDE,
                external_id="claude-1",
                title="RIN memory graph",
                messages=[
                    NormalizedMessage(role="user", content="How should RIN query Neo4j across multiple AI chat histories?"),
                    NormalizedMessage(role="assistant", content="Use hybrid vector plus 1-hop Cypher traversal in Neo4j."),
                ],
            ),
            NormalizedConversation(
                source_ai=AISource.CHATGPT,
                external_id="gpt-trivial",
                title="Hi",
                messages=[NormalizedMessage(role="user", content="hi")],
            ),
        ]

        # Dry run must not persist checkpoints or graph nodes
        dry = await uc.import_conversations(convs, dry_run=True)
        assert dry.dry_run is True
        assert dry.imported_conversations == 2
        assert dry.skipped_trivial == 1
        assert len(fake_repo.entities) == 0

        # Real import merges ChatGPT + Claude onto the same Neo4j & RIN nodes
        report = await uc.import_conversations(convs)
        assert report.imported_conversations == 2
        assert report.skipped_trivial == 1
        assert set(fake_repo.entities["neo4j"]["source_ais"]) == {"chatgpt", "claude"}

        # Re-importing the exact same data is idempotently skipped
        second = await uc.import_conversations(convs)
        assert second.imported_conversations == 0
        assert second.skipped_duplicates == 2

        # Force re-import processes them again
        forced = await uc.import_conversations(convs, force=True)
        assert forced.imported_conversations == 2

        hits = await uc.search_graph("Neo4j")
        assert len(hits) == 1
        assert set(hits[0].source_ais) == {"chatgpt", "claude"}
    finally:
        await db.close()


def test_graph_api_endpoints_and_cli_dry_run(tmp_path: Path) -> None:
    settings = Settings(
        google_api_key="",
        telegram_bot_token="",
        voice_engine="none",
        stt_provider="none",
        scheduler_enabled=False,
        neo4j_enabled=False,
        data_dir=str(tmp_path / "data"),
        sqlite_db_path=str(tmp_path / "data" / "graph_api.db"),
        langgraph_checkpoint_db=str(tmp_path / "data" / "graph_ckpt.db"),
        knowledge_dir=str(tmp_path / "knowledge"),
    )
    app = create_app(settings=settings, start_background=False)

    claude_payload = json.dumps(
        [
            {
                "uuid": "c-100",
                "name": "Neo4j Graph RAG",
                "chat_messages": [
                    {"sender": "human", "text": "Jelaskan cara pakai `Neo4j` dan `FastAPI` untuk Knowledge Graph RIN."},
                    {"sender": "assistant", "text": "Gunakan `Neo4j` AuraDB dengan `FastAPI` Clean Architecture."},
                ],
            }
        ]
    ).encode("utf-8")

    with TestClient(app) as client:
        # Swap in FakeKnowledgeGraphRepository on container for end-to-end API testing
        container = app.state.container
        fake_repo = FakeKnowledgeGraphRepository(enabled=True)
        container.graph_repo = fake_repo
        container.graph_uc = KnowledgeGraphUseCase(
            fake_repo,
            GeminiGraphExtractor(settings),
            container.checkpoint_repo,
        )

        status = client.get("/api/v1/graph/status")
        assert status.status_code == 200
        assert status.json()["connected"] is True

        resp = client.post(
            "/api/v1/graph/import",
            files={"file": ("claude.json", claude_payload, "application/json")},
            data={"source": "auto", "dry_run": "false"},
        )
        assert resp.status_code == 200
        body = resp.json()
        assert body["source_ai"] == "claude"
        assert body["imported_conversations"] == 1
        assert body["entities_upserted"] >= 1

        search = client.get("/api/v1/graph/search", params={"q": "Neo4j"})
        assert search.status_code == 200
        assert len(search.json()) >= 1

        explore = client.get("/api/v1/graph/entity/Neo4j")
        assert explore.status_code == 200
        assert explore.json()["found"] is True

        subgraph = client.get("/api/v1/graph/subgraph")
        assert subgraph.status_code == 200
        assert len(subgraph.json()["nodes"]) >= 1

        imports = client.get("/api/v1/graph/imports")
        assert imports.status_code == 200
        assert len(imports.json()) == 1

    # CLI dry-run smoke test
    export_file = tmp_path / "sample_claude.json"
    export_file.write_bytes(claude_payload)
    exit_code = cli_import_chats.main([str(export_file), "--dry-run"])
    assert exit_code == 0


def test_anthropic_projects_memories_and_users_pii_skip() -> None:
    projects_payload = json.dumps(
        [
            {
                "uuid": "proj-1",
                "name": "RIN Virtual Assistant",
                "description": "Agentic assistant with 3D avatar and Neo4j memory.",
                "prompt_template": "Always respond concisely and verify deadlines before accepting new tasks.",
                "docs": [
                    {
                        "uuid": "doc-1",
                        "filename": "architecture.md",
                        "content": "Uses Clean Architecture, Neo4j AuraDB, FastAPI, ADK, and Cloudflare Workers.",
                    }
                ],
                "created_at": "2026-01-10T08:00:00Z",
            }
        ]
    ).encode("utf-8")

    parsed_projects = parse_export_bytes("projects.json", projects_payload, source_hint="auto")
    assert len(parsed_projects) == 1
    assert parsed_projects[0].source_ai == AISource.CLAUDE
    assert parsed_projects[0].metadata.get("data_kind") == "claude_project"
    assert parsed_projects[0].metadata.get("single_doc") is True
    assert "architecture.md" in parsed_projects[0].messages[0].content

    memories_payload = json.dumps(
        [
            {
                "conversations_memory": "User Andika builds AI agents, trades/studies quantitative architecture, and prefers concise Indonesian/English answers.",
                "project_memories": {
                    "proj-1": "Deployed on Cloudflare Workers with Neo4j AuraDB graph memory."
                },
                "account_uuid": "acct-123",
            }
        ]
    ).encode("utf-8")

    parsed_memories = parse_export_bytes("memories.json", memories_payload, source_hint="auto")
    assert len(parsed_memories) == 2
    assert all(c.source_ai == AISource.CLAUDE for c in parsed_memories)
    assert {c.metadata.get("data_kind") for c in parsed_memories} == {
        "claude_memory",
        "claude_project_memory",
    }
    assert all(c.metadata.get("single_doc") is True for c in parsed_memories)

    users_payload = json.dumps(
        [
            {
                "uuid": "user-1",
                "full_name": "Andika Prasetya",
                "email_address": "user@example.com",
                "verified_phone_number": "+6200000000",
            }
        ]
    ).encode("utf-8")
    assert parse_export_bytes("users.json", users_payload, source_hint="auto") == []
    assert parse_export_bytes("users.json", users_payload, source_hint="claude") == []


async def test_single_doc_anthropic_not_skipped_by_use_case(tmp_path: Path) -> None:
    db = AsyncSQLiteDatabase(tmp_path / "single_doc.db")
    await db.connect()
    try:
        checkpoint_repo = SQLiteIngestionCheckpointRepository(db)
        fake_repo = FakeKnowledgeGraphRepository(enabled=True)
        extractor = GeminiGraphExtractor(Settings(google_api_key=""))
        uc = KnowledgeGraphUseCase(fake_repo, extractor, checkpoint_repo)

        mem_payload = json.dumps(
            [
                {
                    "conversations_memory": "Andika Prasetya prefers `Neo4j` AuraDB and `FastAPI` Clean Architecture for RIN memory.",
                    "project_memories": {},
                    "account_uuid": "acct-999",
                }
            ]
        ).encode("utf-8")

        report = await uc.import_export_bytes(
            filename="memories.json",
            data=mem_payload,
            source_hint="claude",
        )
        assert report.imported_conversations == 1
        assert report.skipped_trivial == 0
        assert report.entities_upserted >= 1
    finally:
        await db.close()


def test_validate_ontology_subgraph() -> None:
    valid = ExtractedKnowledge(
        conversation_id="val-1",
        source_ai=AISource.CLAUDE,
        conversation_title="Valid Ontology",
        summary="Andika uses Neo4j",
        entities=[
            GraphEntity(
                name="Andika Prasetya",
                entity_type=EntityType.PERSON,
                canonical_key=normalize_entity_key("Andika Prasetya"),
            ),
            GraphEntity(
                name="Neo4j AuraDB",
                entity_type=EntityType.TECHNOLOGY,
                canonical_key=normalize_entity_key("Neo4j AuraDB"),
            ),
        ],
        relations=[
            GraphRelation(
                source_key=normalize_entity_key("Andika Prasetya"),
                target_key=normalize_entity_key("Neo4j AuraDB"),
                relation_type="USES",
                fact="Andika uses Neo4j AuraDB",
                source_ai=AISource.CLAUDE,
                conversation_id="val-1",
            )
        ],
    )
    assert validate_ontology_subgraph(valid) == []

    invalid = ExtractedKnowledge(
        conversation_id="val-1",
        source_ai=AISource.CLAUDE,
        conversation_title="Invalid Ontology",
        summary="Invalid test",
        entities=valid.entities,
        relations=[
            GraphRelation(
                source_key=normalize_entity_key("Andika Prasetya"),
                target_key="missing_node_key",
                relation_type="INVALID_REL_TYPE",
                fact="Dangling invalid relation",
                source_ai=AISource.CLAUDE,
                conversation_id="val-1",
            )
        ],
    )
    errors = validate_ontology_subgraph(invalid)
    assert len(errors) >= 2
    assert any("relation_type" in e for e in errors)
    assert any("target_key" in e for e in errors)


def test_graph_ontology_endpoint(tmp_path: Path) -> None:
    settings = Settings(
        google_api_key="",
        telegram_bot_token="",
        voice_engine="none",
        stt_provider="none",
        scheduler_enabled=False,
        neo4j_enabled=False,
        data_dir=str(tmp_path / "data"),
        sqlite_db_path=str(tmp_path / "data" / "ont_api.db"),
        langgraph_checkpoint_db=str(tmp_path / "data" / "ont_ckpt.db"),
        knowledge_dir=str(tmp_path / "knowledge"),
    )
    app = create_app(settings=settings, start_background=False)
    with TestClient(app) as client:
        resp = client.get("/api/v1/graph/ontology")
        assert resp.status_code == 200
        data = resp.json()
        assert len(data["node_types"]) == 10
        assert len(data["relation_types"]) == 16
        assert len(data["provenance_nodes"]) == 2
