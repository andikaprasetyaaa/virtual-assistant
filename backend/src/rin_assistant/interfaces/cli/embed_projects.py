"""Put Andika's software projects into Neo4j AuraDB as nodes and searchable passages.

Reads only files git tracks (documentation, manifests, names from the code) and commit messages
(subject and first paragraph), redacts credentials, embeds with the local model, and writes to
AuraDB. Repositories that belong to an organization are company material: they are listed, and
uploaded only with --scope work. A personal repository whose code or commits name the company is
left out too, until --only names it.

Examples:
  python -m rin_assistant.interfaces.cli.embed_projects --list
  python -m rin_assistant.interfaces.cli.embed_projects --dry-run --dump /tmp/projects
  python -m rin_assistant.interfaces.cli.embed_projects                       # personal projects
  python -m rin_assistant.interfaces.cli.embed_projects --only kasir --force
  python -m rin_assistant.interfaces.cli.embed_projects --search "cara deploy" --project kasir
  python -m rin_assistant.interfaces.cli.embed_projects --forget kasir
"""

from __future__ import annotations

import argparse
import asyncio
import sys
from pathlib import Path

from rin_assistant.application.use_cases.knowledge_embedding import KnowledgeEmbeddingUseCase
from rin_assistant.application.use_cases.project_knowledge import ProjectKnowledgeUseCase
from rin_assistant.config import Settings
from rin_assistant.domain.entities.project_knowledge import ProjectScope
from rin_assistant.infrastructure.graph.local_embedder import SentenceTransformerEmbedder
from rin_assistant.infrastructure.graph.neo4j_adapter import (
    Neo4jAuraKnowledgeGraphRepository,
    NullKnowledgeGraphRepository,
)
from rin_assistant.infrastructure.graph.project_graph import Neo4jProjectGraphRepository
from rin_assistant.infrastructure.persistence.database import AsyncSQLiteDatabase
from rin_assistant.infrastructure.persistence.sqlite_repositories import (
    SQLiteIngestionCheckpointRepository,
)
from rin_assistant.infrastructure.projects.scanner import FoundProject, ProjectScanner, ScanResult


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="rin-embed-projects",
        description="Embed Andika's software projects into AuraDB with a local embedding model.",
    )
    parser.add_argument("roots", nargs="*", help="Folders to search for git repositories (default PROJECT_ROOTS).")
    parser.add_argument("--scope", default="personal", choices=["personal", "work", "all"],
                        help="personal (default): his own and local-only repositories; work: company repositories.")  # fmt: skip
    parser.add_argument("--only", action="append", default=[], metavar="SLUG", help="Only this project (repeatable).")
    parser.add_argument("--list", action="store_true", help="Show the projects found and what is left out, then stop.")
    parser.add_argument("--dry-run", action="store_true", help="Read and chunk only: no model, no network, no writes.")
    parser.add_argument("--dump", metavar="DIR", help="With --dry-run: write the exact passages here to read them first.")
    parser.add_argument("--force", action="store_true", help="Embed again even when nothing changed.")
    parser.add_argument("--forget", action="append", default=[], metavar="SLUG", help="Remove a project from AuraDB.")
    parser.add_argument("--forget-all", action="store_true", help="Remove every project from AuraDB.")
    parser.add_argument("--stats", action="store_true", help="List the projects stored in AuraDB.")
    parser.add_argument("--search", metavar="QUERY", help="Search the stored project passages by meaning.")
    parser.add_argument("--project", metavar="SLUG", help="With --search: only this project.")
    parser.add_argument("--top", type=int, default=5, help="Results for --search (default 5).")
    return parser


def _split(value: str) -> list[str]:
    return [part.strip() for part in value.split(",") if part.strip()]


def _print_scan(scan: ScanResult, chosen: list[FoundProject]) -> None:
    picked = {p.slug for p in chosen}
    for p in scan.projects:
        mark = "*" if p.slug in picked else " "
        where = p.repo or "local only"
        hint = f"  (names the company: {p.work_hint})" if p.work_hint else ""
        print(f" {mark} {p.slug:<32} {p.scope.value:<9} {p.own_commits}/{p.commits} commits  {where}{hint}")
    print("\nLeft out:")
    for s in scan.skipped:
        print(f"   {s.path}: {s.reason}")


def _dump(folder: Path, slug: str, items: list[tuple[str, list[str]]]) -> None:
    target = folder / slug
    target.mkdir(parents=True, exist_ok=True)
    for n, (title, passages) in enumerate(items):
        body = "\n\n=====\n\n".join(passages)
        (target / f"{n:03d}.txt").write_text(f"TITLE: {title}\n\n{body}\n", encoding="utf-8")


async def _run_async(args: argparse.Namespace) -> int:
    settings = Settings()
    offline = args.list or args.dry_run
    if args.dump and not args.dry_run:
        print("--dump only works together with --dry-run.", file=sys.stderr)
        return 2
    embedder = SentenceTransformerEmbedder(
        settings.knowledge_embedding_model,
        dimension=settings.knowledge_embedding_dim,
        device=settings.knowledge_embedding_device,
    )
    use_neo4j = settings.has_neo4j_config and not offline
    chats = Neo4jAuraKnowledgeGraphRepository(settings) if use_neo4j else NullKnowledgeGraphRepository()
    projects = (
        Neo4jProjectGraphRepository(chats, embedding_dim=settings.knowledge_embedding_dim)
        if isinstance(chats, Neo4jAuraKnowledgeGraphRepository)
        else None
    )
    if projects is None and not offline:
        print("Neo4j AuraDB is disabled: set NEO4J_ENABLED=true, NEO4J_URI and NEO4J_PASSWORD.", file=sys.stderr)
        return 2
    settings.resolved_data_dir.mkdir(parents=True, exist_ok=True)
    db = AsyncSQLiteDatabase(settings.resolved_sqlite_db)
    await db.connect()
    try:
        embedding = KnowledgeEmbeddingUseCase(chats, embedder, SQLiteIngestionCheckpointRepository(db))
        uc = ProjectKnowledgeUseCase(
            embedding,
            embedder,
            projects,
            link_min_similarity=settings.project_link_min_similarity,
            link_top_k=settings.knowledge_link_top_k,
        )
        if projects is not None:
            await chats.initialize()
            await projects.initialize()

        if args.stats:
            for row in await uc.list_projects():
                print(f"  {row['slug']:<32} {row['scope']:<9} {row['documents']} docs, {row['passages']} passages, "
                      f"last commit {str(row['last_commit_at'])[:10]}")  # fmt: skip
            return 0
        if args.search:
            for i, h in enumerate(await uc.search(args.search, project=args.project, limit=args.top), 1):
                print(f"\n{i}. [{h.score:.3f}] {h.project} · {h.doc_path} · {h.kind}\n   {' '.join(h.text.split())[:320]}…")
            return 0
        if args.forget or args.forget_all:
            slugs = args.forget or [str(row["slug"]) for row in await uc.list_projects()]
            for slug in slugs:
                print(f"[FORGET] {slug}: {await uc.forget(slug)} documents removed")
            return 0

        companies = _split(settings.project_work_markers)
        if not companies:
            print(
                "PROJECT_WORK_MARKERS is not set, so company material would not be recognised. Put the names of the "
                "companies you work for in .env, separated by commas, or: PROJECT_WORK_MARKERS=none",
                file=sys.stderr,
            )
            return 2
        scanner = ProjectScanner(
            [Path(r) for r in (args.roots or _split(settings.project_roots))],
            personal_accounts=_split(settings.project_personal_accounts),
            author_names=_split(settings.project_author_names),
            work_markers=[name for name in companies if name.lower() != "none"],
        )
        scan = await asyncio.to_thread(scanner.discover)
        scopes = {ProjectScope.PERSONAL, ProjectScope.WORK} if args.scope == "all" else {ProjectScope(args.scope)}
        unknown = set(args.only) - {p.slug for p in scan.projects}
        if unknown:
            print(f"Unknown project: {', '.join(sorted(unknown))} (see --list).", file=sys.stderr)
            return 2
        in_scope = [p for p in scan.projects if p.scope in scopes and (not args.only or p.slug in args.only)]
        chosen = [p for p in in_scope if p.slug in args.only or not p.work_hint]
        for p in in_scope:
            if p not in chosen and not args.list:
                print(f"[SKIP] {p.slug}: names the company in {p.work_hint}. If it is yours to share with Rin: --only {p.slug}")
        if args.list:
            _print_scan(scan, chosen)
            return 0
        if not chosen:
            print("Nothing selected (see --list).", file=sys.stderr)
            return 2

        failed = False
        for found in chosen:
            project = await asyncio.to_thread(scanner.read, found)
            if args.dry_run:
                items = uc.preview(project)
                passages = sum(len(chunks) for _, chunks in items)
                chars = sum(len(c.text) for _, chunks in items for c in chunks)
                print(f"[DRY-RUN] {project.slug}: {len(items)} docs, {passages} passages, {chars:,} chars")
                if args.dump:
                    _dump(Path(args.dump).expanduser(), project.slug,
                          [("Files Rin may name", ["\n".join(project.files)]),
                           *((conv.title, [c.text for c in chunks]) for conv, chunks in items)])  # fmt: skip
                continue
            report = await uc.sync(project, force=args.force)
            print(
                f"[EMBED] {report.slug}: {report.documents} docs, {report.passages} passages written, "
                f"{report.unchanged} unchanged, {report.removed} removed, {report.links} links"
            )
            for err in report.errors[:10]:
                print(f"  ERR: {err}", file=sys.stderr)
            failed = failed or bool(report.errors)
        return 1 if failed else 0
    finally:
        await chats.close()
        await db.close()


def main(argv: list[str] | None = None) -> int:
    return asyncio.run(_run_async(_build_parser().parse_args(argv)))


if __name__ == "__main__":
    raise SystemExit(main())
