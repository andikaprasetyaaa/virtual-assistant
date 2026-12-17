"""Embed past AI chats into Neo4j AuraDB as searchable passages, using a local model (no cloud API).

Examples:
  python -m rin_assistant.interfaces.cli.embed_knowledge --dry-run
  python -m rin_assistant.interfaces.cli.embed_knowledge                 # all of data/knowledge
  python -m rin_assistant.interfaces.cli.embed_knowledge path/to/export --limit 50
  python -m rin_assistant.interfaces.cli.embed_knowledge --search "skripsi IndoBERT entailment"
  python -m rin_assistant.interfaces.cli.embed_knowledge --link              # only rebuild SIMILAR_TO
  python -m rin_assistant.interfaces.cli.embed_knowledge --stats
"""

from __future__ import annotations

import argparse
import asyncio
import sys
from collections import Counter
from pathlib import Path

from rin_assistant.application.use_cases.knowledge_embedding import (
    EmbeddingProgress,
    KnowledgeEmbeddingUseCase,
)
from rin_assistant.config import Settings
from rin_assistant.domain.entities.knowledge_graph import NormalizedConversation
from rin_assistant.infrastructure.graph.local_embedder import SentenceTransformerEmbedder
from rin_assistant.infrastructure.graph.neo4j_adapter import (
    Neo4jAuraKnowledgeGraphRepository,
    NullKnowledgeGraphRepository,
)
from rin_assistant.infrastructure.graph.parsers import parse_export_path
from rin_assistant.infrastructure.persistence.database import AsyncSQLiteDatabase
from rin_assistant.infrastructure.persistence.sqlite_repositories import (
    SQLiteIngestionCheckpointRepository,
)


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="rin-embed-knowledge",
        description="Embed ChatGPT / Gemini / Claude chat exports into AuraDB with a local embedding model.",
    )
    parser.add_argument("paths", nargs="*", help="Export files or folders (default: DATA_DIR/knowledge).")
    parser.add_argument(
        "--source",
        default="auto",
        choices=["auto", "chatgpt", "claude", "gemini", "deepseek", "perplexity", "markdown", "generic_json"],
        help="Export format hint (default: auto).",
    )
    parser.add_argument("--dry-run", action="store_true", help="Parse and chunk only: no model, no writes.")
    parser.add_argument("--force", action="store_true", help="Re-embed conversations already embedded.")
    parser.add_argument("--limit", type=int, default=None, help="Embed at most N conversations this run.")
    parser.add_argument("--search", metavar="QUERY", help="Semantic search over the embedded chats.")
    parser.add_argument("--top", type=int, default=5, help="Results for --search (default 5).")
    parser.add_argument("--source-ai", default=None, help="Only search chats from this AI (chatgpt, gemini…).")
    parser.add_argument("--stats", action="store_true", help="Print AuraDB chunk and conversation counts.")
    parser.add_argument(
        "--link", action="store_true", help="Only rebuild SIMILAR_TO links between embedded chats (no embedding)."
    )
    parser.add_argument(
        "--no-link", action="store_true", help="Skip rebuilding SIMILAR_TO links after embedding."
    )
    parser.add_argument(
        "--min-similarity",
        type=float,
        default=None,
        help="Cosine needed for a SIMILAR_TO link (default KNOWLEDGE_LINK_MIN_SIMILARITY, 0.85).",
    )
    parser.add_argument(
        "--link-top",
        type=int,
        default=None,
        help="Nearest chats each chat links to (default KNOWLEDGE_LINK_TOP_K, 5).",
    )
    return parser


def _collect(paths: list[Path], source_hint: str, default_root: Path) -> list[NormalizedConversation]:
    conversations: list[NormalizedConversation] = []
    for path in paths:
        if path.is_dir() and path == default_root:
            # The drop folder's own README explains how to use it; it is not knowledge.
            for child in sorted(path.iterdir()):
                if child.name.startswith(".") or (child.is_file() and child.name.lower() == "readme.md"):
                    continue
                conversations.extend(parse_export_path(child, source_hint=source_hint))
        else:
            conversations.extend(parse_export_path(path, source_hint=source_hint))
    return conversations


async def _link(uc: KnowledgeEmbeddingUseCase, settings: Settings, args: argparse.Namespace) -> None:
    min_similarity = (
        args.min_similarity if args.min_similarity is not None else settings.knowledge_link_min_similarity
    )
    top_k = args.link_top if args.link_top is not None else settings.knowledge_link_top_k
    print(f"Linking similar chats (cosine >= {min_similarity}, top {top_k} each)…")
    report = await uc.link_similar_conversations(
        min_similarity=min_similarity,
        top_k=top_k,
        note_min_similarity=settings.knowledge_note_link_min_similarity,
    )
    backfill = f" · {report.vectors_backfilled} chat vectors backfilled" if report.vectors_backfilled else ""
    print(
        f"[LINK] {report.links_written} SIMILAR_TO links between {report.conversations_linked} chats{backfill}"
    )


def _print_progress(p: EmbeddingProgress) -> None:
    rate = p.chunks_written / p.elapsed_seconds if p.elapsed_seconds else 0.0
    print(
        f"\r  {p.conversations_done}/{p.conversations_total} chats · {p.chunks_written} chunks · "
        f"{rate:.0f} chunks/s · {p.elapsed_seconds:.0f}s",
        end="",
        flush=True,
    )


async def _run_async(args: argparse.Namespace) -> int:
    settings = Settings()
    graph_repo = (
        Neo4jAuraKnowledgeGraphRepository(settings)
        if settings.has_neo4j_config
        else NullKnowledgeGraphRepository()
    )
    embedder = SentenceTransformerEmbedder(
        settings.knowledge_embedding_model,
        dimension=settings.knowledge_embedding_dim,
        device=settings.knowledge_embedding_device,
    )
    settings.resolved_data_dir.mkdir(parents=True, exist_ok=True)
    db = AsyncSQLiteDatabase(settings.resolved_sqlite_db)
    await db.connect()
    try:
        uc = KnowledgeEmbeddingUseCase(graph_repo, embedder, SQLiteIngestionCheckpointRepository(db))
        needs_db = not args.dry_run or args.search or args.stats or args.link
        if needs_db and not graph_repo.is_enabled:
            print("Neo4j AuraDB is disabled: set NEO4J_ENABLED=true, NEO4J_URI and NEO4J_PASSWORD.", file=sys.stderr)
            return 2
        if needs_db:
            await graph_repo.initialize()

        if args.stats:
            stats = await graph_repo.get_stats()
            print(
                f"AuraDB: {stats.chunk_count} chunks from {stats.embedded_conversation_count} embedded chats "
                f"({stats.conversation_count} conversations total, {stats.entity_count} entities), "
                f"{stats.similar_link_count} SIMILAR_TO links."
            )
            print(f"Conversations by source: {stats.sources}")
            return 0

        if args.link:
            await _link(uc, settings, args)
            return 0

        if args.search:
            hits = await uc.search(args.search, source_ai=args.source_ai, limit=args.top)
            if not hits:
                print("No matches (has anything been embedded yet?).")
            for i, h in enumerate(hits, 1):
                date = (h.started_at or "")[:10]
                snippet = " ".join(h.text.split())[:320]
                print(f"\n{i}. [{h.score:.3f}] {h.source_ai} · {date} · {h.conversation_title}")
                print(f"   {snippet}…")
            return 0

        default_root = (settings.resolved_data_dir / "knowledge").resolve()
        targets = [Path(p).expanduser().resolve() for p in args.paths] or [default_root]
        missing = [str(t) for t in targets if not t.exists()]
        if missing:
            print(f"Error: path does not exist: {', '.join(missing)}", file=sys.stderr)
            return 2

        conversations = _collect(targets, args.source, default_root)
        by_source = Counter(c.source_ai.value for c in conversations)
        print(f"Parsed {len(conversations)} conversations: {dict(by_source)}")
        if not args.dry_run:
            print(f"Embedding with {embedder.model_name} (local, no cloud API)…")
        report = await uc.embed_conversations(
            conversations,
            dry_run=args.dry_run,
            force=args.force,
            max_conversations=args.limit,
            on_progress=_print_progress,
        )
        if not args.dry_run:
            print()
        tag = "DRY-RUN" if report.dry_run else "EMBED"
        print(
            f"[{tag}] total={report.total_conversations} | embedded={report.embedded_conversations} | "
            f"skipped_dup={report.skipped_duplicates} | skipped_trivial={report.skipped_trivial} | "
            f"failed={report.failed_conversations} | chunks={report.chunks_written} | model={report.embedding_model}"
        )
        for err in report.errors[:20]:
            print(f"  ERR: {err}", file=sys.stderr)
        if not report.dry_run and report.embedded_conversations and not args.no_link:
            await _link(uc, settings, args)
        return 1 if report.errors else 0
    finally:
        await graph_repo.close()
        await db.close()


def main(argv: list[str] | None = None) -> int:
    args = _build_parser().parse_args(argv)
    return asyncio.run(_run_async(args))


if __name__ == "__main__":
    raise SystemExit(main())
