"""Local Liquid AI LFM3-Audio-2B (MLX Apple Silicon) Speech Engine.

Replaces all cloud TTS / Gemini voice pipelines with **LiquidAI/LFM3-Audio-2B-MLX-8bit**
running natively on Apple Silicon GPU via `mlx-vlm`:
  - 24 kHz natural expressive speech generation (7x+ real-time on Apple Silicon)
  - Curated cute Asian female voice profiles (Korean, Japanese, Chinese, English)
  - Local 16 kHz Speech Recognition (ASR) for browser mic PCM16 and Telegram voice notes
  - Thread-safe Metal GPU serialization via a dedicated asyncio.Lock
"""

from __future__ import annotations

import asyncio
import io
import logging
import re
import tempfile
import wave
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from rin_assistant.config import Settings
from rin_assistant.domain.entities.avatar import AvatarEmotion
from rin_assistant.domain.ports.voice import AudioSynthesisResult, STTPort, TranscriptionResult

logger = logging.getLogger(__name__)


@dataclass(frozen=True, slots=True)
class LFM3VoiceProfile:
    id: str
    label: str
    locale: str
    base_descriptor: str
    style: str


LFM3_VOICE_PROFILES: dict[str, LFM3VoiceProfile] = {
    "rin_korean_cute": LFM3VoiceProfile(
        id="rin_korean_cute",
        label="Rin Korean Cute (LFM3 Audio · Soft Asian Idol · Recommended)",
        locale="Korean",
        base_descriptor="a soft, cute young female voice",
        style="Asian Korean Cute · Soft & Natural (Haerin vibe)",
    ),
    "rin_japanese_cute": LFM3VoiceProfile(
        id="rin_japanese_cute",
        label="Rin Japanese Sweet (LFM3 Audio · Cute Asian Anime-Natural)",
        locale="Japanese",
        base_descriptor="a soft, cute young female voice",
        style="Asian Japanese Cute · Sweet & Expressive",
    ),
    "rin_korean_calm": LFM3VoiceProfile(
        id="rin_korean_calm",
        label="Rin Korean Calm (LFM3 Audio · Gentle Seoul Female)",
        locale="Korean",
        base_descriptor="a female voice",
        style="Asian Korean · Calm & Clear",
    ),
    "rin_chinese_sweet": LFM3VoiceProfile(
        id="rin_chinese_sweet",
        label="Rin East-Asian Soft (LFM3 Audio · Warm Mandarin Accent)",
        locale="Chinese",
        base_descriptor="a soft, cute young female voice",
        style="East-Asian · Warm & Gentle",
    ),
    "rin_english_cute": LFM3VoiceProfile(
        id="rin_english_cute",
        label="Rin Global Cute (LFM3 Audio · Soft English Female)",
        locale="American English",
        base_descriptor="a soft, cute young female voice",
        style="Soft Young Female · English",
    ),
}

LFM3_CURATED_VOICES: list[dict[str, str]] = [
    {"id": p.id, "label": p.label, "style": p.style} for p in LFM3_VOICE_PROFILES.values()
]

_EMOTION_VOICE_MODIFIER: dict[AvatarEmotion, str] = {
    AvatarEmotion.NEUTRAL: "a soft, cute young female voice",
    AvatarEmotion.WARM: "a warm, soft cute young female voice",
    AvatarEmotion.HAPPY: "a bright, cheerful cute young female voice",
    AvatarEmotion.PROUD: "a happy, encouraging cute young female voice",
    AvatarEmotion.THINKING: "a gentle, thoughtful cute young female voice",
    AvatarEmotion.SKEPTICAL: "a calm, playful cute young female voice",
    AvatarEmotion.CONCERNED: "a gentle, caring cute young female voice",
    AvatarEmotion.SURPRISED: "a lively, expressive cute young female voice",
}

_SENTENCE_SPLIT_RE = re.compile(r"(?<=[.!?…])\s+|\n+")
_MARKDOWN_CLEAN_RE = re.compile(r"[`*_~#>\[\]]+")


def _clean_for_speech(text: str) -> str:
    """Normalizes assistant text for smooth natural speech without markdown symbols."""
    cleaned = re.sub(r"\[(face|anim):[^\]]+\]", " ", text, flags=re.IGNORECASE)
    cleaned = _MARKDOWN_CLEAN_RE.sub(" ", cleaned)
    cleaned = re.sub(r"https?://\S+", "link", cleaned)
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    return cleaned


def _split_speech_chunks(text: str, max_chars: int = 210) -> list[str]:
    """Splits long paragraphs into natural spoken sentences for clean LFM3 decoding."""
    if len(text) <= max_chars:
        return [text] if text else []

    raw_parts = [p.strip() for p in _SENTENCE_SPLIT_RE.split(text) if p.strip()]
    chunks: list[str] = []
    buf = ""
    for part in raw_parts:
        if len(part) > max_chars:
            if buf:
                chunks.append(buf)
                buf = ""
            # Split long clauses on commas/semicolons cleanly
            words = part.split(" ")
            sub = ""
            for w in words:
                if len(sub) + len(w) + 1 > max_chars and sub:
                    chunks.append(sub.strip())
                    sub = w
                else:
                    sub = f"{sub} {w}".strip()
            if sub:
                chunks.append(sub)
        elif not buf:
            buf = part
        elif len(buf) + len(part) + 1 <= max_chars:
            buf = f"{buf} {part}"
        else:
            chunks.append(buf)
            buf = part
    if buf:
        chunks.append(buf)
    return chunks


def _float32_to_wav_bytes(samples: Any, sample_rate: int = 24000) -> bytes:
    """Encodes a 1D float32 numpy waveform into standard 16-bit mono WAV bytes."""
    import numpy as np

    arr = np.asarray(samples, dtype=np.float32).reshape(-1)
    if arr.size == 0:
        return b""
    # Soft peak normalization to avoid clipping while keeping voice clear and warm
    peak = float(np.max(np.abs(arr)))
    if peak > 0.94:
        arr = arr * (0.94 / peak)
    elif 0.01 < peak < 0.35:
        arr = np.clip(arr * min(2.2, 0.55 / peak), -0.96, 0.96)
    pcm16 = (np.clip(arr, -1.0, 1.0) * 32767.0).astype("<i2")

    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(pcm16.tobytes())
    return buf.getvalue()


def _pcm16_to_wav_bytes(pcm_bytes: bytes, sample_rate: int = 16000) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(pcm_bytes)
    return buf.getvalue()


class LFM3AudioEngine:
    """In-process singleton wrapper around LiquidAI/LFM3-Audio-2B via Apple MLX."""

    def __init__(self, settings: Settings) -> None:
        self._settings = settings
        self._model_id = settings.lfm3_audio_model
        self._model: Any = None
        self._processor: Any = None
        self._lock = asyncio.Lock()
        self._load_error: str | None = None

    @property
    def is_available(self) -> bool:
        if self._settings.voice_engine != "lfm3_audio":
            return False
        if self._load_error is not None:
            return False
        try:
            import mlx_vlm  # noqa: F401

            return True
        except Exception:
            return False

    @property
    def is_loaded(self) -> bool:
        return self._model is not None and self._processor is not None

    @property
    def model_id(self) -> str:
        return self._model_id

    @property
    def default_voice(self) -> str:
        v = self._settings.lfm3_audio_voice
        return v if v in LFM3_VOICE_PROFILES else "rin_korean_cute"

    def _resolve_profile(self, voice_override: str | None) -> LFM3VoiceProfile:
        key = (voice_override or self.default_voice).strip()
        return LFM3_VOICE_PROFILES.get(key, LFM3_VOICE_PROFILES[self.default_voice])

    def _build_system_prompt(self, profile: LFM3VoiceProfile, emotion: AvatarEmotion) -> str:
        if profile.id == "rin_korean_calm":
            descriptor = profile.base_descriptor
        else:
            descriptor = _EMOTION_VOICE_MODIFIER.get(emotion, profile.base_descriptor)
        return f"Perform TTS in {profile.locale} using {descriptor}."

    def _ensure_loaded_sync(self) -> tuple[Any, Any]:
        if self._model is not None and self._processor is not None:
            return self._model, self._processor
        import mlx_vlm

        logger.info("Loading local Liquid AI LFM3-Audio model (%s) onto Apple MLX...", self._model_id)
        try:
            model, processor = mlx_vlm.load(self._model_id)
        except Exception as exc:
            self._load_error = str(exc)
            logger.exception("Failed loading LFM3-Audio model %s", self._model_id)
            raise
        self._model = model
        self._processor = processor
        logger.info("LFM3-Audio model loaded and ready on Apple Silicon MLX.")
        return model, processor

    async def warmup(self) -> None:
        """Pre-loads LFM3-Audio weights into Apple Silicon unified memory asynchronously."""
        if not self.is_available:
            return
        async with self._lock:
            await asyncio.to_thread(self._ensure_loaded_sync)

    async def speak(
        self,
        text: str,
        *,
        emotion: AvatarEmotion = AvatarEmotion.WARM,
        voice_override: str | None = None,
    ) -> AudioSynthesisResult | None:
        """Generates natural 24 kHz WAV speech using local Liquid AI LFM3-Audio-2B."""
        if not self.is_available:
            return None

        cleaned = _clean_for_speech(text)
        if not cleaned:
            return None

        profile = self._resolve_profile(voice_override)
        sys_prompt = self._build_system_prompt(profile, emotion)
        chunks = _split_speech_chunks(cleaned, max_chars=210)
        if not chunks:
            return None

        async with self._lock:
            wav_bytes = await asyncio.to_thread(
                self._synthesize_chunks_sync, chunks, sys_prompt
            )

        if not wav_bytes:
            return None

        return AudioSynthesisResult(
            audio_bytes=wav_bytes,
            mime_type="audio/wav",
            provider=f"lfm3_audio:{self._model_id}",
            voice_id=profile.id,
        )

    def _synthesize_chunks_sync(self, chunks: list[str], system_prompt: str) -> bytes:
        import mlx_vlm
        import numpy as np

        model, processor = self._ensure_loaded_sync()
        waveforms: list[np.ndarray] = []
        sample_rate = 24000
        pause_samples = np.zeros(int(sample_rate * 0.14), dtype=np.float32)

        for idx, chunk in enumerate(chunks):
            messages = [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": chunk},
            ]
            prompt = mlx_vlm.apply_chat_template(
                processor,
                model.config,
                messages,
                add_generation_prompt=True,
            )
            max_slots = min(560, max(180, len(chunk) * 3))
            res = mlx_vlm.generate_audio(
                model,
                processor,
                prompt,
                generation_mode="audio",
                max_tokens=max_slots,
                verbose=False,
            )
            if res.audio is not None:
                arr = np.asarray(res.audio, dtype=np.float32).reshape(-1)
                if arr.size > 0:
                    sample_rate = int(res.sample_rate or 24000)
                    if idx > 0 and waveforms:
                        waveforms.append(pause_samples)
                    waveforms.append(arr)

        if not waveforms:
            return b""
        combined = np.concatenate(waveforms) if len(waveforms) > 1 else waveforms[0]
        return _float32_to_wav_bytes(combined, sample_rate=sample_rate)

    async def transcribe_pcm(
        self,
        pcm_bytes: bytes,
        *,
        sample_rate: int = 16000,
    ) -> str:
        """Transcribes raw 16-bit mono PCM microphone audio locally with LFM3-Audio ASR."""
        if not self.is_available or not pcm_bytes:
            return ""
        wav_bytes = _pcm16_to_wav_bytes(pcm_bytes, sample_rate=sample_rate)
        return await self.transcribe_audio_bytes(wav_bytes, suffix=".wav")

    async def transcribe_audio_bytes(
        self,
        audio_bytes: bytes,
        *,
        suffix: str = ".wav",
    ) -> str:
        """Transcribes arbitrary audio bytes (WAV/OGG/MP3/WebM) locally via LFM3-Audio ASR."""
        if not self.is_available or not audio_bytes:
            return ""

        async with self._lock:
            return await asyncio.to_thread(self._transcribe_sync, audio_bytes, suffix)

    def _transcribe_sync(self, audio_bytes: bytes, suffix: str) -> str:
        import mlx_vlm

        model, processor = self._ensure_loaded_sync()
        with tempfile.NamedTemporaryFile(suffix=suffix, delete=False) as tmp:
            tmp.write(audio_bytes)
            tmp_path = Path(tmp.name)

        try:
            messages = [
                {"role": "system", "content": "Perform ASR."},
                {"role": "user", "content": [{"type": "audio", "audio": str(tmp_path)}]},
            ]
            prompt = mlx_vlm.apply_chat_template(
                processor,
                model.config,
                messages,
                add_generation_prompt=True,
                num_audios=1,
            )
            res = mlx_vlm.generate(
                model,
                processor,
                prompt,
                audio=str(tmp_path),
                max_tokens=256,
                temperature=0.0,
                verbose=False,
            )
            return str(res.text or "").strip()
        finally:
            tmp_path.unlink(missing_ok=True)


class LFM3AudioSTTAdapter(STTPort):
    """STTPort adapter delegating voice transcription to the shared local LFM3AudioEngine."""

    def __init__(self, engine: LFM3AudioEngine) -> None:
        self._engine = engine

    @property
    def provider_name(self) -> str:
        return "lfm3_audio_asr"

    async def transcribe(
        self,
        audio_bytes: bytes,
        *,
        mime_type: str = "audio/webm",
        language: str = "id",
    ) -> TranscriptionResult:
        ext = ".wav"
        if "ogg" in mime_type or "opus" in mime_type:
            ext = ".ogg"
        elif "webm" in mime_type:
            ext = ".webm"
        elif "mp3" in mime_type or "mpeg" in mime_type:
            ext = ".mp3"
        elif "m4a" in mime_type or "mp4" in mime_type:
            ext = ".m4a"
        text = await self._engine.transcribe_audio_bytes(audio_bytes, suffix=ext)
        return TranscriptionResult(text=text, provider=self.provider_name, language=language)
