"""Andika's software projects as knowledge: what each one is, what it uses, what it documents."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime
from enum import StrEnum


class ProjectScope(StrEnum):
    """Who the material belongs to; decides whether it is uploaded by default."""

    PERSONAL = "personal"  # his own account, or a repository that exists only on this machine
    WORK = "work"  # hosted under an organization: company material


class ProjectDocKind(StrEnum):
    OVERVIEW = "project_overview"
    DOC = "project_doc"
    CODE_MAP = "project_code_map"
    HISTORY = "project_history"


@dataclass(slots=True)
class ProjectDocument:
    """One embeddable text of a project. ``doc_id`` is stable, so a re-run updates it in place."""

    doc_id: str
    kind: ProjectDocKind
    title: str
    text: str
    updated_at: datetime | None = None


@dataclass(slots=True)
class ProjectKnowledge:
    slug: str
    name: str
    path: str
    scope: ProjectScope
    summary: str = ""
    repo: str = ""
    aliases: list[str] = field(default_factory=list)
    stack: list[str] = field(default_factory=list)
    languages: dict[str, int] = field(default_factory=dict)
    commit_count: int = 0
    first_commit_at: datetime | None = None
    last_commit_at: datetime | None = None
    recent_commits: list[str] = field(default_factory=list)
    # Paths only: what Rin may name, and what her answers are checked against.
    files: list[str] = field(default_factory=list)
    documents: list[ProjectDocument] = field(default_factory=list)


@dataclass(slots=True)
class ProjectSyncReport:
    """Outcome for one project. ``passages`` counts what was embedded in this run."""

    slug: str
    documents: int = 0
    passages: int = 0
    unchanged: int = 0
    removed: int = 0
    links: int = 0
    errors: list[str] = field(default_factory=list)


@dataclass(slots=True)
class ProjectPassageHit:
    """One passage found by meaning. ``score`` is the plain cosine similarity."""

    project: str
    doc_path: str
    kind: str
    title: str
    text: str
    score: float
