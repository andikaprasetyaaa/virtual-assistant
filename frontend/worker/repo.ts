/**
 * D1 repositories — the only module that speaks SQL.
 */
import {
  type Priority,
  type Subtask,
  type Ticket,
  type TicketStatus,
  asPriority,
  newId,
  nowIso,
  safeJsonArray,
} from './domain';

interface TicketRow {
  id: string;
  code: string;
  title: string;
  description: string;
  status: string;
  priority: string;
  deadline: string | null;
  estimated_minutes: number;
  tags: string;
  risk_score: number;
  critique_notes: string;
  created_at: string;
  updated_at: string;
}

interface SubtaskRow {
  id: string;
  ticket_id: string;
  title: string;
  estimated_minutes: number;
  order_index: number;
  is_done: number;
  due_at: string | null;
}

export interface ReminderRow {
  id: string;
  ticket_id: string | null;
  title: string;
  message: string;
  remind_at: string;
  kind: string;
  status: string;
  channel_targets: string;
  created_at: string;
  sent_at: string | null;
}

export interface MemoryRow {
  id: string;
  category: string;
  content: string;
  importance: number;
  tags: string;
  source: string;
  created_at: string;
}

export interface KnowledgeRow {
  id: string;
  title: string;
  content: string;
  tags: string;
  updated_at: string;
}

export interface MessageRow {
  id: string;
  session_id: string;
  role: string;
  content: string;
  emotion: string;
  animation: string;
  created_at: string;
}

const STATUSES: readonly TicketStatus[] = ['backlog', 'todo', 'in_progress', 'blocked', 'done', 'cancelled'];

function toSubtask(r: SubtaskRow): Subtask {
  return { ...r, is_done: r.is_done === 1 };
}

export class Repo {
  constructor(private readonly db: D1Database) {}

  // ---------- Tickets ----------
  async listTickets(activeOnly = false): Promise<Ticket[]> {
    const sql = activeOnly
      ? "SELECT * FROM tickets WHERE status NOT IN ('done','cancelled') ORDER BY created_at DESC LIMIT 200"
      : 'SELECT * FROM tickets ORDER BY created_at DESC LIMIT 200';
    const [tickets, subs] = await this.db.batch<TicketRow | SubtaskRow>([
      this.db.prepare(sql),
      this.db.prepare('SELECT * FROM subtasks ORDER BY order_index ASC'),
    ]);
    const byTicket = new Map<string, Subtask[]>();
    for (const s of subs.results as SubtaskRow[]) {
      const list = byTicket.get(s.ticket_id) ?? [];
      list.push(toSubtask(s));
      byTicket.set(s.ticket_id, list);
    }
    return (tickets.results as TicketRow[]).map((r) => this.toTicket(r, byTicket.get(r.id) ?? []));
  }

  async getTicket(ref: string): Promise<Ticket | null> {
    const row = await this.db
      .prepare('SELECT * FROM tickets WHERE id = ?1 OR code = ?1 LIMIT 1')
      .bind(ref)
      .first<TicketRow>();
    if (!row) return null;
    const { results } = await this.db
      .prepare('SELECT * FROM subtasks WHERE ticket_id = ?1 ORDER BY order_index ASC')
      .bind(row.id)
      .all<SubtaskRow>();
    return this.toTicket(row, results.map(toSubtask));
  }

  async createTicket(input: {
    title: string;
    description: string;
    priority: Priority;
    deadline: string | null;
    estimatedMinutes: number;
    riskScore: number;
    critiqueNotes: string;
  }): Promise<Ticket> {
    const count = await this.db.prepare('SELECT COUNT(*) AS n FROM tickets').first<{ n: number }>();
    const code = `RIN-${String((count?.n ?? 0) + 1).padStart(3, '0')}`;
    const id = newId();
    const ts = nowIso();
    await this.db
      .prepare(
        `INSERT INTO tickets (id, code, title, description, status, priority, deadline, estimated_minutes, tags, risk_score, critique_notes, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, 'todo', ?5, ?6, ?7, '[]', ?8, ?9, ?10, ?10)`,
      )
      .bind(
        id,
        code,
        input.title,
        input.description,
        input.priority,
        input.deadline,
        input.estimatedMinutes,
        input.riskScore,
        input.critiqueNotes,
        ts,
      )
      .run();
    return (await this.getTicket(id))!;
  }

  async updateTicket(ref: string, patch: Record<string, unknown>): Promise<Ticket | null> {
    const t = await this.getTicket(ref);
    if (!t) return null;
    const status =
      typeof patch.status === 'string' && (STATUSES as readonly string[]).includes(patch.status)
        ? (patch.status as TicketStatus)
        : t.status;
    const title = typeof patch.title === 'string' && patch.title.trim() ? patch.title.trim() : t.title;
    const description = typeof patch.description === 'string' ? patch.description : t.description;
    const priority = patch.priority !== undefined ? asPriority(patch.priority) : t.priority;
    const deadline =
      patch.deadline === null ? null : typeof patch.deadline === 'string' ? patch.deadline : t.deadline;
    const est =
      typeof patch.estimated_minutes === 'number' && patch.estimated_minutes > 0
        ? Math.round(patch.estimated_minutes)
        : t.estimated_minutes;
    await this.db
      .prepare(
        `UPDATE tickets SET status=?2, title=?3, description=?4, priority=?5, deadline=?6, estimated_minutes=?7, updated_at=?8 WHERE id=?1`,
      )
      .bind(t.id, status, title, description, priority, deadline, est, nowIso())
      .run();
    return this.getTicket(t.id);
  }

  async setTicketCritique(id: string, risk: number, notes: string): Promise<void> {
    await this.db
      .prepare('UPDATE tickets SET risk_score=?2, critique_notes=?3, updated_at=?4 WHERE id=?1')
      .bind(id, risk, notes, nowIso())
      .run();
  }

  async deleteTicket(ref: string): Promise<boolean> {
    const t = await this.getTicket(ref);
    if (!t) return false;
    await this.db.batch([
      this.db.prepare('DELETE FROM subtasks WHERE ticket_id = ?1').bind(t.id),
      this.db.prepare('DELETE FROM tickets WHERE id = ?1').bind(t.id),
    ]);
    return true;
  }

  async replaceSubtasks(ticketId: string, steps: Array<[string, number]>): Promise<void> {
    const stmts = [this.db.prepare('DELETE FROM subtasks WHERE ticket_id = ?1').bind(ticketId)];
    steps.forEach(([title, mins], idx) => {
      stmts.push(
        this.db
          .prepare(
            'INSERT INTO subtasks (id, ticket_id, title, estimated_minutes, order_index, is_done) VALUES (?1, ?2, ?3, ?4, ?5, 0)',
          )
          .bind(newId(), ticketId, title, mins, idx),
      );
    });
    await this.db.batch(stmts);
  }

  async toggleSubtask(id: string, isDone: boolean): Promise<Subtask | null> {
    await this.db.prepare('UPDATE subtasks SET is_done = ?2 WHERE id = ?1').bind(id, isDone ? 1 : 0).run();
    const row = await this.db.prepare('SELECT * FROM subtasks WHERE id = ?1').bind(id).first<SubtaskRow>();
    return row ? toSubtask(row) : null;
  }

  // ---------- Reminders ----------
  async listReminders(): Promise<ReminderRow[]> {
    const { results } = await this.db
      .prepare('SELECT * FROM reminders ORDER BY remind_at ASC LIMIT 200')
      .all<ReminderRow>();
    return results;
  }

  async getReminder(id: string): Promise<ReminderRow | null> {
    return (await this.db.prepare('SELECT * FROM reminders WHERE id = ?1 LIMIT 1').bind(id).first<ReminderRow>()) ?? null;
  }

  async createReminder(input: {
    title: string;
    message: string;
    remindAt: string;
    kind?: string;
    ticketId?: string | null;
    channelTargets?: string[];
  }): Promise<ReminderRow> {
    const id = newId();
    const channels = JSON.stringify(input.channelTargets ?? ['web', 'telegram']);
    await this.db
      .prepare(
        `INSERT INTO reminders (id, ticket_id, title, message, remind_at, kind, status, channel_targets, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'pending', ?7, ?8)`,
      )
      .bind(id, input.ticketId ?? null, input.title, input.message, input.remindAt, input.kind ?? 'custom', channels, nowIso())
      .run();
    return (await this.db.prepare('SELECT * FROM reminders WHERE id = ?1').bind(id).first<ReminderRow>())!;
  }

  async snoozeReminder(id: string, minutes: number): Promise<ReminderRow | null> {
    const at = new Date(Date.now() + minutes * 60_000).toISOString();
    await this.db
      .prepare(
        `UPDATE reminders
         SET remind_at = ?2, status = 'snoozed', sent_at = NULL, channel_targets = '["web","telegram"]'
         WHERE id = ?1`,
      )
      .bind(id, at)
      .run();
    return this.db.prepare('SELECT * FROM reminders WHERE id = ?1').bind(id).first<ReminderRow>();
  }

  async completeReminder(id: string): Promise<void> {
    await this.db.prepare("UPDATE reminders SET status = 'completed' WHERE id = ?1").bind(id).run();
  }

  /** Atomically claims due reminders for one delivery channel ('web' | 'telegram'). */
  async claimDueReminders(channel: 'web' | 'telegram', limit = 5): Promise<ReminderRow[]> {
    const ts = nowIso();
    const { results } = await this.db
      .prepare(
        `SELECT * FROM reminders WHERE status IN ('pending','snoozed') AND remind_at <= ?1
         AND channel_targets LIKE ?2 ORDER BY remind_at ASC LIMIT ?3`,
      )
      .bind(ts, `%"${channel}"%`, limit)
      .all<ReminderRow>();
    if (results.length === 0) return [];
    const stmts = results.map((r) => {
      const remaining = safeJsonArray(r.channel_targets).filter((c) => c !== channel);
      return this.db
        .prepare(
          remaining.length === 0
            ? "UPDATE reminders SET channel_targets = ?2, status = 'sent', sent_at = ?3 WHERE id = ?1"
            : 'UPDATE reminders SET channel_targets = ?2, sent_at = ?3 WHERE id = ?1',
        )
        .bind(r.id, JSON.stringify(remaining), ts);
    });
    await this.db.batch(stmts);
    return results;
  }

  async hasPendingNudge(ticketId: string): Promise<boolean> {
    return this.hasAlarmForTicket(ticketId, 'breakdown_nudge');
  }

  async hasAlarmForTicket(ticketId: string, kind: string): Promise<boolean> {
    const row = await this.db
      .prepare(
        "SELECT id FROM reminders WHERE ticket_id = ?1 AND kind = ?2 AND status IN ('pending','snoozed','sent','completed') LIMIT 1",
      )
      .bind(ticketId, kind)
      .first();
    return !!row;
  }

  // ---------- Memory & Knowledge ----------
  async listMemories(query?: string): Promise<MemoryRow[]> {
    const stmt = query
      ? this.db
          .prepare('SELECT * FROM memories WHERE content LIKE ?1 ORDER BY importance DESC, created_at DESC LIMIT 50')
          .bind(`%${query}%`)
      : this.db.prepare('SELECT * FROM memories ORDER BY importance DESC, created_at DESC LIMIT 100');
    return (await stmt.all<MemoryRow>()).results;
  }

  async addMemory(content: string, category: string, importance: number, source = 'web'): Promise<MemoryRow> {
    const id = newId();
    await this.db
      .prepare(
        "INSERT INTO memories (id, category, content, importance, tags, source, created_at) VALUES (?1, ?2, ?3, ?4, '[]', ?5, ?6)",
      )
      .bind(id, category, content, Math.max(1, Math.min(5, importance)), source, nowIso())
      .run();
    return (await this.db.prepare('SELECT * FROM memories WHERE id = ?1').bind(id).first<MemoryRow>())!;
  }

  async deleteMemory(id: string): Promise<boolean> {
    const r = await this.db.prepare('DELETE FROM memories WHERE id = ?1').bind(id).run();
    return (r.meta.changes ?? 0) > 0;
  }

  async listKnowledge(): Promise<KnowledgeRow[]> {
    return (await this.db.prepare('SELECT * FROM knowledge_docs ORDER BY updated_at DESC LIMIT 100').all<KnowledgeRow>())
      .results;
  }

  async addKnowledge(title: string, content: string, tags: string[]): Promise<KnowledgeRow> {
    const id = newId();
    await this.db
      .prepare('INSERT INTO knowledge_docs (id, title, content, tags, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)')
      .bind(id, title, content, JSON.stringify(tags), nowIso())
      .run();
    return (await this.db.prepare('SELECT * FROM knowledge_docs WHERE id = ?1').bind(id).first<KnowledgeRow>())!;
  }

  async deleteKnowledge(id: string): Promise<boolean> {
    const r = await this.db.prepare('DELETE FROM knowledge_docs WHERE id = ?1').bind(id).run();
    return (r.meta.changes ?? 0) > 0;
  }

  // ---------- Conversation ----------
  async addMessage(sessionId: string, role: string, content: string, emotion = 'warm', animation = 'idle'): Promise<void> {
    await this.db
      .prepare(
        'INSERT INTO messages (id, session_id, role, content, emotion, animation, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)',
      )
      .bind(newId(), sessionId, role, content, emotion, animation, nowIso())
      .run();
  }

  async history(sessionId: string, limit = 40): Promise<MessageRow[]> {
    const { results } = await this.db
      .prepare('SELECT * FROM messages WHERE session_id = ?1 ORDER BY created_at DESC LIMIT ?2')
      .bind(sessionId, limit)
      .all<MessageRow>();
    return results.reverse();
  }

  private toTicket(r: TicketRow, subtasks: Subtask[]): Ticket {
    return {
      ...r,
      status: (STATUSES as readonly string[]).includes(r.status) ? (r.status as TicketStatus) : 'todo',
      priority: asPriority(r.priority),
      tags: safeJsonArray(r.tags),
      subtasks,
    };
  }
}

/** Keyword RAG over knowledge docs (paragraph chunks scored by term overlap). */
export function searchKnowledge(
  docs: KnowledgeRow[],
  query: string,
  topK = 4,
): Array<{ document_id: string; document_title: string; chunk_index: number; score: number; content: string }> {
  const terms = query
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length > 2);
  if (terms.length === 0) return [];
  const hits: Array<{ document_id: string; document_title: string; chunk_index: number; score: number; content: string }> =
    [];
  for (const d of docs) {
    const chunks = d.content.split(/\n{2,}/).filter((c) => c.trim());
    chunks.forEach((chunk, idx) => {
      const lower = `${d.title} ${chunk}`.toLowerCase();
      const score = terms.reduce((s, t) => s + (lower.includes(t) ? 1 : 0), 0) / terms.length;
      if (score > 0) {
        hits.push({ document_id: d.id, document_title: d.title, chunk_index: idx, score, content: chunk.slice(0, 900) });
      }
    });
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, topK);
}
