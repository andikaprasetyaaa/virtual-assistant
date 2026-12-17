"""Tests for semantic memory: Gemini Takeout HTML + ChatGPT memory parsers, chunker, embedding use case."""

from __future__ import annotations

import hashlib
import json
import math
import re
from datetime import UTC, datetime
from pathlib import Path

import pytest

from rin_assistant.application.use_cases.knowledge_embedding import (
    CHECKPOINT_PREFIX,
    KnowledgeEmbeddingUseCase,
)
from rin_assistant.domain.entities.knowledge_graph import (
    AISource,
    NormalizedConversation,
    NormalizedMessage,
)
from rin_assistant.domain.ports.knowledge_graph import TextEmbedderPort
from rin_assistant.domain.services.knowledge_chunker import chunk_conversation, embedding_input
from rin_assistant.domain.services.secret_sanitizer import sanitize_secrets
from rin_assistant.domain.services.vector_math import cosine_similarity, mean_unit_vector
from rin_assistant.infrastructure.graph.parsers import parse_export_bytes
from rin_assistant.infrastructure.persistence.database import AsyncSQLiteDatabase
from rin_assistant.infrastructure.persistence.sqlite_repositories import (
    SQLiteIngestionCheckpointRepository,
)
from test_knowledge_graph import FakeKnowledgeGraphRepository


def _activity_cell(product: str, body: str, link: str | None) -> str:
    detail = (
        f'<b>Detail:</b><br>&emsp;{link}: <a href="{link}">{link}</a><br>' if link else ""
    )
    return (
        '<div class="outer-cell mdl-cell mdl-cell--12-col mdl-shadow--2dp"><div class="mdl-grid">'
        f'<div class="header-cell mdl-cell mdl-cell--12-col"><p class="mdl-typography--title">{product}<br></p></div>'
        f'<div class="content-cell mdl-cell mdl-cell--6-col mdl-typography--body-1">{body}</div>'
        '<div class="content-cell mdl-cell mdl-cell--6-col mdl-typography--body-1 mdl-typography--text-right"></div>'
        f'<div class="content-cell mdl-cell mdl-cell--12-col mdl-typography--caption"><b>Produk:</b><br>&emsp;{product}<br>{detail}</div>'
        "</div></div>"
    )


def _takeout_html(*cells: str) -> bytes:
    return ("<html><head><style>.x{}</style></head><body><div class=\"mdl-grid\">" + "".join(cells) + "</div></body></html>").encode()


def test_gemini_takeout_html_groups_turns_by_chat_link() -> None:
    link = "https://gemini.google.com/app/abc123"
    html_bytes = _takeout_html(
        # Newest first, like Takeout.
        _activity_cell(
            "Aplikasi Gemini",
            "Meminta\xa0lalu bagaimana evaluasinya?<br>16 Des 2026, 09.58.15 WITA<br><p>Pakai <strong>ROUGE-1</strong> dan:</p><ul><li>ROUGE-L</li></ul>",
            link,
        ),
        _activity_cell("Aplikasi Gemini", "Menghapus masukan sebelumnya.<br>16 Des 2026, 09.50.00 WITA<br>", None),
        _activity_cell("Aplikasi Gemini", "Membuat Gemini Canvas berjudul\xa0Draf<br><br>16 Des 2026, 09.45.00 WITA<br>", None),
        _activity_cell(
            "Aplikasi Gemini",
            "Meminta\xa0- ok<br>jelaskan textual entailment untuk ringkasan berita<br>16 Des 2026, 09.40.09 WITA<br><p>Textual entailment menilai apakah premis mendukung hipotesis.</p>",
            link,
        ),
        _activity_cell("YouTube", "Menonton video<br>16 Des 2026, 08.00.00 WITA<br>", None),
    )
    convs = parse_export_bytes("AktivitasSaya.html", html_bytes)
    assert len(convs) == 1
    conv = convs[0]
    assert conv.source_ai == AISource.GEMINI
    assert conv.external_id == "abc123"
    # Title skips the throwaway "- ok" line of the opening prompt.
    assert conv.title == "jelaskan textual entailment untuk ringkasan berita"
    assert [m.role for m in conv.messages] == ["user", "assistant", "user", "assistant"]
    assert conv.messages[0].content.startswith("- ok\njelaskan textual entailment")
    assert conv.messages[3].content == "Pakai ROUGE-1 dan:\n\n- ROUGE-L"
    # 09.40.09 WITA is UTC+8.
    assert conv.created_at == datetime(2026, 12, 16, 1, 40, 9, tzinfo=UTC)
    assert conv.updated_at == datetime(2026, 12, 16, 1, 58, 15, tzinfo=UTC)


def test_gemini_takeout_html_english_locale_and_non_gemini_pages() -> None:
    html_bytes = _takeout_html(
        _activity_cell(
            "Gemini Apps",
            "Prompted What is Neo4j?<br>Dec 16, 2026, 9:58:15 PM WITA<br><p>A graph database.</p>",
            "https://gemini.google.com/app/en1",
        )
    )
    convs = parse_export_bytes("MyActivity.html", html_bytes)
    assert len(convs) == 1
    assert convs[0].created_at == datetime(2026, 12, 16, 13, 58, 15, tzinfo=UTC)
    assert convs[0].messages[1].content == "A graph database."

    youtube_only = _takeout_html(_activity_cell("YouTube", "Menonton video<br>16 Des 2026, 08.00.00 WITA<br>", None))
    assert parse_export_bytes("AktivitasSaya.html", youtube_only) == []
    assert parse_export_bytes("index.html", b"<html><body>ChatGPT export viewer</body></html>") == []


def test_chatgpt_memory_summaries_become_a_single_document() -> None:
    payload = json.dumps([{"6aa6": json.dumps({"memory": "Andika built an IndoBERT entailment summarizer."})}])
    convs = parse_export_bytes("conversation_summaries.json", payload.encode())
    assert len(convs) == 1
    assert convs[0].external_id == "memory:6aa6"
    assert convs[0].metadata["single_doc"] is True
    assert "IndoBERT" in convs[0].messages[0].content


def test_chunker_packs_messages_and_truncates_pasted_dumps() -> None:
    conv = NormalizedConversation(
        source_ai=AISource.CHATGPT,
        external_id="c1",
        title="Skripsi",
        messages=[
            NormalizedMessage(role="user", content="Tolong ringkas dataset ini: " + "berita " * 2000),
            NormalizedMessage(role="assistant", content="Ini ringkasannya."),
            NormalizedMessage(role="user", content="Terima kasih, lanjut ke evaluasi ROUGE."),
            NormalizedMessage(role="assistant", content="Kita pakai ROUGE-1, ROUGE-2 dan ROUGE-L."),
        ],
    )
    chunks = chunk_conversation(conv, max_message_chars=300, target_chars=500)
    assert [c.index for c in chunks] == list(range(len(chunks)))
    first = chunks[0].text
    assert first.startswith("Andika: Tolong ringkas dataset ini:")
    assert "karakter dipotong]" in first
    assert len(first) < 500
    joined = "\n".join(c.text for c in chunks)
    assert "ChatGPT: Kita pakai ROUGE-1" in joined
    assert all(len(c.text) <= 500 for c in chunks)
    assert embedding_input("Skripsi", "x").startswith("Judul: Skripsi")


def test_sanitizer_redacts_extra_token_formats() -> None:
    text = (
        "groq gsk_" + "a" * 30 + " hf hf_" + "b" * 34 + " bot 123456789:AA" + "c" * 33
    )
    out = sanitize_secrets(text)
    assert "gsk_" not in out and "hf_" not in out and ":AA" not in out
    assert out.count("[REDACTED_SECRET]") == 3


class HashingEmbedder(TextEmbedderPort):
    """Deterministic bag-of-words vectors: texts sharing words get similar vectors."""

    def __init__(self) -> None:
        self.calls = 0

    @property
    def model_name(self) -> str:
        return "test/hashing"

    @property
    def dimension(self) -> int:
        return 64

    def _vec(self, text: str) -> list[float]:
        v = [0.0] * 64
        for word in re.findall(r"\w+", text.lower()):
            v[int(hashlib.md5(word.encode()).hexdigest(), 16) % 64] += 1.0
        norm = math.sqrt(sum(x * x for x in v)) or 1.0
        return [x / norm for x in v]

    def embed_documents(self, texts: list[str]) -> list[list[float]]:
        self.calls += 1
        return [self._vec(t) for t in texts]

    def embed_query(self, text: str) -> list[float]:
        return self._vec(text)


def _conv(ext_id: str, title: str, user: str, assistant: str, source: AISource = AISource.CHATGPT) -> NormalizedConversation:
    return NormalizedConversation(
        source_ai=source,
        external_id=ext_id,
        title=title,
        messages=[
            NormalizedMessage(role="user", content=user),
            NormalizedMessage(role="assistant", content=assistant),
        ],
    )


async def test_embedding_use_case_stores_searches_and_resumes(tmp_path: Path) -> None:
    db = AsyncSQLiteDatabase(tmp_path / "emb.db")
    await db.connect()
    try:
        checkpoints = SQLiteIngestionCheckpointRepository(db)
        repo = FakeKnowledgeGraphRepository(enabled=True)
        embedder = HashingEmbedder()
        uc = KnowledgeEmbeddingUseCase(repo, embedder, checkpoints, chunks_per_batch=2)
        convs = [
            _conv("a", "Skripsi entailment", "bagaimana textual entailment untuk ringkasan berita indonesia",
                  "gunakan IndoBERT untuk NLI dan TextRank untuk ekstraksi kalimat"),
            _conv("b", "Resep", "resep nasi goreng kecap", "pakai bawang putih kecap manis telur dan nasi dingin",
                  AISource.GEMINI),
            _conv("c", "Kunci", "my key is sk-proj-" + "x" * 30 + " please store it", "noted, stored safely"),
            _conv("t", "Hi", "hi", "hello"),
        ]

        dry = await uc.embed_conversations(convs, dry_run=True)
        assert dry.embedded_conversations == 3 and dry.skipped_trivial == 1
        assert repo.chunks == {} and embedder.calls == 0

        report = await uc.embed_conversations(convs)
        assert report.embedded_conversations == 3
        assert report.chunks_written == 3
        assert report.failed_conversations == 0
        assert embedder.calls == 2  # batches of 2 chunks
        assert all(c["model"] == "test/hashing" for c in repo.chunks.values())
        # Secrets are redacted before anything is embedded or stored.
        assert "sk-proj-" not in repo.chunks["chatgpt:c#0"]["text"]

        hits = await uc.search("textual entailment berita")
        assert hits[0].conv_key == "chatgpt:a"
        gemini_only = await uc.search("nasi goreng", source_ai="gemini")
        assert [h.conv_key for h in gemini_only] == ["gemini:b"]

        again = await uc.embed_conversations(convs)
        assert again.skipped_duplicates == 3 and again.embedded_conversations == 0

        changed = list(convs)
        changed[1] = _conv(
            "b", "Resep", "resep nasi goreng kecap yang pedas", "tambahkan cabai rawit dan sedikit terasi", AISource.GEMINI
        )
        third = await uc.embed_conversations(changed)
        assert third.embedded_conversations == 1 and third.skipped_duplicates == 2
        assert "cabai" in repo.chunks["gemini:b#0"]["text"]

        listed = await checkpoints.list_ingested(source_ai=CHECKPOINT_PREFIX + "chatgpt")
        assert {row["external_id"] for row in listed} == {"a", "c"}
    finally:
        await db.close()


def test_mean_unit_vector_and_cosine() -> None:
    assert mean_unit_vector([[1.0, 0.0], [0.0, 1.0]]) == pytest.approx([math.sqrt(0.5), math.sqrt(0.5)])
    assert mean_unit_vector([]) == []
    with pytest.raises(ValueError):
        mean_unit_vector([[1.0, 0.0], [1.0]])
    assert cosine_similarity([1.0, 0.0], [0.0, 2.0]) == 0.0
    assert cosine_similarity([1.0, 1.0], [2.0, 2.0]) == pytest.approx(1.0)


async def test_similar_chats_are_linked_across_ais(tmp_path: Path) -> None:
    db = AsyncSQLiteDatabase(tmp_path / "link.db")
    await db.connect()
    try:
        repo = FakeKnowledgeGraphRepository(enabled=True)
        uc = KnowledgeEmbeddingUseCase(repo, HashingEmbedder(), SQLiteIngestionCheckpointRepository(db))
        await uc.embed_conversations(
            [
                _conv("a", "Skripsi entailment", "bagaimana textual entailment untuk ringkasan berita indonesia",
                      "gunakan IndoBERT untuk NLI dan TextRank untuk ekstraksi kalimat ringkasan"),
                _conv("g1", "Entailment ringkasan", "textual entailment ringkasan berita indonesia pakai IndoBERT",
                      "IndoBERT NLI untuk entailment, TextRank untuk ekstraksi kalimat ringkasan berita",
                      AISource.GEMINI),
                _conv("b", "Resep", "resep nasi goreng kecap", "pakai bawang putih kecap manis telur dan nasi dingin",
                      AISource.GEMINI),
            ]
        )
        assert all(c["embedding"] for c in repo.conversations.values())
        # A chat embedded before conversation vectors existed gets one from its chunks.
        del repo.conversations["gemini:b"]["embedding"]

        report = await uc.link_similar_conversations(min_similarity=0.6, top_k=2)
        assert report.vectors_backfilled == 1
        assert set(repo.links) == {("chatgpt:a", "gemini:g1")}
        assert repo.links[("chatgpt:a", "gemini:g1")] > 0.8
        assert (report.conversations_linked, report.links_written) == (2, 1)
        assert (await repo.get_stats()).similar_link_count == 1

        # Rebuilt, not accumulated: a stricter threshold drops the link.
        strict = await uc.link_similar_conversations(min_similarity=0.99, top_k=2)
        assert strict.links_written == 0 and repo.links == {}

        disabled = KnowledgeEmbeddingUseCase(
            FakeKnowledgeGraphRepository(enabled=False), HashingEmbedder(), SQLiteIngestionCheckpointRepository(db)
        )
        assert (await disabled.link_similar_conversations()).links_written == 0
    finally:
        await db.close()


async def test_links_touching_a_rin_note_use_the_note_threshold(tmp_path: Path) -> None:
    db = AsyncSQLiteDatabase(tmp_path / "notes.db")
    await db.connect()
    try:
        repo = FakeKnowledgeGraphRepository(enabled=True)
        uc = KnowledgeEmbeddingUseCase(repo, HashingEmbedder(), SQLiteIngestionCheckpointRepository(db))
        side = math.sqrt(1 - 0.75**2)
        repo.conversations = {
            "chatgpt:a": {"source_ai": "chatgpt", "title": "a", "embedding": [1.0, 0.0, 0.0]},
            "chatgpt:b": {"source_ai": "chatgpt", "title": "b", "embedding": [0.75, 0.0, side]},
            "rin:knowledge-n": {"source_ai": "rin", "title": "n", "embedding": [0.75, side, 0.0]},
        }
        # Two chats at 0.75 stay apart; a note at 0.75 to a chat is linked.
        report = await uc.link_similar_conversations(min_similarity=0.85, top_k=5, note_min_similarity=0.70)
        assert set(repo.links) == {("chatgpt:a", "rin:knowledge-n")}
        assert report.links_written == 1
    finally:
        await db.close()
