"""Proactive Reminder & Automatic Task-Breakdown Nudge Use Cases."""

from __future__ import annotations

import logging
import uuid
from datetime import UTC, datetime, timedelta

from rin_assistant.domain.entities.avatar import AvatarEmotion
from rin_assistant.domain.entities.reminder import Reminder, ReminderKind, ReminderStatus
from rin_assistant.domain.ports.notifications import NotificationChannelPort, NotificationPayload
from rin_assistant.domain.ports.repositories import ReminderRepository, TicketRepository

logger = logging.getLogger(__name__)


class ManageRemindersUseCase:
    """Manages reminders and drives proactive deadline & task-breakdown notifications."""

    def __init__(
        self,
        reminder_repo: ReminderRepository,
        ticket_repo: TicketRepository,
        channels: list[NotificationChannelPort] | None = None,
    ) -> None:
        self._reminders = reminder_repo
        self._tickets = ticket_repo
        self._channels: dict[str, NotificationChannelPort] = {
            c.channel_name: c for c in (channels or [])
        }

    def register_channel(self, channel: NotificationChannelPort) -> None:
        self._channels[channel.channel_name] = channel

    async def schedule_reminder(
        self,
        *,
        title: str,
        message: str,
        remind_at: datetime,
        kind: ReminderKind = ReminderKind.CUSTOM,
        ticket_id: str | None = None,
        channel_targets: list[str] | None = None,
        recurrence_minutes: int | None = None,
    ) -> Reminder:
        target_time = remind_at if remind_at.tzinfo else remind_at.replace(tzinfo=UTC)
        reminder = Reminder(
            id=uuid.uuid4().hex,
            title=title.strip(),
            message=message.strip(),
            remind_at=target_time,
            kind=kind,
            status=ReminderStatus.PENDING,
            ticket_id=ticket_id,
            channel_targets=channel_targets or ["web", "telegram"],
            recurrence_minutes=recurrence_minutes,
        )
        return await self._reminders.create(reminder)

    async def list_reminders(
        self,
        *,
        status: ReminderStatus | None = None,
        ticket_id: str | None = None,
        limit: int = 100,
    ) -> list[Reminder]:
        return await self._reminders.list_reminders(
            status=status, ticket_id=ticket_id, limit=limit
        )

    async def snooze_reminder(self, reminder_id: str, minutes: int = 30) -> Reminder | None:
        reminder = await self._reminders.get_by_id(reminder_id)
        if reminder is None:
            return None
        reminder.remind_at = datetime.now(UTC) + timedelta(minutes=max(1, minutes))
        reminder.status = ReminderStatus.SNOOZED
        return await self._reminders.update(reminder)

    async def update_status(
        self, reminder_id: str, status: ReminderStatus
    ) -> Reminder | None:
        reminder = await self._reminders.get_by_id(reminder_id)
        if reminder is None:
            return None
        reminder.status = status
        return await self._reminders.update(reminder)

    async def dispatch_due_reminders(self, now: datetime | None = None) -> list[Reminder]:
        ref = now or datetime.now(UTC)
        due_list = await self._reminders.list_due(ref)
        dispatched: list[Reminder] = []

        for reminder in due_list:
            emotion = (
                AvatarEmotion.CONCERNED
                if reminder.kind == ReminderKind.DEADLINE
                else AvatarEmotion.WARM
            )
            payload = NotificationPayload(
                title=reminder.title,
                message=reminder.message,
                kind=reminder.kind.value,
                emotion=emotion,
                ticket_id=reminder.ticket_id,
                reminder_id=reminder.id,
                actions=[
                    {"label": "Snooze 30m", "action": f"snooze:{reminder.id}:30"},
                    {"label": "Done", "action": f"complete_reminder:{reminder.id}"},
                ],
            )
            await self._broadcast(payload, reminder.channel_targets)

            reminder.sent_at = ref
            if reminder.recurrence_minutes and reminder.recurrence_minutes > 0:
                reminder.remind_at = ref + timedelta(minutes=reminder.recurrence_minutes)
                reminder.status = ReminderStatus.PENDING
            else:
                reminder.status = ReminderStatus.SENT
            await self._reminders.update(reminder)
            dispatched.append(reminder)

        return dispatched

    async def scan_and_nudge_unbroken_tasks(self, now: datetime | None = None) -> list[Reminder]:
        """Proactively detects large/high-priority tickets lacking subtasks and sends breakdown nudges."""
        ref = now or datetime.now(UTC)
        active = await self._tickets.list_tickets(active_only=True)
        created_nudges: list[Reminder] = []
        cooldown_since = ref - timedelta(hours=6)

        for ticket in active:
            if not ticket.needs_breakdown:
                continue
            if await self._reminders.has_recent_nudge(ticket.id, cooldown_since):
                continue

            nudge = await self.schedule_reminder(
                title=f"Breakdown Needed: {ticket.code} — {ticket.title}",
                message=(
                    f"Hey, tugas '{ticket.title}' ({ticket.code}, estimasi {ticket.estimated_minutes} menit) "
                    f"belum dipecah jadi langkah kecil. Mau aku breakdown sekarang biar eksekusinya nggak mandek?"
                ),
                remind_at=ref,
                kind=ReminderKind.BREAKDOWN_NUDGE,
                ticket_id=ticket.id,
            )
            created_nudges.append(nudge)

        if created_nudges:
            await self.dispatch_due_reminders(ref)
        return created_nudges

    async def broadcast_proactive_message(
        self,
        *,
        title: str,
        message: str,
        kind: str = "daily_brief",
        emotion: AvatarEmotion = AvatarEmotion.WARM,
        targets: list[str] | None = None,
    ) -> None:
        payload = NotificationPayload(
            title=title,
            message=message,
            kind=kind,
            emotion=emotion,
        )
        await self._broadcast(payload, targets or ["web", "telegram"])

    async def _broadcast(self, payload: NotificationPayload, targets: list[str]) -> None:
        for name in targets:
            channel = self._channels.get(name)
            if channel is None:
                continue
            try:
                await channel.send(payload)
            except Exception:
                logger.exception("Failed dispatching notification via channel=%s", name)
