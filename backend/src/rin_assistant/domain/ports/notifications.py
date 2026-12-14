"""Outbound Proactive Notification Channel Port (WebSocket & Telegram)."""

from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from typing import Any

from rin_assistant.domain.entities.avatar import AvatarEmotion


@dataclass(slots=True)
class NotificationPayload:
    title: str
    message: str
    kind: str = "reminder"
    emotion: AvatarEmotion = AvatarEmotion.WARM
    ticket_id: str | None = None
    reminder_id: str | None = None
    actions: list[dict[str, str]] = field(default_factory=list)
    metadata: dict[str, Any] = field(default_factory=dict)


class NotificationChannelPort(ABC):
    @property
    @abstractmethod
    def channel_name(self) -> str: ...

    @abstractmethod
    async def send(self, payload: NotificationPayload) -> bool: ...
