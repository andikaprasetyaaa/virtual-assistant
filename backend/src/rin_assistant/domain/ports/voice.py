"""Natural Voice Synthesis (TTS) and Speech Recognition (STT) Ports."""

from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass

from rin_assistant.domain.entities.avatar import AvatarEmotion


@dataclass(slots=True)
class AudioSynthesisResult:
    audio_bytes: bytes
    mime_type: str  # e.g. "audio/mpeg"
    provider: str
    voice_id: str


@dataclass(slots=True)
class TranscriptionResult:
    text: str
    provider: str
    language: str = "id"


class TTSPort(ABC):
    @property
    @abstractmethod
    def provider_name(self) -> str: ...

    @abstractmethod
    async def synthesize(
        self,
        text: str,
        *,
        emotion: AvatarEmotion = AvatarEmotion.NEUTRAL,
        voice_override: str | None = None,
    ) -> AudioSynthesisResult | None: ...


class STTPort(ABC):
    @property
    @abstractmethod
    def provider_name(self) -> str: ...

    @abstractmethod
    async def transcribe(
        self,
        audio_bytes: bytes,
        *,
        mime_type: str = "audio/webm",
        language: str = "id",
    ) -> TranscriptionResult: ...
