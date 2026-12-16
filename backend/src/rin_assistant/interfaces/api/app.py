"""FastAPI REST + WebSocket 3D Video-Call Gateway."""

from __future__ import annotations

import asyncio
import base64
import logging
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from typing import Annotated, Any

from fastapi import (
    FastAPI,
    File,
    Form,
    HTTPException,
    Query,
    Request,
    UploadFile,
    WebSocket,
    WebSocketDisconnect,
)
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import Response

from rin_assistant.config import Settings
from rin_assistant.domain.entities.avatar import AvatarEmotion
from rin_assistant.domain.entities.conversation import ChannelType
from rin_assistant.domain.entities.knowledge_graph import ONTOLOGY_SCHEMA
from rin_assistant.domain.entities.memory import MemoryCategory
from rin_assistant.domain.entities.reminder import ReminderKind, ReminderStatus
from rin_assistant.domain.entities.ticket import (
    CriticalAssessment,
    Ticket,
    TicketPriority,
    TicketStatus,
)
from rin_assistant.infrastructure.voice.lfm3_audio_engine import LFM3_CURATED_VOICES
from rin_assistant.infrastructure.voice.voxcpm2_engine import VOXCPM2_CURATED_VOICES
from rin_assistant.interfaces.api.schemas import (
    AvatarCueDTO,
    ChatRequest,
    ChatResponse,
    CriticalAssessmentDTO,
    GraphImportReportDTO,
    GraphSearchHitDTO,
    GraphStatusDTO,
    KnowledgeDocDTO,
    KnowledgeIngestRequest,
    MemoryCreateRequest,
    MemoryDTO,
    ReminderCreateRequest,
    ReminderDTO,
    SkillExecuteRequest,
    SubtaskDTO,
    SubtaskToggleRequest,
    TicketAuditResponse,
    TicketCreateRequest,
    TicketDTO,
    TicketUpdateRequest,
    VoiceSynthesizeRequest,
)
from rin_assistant.interfaces.container import AppContainer

logger = logging.getLogger(__name__)


def _to_ticket_dto(t: Ticket) -> TicketDTO:
    return TicketDTO(
        id=t.id,
        code=t.code,
        title=t.title,
        description=t.description,
        status=t.status.value,
        priority=t.priority.value,
        deadline=t.deadline,
        estimated_minutes=t.estimated_minutes,
        tags=t.tags,
        subtasks=[
            SubtaskDTO(
                id=s.id,
                ticket_id=s.ticket_id,
                title=s.title,
                estimated_minutes=s.estimated_minutes,
                order_index=s.order_index,
                is_done=s.is_done,
                due_at=s.due_at,
            )
            for s in t.subtasks
        ],
        risk_score=t.risk_score,
        critique_notes=t.critique_notes,
        completion_ratio=t.completion_ratio,
        is_overdue=t.is_overdue(),
        needs_breakdown=t.needs_breakdown,
        urgency_score=t.urgency_score(),
        created_at=t.created_at,
        updated_at=t.updated_at,
    )


def _to_critique_dto(c: CriticalAssessment | None) -> CriticalAssessmentDTO | None:
    if c is None:
        return None
    return CriticalAssessmentDTO(
        risk_score=c.risk_score,
        should_pushback=c.should_pushback,
        verdict=c.verdict,
        objections=c.objections,
        counter_proposals=c.counter_proposals,
        recommended_next_step=c.recommended_next_step,
        suggested_deadline=c.suggested_deadline,
        workload_summary=c.workload_summary,
    )


def create_app(
    settings: Settings | None = None,
    *,
    start_background: bool = True,
) -> FastAPI:
    container = AppContainer(settings=settings)

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        await container.startup(start_background=start_background)
        yield
        await container.shutdown()

    app = FastAPI(
        title="RIN — Agentic 3D Virtual Assistant API",
        version="1.0.0",
        description="Clean Architecture Google ADK + LangGraph + Natural Voice + 3D Avatar + Telegram Backend",
        lifespan=lifespan,
    )
    app.state.container = container

    app.add_middleware(
        CORSMiddleware,
        allow_origins=container.settings.cors_origin_list + ["*"],
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    # ------------------------------------------------------------------
    # Health & System Observability
    # ------------------------------------------------------------------

    @app.get("/api/v1/health")
    async def health() -> dict[str, Any]:
        return {
            "status": "ok",
            "assistant_name": container.settings.assistant_name,
            "language": container.settings.assistant_language,
            "strictness": container.settings.assistant_strictness,
            "agents": container.orchestrator.status_summary(),
            "voice": {
                "mode": f"voxcpm2_mlx_48khz ({container.voxcpm2_voice.model_id})"
                if container.chat_uc.uses_voxcpm2
                else (
                    f"lfm3_audio_mlx ({container.lfm3_voice.model_id})"
                    if container.chat_uc.uses_lfm3_audio
                    else "disabled"
                ),
                "tts_provider": "voxcpm2"
                if container.chat_uc.uses_voxcpm2
                else ("lfm3_audio" if container.chat_uc.uses_lfm3_audio else "none"),
                "model": container.voxcpm2_voice.model_id
                if container.chat_uc.uses_voxcpm2
                else container.lfm3_voice.model_id,
                "loaded": container.voxcpm2_voice.is_loaded
                if container.chat_uc.uses_voxcpm2
                else container.lfm3_voice.is_loaded,
                "default_voice": container.voxcpm2_voice.default_voice
                if container.chat_uc.uses_voxcpm2
                else container.lfm3_voice.default_voice,
                "stt_provider": "indonesian_pcm"
                if container.stt is not None
                else ("lfm3_audio_pcm" if container.chat_uc.uses_lfm3_audio else "none"),
            },
            "scheduler_running": container.scheduler.is_running,
            "telegram": container.telegram_bot.status_summary(),
            "knowledge_graph": {
                "enabled": container.graph_repo.is_enabled,
                "backend": "neo4j_aura" if container.graph_repo.is_enabled else "disabled",
            },
            "active_ws_calls": len(container.ws_hub.active_sessions),
        }

    # ------------------------------------------------------------------
    # Chat & History (REST fallback alongside WebSocket 3D Call)
    # ------------------------------------------------------------------

    @app.post("/api/v1/chat", response_model=ChatResponse)
    async def chat_turn(req: ChatRequest) -> ChatResponse:
        result, audio = await container.chat_uc.handle_text_turn(
            session_id=req.session_id,
            user_id=req.user_id,
            message=req.message,
            channel=ChannelType.WEB_CHAT,
            synthesize_voice=req.voice_enabled,
            voice_override=req.voice_override,
        )
        return ChatResponse(
            session_id=result.session_id,
            display_text=result.display_text,
            spoken_text=result.spoken_text,
            emotion=result.emotion.value,
            animation=result.animation.value,
            cues=[
                AvatarCueDTO(
                    emotion=c.emotion.value,
                    animation=c.animation.value,
                    position_ratio=c.position_ratio,
                    intensity=c.intensity,
                )
                for c in result.cues
            ],
            critique=_to_critique_dto(result.critique),
            audio_base64=base64.b64encode(audio.audio_bytes).decode("ascii") if audio else None,
            audio_mime_type=audio.mime_type if audio else None,
            tts_provider=audio.provider if audio else None,
            created_ticket_ids=result.created_ticket_ids,
            scheduled_reminder_ids=result.scheduled_reminder_ids,
            tool_trace=result.tool_trace,
            engine_used=result.engine_used,
        )

    @app.get("/api/v1/chat/{session_id}/history")
    async def chat_history(session_id: str, limit: int = Query(default=40, ge=1, le=200)) -> list[dict[str, Any]]:
        msgs = await container.chat_uc.get_history(session_id, limit=limit)
        return [
            {
                "id": m.id,
                "role": m.role.value,
                "content": m.content,
                "emotion": m.emotion.value,
                "animation": m.animation.value,
                "channel": m.channel.value,
                "metadata": m.metadata,
                "created_at": m.created_at.isoformat(),
            }
            for m in msgs
        ]

    # ------------------------------------------------------------------
    # Ticketing, Critical Audit & LangGraph Breakdown
    # ------------------------------------------------------------------

    @app.get("/api/v1/tickets", response_model=list[TicketDTO])
    async def list_tickets(
        status: str | None = None,
        active_only: bool = False,
    ) -> list[TicketDTO]:
        st = TicketStatus(status) if status else None
        items = await container.tickets_uc.list_tickets(status=st, active_only=active_only)
        return [_to_ticket_dto(t) for t in items]

    @app.post("/api/v1/tickets", response_model=TicketAuditResponse)
    async def create_ticket(req: TicketCreateRequest) -> TicketAuditResponse:
        try:
            prio = TicketPriority(req.priority.lower())
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=f"Invalid priority: {req.priority}") from exc

        ticket, audit = await container.tickets_uc.create_ticket(
            title=req.title,
            description=req.description,
            priority=prio,
            deadline=req.deadline,
            estimated_minutes=req.estimated_minutes,
            tags=req.tags,
            run_critical_audit=req.run_critical_audit,
            auto_breakdown=req.auto_breakdown,
        )
        assessment = (
            _to_critique_dto(audit.assessment)
            if audit
            else CriticalAssessmentDTO(
                risk_score=0,
                should_pushback=False,
                verdict="approved",
                objections=[],
                counter_proposals=[],
                recommended_next_step="",
            )
        )
        assert assessment is not None
        return TicketAuditResponse(
            ticket=_to_ticket_dto(ticket),
            assessment=assessment,
            subtask_plan=audit.subtask_plan if audit else [],
            reminder_plan=audit.reminder_plan if audit else [],
            advisor_message=audit.advisor_message if audit else "",
            workflow_trace=audit.workflow_trace if audit else [],
        )

    @app.patch("/api/v1/tickets/{ticket_ref}", response_model=TicketDTO)
    async def update_ticket(ticket_ref: str, req: TicketUpdateRequest) -> TicketDTO:
        updated = await container.tickets_uc.update_ticket(
            ticket_ref,
            title=req.title,
            description=req.description,
            status=TicketStatus(req.status) if req.status else None,
            priority=TicketPriority(req.priority) if req.priority else None,
            deadline=req.deadline,
            clear_deadline=req.clear_deadline,
            estimated_minutes=req.estimated_minutes,
            tags=req.tags,
        )
        if updated is None:
            raise HTTPException(status_code=404, detail=f"Ticket '{ticket_ref}' not found")
        return _to_ticket_dto(updated)

    @app.delete("/api/v1/tickets/{ticket_ref}")
    async def delete_ticket(ticket_ref: str) -> dict[str, bool]:
        ok = await container.tickets_uc.delete_ticket(ticket_ref)
        if not ok:
            raise HTTPException(status_code=404, detail=f"Ticket '{ticket_ref}' not found")
        return {"deleted": True}

    @app.post("/api/v1/tickets/{ticket_ref}/audit", response_model=TicketAuditResponse)
    async def audit_and_breakdown(
        ticket_ref: str, schedule_reminders: bool = Query(default=True)
    ) -> TicketAuditResponse:
        output = await container.tickets_uc.audit_and_breakdown_ticket(
            ticket_ref, schedule_reminders=schedule_reminders
        )
        if output is None:
            raise HTTPException(status_code=404, detail=f"Ticket '{ticket_ref}' not found")
        assessment = _to_critique_dto(output.assessment)
        assert assessment is not None
        return TicketAuditResponse(
            ticket=_to_ticket_dto(output.ticket) if output.ticket else None,
            assessment=assessment,
            subtask_plan=output.subtask_plan,
            reminder_plan=output.reminder_plan,
            advisor_message=output.advisor_message,
            workflow_trace=output.workflow_trace,
        )

    @app.patch("/api/v1/subtasks/{subtask_id}")
    async def toggle_subtask(subtask_id: str, req: SubtaskToggleRequest) -> SubtaskDTO:
        sub = await container.tickets_uc.toggle_subtask(subtask_id, req.is_done)
        if sub is None:
            raise HTTPException(status_code=404, detail="Subtask not found")
        return SubtaskDTO(
            id=sub.id,
            ticket_id=sub.ticket_id,
            title=sub.title,
            estimated_minutes=sub.estimated_minutes,
            order_index=sub.order_index,
            is_done=sub.is_done,
            due_at=sub.due_at,
        )

    @app.get("/api/v1/triage")
    async def daily_triage() -> dict[str, Any]:
        triage = await container.tickets_uc.run_daily_triage()
        return {
            "headline": triage.headline,
            "top_priorities": triage.top_priorities,
            "critical_warnings": triage.critical_warnings,
            "breakdown_candidates": triage.breakdown_candidates,
            "recommended_first_action": triage.recommended_first_action,
            "spoken_brief": triage.spoken_brief,
        }

    # ------------------------------------------------------------------
    # Proactive Reminders & Breakdown Nudges
    # ------------------------------------------------------------------

    @app.get("/api/v1/reminders", response_model=list[ReminderDTO])
    async def list_reminders(status: str | None = None) -> list[ReminderDTO]:
        st = ReminderStatus(status) if status else None
        items = await container.reminders_uc.list_reminders(status=st)
        return [
            ReminderDTO(
                id=r.id,
                ticket_id=r.ticket_id,
                title=r.title,
                message=r.message,
                remind_at=r.remind_at,
                kind=r.kind.value,
                status=r.status.value,
                channel_targets=r.channel_targets,
                created_at=r.created_at,
                sent_at=r.sent_at,
            )
            for r in items
        ]

    @app.post("/api/v1/reminders", response_model=ReminderDTO)
    async def create_reminder(req: ReminderCreateRequest) -> ReminderDTO:
        remind_at = (
            req.remind_at
            if req.remind_at is not None
            else datetime.now(UTC) + timedelta(minutes=req.in_minutes or 30)
        )
        r = await container.reminders_uc.schedule_reminder(
            title=req.title,
            message=req.message,
            remind_at=remind_at,
            kind=ReminderKind(req.kind),
            ticket_id=req.ticket_id,
            channel_targets=req.channel_targets,
        )
        return ReminderDTO(
            id=r.id,
            ticket_id=r.ticket_id,
            title=r.title,
            message=r.message,
            remind_at=r.remind_at,
            kind=r.kind.value,
            status=r.status.value,
            channel_targets=r.channel_targets,
            created_at=r.created_at,
            sent_at=r.sent_at,
        )

    @app.post("/api/v1/reminders/{reminder_id}/snooze", response_model=ReminderDTO)
    async def snooze_reminder(reminder_id: str, minutes: int = Query(default=30, ge=1)) -> ReminderDTO:
        r = await container.reminders_uc.snooze_reminder(reminder_id, minutes=minutes)
        if r is None:
            raise HTTPException(status_code=404, detail="Reminder not found")
        return ReminderDTO(
            id=r.id,
            ticket_id=r.ticket_id,
            title=r.title,
            message=r.message,
            remind_at=r.remind_at,
            kind=r.kind.value,
            status=r.status.value,
            channel_targets=r.channel_targets,
            created_at=r.created_at,
            sent_at=r.sent_at,
        )

    @app.post("/api/v1/reminders/{reminder_id}/complete")
    async def complete_reminder(reminder_id: str) -> dict[str, str]:
        r = await container.reminders_uc.update_status(reminder_id, ReminderStatus.COMPLETED)
        if r is None:
            raise HTTPException(status_code=404, detail="Reminder not found")
        return {"status": r.status.value}

    @app.post("/api/v1/reminders/scan-breakdowns")
    async def trigger_breakdown_scan() -> dict[str, Any]:
        nudges = await container.reminders_uc.scan_and_nudge_unbroken_tasks()
        return {"nudges_created": len(nudges), "titles": [n.title for n in nudges]}

    # ------------------------------------------------------------------
    # Long-Term Memory & Extensible Knowledge Base (RAG)
    # ------------------------------------------------------------------

    @app.get("/api/v1/memories", response_model=list[MemoryDTO])
    async def list_memories(query: str | None = None) -> list[MemoryDTO]:
        items = (
            await container.memory_uc.recall(query, limit=20)
            if query
            else await container.memory_uc.list_memories(limit=100)
        )
        return [
            MemoryDTO(
                id=m.id,
                user_id=m.user_id,
                category=m.category.value,
                content=m.content,
                importance=m.importance,
                tags=m.tags,
                source=m.source,
                created_at=m.created_at,
            )
            for m in items
        ]

    @app.post("/api/v1/memories", response_model=MemoryDTO)
    async def add_memory(req: MemoryCreateRequest) -> MemoryDTO:
        cat = (
            MemoryCategory(req.category.lower())
            if req.category.lower() in {c.value for c in MemoryCategory}
            else MemoryCategory.FACT
        )
        m = await container.memory_uc.remember(
            content=req.content, category=cat, importance=req.importance, tags=req.tags
        )
        return MemoryDTO(
            id=m.id,
            user_id=m.user_id,
            category=m.category.value,
            content=m.content,
            importance=m.importance,
            tags=m.tags,
            source=m.source,
            created_at=m.created_at,
        )

    @app.delete("/api/v1/memories/{memory_id}")
    async def delete_memory(memory_id: str) -> dict[str, bool]:
        ok = await container.memory_uc.forget(memory_id)
        if not ok:
            raise HTTPException(status_code=404, detail="Memory not found")
        return {"deleted": True}

    @app.get("/api/v1/knowledge", response_model=list[KnowledgeDocDTO])
    async def list_knowledge() -> list[KnowledgeDocDTO]:
        docs = await container.memory_uc.list_documents()
        return [
            KnowledgeDocDTO(
                id=d.id,
                title=d.title,
                source_path=d.source_path,
                tags=d.tags,
                chunk_count=d.chunk_count,
                preview=d.content[:240],
                updated_at=d.updated_at,
            )
            for d in docs
        ]

    @app.post("/api/v1/knowledge", response_model=KnowledgeDocDTO)
    async def ingest_knowledge(req: KnowledgeIngestRequest) -> KnowledgeDocDTO:
        d = await container.memory_uc.ingest_document(
            title=req.title, content=req.content, tags=req.tags
        )
        return KnowledgeDocDTO(
            id=d.id,
            title=d.title,
            source_path=d.source_path,
            tags=d.tags,
            chunk_count=d.chunk_count,
            preview=d.content[:240],
            updated_at=d.updated_at,
        )

    @app.get("/api/v1/knowledge/search")
    async def search_knowledge(q: str = Query(..., min_length=1)) -> list[dict[str, Any]]:
        chunks = await container.memory_uc.search_knowledge(q, limit=6)
        return [
            {
                "document_id": c.document_id,
                "document_title": c.document_title,
                "chunk_index": c.chunk_index,
                "score": c.score,
                "content": c.content,
            }
            for c in chunks
        ]

    @app.delete("/api/v1/knowledge/{document_id}")
    async def delete_knowledge(document_id: str) -> dict[str, bool]:
        ok = await container.memory_uc.delete_document(document_id)
        if not ok:
            raise HTTPException(status_code=404, detail="Knowledge document not found")
        return {"deleted": True}

    # ------------------------------------------------------------------
    # Neo4j AuraDB Cross-AI Knowledge Graph & Multi-AI Chat Importer
    # ------------------------------------------------------------------

    @app.get("/api/v1/graph/status", response_model=GraphStatusDTO)
    async def graph_status() -> GraphStatusDTO:
        stats = await container.graph_uc.get_stats()
        return GraphStatusDTO(
            connected=stats.connected,
            backend=stats.backend,
            entity_count=stats.entity_count,
            relation_count=stats.relation_count,
            conversation_count=stats.conversation_count,
            sources=stats.sources,
            entity_types=stats.entity_types,
        )

    @app.post("/api/v1/graph/import", response_model=GraphImportReportDTO)
    async def import_ai_chat_export(
        file: Annotated[UploadFile, File()],
        source: Annotated[str, Form()] = "auto",
        dry_run: Annotated[bool, Form()] = False,
        force: Annotated[bool, Form()] = False,
        max_conversations: Annotated[int | None, Form()] = None,
    ) -> GraphImportReportDTO:
        raw = await file.read()
        if not raw:
            raise HTTPException(status_code=400, detail="Uploaded export file is empty")
        report = await container.graph_uc.import_export_bytes(
            file.filename or "export.json",
            raw,
            source_hint=source,
            dry_run=dry_run,
            force=force,
            max_conversations=max_conversations,
        )
        return GraphImportReportDTO(
            source_ai=report.source_ai,
            total_conversations=report.total_conversations,
            imported_conversations=report.imported_conversations,
            skipped_duplicates=report.skipped_duplicates,
            skipped_trivial=report.skipped_trivial,
            failed_conversations=report.failed_conversations,
            entities_upserted=report.entities_upserted,
            relations_upserted=report.relations_upserted,
            errors=report.errors,
            dry_run=report.dry_run,
        )

    @app.get("/api/v1/graph/search", response_model=list[GraphSearchHitDTO])
    async def search_knowledge_graph(
        q: str = Query(..., min_length=1),
        source_ai: str | None = Query(default=None),
        limit: int = Query(default=8, ge=1, le=50),
        hops: int = Query(default=1, ge=1, le=2),
    ) -> list[GraphSearchHitDTO]:
        hits = await container.graph_uc.search_graph(
            q, source_ai=source_ai, limit=limit, hops=hops
        )
        return [
            GraphSearchHitDTO(
                canonical_key=h.canonical_key,
                name=h.name,
                entity_type=h.entity_type,
                summary=h.summary,
                source_ais=h.source_ais,
                score=h.score,
                connections=h.connections,
            )
            for h in hits
        ]

    @app.get("/api/v1/graph/entity/{entity_name}")
    async def get_graph_entity_neighborhood(
        entity_name: str,
        hops: int = Query(default=2, ge=1, le=3),
        limit: int = Query(default=25, ge=1, le=100),
    ) -> dict[str, Any]:
        return await container.graph_uc.explore_entity(
            entity_name, hops=hops, limit=limit
        )

    @app.get("/api/v1/graph/ontology")
    async def graph_ontology() -> dict[str, Any]:
        return ONTOLOGY_SCHEMA

    @app.get("/api/v1/graph/subgraph")
    async def get_graph_subgraph(
        source_ai: str | None = Query(default=None),
        limit: int = Query(default=80, ge=1, le=300),
    ) -> dict[str, Any]:
        data = await container.graph_uc.get_subgraph(source_ai=source_ai, limit=limit)
        stats = await container.graph_uc.get_stats()
        return {
            **data,
            "stats": {
                "connected": stats.connected,
                "backend": stats.backend,
                "entity_count": stats.entity_count,
                "relation_count": stats.relation_count,
                "conversation_count": stats.conversation_count,
                "sources": stats.sources,
                "entity_types": stats.entity_types,
            },
            "ontology": ONTOLOGY_SCHEMA,
        }

    @app.get("/api/v1/graph/imports")
    async def list_graph_imports(
        source_ai: str | None = Query(default=None),
        limit: int = Query(default=100, ge=1, le=500),
    ) -> list[dict[str, Any]]:
        return await container.graph_uc.list_imports(source_ai=source_ai, limit=limit)

    # ------------------------------------------------------------------
    # Modular Skills & External Connectors Registry
    # ------------------------------------------------------------------

    @app.get("/api/v1/skills")
    async def list_skills() -> dict[str, Any]:
        return {
            "skills": [
                {
                    "name": s.name,
                    "category": s.category,
                    "description": s.description,
                    "parameters_schema": s.parameters_schema,
                    "enabled": s.enabled,
                }
                for s in container.skill_registry.list_metadata()
            ],
            "connectors": container.connector_registry.list_connectors(),
        }

    @app.post("/api/v1/skills/{skill_name}/execute")
    async def execute_skill(skill_name: str, req: SkillExecuteRequest) -> dict[str, Any]:
        res = await container.skill_registry.execute(skill_name, req.params)
        return {"success": res.success, "summary": res.summary, "data": res.data}

    # ------------------------------------------------------------------
    # Natural Voice Endpoints
    # ------------------------------------------------------------------

    @app.get("/api/v1/voice/voices")
    async def list_voices() -> dict[str, Any]:
        if container.chat_uc.uses_voxcpm2:
            return {
                "active_provider": f"voxcpm2 ({container.voxcpm2_voice.model_id})",
                "default_voice": container.voxcpm2_voice.default_voice,
                "curated_voices": VOXCPM2_CURATED_VOICES,
            }
        return {
            "active_provider": f"lfm3_audio ({container.lfm3_voice.model_id})"
            if container.chat_uc.uses_lfm3_audio
            else "disabled",
            "default_voice": container.lfm3_voice.default_voice,
            "curated_voices": LFM3_CURATED_VOICES,
        }

    @app.post("/api/v1/voice/synthesize")
    async def synthesize_voice(req: VoiceSynthesizeRequest) -> Response:
        emotion = (
            AvatarEmotion(req.emotion.lower())
            if req.emotion.lower() in {e.value for e in AvatarEmotion}
            else AvatarEmotion.NEUTRAL
        )
        res = await container.chat_uc.speak_message(
            req.text, emotion=emotion, voice_override=req.voice_override
        )
        if res is None:
            raise HTTPException(status_code=503, detail="Voice engine unavailable")
        return Response(content=res.audio_bytes, media_type=res.mime_type)

    @app.post("/api/v1/voice/transcribe")
    async def transcribe_voice(request: Request) -> dict[str, str]:
        ct = (request.headers.get("content-type") or "").lower()
        if "application/json" in ct:
            body = await request.json()
            raw_b64 = str(body.get("audio_base64") or "")
            if not raw_b64:
                raise HTTPException(status_code=400, detail="audio_base64 is required")
            data = base64.b64decode(raw_b64)
            mime_type = str(body.get("mime_type") or "audio/webm")
        else:
            form = await request.form()
            upload = form.get("file")
            if upload is None or not hasattr(upload, "read"):
                raise HTTPException(status_code=400, detail="file upload is required")
            data = await upload.read()
            mime_type = getattr(upload, "content_type", None) or "audio/webm"
        text = await container.chat_uc.transcribe_audio(
            data,
            mime_type=mime_type,
            language=container.settings.assistant_language,
        )
        return {
            "text": text,
            "provider": container.stt.provider_name if container.stt else "none",
        }

    # ------------------------------------------------------------------
    # Real-Time 3D Video-Call WebSocket (ChatdollKit-Style Full Duplex)
    # ------------------------------------------------------------------

    @app.websocket("/ws/call/{session_id}")
    async def ws_video_call(websocket: WebSocket, session_id: str) -> None:
        await container.ws_hub.register(session_id, websocket)
        active_task: asyncio.Task[None] | None = None

        await container.ws_hub.send_json(
            session_id,
            {
                "type": "ready",
                "session_id": session_id,
                "assistant_name": container.settings.assistant_name,
                "engine": container.orchestrator.status_summary(),
                "tts_provider": "voxcpm2"
                if container.chat_uc.uses_voxcpm2
                else ("lfm3_audio" if container.chat_uc.uses_lfm3_audio else "none"),
            },
        )

        async def _process_turn(
            text: str, voice_enabled: bool, voice_override: str | None
        ) -> None:
            try:
                await container.ws_hub.send_json(
                    session_id,
                    {"type": "assistant_thinking", "emotion": "thinking", "animation": "tilt"},
                )
                result, audio = await container.chat_uc.handle_text_turn(
                    session_id=session_id,
                    user_id="owner",
                    message=text,
                    channel=ChannelType.WEB_CALL,
                    synthesize_voice=voice_enabled,
                    voice_override=voice_override,
                )
                await container.ws_hub.send_json(
                    session_id,
                    {
                        "type": "assistant_reply",
                        "session_id": session_id,
                        "display_text": result.display_text,
                        "spoken_text": result.spoken_text,
                        "emotion": result.emotion.value,
                        "animation": result.animation.value,
                        "cues": [
                            {
                                "emotion": c.emotion.value,
                                "animation": c.animation.value,
                                "position_ratio": c.position_ratio,
                                "intensity": c.intensity,
                            }
                            for c in result.cues
                        ],
                        "critique": _to_critique_dto(result.critique).model_dump(mode="json")
                        if result.critique
                        else None,
                        "audio_base64": base64.b64encode(audio.audio_bytes).decode("ascii")
                        if audio
                        else None,
                        "audio_mime_type": audio.mime_type if audio else None,
                        "tts_provider": audio.provider if audio else None,
                        "created_ticket_ids": result.created_ticket_ids,
                        "scheduled_reminder_ids": result.scheduled_reminder_ids,
                        "tool_trace": result.tool_trace,
                        "engine_used": result.engine_used,
                    },
                )
            except asyncio.CancelledError:
                await container.ws_hub.send_json(session_id, {"type": "interrupted"})
                raise
            except Exception as exc:
                logger.exception("WebSocket turn processing error")
                await container.ws_hub.send_json(
                    session_id, {"type": "error", "message": str(exc)}
                )

        async def _process_pcm_turn(
            pcm_bytes: bytes, sample_rate: int, voice_override: str | None
        ) -> None:
            try:
                await container.ws_hub.send_json(
                    session_id,
                    {"type": "assistant_thinking", "emotion": "thinking", "animation": "tilt"},
                )
                result, audio, user_transcript = await container.chat_uc.handle_pcm_voice_turn(
                    session_id=session_id,
                    user_id="owner",
                    pcm_bytes=pcm_bytes,
                    sample_rate=sample_rate,
                    channel=ChannelType.WEB_CALL,
                    voice_override=voice_override,
                )
                if user_transcript:
                    await container.ws_hub.send_json(
                        session_id, {"type": "user_transcript", "text": user_transcript}
                    )
                await container.ws_hub.send_json(
                    session_id,
                    {
                        "type": "assistant_reply",
                        "session_id": session_id,
                        "display_text": result.display_text,
                        "spoken_text": result.spoken_text,
                        "emotion": result.emotion.value,
                        "animation": result.animation.value,
                        "cues": [
                            {
                                "emotion": c.emotion.value,
                                "animation": c.animation.value,
                                "position_ratio": c.position_ratio,
                                "intensity": c.intensity,
                            }
                            for c in result.cues
                        ],
                        "critique": _to_critique_dto(result.critique).model_dump(mode="json")
                        if result.critique
                        else None,
                        "audio_base64": base64.b64encode(audio.audio_bytes).decode("ascii")
                        if audio
                        else None,
                        "audio_mime_type": audio.mime_type if audio else None,
                        "tts_provider": audio.provider if audio else None,
                        "created_ticket_ids": result.created_ticket_ids,
                        "scheduled_reminder_ids": result.scheduled_reminder_ids,
                        "tool_trace": result.tool_trace,
                        "engine_used": result.engine_used,
                    },
                )
            except asyncio.CancelledError:
                await container.ws_hub.send_json(session_id, {"type": "interrupted"})
                raise
            except Exception as exc:
                logger.exception("WebSocket PCM native voice turn error")
                await container.ws_hub.send_json(
                    session_id, {"type": "error", "message": str(exc)}
                )

        try:
            while True:
                msg = await websocket.receive_json()
                kind = msg.get("type", "")

                if kind == "ping":
                    await container.ws_hub.send_json(session_id, {"type": "pong"})
                elif kind == "interrupt":
                    if active_task and not active_task.done():
                        active_task.cancel()
                    await container.ws_hub.send_json(session_id, {"type": "interrupted"})
                elif kind == "user_text":
                    text = str(msg.get("text", "")).strip()
                    if not text:
                        continue
                    if active_task and not active_task.done():
                        active_task.cancel()
                    voice_enabled = bool(msg.get("voice_enabled", True))
                    voice_override = msg.get("voice_override")
                    active_task = asyncio.create_task(
                        _process_turn(text, voice_enabled, voice_override)
                    )
                elif kind == "user_pcm_audio":
                    b64 = str(msg.get("pcm_base64", ""))
                    sr = int(msg.get("sample_rate", 16000))
                    if not b64:
                        continue
                    pcm_bytes = base64.b64decode(b64)
                    if active_task and not active_task.done():
                        active_task.cancel()
                    active_task = asyncio.create_task(
                        _process_pcm_turn(pcm_bytes, sr, msg.get("voice_override"))
                    )
                elif kind == "user_audio":
                    b64 = str(msg.get("audio_base64", ""))
                    mime = str(msg.get("mime_type", "audio/webm"))
                    if not b64:
                        continue
                    raw_audio = base64.b64decode(b64)
                    transcript = await container.chat_uc.transcribe_audio(
                        raw_audio,
                        mime_type=mime,
                        language=container.settings.assistant_language,
                    )
                    if not transcript:
                        await container.ws_hub.send_json(
                            session_id,
                            {
                                "type": "transcription_empty",
                                "message": "Suara tidak terdeteksi atau STT server belum diisi API key.",
                            },
                        )
                        continue
                    await container.ws_hub.send_json(
                        session_id, {"type": "user_transcript", "text": transcript}
                    )
                    if active_task and not active_task.done():
                        active_task.cancel()
                    active_task = asyncio.create_task(
                        _process_turn(
                            transcript,
                            bool(msg.get("voice_enabled", True)),
                            msg.get("voice_override"),
                        )
                    )
        except WebSocketDisconnect:
            if active_task and not active_task.done():
                active_task.cancel()
            container.ws_hub.unregister(session_id)

    return app


app = create_app()
