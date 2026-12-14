"""Local 48 kHz Natural Indonesian Neural Voice Engine (OpenBMB VoxCPM2 via Apple MLX).

Powered by `mlx-community/VoxCPM2-8bit` (Apache 2.0):
  - Native Bahasa Indonesia (`id`) + Korean + Japanese + English + Chinese support (30 languages)
  - 48 kHz studio-grade speech output (~4.5x faster than real-time on Apple M5 Pro)
  - Natural-language Voice Design tailored for RIN's cute, soft, young Asian female Haerin vibe
  - Optional zero-shot voice cloning via a short reference WAV (`VOXCPM2_REF_AUDIO_PATH`)
  - Thread-safe Apple Metal GPU serialization via a dedicated asyncio.Lock
"""

from __future__ import annotations

import asyncio
import io
import logging
import re
import wave
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from rin_assistant.config import Settings
from rin_assistant.domain.entities.avatar import AvatarEmotion
from rin_assistant.domain.ports.voice import AudioSynthesisResult

logger = logging.getLogger(__name__)


@dataclass(frozen=True, slots=True)
class VoxCPM2VoiceProfile:
    id: str
    label: str
    instruct: str
    style: str


VOXCPM2_VOICE_PROFILES: dict[str, VoxCPM2VoiceProfile] = {
    "haerin_soft": VoxCPM2VoiceProfile(
        id="haerin_soft",
        label="Haerin Soft Indo (VoxCPM2 48kHz · Lembut, Manis & Natural · Recommended)",
        instruct=(
            "A cute young Korean-Asian woman in her early twenties with Haerin's soft, breathy, "
            "calm crystalline vocal timbre and gentle melodic cadence, speaking warm natural Indonesian"
        ),
        style="Soft Asian Idol · Native Bahasa Indonesia",
    ),
    "haerin_cheerful": VoxCPM2VoiceProfile(
        id="haerin_cheerful",
        label="Haerin Cheerful Cute (VoxCPM2 48kHz · Cewek Asian Lucu & Ceria)",
        instruct=(
            "A cute young Korean-Asian girl with a sweet, gentle, slightly playful voice, "
            "speaking natural warm Indonesian"
        ),
        style="Cute & Playful · Native Bahasa Indonesia",
    ),
    "haerin_whisper": VoxCPM2VoiceProfile(
        id="haerin_whisper",
        label="Haerin Cozy Soft (VoxCPM2 48kHz · Hangat, Pelan & Menenangkan)",
        instruct=(
            "A gentle young Asian woman with a very soft, soothing, intimate warm voice, "
            "relaxed natural Indonesian tone"
        ),
        style="Soothing Companion · Native Bahasa Indonesia",
    ),
    "haerin_advisor": VoxCPM2VoiceProfile(
        id="haerin_advisor",
        label="Haerin Smart Advisor (VoxCPM2 48kHz · Jelas, Lembut & Tegas)",
        instruct=(
            "A smart articulate young Asian woman with a clear, soft yet confident voice, "
            "natural modern Indonesian conversational tone"
        ),
        style="Clear & Constructive · Native Bahasa Indonesia",
    ),
    "haerin_bilingual": VoxCPM2VoiceProfile(
        id="haerin_bilingual",
        label="Haerin Bilingual ID-EN (VoxCPM2 48kHz · Natural Campur Indo-Inggris)",
        instruct=(
            "A cute young Korean-Asian woman with a gentle sweet voice, "
            "natural bilingual Indonesian and English speaking style"
        ),
        style="Bilingual Indo-English · Soft Asian Female",
    ),
}

VOXCPM2_CURATED_VOICES: list[dict[str, str]] = [
    {"id": p.id, "label": p.label, "style": p.style} for p in VOXCPM2_VOICE_PROFILES.values()
]

_EMOTION_PROSODY: dict[AvatarEmotion, str] = {
    AvatarEmotion.NEUTRAL: "",
    AvatarEmotion.WARM: ", warm friendly smile in voice",
    AvatarEmotion.HAPPY: ", bright happy cheerful intonation",
    AvatarEmotion.PROUD: ", encouraging warm proud tone",
    AvatarEmotion.THINKING: ", thoughtful calm slightly slower pace",
    AvatarEmotion.SKEPTICAL: ", calm teasing analytical tone",
    AvatarEmotion.CONCERNED: ", gentle caring empathetic tone",
    AvatarEmotion.SURPRISED: ", lively surprised curious tone",
}

_SENTENCE_SPLIT_RE = re.compile(r"(?<=[.!?…])\s+|\n+")
_MARKDOWN_CLEAN_RE = re.compile(r"[`*_~#>\[\]]+")


def clean_indonesian_speech_text(text: str) -> str:
    """Cleans markdown/tags so VoxCPM2 speaks smooth, natural Bahasa Indonesia."""
    cleaned = re.sub(r"\[(face|anim):[^\]]+\]", " ", text, flags=re.IGNORECASE)
    cleaned = _MARKDOWN_CLEAN_RE.sub(" ", cleaned)
    cleaned = re.sub(r"https?://\S+", "tautan", cleaned)
    # Expand common ticket/time shorthand for natural Indonesian speech
    cleaned = re.sub(r"\bRIN-(\d+)\b", r"tiket rin \1", cleaned)
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    return cleaned


def split_speech_segments(text: str, max_chars: int = 240) -> list[str]:
    if len(text) <= max_chars:
        return [text] if text else []
    parts = [p.strip() for p in _SENTENCE_SPLIT_RE.split(text) if p.strip()]
    chunks: list[str] = []
    buf = ""
    for part in parts:
        if len(part) > max_chars:
            if buf:
                chunks.append(buf)
                buf = ""
            sub = ""
            for word in part.split(" "):
                if len(sub) + len(word) + 1 > max_chars and sub:
                    chunks.append(sub.strip())
                    sub = word
                else:
                    sub = f"{sub} {word}".strip()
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


def float32_to_wav_bytes(samples: Any, sample_rate: int = 48000) -> bytes:
    import numpy as np

    arr = np.asarray(samples, dtype=np.float32).reshape(-1)
    if arr.size == 0:
        return b""
    peak = float(np.max(np.abs(arr)))
    if peak > 0.94:
        arr = arr * (0.94 / peak)
    elif 0.01 < peak < 0.35:
        arr = np.clip(arr * min(2.0, 0.58 / peak), -0.96, 0.96)
    pcm16 = (np.clip(arr, -1.0, 1.0) * 32767.0).astype("<i2")

    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(pcm16.tobytes())
    return buf.getvalue()


class VoxCPM2IndonesianVoiceEngine:
    """In-process singleton wrapping `mlx-community/VoxCPM2-8bit` on Apple Silicon GPU."""

    def __init__(self, settings: Settings) -> None:
        self._settings = settings
        self._model_id = settings.voxcpm2_model
        self._model: Any = None
        self._lock = asyncio.Lock()
        self._load_error: str | None = None

    @property
    def is_available(self) -> bool:
        if self._settings.voice_engine != "voxcpm2":
            return False
        if self._load_error is not None:
            return False
        try:
            import mlx_audio.tts  # noqa: F401

            return True
        except Exception:
            return False

    @property
    def is_loaded(self) -> bool:
        return self._model is not None

    @property
    def model_id(self) -> str:
        return self._model_id

    @property
    def default_voice(self) -> str:
        v = self._settings.voxcpm2_voice
        return v if v in VOXCPM2_VOICE_PROFILES else "haerin_soft"

    def _resolve_profile(self, voice_override: str | None) -> VoxCPM2VoiceProfile:
        key = (voice_override or self.default_voice).strip()
        return VOXCPM2_VOICE_PROFILES.get(key, VOXCPM2_VOICE_PROFILES[self.default_voice])

    def build_instruct(self, voice_override: str | None, emotion: AvatarEmotion) -> str:
        profile = self._resolve_profile(voice_override)
        mod = _EMOTION_PROSODY.get(emotion, "")
        return f"{profile.instruct}{mod}"

    def _ensure_loaded_sync(self) -> Any:
        if self._model is not None:
            return self._model
        from mlx_audio.tts import load_model

        logger.info("Loading local VoxCPM2 Indonesian 48kHz voice model (%s)...", self._model_id)
        try:
            self._model = load_model(self._model_id)
        except Exception as exc:
            self._load_error = str(exc)
            logger.exception("Failed loading VoxCPM2 model %s", self._model_id)
            raise
        logger.info("VoxCPM2 Indonesian 48kHz voice model ready on Apple Silicon MLX.")
        return self._model

    async def warmup(self) -> None:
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
        if not self.is_available:
            return None

        cleaned = clean_indonesian_speech_text(text)
        if not cleaned:
            return None

        profile = self._resolve_profile(voice_override)
        instruct = self.build_instruct(voice_override, emotion)
        segments = split_speech_segments(cleaned, max_chars=240)
        if not segments:
            return None

        ref_audio = self._settings.voxcpm2_ref_audio_path.strip() or None
        ref_text = self._settings.voxcpm2_ref_text.strip() or None
        if ref_audio and not Path(ref_audio).is_file():
            ref_audio = None
            ref_text = None

        async with self._lock:
            wav_bytes = await asyncio.to_thread(
                self._synthesize_segments_sync, segments, instruct, ref_audio, ref_text
            )

        if not wav_bytes:
            return None

        return AudioSynthesisResult(
            audio_bytes=wav_bytes,
            mime_type="audio/wav",
            provider=f"voxcpm2:{self._model_id}",
            voice_id=profile.id,
        )

    def _synthesize_segments_sync(
        self,
        segments: list[str],
        instruct: str,
        ref_audio: str | None,
        ref_text: str | None,
    ) -> bytes:
        import numpy as np

        model = self._ensure_loaded_sync()
        sr = int(getattr(model, "sample_rate", 48000) or 48000)
        pause = np.zeros(int(sr * 0.14), dtype=np.float32)
        waveforms: list[np.ndarray] = []

        for idx, seg in enumerate(segments):
            gen_kwargs: dict[str, Any] = {
                "text": seg,
                "inference_timesteps": 8,
                "cfg_value": 2.0,
            }
            if ref_audio:
                gen_kwargs["ref_audio"] = ref_audio
                if ref_text:
                    gen_kwargs["ref_text"] = ref_text
                else:
                    gen_kwargs["instruct"] = instruct
            else:
                gen_kwargs["instruct"] = instruct

            seg_parts: list[np.ndarray] = []
            for res in model.generate(**gen_kwargs):
                if res.audio is not None:
                    arr = np.asarray(res.audio, dtype=np.float32).reshape(-1)
                    if arr.size > 0:
                        seg_parts.append(arr)
                        sr = int(getattr(res, "sample_rate", sr) or sr)

            if seg_parts:
                if idx > 0 and waveforms:
                    waveforms.append(pause)
                waveforms.append(np.concatenate(seg_parts) if len(seg_parts) > 1 else seg_parts[0])

        if not waveforms:
            return b""
        combined = np.concatenate(waveforms) if len(waveforms) > 1 else waveforms[0]
        return float32_to_wav_bytes(combined, sample_rate=sr)
