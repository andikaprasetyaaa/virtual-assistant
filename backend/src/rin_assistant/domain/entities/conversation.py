"""Conversation message and agentic turn result entities."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import UTC, datetime
from enum import StrEnum
from typing import Any

from rin_assistant.domain.entities.avatar import AvatarAnimation, AvatarCue, AvatarEmotion
from rin_assistant.domain.entities.ticket import CriticalAssessment


class MessageRole(StrEnum):
    USER = "user"
    ASSISTANT = "assistant"
    SYSTEM = "system"
    PROACTIVE = "proactive"


class ChannelType(StrEnum):
    WEB_CALL = "web_call"
    WEB_CHAT = "web_chat"
    TELEGRAM_TEXT = "telegram_text"
    TELEGRAM_VOICE = "telegram_voice"
    SCHEDULER = "scheduler"


@dataclass(slots=True)
class ConversationMessage:
    id: str
    session_id: str
    role: MessageRole
    content: str
    channel: ChannelType = ChannelType.WEB_CALL
    emotion: AvatarEmotion = AvatarEmotion.NEUTRAL
    animation: AvatarAnimation = AvatarAnimation.IDLE
    metadata: dict[str, Any] = field(default_factory=dict)
    created_at: datetime = field(default_factory=lambda: datetime.now(UTC))


@dataclass(slots=True)
class AgentTurnResult:
    """Unified output of a conversational turn across Web 3D Call and Telegram."""

    session_id: str
    display_text: str
    spoken_text: str
    emotion: AvatarEmotion = AvatarEmotion.NEUTRAL
    animation: AvatarAnimation = AvatarAnimation.IDLE
    cues: list[AvatarCue] = field(default_factory=list)
    critique: CriticalAssessment | None = None
    created_ticket_ids: list[str] = field(default_factory=list)
    scheduled_reminder_ids: list[str] = field(default_factory=list)
    tool_trace: list[str] = field(default_factory=list)
    engine_used: str = "adk"
