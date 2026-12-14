"""Repository Ports for persistence independence."""

from __future__ import annotations

from abc import ABC, abstractmethod
from datetime import datetime

from rin_assistant.domain.entities.conversation import ConversationMessage
from rin_assistant.domain.entities.memory import (
    KnowledgeChunk,
    KnowledgeDocument,
    MemoryCategory,
    MemoryItem,
)
from rin_assistant.domain.entities.reminder import Reminder, ReminderStatus
from rin_assistant.domain.entities.ticket import Subtask, Ticket, TicketStatus


class TicketRepository(ABC):
    @abstractmethod
    async def next_ticket_code(self) -> str: ...

    @abstractmethod
    async def create(self, ticket: Ticket) -> Ticket: ...

    @abstractmethod
    async def get_by_id(self, ticket_id: str) -> Ticket | None: ...

    @abstractmethod
    async def get_by_code(self, code: str) -> Ticket | None: ...

    @abstractmethod
    async def list_tickets(
        self,
        *,
        status: TicketStatus | None = None,
        active_only: bool = False,
        limit: int = 100,
    ) -> list[Ticket]: ...

    @abstractmethod
    async def update(self, ticket: Ticket) -> Ticket: ...

    @abstractmethod
    async def delete(self, ticket_id: str) -> bool: ...

    @abstractmethod
    async def replace_subtasks(self, ticket_id: str, subtasks: list[Subtask]) -> list[Subtask]: ...

    @abstractmethod
    async def toggle_subtask(self, subtask_id: str, is_done: bool) -> Subtask | None: ...


class ReminderRepository(ABC):
    @abstractmethod
    async def create(self, reminder: Reminder) -> Reminder: ...

    @abstractmethod
    async def get_by_id(self, reminder_id: str) -> Reminder | None: ...

    @abstractmethod
    async def list_reminders(
        self,
        *,
        status: ReminderStatus | None = None,
        ticket_id: str | None = None,
        limit: int = 100,
    ) -> list[Reminder]: ...

    @abstractmethod
    async def list_due(self, now: datetime) -> list[Reminder]: ...

    @abstractmethod
    async def update(self, reminder: Reminder) -> Reminder: ...

    @abstractmethod
    async def has_recent_nudge(self, ticket_id: str, since: datetime) -> bool: ...


class MemoryRepository(ABC):
    @abstractmethod
    async def add(self, item: MemoryItem) -> MemoryItem: ...

    @abstractmethod
    async def list_memories(
        self,
        *,
        user_id: str = "owner",
        category: MemoryCategory | None = None,
        limit: int = 100,
    ) -> list[MemoryItem]: ...

    @abstractmethod
    async def search(
        self,
        query: str,
        *,
        user_id: str = "owner",
        limit: int = 8,
    ) -> list[MemoryItem]: ...

    @abstractmethod
    async def delete(self, memory_id: str) -> bool: ...


class KnowledgeRepository(ABC):
    @abstractmethod
    async def upsert_document(
        self, doc: KnowledgeDocument, chunks: list[KnowledgeChunk]
    ) -> KnowledgeDocument: ...

    @abstractmethod
    async def list_documents(self, limit: int = 100) -> list[KnowledgeDocument]: ...

    @abstractmethod
    async def search_chunks(self, query: str, limit: int = 6) -> list[KnowledgeChunk]: ...

    @abstractmethod
    async def delete_document(self, document_id: str) -> bool: ...


class ConversationRepository(ABC):
    @abstractmethod
    async def append_message(self, message: ConversationMessage) -> ConversationMessage: ...

    @abstractmethod
    async def list_messages(
        self, session_id: str, limit: int = 50
    ) -> list[ConversationMessage]: ...
