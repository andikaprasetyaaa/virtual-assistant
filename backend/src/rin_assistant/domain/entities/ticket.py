"""Ticket, Subtask, and Critical Assessment domain entities."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import UTC, datetime
from enum import StrEnum


def utc_now() -> datetime:
    return datetime.now(UTC)


class TicketStatus(StrEnum):
    BACKLOG = "backlog"
    TODO = "todo"
    IN_PROGRESS = "in_progress"
    BLOCKED = "blocked"
    DONE = "done"
    CANCELLED = "cancelled"


class TicketPriority(StrEnum):
    LOW = "low"
    MEDIUM = "medium"
    HIGH = "high"
    CRITICAL = "critical"


PRIORITY_WEIGHTS: dict[TicketPriority, int] = {
    TicketPriority.LOW: 15,
    TicketPriority.MEDIUM: 35,
    TicketPriority.HIGH: 65,
    TicketPriority.CRITICAL: 90,
}


@dataclass(slots=True)
class Subtask:
    """An atomic executable step belonging to a Ticket."""

    id: str
    ticket_id: str
    title: str
    estimated_minutes: int = 30
    order_index: int = 0
    is_done: bool = False
    due_at: datetime | None = None
    created_at: datetime = field(default_factory=utc_now)


@dataclass(slots=True)
class CriticalAssessment:
    """Structured devil's-advocate critique of a task, deadline, or plan."""

    risk_score: int  # 0..100
    should_pushback: bool
    verdict: str  # "approved" | "caution" | "pushback"
    objections: list[str] = field(default_factory=list)
    counter_proposals: list[str] = field(default_factory=list)
    recommended_next_step: str = ""
    suggested_deadline: datetime | None = None
    workload_summary: str = ""
    evaluated_at: datetime = field(default_factory=utc_now)


@dataclass(slots=True)
class Ticket:
    """Core trackable work item managed by RIN's Ticketing Skill."""

    id: str
    code: str
    title: str
    description: str = ""
    status: TicketStatus = TicketStatus.TODO
    priority: TicketPriority = TicketPriority.MEDIUM
    deadline: datetime | None = None
    estimated_minutes: int = 60
    tags: list[str] = field(default_factory=list)
    subtasks: list[Subtask] = field(default_factory=list)
    risk_score: int = 0
    critique_notes: str = ""
    source_channel: str = "web"
    created_at: datetime = field(default_factory=utc_now)
    updated_at: datetime = field(default_factory=utc_now)

    @property
    def is_active(self) -> bool:
        return self.status not in (TicketStatus.DONE, TicketStatus.CANCELLED)

    @property
    def completion_ratio(self) -> float:
        if self.status == TicketStatus.DONE:
            return 1.0
        if not self.subtasks:
            return 0.0
        done_count = sum(1 for s in self.subtasks if s.is_done)
        return round(done_count / len(self.subtasks), 3)

    def is_overdue(self, now: datetime | None = None) -> bool:
        if not self.is_active or self.deadline is None:
            return False
        ref = now or utc_now()
        dl = self.deadline if self.deadline.tzinfo else self.deadline.replace(tzinfo=UTC)
        return dl < ref

    @property
    def needs_breakdown(self) -> bool:
        """True when a complex or high-priority active task has no actionable subtasks yet."""
        if not self.is_active or len(self.subtasks) >= 2:
            return False
        return self.estimated_minutes >= 90 or self.priority in (
            TicketPriority.HIGH,
            TicketPriority.CRITICAL,
        )

    def urgency_score(self, now: datetime | None = None) -> float:
        """Composite priority + deadline proximity score (0..150) for daily triage."""
        if not self.is_active:
            return 0.0
        ref = now or utc_now()
        score = float(PRIORITY_WEIGHTS[self.priority])
        if self.deadline is not None:
            dl = self.deadline if self.deadline.tzinfo else self.deadline.replace(tzinfo=UTC)
            hours_left = (dl - ref).total_seconds() / 3600.0
            if hours_left <= 0:
                score += 60.0
            elif hours_left <= 6:
                score += 48.0
            elif hours_left <= 24:
                score += 34.0
            elif hours_left <= 72:
                score += 18.0
            elif hours_left <= 168:
                score += 8.0
        if self.status == TicketStatus.BLOCKED:
            score += 10.0
        return round(score, 1)
