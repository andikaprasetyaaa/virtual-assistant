"""Core Conversational Turn Use Case unifying Web 3D Call and Telegram.

Architecture:
  - Agentic Brain: Google ADK Multi-Agent Orchestrator + LangGraph Workflows
  - Primary Voice Output: Local OpenBMB VoxCPM2-8bit (48 kHz Studio Natural Bahasa Indonesia
    with Voice Design cute young Asian female voice — ZERO Gemini TTS, ZERO robotic Edge-TTS!)
  - Optional Secondary Voice Fallback: Local Liquid AI LFM3-Audio-2B (MLX)
"""

from __future__ import annotations

import io
import logging
import uuid
import wave
from typing import TYPE_CHECKING

from rin_assistant.domain.entities.avatar import AvatarEmotion
from rin_assistant.domain.entities.conversation import (
    AgentTurnResult,
    ChannelType,
    ConversationMessage,
    MessageRole,
)
from rin_assistant.domain.ports.agents import AgentOrchestratorPort
from rin_assistant.domain.ports.repositories import ConversationRepository
from rin_assistant.domain.ports.voice import AudioSynthesisResult, STTPort

if TYPE_CHECKING:
    from rin_assistant.infrastructure.voice.lfm3_audio_engine import LFM3AudioEngine
    from rin_assistant.infrastructure.voice.voxcpm2_engine import VoxCPM2IndonesianVoiceEngine

logger = logging.getLogger(__name__)


def _pcm16_to_wav(pcm_bytes: bytes, sample_rate: int = 16000) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(pcm_bytes)
    return buf.getvalue()


class ConductConversationUseCase:
    """Executes conversational turns using Google ADK/LangGraph + local VoxCPM2 48kHz Indonesian Voice."""

    def __init__(
        self,
        orchestrator: AgentOrchestratorPort,
        conversation_repo: ConversationRepository,
        stt: STTPort | None = None,
        voxcpm2_voice: VoxCPM2IndonesianVoiceEngine | None = None,
        lfm3_voice: LFM3AudioEngine | None = None,
    ) -> None:
        self._orchestrator = orchestrator
        self._conversations = conversation_repo
        self._stt = stt
        self._voxcpm2 = voxcpm2_voice
        self._lfm3 = lfm3_voice

    @property
    def uses_voxcpm2(self) -> bool:
        return self._voxcpm2 is not None and self._voxcpm2.is_available

    @property
    def uses_lfm3_audio(self) -> bool:
        return self._lfm3 is not None and self._lfm3.is_available

    @property
    def has_local_voice(self) -> bool:
        return self.uses_voxcpm2 or self.uses_lfm3_audio

    async def handle_text_turn(
        self,
        *,
        session_id: str,
        user_id: str,
        message: str,
        channel: ChannelType = ChannelType.WEB_CALL,
        synthesize_voice: bool = True,
        voice_override: str | None = None,
    ) -> tuple[AgentTurnResult, AudioSynthesisResult | None]:
        cleaned = message.strip()
        await self._conversations.append_message(
            ConversationMessage(
                id=uuid.uuid4().hex,
                session_id=session_id,
                role=MessageRole.USER,
                content=cleaned,
                channel=channel,
            )
        )

        # 1. Google ADK + LangGraph Agentic Reasoning & Tool Orchestration
        result = await self._orchestrator.run_turn(
            session_id=session_id,
            user_id=user_id,
            user_message=cleaned,
            channel=channel,
        )
        await self._persist_assistant_message(session_id, channel, result)

        # 2. Local 48 kHz Natural Indonesian Voice Synthesis (VoxCPM2 primary -> LFM3 fallback)
        audio: AudioSynthesisResult | None = None
        if synthesize_voice and self.has_local_voice:
            spoken = result.spoken_text or result.display_text
            audio = await self.speak_message(
                spoken,
                emotion=result.emotion,
                voice_override=voice_override,
            )

        return result, audio

    async def handle_pcm_voice_turn(
        self,
        *,
        session_id: str,
        user_id: str,
        pcm_bytes: bytes,
        sample_rate: int = 16000,
        channel: ChannelType = ChannelType.WEB_CALL,
        voice_override: str | None = None,
    ) -> tuple[AgentTurnResult, AudioSynthesisResult | None, str]:
        """Full-duplex Indonesian Voice Call: Mic PCM16 -> Fluent Indonesian STT -> ADK -> VoxCPM2 48kHz."""
        wav_bytes = _pcm16_to_wav(pcm_bytes, sample_rate=sample_rate)
        transcript = ""

        if self._stt is not None:
            res = await self._stt.transcribe(wav_bytes, mime_type="audio/wav", language="id")
            transcript = res.text.strip()
        elif self.uses_lfm3_audio and self._lfm3 is not None:
            transcript = (await self._lfm3.transcribe_pcm(pcm_bytes, sample_rate=sample_rate)).strip()

        if not transcript:
            raise ValueError("Suara belum terdengar jelas. Coba bicara lebih dekat ke mikrofon.")

        result, audio = await self.handle_text_turn(
            session_id=session_id,
            user_id=user_id,
            message=transcript,
            channel=channel,
            synthesize_voice=True,
            voice_override=voice_override,
        )
        return result, audio, transcript

    async def speak_message(
        self,
        text: str,
        *,
        emotion: AvatarEmotion = AvatarEmotion.WARM,
        voice_override: str | None = None,
    ) -> AudioSynthesisResult | None:
        """Speaks text in fluent 48 kHz Bahasa Indonesia via local VoxCPM2 (or LFM3 if selected)."""
        if self.uses_voxcpm2 and self._voxcpm2 is not None:
            try:
                audio = await self._voxcpm2.speak(
                    text, emotion=emotion, voice_override=voice_override
                )
                if audio is not None:
                    return audio
            except Exception:
                logger.exception("VoxCPM2 synthesis failed; attempting LFM3-Audio fallback")

        if self.uses_lfm3_audio and self._lfm3 is not None:
            try:
                return await self._lfm3.speak(
                    text, emotion=emotion, voice_override=voice_override
                )
            except Exception:
                logger.exception("LFM3-Audio fallback synthesis failed")
        return None

    async def transcribe_audio(
        self,
        audio_bytes: bytes,
        *,
        mime_type: str = "audio/webm",
        language: str = "id",
    ) -> str:
        if self._stt is None:
            return ""
        res = await self._stt.transcribe(audio_bytes, mime_type=mime_type, language=language)
        return res.text.strip()

    async def get_history(
        self, session_id: str, limit: int = 50
    ) -> list[ConversationMessage]:
        return await self._conversations.list_messages(session_id, limit=limit)

    async def _persist_assistant_message(
        self, session_id: str, channel: ChannelType, result: AgentTurnResult
    ) -> None:
        await self._conversations.append_message(
            ConversationMessage(
                id=uuid.uuid4().hex,
                session_id=session_id,
                role=MessageRole.ASSISTANT,
                content=result.display_text,
                channel=channel,
                emotion=result.emotion,
                animation=result.animation,
                metadata={
                    "engine": result.engine_used,
                    "tool_trace": result.tool_trace,
                    "created_ticket_ids": result.created_ticket_ids,
                },
            )
        )
