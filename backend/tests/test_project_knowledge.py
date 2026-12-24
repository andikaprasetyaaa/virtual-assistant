"""Tests for project knowledge: what is read from the Mac, how it is cut, and what reaches the graph."""

from __future__ import annotations

import os
import subprocess
from pathlib import Path
from typing import Any

import pytest

from rin_assistant.application.use_cases.knowledge_embedding import KnowledgeEmbeddingUseCase
from rin_assistant.application.use_cases.project_knowledge import ProjectKnowledgeUseCase
from rin_assistant.domain.entities.knowledge_graph import (
    AISource,
    NormalizedConversation,
    NormalizedMessage,
)
from rin_assistant.domain.entities.project_knowledge import (
    ProjectDocKind,
    ProjectDocument,
    ProjectKnowledge,
    ProjectPassageHit,
    ProjectScope,
)
from rin_assistant.domain.ports.project_graph import ProjectGraphRepository
from rin_assistant.domain.services.document_chunker import split_document
from rin_assistant.domain.services.secret_sanitizer import sanitize_document, sanitize_secrets
from rin_assistant.domain.services.vector_math import cosine_similarity
from rin_assistant.infrastructure.persistence.database import AsyncSQLiteDatabase
from rin_assistant.infrastructure.persistence.sqlite_repositories import (
    SQLiteIngestionCheckpointRepository,
)
from rin_assistant.infrastructure.projects.code_map import map_line, outline
from rin_assistant.infrastructure.projects.scanner import (
    _MAX_DOC_CHARS,
    ProjectScanner,
    _public_repo_name,
    _readme_intro,
)
from rin_assistant.interfaces.cli import embed_projects
from test_knowledge_embedding import HashingEmbedder
from test_knowledge_graph import FakeKnowledgeGraphRepository

README = """# Toko Kita: kasir untuk warung

![logo](logo.png)

Aplikasi kasir sederhana untuk warung, dengan stok dan laporan harian yang bisa dibuka dari HP.

## Cara deploy

Jalankan `npm run deploy` lalu buka halaman status untuk memastikan versi baru sudah aktif.
"""


def _run(repo: Path, *args: str, author: str = "Dika") -> None:
    subprocess.run(
        ["git", "-C", str(repo), "-c", f"user.name={author}", "-c", "user.email=dika@example.com",
         "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", "-c", "init.defaultBranch=main", *args],
        check=True,
        capture_output=True,
        env={**os.environ, "GIT_CONFIG_GLOBAL": "/dev/null", "GIT_CONFIG_SYSTEM": "/dev/null"},
    )  # fmt: skip


def _repo(root: Path, name: str, files: dict[str, str], *, author: str = "Dika", remote: str = "") -> Path:
    repo = root / name
    repo.mkdir(parents=True)
    _run(repo, "init", "-q")
    if remote:
        _run(repo, "remote", "add", "origin", remote)
    for rel, text in files.items():
        (repo / rel).parent.mkdir(parents=True, exist_ok=True)
        (repo / rel).write_text(text, encoding="utf-8")
    _run(repo, "add", "-A")
    _run(repo, "commit", "-q", "-m", "feat: versi pertama", author=author)
    return repo


def _scanner(root: Path) -> ProjectScanner:
    return ProjectScanner(
        [root], personal_accounts=["dika-akun"], author_names=["Dika"], work_markers=["PT Rajut"]
    )


def _everything(project: ProjectKnowledge) -> str:
    docs = (f"{d.doc_id}\n{d.title}\n{d.text}" for d in project.documents)
    return "\n".join([project.summary, *project.recent_commits, *docs])


# ---------- what is read ----------
def test_scan_reads_only_tracked_docs_and_never_secrets_data_or_backups(tmp_path: Path) -> None:
    outside = tmp_path / "luar.md"
    outside.write_text("# ISI-LUAR-REPO\n\n" + "isi di luar repo " * 20)
    repo = _repo(
        tmp_path / "root",
        "toko",
        {
            "README.md": README,
            ".gitignore": "*.lokal\n",
            "docs/arsitektur.md": "# Arsitektur\n\n" + "Worker menyimpan stok di D1 dan menyajikan laporan. " * 4,
            "config/credentials.json": '{"catatan": "BOCOR-KREDENSIAL"}',
            "docs/api-secret-notes.md": "# BOCOR-NAMA-FILE\n\n" + "catatan " * 40,
            "certs/server.key": "BOCOR-KUNCI",
            "data/pelanggan.md": "# BOCOR-DATA\n\n" + "nama pelanggan " * 20,
            "backup/lama.md": "# BOCOR-BACKUP\n\n" + "cadangan lama " * 20,
            ".claude/skills/x/README.md": "# BOCOR-SKILL\n\n" + "instruksi pihak lain " * 20,
            "package.json": '{"name": "toko-kita", "dependencies": {"react": "19", "hono": "4"}, '
            '"scripts": {"deploy": "wrangler deploy"}}',
        },
    )
    (repo / "docs/abaikan.md.lokal").write_text("# BOCOR-DIABAIKAN\n\n" + "draf " * 60)
    (repo / "docs/belum-dilacak.md").write_text("# BOCOR-BELUM-COMMIT\n\n" + "draf " * 60)
    (repo / "docs/tautan.md").symlink_to(outside)
    _run(repo, "add", "docs/tautan.md")
    _run(repo, "commit", "-q", "-m", "docs: tautan\n\nCatatan rapi.\n\nCo-Authored-By: Orang <orang@example.com>")

    scan = _scanner(tmp_path / "root").discover()
    assert [p.slug for p in scan.projects] == ["toko"]
    project = _scanner(tmp_path / "root").read(scan.projects[0])
    text = _everything(project)

    assert "BOCOR" not in text and "ISI-LUAR-REPO" not in text
    assert "example.com" not in text and "Co-Authored-By" not in text
    assert {d.doc_id for d in project.documents} >= {"overview", "README.md", "docs/arsitektur.md"}
    assert project.summary.startswith("Aplikasi kasir sederhana")
    assert {"React", "Hono"} <= set(project.stack)
    assert "Toko Kita" in project.aliases
    assert "npm run deploy: wrangler deploy" in text
    # The file list names what may be cited, under the same rules.
    assert project.files == ["README.md", "docs/arsitektur.md", "package.json"]


def test_catalogs_translations_and_foreign_skills_do_not_crowd_the_search(tmp_path: Path) -> None:
    design = "# Desain\n\n" + "\n\n".join(f"Keputusan {n}: alasan yang panjang dan penting." for n in range(2500))
    catalog = "# Indeks\n\n" + "\n".join(f"| [alat-{n}](skills/{n}.md) | keterangan alat |" for n in range(900))
    _repo(
        tmp_path / "root",
        "toko",
        {
            "README.md": README,
            "README.id.md": README,
            "README.zh-CN.md": README,
            "MEMORY.md": "# Data Rin\n\n" + "fakta pribadi " * 20,
            "docs/desain.md": design,
            "docs/indeks.md": catalog,
            "docs/i18n/README_ar.md": README,
            "skills/pihak-ketiga/alat.py": "def bukan_kodeku(): ...",
            "src/kasir.py": '"""Kasir."""\ndef bayar(): ...',
        },
    )
    scanner = _scanner(tmp_path / "root")
    project = scanner.read(scanner.discover().projects[0])
    docs = {d.doc_id: d.text for d in project.documents}
    assert {k for k in docs if k.endswith(".md")} == {"README.md", "docs/desain.md", "docs/indeks.md"}
    assert "Keputusan 2499" in docs["docs/desain.md"]
    assert len(docs["docs/indeks.md"]) < 7000 and "dipotong" in docs["docs/indeks.md"]
    text = _everything(project)
    assert "bayar()" in text and "bukan_kodeku" not in text


def test_code_map_says_how_things_are_called_without_uploading_code() -> None:
    python = '''"""Menghitung stok. Kalimat kedua tidak ikut."""
KONSTANTA = "nilai-tersembunyi"

def _dalam(rahasia=1): ...

def hitung(harga: int = 12345, *, jenis: Literal["bawaan-tersembunyi"] = "bawaan-tersembunyi", **sisa) -> "Hasil":
    return harga * 7

class Gudang(Dasar):
    lokasi: str = "alamat-tersembunyi"
    _kunci: str = "x"
    def tambah(self, n): return n * 7
    def _dalam(self): ...
'''
    doc, names = outline("stok.py", python)
    assert doc == "Menghitung stok."
    assert [detail for _, detail in names] == [
        "hitung(harga: int, *, jenis: Literal[…], **sisa) -> Hasil",
        "class Gudang {lokasi: str, tambah()}",
        "_dalam(rahasia)",
    ]
    line = map_line("src/stok.py", python)
    assert "tersembunyi" not in line and "12345" not in line and "* 7" not in line

    ts = """/** Rute API. */
export const ALAMAT = "nilai-tersembunyi";
export const Tombol = {
  PUKUL: 1 << 0, // komentar, tersembunyi
  TENDANG: hitung(1, 2),
  "kunci-tersembunyi": 3,
  BLOK: { dalam: 4 },
} as const;
export async function handle(req: Request, mode = "tersembunyi", { a = 42, b }: Opsi = {}, m = new Map<string, number>()): Promise<Row[]> {
  return 42;
}
export const kosong = (): Bingkai => ({ rahasia: 42 });
export const punya = (mask: number, bit: number): boolean => (mask & bit) !== 42;
export const kirim = async (jalur: 'a' | 'b') => { tersembunyi(); };
export interface Bingkai { seq: number; held?: number; isi: Array<Row | null>, jenis: 'tersembunyi' | 'x' // tersembunyi
  gerak(x: number): void }
export class Mesin { private rahasia = 42; nyala(x: number) { return 42; } }
export type Aksi = 'tersembunyi' | 'x';
interface Row { id: string }
function dalam(tersembunyi: number) {}
"""
    doc, names = outline("index.ts", ts)
    assert doc == "Rute API."
    assert [detail for _, detail in names] == [
        "ALAMAT",
        "Tombol {PUKUL, TENDANG, BLOK}",
        "handle(req: Request, mode, {a, b}: Opsi, m): Promise<Row[]>",
        "kosong(): Bingkai",
        "punya(mask: number, bit: number): boolean",
        "kirim(jalur: …)",
        "interface Bingkai {seq: number, held?: number, isi: Array<Row | null>, jenis: …, gerak()}",
        "class Mesin {nyala()}",
        "type Aksi",
        "interface Row",
        "dalam()",
    ]
    line = map_line("index.ts", ts)
    assert "tersembunyi" not in line and "42" not in line and "rahasia" not in line
    assert outline("rusak.py", "def (") == ("", [])
    for broken in ("export function f(a: {", "export const x = {", "export const y = (a", "export class Z", 'export const s = "', "export interface I { a:"):
        assert len(outline("rusak.ts", broken)[1]) == 1, broken

    kotlin = 'class Orb {\n  fun mulai(ctx: Context, nama: String = "tersembunyi"): Boolean {\n return 42 }\n  private fun rahasia(x: Int) {}\n}\n'
    assert [d for _, d in outline("Orb.kt", kotlin)[1]] == ["class Orb", "mulai(ctx: Context, nama: String): Boolean", "rahasia()"]


def test_one_file_always_fits_one_passage() -> None:
    many = "".join(f"export function fungsi{i}(satu: SebuahTipePanjang{i}, dua: TipeLain{i}): Hasil{i} {{}}\n" for i in range(60))
    line = map_line("src/besar.ts", many)
    assert len(line) < 1_300 and "lagi]" in line
    assert "fungsi0(satu: SebuahTipePanjang0" in line


def test_shared_test_tools_are_mapped_but_tests_are_not(tmp_path: Path) -> None:
    repo = _repo(tmp_path / "root", "alat-tes", {
        "README.md": README,
        "tests/helpers/index.ts": "export function buatWarung(nama: string): Warung { return rahasia; }\n",
        "tests/warung.test.ts": "export function ujiWarung() {}\n",
        "tests/conftest.py": "def warung_palsu(nama: str): ...\n",
        "tests/test_warung.py": "def test_uji(): ...\n",
    })
    assert repo.is_dir()
    scanner = _scanner(tmp_path / "root")
    [found] = scanner.discover().projects
    text = _everything(scanner.read(found))
    assert "buatWarung(nama: string): Warung" in text and "warung_palsu(nama: str)" in text
    assert "ujiWarung" not in text and "test_uji" not in text and "rahasia" not in text


def test_summary_skips_the_translation_links_of_a_readme() -> None:
    text = "# Klub\n\n[English](a.md) · [Bahasa Indonesia](b.md) · [简体中文](c.md) · [Español](d.md)\n\nMenjalankan model besar di kartu grafis kecil &amp; murah."
    assert _readme_intro(text) == ("Klub", "Menjalankan model besar di kartu grafis kecil & murah.")


def test_worktrees_forks_and_empty_repositories_are_left_out(tmp_path: Path) -> None:
    root = tmp_path / "root"
    mine = _repo(root, "punyaku", {"README.md": README}, remote="git@github.com:dika-akun/punyaku.git")
    _repo(root, "kantor", {"README.md": README}, remote="https://github.com/PT-Rajut/kantor.git")
    _repo(root, "lokal", {"README.md": README}, author="Agen Pembantu")
    # Local only, and under his own account, but about the company: still company material.
    _repo(root, "laporan", {"README.md": README + "\nData pesanan pt-rajut.\n"})
    _repo(root, "alat", {"README.md": README, "docs/a.md": "Untuk PT Rajut."}, remote="git@github.com:dika-akun/alat.git")
    _repo(root, "fork", {"README.md": README}, author="Orang Lain", remote="https://github.com/orang/fork.git")
    _repo(root, "z-backup-lama", {"README.md": README})
    (root / "kosong").mkdir()
    _run(root / "kosong", "init", "-q")
    (root / "tanpa-git" / "backend").mkdir(parents=True)
    (root / "tanpa-git" / "README.md").write_text(README)
    (root / "tanpa-git" / "backend" / "README.md").write_text(README)
    _run(mine, "worktree", "add", "-q", str(root / "punyaku-fitur"), "-b", "fitur")

    scan = _scanner(root).discover()
    assert {p.slug: p.scope for p in scan.projects} == {
        "punyaku": ProjectScope.PERSONAL,
        "kantor": ProjectScope.WORK,
        "lokal": ProjectScope.PERSONAL,
        "laporan": ProjectScope.WORK,
        "alat": ProjectScope.WORK,
    }
    assert {s.path.name for s in scan.skipped} == {"fork", "z-backup-lama", "kosong", "punyaku-fitur", "tanpa-git"}


def test_a_repository_that_names_the_company_is_not_uploaded_by_itself(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    root = tmp_path / "root"
    _repo(root, "pt-rajut-dashboard", {"README.md": README})
    _repo(root, "kasir", {"README.md": README, "package.json": '{"name": "kasir", "description": "Kasir PT Rajut"}'})
    _repo(root, "akun", {"README.md": README}, remote="git@github.com:dika-akun/pt-rajut-alat.git")
    _repo(root, "toko", {"README.md": README, "src/toko.py": 'TOKO = "PT Rajut"\n'})
    late = _repo(root, "warung", {"README.md": README})
    _run(late, "commit", "-q", "--allow-empty", "-m", "feat: laporan\n\nDiminta tim PT Rajut.")
    _repo(root, "impor", {"README.md": README, "sync_pt_rajut.py": "X = 1\n"})
    _repo(root, "kelas", {"README.md": README, "src/a.py": "class SyncPTRajutOrders: ...\n"})
    _repo(root, "bersih", {"README.md": README, "src/a.py": "# script rajut, dan opt rajutan, mode none\nclass ScriptRajut: ...\n"})

    found = {p.slug: (p.scope.value, p.work_hint) for p in _scanner(root).discover().projects}
    assert found == {
        "pt-rajut-dashboard": ("work", ""),
        "kasir": ("work", ""),
        "akun": ("work", ""),
        "toko": ("personal", "src/toko.py"),
        "warung": ("personal", "commit"),
        "impor": ("personal", "sync_pt_rajut.py"),
        "kelas": ("personal", "src/a.py"),
        "bersih": ("personal", ""),
    }

    for name, value in {
        "PROJECT_WORK_MARKERS": "PT Rajut",
        "PROJECT_PERSONAL_ACCOUNTS": "dika-akun",
        "PROJECT_AUTHOR_NAMES": "Dika",
        "DATA_DIR": str(tmp_path / "simpan"),
        "SQLITE_DB_PATH": str(tmp_path / "simpan" / "uji.db"),
    }.items():
        monkeypatch.setenv(name, value)
    assert embed_projects.main([str(root), "--dry-run"]) == 0
    out = capsys.readouterr().out
    assert "[DRY-RUN] bersih" in out and "[DRY-RUN] toko" not in out and "[DRY-RUN] warung" not in out
    assert "[SKIP] toko: names the company in src/toko.py" in out
    assert embed_projects.main([str(root), "--dry-run", "--only", "toko"]) == 0
    assert "[DRY-RUN] toko" in capsys.readouterr().out
    assert embed_projects.main([str(root), "--list"]) == 0
    assert "(names the company: commit)" in capsys.readouterr().out

    # Without the names nothing would be recognised as company material, so nothing is read at all.
    monkeypatch.setenv("PROJECT_WORK_MARKERS", " , ")
    for args in (["--list"], ["--dry-run"], ["--dry-run", "--only", "bersih"]):
        assert embed_projects.main([str(root), *args]) == 2
        said = capsys.readouterr()
        assert "PROJECT_WORK_MARKERS" in said.err and "bersih" not in said.out
    # "none" is an answer, not a name to look for.
    monkeypatch.setenv("PROJECT_WORK_MARKERS", "none")
    assert embed_projects.main([str(root), "--dry-run"]) == 0
    out = capsys.readouterr().out
    assert "[DRY-RUN] toko" in out and "[DRY-RUN] bersih" in out


def test_nothing_of_a_token_is_left_where_a_text_was_shortened(tmp_path: Path) -> None:
    # Made up, and placed so that each limit cuts right through it.
    token = "ghp" + "_" + "Zq9" * 12
    script = "x" * 130 + " " + token
    repo = _repo(tmp_path / "root", "toko", {
        "README.md": f"# Toko\n\n{'k' * 590}/{token} dan seterusnya\n",
        "package.json": '{"name": "toko", "scripts": {"deploy": "' + script + '"}}',
        "src/kunci.py": f'\"\"\"Modul{"k" * 160}/{token} untuk apa saja.\"\"\"\n\ndef jalan(): ...\n',
        "docs/panjang.md": "isi " * (_MAX_DOC_CHARS // 4 - 3) + token + " akhir" * 20,
    })
    for n in range(3):
        _run(repo, "commit", "-q", "--allow-empty", "-m", f"feat: rilis {n}\n\n{'k' * 250}/{token}")
    scanner = _scanner(tmp_path / "root")
    text = _everything(scanner.read(scanner.discover().projects[0]))
    assert "riwayat pengerjaan" in text and "dipotong" in text
    assert "Zq9" not in text


def test_literals_inside_a_type_are_left_out_of_the_code_map() -> None:
    source = "def simpan(a: Annotated[int, 987654, b'BOCOR', 'BOCOR'], b: Callable[..., None], c: 'Hasil | None') -> Literal[True]: ..."
    [(_, detail)] = outline("a.py", source)[1]
    assert detail == "simpan(a: Annotated[int, …, …, …], b: Callable[..., None], c: Hasil | None) -> Literal[…]"


def test_repo_name_never_carries_the_login_part_of_a_url() -> None:
    assert _public_repo_name("https://siapa-saja@github.com/dika/toko.git") == "github.com/dika/toko"
    assert _public_repo_name("git@github.com:dika/toko.git") == "github.com/dika/toko"
    assert _public_repo_name("/Users/dika/toko") == ""


# ---------- cutting ----------
def test_document_chunks_keep_every_line_and_say_where_they_come_from() -> None:
    sections = [
        f"## Bagian {i}\n\n" + "\n".join(f"baris {i}-{j} " + "kata " * 12 for j in range(20)) for i in range(6)
    ]
    code = "```bash\n# bukan judul\n\n" + "\n".join(f"perintah-{n}" for n in range(10)) + "\n```"
    text = "# Panduan\n\nPembuka.\n\n" + "\n\n".join(sections) + "\n\n## Kode\n\n" + code
    passages = split_document(text, target_chars=900)
    joined = "\n".join(passages)
    for line in filter(str.strip, text.splitlines()):
        assert line.strip() in joined
    assert all(p.startswith("[Panduan") for p in passages)
    assert any("[Panduan > Bagian 3]" in p for p in passages)
    assert sum("bukan judul" in p and "perintah-9" in p for p in passages) == 1
    # A heading travels with the text under it.
    assert not any(p.rstrip().splitlines()[-1].startswith("#") for p in passages)
    assert max(map(len, passages)) < 1200


def test_long_line_without_breaks_is_split_not_dropped() -> None:
    passages = split_document("x" * 5000, target_chars=900)
    assert sum(p.count("x") for p in passages) == 5000


# ---------- redaction ----------
def test_document_redaction_is_stricter_and_leaves_the_chat_rules_alone() -> None:
    # Made-up values, assembled here so that no file holds anything shaped like a credential.
    fake = {
        "shopify": "shpat_" + "0a1b2c3d" * 4,
        "slack": "https://hooks.slack.com/" + "services/T000/B000/abc123",
        "oauth": "GOCSPX" + "-a1B2c3D4e5F6g7H8",
        "assign": "CONTOH_ACCESS_KEY" + "=" + "q7w8e9r0t1y2",
        "quoted": "client_secret" + ": '" + "z9x8c7v6b5" + "'",
    }
    cleaned = sanitize_document("\n".join(fake.values()))
    for value in ("0a1b2c3d", "abc123", "a1B2c3D4", "q7w8e9r0t1y2", "z9x8c7v6b5"):
        assert value not in cleaned
    assert "CONTOH_ACCESS_KEY=" in cleaned
    # Explanations stay readable.
    keep = "CONTOH_ACCESS_KEY=isi-sendiri\nkeys: 3 buah\ntoken = process.env.TOKEN1\nmax_tokens: 2048"
    assert sanitize_document(keep) == keep
    # Changing the chat rules would re-embed every stored chat.
    assert sanitize_secrets(fake["assign"]) == fake["assign"]


class _BgeName:
    model_name = "BAAI/bge-m3"


def test_chat_fingerprint_is_unchanged() -> None:
    chat = NormalizedConversation(
        source_ai=AISource.CHATGPT,
        external_id="a",
        title="Skripsi",
        messages=[NormalizedMessage(role="user", content="halo"), NormalizedMessage(role="assistant", content="hai")],
    )
    uc = KnowledgeEmbeddingUseCase(None, _BgeName(), None)  # type: ignore[arg-type]
    # Pinned: a different value here means the next run re-embeds about 2,000 stored chats.
    assert uc._fingerprint(chat) == "cf0764978381cbbaf7d1166446d42e2a885e92faabfa49bb8e454f00b28da44f"


# ---------- the graph ----------
class FakeProjectGraph(ProjectGraphRepository):
    """Same storage as the chat fake, because project documents are conversations too."""

    def __init__(self, chats: FakeKnowledgeGraphRepository) -> None:
        self.chats = chats
        self.projects: dict[str, ProjectKnowledge] = {}
        self.linked: list[str] = []

    async def initialize(self) -> None: ...

    def _stored(self, slug: str) -> list[str]:
        return [k for k in self.chats.conversations if k.startswith(f"project:{slug}/")]

    async def upsert_project(self, project: ProjectKnowledge) -> list[str]:
        self.projects[project.slug] = project
        have = {c["conv_key"] for c in self.chats.chunks.values()}
        return [d.doc_id for d in project.documents if f"project:{project.slug}/{d.doc_id}" not in have]

    async def prune_documents(self, slug: str, keep_doc_ids: list[str]) -> list[str]:
        keep = {f"project:{slug}/{d}" for d in keep_doc_ids}
        gone = [k for k in self._stored(slug) if k not in keep]
        for key in gone:
            del self.chats.conversations[key]
            self.chats.chunks = {c: v for c, v in self.chats.chunks.items() if v["conv_key"] != key}
        return [k.removeprefix(f"project:{slug}/") for k in gone]

    async def remove_project(self, slug: str) -> int:
        self.projects.pop(slug, None)
        return len(await self.prune_documents(slug, []))

    async def link_documents(self, slug: str, *, min_similarity: float, top_k: int) -> int:
        self.linked.append(slug)
        return 0

    async def list_projects(self) -> list[dict[str, Any]]:
        return [{"slug": s} for s in self.projects]

    async def search_passages(
        self, query_embedding: list[float], *, project: str | None = None, limit: int = 8
    ) -> list[ProjectPassageHit]:
        rows = [
            (cosine_similarity(query_embedding, c["embedding"]), c)
            for c in self.chats.chunks.values()
            if c["conv_key"].startswith(f"project:{project or ''}")
        ]
        rows.sort(key=lambda r: r[0], reverse=True)
        return [ProjectPassageHit(project or "", c["conv_key"], "", c["title"], c["text"], s) for s, c in rows[:limit]]


def _project(**docs: str) -> ProjectKnowledge:
    return ProjectKnowledge(
        slug="toko",
        name="toko",
        path="~/toko",
        scope=ProjectScope.PERSONAL,
        documents=[
            ProjectDocument(doc_id=k, kind=ProjectDocKind.DOC, title=f"toko: {k}", text=v) for k, v in docs.items()
        ],
    )


STOCK = "Stok disimpan di tabel persediaan dan dihitung ulang setiap malam oleh tugas terjadwal."
DEPLOY = "Deploy memakai wrangler, dijalankan setelah migrasi basis data selesai diterapkan."


@pytest.mark.asyncio
async def test_sync_is_idempotent_prunes_and_heals_itself(tmp_path: Path) -> None:
    db = AsyncSQLiteDatabase(tmp_path / "x.db")
    await db.connect()
    try:
        chats = FakeKnowledgeGraphRepository()
        graph = FakeProjectGraph(chats)
        embedder = HashingEmbedder()
        embedding = KnowledgeEmbeddingUseCase(chats, embedder, SQLiteIngestionCheckpointRepository(db))
        uc = ProjectKnowledgeUseCase(embedding, embedder, graph)

        first = await uc.sync(_project(stok=STOCK, deploy=DEPLOY))
        assert (first.documents, first.passages, first.unchanged, first.errors) == (2, 2, 0, [])
        again = await uc.sync(_project(stok=STOCK, deploy=DEPLOY))
        assert (again.passages, again.unchanged, again.removed) == (0, 2, 0)

        changed = await uc.sync(_project(stok=STOCK + " Ditambah catatan retur."))
        assert (changed.passages, changed.removed) == (1, 1)
        assert set(chats.conversations) == {"project:toko/stok"}

        hits = await uc.search("tabel persediaan stok", project="toko")
        assert "persediaan" in hits[0].text

        assert await uc.forget("toko") == 1
        assert not chats.chunks and not graph.projects
        # The checkpoint still says "embedded"; the passages must come back all the same.
        back = await uc.sync(_project(stok=STOCK + " Ditambah catatan retur."))
        assert (back.passages, back.errors) == (1, [])
        assert set(chats.conversations) == {"project:toko/stok"}
    finally:
        await db.close()


@pytest.mark.asyncio
async def test_sync_redacts_before_storing(tmp_path: Path) -> None:
    db = AsyncSQLiteDatabase(tmp_path / "x.db")
    await db.connect()
    try:
        chats = FakeKnowledgeGraphRepository()
        embedder = HashingEmbedder()
        embedding = KnowledgeEmbeddingUseCase(chats, embedder, SQLiteIngestionCheckpointRepository(db))
        made_up = "shpat_" + "0a1b2c3d" * 4
        project = _project(setup=f"Pasang nilai ini di pengaturan toko: {made_up} lalu mulai ulang aplikasinya.")
        project.recent_commits = [f"2026-12-01 pakai {made_up}"]
        graph = FakeProjectGraph(chats)
        await ProjectKnowledgeUseCase(embedding, embedder, graph).sync(project)
        assert made_up not in str(chats.chunks) and made_up not in str(graph.projects["toko"].recent_commits)
        assert "[REDACTED_SECRET]" in str(chats.chunks)
    finally:
        await db.close()


def test_dry_run_needs_no_model_or_network_and_dumps_what_would_go(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    root = tmp_path / "root"
    _repo(root, "punyaku", {"README.md": README})
    _repo(root, "kantor", {"README.md": README}, remote="https://github.com/PT-Rajut/kantor.git")
    monkeypatch.setenv("DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("SQLITE_DB_PATH", str(tmp_path / "data" / "x.db"))
    monkeypatch.setenv("PROJECT_WORK_MARKERS", "none")

    def refuse(*_: object, **__: object) -> None:
        raise AssertionError("a dry run must not touch AuraDB or the model")

    monkeypatch.setattr(embed_projects, "Neo4jAuraKnowledgeGraphRepository", type("Refuse", (), {"__init__": refuse}))
    monkeypatch.setattr(embed_projects.SentenceTransformerEmbedder, "embed_documents", refuse)

    dump = tmp_path / "dump"
    assert embed_projects.main([str(root), "--dry-run", "--dump", str(dump)]) == 0
    out = capsys.readouterr().out
    assert "[DRY-RUN] punyaku" in out and "kantor" not in out
    dumped = "\n".join(f.read_text() for f in dump.rglob("*.txt"))
    assert "Aplikasi kasir sederhana" in dumped

    assert embed_projects.main([str(root), "--list"]) == 0
    listing = capsys.readouterr().out
    assert "kantor" in listing and "work" in listing
    assert embed_projects.main([str(root), "--dry-run", "--only", "kantor"]) == 2
