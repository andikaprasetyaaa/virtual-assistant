"""CLI Importer for Multi-AI Chat Exports into RIN's Neo4j AuraDB Knowledge Graph.

Examples:
  python -m rin_assistant.interfaces.cli.import_chats --check-connection
  python -m rin_assistant.interfaces.cli.import_chats ./chatgpt-export.zip --dry-run
  python -m rin_assistant.interfaces.cli.import_chats ./claude/conversations.json --source claude
"""

from __future__ import annotations

import argparse
import asyncio
import sys
from pathlib import Path

from rin_assistant.application.use_cases.knowledge_graph import KnowledgeGraphUseCase
from rin_assistant.config import Settings
from rin_assistant.infrastructure.graph.gemini_extractor import GeminiGraphExtractor
from rin_assistant.infrastructure.graph.neo4j_adapter import (
    Neo4jAuraKnowledgeGraphRepository,
    NullKnowledgeGraphRepository,
)
from rin_assistant.infrastructure.persistence.database import AsyncSQLiteDatabase
from rin_assistant.infrastructure.persistence.sqlite_repositories import (
    SQLiteIngestionCheckpointRepository,
)


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="rin-import-chats",
        description="Import ChatGPT, Claude, Gemini, and Markdown chat histories into RIN's Neo4j AuraDB Knowledge Graph.",
    )
    parser.add_argument(
        "path",
        nargs="?",
        help="Path to export file (.zip, .json, .md, .txt) or directory containing exports.",
    )
    parser.add_argument(
        "--source",
        default="auto",
        choices=["auto", "chatgpt", "claude", "gemini", "deepseek", "perplexity", "markdown", "generic_json"],
        help="AI source format hint (default: auto).",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Parse and extract entities/relations without writing to Neo4j AuraDB or SQLite checkpoints.",
    )
    parser.add_argument(
        "--force",
        action="store_true",
        help="Re-import conversations even if their content hash is already recorded in checkpoints.",
    )
    parser.add_argument(
        "--limit",
        type=int,
        default=None,
        help="Maximum number of conversations to process in this run.",
    )
    parser.add_argument(
        "--check-connection",
        action="store_true",
        help="Verify Neo4j AuraDB connectivity and print current graph statistics.",
    )
    return parser


async def _run_async(args: argparse.Namespace) -> int:
    settings = Settings()
    graph_repo = (
        Neo4jAuraKnowledgeGraphRepository(settings)
        if settings.has_neo4j_config
        else NullKnowledgeGraphRepository()
    )

    if args.check_connection:
        ok, msg = await graph_repo.verify_connectivity()
        print(msg)
        if ok:
            await graph_repo.initialize()
            stats = await graph_repo.get_stats()
            print(
                f"Stats: entities={stats.entity_count}, relations={stats.relation_count}, "
                f"conversations={stats.conversation_count}, sources={stats.sources}"
            )
        await graph_repo.close()
        return 0 if ok else 1

    if not args.path:
        print("Error: please provide an export file/directory path or use --check-connection.", file=sys.stderr)
        return 2

    target_path = Path(args.path).expanduser().resolve()
    if not target_path.exists():
        print(f"Error: path does not exist: {target_path}", file=sys.stderr)
        return 2

    settings.resolved_data_dir.mkdir(parents=True, exist_ok=True)
    db = AsyncSQLiteDatabase(settings.resolved_sqlite_db)
    await db.connect()
    try:
        if graph_repo.is_enabled and not args.dry_run:
            await graph_repo.initialize()
        checkpoints = SQLiteIngestionCheckpointRepository(db)
        extractor = GeminiGraphExtractor(settings)
        uc = KnowledgeGraphUseCase(graph_repo, extractor, checkpoints)

        report = await uc.import_export_path(
            target_path,
            source_hint=args.source,
            dry_run=args.dry_run,
            force=args.force,
            max_conversations=args.limit,
        )
        mode_tag = "DRY-RUN" if report.dry_run else "IMPORT"
        print(
            f"[{mode_tag}] source={report.source_ai} | total={report.total_conversations} | "
            f"imported={report.imported_conversations} | skipped_dup={report.skipped_duplicates} | "
            f"skipped_trivial={report.skipped_trivial} | failed={report.failed_conversations} | "
            f"entities={report.entities_upserted} | relations={report.relations_upserted}"
        )
        if report.errors:
            for err in report.errors:
                print(f"  ERR: {err}", file=sys.stderr)
            return 1
        return 0
    finally:
        await graph_repo.close()
        await db.close()


def main(argv: list[str] | None = None) -> int:
    parser = _build_parser()
    args = parser.parse_args(argv)
    return asyncio.run(_run_async(args))


if __name__ == "__main__":
    raise SystemExit(main())
