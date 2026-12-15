"""Pydantic v2 API Request & Response Schemas."""

from __future__ import annotations

from datetime import datetime
from typing import Any

from pydantic import BaseModel, Field


class ChatRequest(BaseModel):
    session_id: str = Field(default="web-default", min_length=1, max_length=120)
    user_id: str = Field(default="owner", min_length=1, max_length=120)
    message: str = Field(..., min_length=1, max_length=6000)
    voice_enabled: bool = Field(default=True)
    voice_override: str | None = Field(default=None)


class AvatarCueDTO(BaseModel):
    emotion: str
    animation: str
    position_ratio: float
    intensity: float


class CriticalAssessmentDTO(BaseModel):
    risk_score: int
    should_pushback: bool
    verdict: str
    objections: list[str]
    counter_proposals: list[str]
    recommended_next_step: str
    suggested_deadline: datetime | None = None
    workload_summary: str = ""


class ChatResponse(BaseModel):
    session_id: str
    display_text: str
    spoken_text: str
    emotion: str
    animation: str
    cues: list[AvatarCueDTO]
    critique: CriticalAssessmentDTO | None = None
    audio_base64: str | None = None
    audio_mime_type: str | None = None
    tts_provider: str | None = None
    created_ticket_ids: list[str] = Field(default_factory=list)
    scheduled_reminder_ids: list[str] = Field(default_factory=list)
    tool_trace: list[str] = Field(default_factory=list)
    engine_used: str = ""


class SubtaskDTO(BaseModel):
    id: str
    ticket_id: str
    title: str
    estimated_minutes: int
    order_index: int
    is_done: bool
    due_at: datetime | None = None


class TicketCreateRequest(BaseModel):
    title: str = Field(..., min_length=1, max_length=240)
    description: str = Field(default="", max_length=4000)
    priority: str = Field(default="medium")
    deadline: datetime | None = Field(default=None)
    estimated_minutes: int = Field(default=90, ge=10, le=2400)
    tags: list[str] = Field(default_factory=list)
    run_critical_audit: bool = Field(default=True)
    auto_breakdown: bool = Field(default=True)


class TicketUpdateRequest(BaseModel):
    title: str | None = None
    description: str | None = None
    status: str | None = None
    priority: str | None = None
    deadline: datetime | None = None
    clear_deadline: bool = False
    estimated_minutes: int | None = None
    tags: list[str] | None = None


class TicketDTO(BaseModel):
    id: str
    code: str
    title: str
    description: str
    status: str
    priority: str
    deadline: datetime | None
    estimated_minutes: int
    tags: list[str]
    subtasks: list[SubtaskDTO]
    risk_score: int
    critique_notes: str
    completion_ratio: float
    is_overdue: bool
    needs_breakdown: bool
    urgency_score: float
    created_at: datetime
    updated_at: datetime


class TicketAuditResponse(BaseModel):
    ticket: TicketDTO | None
    assessment: CriticalAssessmentDTO
    subtask_plan: list[dict[str, Any]]
    reminder_plan: list[dict[str, Any]]
    advisor_message: str
    workflow_trace: list[str]


class SubtaskToggleRequest(BaseModel):
    is_done: bool


class ReminderCreateRequest(BaseModel):
    title: str = Field(..., min_length=1, max_length=200)
    message: str = Field(..., min_length=1, max_length=1000)
    remind_at: datetime | None = None
    in_minutes: int | None = Field(default=None, ge=1, le=43200)
    kind: str = Field(default="custom")
    ticket_id: str | None = None
    channel_targets: list[str] = Field(default_factory=lambda: ["web", "telegram"])


class ReminderDTO(BaseModel):
    id: str
    ticket_id: str | None
    title: str
    message: str
    remind_at: datetime
    kind: str
    status: str
    channel_targets: list[str]
    created_at: datetime
    sent_at: datetime | None


class MemoryCreateRequest(BaseModel):
    content: str = Field(..., min_length=1, max_length=2000)
    category: str = Field(default="fact")
    importance: int = Field(default=3, ge=1, le=5)
    tags: list[str] = Field(default_factory=list)


class MemoryDTO(BaseModel):
    id: str
    user_id: str
    category: str
    content: str
    importance: int
    tags: list[str]
    source: str
    created_at: datetime


class KnowledgeIngestRequest(BaseModel):
    title: str = Field(..., min_length=1, max_length=240)
    content: str = Field(..., min_length=1, max_length=200000)
    tags: list[str] = Field(default_factory=list)


class KnowledgeDocDTO(BaseModel):
    id: str
    title: str
    source_path: str
    tags: list[str]
    chunk_count: int
    preview: str
    updated_at: datetime


class VoiceSynthesizeRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=1200)
    emotion: str = Field(default="neutral")
    voice_override: str | None = None


class SkillExecuteRequest(BaseModel):
    params: dict[str, Any] = Field(default_factory=dict)


class GraphStatusDTO(BaseModel):
    connected: bool
    backend: str
    entity_count: int = 0
    relation_count: int = 0
    conversation_count: int = 0
    sources: dict[str, int] = Field(default_factory=dict)
    entity_types: dict[str, int] = Field(default_factory=dict)


class GraphImportReportDTO(BaseModel):
    source_ai: str
    total_conversations: int
    imported_conversations: int
    skipped_duplicates: int
    skipped_trivial: int
    failed_conversations: int
    entities_upserted: int
    relations_upserted: int
    errors: list[str] = Field(default_factory=list)
    dry_run: bool = False


class GraphSearchHitDTO(BaseModel):
    canonical_key: str
    name: str
    entity_type: str
    summary: str
    source_ais: list[str] = Field(default_factory=list)
    score: float
    connections: list[dict[str, Any]] = Field(default_factory=list)
