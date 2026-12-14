"""Ticket & Task Breakdown Use Cases."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime

from rin_assistant.domain.entities.ticket import (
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
from rin_assistant.domain.ports.repositories import TicketRepository


class ManageTicketsUseCase:
    """Application service for Ticket CRUD, Critical Audit, Breakdown, and Daily Triage."""

    def __init__(
        self,
        ticket_repo: TicketRepository,
        workflow_engine: TaskAuditWorkflowPort,
    ) -> None:
        self._tickets = ticket_repo
        self._workflow = workflow_engine

    async def create_ticket(
        self,
        *,
        title: str,
        description: str = "",
        priority: TicketPriority = TicketPriority.MEDIUM,
        deadline: datetime | None = None,
        estimated_minutes: int = 60,
        tags: list[str] | None = None,
        source_channel: str = "web",
        run_critical_audit: bool = True,
        auto_breakdown: bool = True,
    ) -> tuple[Ticket, TaskAuditWorkflowOutput | None]:
        if run_critical_audit or auto_breakdown:
            output = await self._workflow.run_task_audit(
                TaskAuditWorkflowInput(
                    title=title,
                    description=description,
                    priority=priority,
                    estimated_minutes=estimated_minutes,
                    deadline=deadline,
                    source_channel=source_channel,
                    persist_ticket=True,
                    schedule_reminders=True,
                    thread_id=f"create-{uuid.uuid4().hex[:10]}",
                )
            )
            assert output.ticket is not None
            if tags:
                output.ticket.tags = sorted(set(output.ticket.tags + tags))
                output.ticket = await self._tickets.update(output.ticket)
            return output.ticket, output

        code = await self._tickets.next_ticket_code()
        now = datetime.now(UTC)
        ticket = Ticket(
            id=uuid.uuid4().hex,
            code=code,
            title=title.strip(),
            description=description.strip(),
            status=TicketStatus.TODO,
            priority=priority,
            deadline=deadline,
            estimated_minutes=max(10, estimated_minutes),
            tags=tags or [],
            source_channel=source_channel,
            created_at=now,
            updated_at=now,
        )
        created = await self._tickets.create(ticket)
        return created, None

    async def list_tickets(
        self,
        *,
        status: TicketStatus | None = None,
        active_only: bool = False,
        limit: int = 100,
    ) -> list[Ticket]:
        tickets = await self._tickets.list_tickets(
            status=status, active_only=active_only, limit=limit
        )
        return sorted(tickets, key=lambda t: (-t.urgency_score(), t.created_at))

    async def get_ticket(self, ticket_ref: str) -> Ticket | None:
        ticket = await self._tickets.get_by_id(ticket_ref)
        if ticket is not None:
            return ticket
        return await self._tickets.get_by_code(ticket_ref.upper())

    async def update_ticket(
        self,
        ticket_ref: str,
        *,
        title: str | None = None,
        description: str | None = None,
        status: TicketStatus | None = None,
        priority: TicketPriority | None = None,
        deadline: datetime | None = None,
        clear_deadline: bool = False,
        estimated_minutes: int | None = None,
        tags: list[str] | None = None,
    ) -> Ticket | None:
        ticket = await self.get_ticket(ticket_ref)
        if ticket is None:
            return None
        if title is not None:
            ticket.title = title.strip()
        if description is not None:
            ticket.description = description.strip()
        if status is not None:
            ticket.status = status
        if priority is not None:
            ticket.priority = priority
        if clear_deadline:
            ticket.deadline = None
        elif deadline is not None:
            ticket.deadline = deadline
        if estimated_minutes is not None:
            ticket.estimated_minutes = max(5, estimated_minutes)
        if tags is not None:
            ticket.tags = tags
        ticket.updated_at = datetime.now(UTC)
        return await self._tickets.update(ticket)

    async def delete_ticket(self, ticket_ref: str) -> bool:
        ticket = await self.get_ticket(ticket_ref)
        if ticket is None:
            return False
        return await self._tickets.delete(ticket.id)

    async def toggle_subtask(self, subtask_id: str, is_done: bool) -> Subtask | None:
        return await self._tickets.toggle_subtask(subtask_id, is_done)

    async def audit_and_breakdown_ticket(
        self,
        ticket_ref: str,
        *,
        schedule_reminders: bool = True,
    ) -> TaskAuditWorkflowOutput | None:
        ticket = await self.get_ticket(ticket_ref)
        if ticket is None:
            return None
        return await self._workflow.run_task_audit(
            TaskAuditWorkflowInput(
                title=ticket.title,
                description=ticket.description,
                priority=ticket.priority,
                estimated_minutes=ticket.estimated_minutes,
                deadline=ticket.deadline,
                source_channel=ticket.source_channel,
                persist_ticket=True,
                schedule_reminders=schedule_reminders,
                thread_id=f"audit-{ticket.code}",
                existing_ticket_id=ticket.id,
            )
        )

    async def run_daily_triage(self) -> DailyTriageOutput:
        return await self._workflow.run_daily_triage(
            thread_id=f"triage-{datetime.now(UTC).strftime('%Y-%m-%d')}"
        )
