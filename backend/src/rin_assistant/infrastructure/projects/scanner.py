"""Finds Andika's git projects on this machine and reads them into ``ProjectKnowledge``.

What is read is deliberately narrow, because the result is uploaded to AuraDB:

* only files git tracks, so an ignored ``.env`` or data export is never even listed;
* of those, only documentation, package manifests and (for names, not code) source files;
* never symlinks, secret-looking files, data, backups or vendored code.

Rin's memory is for his personal projects (see the privacy boundary in ``MEMORY.md``), so every
repository is classified first: hosted by an organization, or about the company's business, means
``ProjectScope.WORK``. A personal repository whose code or commits name the company is reported with
``FoundProject.work_hint``, and is uploaded only when he picks it by name.
"""

from __future__ import annotations

import html
import json
import logging
import re
import subprocess
import tomllib
from collections import Counter
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path, PurePosixPath

from rin_assistant.domain.entities.project_knowledge import (
    ProjectDocKind,
    ProjectDocument,
    ProjectKnowledge,
    ProjectScope,
)
from rin_assistant.domain.services.secret_sanitizer import sanitize_document
from rin_assistant.infrastructure.projects.code_map import CODE_SUFFIXES, map_line

logger = logging.getLogger(__name__)

_SKIP_DIRS = frozenset(
    {
        "node_modules", "vendor", "vendors", "third_party", "third-party", "dist", "build", "out",
        "target", ".venv", "venv", "env", "__pycache__", "site-packages", "coverage", "generated",
        "backup", "backups", "_archive", "archive", "dump", "dumps", "data", "datasets", "exports",
        "fixtures", "snapshots", "legacy", "migrations_backup", ".worktrees",
    }
)  # fmt: skip
_DOC_SUFFIXES = frozenset({".md", ".mdx", ".rst", ".txt"})
_DOC_DIRS = frozenset({"docs", "doc", "documentation", "adr", "specs", "spec"})
# Agent skills are instructions for other tools, often third-party: neither docs nor his code.
_FOREIGN_DIRS = frozenset({"skills", ".agents", ".claude", ".cursor", ".github", "prompts"})
_TRANSLATION_DIRS = frozenset({"i18n", "locales", "translations"})
# MEMORY.md is Rin's own data about him, already in her memory.
_NOT_DOC_NAMES = re.compile(r"^(license|licence|third_party|notice|robots|requirements|cmakelists|memory\.md)", re.IGNORECASE)
_TRANSLATED = re.compile(
    r"^(?P<base>.+?)[._-](?:id|en|ms|zh|ja|ko|es|fr|de|pt|ru|ar|it|nl|vi|th|tr|pl|hi)(?:-[a-z]{2})?(?P<suffix>\.\w+)$"
)
_SECRET_FILE = re.compile(
    r"(^|/)("
    r"\.env[^/]*|\.dev\.vars[^/]*|\.netrc|\.npmrc|\.pypirc|"
    r"[^/]*\.(pem|key|p12|pfx|keystore|jks|crt|cer|kdbx)|"
    r"id_(rsa|dsa|ecdsa|ed25519)[^/]*|"
    r"[^/]*(credential|secret|service[-_]?account|access[-_]?token|password)[^/]*"
    r")$",
    re.IGNORECASE,
)
_TEST_PATH = re.compile(r"(^|/)(tests?|__tests__|e2e|spec)/|\.(test|spec)\.[a-z]+$|(^|/)test_[^/]+\.py$", re.IGNORECASE)

# Shared test tools are part of how a project is worked on; the tests themselves are not mapped.
_TEST_HELPER = re.compile(r"(^|/)(tests?|__tests__)/(.*/)?([^/]*(helper|fixture|factor|support|setup|util|mock|fake)[^/]*(/[^/]+)?|conftest)\.[a-z]+$", re.IGNORECASE)

_LANGUAGES = {
    ".py": "Python", ".ts": "TypeScript", ".tsx": "TypeScript", ".js": "JavaScript", ".jsx": "JavaScript",
    ".mjs": "JavaScript", ".kt": "Kotlin", ".swift": "Swift", ".go": "Go", ".rs": "Rust", ".java": "Java",
    ".sql": "SQL", ".sh": "Shell", ".ps1": "PowerShell", ".css": "CSS", ".html": "HTML", ".ipynb": "Jupyter",
    ".vue": "Vue", ".svelte": "Svelte", ".php": "PHP", ".rb": "Ruby", ".liquid": "Liquid",
}  # fmt: skip

# Dependency name (npm or PyPI) -> technology shown on the graph.
_TECH_BY_DEPENDENCY = {
    "react": "React", "next": "Next.js", "vue": "Vue", "svelte": "Svelte", "vite": "Vite", "three": "Three.js",
    "phaser": "Phaser", "tailwindcss": "Tailwind CSS", "typescript": "TypeScript", "hono": "Hono",
    "express": "Express", "fastify": "Fastify", "@nestjs/core": "NestJS", "prisma": "Prisma",
    "@prisma/client": "Prisma", "drizzle-orm": "Drizzle", "wrangler": "Cloudflare Workers",
    "@supabase/supabase-js": "Supabase", "firebase": "Firebase", "playwright": "Playwright",
    "@playwright/test": "Playwright", "vitest": "Vitest", "jest": "Jest", "electron": "Electron", "ws": "WebSocket",
    "socket.io": "Socket.IO", "@shopify/polaris": "Shopify", "@shopify/shopify-api": "Shopify", "zod": "Zod",
    "fastapi": "FastAPI", "flask": "Flask", "django": "Django", "streamlit": "Streamlit", "gradio": "Gradio",
    "sqlalchemy": "SQLAlchemy", "alembic": "Alembic", "pandas": "pandas", "numpy": "NumPy", "polars": "Polars",
    "scikit-learn": "scikit-learn", "torch": "PyTorch", "transformers": "Transformers", "neo4j": "Neo4j",
    "langgraph": "LangGraph", "langchain": "LangChain", "google-adk": "Google ADK", "google-genai": "Gemini API",
    "openai": "OpenAI API", "anthropic": "Claude API", "pytest": "pytest", "celery": "Celery", "redis": "Redis",
    "psycopg": "PostgreSQL", "psycopg2-binary": "PostgreSQL", "asyncpg": "PostgreSQL", "pg": "PostgreSQL",
    "duckdb": "DuckDB", "aiosqlite": "SQLite", "better-sqlite3": "SQLite", "opencv-python": "OpenCV",
    "selenium": "Selenium", "scrapy": "Scrapy", "beautifulsoup4": "BeautifulSoup", "gspread": "Google Sheets",
    "python-telegram-bot": "Telegram Bot", "mlx-vlm": "MLX", "plotly": "Plotly", "dash": "Dash",
}  # fmt: skip
_TECH_BY_FILE = (
    (re.compile(r"(^|/)wrangler\.(jsonc?|toml)$"), "Cloudflare Workers"),
    (re.compile(r"(^|/)(Dockerfile[^/]*|(docker-)?compose[^/]*\.ya?ml)$"), "Docker"),
    (re.compile(r"^\.github/workflows/"), "GitHub Actions"),
    (re.compile(r"(^|/)Package\.swift$"), "Swift"),
    (re.compile(r"(^|/)build\.gradle(\.kts)?$"), "Android"),
    (re.compile(r"(^|/)go\.mod$"), "Go"),
    (re.compile(r"(^|/)Cargo\.toml$"), "Rust"),
    (re.compile(r"\.ipynb$"), "Jupyter"),
)

_MAX_FILE_BYTES = 400_000
_MAX_DOCS = 80
_MAX_DOC_CHARS = 150_000
_MAX_CATALOG_CHARS = 6_000
_MAX_CODE_FILES = 700
_MAX_LISTED_FILES = 800
_LISTED_SUFFIXES = CODE_SUFFIXES | {".json", ".jsonc", ".toml", ".yaml", ".yml", ".css", ".html"}
_CODE_MAP_CHARS = 7_000
_HISTORY_COMMITS = 200
_TRAILER = re.compile(r"^(co-authored-by|signed-off-by|reviewed-by|generated with|change-id)\b.*$", re.IGNORECASE | re.MULTILINE)
# Where a new word starts inside a name: sync|Toko|Rajut, PT|Rajut.
_CAPITALS = re.compile(r"(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])")
_EMAIL = re.compile(r"[\w.+-]+@[\w-]+\.[\w.-]+")


@dataclass(slots=True)
class FoundProject:
    path: Path
    name: str
    slug: str
    scope: ProjectScope
    repo: str
    commits: int
    own_commits: int
    # Where a personal repository names the company ("commit", or a file); "" when nowhere.
    work_hint: str = ""


@dataclass(slots=True)
class SkippedFolder:
    path: Path
    reason: str


@dataclass(slots=True)
class ScanResult:
    projects: list[FoundProject] = field(default_factory=list)
    skipped: list[SkippedFolder] = field(default_factory=list)


def slugify(name: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-") or "project"


def _git(repo: Path, *args: str) -> str:
    """Runs a read-only git command without letting the repository's own config run programs."""
    done = subprocess.run(
        ["git", "-C", str(repo), "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null",
         "-c", "core.pager=cat", "-c", "log.showSignature=false", *args],
        capture_output=True,
        text=True,
        errors="replace",
        timeout=60,
        check=False,
        env={"PATH": "/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin", "HOME": str(Path.home()),
             "GIT_OPTIONAL_LOCKS": "0", "GIT_TERMINAL_PROMPT": "0", "LC_ALL": "en_US.UTF-8"},
    )  # fmt: skip
    return done.stdout if done.returncode == 0 else ""


def _public_repo_name(url: str) -> str:
    """``host/owner/name`` without scheme, credentials or suffix; "" for a local path."""
    url = url.strip()
    if not url or url.startswith(("/", ".", "~", "file:")):
        return ""
    url = re.sub(r"^[a-z][a-z0-9+.-]*://", "", url, flags=re.IGNORECASE)
    url = url.rsplit("@", 1)[-1].replace(":", "/", 1) if "@" in url else url
    return re.sub(r"\.git/?$", "", url).strip("/")


def _parse_date(value: str) -> datetime | None:
    try:
        return datetime.fromisoformat(value.strip())
    except ValueError:
        return None


class ProjectScanner:
    def __init__(
        self,
        roots: Iterable[Path],
        *,
        personal_accounts: Sequence[str],
        author_names: Sequence[str],
        work_markers: Sequence[str] = (),
        max_depth: int = 5,
    ) -> None:
        self._roots = [Path(r).expanduser() for r in roots]
        self._accounts = {a.strip().lower() for a in personal_accounts if a.strip()}
        self._authors = {a.strip().lower() for a in author_names if a.strip()}
        # "Toko Rajut" also matches "toko-rajut", "sync_toko_rajut" and, see _names_work, "TokoRajutSync".
        names = [r"[\s_-]*".join(map(re.escape, re.split(r"[\s_-]+", m.strip()))) for m in work_markers if m.strip()]
        self._work = re.compile(rf"(?<![^\W\d_])(?:{'|'.join(names)})", re.IGNORECASE) if names else None
        self._max_depth = max_depth

    # ---------- discovery ----------
    def discover(self) -> ScanResult:
        result = ScanResult()
        slugs: set[str] = set()
        for root in self._roots:
            for folder in self._repositories(root, 0, result):
                found = self._classify(folder, result)
                if found is None:
                    continue
                if found.slug in slugs:
                    found.slug = slugify(f"{folder.parent.name}-{found.slug}")
                slugs.add(found.slug)
                result.projects.append(found)
        result.projects.sort(key=lambda p: p.slug)
        return result

    def _repositories(
        self, folder: Path, depth: int, result: ScanResult, *, reported: bool = False
    ) -> Iterable[Path]:
        if depth > self._max_depth or not folder.is_dir() or folder.is_symlink():
            return
        marker = folder / ".git"
        if marker.is_file():
            result.skipped.append(SkippedFolder(folder, "salinan kerja (worktree) dari repo lain"))
            return
        if marker.is_dir():
            yield folder
            return
        try:
            children = sorted(folder.iterdir())
        except OSError:
            return
        names = {c.name.lower() for c in children}
        if depth > 0 and not reported and "readme.md" in names:
            # Without git nothing says which files are private, so it is reported and not read.
            result.skipped.append(SkippedFolder(folder, "belum memakai git"))
            reported = True
        for child in children:
            if not child.is_dir() or child.name.startswith("."):
                continue
            lower = child.name.lower()
            if "backup" in lower or "archive" in lower:
                result.skipped.append(SkippedFolder(child, "cadangan"))
            elif lower not in _SKIP_DIRS:
                yield from self._repositories(child, depth + 1, result, reported=reported)

    def _classify(self, folder: Path, result: ScanResult) -> FoundProject | None:
        authors = [a.strip().lower() for a in _git(folder, "log", "--format=%an").splitlines() if a.strip()]
        if not authors:
            result.skipped.append(SkippedFolder(folder, "belum ada commit"))
            return None
        repo = _public_repo_name(_git(folder, "config", "--get", "remote.origin.url"))
        owner = repo.split("/")[1].lower() if repo.count("/") >= 2 else ""
        own = sum(1 for a in authors if a in self._authors)
        # A repository without a remote was made on this machine, whoever the commits are signed as.
        if repo and own == 0:
            result.skipped.append(SkippedFolder(folder, "tidak ada commit darimu (kode orang lain)"))
            return None
        files = self._tracked_files(folder)
        about_work = self._names_work(folder.name, repo) or self._documents_name_work(folder, files)
        personal = (not repo or owner in self._accounts) and not about_work
        scope = ProjectScope.PERSONAL if personal else ProjectScope.WORK
        return FoundProject(
            path=folder,
            name=folder.name,
            slug=slugify(folder.name),
            scope=scope,
            repo=repo,
            commits=len(authors),
            own_commits=own,
            work_hint=self._work_hint(folder, files) if personal else "",
        )

    def _names_work(self, *texts: str) -> bool:
        if self._work is None:
            return False
        return any(self._work.search(t) or self._work.search(_CAPITALS.sub(" ", t)) for t in texts)

    def _documents_name_work(self, folder: Path, files: list[str]) -> bool:
        """True when the documentation or a manifest is about the company, wherever the repository is hosted."""
        if self._work is None:
            return False
        docs = sorted((f for f in files if _is_doc(f)), key=lambda f: f.count("/"))[:_MAX_DOCS]
        manifests = self._manifests(folder, files)
        return self._names_work(*manifests.names, manifests.description) or any(
            self._names_work(self._read(folder, name)) for name in docs
        )

    def _work_hint(self, folder: Path, files: list[str]) -> str:
        """The first place in code or commits that names the company. That can be a client in a portfolio or
        real company material, which only he can tell apart."""
        if self._work is None:
            return ""
        for name in files:
            if self._names_work(name) or self._names_work(self._read(folder, name)):
                return name
        return "commit" if self._names_work(_git(folder, "log", "--format=%s%n%b")) else ""

    # ---------- reading ----------
    def read(self, found: FoundProject) -> ProjectKnowledge:
        files = self._tracked_files(found.path)
        dates = _git(found.path, "log", "--format=%cI").splitlines()
        manifests = self._manifests(found.path, files)
        readme = next((f for f in files if f.lower() in {"readme.md", "readme.rst", "readme.txt", "readme"}), None)
        # Texts are redacted before they are shortened: half a token no longer looks like one.
        readme_text = sanitize_document(self._read(found.path, readme)) if readme else ""
        title, intro = _readme_intro(readme_text)
        languages = Counter(
            lang for f in files if (lang := _LANGUAGES.get(PurePosixPath(f).suffix.lower())) is not None
        )
        project = ProjectKnowledge(
            slug=found.slug,
            name=found.name,
            path=_home_relative(found.path),
            scope=found.scope,
            summary=(intro or manifests.description)[:600],
            repo=found.repo,
            aliases=[a for a in _aliases(found, title, manifests.names) if a.lower() not in self._authors],
            stack=_stack(files, manifests.dependencies),
            languages=dict(languages.most_common(8)),
            commit_count=found.commits,
            first_commit_at=_parse_date(dates[-1]) if dates else None,
            last_commit_at=_parse_date(dates[0]) if dates else None,
        )
        commits = self._commits(found.path)
        project.recent_commits = [f"{day} {subject}" for day, subject, _ in commits[:8]]
        project.files = _listed_files(files)
        project.documents = [
            self._overview(project, files, manifests, commits),
            *self._docs(found, project, files),
            *self._code_maps(found, project, files),
            *self._history(project, commits),
        ]
        return project

    def _tracked_files(self, root: Path) -> list[str]:
        names = [n for n in _git(root, "ls-files", "-z").split("\0") if n]
        return [n for n in names if self._allowed(root, n)]

    @staticmethod
    def _allowed(root: Path, name: str) -> bool:
        if _SECRET_FILE.search(name):
            return False
        if any(part.lower() in _SKIP_DIRS for part in PurePosixPath(name).parts[:-1]):
            return False
        path = root / name
        # A tracked link can point anywhere on the machine; follow none, not even a linked folder.
        try:
            return path.is_file() and path.resolve().is_relative_to(root.resolve()) and not path.is_symlink()
        except OSError:
            return False

    @staticmethod
    def _read(root: Path, name: str) -> str:
        path = root / name
        try:
            if path.stat().st_size > _MAX_FILE_BYTES:
                return ""
            text = path.read_text(encoding="utf-8", errors="replace")
        except OSError:
            return ""
        return "" if "\0" in text else text

    def _manifests(self, root: Path, files: list[str]) -> _Manifests:
        found = _Manifests()
        for name in files:
            base = PurePosixPath(name).name.lower()
            if len(PurePosixPath(name).parts) > 3:
                continue
            if base == "package.json":
                found.add_package_json(self._read(root, name), root_level="/" not in name)
            elif base == "pyproject.toml":
                found.add_pyproject(self._read(root, name), root_level="/" not in name)
            elif re.fullmatch(r"requirements[\w.-]*\.txt", base):
                found.add_requirements(self._read(root, name))
        return found

    @staticmethod
    def _commits(root: Path) -> list[tuple[str, str, str]]:
        raw = _git(root, "log", f"-{_HISTORY_COMMITS}", "--no-merges", "--format=%cs%x1f%s%x1f%b%x1e")
        commits: list[tuple[str, str, str]] = []
        for record in raw.split("\x1e"):
            day, _, rest = record.strip("\n").partition("\x1f")
            subject, _, body = rest.partition("\x1f")
            if not day or not subject:
                continue
            first = _EMAIL.sub("", _TRAILER.sub("", sanitize_document(body))).strip().split("\n\n")[0]
            note = _shorten(re.sub(r"\s+", " ", first).strip(), 260)
            commits.append((day, _EMAIL.sub("", sanitize_document(subject)).strip(), note))
        return commits

    # ---------- documents ----------
    @staticmethod
    def _overview(
        project: ProjectKnowledge, files: list[str], manifests: _Manifests, commits: list[tuple[str, str, str]]
    ) -> ProjectDocument:
        tops = Counter(f"{n.split('/')[0]}/" if "/" in n else n for n in files)
        tests = sum(1 for n in files if _TEST_PATH.search(n))
        lines = [
            f"Project {project.name}" + (f" (juga disebut {', '.join(project.aliases)})" if project.aliases else ""),
            f"Ringkasan: {project.summary or 'belum ada deskripsi di README.'}",
            f"Lokasi di Mac: {project.path}",
            f"Repo: {project.repo or 'hanya lokal, belum ada remote'}",
            f"Teknologi: {', '.join(project.stack) or 'tidak terdeteksi'}",
            "Bahasa (jumlah file): " + (", ".join(f"{k} {v}" for k, v in project.languages.items()) or "-"),
            f"Aktivitas: {project.commit_count} commit"
            + (f", {project.first_commit_at:%Y-%m-%d} sampai {project.last_commit_at:%Y-%m-%d}"
               if project.first_commit_at and project.last_commit_at else ""),
            f"Tes: {tests} file" if tests else "Tes: tidak ada file tes",
        ]  # fmt: skip
        if commits:
            lines.append("Pekerjaan terakhir:\n" + "\n".join(f"- {d}: {s}" for d, s, _ in commits[:8]))
        if manifests.scripts:
            lines.append("Perintah:\n" + "\n".join(f"- {k}: {v}" for k, v in list(manifests.scripts.items())[:14]))
        lines.append(
            "Struktur utama:\n"
            + "\n".join(f"- {n} ({c} file)" if n.endswith("/") else f"- {n}" for n, c in tops.most_common(24))
        )
        return ProjectDocument(
            doc_id="overview",
            kind=ProjectDocKind.OVERVIEW,
            title=f"{project.name}: ikhtisar project",
            text="\n\n".join(lines),
            updated_at=project.last_commit_at,
        )

    def _docs(self, found: FoundProject, project: ProjectKnowledge, files: list[str]) -> list[ProjectDocument]:
        known = {f.lower() for f in files}
        chosen = sorted(
            (f for f in files if _is_doc(f) and not _is_translation(f, known)),
            key=lambda f: (f.count("/"), f.lower()),
        )[:_MAX_DOCS]
        docs: list[ProjectDocument] = []
        for name in chosen:
            text = sanitize_document(_strip_markup(self._read(found.path, name)))
            limit = _MAX_CATALOG_CHARS if _is_catalog(text) else _MAX_DOC_CHARS
            if len(text) > limit:
                text = f"{text[:limit].rsplit(chr(10), 1)[0]}\n\n(dipotong: dokumen aslinya {len(text):,} karakter)"
            if len(text) < 80:
                continue
            stamp = _parse_date(_git(found.path, "log", "-1", "--format=%cI", "--", name))
            docs.append(
                ProjectDocument(
                    doc_id=name,
                    kind=ProjectDocKind.DOC,
                    title=f"{project.name}: {name}",
                    text=text,
                    updated_at=stamp or project.last_commit_at,
                )
            )
        return docs

    def _code_maps(self, found: FoundProject, project: ProjectKnowledge, files: list[str]) -> list[ProjectDocument]:
        code = [
            f for f in files
            if PurePosixPath(f).suffix.lower() in CODE_SUFFIXES and (not _TEST_PATH.search(f) or _is_test_helper(f)) and ".min." not in f
            and not _FOREIGN_DIRS.intersection(p.lower() for p in PurePosixPath(f).parts[:-1])
        ][:_MAX_CODE_FILES]  # fmt: skip
        groups: dict[str, list[str]] = {}
        for name in code:
            parts = PurePosixPath(name).parts
            area = "/".join(parts[: min(len(parts) - 1, 3)]) or "(akar)"
            groups.setdefault(area, []).append(map_line(name, self._read(found.path, name)))
        docs: list[ProjectDocument] = []
        batch: list[str] = []
        areas: list[str] = []

        def flush() -> None:
            if not batch:
                return
            label = areas[0] if len(areas) == 1 else f"{areas[0]} … {areas[-1]}"
            docs.append(
                ProjectDocument(
                    doc_id=f"code:{areas[0]}#{len(docs)}",
                    kind=ProjectDocKind.CODE_MAP,
                    title=f"{project.name}: peta kode {label}",
                    text=f"Peta kode project {project.name} (file, fungsinya, dan nama yang didefinisikan beserta parameternya):\n\n"
                    + "\n\n".join(batch),
                    updated_at=project.last_commit_at,
                )
            )
            batch.clear()
            areas.clear()

        for area, lines in sorted(groups.items()):
            section = f"## {area}\n" + "\n".join(lines)
            if batch and sum(map(len, batch)) + len(section) > _CODE_MAP_CHARS:
                flush()
            batch.append(section)
            areas.append(area)
        flush()
        return docs

    @staticmethod
    def _history(project: ProjectKnowledge, commits: list[tuple[str, str, str]]) -> list[ProjectDocument]:
        if len(commits) < 3:
            return []
        months: dict[str, list[str]] = {}
        for day, subject, note in commits:
            months.setdefault(day[:7], []).append(f"- {day}: {subject}" + (f" ({note})" if note else ""))
        text = "\n\n".join(f"## {month}\n" + "\n".join(lines) for month, lines in months.items())
        return [
            ProjectDocument(
                doc_id="history",
                kind=ProjectDocKind.HISTORY,
                title=f"{project.name}: riwayat pengerjaan",
                text=f"Riwayat commit project {project.name}, terbaru di atas:\n\n{text}",
                updated_at=project.last_commit_at,
            )
        ]


@dataclass(slots=True)
class _Manifests:
    description: str = ""
    names: list[str] = field(default_factory=list)
    dependencies: set[str] = field(default_factory=set)
    scripts: dict[str, str] = field(default_factory=dict)

    def add_package_json(self, text: str, *, root_level: bool) -> None:
        try:
            data = json.loads(text)
        except ValueError:
            return
        if not isinstance(data, dict):
            return
        for key in ("dependencies", "devDependencies"):
            if isinstance(data.get(key), dict):
                self.dependencies.update(str(k).lower() for k in data[key])
        self._describe(data.get("name"), data.get("description"), root_level)
        scripts = data.get("scripts")
        if isinstance(scripts, dict):
            for name, command in scripts.items():
                self.scripts.setdefault(f"npm run {name}", sanitize_document(str(command))[:140])

    def add_pyproject(self, text: str, *, root_level: bool) -> None:
        try:
            project = tomllib.loads(text).get("project", {})
        except tomllib.TOMLDecodeError:
            return
        if not isinstance(project, dict):
            return
        self._add_requirements(project.get("dependencies") or [])
        for extra in (project.get("optional-dependencies") or {}).values():
            self._add_requirements(extra)
        self._describe(project.get("name"), project.get("description"), root_level)

    def add_requirements(self, text: str) -> None:
        self._add_requirements(text.splitlines())

    def _add_requirements(self, lines: Iterable[object]) -> None:
        for line in lines:
            match = re.match(r"\s*([A-Za-z0-9][\w.-]*)", str(line))
            if match:
                self.dependencies.add(match.group(1).lower().replace("_", "-"))

    def _describe(self, name: object, description: object, root_level: bool) -> None:
        if isinstance(name, str) and name.strip():
            self.names.append(name.strip())
        if isinstance(description, str) and description.strip() and (root_level or not self.description):
            self.description = sanitize_document(description.strip())


def _listed_files(files: list[str]) -> list[str]:
    """The paths worth naming (code, tests, docs, configuration), nearest to the root first when there are too many."""
    named = [
        f for f in files
        if (PurePosixPath(f).suffix.lower() in _LISTED_SUFFIXES or _is_doc(f)) and ".min." not in f
        and not _FOREIGN_DIRS.intersection(p.lower() for p in PurePosixPath(f).parts[:-1])
    ]  # fmt: skip
    return sorted(sorted(named, key=lambda f: (f.count("/"), f))[:_MAX_LISTED_FILES])


def _is_doc(name: str) -> bool:
    path = PurePosixPath(name)
    dirs = [p.lower() for p in path.parts[:-1]]
    if path.suffix.lower() not in _DOC_SUFFIXES or _NOT_DOC_NAMES.match(path.name):
        return False
    if any(d in _FOREIGN_DIRS or d in _TRANSLATION_DIRS for d in dirs):
        return False
    if path.suffix.lower() == ".txt" and not any(d in _DOC_DIRS for d in dirs):
        return False
    return not dirs or any(d in _DOC_DIRS for d in dirs) or (path.stem.lower() == "readme" and len(dirs) <= 3)


def _is_test_helper(name: str) -> bool:
    return bool(_TEST_HELPER.search(name)) and not re.search(r"\.(test|spec)\.[a-z]+$|(^|/)test_[^/]+\.py$", name, re.IGNORECASE)


def _is_translation(name: str, known: set[str]) -> bool:
    """``README.id.md`` next to ``README.md``: the same text again (the embeddings are multilingual)."""
    match = _TRANSLATED.match(name.lower())
    return bool(match) and f"{match['base']}{match['suffix']}" in known


def _is_catalog(text: str) -> bool:
    """A long generated list or table (an index of other files), which would crowd every search."""
    lines = [line for line in text.splitlines() if line.strip()]
    rows = sum(1 for line in lines if re.match(r"\s*(\||[-*]\s+\[)", line))
    return len(text) > 20_000 and rows > 0.6 * len(lines)


def _shorten(text: str, limit: int) -> str:
    return text if len(text) <= limit else f"{text[:limit].rsplit(' ', 1)[0].rstrip(' ,;:.')}…"


def _strip_markup(text: str) -> str:
    text = re.sub(r"<!--.*?-->", "", text, flags=re.DOTALL)
    text = re.sub(r"!\[[^\]]*\]\([^)]*\)", "", text)
    text = re.sub(r"</?(?:p|div|img|br|a|b|i|sub|sup|center|picture|source|h[1-6]|details|summary|kbd)\b[^>]*>", "", text, flags=re.IGNORECASE)
    return re.sub(r"\n{3,}", "\n\n", text).strip()


def _readme_intro(text: str) -> tuple[str, str]:
    """The README's title and first real paragraph (badges, images and quotes are skipped)."""
    title = ""
    for block in re.split(r"\n\s*\n", _strip_markup(text)):
        block = block.strip()
        heading = re.match(r"^#\s+(.+)", block)
        if heading and not title:
            title = re.sub(r"[*_`]", "", heading.group(1)).strip()
            block = block[heading.end():].strip()
        if not block or block.startswith(("#", "[![", "|", "```", "- ", "* ", "---", "1.")):
            continue
        plain = re.sub(r"\[([^\]]+)\]\([^)]*\)", r"\1", re.sub(r"^>\s?", "", block, flags=re.MULTILINE))
        plain = html.unescape(re.sub(r"\s+", " ", re.sub(r"[*`]", "", plain)).strip())
        # "English · Bahasa Indonesia · 简体中文": links to translations, not an introduction.
        links = re.split(r"\s[·•|/]\s", plain)
        if len(links) >= 3 and all(len(part) <= 24 for part in links):
            continue
        if len(plain) >= 40:
            return title, plain
    return title, ""


def _aliases(found: FoundProject, title: str, manifest_names: list[str]) -> list[str]:
    short_title = re.sub(r"^[^\w(]+", "", re.split(r"\s[—–|:-]\s|:\s", title)[0]).strip()
    names = [found.repo.rsplit("/", 1)[-1], short_title if len(short_title) <= 40 else "", *manifest_names[:3]]
    out: list[str] = []
    for name in names:
        if name and slugify(name) != found.slug and name.lower() not in {o.lower() for o in out}:
            out.append(name)
    return out[:4]


def _stack(files: list[str], dependencies: set[str]) -> list[str]:
    counts: dict[str, None] = {}
    for dep, tech in _TECH_BY_DEPENDENCY.items():
        if dep in dependencies:
            counts.setdefault(tech)
    for pattern, tech in _TECH_BY_FILE:
        if any(pattern.search(f) for f in files):
            counts.setdefault(tech)
    for lang, n in Counter(_LANGUAGES.get(PurePosixPath(f).suffix.lower()) for f in files).most_common(4):
        if lang and lang not in {"HTML", "CSS"} and n >= 3:
            counts.setdefault(lang)
    return list(counts)[:20]


def _home_relative(path: Path) -> str:
    try:
        return f"~/{path.resolve().relative_to(Path.home().resolve())}"
    except ValueError:
        return path.name
