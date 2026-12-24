/**
 * The thread of a conversation, so nothing said is lost when it leaves the last few messages.
 *
 *   window    the newest messages, word for word: at least 30, and everything not summarised yet
 *   segments  older messages, summarised once in consecutive stretches (reflection.ts, every few
 *             minutes). A stretch is never summarised again, so details do not wear off
 *   echoes    older messages that use the same words as the current one, word for word
 *   others    where Andika's other conversations (web, Telegram, calls) stopped
 *
 * Everything but the plain window is for the owner's sessions only.
 */
import type { KnowledgeRow, MemoryRow, MessageRow, OtherSession, Repo, SegmentRow } from './repo';

/** Always sent word for word. */
export const WINDOW_MESSAGES = 30;
/** The window grows up to this while older messages wait for their summary. */
export const MAX_WINDOW_MESSAGES = 80;
const WINDOW_CHARS = 40_000;
const CLIPPED_MESSAGE_CHARS = 400;

/** A stretch is summarised once this many messages are behind the window. */
export const MIN_STRETCH_MESSAGES = 20;
export const STRETCH_MESSAGES = 40;
const STRETCH_CHARS = 24_000;

const SEGMENTS_CHARS = 6_000;
const ECHO_LIMIT = 4;
const ECHO_CHARS = 500;
const OTHER_SESSIONS = 3;
const OTHER_SESSION_DAYS = 14;
const MEMORY_CHARS = 9_000;

const STOPWORDS = new Set(
  (
    'yang aku kamu saya kita dia mereka apa dan ini itu tolong cari berapa gimana bagaimana kenapa kapan siapa bisa untuk dengan tentang hari sekarang dong ' +
    'sih nggak gak ngga enggak tidak di ke dari tadi kemarin waktu pernah bilang sebut inget ingat lagi udah sudah belum mau ada adalah jadi kalau kalo ' +
    'terus juga sama buat bikin banget masih semua cuma hanya lebih paling soal kan deh nih tuh ya iya oke rin andika punya punyaku mana dimana coba dulu ' +
    'nanti biar karena tapi atau pada dalam oleh akan telah lalu gitu gini aja saja hal seperti kayak the is are what how when who where why did do does you ' +
    'your my me and or for with about that this was were have has had can could would should tell please from not it its be will'
  ).split(/\s+/),
);

/** The words of a message worth searching for: no filler, light Indonesian suffixes cut, longest first. */
export function searchTerms(text: string, max = 6): string[] {
  const terms = new Set<string>();
  for (const raw of text.toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
    if (raw.length < 3 || STOPWORDS.has(raw)) continue;
    const stem = raw.length >= 6 ? raw.replace(/(nya|ku|mu|kah|lah)$/u, '') : raw;
    const term = stem.length >= 4 ? stem : raw;
    if (!STOPWORDS.has(term)) terms.add(term);
  }
  const weight = (t: string) => t.length + (/\d/.test(t) ? 6 : 0);
  return [...terms].sort((a, b) => weight(b) - weight(a)).slice(0, max);
}

function matches(text: string, terms: string[]): number {
  const lower = text.toLowerCase();
  return terms.reduce((n, t) => n + (lower.includes(t) ? 1 : 0), 0);
}

export const LESSON_RULES =
  'LESSONS: memories in category "lesson" are corrections Andika gave you before. Always follow them; they override your usual habits.';

/** The document that describes him (MEMORY.md). */
export function profileDocument(docs: KnowledgeRow[]): KnowledgeRow | undefined {
  return docs.find((d) => d.title.toUpperCase().includes('MEMORY.MD'));
}

const isLesson = (m: MemoryRow) => m.category === 'lesson';

export interface RankedMemories {
  shown: MemoryRow[];
  hidden: number;
}

/**
 * The memories for a prompt: every lesson, then the rest by importance and by how much they have to do
 * with the message, until the space is used. Nothing is dropped by count.
 */
export function rankMemories(memories: MemoryRow[], query: string, maxChars = MEMORY_CHARS): RankedMemories {
  const terms = searchTerms(query, 12);
  // Two words in common outweigh any difference in importance (1 to 5).
  const score = (m: MemoryRow) => m.importance + 2.5 * Math.min(matches(m.content, terms), 3);
  const lessons = memories.filter(isLesson);
  const rest = memories
    .filter((m) => !isLesson(m))
    .map((m, i) => ({ m, i, s: score(m) }))
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map((x) => x.m);
  const shown: MemoryRow[] = [];
  let used = 0;
  for (const m of [...lessons, ...rest]) {
    const size = m.content.length + m.category.length + 6;
    if (used + size > maxChars) continue;
    shown.push(m);
    used += size;
  }
  return { shown, hidden: memories.length - shown.length };
}

/** Lines for the prompt, with a pointer to what did not fit. */
export function memoryLines(memories: MemoryRow[], query: string, maxChars = MEMORY_CHARS): string {
  const { shown, hidden } = rankMemories(memories, query, maxChars);
  const lines = shown.map((m) => `- [${m.category}] ${m.content}`);
  if (hidden > 0) lines.push(`- (+${hidden} more memories do not fit here; search them by meaning in the archive)`);
  return lines.join('\n') || '- (empty)';
}

/** The newest rows to send word for word: 30, or everything newer than the last stretch if more. */
export function pickWindow<T extends { created_at: string }>(rows: T[], coveredUntil: string | null): T[] {
  const open = coveredUntil ? rows.filter((r) => r.created_at > coveredUntil).length : rows.length;
  return rows.slice(-Math.min(MAX_WINDOW_MESSAGES, Math.max(WINDOW_MESSAGES, open)));
}

/** Shortens the oldest messages of a window that is too long; the newest stay complete. */
export function clipWindow<T extends { content: string }>(rows: T[], maxChars = WINDOW_CHARS): T[] {
  let left = maxChars;
  return [...rows]
    .reverse()
    .map((r) => {
      if (r.content.length <= left) {
        left -= r.content.length;
        return r;
      }
      left = 0;
      return r.content.length > CLIPPED_MESSAGE_CHARS ? { ...r, content: `${r.content.slice(0, CLIPPED_MESSAGE_CHARS)}… (dipotong)` } : r;
    })
    .reverse();
}

/**
 * The oldest messages to summarise next, or [] when too few are waiting. `open` are the messages
 * after the last stretch, oldest first; the newest 30 of them stay out because they are the window.
 */
export function pickStretch(open: MessageRow[], openCount = open.length): MessageRow[] {
  const behind = openCount - WINDOW_MESSAGES;
  if (behind < MIN_STRETCH_MESSAGES) return [];
  const picked: MessageRow[] = [];
  let size = 0;
  for (const m of open.slice(0, Math.min(STRETCH_MESSAGES, behind))) {
    size += Math.min(m.content.length, 1_500);
    if (picked.length > 0 && size > STRETCH_CHARS) break;
    picked.push(m);
  }
  // The next stretch starts after this one's last timestamp: never split messages that share it.
  while (picked.length > 1 && open[picked.length]?.created_at === picked[picked.length - 1].created_at) picked.pop();
  return picked;
}

/** The stretches that fit: the newest, plus older ones that mention the same words. Oldest first. */
export function pickSegments(segments: SegmentRow[], query: string, maxChars = SEGMENTS_CHARS): SegmentRow[] {
  const newestFirst = [...segments].reverse();
  const chosen = new Set<SegmentRow>();
  let left = maxChars;
  const take = (s: SegmentRow, reserve: number) => {
    if (chosen.has(s) || s.summary.length > left - reserve) return;
    chosen.add(s);
    left -= s.summary.length;
  };
  const terms = searchTerms(query);
  const related = terms.length
    ? newestFirst.map((s) => ({ s, n: matches(s.summary, terms) })).filter((x) => x.n > 0).sort((a, b) => b.n - a.n)
    : [];
  // Keep a third of the space for older stretches about the same thing.
  for (const s of newestFirst) take(s, related.length ? maxChars / 3 : 0);
  for (const { s } of related) take(s, 0);
  for (const s of newestFirst) take(s, 0);
  return segments.filter((s) => chosen.has(s));
}

/** A read that must never break a turn, e.g. while a migration has not run yet. */
export async function optional<T>(read: Promise<T>, fallback: T, what: string): Promise<T> {
  try {
    return await read;
  } catch (err) {
    console.warn(JSON.stringify({ message: 'optional_read_failed', what, error: err instanceof Error ? err.message : String(err) }));
    return fallback;
  }
}

export interface Thread {
  /** Newest messages, oldest first, without the one being answered. */
  window: MessageRow[];
  segments: SegmentRow[];
  /** Older messages that are neither in the window nor summarised yet. */
  waiting: number;
  echoes: MessageRow[];
  others: OtherSession[];
}

/**
 * Callers store the user's message before the turn runs, so it is already the newest history row;
 * drop it there because it is sent separately as the current message.
 */
export function priorHistory<T extends { role: string; content: string }>(rows: T[], userText: string): T[] {
  const last = rows.at(-1);
  return last && last.role === 'user' && last.content.trim() === userText.trim() ? rows.slice(0, -1) : rows;
}

/** Loads what a turn (or a call) should know about the talk so far. */
export async function loadThread(repo: Repo, sessionId: string, userText: string, owner: boolean): Promise<Thread> {
  if (!owner) {
    const rows = priorHistory(await repo.history(sessionId, WINDOW_MESSAGES + 1), userText);
    return { window: rows.slice(-WINDOW_MESSAGES), segments: [], waiting: 0, echoes: [], others: [] };
  }
  const [rows, segments] = await Promise.all([
    repo.history(sessionId, MAX_WINDOW_MESSAGES + 1).then((r) => priorHistory(r, userText)),
    optional(repo.listSegments(sessionId), [] as SegmentRow[], 'session_segments'),
  ]);
  const coveredUntil = segments.at(-1)?.until_at ?? null;
  const window = pickWindow(rows, coveredUntil);
  const oldest = window[0]?.created_at;
  const hasOlder = Boolean(oldest && (segments.length > 0 || rows.length > window.length || rows.length >= MAX_WINDOW_MESSAGES));
  const terms = searchTerms(userText);
  const since = new Date(Date.now() - OTHER_SESSION_DAYS * 86_400_000).toISOString();
  const [waiting, found, others] = await Promise.all([
    hasOlder && oldest && (coveredUntil ?? '') < oldest
      ? optional(repo.countMessagesBetween(sessionId, coveredUntil ?? '', oldest), 0, 'waiting messages')
      : 0,
    hasOlder && oldest && terms.length
      ? optional(repo.searchMessages({ terms, sessionId, before: oldest, limit: ECHO_LIMIT * 3 }), [], 'echoes')
      : [],
    optional(repo.otherOwnerSessions(sessionId, since, OTHER_SESSIONS), [] as OtherSession[], 'other sessions'),
  ]);
  const need = Math.min(2, terms.length);
  const echoes = found
    .filter((m) => m.hits >= need)
    .slice(0, ECHO_LIMIT)
    .sort((a, b) => a.created_at.localeCompare(b.created_at));
  return { window, segments, waiting, echoes, others };
}

function when(iso: string, timezone: string): string {
  return new Date(iso).toLocaleString('id-ID', { timeZone: timezone, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

function oneLine(text: string, max: number): string {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
}

/** Where a session runs, for the model: "Telegram", "web". */
export function channelOf(sessionId: string): string {
  if (sessionId.startsWith('tg-')) return 'Telegram';
  if (/mac|desktop/i.test(sessionId)) return 'Rin Desktop (Mac)';
  if (/android|phone/i.test(sessionId)) return 'Rin Android';
  return 'web';
}

export function messageLine(m: Pick<MessageRow, 'role' | 'content' | 'created_at'>, name: string, timezone: string, max: number): string {
  return `[${when(m.created_at, timezone)}] ${m.role === 'user' ? 'Andika' : name}: ${oneLine(m.content, max)}`;
}

/** The thread as prompt text ('' when there is nothing beyond the window). */
export function threadBlock(thread: Thread, query: string, opts: { name: string; timezone: string; segmentChars?: number }): string {
  const { name, timezone } = opts;
  const parts: string[] = [];
  if (thread.segments.length) {
    const shown = pickSegments(thread.segments, query, opts.segmentChars);
    const total = thread.segments.reduce((n, s) => n + s.message_count, 0);
    const left = thread.segments.length - shown.length;
    parts.push(
      `EARLIER IN THIS CONVERSATION (summaries of ${total} older messages; the newest messages follow word for word)${left ? `, ${left} stretches left out` : ''}:\n${shown
        .map((s) => `[${when(s.from_at, timezone)} – ${when(s.until_at, timezone)}]\n${s.summary}`)
        .join('\n')}`,
    );
  }
  if (thread.waiting > 0) {
    parts.push(`${thread.waiting} older messages of this conversation are not summarised yet; use recall with scope "percakapan" if you need them.`);
  }
  if (thread.echoes.length) {
    parts.push(
      `OLDER MESSAGES HERE THAT MENTION THE SAME WORDS (word for word):\n${thread.echoes.map((m) => `- ${messageLine(m, name, timezone, ECHO_CHARS)}`).join('\n')}`,
    );
  }
  if (thread.others.length) {
    parts.push(
      `ANDIKA'S OTHER RECENT CONVERSATIONS WITH YOU (for continuity; do not bring them up unprompted):\n${thread.others
        .map((o) => {
          const tail = o.messages.map((m) => `  ${messageLine(m, name, timezone, 220)}`).join('\n');
          return `- ${channelOf(o.session_id)}, last active ${when(o.last_seen, timezone)}${o.summary ? `: ${oneLine(o.summary, 700)}` : ''}${tail ? `\n${tail}` : ''}`;
        })
        .join('\n')}`,
    );
  }
  return parts.join('\n\n');
}
