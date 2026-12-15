"""Clean Dependency Injection Composition Root wiring all architectural layers."""

from __future__ import annotations

import asyncio
import logging

from rin_assistant.application.use_cases.chat import ConductConversationUseCase
from rin_assistant.application.use_cases.knowledge_graph import KnowledgeGraphUseCase
from rin_assistant.application.use_cases.memory_knowledge import MemoryAndKnowledgeUseCase
from rin_assistant.application.use_cases.reminders import ManageRemindersUseCase
from rin_assistant.application.use_cases.tickets import ManageTicketsUseCase
from rin_assistant.config import Settings
from rin_assistant.infrastructure.agents.adk.orchestrator import GoogleADKOrchestrator
from rin_assistant.infrastructure.agents.langgraph.task_audit_graph import (
    LangGraphTaskWorkflowEngine,
)
from rin_assistant.infrastructure.channels.telegram.bot import TelegramBotAdapter
from rin_assistant.infrastructure.graph.gemini_extractor import GeminiGraphExtractor
from rin_assistant.infrastructure.graph.neo4j_adapter import (
    Neo4jAuraKnowledgeGraphRepository,
    NullKnowledgeGraphRepository,
)
from rin_assistant.infrastructure.persistence.database import AsyncSQLiteDatabase
from rin_assistant.infrastructure.persistence.sqlite_repositories import (
    SQLiteConversationRepository,
    SQLiteIngestionCheckpointRepository,
    SQLiteKnowledgeRepository,
    SQLiteMemoryRepository,
    SQLiteReminderRepository,
    SQLiteTicketRepository,
)
from rin_assistant.infrastructure.scheduler.proactive_scheduler import ProactiveScheduler
from rin_assistant.infrastructure.skills.builtin_skills import (
    CriticalAdvisorSkill,
    KnowledgeGraphSkill,
    KnowledgeSearchSkill,
    MemorySkill,
    ReminderSkill,
    TaskBreakdownSkill,
    TicketingSkill,
)
from rin_assistant.infrastructure.skills.connectors import (
    ExternalSystemBridgeConnector,
    WebhookConnector,
)
from rin_assistant.infrastructure.skills.registry import ConnectorRegistry, SkillRegistry
from rin_assistant.infrastructure.voice.lfm3_audio_engine import (
    LFM3AudioEngine,
    LFM3AudioSTTAdapter,
)
from rin_assistant.infrastructure.voice.stt_adapters import (
    GeminiAudioSTTAdapter,
    GroqWhisperSTTAdapter,
    OpenAIWhisperSTTAdapter,
)
from rin_assistant.infrastructure.voice.voxcpm2_engine import VoxCPM2IndonesianVoiceEngine
from rin_assistant.interfaces.api.ws_manager import WebSocketCallHub

logger = logging.getLogger(__name__)


class AppContainer:
    """Single Composition Root instantiating and managing lifecycle of every component."""

    def __init__(self, settings: Settings | None = None) -> None:
        self.settings = settings or Settings()

        # 1. Persistence Layer
        self.db = AsyncSQLiteDatabase(self.settings.resolved_sqlite_db)
        self.ticket_repo = SQLiteTicketRepository(self.db)
        self.reminder_repo = SQLiteReminderRepository(self.db)
        self.memory_repo = SQLiteMemoryRepository(self.db)
        self.knowledge_repo = SQLiteKnowledgeRepository(self.db)
        self.conversation_repo = SQLiteConversationRepository(self.db)
        self.checkpoint_repo = SQLiteIngestionCheckpointRepository(self.db)

        # 1b. Neo4j AuraDB Cross-AI Knowledge Graph
        self.graph_repo = (
            Neo4jAuraKnowledgeGraphRepository(self.settings)
            if self.settings.has_neo4j_config
            else NullKnowledgeGraphRepository()
        )
        self.graph_extractor = GeminiGraphExtractor(self.settings)

        # 2. LangGraph Stateful Workflow Engine
        self.workflow_engine = LangGraphTaskWorkflowEngine(
            settings=self.settings,
            ticket_repo=self.ticket_repo,
            reminder_repo=self.reminder_repo,
            memory_repo=self.memory_repo,
            checkpoint_db_path=self.settings.resolved_checkpoint_db,
        )

        # 3. Inbound/Outbound Notification Hubs
        self.ws_hub = WebSocketCallHub()

        # 4. Application Layer Use Cases
        self.tickets_uc = ManageTicketsUseCase(self.ticket_repo, self.workflow_engine)
        self.reminders_uc = ManageRemindersUseCase(
            self.reminder_repo, self.ticket_repo, channels=[self.ws_hub]
        )
        self.memory_uc = MemoryAndKnowledgeUseCase(self.memory_repo, self.knowledge_repo)
        self.graph_uc = KnowledgeGraphUseCase(
            self.graph_repo, self.graph_extractor, self.checkpoint_repo
        )

        # 5. Modular Skills & External Connector Registries
        self.skill_registry = SkillRegistry()
        for skill in (
            TicketingSkill(self.tickets_uc),
            CriticalAdvisorSkill(self.tickets_uc),
            TaskBreakdownSkill(self.tickets_uc),
            ReminderSkill(self.reminders_uc),
            MemorySkill(self.memory_uc),
            KnowledgeSearchSkill(self.memory_uc),
            KnowledgeGraphSkill(self.graph_uc),
        ):
            self.skill_registry.register(skill)

        self.connector_registry = ConnectorRegistry()
        self.connector_registry.register(WebhookConnector())
        self.connector_registry.register(ExternalSystemBridgeConnector())

        # 6. Google ADK Multi-Agent Orchestrator
        self.orchestrator = GoogleADKOrchestrator(
            settings=self.settings,
            tickets_uc=self.tickets_uc,
            reminders_uc=self.reminders_uc,
            memory_uc=self.memory_uc,
            memory_repo=self.memory_repo,
            skill_registry=self.skill_registry,
            connector_registry=self.connector_registry,
            graph_uc=self.graph_uc,
        )

        # 7. Local 48kHz Natural Indonesian Voice (VoxCPM2-8bit MLX) + LFM3 fallback + Fluent ID STT
        self.voxcpm2_voice = VoxCPM2IndonesianVoiceEngine(self.settings)
        self.lfm3_voice = LFM3AudioEngine(self.settings)
        self.stt = self._create_stt()
        self._warmup_task: asyncio.Task[None] | None = None

        self.chat_uc = ConductConversationUseCase(
            orchestrator=self.orchestrator,
            conversation_repo=self.conversation_repo,
            stt=self.stt,
            voxcpm2_voice=self.voxcpm2_voice,
            lfm3_voice=self.lfm3_voice,
        )

        # 8. Telegram BotFather Adapter (also registered as proactive notification channel)
        self.telegram_bot = TelegramBotAdapter(
            settings=self.settings,
            chat_uc=self.chat_uc,
            tickets_uc=self.tickets_uc,
            reminders_uc=self.reminders_uc,
            memory_uc=self.memory_uc,
        )
        self.reminders_uc.register_channel(self.telegram_bot)

        # 9. Proactive APScheduler
        self.scheduler = ProactiveScheduler(
            settings=self.settings,
            reminders_uc=self.reminders_uc,
            tickets_uc=self.tickets_uc,
        )

    def _create_stt(self):
        if self.settings.stt_provider == "none":
            return None
        if self.settings.stt_provider == "lfm3_audio" and self.lfm3_voice.is_available:
            return LFM3AudioSTTAdapter(self.lfm3_voice)
        if self.settings.stt_provider == "groq" and self.settings.groq_api_key.strip():
            return GroqWhisperSTTAdapter(self.settings)
        if self.settings.stt_provider == "openai" and self.settings.openai_api_key.strip():
            return OpenAIWhisperSTTAdapter(self.settings)
        if self.settings.has_gemini_key:
            return GeminiAudioSTTAdapter(self.settings)
        return None

    async def startup(self, *, start_background: bool = True) -> None:
        self.settings.resolved_data_dir.mkdir(parents=True, exist_ok=True)
        await self.db.connect()
        await self.workflow_engine.initialize()
        if self.graph_repo.is_enabled:
            try:
                await self.graph_repo.initialize()
                logger.info("Neo4j AuraDB Knowledge Graph initialized")
            except Exception as exc:
                logger.warning("Neo4j AuraDB initialization skipped (%s)", exc)
        indexed = await self.memory_uc.sync_directory(self.settings.resolved_knowledge_dir)
        logger.info("Knowledge base synced: %d document(s)", indexed)
        if start_background:
            self.scheduler.start()
            await self.telegram_bot.start()
            if self.voxcpm2_voice.is_available:
                self._warmup_task = asyncio.create_task(self.voxcpm2_voice.warmup())
            elif self.lfm3_voice.is_available:
                self._warmup_task = asyncio.create_task(self.lfm3_voice.warmup())

    async def shutdown(self) -> None:
        if self._warmup_task and not self._warmup_task.done():
            self._warmup_task.cancel()
        self.scheduler.stop()
        await self.telegram_bot.stop()
        await self.workflow_engine.close()
        await self.graph_repo.close()
        await self.db.close()
