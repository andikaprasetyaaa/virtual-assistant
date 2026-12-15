"""Concrete SQLite implementations of all Domain Repository Ports."""

from __future__ import annotations

import json
from datetime import UTC, datetime

from rin_assistant.domain.entities.avatar import AvatarAnimation, AvatarEmotion
from rin_assistant.domain.entities.conversation import (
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
from rin_assistant.domain.entities.reminder import Reminder, ReminderKind, ReminderStatus
from rin_assistant.domain.entities.ticket import (
    Subtask,
    Ticket,
    TicketPriority,
    TicketStatus,
)
from rin_assistant.domain.ports.knowledge_graph import IngestionCheckpointRepository
from rin_assistant.domain.ports.repositories import (
    ConversationRepository,
    KnowledgeRepository,
    MemoryRepository,
    ReminderRepository,
    TicketRepository,
)
from rin_assistant.infrastructure.persistence.database import AsyncSQLiteDatabase
from rin_assistant.infrastructure.persistence.semantic_index import rank_texts


def _iso(dt: datetime | None) -> str | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=UTC)
    return dt.isoformat()


def _parse_dt(raw: str | None) -> datetime | None:
    if not raw:
        return None
    dt = datetime.fromisoformat(raw)
    return dt if dt.tzinfo else dt.replace(tzinfo=UTC)


class SQLiteTicketRepository(TicketRepository):
    def __init__(self, db: AsyncSQLiteDatabase) -> None:
        self._db = db

    async def next_ticket_code(self) -> str:
        await self._db.conn.execute("UPDATE ticket_seq SET last_num = last_num + 1 WHERE id = 1")
        async with self._db.conn.execute("SELECT last_num FROM ticket_seq WHERE id = 1") as cur:
            row = await cur.fetchone()
        await self._db.conn.commit()
        num = int(row["last_num"]) if row else 1
        return f"RIN-{num:03d}"

    async def create(self, ticket: Ticket) -> Ticket:
        await self._db.conn.execute(
            """
            INSERT INTO tickets (
                id, code, title, description, status, priority, deadline,
                estimated_minutes, tags_json, risk_score, critique_notes,
                source_channel, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                ticket.id,
                ticket.code,
                ticket.title,
                ticket.description,
                ticket.status.value,
                ticket.priority.value,
                _iso(ticket.deadline),
                ticket.estimated_minutes,
                json.dumps(ticket.tags),
                ticket.risk_score,
                ticket.critique_notes,
                ticket.source_channel,
                _iso(ticket.created_at),
                _iso(ticket.updated_at),
            ),
        )
        for sub in ticket.subtasks:
            await self._insert_subtask(sub)
        await self._db.conn.commit()
        return ticket

    async def get_by_id(self, ticket_id: str) -> Ticket | None:
        async with self._db.conn.execute("SELECT * FROM tickets WHERE id = ?", (ticket_id,)) as cur:
            row = await cur.fetchone()
        if row is None:
            return None
        return await self._hydrate_ticket(row)

    async def get_by_code(self, code: str) -> Ticket | None:
        async with self._db.conn.execute(
            "SELECT * FROM tickets WHERE UPPER(code) = UPPER(?)", (code,)
        ) as cur:
            row = await cur.fetchone()
        if row is None:
            return None
        return await self._hydrate_ticket(row)

    async def list_tickets(
        self,
        *,
        status: TicketStatus | None = None,
        active_only: bool = False,
        limit: int = 100,
    ) -> list[Ticket]:
        sql = "SELECT * FROM tickets"
        params: list[object] = []
        clauses: list[str] = []
        if status is not None:
            clauses.append("status = ?")
            params.append(status.value)
        if active_only:
            clauses.append("status NOT IN ('done', 'cancelled')")
        if clauses:
            sql += " WHERE " + " AND ".join(clauses)
        sql += " ORDER BY updated_at DESC LIMIT ?"
        params.append(limit)

        async with self._db.conn.execute(sql, params) as cur:
            rows = await cur.fetchall()
        return [await self._hydrate_ticket(r) for r in rows]

    async def update(self, ticket: Ticket) -> Ticket:
        ticket.updated_at = datetime.now(UTC)
        await self._db.conn.execute(
            """
            UPDATE tickets SET
                title = ?, description = ?, status = ?, priority = ?, deadline = ?,
                estimated_minutes = ?, tags_json = ?, risk_score = ?,
                critique_notes = ?, updated_at = ?
            WHERE id = ?
            """,
            (
                ticket.title,
                ticket.description,
                ticket.status.value,
                ticket.priority.value,
                _iso(ticket.deadline),
                ticket.estimated_minutes,
                json.dumps(ticket.tags),
                ticket.risk_score,
                ticket.critique_notes,
                _iso(ticket.updated_at),
                ticket.id,
            ),
        )
        await self._db.conn.commit()
        return ticket

    async def delete(self, ticket_id: str) -> bool:
        cur = await self._db.conn.execute("DELETE FROM tickets WHERE id = ?", (ticket_id,))
        await self._db.conn.commit()
        return cur.rowcount > 0

    async def replace_subtasks(self, ticket_id: str, subtasks: list[Subtask]) -> list[Subtask]:
        await self._db.conn.execute("DELETE FROM subtasks WHERE ticket_id = ?", (ticket_id,))
        for sub in subtasks:
            await self._insert_subtask(sub)
        await self._db.conn.commit()
        return subtasks

    async def toggle_subtask(self, subtask_id: str, is_done: bool) -> Subtask | None:
        await self._db.conn.execute(
            "UPDATE subtasks SET is_done = ? WHERE id = ?", (1 if is_done else 0, subtask_id)
        )
        await self._db.conn.commit()
        async with self._db.conn.execute("SELECT * FROM subtasks WHERE id = ?", (subtask_id,)) as cur:
            row = await cur.fetchone()
        if row is None:
            return None
        return self._row_to_subtask(row)

    async def _insert_subtask(self, sub: Subtask) -> None:
        await self._db.conn.execute(
            """
            INSERT INTO subtasks (
                id, ticket_id, title, estimated_minutes, order_index,
                is_done, due_at, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                sub.id,
                sub.ticket_id,
                sub.title,
                sub.estimated_minutes,
                sub.order_index,
                1 if sub.is_done else 0,
                _iso(sub.due_at),
                _iso(sub.created_at),
            ),
        )

    async def _hydrate_ticket(self, row: object) -> Ticket:
        async with self._db.conn.execute(
            "SELECT * FROM subtasks WHERE ticket_id = ? ORDER BY order_index ASC",
            (row["id"],),  # type: ignore[index]
        ) as cur:
            sub_rows = await cur.fetchall()
        subtasks = [self._row_to_subtask(sr) for sr in sub_rows]
        return Ticket(
            id=row["id"],  # type: ignore[index]
            code=row["code"],  # type: ignore[index]
            title=row["title"],  # type: ignore[index]
            description=row["description"],  # type: ignore[index]
            status=TicketStatus(row["status"]),  # type: ignore[index]
            priority=TicketPriority(row["priority"]),  # type: ignore[index]
            deadline=_parse_dt(row["deadline"]),  # type: ignore[index]
            estimated_minutes=int(row["estimated_minutes"]),  # type: ignore[index]
            tags=json.loads(row["tags_json"] or "[]"),  # type: ignore[index]
            subtasks=subtasks,
            risk_score=int(row["risk_score"]),  # type: ignore[index]
            critique_notes=row["critique_notes"],  # type: ignore[index]
            source_channel=row["source_channel"],  # type: ignore[index]
            created_at=_parse_dt(row["created_at"]) or datetime.now(UTC),  # type: ignore[index]
            updated_at=_parse_dt(row["updated_at"]) or datetime.now(UTC),  # type: ignore[index]
        )

    @staticmethod
    def _row_to_subtask(row: object) -> Subtask:
        return Subtask(
            id=row["id"],  # type: ignore[index]
            ticket_id=row["ticket_id"],  # type: ignore[index]
            title=row["title"],  # type: ignore[index]
            estimated_minutes=int(row["estimated_minutes"]),  # type: ignore[index]
            order_index=int(row["order_index"]),  # type: ignore[index]
            is_done=bool(row["is_done"]),  # type: ignore[index]
            due_at=_parse_dt(row["due_at"]),  # type: ignore[index]
            created_at=_parse_dt(row["created_at"]) or datetime.now(UTC),  # type: ignore[index]
        )


class SQLiteReminderRepository(ReminderRepository):
    def __init__(self, db: AsyncSQLiteDatabase) -> None:
        self._db = db

    async def create(self, reminder: Reminder) -> Reminder:
        await self._db.conn.execute(
            """
            INSERT INTO reminders (
                id, ticket_id, title, message, remind_at, kind, status,
                channel_targets_json, recurrence_minutes, created_at, sent_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                reminder.id,
                reminder.ticket_id,
                reminder.title,
                reminder.message,
                _iso(reminder.remind_at),
                reminder.kind.value,
                reminder.status.value,
                json.dumps(reminder.channel_targets),
                reminder.recurrence_minutes,
                _iso(reminder.created_at),
                _iso(reminder.sent_at),
            ),
        )
        await self._db.conn.commit()
        return reminder

    async def get_by_id(self, reminder_id: str) -> Reminder | None:
        async with self._db.conn.execute(
            "SELECT * FROM reminders WHERE id = ?", (reminder_id,)
        ) as cur:
            row = await cur.fetchone()
        return self._row_to_reminder(row) if row else None

    async def list_reminders(
        self,
        *,
        status: ReminderStatus | None = None,
        ticket_id: str | None = None,
        limit: int = 100,
    ) -> list[Reminder]:
        sql = "SELECT * FROM reminders"
        clauses: list[str] = []
        params: list[object] = []
        if status is not None:
            clauses.append("status = ?")
            params.append(status.value)
        if ticket_id is not None:
            clauses.append("ticket_id = ?")
            params.append(ticket_id)
        if clauses:
            sql += " WHERE " + " AND ".join(clauses)
        sql += " ORDER BY remind_at ASC LIMIT ?"
        params.append(limit)
        async with self._db.conn.execute(sql, params) as cur:
            rows = await cur.fetchall()
        return [self._row_to_reminder(r) for r in rows]

    async def list_due(self, now: datetime) -> list[Reminder]:
        iso_now = _iso(now)
        async with self._db.conn.execute(
            """
            SELECT * FROM reminders
            WHERE status IN ('pending', 'snoozed') AND remind_at <= ?
            ORDER BY remind_at ASC
            """,
            (iso_now,),
        ) as cur:
            rows = await cur.fetchall()
        return [self._row_to_reminder(r) for r in rows]

    async def update(self, reminder: Reminder) -> Reminder:
        await self._db.conn.execute(
            """
            UPDATE reminders SET
                title = ?, message = ?, remind_at = ?, status = ?,
                channel_targets_json = ?, recurrence_minutes = ?, sent_at = ?
            WHERE id = ?
            """,
            (
                reminder.title,
                reminder.message,
                _iso(reminder.remind_at),
                reminder.status.value,
                json.dumps(reminder.channel_targets),
                reminder.recurrence_minutes,
                _iso(reminder.sent_at),
                reminder.id,
            ),
        )
        await self._db.conn.commit()
        return reminder

    async def has_recent_nudge(self, ticket_id: str, since: datetime) -> bool:
        async with self._db.conn.execute(
            """
            SELECT 1 FROM reminders
            WHERE ticket_id = ? AND kind = 'breakdown_nudge' AND created_at >= ?
            LIMIT 1
            """,
            (ticket_id, _iso(since)),
        ) as cur:
            row = await cur.fetchone()
        return row is not None

    @staticmethod
    def _row_to_reminder(row: object) -> Reminder:
        return Reminder(
            id=row["id"],  # type: ignore[index]
            ticket_id=row["ticket_id"],  # type: ignore[index]
            title=row["title"],  # type: ignore[index]
            message=row["message"],  # type: ignore[index]
            remind_at=_parse_dt(row["remind_at"]) or datetime.now(UTC),  # type: ignore[index]
            kind=ReminderKind(row["kind"]),  # type: ignore[index]
            status=ReminderStatus(row["status"]),  # type: ignore[index]
            channel_targets=json.loads(row["channel_targets_json"] or '["web","telegram"]'),  # type: ignore[index]
            recurrence_minutes=row["recurrence_minutes"],  # type: ignore[index]
            created_at=_parse_dt(row["created_at"]) or datetime.now(UTC),  # type: ignore[index]
            sent_at=_parse_dt(row["sent_at"]),  # type: ignore[index]
        )


class SQLiteMemoryRepository(MemoryRepository):
    def __init__(self, db: AsyncSQLiteDatabase) -> None:
        self._db = db

    async def add(self, item: MemoryItem) -> MemoryItem:
        await self._db.conn.execute(
            """
            INSERT INTO memories (
                id, user_id, category, content, importance, tags_json,
                source, created_at, last_accessed_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                item.id,
                item.user_id,
                item.category.value,
                item.content,
                item.importance,
                json.dumps(item.tags),
                item.source,
                _iso(item.created_at),
                _iso(item.last_accessed_at),
            ),
        )
        await self._db.conn.commit()
        return item

    async def list_memories(
        self,
        *,
        user_id: str = "owner",
        category: MemoryCategory | None = None,
        limit: int = 100,
    ) -> list[MemoryItem]:
        sql = "SELECT * FROM memories WHERE user_id = ?"
        params: list[object] = [user_id]
        if category is not None:
            sql += " AND category = ?"
            params.append(category.value)
        sql += " ORDER BY importance DESC, created_at DESC LIMIT ?"
        params.append(limit)
        async with self._db.conn.execute(sql, params) as cur:
            rows = await cur.fetchall()
        return [self._row_to_memory(r) for r in rows]

    async def search(
        self,
        query: str,
        *,
        user_id: str = "owner",
        limit: int = 8,
    ) -> list[MemoryItem]:
        all_items = await self.list_memories(user_id=user_id, limit=500)
        if not all_items:
            return []
        corpus = [f"{m.category.value} {' '.join(m.tags)} {m.content}" for m in all_items]
        ranked = rank_texts(query, corpus)
        if not ranked:
            return all_items[:limit]
        # Combine semantic score with memory importance weight
        weighted = sorted(
            ((idx, score + all_items[idx].importance * 0.04) for idx, score in ranked),
            key=lambda pair: pair[1],
            reverse=True,
        )
        return [all_items[idx] for idx, _ in weighted[:limit]]

    async def delete(self, memory_id: str) -> bool:
        cur = await self._db.conn.execute("DELETE FROM memories WHERE id = ?", (memory_id,))
        await self._db.conn.commit()
        return cur.rowcount > 0

    @staticmethod
    def _row_to_memory(row: object) -> MemoryItem:
        return MemoryItem(
            id=row["id"],  # type: ignore[index]
            user_id=row["user_id"],  # type: ignore[index]
            category=MemoryCategory(row["category"]),  # type: ignore[index]
            content=row["content"],  # type: ignore[index]
            importance=int(row["importance"]),  # type: ignore[index]
            tags=json.loads(row["tags_json"] or "[]"),  # type: ignore[index]
            source=row["source"],  # type: ignore[index]
            created_at=_parse_dt(row["created_at"]) or datetime.now(UTC),  # type: ignore[index]
            last_accessed_at=_parse_dt(row["last_accessed_at"]) or datetime.now(UTC),  # type: ignore[index]
        )


class SQLiteKnowledgeRepository(KnowledgeRepository):
    def __init__(self, db: AsyncSQLiteDatabase) -> None:
        self._db = db

    async def upsert_document(
        self, doc: KnowledgeDocument, chunks: list[KnowledgeChunk]
    ) -> KnowledgeDocument:
        await self._db.conn.execute(
            """
            INSERT INTO knowledge_docs (
                id, title, content, source_path, tags_json, chunk_count, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                title = excluded.title,
                content = excluded.content,
                source_path = excluded.source_path,
                tags_json = excluded.tags_json,
                chunk_count = excluded.chunk_count,
                updated_at = excluded.updated_at
            """,
            (
                doc.id,
                doc.title,
                doc.content,
                doc.source_path,
                json.dumps(doc.tags),
                len(chunks),
                _iso(doc.created_at),
                _iso(doc.updated_at),
            ),
        )
        await self._db.conn.execute("DELETE FROM knowledge_chunks WHERE document_id = ?", (doc.id,))
        for ch in chunks:
            await self._db.conn.execute(
                """
                INSERT INTO knowledge_chunks (id, document_id, document_title, chunk_index, content)
                VALUES (?, ?, ?, ?, ?)
                """,
                (ch.id, ch.document_id, ch.document_title, ch.chunk_index, ch.content),
            )
        await self._db.conn.commit()
        return doc

    async def list_documents(self, limit: int = 100) -> list[KnowledgeDocument]:
        async with self._db.conn.execute(
            "SELECT * FROM knowledge_docs ORDER BY updated_at DESC LIMIT ?", (limit,)
        ) as cur:
            rows = await cur.fetchall()
        return [
            KnowledgeDocument(
                id=r["id"],
                title=r["title"],
                content=r["content"],
                source_path=r["source_path"],
                tags=json.loads(r["tags_json"] or "[]"),
                chunk_count=int(r["chunk_count"]),
                created_at=_parse_dt(r["created_at"]) or datetime.now(UTC),
                updated_at=_parse_dt(r["updated_at"]) or datetime.now(UTC),
            )
            for r in rows
        ]

    async def search_chunks(self, query: str, limit: int = 6) -> list[KnowledgeChunk]:
        async with self._db.conn.execute("SELECT * FROM knowledge_chunks") as cur:
            rows = await cur.fetchall()
        if not rows:
            return []
        corpus = [f"{r['document_title']} {r['content']}" for r in rows]
        ranked = rank_texts(query, corpus)
        results: list[KnowledgeChunk] = []
        for idx, score in ranked[:limit]:
            r = rows[idx]
            results.append(
                KnowledgeChunk(
                    id=r["id"],
                    document_id=r["document_id"],
                    document_title=r["document_title"],
                    chunk_index=int(r["chunk_index"]),
                    content=r["content"],
                    score=score,
                )
            )
        return results

    async def delete_document(self, document_id: str) -> bool:
        cur = await self._db.conn.execute(
            "DELETE FROM knowledge_docs WHERE id = ?", (document_id,)
        )
        await self._db.conn.commit()
        return cur.rowcount > 0


class SQLiteConversationRepository(ConversationRepository):
    def __init__(self, db: AsyncSQLiteDatabase) -> None:
        self._db = db

    async def append_message(self, message: ConversationMessage) -> ConversationMessage:
        await self._db.conn.execute(
            """
            INSERT INTO conversation_messages (
                id, session_id, role, content, channel, emotion, animation, metadata_json, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                message.id,
                message.session_id,
                message.role.value,
                message.content,
                message.channel.value,
                message.emotion.value,
                message.animation.value,
                json.dumps(message.metadata),
                _iso(message.created_at),
            ),
        )
        await self._db.conn.commit()
        return message

    async def list_messages(
        self, session_id: str, limit: int = 50
    ) -> list[ConversationMessage]:
        async with self._db.conn.execute(
            """
            SELECT * FROM (
                SELECT * FROM conversation_messages
                WHERE session_id = ?
                ORDER BY created_at DESC
                LIMIT ?
            ) ORDER BY created_at ASC
            """,
            (session_id, limit),
        ) as cur:
            rows = await cur.fetchall()
        return [
            ConversationMessage(
                id=r["id"],
                session_id=r["session_id"],
                role=MessageRole(r["role"]),
                content=r["content"],
                channel=ChannelType(r["channel"]),
                emotion=AvatarEmotion(r["emotion"]),
                animation=AvatarAnimation(r["animation"]),
                metadata=json.loads(r["metadata_json"] or "{}"),
                created_at=_parse_dt(r["created_at"]) or datetime.now(UTC),
            )
            for r in rows
        ]


class SQLiteIngestionCheckpointRepository(IngestionCheckpointRepository):
    """Tracks ingested external AI conversation hashes for idempotent re-imports."""

    def __init__(self, db: AsyncSQLiteDatabase) -> None:
        self._db = db

    async def get_hash(self, source_ai: str, external_id: str) -> str | None:
        async with self._db.conn.execute(
            "SELECT content_hash FROM graph_ingestion_checkpoints WHERE source_ai = ? AND external_id = ?",
            (source_ai, external_id),
        ) as cur:
            row = await cur.fetchone()
        return str(row["content_hash"]) if row else None

    async def mark_ingested(
        self,
        source_ai: str,
        external_id: str,
        content_hash: str,
        title: str,
        entity_count: int,
        relation_count: int,
    ) -> None:
        now_iso = _iso(datetime.now(UTC))
        await self._db.conn.execute(
            """
            INSERT INTO graph_ingestion_checkpoints (
                source_ai, external_id, content_hash, title, entity_count, relation_count, ingested_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(source_ai, external_id) DO UPDATE SET
                content_hash = excluded.content_hash,
                title = excluded.title,
                entity_count = excluded.entity_count,
                relation_count = excluded.relation_count,
                ingested_at = excluded.ingested_at
            """,
            (source_ai, external_id, content_hash, title, entity_count, relation_count, now_iso),
        )
        await self._db.conn.commit()

    async def list_ingested(
        self,
        *,
        source_ai: str | None = None,
        limit: int = 100,
    ) -> list[dict[str, object]]:
        if source_ai:
            query = (
                "SELECT source_ai, external_id, content_hash, title, entity_count, relation_count, ingested_at "
                "FROM graph_ingestion_checkpoints WHERE source_ai = ? ORDER BY ingested_at DESC LIMIT ?"
            )
            params: tuple[object, ...] = (source_ai, limit)
        else:
            query = (
                "SELECT source_ai, external_id, content_hash, title, entity_count, relation_count, ingested_at "
                "FROM graph_ingestion_checkpoints ORDER BY ingested_at DESC LIMIT ?"
            )
            params = (limit,)
        async with self._db.conn.execute(query, params) as cur:
            rows = await cur.fetchall()
        return [
            {
                "source_ai": r["source_ai"],
                "external_id": r["external_id"],
                "content_hash": r["content_hash"],
                "title": r["title"],
                "entity_count": r["entity_count"],
                "relation_count": r["relation_count"],
                "ingested_at": r["ingested_at"],
            }
            for r in rows
        ]
