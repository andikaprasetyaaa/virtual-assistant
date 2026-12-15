"""Built-in modular Skills (Ticketing, Critical Advisor, Breakdown, Reminder, Memory, Knowledge)."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any

from rin_assistant.application.use_cases.knowledge_graph import KnowledgeGraphUseCase
from rin_assistant.application.use_cases.memory_knowledge import MemoryAndKnowledgeUseCase
from rin_assistant.application.use_cases.reminders import ManageRemindersUseCase
from rin_assistant.application.use_cases.tickets import ManageTicketsUseCase
from rin_assistant.domain.entities.memory import MemoryCategory
from rin_assistant.domain.entities.reminder import ReminderKind
from rin_assistant.domain.entities.ticket import TicketPriority, TicketStatus
from rin_assistant.domain.ports.skills import Skill, SkillMetadata, SkillResult


class TicketingSkill(Skill):
    def __init__(self, tickets_uc: ManageTicketsUseCase) -> None:
        self._tickets = tickets_uc

    @property
    def metadata(self) -> SkillMetadata:
        return SkillMetadata(
            name="ticketing",
            category="productivity",
            description="Create, list, update, and track personal tasks & subtasks as structured tickets.",
            parameters_schema={"action": "list|create|update|delete", "title": "str", "priority": "str"},
        )

    async def execute(self, params: dict[str, Any]) -> SkillResult:
        action = str(params.get("action", "list")).lower()
        if action == "list":
            items = await self._tickets.list_tickets(active_only=bool(params.get("active_only", True)))
            return SkillResult(
                success=True,
                summary=f"Found {len(items)} ticket(s).",
                data={
                    "tickets": [
                        {
                            "code": t.code,
                            "title": t.title,
                            "status": t.status.value,
                            "priority": t.priority.value,
                            "deadline": t.deadline.isoformat() if t.deadline else None,
                            "risk_score": t.risk_score,
                            "completion_ratio": t.completion_ratio,
                        }
                        for t in items
                    ]
                },
            )
        if action == "create":
            deadline_raw = params.get("deadline")
            deadline = datetime.fromisoformat(deadline_raw) if deadline_raw else None
            ticket, audit = await self._tickets.create_ticket(
                title=str(params.get("title", "Untitled Task")),
                description=str(params.get("description", "")),
                priority=TicketPriority(str(params.get("priority", "medium")).lower()),
                deadline=deadline,
                estimated_minutes=int(params.get("estimated_minutes", 60)),
                run_critical_audit=bool(params.get("run_critical_audit", True)),
            )
            return SkillResult(
                success=True,
                summary=f"Created ticket {ticket.code}: {ticket.title} (risk={ticket.risk_score}/100)",
                data={
                    "ticket_id": ticket.id,
                    "code": ticket.code,
                    "risk_score": ticket.risk_score,
                    "should_pushback": audit.assessment.should_pushback if audit else False,
                    "subtasks": [s.title for s in ticket.subtasks],
                },
            )
        if action == "update":
            ref = str(params.get("ticket_ref", ""))
            status_val = params.get("status")
            updated = await self._tickets.update_ticket(
                ref,
                status=TicketStatus(status_val) if status_val else None,
                priority=TicketPriority(params["priority"]) if params.get("priority") else None,
            )
            if updated is None:
                return SkillResult(success=False, summary=f"Ticket '{ref}' not found.")
            return SkillResult(
                success=True,
                summary=f"Updated {updated.code} → {updated.status.value}",
                data={"code": updated.code, "status": updated.status.value},
            )
        return SkillResult(success=False, summary=f"Unknown ticketing action '{action}'.")


class CriticalAdvisorSkill(Skill):
    def __init__(self, tickets_uc: ManageTicketsUseCase) -> None:
        self._tickets = tickets_uc

    @property
    def metadata(self) -> SkillMetadata:
        return SkillMetadata(
            name="critical_advisor",
            category="reasoning",
            description="Devil's-advocate task audit, deadline stress-test, workload collision check, and daily triage.",
            parameters_schema={"ticket_ref": "str (optional)", "mode": "audit|triage"},
        )

    async def execute(self, params: dict[str, Any]) -> SkillResult:
        mode = str(params.get("mode", "audit")).lower()
        if mode == "triage" or not params.get("ticket_ref"):
            triage = await self._tickets.run_daily_triage()
            return SkillResult(
                success=True,
                summary=triage.headline,
                data={
                    "top_priorities": triage.top_priorities,
                    "critical_warnings": triage.critical_warnings,
                    "recommended_first_action": triage.recommended_first_action,
                },
            )
        ref = str(params["ticket_ref"])
        output = await self._tickets.audit_and_breakdown_ticket(ref, schedule_reminders=False)
        if output is None:
            return SkillResult(success=False, summary=f"Ticket '{ref}' not found.")
        return SkillResult(
            success=True,
            summary=f"Audit {ref}: verdict={output.assessment.verdict}, risk={output.assessment.risk_score}/100",
            data={
                "risk_score": output.assessment.risk_score,
                "should_pushback": output.assessment.should_pushback,
                "objections": output.assessment.objections,
                "counter_proposals": output.assessment.counter_proposals,
                "recommended_next_step": output.assessment.recommended_next_step,
            },
        )


class TaskBreakdownSkill(Skill):
    def __init__(self, tickets_uc: ManageTicketsUseCase) -> None:
        self._tickets = tickets_uc

    @property
    def metadata(self) -> SkillMetadata:
        return SkillMetadata(
            name="task_breakdown",
            category="planning",
            description="Decomposes complex tasks into atomic 15–60 min subtasks via LangGraph and sets checkpoint reminders.",
            parameters_schema={"ticket_ref": "str"},
        )

    async def execute(self, params: dict[str, Any]) -> SkillResult:
        ref = str(params.get("ticket_ref", ""))
        output = await self._tickets.audit_and_breakdown_ticket(ref, schedule_reminders=True)
        if output is None:
            return SkillResult(success=False, summary=f"Ticket '{ref}' not found.")
        return SkillResult(
            success=True,
            summary=f"Broke down {ref} into {len(output.subtask_plan)} actionable steps.",
            data={
                "subtasks": output.subtask_plan,
                "reminders_scheduled": len(output.reminder_plan),
            },
        )


class ReminderSkill(Skill):
    def __init__(self, reminders_uc: ManageRemindersUseCase) -> None:
        self._reminders = reminders_uc

    @property
    def metadata(self) -> SkillMetadata:
        return SkillMetadata(
            name="reminders",
            category="proactive",
            description="Schedules proactive reminders & breakdown notifications delivered to Web 3D Call and Telegram.",
            parameters_schema={"title": "str", "message": "str", "in_minutes": "int"},
        )

    async def execute(self, params: dict[str, Any]) -> SkillResult:
        in_minutes = int(params.get("in_minutes", 30))
        remind_at_raw = params.get("remind_at")
        remind_at = (
            datetime.fromisoformat(remind_at_raw)
            if remind_at_raw
            else datetime.now(UTC) + timedelta(minutes=max(1, in_minutes))
        )
        rem = await self._reminders.schedule_reminder(
            title=str(params.get("title", "RIN Reminder")),
            message=str(params.get("message", "Waktunya cek progress tugas kamu ya.")),
            remind_at=remind_at,
            kind=ReminderKind(str(params.get("kind", "custom"))),
            ticket_id=params.get("ticket_id"),
        )
        return SkillResult(
            success=True,
            summary=f"Scheduled reminder '{rem.title}' at {rem.remind_at.isoformat()}",
            data={"reminder_id": rem.id, "remind_at": rem.remind_at.isoformat()},
        )


class MemorySkill(Skill):
    def __init__(self, mem_uc: MemoryAndKnowledgeUseCase) -> None:
        self._mem = mem_uc

    @property
    def metadata(self) -> SkillMetadata:
        return SkillMetadata(
            name="long_term_memory",
            category="memory",
            description="Stores and retrieves persistent personal preferences, habits, work constraints, and decisions.",
            parameters_schema={"action": "remember|recall", "query": "str", "content": "str"},
        )

    async def execute(self, params: dict[str, Any]) -> SkillResult:
        action = str(params.get("action", "recall")).lower()
        if action == "remember":
            item = await self._mem.remember(
                content=str(params.get("content", "")),
                category=MemoryCategory(str(params.get("category", "fact")).lower()),
                importance=int(params.get("importance", 3)),
            )
            return SkillResult(
                success=True,
                summary=f"Saved memory ({item.category.value}): {item.content}",
                data={"memory_id": item.id},
            )
        items = await self._mem.recall(str(params.get("query", "")), limit=int(params.get("limit", 6)))
        return SkillResult(
            success=True,
            summary=f"Retrieved {len(items)} relevant memory item(s).",
            data={"memories": [{"category": m.category.value, "content": m.content} for m in items]},
        )


class KnowledgeSearchSkill(Skill):
    def __init__(self, mem_uc: MemoryAndKnowledgeUseCase) -> None:
        self._mem = mem_uc

    @property
    def metadata(self) -> SkillMetadata:
        return SkillMetadata(
            name="knowledge_base",
            category="knowledge",
            description="Searches indexed personal knowledge documents (RAG) for SOPs, goals, and system specs.",
            parameters_schema={"query": "str", "limit": "int"},
        )

    async def execute(self, params: dict[str, Any]) -> SkillResult:
        chunks = await self._mem.search_knowledge(
            str(params.get("query", "")), limit=int(params.get("limit", 5))
        )
        return SkillResult(
            success=True,
            summary=f"Found {len(chunks)} knowledge excerpt(s).",
            data={
                "chunks": [
                    {"document": c.document_title, "score": c.score, "content": c.content}
                    for c in chunks
                ]
            },
        )


class KnowledgeGraphSkill(Skill):
    def __init__(self, graph_uc: KnowledgeGraphUseCase) -> None:
        self._graph = graph_uc

    @property
    def metadata(self) -> SkillMetadata:
        return SkillMetadata(
            name="knowledge_graph",
            category="knowledge",
            description=(
                "Queries the cross-AI Neo4j AuraDB Knowledge Graph (memories imported from ChatGPT, "
                "Claude, Gemini, and Markdown notes) for connected entities and facts."
            ),
            parameters_schema={
                "action": "search|explore|stats",
                "query": "str",
                "entity_name": "str",
                "source_ai": "str (optional)",
            },
        )

    async def execute(self, params: dict[str, Any]) -> SkillResult:
        action = str(params.get("action", "search")).lower()
        if action == "stats":
            stats = await self._graph.get_stats()
            return SkillResult(
                success=True,
                summary=(
                    f"Knowledge Graph ({stats.backend}): {stats.entity_count} entities, "
                    f"{stats.relation_count} relations across {stats.conversation_count} chats."
                ),
                data={
                    "connected": stats.connected,
                    "backend": stats.backend,
                    "entity_count": stats.entity_count,
                    "relation_count": stats.relation_count,
                    "conversation_count": stats.conversation_count,
                    "sources": stats.sources,
                },
            )
        if action == "explore":
            name = str(params.get("entity_name") or params.get("query") or "")
            res = await self._graph.explore_entity(name, hops=int(params.get("hops", 2)))
            return SkillResult(
                success=bool(res.get("found")),
                summary=f"Explored neighborhood for '{name}'.",
                data=res,
            )
        q = str(params.get("query", ""))
        src = params.get("source_ai")
        hits = await self._graph.search_graph(
            q, source_ai=str(src) if src else None, limit=int(params.get("limit", 6))
        )
        return SkillResult(
            success=True,
            summary=f"Found {len(hits)} Knowledge Graph match(es).",
            data={
                "hits": [
                    {
                        "name": h.name,
                        "type": h.entity_type,
                        "summary": h.summary,
                        "source_ais": h.source_ais,
                        "score": h.score,
                        "connections": h.connections,
                    }
                    for h in hits
                ]
            },
        )
