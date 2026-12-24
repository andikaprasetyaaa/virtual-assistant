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
import {
  type RecurrenceKind,
  asRecurrence,
  computeNextOccurrence,
  formatClockHHMM,
  getLocalParts,
  normalizeDays,
  parseClockHHMM,
} from './recurrence';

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
  recurrence: string;
  recurrence_time: string | null;
  recurrence_days: string;
  interval_minutes: number | null;
  memory_id: string | null;
  active: number;
}

export interface MemoryRow {
  id: string;
  category: string;
  content: string;
  importance: number;
  tags: string;
  source: string;
  created_at: string;
  updated_at?: string | null;
  last_used_at?: string | null;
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

export interface ReflectionRunRow {
  id: string;
  ran_at: string;
  trigger: string;
  sessions: number;
  messages: number;
  facts: number;
  lessons: number;
  knowledge: number;
  journals: number;
  /** Facts, lessons and knowledge left out because they restate something already stored. */
  skipped: number;
  /** Notes written to the AuraDB archive this run. */
  archived: number;
  /** 1 when AuraDB answered (the daily query also keeps the Free instance from pausing). */
  archive_alive: number;
  engine: string | null;
  error: string | null;
}

/** Which head, project and ADLC run a session is on (migration 0004). */
export interface SessionStateRow {
  session_id: string;
  head_mode: string;
  last_head: string | null;
  last_head_at: string | null;
  project: string | null;
  project_at: string | null;
  adlc_run: string | null;
  asked_gate: string | null;
  updated_at: string;
}

/** A stretch of older messages, summarised once. */
export interface SegmentRow {
  session_id: string;
  until_at: string;
  from_at: string;
  message_count: number;
  summary: string;
  engine: string | null;
  created_at: string;
}

/** Where another conversation of the owner stopped. */
export interface OtherSession {
  session_id: string;
  last_seen: string;
  summary: string | null;
  /** Its last messages, oldest first. */
  messages: MessageRow[];
}

export interface AdlcRunRow {
  id: string;
  code: string;
  slug: string;
  title: string;
  project: string | null;
  track: string;
  phase: string;
  status: string;
  created_at: string;
  updated_at: string;
}

export interface AdlcArtifactRow {
  id: string;
  run_id: string;
  phase: string;
  version: number;
  content: string;
  open_issues: number;
  /** JSON list of what the second reader found (adlc.ts); null when there was no second reading. */
  review: string | null;
  created_at: string;
}

export interface AdlcGateRow {
  id: string;
  run_id: string;
  gate: string;
  decision: string;
  quote: string;
  session_id: string | null;
  created_at: string;
}

/** Newest messages a keyword search looks at; keeps D1 reads bounded as the history grows. */
const SEARCH_SCAN_ROWS = 4_000;

/** `%word%` with wildcards escaped, inside D1's limit of 50 bytes per LIKE pattern. */
function likePattern(word: string): string {
  let text = word.slice(0, 40);
  const pattern = () => `%${text.replace(/[%_\\]/g, '\\$&')}%`;
  while (text.length > 1 && new TextEncoder().encode(pattern()).length > 48) text = text.slice(0, -1);
  return pattern();
}

const STATUSES: readonly TicketStatus[] = ['backlog', 'todo', 'in_progress', 'blocked', 'done', 'cancelled'];

function toSubtask(r: SubtaskRow): Subtask {
  return { ...r, is_done: r.is_done === 1 };
}

/** Lower-cased words of 2+ letters/digits, punctuation dropped. */
export function textTokens(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .split(/\s+/)
      .filter((w) => w.length > 1),
  );
}

/**
 * The stored memory that says the same thing as `content`, if any: same text, or word overlap
 * (Jaccard) of 0.72 within a category, 0.85 across categories.
 */
export function duplicateMemory(existing: MemoryRow[], content: string, category: string): MemoryRow | null {
  const incomingLower = content.trim().toLowerCase();
  const incomingTokens = textTokens(content);
  for (const m of existing) {
    if (m.content.trim().toLowerCase() === incomingLower) return m;
    if (incomingTokens.size === 0) continue;
    const curTokens = textTokens(m.content);
    let inter = 0;
    for (const t of incomingTokens) if (curTokens.has(t)) inter += 1;
    const union = new Set([...incomingTokens, ...curTokens]).size;
    const jaccard = union > 0 ? inter / union : 0;
    if (jaccard >= (m.category === category ? 0.72 : 0.85)) return m;
  }
  return null;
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
    remindAt?: string;
    kind?: string;
    ticketId?: string | null;
    channelTargets?: string[];
    recurrence?: RecurrenceKind | string;
    recurrenceTime?: string | null;
    recurrenceDays?: number[];
    intervalMinutes?: number | null;
    memoryId?: string | null;
    active?: boolean;
    timezone?: string;
  }): Promise<ReminderRow> {
    const id = newId();
    const tz = input.timezone || 'Asia/Makassar';
    const recurrence = asRecurrence(input.recurrence);
    const days = normalizeDays(input.recurrenceDays);
    const intervalMinutes =
      recurrence === 'hourly'
        ? Math.max(5, Number(input.intervalMinutes) || 60)
        : recurrence === 'interval_minutes'
          ? Math.max(5, Number(input.intervalMinutes) || 60)
          : null;

    let recurrenceTime: string | null = null;
    if (recurrence === 'daily' || recurrence === 'weekdays' || recurrence === 'weekends' || recurrence === 'weekly') {
      const parsed = parseClockHHMM(input.recurrenceTime);
      if (parsed) {
        recurrenceTime = formatClockHHMM(parsed.hour, parsed.minute);
      } else if (input.remindAt && Number.isFinite(Date.parse(input.remindAt))) {
        const lp = getLocalParts(new Date(input.remindAt), tz);
        recurrenceTime = formatClockHHMM(lp.hour, lp.minute);
      } else {
        const lp = getLocalParts(new Date(), tz);
        recurrenceTime = formatClockHHMM(lp.hour, lp.minute);
      }
    }

    let remindAt = input.remindAt;
    if (!remindAt || !Number.isFinite(Date.parse(remindAt))) {
      remindAt =
        computeNextOccurrence({
          recurrence,
          recurrenceTime,
          recurrenceDays: days,
          intervalMinutes,
          timezone: tz,
        }) ?? new Date(Date.now() + 20 * 60_000).toISOString();
    }

    const channels = JSON.stringify(input.channelTargets ?? ['web', 'telegram']);
    const activeInt = input.active === false ? 0 : 1;
    await this.db
      .prepare(
        `INSERT INTO reminders (
           id, ticket_id, title, message, remind_at, kind, status, channel_targets, created_at,
           recurrence, recurrence_time, recurrence_days, interval_minutes, memory_id, active
         )
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'pending', ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)`,
      )
      .bind(
        id,
        input.ticketId ?? null,
        input.title,
        input.message,
        remindAt,
        input.kind ?? (recurrence !== 'once' ? 'recurring_routine' : 'custom'),
        channels,
        nowIso(),
        recurrence,
        recurrenceTime,
        JSON.stringify(days),
        intervalMinutes,
        input.memoryId ?? null,
        activeInt,
      )
      .run();
    return (await this.db.prepare('SELECT * FROM reminders WHERE id = ?1').bind(id).first<ReminderRow>())!;
  }

  async snoozeReminder(id: string, minutes: number): Promise<ReminderRow | null> {
    const at = new Date(Date.now() + minutes * 60_000).toISOString();
    await this.db
      .prepare(
        `UPDATE reminders
         SET remind_at = ?2, status = 'snoozed', sent_at = NULL, channel_targets = '["web","telegram"]', active = 1
         WHERE id = ?1`,
      )
      .bind(id, at)
      .run();
    return this.db.prepare('SELECT * FROM reminders WHERE id = ?1').bind(id).first<ReminderRow>();
  }

  /**
   * Completes a one-shot reminder, OR automatically rolls a recurring routine forward
   * to its next scheduled occurrence so it never dies permanently!
   */
  async completeReminder(
    id: string,
    timezone = 'Asia/Makassar',
  ): Promise<{ rolledOver: boolean; nextRemindAt: string | null; reminder: ReminderRow | null }> {
    const existing = await this.getReminder(id);
    if (!existing) return { rolledOver: false, nextRemindAt: null, reminder: null };

    const rec = asRecurrence(existing.recurrence);
    if (rec !== 'once' && existing.active === 1) {
      const nextAt = computeNextOccurrence({
        recurrence: rec,
        recurrenceTime: existing.recurrence_time,
        recurrenceDays: normalizeDays(existing.recurrence_days),
        intervalMinutes: existing.interval_minutes,
        timezone,
        afterDate: new Date(),
      });
      if (nextAt) {
        await this.db
          .prepare(
            `UPDATE reminders
             SET remind_at = ?2, status = 'pending', channel_targets = '["web","telegram"]', sent_at = ?3
             WHERE id = ?1`,
          )
          .bind(id, nextAt, nowIso())
          .run();
        const updated = await this.getReminder(id);
        return { rolledOver: true, nextRemindAt: nextAt, reminder: updated };
      }
    }

    await this.db.prepare("UPDATE reminders SET status = 'completed' WHERE id = ?1").bind(id).run();
    return { rolledOver: false, nextRemindAt: null, reminder: await this.getReminder(id) };
  }

  async updateReminder(
    id: string,
    patch: {
      title?: string;
      message?: string;
      active?: boolean;
      recurrence?: string;
      recurrence_time?: string | null;
      recurrence_days?: number[];
      interval_minutes?: number | null;
      remind_at?: string;
    },
    timezone = 'Asia/Makassar',
  ): Promise<ReminderRow | null> {
    const cur = await this.getReminder(id);
    if (!cur) return null;

    const title = typeof patch.title === 'string' && patch.title.trim() ? patch.title.trim().slice(0, 120) : cur.title;
    const message = typeof patch.message === 'string' && patch.message.trim() ? patch.message.trim().slice(0, 500) : cur.message;
    const active = typeof patch.active === 'boolean' ? (patch.active ? 1 : 0) : cur.active;
    const rec = patch.recurrence !== undefined ? asRecurrence(patch.recurrence) : asRecurrence(cur.recurrence);
    const days = patch.recurrence_days !== undefined ? normalizeDays(patch.recurrence_days) : normalizeDays(cur.recurrence_days);
    const interval =
      patch.interval_minutes !== undefined
        ? patch.interval_minutes
        : rec === 'hourly'
          ? cur.interval_minutes || 60
          : rec === 'interval_minutes'
            ? cur.interval_minutes || 60
            : null;
    const recTime =
      patch.recurrence_time !== undefined
        ? patch.recurrence_time
        : cur.recurrence_time;

    let remindAt = patch.remind_at && Number.isFinite(Date.parse(patch.remind_at)) ? new Date(patch.remind_at).toISOString() : cur.remind_at;
    let status = cur.status;
    let channels = cur.channel_targets;

    // When resuming or modifying a recurring routine, ensure its next fire time is cleanly in the future
    if (active === 1 && rec !== 'once' && (patch.active === true || patch.recurrence !== undefined || patch.recurrence_time !== undefined || patch.interval_minutes !== undefined || Date.parse(remindAt) <= Date.now())) {
      const nextAt = computeNextOccurrence({
        recurrence: rec,
        recurrenceTime: recTime,
        recurrenceDays: days,
        intervalMinutes: interval,
        timezone,
        afterDate: new Date(),
      });
      if (nextAt) {
        remindAt = nextAt;
        status = 'pending';
        channels = '["web","telegram"]';
      }
    }

    await this.db
      .prepare(
        `UPDATE reminders
         SET title=?2, message=?3, active=?4, recurrence=?5, recurrence_time=?6,
             recurrence_days=?7, interval_minutes=?8, remind_at=?9, status=?10, channel_targets=?11
         WHERE id=?1`,
      )
      .bind(id, title, message, active, rec, recTime, JSON.stringify(days), interval, remindAt, status, channels)
      .run();
    return this.getReminder(id);
  }

  async deleteReminder(id: string): Promise<boolean> {
    const r = await this.db.prepare('DELETE FROM reminders WHERE id = ?1').bind(id).run();
    return (r.meta.changes ?? 0) > 0;
  }

  /**
   * Advances stale recurring routines whose previous occurrence was already sent to at least
   * one channel (e.g. Telegram fired while Web tab stayed closed for >20 min) so the next
   * scheduled occurrence is ALWAYS armed on BOTH channels!
   */
  async advanceStaleRecurringReminders(timezone = 'Asia/Makassar'): Promise<number> {
    const staleCutoff = new Date(Date.now() - 20 * 60_000).toISOString();
    const { results } = await this.db
      .prepare(
        `SELECT * FROM reminders
         WHERE recurrence != 'once' AND active = 1 AND remind_at <= ?1
           AND (sent_at IS NOT NULL OR status = 'sent')
         LIMIT 50`,
      )
      .bind(staleCutoff)
      .all<ReminderRow>();
    if (results.length === 0) return 0;

    const stmts: D1PreparedStatement[] = [];
    for (const r of results) {
      const nextAt = computeNextOccurrence({
        recurrence: asRecurrence(r.recurrence),
        recurrenceTime: r.recurrence_time,
        recurrenceDays: normalizeDays(r.recurrence_days),
        intervalMinutes: r.interval_minutes,
        timezone,
        afterDate: new Date(),
      });
      if (!nextAt) continue;
      stmts.push(
        this.db
          .prepare(
            `UPDATE reminders
             SET remind_at = ?2, status = 'pending', channel_targets = '["web","telegram"]'
             WHERE id = ?1`,
          )
          .bind(r.id, nextAt),
      );
    }
    if (stmts.length > 0) await this.db.batch(stmts);
    return stmts.length;
  }

  /** Atomically claims due reminders for one delivery channel ('web' | 'telegram') and auto-rolls over recurring ones! */
  async claimDueReminders(
    channel: 'web' | 'telegram',
    limit = 5,
    timezone = 'Asia/Makassar',
  ): Promise<ReminderRow[]> {
    const ts = nowIso();
    const { results } = await this.db
      .prepare(
        `SELECT * FROM reminders
         WHERE status IN ('pending','snoozed') AND active = 1 AND remind_at <= ?1
           AND channel_targets LIKE ?2
         ORDER BY remind_at ASC LIMIT ?3`,
      )
      .bind(ts, `%"${channel}"%`, limit)
      .all<ReminderRow>();
    if (results.length === 0) return [];

    const stmts = results.map((r) => {
      const remaining = safeJsonArray(r.channel_targets).filter((c) => c !== channel);
      const rec = asRecurrence(r.recurrence);
      if (remaining.length === 0) {
        if (rec !== 'once' && r.active === 1) {
          const nextAt = computeNextOccurrence({
            recurrence: rec,
            recurrenceTime: r.recurrence_time,
            recurrenceDays: normalizeDays(r.recurrence_days),
            intervalMinutes: r.interval_minutes,
            timezone,
            afterDate: new Date(),
          });
          if (nextAt) {
            return this.db
              .prepare(
                `UPDATE reminders
                 SET remind_at = ?2, status = 'pending', channel_targets = '["web","telegram"]', sent_at = ?3
                 WHERE id = ?1`,
              )
              .bind(r.id, nextAt, ts);
          }
        }
        return this.db
          .prepare("UPDATE reminders SET channel_targets = ?2, status = 'sent', sent_at = ?3 WHERE id = ?1")
          .bind(r.id, JSON.stringify(remaining), ts);
      }
      return this.db
        .prepare('UPDATE reminders SET channel_targets = ?2, sent_at = ?3 WHERE id = ?1')
        .bind(r.id, JSON.stringify(remaining), ts);
    });
    await this.db.batch(stmts);
    return results;
  }

  /** Did a reminder go out after a time? */
  async remindedSince(sinceIso: string): Promise<boolean> {
    return (await this.db.prepare('SELECT 1 AS yes FROM reminders WHERE sent_at > ?1 LIMIT 1').bind(sinceIso).first()) !== null;
  }

  async listActiveRecurringReminders(): Promise<ReminderRow[]> {
    const { results } = await this.db
      .prepare("SELECT * FROM reminders WHERE recurrence != 'once' AND active = 1 ORDER BY remind_at ASC LIMIT 50")
      .all<ReminderRow>();
    return results;
  }

  /** Alarms still to go off in this stretch of time. */
  async remindersBetween(from: string, until: string, limit: number): Promise<ReminderRow[]> {
    const { results } = await this.db
      .prepare(
        "SELECT * FROM reminders WHERE active = 1 AND status IN ('pending','snoozed') AND remind_at >= ?1 AND remind_at < ?2 ORDER BY remind_at ASC LIMIT ?3",
      )
      .bind(from, until, limit)
      .all<ReminderRow>();
    return results;
  }

  // ---------- Morning brief (brief.ts) ----------
  /** The time it is set to; null when it is off. */
  async getBrief(): Promise<string | null> {
    return await this.db.prepare('SELECT at FROM daily_brief WHERE id = 1').first<string>('at');
  }

  async saveBrief(at: string, lastDay: string | null): Promise<void> {
    await this.db
      .prepare('INSERT INTO daily_brief (id, at, last_day) VALUES (1, ?1, ?2) ON CONFLICT(id) DO UPDATE SET at = excluded.at, last_day = excluded.last_day')
      .bind(at, lastDay)
      .run();
  }

  async deleteBrief(): Promise<void> {
    await this.db.prepare('DELETE FROM daily_brief').run();
  }

  /** Marks today's brief as sent when it is due and was not sent yet; false otherwise. */
  async claimBrief(day: string, clock: string): Promise<boolean> {
    const row = await this.db
      .prepare('UPDATE daily_brief SET last_day = ?1 WHERE id = 1 AND at <= ?2 AND (last_day IS NULL OR last_day <> ?1) RETURNING at')
      .bind(day, clock)
      .first('at');
    return row !== null;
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
  /** What was remembered from one source since then, newest first. */
  async memoriesFrom(source: string, since: string, limit: number): Promise<MemoryRow[]> {
    const { results } = await this.db
      .prepare('SELECT * FROM memories WHERE source = ?1 AND created_at >= ?2 ORDER BY created_at DESC LIMIT ?3')
      .bind(source, since, limit)
      .all<MemoryRow>();
    return results;
  }

  async listMemories(query?: string, limit = 100): Promise<MemoryRow[]> {
    const stmt = query
      ? this.db
          .prepare('SELECT * FROM memories WHERE content LIKE ?1 ORDER BY importance DESC, created_at DESC LIMIT 50')
          .bind(`%${query}%`)
      : this.db.prepare('SELECT * FROM memories ORDER BY importance DESC, created_at DESC LIMIT ?1').bind(limit);
    return (await stmt.all<MemoryRow>()).results;
  }

  async addMemory(content: string, category: string, importance: number, source = 'web'): Promise<MemoryRow> {
    const cleaned = content.trim().slice(0, 600);
    const imp = Math.max(1, Math.min(5, importance));
    const ts = nowIso();

    // Smart deduplication: upsert existing semantically-equivalent memory instead of duplicating!
    const m = duplicateMemory(await this.listMemories(), cleaned, category);
    if (m) {
      const mergedContent = cleaned.length >= m.content.length ? cleaned : m.content;
      const mergedImp = Math.max(m.importance, imp);
      await this.db
        .prepare('UPDATE memories SET content = ?2, category = ?3, importance = ?4, updated_at = ?5 WHERE id = ?1')
        .bind(m.id, mergedContent, category || m.category, mergedImp, ts)
        .run();
      return (await this.db.prepare('SELECT * FROM memories WHERE id = ?1').bind(m.id).first<MemoryRow>())!;
    }

    const id = newId();
    await this.db
      .prepare(
        "INSERT INTO memories (id, category, content, importance, tags, source, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, '[]', ?5, ?6, ?6)",
      )
      .bind(id, category, cleaned, imp, source, ts)
      .run();
    return (await this.db.prepare('SELECT * FROM memories WHERE id = ?1').bind(id).first<MemoryRow>())!;
  }

  /**
   * Several memories in one D1 batch, deduplicated against `existing` and each other with the same
   * rule as addMemory. Reflection uses it to stay inside the Workers Free per-invocation query cap.
   */
  async addMemories(
    items: Array<{ content: string; category: string; importance: number }>,
    source: string,
    existing: MemoryRow[],
  ): Promise<MemoryRow[]> {
    const ts = nowIso();
    const pool = [...existing];
    const stmts: D1PreparedStatement[] = [];
    for (const item of items) {
      const cleaned = item.content.trim().slice(0, 600);
      if (!cleaned) continue;
      const imp = Math.max(1, Math.min(5, item.importance));
      const dup = duplicateMemory(pool, cleaned, item.category);
      if (dup) {
        const merged: MemoryRow = {
          ...dup,
          content: cleaned.length >= dup.content.length ? cleaned : dup.content,
          category: item.category || dup.category,
          importance: Math.max(dup.importance, imp),
          updated_at: ts,
        };
        stmts.push(
          this.db
            .prepare(
              'UPDATE memories SET content = ?2, category = ?3, importance = ?4, updated_at = ?5 WHERE id = ?1 RETURNING *',
            )
            .bind(merged.id, merged.content, merged.category, merged.importance, ts),
        );
        pool[pool.indexOf(dup)] = merged;
      } else {
        const id = newId();
        stmts.push(
          this.db
            .prepare(
              "INSERT INTO memories (id, category, content, importance, tags, source, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, '[]', ?5, ?6, ?6) RETURNING *",
            )
            .bind(id, item.category, cleaned, imp, source, ts),
        );
        pool.push({ id, category: item.category, content: cleaned, importance: imp, tags: '[]', source, created_at: ts, updated_at: ts });
      }
    }
    if (stmts.length === 0) return [];
    const rows = (await this.db.batch<MemoryRow>(stmts)).flatMap((r) => r.results ?? []);
    // One row per memory: a memory merged twice in the batch comes back twice.
    return [...new Map(rows.map((r) => [r.id, r])).values()];
  }

  async updateMemory(
    id: string,
    patch: { content?: string; category?: string; importance?: number },
  ): Promise<MemoryRow | null> {
    const cur = await this.db.prepare('SELECT * FROM memories WHERE id = ?1').bind(id).first<MemoryRow>();
    if (!cur) return null;
    const content = typeof patch.content === 'string' && patch.content.trim() ? patch.content.trim().slice(0, 600) : cur.content;
    const category = typeof patch.category === 'string' && patch.category.trim() ? patch.category.trim() : cur.category;
    const importance = typeof patch.importance === 'number' ? Math.max(1, Math.min(5, patch.importance)) : cur.importance;
    await this.db
      .prepare('UPDATE memories SET content=?2, category=?3, importance=?4, updated_at=?5 WHERE id=?1')
      .bind(id, content, category, importance, nowIso())
      .run();
    return this.db.prepare('SELECT * FROM memories WHERE id = ?1').bind(id).first<MemoryRow>();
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

  /** Several knowledge docs in one D1 batch (reflection). */
  async addKnowledgeDocs(docs: Array<{ title: string; content: string; tags: string[] }>): Promise<KnowledgeRow[]> {
    if (docs.length === 0) return [];
    const ts = nowIso();
    const stmts = docs.map((d) =>
      this.db
        .prepare('INSERT INTO knowledge_docs (id, title, content, tags, updated_at) VALUES (?1, ?2, ?3, ?4, ?5) RETURNING *')
        .bind(newId(), d.title, d.content, JSON.stringify(d.tags), ts),
    );
    return (await this.db.batch<KnowledgeRow>(stmts)).flatMap((r) => r.results ?? []);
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

  async countMessagesBetween(sessionId: string, afterIso: string, beforeIso: string): Promise<number> {
    const row = await this.db
      .prepare('SELECT COUNT(*) AS n FROM messages WHERE session_id = ?1 AND created_at > ?2 AND created_at < ?3')
      .bind(sessionId, afterIso, beforeIso)
      .first<{ n: number }>();
    return row?.n ?? 0;
  }

  /**
   * Messages that contain the most of `terms`, best first: in one session before a time, or in all
   * of the owner's sessions. `hits` is the number of terms found.
   */
  async searchMessages(opts: {
    terms: string[];
    sessionId?: string;
    before?: string;
    limit: number;
  }): Promise<Array<MessageRow & { hits: number }>> {
    const terms = opts.terms.slice(0, 8);
    if (terms.length === 0) return [];
    const params: Array<string | number> = terms.map(likePattern);
    const hits = terms.map((_, i) => `(content LIKE ?${i + 1} ESCAPE '\\')`).join(' + ');
    const bind = (value: string | number) => `?${params.push(value)}`;
    const where = opts.sessionId
      ? `session_id = ${bind(opts.sessionId)}`
      : 'session_id IN (SELECT session_id FROM owner_sessions)';
    const before = opts.before ? ` AND created_at < ${bind(opts.before)}` : '';
    const { results } = await this.db
      .prepare(
        `SELECT * FROM (
           SELECT *, ${hits} AS hits FROM (
             SELECT * FROM messages WHERE ${where}${before} ORDER BY created_at DESC LIMIT ${SEARCH_SCAN_ROWS}
           )
         ) WHERE hits > 0 ORDER BY hits DESC, created_at DESC LIMIT ${bind(opts.limit)}`,
      )
      .bind(...params)
      .all<MessageRow & { hits: number }>();
    return results;
  }

  // ---------- Heads and the thread of a conversation (migration 0004) ----------
  async getSessionState(sessionId: string): Promise<SessionStateRow | null> {
    return this.db.prepare('SELECT * FROM session_state WHERE session_id = ?1').bind(sessionId).first<SessionStateRow>();
  }

  /** Something else was said in this conversation: a plain "oke" no longer answers the gate question. */
  async forgetAskedGate(sessionId: string): Promise<void> {
    await this.db.prepare('UPDATE session_state SET asked_gate = NULL WHERE session_id = ?1').bind(sessionId).run();
  }

  /** Changes only the given fields; creates the row on first use. */
  async saveSessionState(
    sessionId: string,
    patch: Partial<Pick<SessionStateRow, 'head_mode' | 'last_head' | 'last_head_at' | 'project' | 'project_at' | 'adlc_run' | 'asked_gate'>>,
  ): Promise<void> {
    const columns = (['head_mode', 'last_head', 'last_head_at', 'project', 'project_at', 'adlc_run', 'asked_gate'] as const).filter((c) => patch[c] !== undefined);
    const values = columns.map((c) => patch[c] ?? null);
    const names = ['session_id', 'updated_at', ...columns];
    await this.db
      .prepare(
        `INSERT INTO session_state (${names.join(', ')}) VALUES (${names.map((_, i) => `?${i + 1}`).join(', ')})
         ON CONFLICT(session_id) DO UPDATE SET ${names.slice(1).map((c) => `${c} = excluded.${c}`).join(', ')}`,
      )
      .bind(sessionId, nowIso(), ...values)
      .run();
  }

  /** Summarised stretches of a session, oldest first. */
  async listSegments(sessionId: string): Promise<SegmentRow[]> {
    const { results } = await this.db
      .prepare('SELECT * FROM (SELECT * FROM session_segments WHERE session_id = ?1 ORDER BY until_at DESC LIMIT 200) ORDER BY until_at ASC')
      .bind(sessionId)
      .all<SegmentRow>();
    return results;
  }

  async addSegment(row: Omit<SegmentRow, 'created_at'>): Promise<void> {
    await this.db
      .prepare(
        'INSERT OR IGNORE INTO session_segments (session_id, until_at, from_at, message_count, summary, engine, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)',
      )
      .bind(row.session_id, row.until_at, row.from_at, row.message_count, row.summary, row.engine, nowIso())
      .run();
  }

  /** Stretches the archive has no copy of yet, oldest first. */
  async segmentsToArchive(limit: number): Promise<SegmentRow[]> {
    return (await this.db.prepare('SELECT * FROM session_segments WHERE archived = 0 ORDER BY until_at ASC LIMIT ?1').bind(limit).all<SegmentRow>()).results;
  }

  async markSegmentsArchived(rows: Array<Pick<SegmentRow, 'session_id' | 'until_at'>>): Promise<void> {
    if (rows.length === 0) return;
    await this.db
      .prepare(`UPDATE session_segments SET archived = 1 WHERE session_id || '@' || until_at IN (${rows.map((_, i) => `?${i + 1}`).join(', ')})`)
      .bind(...rows.map((r) => `${r.session_id}@${r.until_at}`))
      .run();
  }

  /** The messages a stretch was summarised from, oldest first. */
  async messagesOfStretch(stretch: Pick<SegmentRow, 'session_id' | 'until_at'>, limit: number): Promise<MessageRow[]> {
    const { results } = await this.db
      .prepare(
        `SELECT m.* FROM session_segments g JOIN messages m
           ON m.session_id = g.session_id AND m.created_at >= g.from_at AND m.created_at <= g.until_at
         WHERE g.session_id = ?1 AND g.until_at = ?2 ORDER BY m.created_at ASC LIMIT ?3`,
      )
      .bind(stretch.session_id, stretch.until_at, limit)
      .all<MessageRow>();
    return results;
  }

  /** The owner's most recent sessions with how many messages come after their last stretch. */
  async openStretches(limit: number): Promise<Array<{ session_id: string; covered_until: string; open_messages: number }>> {
    const { results } = await this.db
      .prepare(
        `SELECT s.session_id, s.covered_until,
                (SELECT COUNT(*) FROM messages m WHERE m.session_id = s.session_id AND m.created_at > s.covered_until) AS open_messages
         FROM (
           SELECT o.session_id AS session_id, o.last_seen AS last_seen,
                  COALESCE((SELECT MAX(until_at) FROM session_segments g WHERE g.session_id = o.session_id), '') AS covered_until
           FROM owner_sessions o ORDER BY o.last_seen DESC LIMIT ?1
         ) s ORDER BY s.last_seen DESC`,
      )
      .bind(limit)
      .all<{ session_id: string; covered_until: string; open_messages: number }>();
    return results;
  }

  /** The owner's other conversations since a time, newest first, each with how it ended. */
  async otherOwnerSessions(sessionId: string, sinceIso: string, limit: number): Promise<OtherSession[]> {
    const { results: sessions } = await this.db
      .prepare(
        `SELECT o.session_id, o.last_seen,
                (SELECT summary FROM session_segments g WHERE g.session_id = o.session_id ORDER BY until_at DESC LIMIT 1) AS summary
         FROM owner_sessions o WHERE o.session_id <> ?1 AND o.last_seen > ?2 ORDER BY o.last_seen DESC LIMIT ?3`,
      )
      .bind(sessionId, sinceIso, limit)
      .all<{ session_id: string; last_seen: string; summary: string | null }>();
    if (sessions.length === 0) return [];
    const tails = await this.db.batch<MessageRow>(
      sessions.map((s) =>
        this.db.prepare('SELECT * FROM messages WHERE session_id = ?1 ORDER BY created_at DESC LIMIT 4').bind(s.session_id),
      ),
    );
    return sessions.map((s, i) => ({ ...s, messages: [...(tails[i].results ?? [])].reverse() }));
  }

  // ---------- ADLC runs (migration 0004) ----------
  async createAdlcRun(input: { title: string; slug: string; project: string | null; track: string }): Promise<AdlcRunRow> {
    const id = newId();
    const ts = nowIso();
    // The code is numbered inside the INSERT, so two runs started at once cannot share one.
    const row = await this.db
      .prepare(
        `INSERT INTO adlc_runs (id, code, slug, title, project, track, phase, status, created_at, updated_at)
         SELECT ?1, 'ADLC-' || printf('%03d', COALESCE(MAX(CAST(substr(code, 6) AS INTEGER)), 0) + 1), ?2, ?3, ?4, ?5, 'brief', 'active', ?6, ?6
         FROM adlc_runs RETURNING *`,
      )
      .bind(id, input.slug, input.title, input.project, input.track, ts)
      .first<AdlcRunRow>();
    return row!;
  }

  async getAdlcRun(ref: string): Promise<AdlcRunRow | null> {
    return this.db.prepare('SELECT * FROM adlc_runs WHERE id = ?1 OR code = upper(?1) LIMIT 1').bind(ref).first<AdlcRunRow>();
  }

  /** Runs, last worked on first. */
  async listAdlcRuns(limit: number): Promise<AdlcRunRow[]> {
    return (await this.db.prepare('SELECT * FROM adlc_runs ORDER BY updated_at DESC LIMIT ?1').bind(limit).all<AdlcRunRow>()).results;
  }

  async updateAdlcRun(id: string, patch: { phase?: string; status?: string }): Promise<void> {
    await this.db
      .prepare('UPDATE adlc_runs SET phase = COALESCE(?2, phase), status = COALESCE(?3, status), updated_at = ?4 WHERE id = ?1')
      .bind(id, patch.phase ?? null, patch.status ?? null, nowIso())
      .run();
  }

  async addAdlcArtifact(input: { runId: string; phase: string; version: number; content: string; openIssues: number }): Promise<AdlcArtifactRow> {
    const row = await this.db
      .prepare(
        'INSERT INTO adlc_artifacts (id, run_id, phase, version, content, open_issues, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7) RETURNING *',
      )
      .bind(newId(), input.runId, input.phase, input.version, input.content, input.openIssues, nowIso())
      .first<AdlcArtifactRow>();
    return row!;
  }

  async setArtifactReview(id: string, review: string): Promise<void> {
    await this.db.prepare('UPDATE adlc_artifacts SET review = ?2 WHERE id = ?1').bind(id, review).run();
  }

  async addAdlcGate(input: { runId: string; gate: string; decision: string; quote: string; sessionId: string | null }): Promise<void> {
    await this.db
      .prepare('INSERT INTO adlc_gates (id, run_id, gate, decision, quote, session_id, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)')
      .bind(newId(), input.runId, input.gate, input.decision, input.quote, input.sessionId, nowIso())
      .run();
  }

  /** The current version of each document of a run, and all its gate decisions, oldest first. */
  async adlcHistory(runId: string): Promise<[AdlcArtifactRow[], AdlcGateRow[]]> {
    const [docs, gates] = await this.db.batch<AdlcArtifactRow | AdlcGateRow>([
      this.db
        .prepare(
          `SELECT * FROM adlc_artifacts a WHERE run_id = ?1
             AND version = (SELECT MAX(version) FROM adlc_artifacts b WHERE b.run_id = a.run_id AND b.phase = a.phase)`,
        )
        .bind(runId),
      this.db.prepare('SELECT * FROM adlc_gates WHERE run_id = ?1 ORDER BY created_at ASC, rowid ASC').bind(runId),
    ]);
    return [docs.results as AdlcArtifactRow[], gates.results as AdlcGateRow[]];
  }

  // ---------- Reflection (Rin learning from her own conversations) ----------
  /** Records that the owner used this session; reflection learns only from such sessions. */
  async markOwnerSession(sessionId: string): Promise<void> {
    const ts = nowIso();
    await this.db
      .prepare(
        'INSERT INTO owner_sessions (session_id, first_seen, last_seen) VALUES (?1, ?2, ?2) ON CONFLICT(session_id) DO UPDATE SET last_seen = ?2',
      )
      .bind(sessionId, ts)
      .run();
  }

  /** Owner sessions with messages not yet reflected on, up to `untilIso`; `since` is where to resume. */
  async sessionsToReflect(untilIso: string, limit: number): Promise<Array<{ session_id: string; since: string }>> {
    const { results } = await this.db
      .prepare(
        `SELECT o.session_id AS session_id,
                CASE WHEN r.reflected_until IS NULL OR r.reflected_until < o.first_seen THEN o.first_seen
                     ELSE r.reflected_until END AS since
         FROM owner_sessions o LEFT JOIN reflections r ON r.session_id = o.session_id
         WHERE EXISTS (
           SELECT 1 FROM messages m
           WHERE m.session_id = o.session_id
             AND m.created_at > CASE WHEN r.reflected_until IS NULL OR r.reflected_until < o.first_seen THEN o.first_seen
                                     ELSE r.reflected_until END
             AND m.created_at <= ?1)
         ORDER BY o.last_seen DESC LIMIT ?2`,
      )
      .bind(untilIso, limit)
      .all<{ session_id: string; since: string }>();
    return results;
  }

  async messagesBetween(sessionId: string, sinceIso: string, untilIso: string, limit: number): Promise<MessageRow[]> {
    const { results } = await this.db
      .prepare(
        'SELECT * FROM messages WHERE session_id = ?1 AND created_at > ?2 AND created_at <= ?3 ORDER BY created_at ASC LIMIT ?4',
      )
      .bind(sessionId, sinceIso, untilIso, limit)
      .all<MessageRow>();
    return results;
  }

  async setReflectedUntil(sessionId: string, untilIso: string): Promise<void> {
    await this.db
      .prepare(
        'INSERT INTO reflections (session_id, reflected_until, updated_at) VALUES (?1, ?2, ?3) ON CONFLICT(session_id) DO UPDATE SET reflected_until = ?2, updated_at = ?3',
      )
      .bind(sessionId, untilIso, nowIso())
      .run();
  }

  async logReflectionRun(run: ReflectionRunRow): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO reflection_runs (id, ran_at, trigger, sessions, messages, facts, lessons, knowledge, journals, skipped, archived, archive_alive, engine, error)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)`,
      )
      .bind(
        run.id,
        run.ran_at,
        run.trigger,
        run.sessions,
        run.messages,
        run.facts,
        run.lessons,
        run.knowledge,
        run.journals,
        run.skipped,
        run.archived,
        run.archive_alive,
        run.engine,
        run.error,
      )
      .run();
  }

  async lastReflectionRun(): Promise<ReflectionRunRow | null> {
    return this.db.prepare('SELECT * FROM reflection_runs ORDER BY ran_at DESC LIMIT 1').first<ReflectionRunRow>();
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
