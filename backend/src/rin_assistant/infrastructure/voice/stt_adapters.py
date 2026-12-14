"""Natural Speech-to-Text (STT) Adapters: Gemini Multimodal Audio, Groq Whisper, OpenAI Whisper."""

from __future__ import annotations

import logging

import httpx
from google import genai
from google.genai import types

from rin_assistant.config import Settings
from rin_assistant.domain.ports.voice import STTPort, TranscriptionResult

logger = logging.getLogger(__name__)


class GeminiAudioSTTAdapter(STTPort):
    """Transcribes Web & Telegram voice audio directly via Gemini multimodal input."""

    def __init__(self, settings: Settings) -> None:
        self._settings = settings

    @property
    def provider_name(self) -> str:
        return "gemini"

    async def transcribe(
        self,
        audio_bytes: bytes,
        *,
        mime_type: str = "audio/webm",
        language: str = "id",
    ) -> TranscriptionResult:
        if not self._settings.has_gemini_key or not audio_bytes:
            return TranscriptionResult(text="", provider="gemini", language=language)
        client = genai.Client(api_key=self._settings.google_api_key)
        prompt = (
            "Transkripsikan rekaman suara berikut secara akurat dan natural apa adanya "
            "(bahasa Indonesia atau Inggris). Kembalikan HANYA teks transkrip tanpa komentar tambahan."
        )
        resp = await client.aio.models.generate_content(
            model=self._settings.adk_model,
            contents=[
                prompt,
                types.Part.from_bytes(data=audio_bytes, mime_type=mime_type),
            ],
        )
        return TranscriptionResult(
            text=(resp.text or "").strip(),
            provider="gemini",
            language=language,
        )


class GroqWhisperSTTAdapter(STTPort):
    """Ultra-fast transcription using Groq's `whisper-large-v3-turbo`."""

    def __init__(self, settings: Settings) -> None:
        self._settings = settings

    @property
    def provider_name(self) -> str:
        return "groq"

    async def transcribe(
        self,
        audio_bytes: bytes,
        *,
        mime_type: str = "audio/webm",
        language: str = "id",
    ) -> TranscriptionResult:
        api_key = self._settings.groq_api_key.strip()
        if not api_key or not audio_bytes:
            return TranscriptionResult(text="", provider="groq", language=language)
        ext = "ogg" if "ogg" in mime_type else ("mp3" if "mpeg" in mime_type else "webm")
        files = {"file": (f"voice.{ext}", audio_bytes, mime_type)}
        data = {"model": "whisper-large-v3-turbo", "language": language}
        async with httpx.AsyncClient(timeout=30.0) as client:
            resp = await client.post(
                "https://api.groq.com/openai/v1/audio/transcriptions",
                headers={"Authorization": f"Bearer {api_key}"},
                files=files,
                data=data,
            )
            resp.raise_for_status()
            return TranscriptionResult(
                text=str(resp.json().get("text", "")).strip(),
                provider="groq",
                language=language,
            )


class OpenAIWhisperSTTAdapter(STTPort):
    """OpenAI Whisper transcription adapter."""

    def __init__(self, settings: Settings) -> None:
        self._settings = settings

    @property
    def provider_name(self) -> str:
        return "openai"

    async def transcribe(
        self,
        audio_bytes: bytes,
        *,
        mime_type: str = "audio/webm",
        language: str = "id",
    ) -> TranscriptionResult:
        api_key = self._settings.openai_api_key.strip()
        if not api_key or not audio_bytes:
            return TranscriptionResult(text="", provider="openai", language=language)
        ext = "ogg" if "ogg" in mime_type else ("mp3" if "mpeg" in mime_type else "webm")
        files = {"file": (f"voice.{ext}", audio_bytes, mime_type)}
        data = {"model": "whisper-1", "language": language}
        async with httpx.AsyncClient(timeout=30.0) as client:
            resp = await client.post(
                "https://api.openai.com/v1/audio/transcriptions",
                headers={"Authorization": f"Bearer {api_key}"},
                files=files,
                data=data,
            )
            resp.raise_for_status()
            return TranscriptionResult(
                text=str(resp.json().get("text", "")).strip(),
                provider="openai",
                language=language,
            )
