"""Intelligent Local Agentic Fallback when GOOGLE_API_KEY is not yet configured.

Still executes REAL Clean Architecture Use Cases, SQLite Ticketing, LangGraph
Critical Pushback & Task Breakdown, Proactive Reminders, Memory, and RAG Search
so the user can test every workflow immediately before pasting API keys.
"""

from __future__ import annotations

import re
from datetime import UTC, datetime, timedelta

from rin_assistant.application.use_cases.memory_knowledge import MemoryAndKnowledgeUseCase
from rin_assistant.application.use_cases.reminders import ManageRemindersUseCase
from rin_assistant.application.use_cases.tickets import ManageTicketsUseCase
from rin_assistant.config import Settings
from rin_assistant.domain.entities.conversation import AgentTurnResult, ChannelType
from rin_assistant.domain.entities.memory import MemoryCategory
from rin_assistant.domain.entities.reminder import ReminderKind
from rin_assistant.domain.entities.ticket import TicketPriority, TicketStatus
from rin_assistant.domain.services.avatar_tag_parser import AvatarTagParser

_TICKET_CODE_RE = re.compile(r"\bRIN-\d+\b", re.IGNORECASE)
_MINUTES_RE = re.compile(r"(\d+)\s*(menit|mnt|min|minutes?)", re.IGNORECASE)
_HOURS_RE = re.compile(r"(\d+)\s*(jam|hours?|hrs?)", re.IGNORECASE)


class LocalAgenticFallbackReasoner:
    """Deterministic intent router exercising real LangGraph + SQLite skills without an LLM key."""

    def __init__(
        self,
        *,
        settings: Settings,
        tickets_uc: ManageTicketsUseCase,
        reminders_uc: ManageRemindersUseCase,
        memory_uc: MemoryAndKnowledgeUseCase,
    ) -> None:
        self._settings = settings
        self._tickets = tickets_uc
        self._reminders = reminders_uc
        self._memory = memory_uc

    async def run_turn(
        self,
        *,
        session_id: str,
        user_id: str,
        user_message: str,
        channel: ChannelType,
    ) -> AgentTurnResult:
        text = user_message.strip()
        lower = text.lower()
        trace: list[str] = ["local_agentic_router"]
        created_ids: list[str] = []
        reminder_ids: list[str] = []
        critique = None

        # 1. Remember personal preference/fact
        if any(k in lower for k in ("ingat ", "catat preferensi", "remember ", "simpan memori")):
            cleaned = re.sub(
                r"^(tolong\s+)?(ingat|catat preferensi|remember|simpan memori)\s*(bahwa|kalau|that)?\s*",
                "",
                text,
                flags=re.IGNORECASE,
            ).strip()
            mem = await self._memory.remember(
                content=cleaned or text,
                category=MemoryCategory.PREFERENCE,
                importance=4,
                user_id=user_id,
            )
            trace.append("skill:long_term_memory.remember")
            raw = (
                f"[face:warm][anim:nod] Oke, sudah aku simpan di memori jangka panjangku: "
                f"\"{mem.content}\". Nanti aku jadikan pertimbangan setiap kali kasih saran atau audit jadwal kamu ya."
            )

        # 2. Schedule explicit reminder
        elif any(k in lower for k in ("ingatkan", "reminder", "remind me", "pasang notif")):
            mins = self._extract_duration_minutes(lower, default=30)
            remind_at = datetime.now(UTC) + timedelta(minutes=mins)
            rem = await self._reminders.schedule_reminder(
                title=f"Reminder: {text[:45]}",
                message=text,
                remind_at=remind_at,
                kind=ReminderKind.CUSTOM,
            )
            reminder_ids.append(rem.id)
            trace.append("skill:reminders.schedule")
            raw = (
                f"[face:happy][anim:nod] Siap! Aku sudah pasang reminder dalam {mins} menit "
                f"(pukul {remind_at.strftime('%H:%M UTC')}). Notifikasinya bakal masuk ke Web Call dan Telegram kamu."
            )

        # 3. Breakdown / Audit specific existing ticket
        elif any(k in lower for k in ("breakdown", "pecah", "audit", "kritik", "review")) and _TICKET_CODE_RE.search(text):
            code = _TICKET_CODE_RE.search(text).group(0).upper()  # type: ignore[union-attr]
            out = await self._tickets.audit_and_breakdown_ticket(code, schedule_reminders=True)
            trace.append(f"langgraph:task_audit({code})")
            if out is None:
                raw = f"[face:thinking][anim:tilt] Hmm, aku nggak nemu ticket dengan kode {code}. Coba cek daftar ticket aktif dulu ya."
            else:
                critique = out.assessment
                steps_txt = "\n".join(
                    f"{s['order']}. {s['title']} (~{s['estimated_minutes']}m)"
                    for s in out.subtask_plan
                )
                raw = f"{out.advisor_message}\n\nLangkah breakdown untuk **{code}**:\n{steps_txt}"

        # 4. Mark ticket done
        elif any(k in lower for k in ("selesai", "done", "tutup ticket", "kelar")) and _TICKET_CODE_RE.search(text):
            code = _TICKET_CODE_RE.search(text).group(0).upper()  # type: ignore[union-attr]
            updated = await self._tickets.update_ticket(code, status=TicketStatus.DONE)
            trace.append(f"skill:ticketing.done({code})")
            if updated:
                raw = (
                    f"[face:proud][anim:clap] Keren! Ticket **{updated.code}** ({updated.title}) "
                    "sudah aku tandai selesai. Mau lanjut evaluasi prioritas berikutnya?"
                )
            else:
                raw = f"[face:thinking][anim:tilt] Ticket {code} nggak ketemu nih."

        # 5. Create new task with LangGraph critical pushback + breakdown
        elif any(
            k in lower
            for k in (
                "buat tugas",
                "tambah tugas",
                "tambah task",
                "buat ticket",
                "add task",
                "create ticket",
                "deadline",
                "kerjakan",
                "harus selesai",
            )
        ):
            priority = (
                TicketPriority.CRITICAL
                if any(k in lower for k in ("kritis", "critical", "urgent", "sekarang", "malam ini"))
                else TicketPriority.HIGH
                if any(k in lower for k in ("penting", "high", "besok", "asap"))
                else TicketPriority.MEDIUM
            )
            deadline = self._infer_deadline(lower)
            est_mins = self._infer_estimated_minutes(lower)
            title = self._extract_clean_title(text)
            ticket, audit = await self._tickets.create_ticket(
                title=title,
                description=text,
                priority=priority,
                deadline=deadline,
                estimated_minutes=est_mins,
                source_channel=channel.value,
                run_critical_audit=True,
                auto_breakdown=True,
            )
            created_ids.append(ticket.id)
            trace.append(f"langgraph:task_audit_and_breakdown({ticket.code})")
            if audit:
                critique = audit.assessment
                steps_txt = "\n".join(
                    f"{s['order']}. {s['title']} (~{s['estimated_minutes']}m)"
                    for s in audit.subtask_plan
                )
                raw = (
                    f"{audit.advisor_message}\n\n"
                    f"Ticket **{ticket.code}** sudah tercatat (Risk Score: {audit.assessment.risk_score}/100).\n"
                    f"Breakdown langkah:\n{steps_txt}"
                )
            else:
                raw = f"[face:happy][anim:nod] Ticket **{ticket.code}** ({ticket.title}) sudah kubuat."

        # 6. Daily triage / next steps / list tasks
        elif any(
            k in lower
            for k in (
                "tugas",
                "task",
                "ticket",
                "prioritas",
                "harus aku lakukan",
                "step apa",
                "langkah selanjutnya",
                "brief",
                "jadwal",
            )
        ):
            triage = await self._tickets.run_daily_triage()
            trace.append("langgraph:daily_triage")
            if not triage.top_priorities:
                raw = (
                    f"[face:warm][anim:tilt] {triage.spoken_brief} "
                    "(Catatan: isi `GOOGLE_API_KEY` di `.env` kapan saja untuk mengaktifkan penalaran penuh Google ADK Gemini.)"
                )
            else:
                lines = [
                    f"- **{t['code']}** {t['title']} ({t['priority']}, urgency {t['urgency']})"
                    for t in triage.top_priorities
                ]
                warn = (
                    "\n\n⚠️ Peringatan Kritis:\n"
                    + "\n".join(f"- {w}" for w in triage.critical_warnings)
                    if triage.critical_warnings
                    else ""
                )
                face = "[face:concerned][anim:tilt]" if triage.critical_warnings else "[face:thinking][anim:nod]"
                raw = (
                    f"{face} **{triage.headline}**\n"
                    + "\n".join(lines)
                    + f"\n\n👉 {triage.recommended_first_action}{warn}"
                )

        # 7. Knowledge base search
        elif any(k in lower for k in ("cari di knowledge", "dokumen", "knowledge", "sop", "cek catatan")):
            chunks = await self._memory.search_knowledge(text, limit=3)
            trace.append("skill:knowledge_base.search")
            if chunks:
                excerpts = "\n".join(f"- [{c.document_title}] {c.content[:180]}" for c in chunks)
                raw = f"[face:thinking][anim:nod] Ini info paling relevan dari Knowledge Base kamu:\n{excerpts}"
            else:
                raw = (
                    "[face:warm][anim:tilt] Knowledge Base kamu belum punya dokumen yang cocok untuk itu. "
                    "Kamu bisa tambahkan file `.md`/`.txt` ke folder `knowledge/` atau upload lewat tab Knowledge ya."
                )

        # 8. Natural greeting / general companion conversation
        else:
            active = await self._tickets.list_tickets(active_only=True)
            name = self._settings.assistant_name
            if any(k in lower for k in ("halo", "hai", "hello", "hi", "pagi", "siang", "malam")):
                raw = (
                    f"[face:happy][anim:wave] Hai! Aku {name}, asisten agentic kamu. "
                    f"Saat ini ada {len(active)} ticket aktif. Ceritain apa target atau tugas kamu hari ini — "
                    "aku bakal bantu breakdown, pasang deadline realistis, dan jujur ngingetin kalau rencanamu terlalu nekat!"
                )
            else:
                raw = (
                    "[face:warm][anim:tilt] Aku dengar kok! Kamu bisa bilang misal: "
                    "'Tambah tugas deploy backend malam ini', 'Apa step yang harus aku lakukan sekarang?', "
                    "'Breakdown RIN-001', atau 'Ingatkan aku 20 menit lagi cek progress'. "
                    "Kalau mau obrolan bebas penuh dengan Google ADK Gemini, tinggal isi `GOOGLE_API_KEY` di file `.env` ya!"
                )

        parsed = AvatarTagParser.parse(raw)
        return AgentTurnResult(
            session_id=session_id,
            display_text=parsed.display_text,
            spoken_text=parsed.spoken_text,
            emotion=parsed.primary_emotion,
            animation=parsed.primary_animation,
            cues=parsed.cues,
            critique=critique,
            created_ticket_ids=created_ids,
            scheduled_reminder_ids=reminder_ids,
            tool_trace=trace,
            engine_used="langgraph+local_router (set GOOGLE_API_KEY for full ADK)",
        )

    @staticmethod
    def _extract_duration_minutes(lower: str, default: int = 30) -> int:
        m = _MINUTES_RE.search(lower)
        if m:
            return max(1, int(m.group(1)))
        h = _HOURS_RE.search(lower)
        if h:
            return max(15, int(h.group(1)) * 60)
        return default

    @staticmethod
    def _infer_deadline(lower: str) -> datetime | None:
        now = datetime.now(UTC)
        if any(k in lower for k in ("malam ini", "hari ini", "tonight", "today", "2 jam")):
            return now + timedelta(hours=3)
        if any(k in lower for k in ("besok", "tomorrow")):
            return now + timedelta(days=1)
        if any(k in lower for k in ("lusa", "2 hari")):
            return now + timedelta(days=2)
        if any(k in lower for k in ("minggu ini", "this week")):
            return now + timedelta(days=5)
        return None

    @staticmethod
    def _infer_estimated_minutes(lower: str) -> int:
        if any(k in lower for k in ("semua", "lengkap", "full", "sistem", "migrasi", "arsitektur")):
            return 240
        if any(k in lower for k in ("presentasi", "fitur", "feature", "api", "laporan")):
            return 120
        return 90

    @staticmethod
    def _extract_clean_title(text: str) -> str:
        cleaned = re.sub(
            r"^(tolong\s+)?(buat|tambah|add|create)\s+(tugas|task|ticket)\s*:?\s*",
            "",
            text,
            flags=re.IGNORECASE,
        ).strip()
        return (cleaned or text)[:110]
