"""Proactive reminder and breakdown nudge entities."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import UTC, datetime
from enum import StrEnum


class ReminderKind(StrEnum):
    DEADLINE = "deadline"
    BREAKDOWN_NUDGE = "breakdown_nudge"
    CUSTOM = "custom"
    DAILY_BRIEF = "daily_brief"
    FOLLOW_UP = "follow_up"


class ReminderStatus(StrEnum):
    PENDING = "pending"
    SENT = "sent"
    SNOOZED = "snoozed"
    DISMISSED = "dismissed"
    COMPLETED = "completed"


@dataclass(slots=True)
class Reminder:
    """Scheduled proactive notification targeting Web 3D Call and/or Telegram."""

    id: str
    title: str
    message: str
    remind_at: datetime
    kind: ReminderKind = ReminderKind.CUSTOM
    status: ReminderStatus = ReminderStatus.PENDING
    ticket_id: str | None = None
    channel_targets: list[str] = field(default_factory=lambda: ["web", "telegram"])
    recurrence_minutes: int | None = None
    created_at: datetime = field(default_factory=lambda: datetime.now(UTC))
    sent_at: datetime | None = None

    def is_due(self, now: datetime | None = None) -> bool:
        if self.status not in (ReminderStatus.PENDING, ReminderStatus.SNOOZED):
            return False
        ref = now or datetime.now(UTC)
        target = self.remind_at if self.remind_at.tzinfo else self.remind_at.replace(tzinfo=UTC)
        return target <= ref
