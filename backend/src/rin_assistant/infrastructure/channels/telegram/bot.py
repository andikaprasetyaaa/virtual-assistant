"""Async Telegram BotFather Adapter + 3D Video-Call Mini App + Voice-to-Voice Mode.

Implements `NotificationChannelPort` so proactive deadline alerts, task breakdown
nudges, and daily briefings are delivered straight to the owner's Telegram chat.
Activates automatically once `TELEGRAM_BOT_TOKEN` is populated in `.env`.
"""

from __future__ import annotations

import io
import logging
import os
from datetime import UTC, datetime, timedelta
from typing import Any

from telegram import InlineKeyboardButton, InlineKeyboardMarkup, Update, WebAppInfo
from telegram.ext import (
    Application,
    CallbackQueryHandler,
    CommandHandler,
    ContextTypes,
    MessageHandler,
    filters,
)

from rin_assistant.application.use_cases.chat import ConductConversationUseCase
from rin_assistant.application.use_cases.memory_knowledge import MemoryAndKnowledgeUseCase
from rin_assistant.application.use_cases.reminders import ManageRemindersUseCase
from rin_assistant.application.use_cases.tickets import ManageTicketsUseCase
from rin_assistant.config import Settings
from rin_assistant.domain.entities.avatar import AvatarEmotion
from rin_assistant.domain.entities.conversation import ChannelType
from rin_assistant.domain.entities.memory import MemoryCategory
from rin_assistant.domain.entities.reminder import ReminderKind, ReminderStatus
from rin_assistant.domain.entities.ticket import TicketPriority, TicketStatus
from rin_assistant.domain.ports.notifications import NotificationChannelPort, NotificationPayload

logger = logging.getLogger(__name__)

_EMOTION_EMOJI: dict[AvatarEmotion, str] = {
    AvatarEmotion.NEUTRAL: "🐱",
    AvatarEmotion.HAPPY: "✨",
    AvatarEmotion.WARM: "💫",
    AvatarEmotion.PROUD: "🎉",
    AvatarEmotion.THINKING: "🧠",
    AvatarEmotion.SKEPTICAL: "🤨",
    AvatarEmotion.CONCERNED: "⚠️",
    AvatarEmotion.SURPRISED: "👀",
}


class TelegramBotAdapter(NotificationChannelPort):
    """Full-featured async Telegram interface for RIN."""

    def __init__(
        self,
        *,
        settings: Settings,
        chat_uc: ConductConversationUseCase,
        tickets_uc: ManageTicketsUseCase,
        reminders_uc: ManageRemindersUseCase,
        memory_uc: MemoryAndKnowledgeUseCase,
    ) -> None:
        self._settings = settings
        self._chat = chat_uc
        self._tickets = tickets_uc
        self._reminders = reminders_uc
        self._memory = memory_uc
        self._app: Application | None = None
        self._running = False
        self._known_chat_ids: set[int] = set(settings.allowed_telegram_chat_ids)

    @property
    def channel_name(self) -> str:
        return "telegram"

    @property
    def is_running(self) -> bool:
        return self._running

    def _is_authorized(self, chat_id: int) -> bool:
        allowed = self._settings.allowed_telegram_chat_ids
        if not allowed:
            # No allowlist configured yet: remember first owner chat for convenience
            self._known_chat_ids.add(chat_id)
            return True
        if chat_id in allowed:
            self._known_chat_ids.add(chat_id)
            return True
        return False

    def _build_call_keyboard(self, extra_rows: list[list[InlineKeyboardButton]] | None = None) -> InlineKeyboardMarkup:
        rows: list[list[InlineKeyboardButton]] = list(extra_rows or [])
        webapp_url = self._settings.telegram_webapp_url.strip()
        if webapp_url.startswith("https://"):
            rows.append(
                [
                    InlineKeyboardButton(
                        text=f"📹 3D Video Call dengan {self._settings.assistant_name}",
                        web_app=WebAppInfo(url=webapp_url),
                    )
                ]
            )
        elif webapp_url:
            rows.append(
                [
                    InlineKeyboardButton(
                        text=f"🌐 Buka Web 3D Call ({self._settings.assistant_name})",
                        url=webapp_url,
                    )
                ]
            )
        return InlineKeyboardMarkup(rows)

    async def start(self) -> None:
        if not self._settings.has_telegram_token or self._running:
            if not self._settings.has_telegram_token:
                logger.info("TelegramBotAdapter standing by (set TELEGRAM_BOT_TOKEN in .env to enable)")
            return

        if os.environ.get("PYTEST_CURRENT_TEST"):
            logger.info("TelegramBotAdapter skipped during pytest to protect active cloud webhook")
            return

        try:
            self._app = Application.builder().token(self._settings.telegram_bot_token).build()
            self._app.add_handler(CommandHandler("start", self._cmd_start))
            self._app.add_handler(CommandHandler("call", self._cmd_call))
            self._app.add_handler(CommandHandler("tasks", self._cmd_tasks))
            self._app.add_handler(CommandHandler("add", self._cmd_add))
            self._app.add_handler(CommandHandler("audit", self._cmd_audit))
            self._app.add_handler(CommandHandler("breakdown", self._cmd_breakdown))
            self._app.add_handler(CommandHandler("remind", self._cmd_remind))
            self._app.add_handler(CommandHandler("brief", self._cmd_brief))
            self._app.add_handler(CommandHandler("memory", self._cmd_memory))
            self._app.add_handler(CommandHandler("status", self._cmd_status))
            self._app.add_handler(CallbackQueryHandler(self._on_callback))
            self._app.add_handler(
                MessageHandler(filters.VOICE | filters.AUDIO, self._on_voice_message)
            )
            self._app.add_handler(
                MessageHandler(filters.TEXT & ~filters.COMMAND, self._on_text_message)
            )

            await self._app.initialize()
            # Protect active 24/7 cloud webhooks (e.g. Cloudflare Workers) from being wiped by local polling!
            if os.environ.get("TELEGRAM_FORCE_POLLING", "").lower() not in {"1", "true", "yes"}:
                wh = await self._app.bot.get_webhook_info()
                if wh.url:
                    logger.info(
                        "Remote Telegram webhook active (%s); skipping local polling (set TELEGRAM_FORCE_POLLING=1 to override)",
                        wh.url,
                    )
                    await self._app.shutdown()
                    self._app = None
                    return

            await self._app.start()
            if self._app.updater is not None:
                await self._app.updater.start_polling(drop_pending_updates=True)
            self._running = True
            logger.info("TelegramBotAdapter started polling successfully")
        except Exception:
            logger.exception("Failed to start TelegramBotAdapter — verify TELEGRAM_BOT_TOKEN")
            self._running = False

    async def stop(self) -> None:
        if self._app is not None and self._running:
            try:
                if self._app.updater is not None:
                    await self._app.updater.stop()
                await self._app.stop()
                await self._app.shutdown()
            except Exception:
                logger.exception("Error stopping TelegramBotAdapter")
            finally:
                self._running = False

    async def send(self, payload: NotificationPayload) -> bool:
        """Dispatches proactive notifications (deadlines, breakdown nudges, briefs) to Telegram."""
        if not self._running or self._app is None or not self._known_chat_ids:
            return False

        emoji = _EMOTION_EMOJI.get(payload.emotion, "🔔")
        text = f"{emoji} *{payload.title}*\n\n{payload.message}"
        buttons: list[list[InlineKeyboardButton]] = []
        if payload.ticket_id:
            buttons.append(
                [
                    InlineKeyboardButton(
                        "🔍 Breakdown Sekarang", callback_data=f"breakdown:{payload.ticket_id}"
                    ),
                    InlineKeyboardButton(
                        "✅ Tandai Selesai", callback_data=f"done:{payload.ticket_id}"
                    ),
                ]
            )
        if payload.reminder_id:
            buttons.append(
                [
                    InlineKeyboardButton(
                        "⏰ Snooze 30m", callback_data=f"snooze:{payload.reminder_id}:30"
                    ),
                    InlineKeyboardButton(
                        "✔️ Dismiss", callback_data=f"complete_reminder:{payload.reminder_id}"
                    ),
                ]
            )

        markup = self._build_call_keyboard(buttons)
        delivered = False
        for chat_id in list(self._known_chat_ids):
            try:
                await self._app.bot.send_message(
                    chat_id=chat_id,
                    text=text,
                    parse_mode="Markdown",
                    reply_markup=markup,
                )
                delivered = True
            except Exception:
                logger.exception("Failed sending Telegram notification to chat_id=%s", chat_id)
        return delivered

    # ------------------------------------------------------------------
    # Command Handlers
    # ------------------------------------------------------------------

    async def _guard(self, update: Update) -> int | None:
        chat = update.effective_chat
        if chat is None:
            return None
        if not self._is_authorized(chat.id):
            if update.message:
                await update.message.reply_text("⛔ Akses ditolak: Chat ID kamu tidak terdaftar di TELEGRAM_ALLOWED_CHAT_IDS.")
            return None
        return chat.id

    async def _cmd_start(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        chat_id = await self._guard(update)
        if chat_id is None or update.message is None:
            return
        name = self._settings.assistant_name
        msg = (
            f"✨ Hai! Aku *{name}*, asisten virtual 3D agentic pribadi kamu.\n\n"
            "Aku bisa bantu:\n"
            "• `/tasks` — Pantau ticket & urgensi\n"
            "• `/add <tugas>` — Audit kritis (devil's advocate) + breakdown otomatis\n"
            "• `/audit <kode>` — Debat & evaluasi deadline ticket\n"
            "• `/breakdown <kode>` — Pecah tugas jadi langkah atomik + pasang reminder\n"
            "• `/remind <menit> <pesan>` — Pasang notifikasi proaktif\n"
            "• `/brief` — Ringkasan prioritas & langkah berikutnya\n"
            "• `/memory <catatan>` — Simpan preferensi/aturan pribadimu\n"
            "• `/call` — Buka antarmuka 3D Video Call interaktif\n"
            "• 🎤 *Kirim Voice Note* — Aku balas langsung dengan suara neural alami!"
        )
        await update.message.reply_text(msg, parse_mode="Markdown", reply_markup=self._build_call_keyboard())

    async def _cmd_call(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        if await self._guard(update) is None or update.message is None:
            return
        url = self._settings.telegram_webapp_url
        hint = (
            "Klik tombol di bawah untuk langsung masuk ke 3D Video Call!"
            if url.startswith("https://")
            else f"Web 3D Call lokal aktif di: {url}\n(Gunakan Cloudflare Tunnel / ngrok HTTPS di `TELEGRAM_WEBAPP_URL` untuk mode Mini App langsung di dalam Telegram.)"
        )
        await update.message.reply_text(hint, reply_markup=self._build_call_keyboard())

    async def _cmd_tasks(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        if await self._guard(update) is None or update.message is None:
            return
        tickets = await self._tickets.list_tickets(active_only=True, limit=15)
        if not tickets:
            await update.message.reply_text("📋 Belum ada ticket aktif. Pakai `/add <tugas>` untuk mulai ya!", parse_mode="Markdown")
            return
        lines = ["📋 *Ticket Aktif (Urut Urgensi):*"]
        buttons: list[list[InlineKeyboardButton]] = []
        for t in tickets[:8]:
            dl = f" | Due: {t.deadline.strftime('%d %b %H:%M')}" if t.deadline else ""
            risk_icon = "🔴" if t.risk_score >= 55 else ("🟡" if t.risk_score >= 35 else "🟢")
            lines.append(
                f"{risk_icon} *{t.code}* — {t.title} (`{t.priority.value}`, {int(t.completion_ratio * 100)}%{dl})"
            )
            if t.needs_breakdown:
                buttons.append(
                    [InlineKeyboardButton(f"🔍 Breakdown {t.code}", callback_data=f"breakdown:{t.id}")]
                )
        await update.message.reply_text(
            "\n".join(lines), parse_mode="Markdown", reply_markup=self._build_call_keyboard(buttons)
        )

    async def _cmd_add(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        if await self._guard(update) is None or update.message is None:
            return
        raw = " ".join(context.args or []).strip()
        if not raw:
            await update.message.reply_text("Format: `/add <deskripsi tugas kamu>`", parse_mode="Markdown")
            return
        ticket, audit = await self._tickets.create_ticket(
            title=raw[:110],
            description=raw,
            priority=TicketPriority.HIGH if any(k in raw.lower() for k in ("urgent", "penting", "besok", "malam ini")) else TicketPriority.MEDIUM,
            source_channel="telegram",
            run_critical_audit=True,
            auto_breakdown=True,
        )
        steps = "\n".join(f"  {i + 1}. {s.title} (~{s.estimated_minutes}m)" for i, s in enumerate(ticket.subtasks))
        pushback_hdr = "🤨 *CRITICAL PUSHBACK*" if (audit and audit.assessment.should_pushback) else "✅ *PLAN AUDITED*"
        objections = "\n".join(f"• {o}" for o in (audit.assessment.objections if audit else []))
        proposals = "\n".join(f"• {p}" for p in (audit.assessment.counter_proposals if audit else []))
        msg = (
            f"{pushback_hdr} — *{ticket.code}* (Risk: {ticket.risk_score}/100)\n"
            f"*{ticket.title}*\n\n"
            + (f"*Catatan Kritis:*\n{objections}\n\n" if objections else "")
            + (f"*Saran Alternatif:*\n{proposals}\n\n" if proposals else "")
            + f"*Breakdown Langkah:*\n{steps}"
        )
        buttons = [
            [
                InlineKeyboardButton("✅ Tandai Selesai", callback_data=f"done:{ticket.id}"),
                InlineKeyboardButton("⚔️ Audit Ulang", callback_data=f"audit:{ticket.id}"),
            ]
        ]
        await update.message.reply_text(
            msg, parse_mode="Markdown", reply_markup=self._build_call_keyboard(buttons)
        )

    async def _cmd_audit(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        if await self._guard(update) is None or update.message is None:
            return
        ref = " ".join(context.args or []).strip()
        if not ref:
            await update.message.reply_text("Format: `/audit RIN-001`", parse_mode="Markdown")
            return
        out = await self._tickets.audit_and_breakdown_ticket(ref, schedule_reminders=False)
        if out is None:
            await update.message.reply_text(f"Ticket `{ref}` tidak ditemukan.", parse_mode="Markdown")
            return
        msg = (
            f"🤨 *Critical Audit {ref}* — Risk {out.assessment.risk_score}/100 ({out.assessment.verdict})\n\n"
            + "\n".join(f"• {o}" for o in out.assessment.objections or ["Tidak ada red flag besar."])
            + "\n\n*Rekomendasi:*\n"
            + "\n".join(f"• {p}" for p in out.assessment.counter_proposals)
        )
        await update.message.reply_text(msg, parse_mode="Markdown")

    async def _cmd_breakdown(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        if await self._guard(update) is None or update.message is None:
            return
        ref = " ".join(context.args or []).strip()
        if not ref:
            await update.message.reply_text("Format: `/breakdown RIN-001`", parse_mode="Markdown")
            return
        out = await self._tickets.audit_and_breakdown_ticket(ref, schedule_reminders=True)
        if out is None:
            await update.message.reply_text(f"Ticket `{ref}` tidak ditemukan.", parse_mode="Markdown")
            return
        steps = "\n".join(f"{s['order']}. {s['title']} (~{s['estimated_minutes']}m)" for s in out.subtask_plan)
        await update.message.reply_text(
            f"🧩 *Breakdown {ref}* ({len(out.reminder_plan)} reminder terjadwal):\n\n{steps}",
            parse_mode="Markdown",
        )

    async def _cmd_remind(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        if await self._guard(update) is None or update.message is None:
            return
        args = context.args or []
        if len(args) < 2 or not args[0].isdigit():
            await update.message.reply_text("Format: `/remind <menit> <pesan>` — contoh: `/remind 25 Review PR`", parse_mode="Markdown")
            return
        minutes = max(1, int(args[0]))
        msg_text = " ".join(args[1:])
        remind_at = datetime.now(UTC) + timedelta(minutes=minutes)
        rem = await self._reminders.schedule_reminder(
            title=f"Reminder: {msg_text[:40]}",
            message=msg_text,
            remind_at=remind_at,
            kind=ReminderKind.CUSTOM,
        )
        await update.message.reply_text(
            f"⏰ Siap! Reminder dipasang dalam *{minutes} menit* (`{rem.remind_at.strftime('%H:%M UTC')}`): _{msg_text}_",
            parse_mode="Markdown",
        )

    async def _cmd_brief(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        if await self._guard(update) is None or update.message is None:
            return
        triage = await self._tickets.run_daily_triage()
        prio_lines = "\n".join(
            f"• *{t['code']}* {t['title']} (`{t['priority']}`)" for t in triage.top_priorities
        ) or "_Belum ada ticket aktif._"
        warns = "\n".join(f"⚠️ {w}" for w in triage.critical_warnings)
        msg = (
            f"🧠 *{triage.headline}*\n\n"
            f"*Prioritas Utama:*\n{prio_lines}\n\n"
            f"👉 *Langkah Pertama:* {triage.recommended_first_action}"
            + (f"\n\n{warns}" if warns else "")
        )
        await update.message.reply_text(msg, parse_mode="Markdown", reply_markup=self._build_call_keyboard())

    async def _cmd_memory(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        if await self._guard(update) is None or update.message is None:
            return
        note = " ".join(context.args or []).strip()
        if not note:
            items = await self._memory.list_memories(limit=8)
            if not items:
                await update.message.reply_text("🧠 Belum ada memori tersimpan. Pakai `/memory <fakta/preferensi>`.", parse_mode="Markdown")
                return
            lines = [f"• [{m.category.value}] {m.content}" for m in items]
            await update.message.reply_text("🧠 *Memori Jangka Panjang:*\n" + "\n".join(lines), parse_mode="Markdown")
            return
        item = await self._memory.remember(content=note, category=MemoryCategory.PREFERENCE, importance=4)
        await update.message.reply_text(f"🧠 Tersimpan di memori jangka panjang: _{item.content}_", parse_mode="Markdown")

    async def _cmd_status(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        if await self._guard(update) is None or update.message is None:
            return
        active = await self._tickets.list_tickets(active_only=True)
        pending_rem = await self._reminders.list_reminders(status=ReminderStatus.PENDING)
        await update.message.reply_text(
            f"🤖 *{self._settings.assistant_name} Status*\n"
            f"• ADK Gemini Key: `{'Active' if self._settings.has_gemini_key else 'Local Fallback'}`\n"
            f"• Native AI Voice: `{self._settings.voice_engine}` (`{self._settings.gemini_live_voice}`)\n"
            f"• Active Tickets: `{len(active)}`\n"
            f"• Pending Reminders: `{len(pending_rem)}`",
            parse_mode="Markdown",
        )

    # ------------------------------------------------------------------
    # Conversational Text & Interactive Voice-to-Voice Handlers
    # ------------------------------------------------------------------

    async def _on_text_message(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        chat_id = await self._guard(update)
        if chat_id is None or update.message is None or not update.message.text:
            return
        result, audio = await self._chat.handle_text_turn(
            session_id=f"tg-{chat_id}",
            user_id=f"tg-{chat_id}",
            message=update.message.text,
            channel=ChannelType.TELEGRAM_TEXT,
            synthesize_voice=False,
        )
        emoji = _EMOTION_EMOJI.get(result.emotion, "✨")
        await update.message.reply_text(
            f"{emoji} {result.display_text}",
            reply_markup=self._build_call_keyboard(),
        )

    async def _on_voice_message(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        chat_id = await self._guard(update)
        if chat_id is None or update.message is None:
            return
        voice_obj = update.message.voice or update.message.audio
        if voice_obj is None:
            return

        tg_file = await voice_obj.get_file()
        buf = io.BytesIO()
        await tg_file.download_to_memory(out=buf)
        audio_bytes = buf.getvalue()
        mime = getattr(voice_obj, "mime_type", None) or "audio/ogg"

        transcript = await self._chat.transcribe_audio(
            audio_bytes, mime_type=mime, language=self._settings.assistant_language
        )
        if not transcript:
            await update.message.reply_text(
                "🎤 Aku menerima voice note kamu, tapi STT belum dikonfigurasi. "
                "Isi `GOOGLE_API_KEY`, `GROQ_API_KEY`, atau `OPENAI_API_KEY` di `.env` supaya aku bisa mendengar suaramu ya!"
            )
            return

        result, reply_audio = await self._chat.handle_text_turn(
            session_id=f"tg-{chat_id}",
            user_id=f"tg-{chat_id}",
            message=transcript,
            channel=ChannelType.TELEGRAM_VOICE,
            synthesize_voice=self._settings.telegram_voice_replies,
        )
        emoji = _EMOTION_EMOJI.get(result.emotion, "✨")
        caption = f"🎤 _\"{transcript}\"_\n\n{emoji} {result.display_text}"
        await update.message.reply_text(
            caption[:4000],
            parse_mode="Markdown",
            reply_markup=self._build_call_keyboard(),
        )
        if reply_audio is not None and reply_audio.audio_bytes:
            voice_stream = io.BytesIO(reply_audio.audio_bytes)
            voice_stream.name = "rin_reply.mp3"
            await update.message.reply_audio(
                audio=voice_stream,
                title=f"{self._settings.assistant_name} ({result.emotion.value})",
                performer=self._settings.assistant_name,
            )

    async def _on_callback(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        query = update.callback_query
        if query is None or not query.data:
            return
        await query.answer()
        parts = query.data.split(":")
        action = parts[0]

        if action == "breakdown" and len(parts) >= 2:
            out = await self._tickets.audit_and_breakdown_ticket(parts[1], schedule_reminders=True)
            if out:
                steps = "\n".join(f"{s['order']}. {s['title']} (~{s['estimated_minutes']}m)" for s in out.subtask_plan)
                await query.message.reply_text(f"🧩 Breakdown selesai:\n{steps}")  # type: ignore[union-attr]
        elif action == "audit" and len(parts) >= 2:
            out = await self._tickets.audit_and_breakdown_ticket(parts[1], schedule_reminders=False)
            if out:
                await query.message.reply_text(  # type: ignore[union-attr]
                    f"🤨 Risk {out.assessment.risk_score}/100 ({out.assessment.verdict})\n"
                    + "\n".join(f"• {o}" for o in out.assessment.objections or ["Rencana terlihat aman."])
                )
        elif action == "done" and len(parts) >= 2:
            updated = await self._tickets.update_ticket(parts[1], status=TicketStatus.DONE)
            if updated:
                await query.message.reply_text(f"🎉 Ticket {updated.code} ({updated.title}) ditandai SELESAI!")  # type: ignore[union-attr]
        elif action == "snooze" and len(parts) >= 3:
            rem = await self._reminders.snooze_reminder(parts[1], minutes=int(parts[2]))
            if rem:
                await query.message.reply_text(f"⏰ Reminder di-snooze {parts[2]} menit.")  # type: ignore[union-attr]
        elif action == "complete_reminder" and len(parts) >= 2:
            await self._reminders.update_status(parts[1], ReminderStatus.COMPLETED)
            await query.message.reply_text("✔️ Reminder ditutup.")  # type: ignore[union-attr]

    def status_summary(self) -> dict[str, Any]:
        return {
            "configured": self._settings.has_telegram_token,
            "running": self._running,
            "allowed_chat_ids_count": len(self._settings.allowed_telegram_chat_ids),
            "webapp_url": self._settings.telegram_webapp_url,
            "voice_replies": self._settings.telegram_voice_replies,
        }
