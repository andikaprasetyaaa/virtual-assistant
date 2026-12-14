"""Tests for Telegram BotFather security allowlist & Local VoxCPM2 48kHz Indonesian Voice."""

from __future__ import annotations

from pathlib import Path

from rin_assistant.config import Settings
from rin_assistant.domain.entities.avatar import AvatarEmotion
from rin_assistant.infrastructure.voice.voxcpm2_engine import (
    VOXCPM2_VOICE_PROFILES,
    clean_indonesian_speech_text,
    float32_to_wav_bytes,
    split_speech_segments,
)
from rin_assistant.interfaces.container import AppContainer


def test_telegram_allowlist_and_voxcpm2_indonesian_voice(tmp_path: Path) -> None:
    settings = Settings(
        google_api_key="",
        telegram_bot_token="",
        telegram_allowed_chat_ids="111222333, 444555666",
        voice_engine="voxcpm2",
        voxcpm2_voice="haerin_soft",
        data_dir=str(tmp_path / "data"),
        sqlite_db_path=str(tmp_path / "data" / "tg.db"),
        langgraph_checkpoint_db=str(tmp_path / "data" / "tg_ckpt.db"),
        knowledge_dir=str(tmp_path / "knowledge"),
    )

    assert settings.allowed_telegram_chat_ids == {111222333, 444555666}

    container = AppContainer(settings=settings)
    assert container.voxcpm2_voice.default_voice == "haerin_soft"
    assert "haerin_soft" in VOXCPM2_VOICE_PROFILES
    assert "haerin_cheerful" in VOXCPM2_VOICE_PROFILES

    instruct = container.voxcpm2_voice.build_instruct("haerin_soft", AvatarEmotion.HAPPY)
    assert "Indonesian" in instruct and "happy" in instruct.lower()

    assert container.telegram_bot._is_authorized(111222333) is True  # noqa: SLF001
    assert container.telegram_bot._is_authorized(999999999) is False  # noqa: SLF001

    cleaned = clean_indonesian_speech_text(
        "[face:happy][anim:nod] **Hai!** Cek RIN-001 di https://example.com ya."
    )
    assert cleaned == "Hai! Cek tiket rin 001 di tautan ya."
    assert len(split_speech_segments("Kalimat satu. " * 30, max_chars=120)) >= 3

    wav = float32_to_wav_bytes([0.0, 0.25, -0.25, 0.0] * 40, sample_rate=48000)
    assert wav[:4] == b"RIFF"
    assert wav[8:12] == b"WAVE"
