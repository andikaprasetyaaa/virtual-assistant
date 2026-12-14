"""LangGraph Stateful Cyclic Workflows with AsyncSqliteSaver Checkpointing.

Implements two production LangGraph StateGraphs:
1. Task Intake, Critical Pushback & Breakdown Graph:
   intake -> workload_audit -> critical_review -> [formulate_pushback?]
          -> step_breakdown -> deadline_and_reminders -> persist_plan
2. Daily Triage & Strategic Advice Graph:
   collect_context -> prioritize_and_warn -> compose_brief
"""

from __future__ import annotations

import json
import logging
import uuid
from contextlib import AsyncExitStack
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, Literal, TypedDict

from google import genai
from langgraph.checkpoint.sqlite.aio import AsyncSqliteSaver
from langgraph.graph import END, START, StateGraph

from rin_assistant.config import Settings
from rin_assistant.domain.entities.reminder import Reminder, ReminderKind, ReminderStatus
from rin_assistant.domain.entities.ticket import (
    CriticalAssessment,
    Subtask,
    Ticket,
    TicketPriority,
    TicketStatus,
)
from rin_assistant.domain.ports.agents import (
    DailyTriageOutput,
    TaskAuditWorkflowInput,
    TaskAuditWorkflowOutput,
    TaskAuditWorkflowPort,
)
from rin_assistant.domain.ports.repositories import (
    MemoryRepository,
    ReminderRepository,
    TicketRepository,
)
from rin_assistant.domain.services.pushback_policy import CriticalPushbackPolicy

logger = logging.getLogger(__name__)


class TaskAuditState(TypedDict, total=False):
    title: str
    description: str
    priority: str
    estimated_minutes: int
    deadline_iso: str | None
    source_channel: str
    persist_ticket: bool
    schedule_reminders: bool
    existing_ticket_id: str | None
    active_tickets_summary: list[dict[str, Any]]
    user_constraints: list[str]
    risk_score: int
    should_pushback: bool
    verdict: str
    objections: list[str]
    counter_proposals: list[str]
    recommended_next_step: str
    suggested_deadline_iso: str | None
    workload_summary: str
    advisor_message: str
    subtask_plan: list[dict[str, Any]]
    reminder_plan: list[dict[str, Any]]
    persisted_ticket_id: str | None
    workflow_trace: list[str]


class DailyTriageState(TypedDict, total=False):
    active_tickets: list[dict[str, Any]]
    overdue_count: int
    user_goals: list[str]
    headline: str
    top_priorities: list[dict[str, Any]]
    critical_warnings: list[str]
    breakdown_candidates: list[dict[str, Any]]
    recommended_first_action: str
    spoken_brief: str


class LangGraphTaskWorkflowEngine(TaskAuditWorkflowPort):
    """Compiles and runs stateful LangGraph workflows backed by AsyncSqliteSaver."""

    def __init__(
        self,
        *,
        settings: Settings,
        ticket_repo: TicketRepository,
        reminder_repo: ReminderRepository,
        memory_repo: MemoryRepository,
        checkpoint_db_path: Path | None = None,
    ) -> None:
        self._settings = settings
        self._tickets = ticket_repo
        self._reminders = reminder_repo
        self._memories = memory_repo
        self._checkpoint_path = checkpoint_db_path or settings.resolved_checkpoint_db
        self._policy = CriticalPushbackPolicy(
            strictness=settings.assistant_strictness,
            language=settings.assistant_language,
        )
        self._exit_stack: AsyncExitStack | None = None
        self._checkpointer: AsyncSqliteSaver | None = None
        self._audit_graph: Any = None
        self._triage_graph: Any = None

    async def initialize(self) -> None:
        if self._audit_graph is not None:
            return
        self._checkpoint_path.parent.mkdir(parents=True, exist_ok=True)
        self._exit_stack = AsyncExitStack()
        self._checkpointer = await self._exit_stack.enter_async_context(
            AsyncSqliteSaver.from_conn_string(str(self._checkpoint_path))
        )
        self._audit_graph = self._build_audit_graph().compile(checkpointer=self._checkpointer)
        self._triage_graph = self._build_triage_graph().compile(checkpointer=self._checkpointer)

    async def close(self) -> None:
        if self._exit_stack is not None:
            await self._exit_stack.aclose()
            self._exit_stack = None
            self._checkpointer = None
            self._audit_graph = None
            self._triage_graph = None

    # ------------------------------------------------------------------
    # Graph 1: Task Intake, Critical Pushback & Breakdown
    # ------------------------------------------------------------------

    def _build_audit_graph(self) -> StateGraph:
        builder = StateGraph(TaskAuditState)
        builder.add_node("intake", self._node_intake)
        builder.add_node("workload_audit", self._node_workload_audit)
        builder.add_node("critical_review", self._node_critical_review)
        builder.add_node("formulate_pushback", self._node_formulate_pushback)
        builder.add_node("step_breakdown", self._node_step_breakdown)
        builder.add_node("deadline_and_reminders", self._node_deadline_and_reminders)
        builder.add_node("persist_plan", self._node_persist_plan)

        builder.add_edge(START, "intake")
        builder.add_edge("intake", "workload_audit")
        builder.add_edge("workload_audit", "critical_review")
        builder.add_conditional_edges(
            "critical_review",
            self._route_after_review,
            {
                "pushback": "formulate_pushback",
                "proceed": "step_breakdown",
            },
        )
        builder.add_edge("formulate_pushback", "step_breakdown")
        builder.add_edge("step_breakdown", "deadline_and_reminders")
        builder.add_edge("deadline_and_reminders", "persist_plan")
        builder.add_edge("persist_plan", END)
        return builder

    @staticmethod
    def _route_after_review(state: TaskAuditState) -> Literal["pushback", "proceed"]:
        return "pushback" if state.get("should_pushback", False) else "proceed"

    async def _node_intake(self, state: TaskAuditState) -> dict[str, Any]:
        trace = list(state.get("workflow_trace", []))
        trace.append("intake")
        return {
            "title": state["title"].strip(),
            "description": state.get("description", "").strip(),
            "estimated_minutes": max(15, int(state.get("estimated_minutes", 90))),
            "workflow_trace": trace,
        }

    async def _node_workload_audit(self, state: TaskAuditState) -> dict[str, Any]:
        active = await self._tickets.list_tickets(active_only=True)
        existing_id = state.get("existing_ticket_id")
        peers = [t for t in active if t.id != existing_id]

        memories = await self._memories.search(
            f"deadline jadwal fokus constraint {state['title']}", limit=5
        )
        constraints = [m.content for m in memories]

        summary = [
            {
                "code": t.code,
                "title": t.title,
                "priority": t.priority.value,
                "estimated_minutes": t.estimated_minutes,
                "deadline": t.deadline.isoformat() if t.deadline else None,
                "overdue": t.is_overdue(),
            }
            for t in peers
        ]
        trace = [*state.get("workflow_trace", []), "workload_audit"]
        return {
            "active_tickets_summary": summary,
            "user_constraints": constraints,
            "workflow_trace": trace,
        }

    async def _node_critical_review(self, state: TaskAuditState) -> dict[str, Any]:
        active = await self._tickets.list_tickets(active_only=True)
        peers = [t for t in active if t.id != state.get("existing_ticket_id")]
        deadline = (
            datetime.fromisoformat(state["deadline_iso"])
            if state.get("deadline_iso")
            else None
        )
        assessment = self._policy.evaluate_task(
            title=state["title"],
            description=state.get("description", ""),
            priority=TicketPriority(state.get("priority", "medium")),
            estimated_minutes=int(state.get("estimated_minutes", 90)),
            deadline=deadline,
            active_tickets=peers,
        )
        trace = [*state.get("workflow_trace", []), f"critical_review(risk={assessment.risk_score})"]
        return {
            "risk_score": assessment.risk_score,
            "should_pushback": assessment.should_pushback,
            "verdict": assessment.verdict,
            "objections": assessment.objections,
            "counter_proposals": assessment.counter_proposals,
            "recommended_next_step": assessment.recommended_next_step,
            "suggested_deadline_iso": (
                assessment.suggested_deadline.isoformat() if assessment.suggested_deadline else None
            ),
            "workload_summary": assessment.workload_summary,
            "workflow_trace": trace,
        }

    async def _node_formulate_pushback(self, state: TaskAuditState) -> dict[str, Any]:
        objections = state.get("objections", [])
        proposals = state.get("counter_proposals", [])
        trace = [*state.get("workflow_trace", []), "formulate_pushback"]

        # Optional Gemini enrichment for sharp, natural Haerin-style devil's advocate phrasing
        advisor_msg = await self._maybe_llm_critique(state)
        if not advisor_msg:
            if self._settings.assistant_language == "id":
                obj_lines = "\n".join(f"- {o}" for o in objections) or "- Beban kerja saat ini sedang padat."
                prop_lines = "\n".join(f"- {p}" for p in proposals)
                advisor_msg = (
                    f"[face:skeptical][anim:shake_head] Tunggu dulu, aku harus jujur soal '{state['title']}'. "
                    f"Risk score rencana ini {state.get('risk_score', 60)}/100:\n{obj_lines}\n\n"
                    f"[face:thinking] Saran alternatif yang lebih sehat:\n{prop_lines}"
                )
            else:
                obj_lines = "\n".join(f"- {o}" for o in objections)
                prop_lines = "\n".join(f"- {p}" for p in proposals)
                advisor_msg = (
                    f"[face:skeptical][anim:shake_head] Hold on — I need to push back on '{state['title']}' "
                    f"(risk {state.get('risk_score', 60)}/100):\n{obj_lines}\n\n"
                    f"[face:thinking] Smarter options:\n{prop_lines}"
                )
        return {
            "advisor_message": advisor_msg,
            "workflow_trace": trace,
        }

    async def _node_step_breakdown(self, state: TaskAuditState) -> dict[str, Any]:
        llm_steps = await self._maybe_llm_breakdown(state)
        if llm_steps:
            plan = llm_steps
        else:
            raw_steps = self._policy.generate_atomic_breakdown(
                title=state["title"],
                description=state.get("description", ""),
                estimated_minutes=int(state.get("estimated_minutes", 90)),
            )
            plan = [
                {"order": idx + 1, "title": step_title, "estimated_minutes": mins}
                for idx, (step_title, mins) in enumerate(raw_steps)
            ]

        advisor_msg = state.get("advisor_message", "")
        if not advisor_msg:
            if self._settings.assistant_language == "id":
                advisor_msg = (
                    f"[face:happy][anim:nod] Rencana '{state['title']}' kelihatan solid "
                    f"(risk {state.get('risk_score', 20)}/100). Aku sudah pecah jadi {len(plan)} langkah taktis "
                    f"biar kamu tinggal eksekusi langkah pertama sekarang."
                )
            else:
                advisor_msg = (
                    f"[face:happy][anim:nod] '{state['title']}' looks feasible "
                    f"(risk {state.get('risk_score', 20)}/100). I broke it into {len(plan)} actionable steps."
                )
        trace = [*state.get("workflow_trace", []), f"step_breakdown(steps={len(plan)})"]
        return {
            "subtask_plan": plan,
            "advisor_message": advisor_msg,
            "workflow_trace": trace,
        }

    async def _node_deadline_and_reminders(self, state: TaskAuditState) -> dict[str, Any]:
        now = datetime.now(UTC)
        deadline_iso = state.get("deadline_iso") or state.get("suggested_deadline_iso")
        reminders: list[dict[str, Any]] = []

        if state.get("schedule_reminders", True):
            # 1. Start-execution check-in nudge
            reminders.append(
                {
                    "title": f"Start Step #1: {state['title']}",
                    "message": (
                        f"Waktunya mulai langkah pertama untuk '{state['title']}': "
                        f"{state['subtask_plan'][0]['title'] if state.get('subtask_plan') else 'Review target'}."
                    ),
                    "remind_at": (now + timedelta(minutes=45)).isoformat(),
                    "kind": ReminderKind.FOLLOW_UP.value,
                }
            )
            if deadline_iso:
                dl = datetime.fromisoformat(deadline_iso)
                if dl.tzinfo is None:
                    dl = dl.replace(tzinfo=UTC)
                if dl - now > timedelta(hours=26):
                    reminders.append(
                        {
                            "title": f"H-1 Deadline: {state['title']}",
                            "message": f"Reminder H-1: '{state['title']}' jatuh tempo besok. Cek subtask yang masih belum beres ya!",
                            "remind_at": (dl - timedelta(hours=24)).isoformat(),
                            "kind": ReminderKind.DEADLINE.value,
                        }
                    )
                if dl - now > timedelta(hours=4):
                    reminders.append(
                        {
                            "title": f"3 Hours Left: {state['title']}",
                            "message": f"Deadline '{state['title']}' tinggal 3 jam lagi. Fokus selesaikan deliverable inti sekarang!",
                            "remind_at": (dl - timedelta(hours=3)).isoformat(),
                            "kind": ReminderKind.DEADLINE.value,
                        }
                    )

        trace = [*state.get("workflow_trace", []), f"deadline_and_reminders(count={len(reminders)})"]
        return {
            "reminder_plan": reminders,
            "workflow_trace": trace,
        }

    async def _node_persist_plan(self, state: TaskAuditState) -> dict[str, Any]:
        trace = [*state.get("workflow_trace", []), "persist_plan"]
        if not state.get("persist_ticket", True):
            return {"persisted_ticket_id": None, "workflow_trace": trace}

        now = datetime.now(UTC)
        deadline = (
            datetime.fromisoformat(state["deadline_iso"])
            if state.get("deadline_iso")
            else None
        )
        critique_summary = " | ".join(state.get("objections", [])) or "Feasible plan."

        existing_id = state.get("existing_ticket_id")
        ticket: Ticket | None = (
            await self._tickets.get_by_id(existing_id) if existing_id else None
        )

        if ticket is None:
            code = await self._tickets.next_ticket_code()
            ticket_id = uuid.uuid4().hex
            subtasks = [
                Subtask(
                    id=uuid.uuid4().hex,
                    ticket_id=ticket_id,
                    title=step["title"],
                    estimated_minutes=int(step.get("estimated_minutes", 30)),
                    order_index=idx,
                )
                for idx, step in enumerate(state.get("subtask_plan", []))
            ]
            ticket = Ticket(
                id=ticket_id,
                code=code,
                title=state["title"],
                description=state.get("description", ""),
                status=TicketStatus.TODO,
                priority=TicketPriority(state.get("priority", "medium")),
                deadline=deadline,
                estimated_minutes=int(state.get("estimated_minutes", 90)),
                subtasks=subtasks,
                risk_score=int(state.get("risk_score", 0)),
                critique_notes=critique_summary,
                source_channel=state.get("source_channel", "web"),
                created_at=now,
                updated_at=now,
            )
            await self._tickets.create(ticket)
        else:
            ticket.risk_score = int(state.get("risk_score", ticket.risk_score))
            ticket.critique_notes = critique_summary
            await self._tickets.update(ticket)
            subtasks = [
                Subtask(
                    id=uuid.uuid4().hex,
                    ticket_id=ticket.id,
                    title=step["title"],
                    estimated_minutes=int(step.get("estimated_minutes", 30)),
                    order_index=idx,
                )
                for idx, step in enumerate(state.get("subtask_plan", []))
            ]
            await self._tickets.replace_subtasks(ticket.id, subtasks)

        # Persist reminders linked to this ticket
        for r in state.get("reminder_plan", []):
            await self._reminders.create(
                Reminder(
                    id=uuid.uuid4().hex,
                    ticket_id=ticket.id,
                    title=r["title"],
                    message=r["message"],
                    remind_at=datetime.fromisoformat(r["remind_at"]),
                    kind=ReminderKind(r["kind"]),
                    status=ReminderStatus.PENDING,
                )
            )

        return {"persisted_ticket_id": ticket.id, "workflow_trace": trace}

    async def run_task_audit(self, request: TaskAuditWorkflowInput) -> TaskAuditWorkflowOutput:
        await self.initialize()
        initial: TaskAuditState = {
            "title": request.title,
            "description": request.description,
            "priority": request.priority.value,
            "estimated_minutes": request.estimated_minutes,
            "deadline_iso": request.deadline.isoformat() if request.deadline else None,
            "source_channel": request.source_channel,
            "persist_ticket": request.persist_ticket,
            "schedule_reminders": request.schedule_reminders,
            "existing_ticket_id": request.existing_ticket_id,
            "workflow_trace": [],
        }
        config = {"configurable": {"thread_id": request.thread_id}}
        final_state: TaskAuditState = await self._audit_graph.ainvoke(initial, config)

        ticket: Ticket | None = None
        if final_state.get("persisted_ticket_id"):
            ticket = await self._tickets.get_by_id(final_state["persisted_ticket_id"])

        suggested_dl = (
            datetime.fromisoformat(final_state["suggested_deadline_iso"])
            if final_state.get("suggested_deadline_iso")
            else None
        )
        assessment = CriticalAssessment(
            risk_score=int(final_state.get("risk_score", 0)),
            should_pushback=bool(final_state.get("should_pushback", False)),
            verdict=str(final_state.get("verdict", "approved")),
            objections=list(final_state.get("objections", [])),
            counter_proposals=list(final_state.get("counter_proposals", [])),
            recommended_next_step=str(final_state.get("recommended_next_step", "")),
            suggested_deadline=suggested_dl,
            workload_summary=str(final_state.get("workload_summary", "")),
        )
        return TaskAuditWorkflowOutput(
            assessment=assessment,
            subtask_plan=list(final_state.get("subtask_plan", [])),
            reminder_plan=list(final_state.get("reminder_plan", [])),
            ticket=ticket,
            advisor_message=str(final_state.get("advisor_message", "")),
            workflow_trace=list(final_state.get("workflow_trace", [])),
        )

    # ------------------------------------------------------------------
    # Graph 2: Daily Triage & Strategic Advice
    # ------------------------------------------------------------------

    def _build_triage_graph(self) -> StateGraph:
        builder = StateGraph(DailyTriageState)
        builder.add_node("collect_context", self._triage_collect)
        builder.add_node("prioritize_and_warn", self._triage_prioritize)
        builder.add_node("compose_brief", self._triage_compose)
        builder.add_edge(START, "collect_context")
        builder.add_edge("collect_context", "prioritize_and_warn")
        builder.add_edge("prioritize_and_warn", "compose_brief")
        builder.add_edge("compose_brief", END)
        return builder

    async def _triage_collect(self, state: DailyTriageState) -> dict[str, Any]:
        active = await self._tickets.list_tickets(active_only=True)
        sorted_tickets = sorted(active, key=lambda t: -t.urgency_score())
        overdue_count = sum(1 for t in sorted_tickets if t.is_overdue())
        goals = await self._memories.search("goal prioritas target kerja", limit=4)
        return {
            "active_tickets": [
                {
                    "id": t.id,
                    "code": t.code,
                    "title": t.title,
                    "priority": t.priority.value,
                    "status": t.status.value,
                    "urgency": t.urgency_score(),
                    "overdue": t.is_overdue(),
                    "needs_breakdown": t.needs_breakdown,
                    "estimated_minutes": t.estimated_minutes,
                    "deadline": t.deadline.isoformat() if t.deadline else None,
                    "next_subtask": next((s.title for s in t.subtasks if not s.is_done), None),
                }
                for t in sorted_tickets
            ],
            "overdue_count": overdue_count,
            "user_goals": [g.content for g in goals],
        }

    async def _triage_prioritize(self, state: DailyTriageState) -> dict[str, Any]:
        tickets = state.get("active_tickets", [])
        top3 = tickets[:3]
        warnings: list[str] = []
        breakdown_candidates = [t for t in tickets if t.get("needs_breakdown")][:3]

        overdue_count = int(state.get("overdue_count", 0))
        if overdue_count > 0:
            warnings.append(
                f"Ada {overdue_count} ticket overdue yang perlu langsung kamu selesaikan atau jadwalkan ulang secara sadar."
            )
        total_hours = sum(int(t["estimated_minutes"]) for t in tickets) / 60.0
        if total_hours > 12:
            warnings.append(
                f"Total backlog aktif sudah ~{total_hours:.1f} jam. Tolak tugas baru yang tidak kritis dulu hari ini."
            )
        if breakdown_candidates:
            codes = ", ".join(c["code"] for c in breakdown_candidates)
            warnings.append(
                f"Ticket {codes} masih terlalu besar & belum dipecah jadi subtask — rawan ditunda."
            )

        if top3:
            lead = top3[0]
            next_sub = lead.get("next_subtask") or f"kerjakan blok fokus 30 menit untuk {lead['title']}"
            first_action = f"Fokus pertama: {lead['code']} ({lead['title']}) — {next_sub}."
        else:
            first_action = "Backlog kamu bersih! Tentukan 1 target bernilai tinggi untuk hari ini."

        return {
            "top_priorities": top3,
            "critical_warnings": warnings,
            "breakdown_candidates": breakdown_candidates,
            "recommended_first_action": first_action,
        }

    async def _triage_compose(self, state: DailyTriageState) -> dict[str, Any]:
        top = state.get("top_priorities", [])
        warnings = state.get("critical_warnings", [])
        first_action = state.get("recommended_first_action", "")

        if not top:
            headline = "Semua tugas bersih — siap menyusun prioritas baru."
            spoken = (
                "Halo! Daftar ticket aktif kamu masih kosong. Ceritakan apa target penting kamu "
                "hari ini, nanti aku bantu cek realistis nggaknya dan pecah jadi langkah kecil."
            )
        else:
            headline = f"Top {len(top)} Prioritas Aktif ({state.get('overdue_count', 0)} Overdue)"
            top_names = ", ".join(f"{t['code']} {t['title']}" for t in top)
            warn_part = f" Perhatian kritis: {warnings[0]}" if warnings else ""
            spoken = (
                f"Ini ringkasan prioritas kamu hari ini. Fokus utamanya ada di {top_names}. "
                f"{first_action}{warn_part}"
            )
        return {"headline": headline, "spoken_brief": spoken}

    async def run_daily_triage(self, thread_id: str = "daily-triage") -> DailyTriageOutput:
        await self.initialize()
        config = {"configurable": {"thread_id": thread_id}}
        final_state: DailyTriageState = await self._triage_graph.ainvoke({}, config)
        return DailyTriageOutput(
            headline=str(final_state.get("headline", "Daily Triage")),
            top_priorities=list(final_state.get("top_priorities", [])),
            critical_warnings=list(final_state.get("critical_warnings", [])),
            breakdown_candidates=list(final_state.get("breakdown_candidates", [])),
            recommended_first_action=str(final_state.get("recommended_first_action", "")),
            spoken_brief=str(final_state.get("spoken_brief", "")),
        )

    # ------------------------------------------------------------------
    # Optional Gemini LLM Refiners (gracefully degrade when no API key)
    # ------------------------------------------------------------------

    async def _maybe_llm_critique(self, state: TaskAuditState) -> str | None:
        if not self._settings.has_gemini_key:
            return None
        try:
            client = genai.Client(api_key=self._settings.google_api_key)
            prompt = (
                f"Kamu adalah {self._settings.assistant_name}, asisten virtual agentic yang tajam, jujur, "
                "kalem tapi berani memberi penolakan kritis konstruktif (bukan yes-man).\n"
                f"Tugas: {state['title']}\nDeskripsi: {state.get('description', '')}\n"
                f"Risk score: {state.get('risk_score')}/100\n"
                f"Temuan objektif: {json.dumps(state.get('objections', []), ensure_ascii=False)}\n"
                f"Usulan alternatif: {json.dumps(state.get('counter_proposals', []), ensure_ascii=False)}\n"
                "Tulis penolakan kritis singkat (maks 4 kalimat, bahasa Indonesia natural conversational) "
                "diawali tag [face:skeptical][anim:shake_head] lalu akhiri dengan usulan konkret."
            )
            resp = await client.aio.models.generate_content(
                model=self._settings.adk_advisor_model,
                contents=prompt,
            )
            return (resp.text or "").strip() or None
        except Exception:
            logger.debug("Falling back to deterministic critical pushback phrasing", exc_info=True)
            return None

    async def _maybe_llm_breakdown(self, state: TaskAuditState) -> list[dict[str, Any]] | None:
        if not self._settings.has_gemini_key:
            return None
        try:
            client = genai.Client(api_key=self._settings.google_api_key)
            prompt = (
                f"Pecah tugas berikut menjadi 3-5 subtask atomik (15-60 menit per langkah) dalam bahasa Indonesia.\n"
                f"Judul: {state['title']}\nDeskripsi: {state.get('description', '')}\n"
                f"Total estimasi: {state.get('estimated_minutes', 90)} menit.\n"
                'Kembalikan HANYA JSON array valid: [{"order": 1, "title": "...", "estimated_minutes": 30}]'
            )
            resp = await client.aio.models.generate_content(
                model=self._settings.adk_model,
                contents=prompt,
            )
            text = (resp.text or "").strip()
            start = text.find("[")
            end = text.rfind("]")
            if start == -1 or end == -1:
                return None
            parsed = json.loads(text[start : end + 1])
            if not isinstance(parsed, list) or not parsed:
                return None
            return [
                {
                    "order": idx + 1,
                    "title": str(item.get("title", f"Step {idx + 1}")),
                    "estimated_minutes": max(10, int(item.get("estimated_minutes", 30))),
                }
                for idx, item in enumerate(parsed[:6])
            ]
        except Exception:
            logger.debug("Falling back to deterministic task breakdown", exc_info=True)
            return None
