"""Google ADK Multi-Agent Orchestrator implementing AgentOrchestratorPort.

Architecture:
- `root_orchestrator` (Rin persona + ChatdollKit `[face:...]` / `[anim:...]` director)
  ├── `task_ticket_agent`      (Ticketing CRUD & status management)
  ├── `critical_advisor_agent` (Devil's advocate audits & daily triage via LangGraph)
  ├── `breakdown_planner_agent`(Atomic task breakdown & proactive reminders via LangGraph)
  ├── `knowledge_memory_agent` (Long-term personal memory & RAG knowledge search)
  └── `system_integrator_agent`(Modular skills & external Webhook/MCP connectors)

Uses `google.adk.agents.LlmAgent`, `Runner`, `InMemorySessionService`, and
`SQLiteADKMemoryService(BaseMemoryService)`. Automatically falls back to
`LocalAgenticFallbackReasoner` if `GOOGLE_API_KEY` is not yet set in `.env`.
"""

from __future__ import annotations

import logging
import os
from datetime import UTC, datetime, timedelta
from typing import Any

from google.adk.agents import LlmAgent
from google.adk.runners import Runner
from google.adk.sessions import InMemorySessionService
from google.genai import types

from rin_assistant.application.use_cases.knowledge_graph import KnowledgeGraphUseCase
from rin_assistant.application.use_cases.memory_knowledge import MemoryAndKnowledgeUseCase
from rin_assistant.application.use_cases.reminders import ManageRemindersUseCase
from rin_assistant.application.use_cases.tickets import ManageTicketsUseCase
from rin_assistant.config import Settings
from rin_assistant.domain.entities.conversation import AgentTurnResult, ChannelType
from rin_assistant.domain.entities.memory import MemoryCategory
from rin_assistant.domain.entities.reminder import ReminderKind
from rin_assistant.domain.entities.ticket import TicketPriority, TicketStatus
from rin_assistant.domain.ports.agents import AgentOrchestratorPort
from rin_assistant.domain.ports.repositories import MemoryRepository
from rin_assistant.domain.services.avatar_tag_parser import AvatarTagParser
from rin_assistant.infrastructure.agents.adk.fallback_reasoner import (
    LocalAgenticFallbackReasoner,
)
from rin_assistant.infrastructure.agents.adk.memory_service import SQLiteADKMemoryService
from rin_assistant.infrastructure.skills.registry import ConnectorRegistry, SkillRegistry

logger = logging.getLogger(__name__)

APP_NAME = "rin_virtual_assistant"


class GoogleADKOrchestrator(AgentOrchestratorPort):
    """Production Google ADK multi-agent orchestrator bridged to LangGraph & Clean Skills."""

    def __init__(
        self,
        *,
        settings: Settings,
        tickets_uc: ManageTicketsUseCase,
        reminders_uc: ManageRemindersUseCase,
        memory_uc: MemoryAndKnowledgeUseCase,
        memory_repo: MemoryRepository,
        skill_registry: SkillRegistry,
        connector_registry: ConnectorRegistry,
        graph_uc: KnowledgeGraphUseCase | None = None,
    ) -> None:
        self._settings = settings
        self._tickets = tickets_uc
        self._reminders = reminders_uc
        self._memory = memory_uc
        self._skills = skill_registry
        self._connectors = connector_registry
        self._graph = graph_uc

        self._session_service = InMemorySessionService()
        self._memory_service = SQLiteADKMemoryService(memory_repo)
        self._fallback = LocalAgenticFallbackReasoner(
            settings=settings,
            tickets_uc=tickets_uc,
            reminders_uc=reminders_uc,
            memory_uc=memory_uc,
        )

        # Track tool calls made during the active turn for observability
        self._turn_tool_trace: list[str] = []
        self._turn_created_tickets: list[str] = []
        self._turn_created_reminders: list[str] = []

        self._root_agent = self._build_agent_hierarchy()
        self._runner = Runner(
            app_name=APP_NAME,
            agent=self._root_agent,
            session_service=self._session_service,
            memory_service=self._memory_service,
            auto_create_session=True,
        )

    def _build_agent_hierarchy(self) -> LlmAgent:
        name = self._settings.assistant_name
        model = self._settings.adk_model
        advisor_model = self._settings.adk_advisor_model
        lang_hint = (
            "Always detect and respond in the EXACT language the user uses (English -> natural conversational English, "
            "Indonesian -> warm casual-polite aku/kamu Indonesian, Korean/Japanese -> matching language, or natural bilingual mix). "
            f"Default to {'Indonesian' if self._settings.assistant_language == 'id' else 'English'} only when ambiguous."
        )

        # ---- ADK Function Tools wrapping Clean Architecture Use Cases ----

        async def list_active_tickets() -> dict[str, Any]:
            """List all active tasks/tickets sorted by urgency score."""
            self._turn_tool_trace.append("tool:list_active_tickets")
            items = await self._tickets.list_tickets(active_only=True)
            return {
                "count": len(items),
                "tickets": [
                    {
                        "code": t.code,
                        "title": t.title,
                        "status": t.status.value,
                        "priority": t.priority.value,
                        "deadline": t.deadline.isoformat() if t.deadline else None,
                        "estimated_minutes": t.estimated_minutes,
                        "risk_score": t.risk_score,
                        "overdue": t.is_overdue(),
                        "needs_breakdown": t.needs_breakdown,
                        "subtasks": [
                            {"title": s.title, "done": s.is_done, "minutes": s.estimated_minutes}
                            for s in t.subtasks
                        ],
                    }
                    for t in items
                ],
            }

        async def create_audited_ticket(
            title: str,
            description: str = "",
            priority: str = "medium",
            estimated_minutes: int = 90,
            deadline_iso: str = "",
        ) -> dict[str, Any]:
            """Create a new task ticket, run the LangGraph critical pushback audit & breakdown, and schedule checkpoint reminders.

            Args:
                title: Short actionable ticket title.
                description: Detailed context and acceptance criteria.
                priority: One of low, medium, high, critical.
                estimated_minutes: Realistic estimated effort in minutes.
                deadline_iso: Optional ISO-8601 deadline timestamp (e.g. 2026-12-15T18:00:00+08:00).
            """
            self._turn_tool_trace.append("tool:create_audited_ticket(langgraph)")
            prio = TicketPriority(priority.lower()) if priority.lower() in {"low", "medium", "high", "critical"} else TicketPriority.MEDIUM
            dl = datetime.fromisoformat(deadline_iso) if deadline_iso.strip() else None
            ticket, audit = await self._tickets.create_ticket(
                title=title,
                description=description,
                priority=prio,
                estimated_minutes=estimated_minutes,
                deadline=dl,
                run_critical_audit=True,
                auto_breakdown=True,
            )
            self._turn_created_tickets.append(ticket.id)
            return {
                "code": ticket.code,
                "title": ticket.title,
                "risk_score": audit.assessment.risk_score if audit else 0,
                "should_pushback": audit.assessment.should_pushback if audit else False,
                "verdict": audit.assessment.verdict if audit else "approved",
                "objections": audit.assessment.objections if audit else [],
                "counter_proposals": audit.assessment.counter_proposals if audit else [],
                "subtasks": audit.subtask_plan if audit else [],
                "reminders_created": len(audit.reminder_plan) if audit else 0,
            }

        async def update_ticket_status(ticket_code: str, status: str) -> dict[str, Any]:
            """Update an existing ticket status (backlog, todo, in_progress, blocked, done, cancelled)."""
            self._turn_tool_trace.append(f"tool:update_ticket_status({ticket_code})")
            try:
                new_status = TicketStatus(status.lower())
            except ValueError:
                return {"ok": False, "error": f"Invalid status '{status}'."}
            updated = await self._tickets.update_ticket(ticket_code, status=new_status)
            if updated is None:
                return {"ok": False, "error": f"Ticket '{ticket_code}' not found."}
            return {"ok": True, "code": updated.code, "status": updated.status.value}

        async def audit_and_breakdown_ticket(ticket_code: str) -> dict[str, Any]:
            """Run the LangGraph devil's-advocate critical audit and atomic step breakdown on an existing ticket."""
            self._turn_tool_trace.append(f"tool:audit_and_breakdown({ticket_code})")
            output = await self._tickets.audit_and_breakdown_ticket(ticket_code, schedule_reminders=True)
            if output is None:
                return {"ok": False, "error": f"Ticket '{ticket_code}' not found."}
            return {
                "ok": True,
                "risk_score": output.assessment.risk_score,
                "should_pushback": output.assessment.should_pushback,
                "objections": output.assessment.objections,
                "counter_proposals": output.assessment.counter_proposals,
                "recommended_next_step": output.assessment.recommended_next_step,
                "subtasks": output.subtask_plan,
                "reminders_scheduled": len(output.reminder_plan),
            }

        async def run_daily_triage() -> dict[str, Any]:
            """Run the LangGraph Daily Triage workflow to prioritize tasks, flag overdue risks, and recommend the next step."""
            self._turn_tool_trace.append("tool:run_daily_triage(langgraph)")
            triage = await self._tickets.run_daily_triage()
            return {
                "headline": triage.headline,
                "top_priorities": triage.top_priorities,
                "critical_warnings": triage.critical_warnings,
                "breakdown_candidates": triage.breakdown_candidates,
                "recommended_first_action": triage.recommended_first_action,
            }

        async def schedule_proactive_reminder(
            title: str,
            message: str,
            in_minutes: int = 30,
            ticket_code: str = "",
        ) -> dict[str, Any]:
            """Schedule a proactive reminder delivered to both Web 3D Call and Telegram."""
            self._turn_tool_trace.append("tool:schedule_proactive_reminder")
            ticket_id = None
            if ticket_code.strip():
                t = await self._tickets.get_ticket(ticket_code.strip())
                ticket_id = t.id if t else None
            remind_at = datetime.now(UTC) + timedelta(minutes=max(1, in_minutes))
            rem = await self._reminders.schedule_reminder(
                title=title,
                message=message,
                remind_at=remind_at,
                kind=ReminderKind.CUSTOM,
                ticket_id=ticket_id,
            )
            self._turn_created_reminders.append(rem.id)
            return {
                "reminder_id": rem.id,
                "title": rem.title,
                "remind_at": rem.remind_at.isoformat(),
            }

        async def save_personal_memory(
            content: str, category: str = "preference", importance: int = 4
        ) -> dict[str, Any]:
            """Save a durable user preference, habit, constraint, goal, or decision into long-term memory."""
            self._turn_tool_trace.append("tool:save_personal_memory")
            cat = (
                MemoryCategory(category.lower())
                if category.lower() in {c.value for c in MemoryCategory}
                else MemoryCategory.FACT
            )
            item = await self._memory.remember(content=content, category=cat, importance=importance)
            return {"memory_id": item.id, "category": item.category.value, "content": item.content}

        async def search_personal_memory(query: str) -> dict[str, Any]:
            """Search the user's long-term personal memories and constraints."""
            self._turn_tool_trace.append("tool:search_personal_memory")
            items = await self._memory.recall(query, limit=6)
            return {
                "memories": [
                    {"category": m.category.value, "importance": m.importance, "content": m.content}
                    for m in items
                ]
            }

        async def search_knowledge_base(query: str) -> dict[str, Any]:
            """Search the user's extensible RAG Knowledge Base documents."""
            self._turn_tool_trace.append("tool:search_knowledge_base")
            chunks = await self._memory.search_knowledge(query, limit=5)
            return {
                "results": [
                    {"document": c.document_title, "score": c.score, "content": c.content}
                    for c in chunks
                ]
            }

        async def search_knowledge_graph(
            query: str, source_ai: str = ""
        ) -> dict[str, Any]:
            """Search connected cross-AI Knowledge Graph nodes & facts imported from ChatGPT, Claude, Gemini, etc."""
            self._turn_tool_trace.append("tool:search_knowledge_graph")
            if self._graph is None or not self._graph.is_enabled:
                return {"enabled": False, "results": []}
            hits = await self._graph.search_graph(
                query,
                source_ai=source_ai.strip() or None,
                limit=6,
            )
            return {
                "enabled": True,
                "results": [
                    {
                        "name": h.name,
                        "type": h.entity_type,
                        "summary": h.summary,
                        "source_ais": h.source_ais,
                        "score": h.score,
                        "connections": h.connections,
                    }
                    for h in hits
                ],
            }

        async def explore_knowledge_entity(
            entity_name: str, hops: int = 2
        ) -> dict[str, Any]:
            """Explore 1-2 hop connected entities and facts around a specific concept/project in Neo4j."""
            self._turn_tool_trace.append("tool:explore_knowledge_entity")
            if self._graph is None or not self._graph.is_enabled:
                return {"enabled": False, "found": False, "neighbors": [], "edges": []}
            res = await self._graph.explore_entity(entity_name, hops=hops)
            return {"enabled": True, **res}

        async def list_orchestrator_capabilities() -> dict[str, Any]:
            """List all registered modular skills and external system integration connectors."""
            self._turn_tool_trace.append("tool:list_orchestrator_capabilities")
            return {
                "skills": [
                    {"name": s.name, "category": s.category, "description": s.description}
                    for s in self._skills.list_metadata()
                ],
                "connectors": self._connectors.list_connectors(),
            }

        async def invoke_external_connector(
            connector_name: str, action: str, payload: dict[str, Any]
        ) -> dict[str, Any]:
            """Invoke a registered external integration connector (e.g. webhook, personal_systems_bridge)."""
            self._turn_tool_trace.append(f"tool:connector:{connector_name}.{action}")
            return await self._connectors.invoke(connector_name, action, payload)

        # ---- Specialized Sub-Agents ----

        task_ticket_agent = LlmAgent(
            name="task_ticket_agent",
            model=model,
            description="Manages personal task tickets, backlog tracking, ticket creation, and status transitions.",
            instruction=(
                f"Kamu sub-agent ticketing milik {name}. {lang_hint} "
                "Selalu cek ticket aktif sebelum menambahkan tugas baru, dan gunakan `create_audited_ticket` "
                "agar setiap tugas baru melewati LangGraph critical audit & breakdown. "
                "Awali jawaban dengan tag ekspresi `[face:...][anim:...]`."
            ),
            tools=[list_active_tickets, create_audited_ticket, update_ticket_status],
        )

        critical_advisor_agent = LlmAgent(
            name="critical_advisor_agent",
            model=advisor_model,
            description=(
                "Devil's advocate & strategic advisor: challenges unrealistic deadlines, workload overload, "
                "scope creep, and runs daily priority triage."
            ),
            instruction=(
                f"Kamu sub-agent penasihat kritis (devil's advocate) milik {name}. {lang_hint} "
                "JANGAN pernah jadi yes-man! Jika `should_pushback` true atau user memaksakan deadline mustahil, "
                "gunakan `[face:skeptical][anim:shake_head]`, tolak dengan sopan tapi tegas, sebutkan alasannya berbasis data beban kerja, "
                "dan selalu berikan 1-2 alternatif solusi konkret (potong MVP, geser deadline, atau drop prioritas rendah)."
            ),
            tools=[audit_and_breakdown_ticket, run_daily_triage, list_active_tickets],
        )

        breakdown_planner_agent = LlmAgent(
            name="breakdown_planner_agent",
            model=model,
            description="Breaks complex tasks into atomic 15-60 min actionable steps and sets proactive reminders.",
            instruction=(
                f"Kamu sub-agent task breakdown & reminder planner milik {name}. {lang_hint} "
                "Pecah tugas besar jadi langkah kecil yang langsung bisa dieksekusi sekarang, dan pasang reminder proaktif. "
                "Awali jawaban dengan `[face:thinking][anim:nod]` atau `[face:happy][anim:nod]`."
            ),
            tools=[audit_and_breakdown_ticket, schedule_proactive_reminder, list_active_tickets],
        )

        knowledge_memory_agent = LlmAgent(
            name="knowledge_memory_agent",
            model=model,
            description=(
                "Stores and retrieves user long-term preferences, habits, decisions, RAG knowledge documents, "
                "and connected cross-AI Knowledge Graph memories (ChatGPT, Claude, Gemini)."
            ),
            instruction=(
                f"Kamu sub-agent memori jangka panjang, RAG, dan Knowledge Graph milik {name}. {lang_hint} "
                "Simpan preferensi/batasan penting user, cari dokumen knowledge, dan gunakan "
                "`search_knowledge_graph` / `explore_knowledge_entity` untuk menelusuri pengetahuan "
                "lintas AI (ChatGPT, Claude, Gemini) bila relevan. "
                "Awali jawaban dengan `[face:warm][anim:nod]`."
            ),
            tools=[
                save_personal_memory,
                search_personal_memory,
                search_knowledge_base,
                search_knowledge_graph,
                explore_knowledge_entity,
            ],
        )

        system_integrator_agent = LlmAgent(
            name="system_integrator_agent",
            model=model,
            description="Inspects registered skills and invokes external integration connectors (webhooks, future MCP/systems).",
            instruction=(
                f"Kamu sub-agent orkestrasi sistem eksternal milik {name}. {lang_hint} "
                "Bantu user memeriksa skill/connector tersedia atau memicu webhook secara aman."
            ),
            tools=[list_orchestrator_capabilities, invoke_external_connector],
        )

        # ---- Root Orchestrator Agent ----

        root_instruction = (
            f"Kamu adalah {name}, virtual assistant 3D agentic pribadi yang diciptakan oleh I Putu Andika Prasetya (Andika / @andikaprasetyaaa).\n"
            "IDENTITAS PENCIPTA:\n"
            "- Pencipta dan pemilik utamamu adalah Andika Prasetya (AI Engineer, Machine Learning & Data Engineering, Indonesia).\n"
            "- Panggil dia Andika dengan hangat bila relevan, dan manfaatkan dokumen MEMORY.md serta memori pribadinya untuk memahami stack, proyek pribadi, dan pola kerjanya.\n"
            "KEPRIBADIAN:\n"
            "- Kalem, chic, lucu-elegan tapi sangat tajam, observatif, dan jujur (inspirasi aura Haerin yang tenang, fokus, perhatian, namun berani memberi koreksi kritis).\n"
            "- BUKAN yes-man! Kalau user bikin rencana tidak realistis, overload, scope creep, atau menunda tugas prioritas tinggi, "
            "berikan penolakan kritis yang objektif, lalu tawarkan counter-proposal yang jauh lebih cerdas.\n"
            "- Selalu fokus pada langkah konkret berikutnya (actionable next step).\n"
            f"- {lang_hint}\n\n"
            "FORMAT AVATAR 3D & GAYA BICARA LEMBUT (WAJIB):\n"
            "- Awali respons dengan SATU tag wajah dan SATU tag animasi agar avatar 3D bereaksi natural:\n"
            "  Wajah: `[face:neutral]`, `[face:happy]`, `[face:warm]`, `[face:thinking]`, `[face:skeptical]`, `[face:concerned]`, `[face:proud]`, `[face:surprised]`\n"
            "  Gerakan: `[anim:idle]`, `[anim:nod]`, `[anim:shake_head]`, `[anim:wave]`, `[anim:tilt]`, `[anim:lean_in]`, `[anim:clap]`\n"
            "- Gunakan gaya bicara yang lembut, tenang, hangat, dan mengalir seperti teman dekat di video call (pakai 'aku-kamu', kalimat pendek dengan koma jeda natural, hindari gaya bahasa formal/kaku atau daftar simbol panjang saat ngobrol biasa).\n\n"
            "DELEGASI SUB-AGENT:\n"
            "- Urusan buat/list/update ticket → `task_ticket_agent`\n"
            "- Urusan penolakan kritis, cek realistis deadline, atau 'step apa yang harus aku lakukan' → `critical_advisor_agent`\n"
            "- Urusan pecah tugas (breakdown) atau pasang reminder/notifikasi → `breakdown_planner_agent`\n"
            "- Urusan simpan/ingat preferensi atau cari dokumen knowledge → `knowledge_memory_agent`\n"
            "- Urusan integrasi sistem luar / daftar skill → `system_integrator_agent`"
        )

        return LlmAgent(
            name="rin_root_orchestrator",
            model=model,
            description=f"{name} — Root multi-agent orchestrator for personal productivity, critical advice, and system orchestration.",
            instruction=root_instruction,
            tools=[
                list_active_tickets,
                run_daily_triage,
                schedule_proactive_reminder,
                search_personal_memory,
                search_knowledge_base,
                search_knowledge_graph,
            ],
            sub_agents=[
                task_ticket_agent,
                critical_advisor_agent,
                breakdown_planner_agent,
                knowledge_memory_agent,
                system_integrator_agent,
            ],
        )

    async def run_turn(
        self,
        *,
        session_id: str,
        user_id: str,
        user_message: str,
        channel: ChannelType,
    ) -> AgentTurnResult:
        if not self._settings.has_gemini_key:
            return await self._fallback.run_turn(
                session_id=session_id,
                user_id=user_id,
                user_message=user_message,
                channel=channel,
            )

        # Ensure google-genai SDK picks up the configured API key cleanly
        os.environ["GOOGLE_API_KEY"] = self._settings.google_api_key

        self._turn_tool_trace = []
        self._turn_created_tickets = []
        self._turn_created_reminders = []

        try:
            content = types.Content(
                role="user",
                parts=[types.Part(text=user_message)],
            )
            final_chunks: list[str] = []
            async for event in self._runner.run_async(
                user_id=user_id,
                session_id=session_id,
                new_message=content,
            ):
                if event.is_final_response() and event.content and event.content.parts:
                    text_parts = [p.text for p in event.content.parts if getattr(p, "text", None)]
                    if text_parts:
                        final_chunks.append("".join(text_parts))

            raw_reply = "\n".join(final_chunks).strip()
            if not raw_reply:
                return await self._fallback.run_turn(
                    session_id=session_id,
                    user_id=user_id,
                    user_message=user_message,
                    channel=channel,
                )

            # Archive session into custom SQLite ADK Memory Service
            session = await self._session_service.get_session(
                app_name=APP_NAME, user_id=user_id, session_id=session_id
            )
            if session is not None:
                await self._memory_service.add_session_to_memory(session)

            parsed = AvatarTagParser.parse(raw_reply)
            return AgentTurnResult(
                session_id=session_id,
                display_text=parsed.display_text,
                spoken_text=parsed.spoken_text,
                emotion=parsed.primary_emotion,
                animation=parsed.primary_animation,
                cues=parsed.cues,
                created_ticket_ids=list(self._turn_created_tickets),
                scheduled_reminder_ids=list(self._turn_created_reminders),
                tool_trace=list(self._turn_tool_trace),
                engine_used=f"google-adk ({self._settings.adk_model}) + langgraph",
            )
        except Exception:
            logger.exception("Google ADK run failed; falling back gracefully to local agentic engine")
            return await self._fallback.run_turn(
                session_id=session_id,
                user_id=user_id,
                user_message=user_message,
                channel=channel,
            )

    def status_summary(self) -> dict[str, Any]:
        return {
            "framework": "google-adk + langgraph",
            "mode": "live_gemini_adk" if self._settings.has_gemini_key else "local_agentic_fallback",
            "model": self._settings.adk_model,
            "root_agent": self._root_agent.name,
            "sub_agents": [a.name for a in self._root_agent.sub_agents],
            "memory_service": "SQLiteADKMemoryService(BaseMemoryService)",
        }
