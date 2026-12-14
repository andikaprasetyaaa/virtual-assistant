"""Domain entities."""

from rin_assistant.domain.entities.avatar import (
    AvatarAnimation,
    AvatarCue,
    AvatarEmotion,
    ParsedAvatarResponse,
)
from rin_assistant.domain.entities.conversation import (
    AgentTurnResult,
    ChannelType,
    ConversationMessage,
    MessageRole,
)
from rin_assistant.domain.entities.memory import (
    KnowledgeChunk,
    KnowledgeDocument,
    MemoryCategory,
    MemoryItem,
)
from rin_assistant.domain.entities.reminder import (
    Reminder,
    ReminderKind,
    ReminderStatus,
)
from rin_assistant.domain.entities.ticket import (
    CriticalAssessment,
    Subtask,
    Ticket,
    TicketPriority,
    TicketStatus,
)

__all__ = [
    "AgentTurnResult",
    "AvatarAnimation",
    "AvatarCue",
    "AvatarEmotion",
    "ChannelType",
    "ConversationMessage",
    "CriticalAssessment",
    "KnowledgeChunk",
    "KnowledgeDocument",
    "MemoryCategory",
    "MemoryItem",
    "MessageRole",
    "ParsedAvatarResponse",
    "Reminder",
    "ReminderKind",
    "ReminderStatus",
    "Subtask",
    "Ticket",
    "TicketPriority",
    "TicketStatus",
]
