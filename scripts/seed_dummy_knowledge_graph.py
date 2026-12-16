"""Seed & Validate RIN's Ontology-Driven Multi-AI Knowledge Graph in Neo4j AuraDB.

Usage:
  cd backend
  .venv/bin/python ../scripts/seed_dummy_knowledge_graph.py
  .venv/bin/python ../scripts/seed_dummy_knowledge_graph.py --clear-dummy
"""

from __future__ import annotations

import argparse
import asyncio
import sys
from datetime import UTC, datetime
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT_ROOT / "backend" / "src"))

from rin_assistant.config import Settings  # noqa: E402
from rin_assistant.domain.entities.knowledge_graph import (  # noqa: E402
    AISource,
    EntityType,
    ExtractedKnowledge,
    GraphEntity,
    GraphRelation,
    normalize_entity_key,
    validate_ontology_subgraph,
)
from rin_assistant.infrastructure.graph.gemini_extractor import GeminiGraphExtractor  # noqa: E402
from rin_assistant.infrastructure.graph.neo4j_adapter import (  # noqa: E402
    Neo4jAuraKnowledgeGraphRepository,
)


def _ent(
    key: str,
    name: str,
    etype: EntityType,
    summary: str,
    source_ai: AISource,
    aliases: list[str] | None = None,
) -> GraphEntity:
    return GraphEntity(
        canonical_key=normalize_entity_key(key),
        name=name,
        entity_type=etype,
        summary=summary,
        aliases=aliases or [],
        source_ais=[source_ai.value],
        confidence=0.95,
    )


def _rel(
    src: str,
    tgt: str,
    rtype: str,
    fact: str,
    source_ai: AISource,
    conv_id: str,
) -> GraphRelation:
    return GraphRelation(
        source_key=normalize_entity_key(src),
        target_key=normalize_entity_key(tgt),
        relation_type=rtype,
        label=rtype,
        fact=fact,
        source_ai=source_ai,
        conversation_id=conv_id,
        confidence=0.92,
        observed_at=datetime.now(UTC),
    )


def build_dummy_subgraphs() -> list[ExtractedKnowledge]:
    """Builds 5 ontology-validated dummy subgraphs spanning Claude, ChatGPT, Gemini & RIN."""
    subgraphs: list[ExtractedKnowledge] = []

    # 1. Claude Project: RIN Agentic Virtual Assistant & Clean Architecture
    c1 = "dummy:claude:rin-arch"
    subgraphs.append(
        ExtractedKnowledge(
            conversation_id=c1,
            source_ai=AISource.CLAUDE,
            conversation_title="[Dummy] Claude Architecture: RIN Agentic Virtual Assistant",
            summary="Designed Clean Architecture boundaries, Google ADK + LangGraph orchestration, and Telegram integration for RIN.",
            key_facts=[
                "Andika enforces Clean Architecture and anti-AI-slop design on RIN.",
                "RIN orchestrates tasks with Google ADK, LangGraph, and FastAPI.",
            ],
            metadata={"is_dummy": True, "data_kind": "dummy_claude_project"},
            entities=[
                _ent("andika prasetya", "Andika Prasetya", EntityType.PERSON, "AI Engineer & creator of RIN based in Indonesia (WITA).", AISource.CLAUDE, ["Andika", "@andikaprasetyaaa"]),
                _ent("rin virtual assistant", "RIN Virtual Assistant", EntityType.PROJECT, "Personal agentic Live2D assistant with critical deadline pushback and voice.", AISource.CLAUDE, ["RIN"]),
                _ent("clean architecture", "Clean Architecture", EntityType.CONCEPT, "Strict separation of domain logic, use cases, adapters, and interfaces.", AISource.CLAUDE),
                _ent("google adk", "Google ADK", EntityType.TECHNOLOGY, "Multi-agent orchestration framework driving RIN's sub-agents.", AISource.CLAUDE),
                _ent("langgraph", "LangGraph", EntityType.TECHNOLOGY, "Stateful cyclic workflow engine for critical pushback & breakdown audits.", AISource.CLAUDE),
                _ent("fastapi", "FastAPI", EntityType.TECHNOLOGY, "Async Python REST and WebSocket API gateway for RIN.", AISource.CLAUDE),
                _ent("python", "Python", EntityType.TECHNOLOGY, "Primary backend & ML engineering language.", AISource.CLAUDE),
                _ent("telegram botfather", "Telegram BotFather", EntityType.TOOL, "24/7 messaging, voice notes, and alarm delivery channel.", AISource.CLAUDE, ["Telegram"]),
                _ent("minimal monochrome anti-slop ux", "Minimal Monochrome UX", EntityType.PREFERENCE, "Prefers sleek frosted-glass monochrome UI with zero AI-slop emojis or generic icons.", AISource.CLAUDE),
            ],
            relations=[
                _rel("andika prasetya", "rin virtual assistant", "WORKS_ON", "Andika created and actively builds RIN Virtual Assistant.", AISource.CLAUDE, c1),
                _rel("rin virtual assistant", "google adk", "BUILT_WITH", "RIN delegates specialized tasks via Google ADK agents.", AISource.CLAUDE, c1),
                _rel("rin virtual assistant", "langgraph", "BUILT_WITH", "RIN executes stateful critical audit loops in LangGraph.", AISource.CLAUDE, c1),
                _rel("rin virtual assistant", "fastapi", "BUILT_WITH", "RIN exposes backend REST and WebSocket APIs with FastAPI.", AISource.CLAUDE, c1),
                _rel("fastapi", "python", "DEPENDS_ON", "FastAPI backend runs on Python 3.12.", AISource.CLAUDE, c1),
                _rel("rin virtual assistant", "telegram botfather", "USES", "RIN sends 24/7 proactive alarms and voice replies via Telegram.", AISource.CLAUDE, c1),
                _rel("andika prasetya", "clean architecture", "PREFERS", "Andika strictly prefers Clean Architecture modular boundaries.", AISource.CLAUDE, c1),
                _rel("andika prasetya", "minimal monochrome anti-slop ux", "PREFERS", "Andika avoids AI-slop icons and cluttered panels.", AISource.CLAUDE, c1),
                _rel("rin virtual assistant", "clean architecture", "DEPENDS_ON", "RIN separates domain entities from infrastructure adapters.", AISource.CLAUDE, c1),
            ],
        )
    )

    # 2. Claude Memory: Neo4j AuraDB Cross-AI Memory & Edge Deployment Decision
    c2 = "dummy:claude:neo4j-edge"
    subgraphs.append(
        ExtractedKnowledge(
            conversation_id=c2,
            source_ai=AISource.CLAUDE,
            conversation_title="[Dummy] Claude Memory: Neo4j AuraDB & Cloudflare Edge",
            summary="Selected Neo4j AuraDB Free for cross-AI entity resolution alongside Cloudflare Workers + D1.",
            key_facts=[
                "Neo4j AuraDB merges entities across Claude, ChatGPT, and Gemini.",
                "RIN frontend and 24/7 cron scheduler run on Cloudflare Workers and D1.",
            ],
            metadata={"is_dummy": True, "data_kind": "dummy_claude_memory"},
            entities=[
                _ent("andika prasetya", "Andika Prasetya", EntityType.PERSON, "AI Engineer & creator of RIN.", AISource.CLAUDE),
                _ent("rin virtual assistant", "RIN Virtual Assistant", EntityType.PROJECT, "Personal agentic Live2D assistant.", AISource.CLAUDE),
                _ent("neo4j auradb", "Neo4j AuraDB", EntityType.TECHNOLOGY, "Cloud property-graph database storing canonical cross-AI entities & relations.", AISource.CLAUDE, ["Neo4j", "AuraDB"]),
                _ent("cloudflare workers", "Cloudflare Workers", EntityType.TECHNOLOGY, "Edge runtime hosting RIN Studio, Knowledge Graph visualizer, and 1-min alarm cron.", AISource.CLAUDE),
                _ent("cloudflare d1", "Cloudflare D1", EntityType.TECHNOLOGY, "Edge SQLite storing tickets, recurring alarms, and chat logs.", AISource.CLAUDE),
                _ent("cross-ai memory unification", "Cross-AI Memory Unification", EntityType.DECISION, "Unify Claude, ChatGPT, and Gemini memories in one canonical Knowledge Graph.", AISource.CLAUDE),
                _ent("anthropic claude export", "Anthropic Claude Export", EntityType.TOPIC, "Three-file Anthropic data export (conversations, projects, memories).", AISource.CLAUDE, ["Claude"]),
                _ent("gemini embedding", "Gemini Embedding", EntityType.TECHNOLOGY, "768-dim semantic vectors generated by gemini-embedding-001.", AISource.CLAUDE),
            ],
            relations=[
                _rel("andika prasetya", "cross-ai memory unification", "DECIDED", "Andika decided to unify multi-AI chat history into Neo4j AuraDB.", AISource.CLAUDE, c2),
                _rel("cross-ai memory unification", "neo4j auradb", "SOLVED_WITH", "Entity deduplication & provenance tracking solved using Neo4j AuraDB.", AISource.CLAUDE, c2),
                _rel("neo4j auradb", "gemini embedding", "USES", "Neo4j vector index stores 768-dim Gemini embeddings.", AISource.CLAUDE, c2),
                _rel("rin virtual assistant", "cloudflare workers", "BUILT_WITH", "RIN production web & edge APIs deploy to Cloudflare Workers.", AISource.CLAUDE, c2),
                _rel("cloudflare workers", "cloudflare d1", "USES", "Edge Worker persists tickets and recurring alarms in Cloudflare D1.", AISource.CLAUDE, c2),
                _rel("anthropic claude export", "neo4j auradb", "PART_OF", "Anthropic conversations, projects, and memories ingest into Neo4j AuraDB.", AISource.CLAUDE, c2),
            ],
        )
    )

    # 3. ChatGPT: UFC-GraphRAG & Hybrid RAG Research
    c3 = "dummy:chatgpt:ufc-graphrag"
    subgraphs.append(
        ExtractedKnowledge(
            conversation_id=c3,
            source_ai=AISource.CHATGPT,
            conversation_title="[Dummy] ChatGPT: UFC-GraphRAG & Hybrid Retrieval Architecture",
            summary="Built UFC-GraphRAG over 11,441 fights using Hybrid RAG (Vector + BM25 + RRF) and graph traversal.",
            key_facts=[
                "UFC-GraphRAG models 11,441 UFC fights as a GraphRAG retrieval benchmark.",
                "Hybrid GraphRAG combines semantic vector similarity with graph neighborhood hops.",
            ],
            metadata={"is_dummy": True, "data_kind": "dummy_chatgpt_chat"},
            entities=[
                _ent("andika prasetya", "Andika Prasetya", EntityType.PERSON, "AI Engineer & ML Researcher.", AISource.CHATGPT),
                _ent("ufc-graphrag", "UFC-GraphRAG", EntityType.PROJECT, "GraphRAG pipeline indexing 11,441 UFC fights, fighters, and matchup graphs.", AISource.CHATGPT),
                _ent("hybrid graphrag", "Hybrid GraphRAG", EntityType.CONCEPT, "Combines dense vector retrieval, lexical BM25/RRF, and k-hop graph expansion.", AISource.CHATGPT),
                _ent("neo4j auradb", "Neo4j AuraDB", EntityType.TECHNOLOGY, "Graph engine powering multi-hop entity connections.", AISource.CHATGPT),
                _ent("python", "Python", EntityType.TECHNOLOGY, "ML pipeline & graph ingestion language.", AISource.CHATGPT),
                _ent("pytorch", "PyTorch", EntityType.TECHNOLOGY, "Deep learning framework used for NLP and embedding workflows.", AISource.CHATGPT),
                _ent("boxing & mma training", "Boxing & MMA Training", EntityType.GOAL, "Train the model by day, train the jab by night — consistent combat sports conditioning.", AISource.CHATGPT),
            ],
            relations=[
                _rel("andika prasetya", "ufc-graphrag", "WORKS_ON", "Andika built UFC-GraphRAG over 11,441 fights.", AISource.CHATGPT, c3),
                _rel("ufc-graphrag", "hybrid graphrag", "BUILT_WITH", "UFC-GraphRAG implements Hybrid GraphRAG retrieval.", AISource.CHATGPT, c3),
                _rel("ufc-graphrag", "python", "BUILT_WITH", "UFC-GraphRAG ingestion & eval scripts run in Python.", AISource.CHATGPT, c3),
                _rel("hybrid graphrag", "neo4j auradb", "RELATES_TO", "Hybrid GraphRAG pattern carries directly into RIN's Neo4j search.", AISource.CHATGPT, c3),
                _rel("andika prasetya", "pytorch", "USES", "Andika builds deep learning and NLP models with PyTorch.", AISource.CHATGPT, c3),
                _rel("boxing & mma training", "andika prasetya", "GOAL_OF", "Consistent boxing and MMA training alongside AI engineering.", AISource.CHATGPT, c3),
            ],
        )
    )

    # 4. Gemini: Full-Stack WebGL2 Studio & Voice Pipeline
    c4 = "dummy:gemini:live2d-voice"
    subgraphs.append(
        ExtractedKnowledge(
            conversation_id=c4,
            source_ai=AISource.GEMINI,
            conversation_title="[Dummy] Gemini: Live2D WebGL2 Avatar & Sub-Second Voice",
            summary="Built React + Three.js WebGL2 Studio with Live2D 2.5D avatar and Gemini Live real-time audio.",
            key_facts=[
                "RIN uses Gemini Live streaming audio for sub-second conversational voice.",
                "Interactive frontend runs on React 19, TypeScript, and Three.js.",
            ],
            metadata={"is_dummy": True, "data_kind": "dummy_gemini_chat"},
            entities=[
                _ent("rin virtual assistant", "RIN Virtual Assistant", EntityType.PROJECT, "Personal agentic Live2D assistant.", AISource.GEMINI),
                _ent("react", "React", EntityType.TECHNOLOGY, "Frontend UI framework powering RIN Studio and Graph Visualizer.", AISource.GEMINI),
                _ent("typescript", "TypeScript", EntityType.TECHNOLOGY, "Type-safe frontend & Cloudflare Worker codebase.", AISource.GEMINI),
                _ent("three.js", "Three.js", EntityType.TECHNOLOGY, "WebGL2 rendering engine for RIN's Live2D 2.5D avatar.", AISource.GEMINI),
                _ent("gemini live api", "Gemini Live API", EntityType.TOOL, "Bidirectional 24 kHz PCM voice streaming with server-side VAD & barge-in.", AISource.GEMINI),
                _ent("cloudflare workers", "Cloudflare Workers", EntityType.TECHNOLOGY, "Hosts WebSocket relay for Gemini Live & Graph HTTP APIs.", AISource.GEMINI),
                _ent("generic 3d vrm avatars", "Generic 3D VRM Avatars", EntityType.CONCEPT, "Replaced by bespoke Haerin Live2D 2.5D art for higher likeness.", AISource.GEMINI),
            ],
            relations=[
                _rel("rin virtual assistant", "react", "BUILT_WITH", "RIN Studio and Graph UI are built in React.", AISource.GEMINI, c4),
                _rel("react", "typescript", "DEPENDS_ON", "Frontend components and Edge Workers use strict TypeScript.", AISource.GEMINI, c4),
                _rel("rin virtual assistant", "three.js", "BUILT_WITH", "RIN's avatar canvas runs on a custom Three.js WebGL2 shader engine.", AISource.GEMINI, c4),
                _rel("rin virtual assistant", "gemini live api", "USES", "RIN streams sub-second bidirectional voice through Gemini Live API.", AISource.GEMINI, c4),
                _rel("andika prasetya", "generic 3d vrm avatars", "AVOIDS", "Andika chose to drop generic VRM dolls in favor of bespoke Haerin Live2D.", AISource.GEMINI, c4),
                _rel("gemini live api", "cloudflare workers", "DEPENDS_ON", "Cloudflare Worker /ws/live relays audio between browser and Gemini.", AISource.GEMINI, c4),
            ],
        )
    )

    # 5. RIN Internal: Companion Projects (Fashion Ops & Boxing Coach)
    c5 = "dummy:rin:ecosystem"
    subgraphs.append(
        ExtractedKnowledge(
            conversation_id=c5,
            source_ai=AISource.RIN,
            conversation_title="[Dummy] RIN Memory: Personal Project Ecosystem",
            summary="Tracked Andika's active companion builds: Fashion Ops Dashboard and Boxing Coach Automation.",
            key_facts=[
                "Boxing Coach Automation aligns with Andika's Boxing & MMA training goal.",
                "Critical Advisor watches WIP overload across parallel projects.",
            ],
            metadata={"is_dummy": True, "data_kind": "dummy_rin_memory"},
            entities=[
                _ent("andika prasetya", "Andika Prasetya", EntityType.PERSON, "AI Engineer & creator of RIN.", AISource.RIN),
                _ent("fashion ops dashboard", "Fashion Ops Dashboard", EntityType.PROJECT, "Analytics & operations dashboard for fashion store workflows.", AISource.RIN),
                _ent("boxing coach automation", "Boxing Coach Automation", EntityType.PROJECT, "Automated boxing conditioning & coaching workflow.", AISource.RIN),
                _ent("boxing & mma training", "Boxing & MMA Training", EntityType.GOAL, "Consistent boxing and combat conditioning routine.", AISource.RIN),
                _ent("anti-overcommit mvp discipline", "25-Min MVP Execution", EntityType.DECISION, "Break complex tasks into 25-minute MVP milestones to avoid WIP overload.", AISource.RIN),
                _ent("clean architecture", "Clean Architecture", EntityType.CONCEPT, "Core structural pattern across Andika's repositories.", AISource.RIN),
            ],
            relations=[
                _rel("andika prasetya", "fashion ops dashboard", "WORKS_ON", "Andika developed Fashion Ops Dashboard.", AISource.RIN, c5),
                _rel("andika prasetya", "boxing coach automation", "WORKS_ON", "Andika builds Boxing Coach Automation.", AISource.RIN, c5),
                _rel("boxing coach automation", "boxing & mma training", "RELATES_TO", "Boxing Coach Automation directly supports Andika's boxing training.", AISource.RIN, c5),
                _rel("andika prasetya", "anti-overcommit mvp discipline", "DECIDED", "Adopted 25-minute MVP steps when multiple projects overlap.", AISource.RIN, c5),
                _rel("fashion ops dashboard", "clean architecture", "PART_OF", "Fashion Ops Dashboard is part of Andika's production portfolio.", AISource.RIN, c5),
            ],
        )
    )

    # Ensure every entity referenced in relations exists cleanly & validate ontology!
    for sg in subgraphs:
        known = {e.canonical_key for e in sg.entities}
        for r in sg.relations:
            if r.source_key not in known:
                sg.entities.append(_ent(r.source_key, r.source_key.title(), EntityType.PERSON, "", sg.source_ai))
                known.add(r.source_key)
            if r.target_key not in known:
                sg.entities.append(_ent(r.target_key, r.target_key.title(), EntityType.CONCEPT, "", sg.source_ai))
                known.add(r.target_key)
        errs = validate_ontology_subgraph(sg)
        if errs:
            raise ValueError(f"Ontology validation failed for {sg.conversation_id}: {errs}")

    return subgraphs


async def main_async(clear_dummy: bool, no_embeddings: bool) -> int:
    settings = Settings()
    if not settings.has_neo4j_config:
        print("Error: NEO4J_ENABLED=true, NEO4J_URI, and NEO4J_PASSWORD must be configured in .env")
        return 1

    repo = Neo4jAuraKnowledgeGraphRepository(settings)
    await repo.initialize()

    try:
        if clear_dummy:
            res = await repo.clear_dummy_data()
            print(f"Cleared dummy data: {res}")
            stats = await repo.get_stats()
            print(
                f"AuraDB now -> entities={stats.entity_count}, relations={stats.relation_count}, "
                f"conversations={stats.conversation_count}"
            )
            return 0

        extractor = GeminiGraphExtractor(settings)
        subgraphs = build_dummy_subgraphs()
        total_ent = 0
        total_rel = 0

        # Cache embeddings per canonical_key so identical cross-AI entities aren't embedded 4x
        embed_cache: dict[str, list[float] | None] = {}
        for sg in subgraphs:
            if not no_embeddings and settings.has_gemini_key:
                for ent in sg.entities:
                    if ent.canonical_key not in embed_cache:
                        text = f"{ent.name} ({ent.entity_type.value}): {ent.summary}".strip()
                        embed_cache[ent.canonical_key] = await extractor.embed_text(text)
                    ent.embedding = embed_cache[ent.canonical_key]

            ec, rc = await repo.upsert_extracted_knowledge(sg)
            total_ent += ec
            total_rel += rc
            print(f"  Seeded [{sg.source_ai.value}] {sg.conversation_title}: +{ec} entities, +{rc} relations")

        stats = await repo.get_stats()
        print(
            f"\nAuraDB Live Stats -> entities={stats.entity_count}, relations={stats.relation_count}, "
            f"conversations={stats.conversation_count}\n"
            f"  sources={stats.sources}\n"
            f"  entity_types={stats.entity_types}"
        )
        return 0
    finally:
        await repo.close()


def main() -> int:
    parser = argparse.ArgumentParser(description="Seed or clear validated dummy Knowledge Graph data in Neo4j AuraDB.")
    parser.add_argument("--clear-dummy", action="store_true", help="Remove only dummy seed nodes/edges without touching real imports.")
    parser.add_argument("--no-embeddings", action="store_true", help="Skip generating Gemini embeddings during seed.")
    args = parser.parse_args()
    return asyncio.run(main_async(args.clear_dummy, args.no_embeddings))


if __name__ == "__main__":
    raise SystemExit(main())
