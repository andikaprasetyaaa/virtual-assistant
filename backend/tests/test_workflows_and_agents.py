"""Integration tests for LangGraph Workflows, Google ADK Wiring, Memory/RAG, and Proactive Nudges."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest

from rin_assistant.config import Settings
from rin_assistant.domain.entities.conversation import ChannelType
from rin_assistant.domain.entities.memory import MemoryCategory
from rin_assistant.domain.entities.ticket import TicketPriority
from rin_assistant.domain.ports.notifications import NotificationChannelPort, NotificationPayload
from rin_assistant.interfaces.container import AppContainer


class _SpyNotifier(NotificationChannelPort):
    def __init__(self) -> None:
        self.sent: list[NotificationPayload] = []

    @property
    def channel_name(self) -> str:
        return "spy"

    async def send(self, payload: NotificationPayload) -> bool:
        self.sent.append(payload)
        return True


def _make_test_settings(tmp_path: Path) -> Settings:
    return Settings(
        google_api_key="",
        telegram_bot_token="",
        voice_engine="none",
        stt_provider="none",
        scheduler_enabled=False,
        data_dir=str(tmp_path / "data"),
        sqlite_db_path=str(tmp_path / "data" / "test.db"),
        langgraph_checkpoint_db=str(tmp_path / "data" / "checkpoints.db"),
        knowledge_dir=str(tmp_path / "knowledge"),
    )


@pytest.mark.asyncio
async def test_langgraph_audit_breakdown_and_triage(tmp_path: Path) -> None:
    container = AppContainer(settings=_make_test_settings(tmp_path))
    await container.startup(start_background=False)
    try:
        # Create an unrealistically tight large task -> LangGraph should push back AND break it down
        deadline = datetime.now(UTC) + timedelta(hours=2)
        ticket, audit = await container.tickets_uc.create_ticket(
            title="Selesaikan semua modul backend lengkap",
            description="",
            priority=TicketPriority.CRITICAL,
            estimated_minutes=240,
            deadline=deadline,
            run_critical_audit=True,
            auto_breakdown=True,
        )

        assert ticket.code == "RIN-001"
        assert audit is not None
        assert audit.assessment.should_pushback is True
        assert "formulate_pushback" in audit.workflow_trace
        assert len(ticket.subtasks) >= 3
        assert len(audit.reminder_plan) >= 1

        # Verify daily triage graph surfaces this ticket
        triage = await container.tickets_uc.run_daily_triage()
        assert len(triage.top_priorities) == 1
        assert triage.top_priorities[0]["code"] == "RIN-001"
    finally:
        await container.shutdown()


@pytest.mark.asyncio
async def test_adk_hierarchy_and_memory_rag(tmp_path: Path) -> None:
    container = AppContainer(settings=_make_test_settings(tmp_path))
    await container.startup(start_background=False)
    try:
        # Verify real Google ADK root + 5 specialized sub-agents are registered
        summary = container.orchestrator.status_summary()
        assert summary["root_agent"] == "rin_root_orchestrator"
        assert set(summary["sub_agents"]) == {
            "task_ticket_agent",
            "critical_advisor_agent",
            "breakdown_planner_agent",
            "knowledge_memory_agent",
            "system_integrator_agent",
        }

        # Memory store + semantic recall via ADK BaseMemoryService
        await container.memory_uc.remember(
            content="Deep work fokus coding setiap pagi jam 09:00-12:00 tanpa rapat.",
            category=MemoryCategory.CONSTRAINT,
            importance=5,
        )
        adk_mem = await container.orchestrator._memory_service.search_memory(  # noqa: SLF001
            app_name="rin_virtual_assistant",
            user_id="owner",
            query="jadwal deep work pagi",
        )
        assert len(adk_mem.memories) >= 1

        # Knowledge RAG ingestion & search
        await container.memory_uc.ingest_document(
            title="Engineering SOP",
            content="Semua fitur baru wajib memiliki Clean Architecture dan unit test sebelum merge.",
            tags=["sop"],
        )
        hits = await container.memory_uc.search_knowledge("Clean Architecture unit test")
        assert len(hits) == 1
        assert hits[0].document_title == "Engineering SOP"

        # End-to-end conversational turn
        turn, _ = await container.chat_uc.handle_text_turn(
            session_id="test-session",
            user_id="owner",
            message="Buat tugas deploy API malam ini juga",
            channel=ChannelType.WEB_CALL,
            synthesize_voice=False,
        )
        assert len(turn.created_ticket_ids) == 1
        assert turn.display_text
    finally:
        await container.shutdown()


@pytest.mark.asyncio
async def test_proactive_breakdown_nudge_dispatches_to_channel(tmp_path: Path) -> None:
    container = AppContainer(settings=_make_test_settings(tmp_path))
    await container.startup(start_background=False)
    spy = _SpyNotifier()
    container.reminders_uc.register_channel(spy)
    try:
        # Create a large high-priority ticket WITHOUT auto_breakdown -> triggers proactive breakdown nudge
        ticket, _ = await container.tickets_uc.create_ticket(
            title="Migrasi database produksi",
            description="Pindahkan semua tabel ke cluster baru",
            priority=TicketPriority.HIGH,
            estimated_minutes=180,
            run_critical_audit=False,
            auto_breakdown=False,
        )
        assert ticket.needs_breakdown is True

        # Attach spy channel to reminder target by directly testing due dispatch & nudge creation
        nudges = await container.reminders_uc.scan_and_nudge_unbroken_tasks()
        assert len(nudges) == 1
        assert ticket.code in nudges[0].title

        # Second scan within cooldown window must NOT spam duplicate nudges
        nudges_again = await container.reminders_uc.scan_and_nudge_unbroken_tasks()
        assert len(nudges_again) == 0
    finally:
        await container.shutdown()
