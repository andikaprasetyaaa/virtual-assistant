"""APScheduler proactive background engine for deadlines, breakdown nudges & daily briefs."""

from __future__ import annotations

import logging

from apscheduler.schedulers.asyncio import AsyncIOScheduler
from apscheduler.triggers.cron import CronTrigger
from apscheduler.triggers.interval import IntervalTrigger

from rin_assistant.application.use_cases.reminders import ManageRemindersUseCase
from rin_assistant.application.use_cases.tickets import ManageTicketsUseCase
from rin_assistant.config import Settings
from rin_assistant.domain.entities.avatar import AvatarEmotion

logger = logging.getLogger(__name__)


class ProactiveScheduler:
    """Runs autonomous background checks and dispatches notifications to Web & Telegram."""

    def __init__(
        self,
        *,
        settings: Settings,
        reminders_uc: ManageRemindersUseCase,
        tickets_uc: ManageTicketsUseCase,
    ) -> None:
        self._settings = settings
        self._reminders = reminders_uc
        self._tickets = tickets_uc
        self._scheduler = AsyncIOScheduler(timezone=settings.assistant_timezone)
        self._running = False

    @property
    def is_running(self) -> bool:
        return self._running

    def start(self) -> None:
        if not self._settings.scheduler_enabled or self._running:
            return
        self._scheduler.add_job(
            self._job_dispatch_reminders,
            trigger=IntervalTrigger(seconds=self._settings.reminder_check_interval_seconds),
            id="dispatch_due_reminders",
            replace_existing=True,
        )
        self._scheduler.add_job(
            self._job_breakdown_nudges,
            trigger=IntervalTrigger(minutes=self._settings.breakdown_nudge_interval_minutes),
            id="scan_unbroken_tasks",
            replace_existing=True,
        )
        self._scheduler.add_job(
            self._job_daily_brief,
            trigger=CronTrigger(hour=self._settings.daily_morning_brief_hour, minute=0),
            id="daily_morning_brief",
            replace_existing=True,
        )
        self._scheduler.add_job(
            self._job_evening_review,
            trigger=CronTrigger(hour=self._settings.daily_evening_review_hour, minute=0),
            id="daily_evening_review",
            replace_existing=True,
        )
        self._scheduler.start()
        self._running = True
        logger.info("ProactiveScheduler started (tz=%s)", self._settings.assistant_timezone)

    def stop(self) -> None:
        if self._running:
            self._scheduler.shutdown(wait=False)
            self._running = False

    async def _job_dispatch_reminders(self) -> None:
        try:
            sent = await self._reminders.dispatch_due_reminders()
            if sent:
                logger.info("Dispatched %d due reminder(s)", len(sent))
        except Exception:
            logger.exception("Error in dispatch_due_reminders job")

    async def _job_breakdown_nudges(self) -> None:
        try:
            nudges = await self._reminders.scan_and_nudge_unbroken_tasks()
            if nudges:
                logger.info("Sent %d proactive task-breakdown nudge(s)", len(nudges))
        except Exception:
            logger.exception("Error in scan_unbroken_tasks job")

    async def _job_daily_brief(self) -> None:
        try:
            triage = await self._tickets.run_daily_triage()
            await self._reminders.broadcast_proactive_message(
                title=f"☀️ Morning Brief — {triage.headline}",
                message=triage.spoken_brief,
                kind="daily_brief",
                emotion=AvatarEmotion.WARM,
            )
        except Exception:
            logger.exception("Error in daily_morning_brief job")

    async def _job_evening_review(self) -> None:
        try:
            triage = await self._tickets.run_daily_triage()
            warnings = "\n".join(f"• {w}" for w in triage.critical_warnings)
            msg = (
                f"Waktunya review harian singkat! {triage.recommended_first_action}"
                + (f"\n\nCatatan kritis:\n{warnings}" if warnings else "")
            )
            await self._reminders.broadcast_proactive_message(
                title="🌙 Evening Accountability Check-in",
                message=msg,
                kind="daily_brief",
                emotion=AvatarEmotion.THINKING,
            )
        except Exception:
            logger.exception("Error in daily_evening_review job")
