"""Agent Orchestrator (ADK) and Stateful Workflow (LangGraph) Ports."""

from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any

from rin_assistant.domain.entities.conversation import AgentTurnResult, ChannelType
from rin_assistant.domain.entities.ticket import CriticalAssessment, Ticket, TicketPriority


@dataclass(slots=True)
class TaskAuditWorkflowInput:
    title: str
    description: str = ""
    priority: TicketPriority = TicketPriority.MEDIUM
    estimated_minutes: int = 90
    deadline: datetime | None = None
    source_channel: str = "web"
    persist_ticket: bool = True
    schedule_reminders: bool = True
    thread_id: str = "default-audit"
    existing_ticket_id: str | None = None


@dataclass(slots=True)
class TaskAuditWorkflowOutput:
    assessment: CriticalAssessment
    subtask_plan: list[dict[str, Any]] = field(default_factory=list)
    reminder_plan: list[dict[str, Any]] = field(default_factory=list)
    ticket: Ticket | None = None
    advisor_message: str = ""
    workflow_trace: list[str] = field(default_factory=list)


@dataclass(slots=True)
class DailyTriageOutput:
    headline: str
    top_priorities: list[dict[str, Any]] = field(default_factory=list)
    critical_warnings: list[str] = field(default_factory=list)
    breakdown_candidates: list[dict[str, Any]] = field(default_factory=list)
    recommended_first_action: str = ""
    spoken_brief: str = ""


class TaskAuditWorkflowPort(ABC):
    """Port implemented by the LangGraph cyclic deliberation & breakdown engine."""

    @abstractmethod
    async def run_task_audit(self, request: TaskAuditWorkflowInput) -> TaskAuditWorkflowOutput: ...

    @abstractmethod
    async def run_daily_triage(self, thread_id: str = "daily-triage") -> DailyTriageOutput: ...


class AgentOrchestratorPort(ABC):
    """Port implemented by the Google ADK Multi-Agent Orchestrator."""

    @abstractmethod
    async def run_turn(
        self,
        *,
        session_id: str,
        user_id: str,
        user_message: str,
        channel: ChannelType,
    ) -> AgentTurnResult: ...

    @abstractmethod
    def status_summary(self) -> dict[str, Any]: ...
