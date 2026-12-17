/**
 * Reflection: Rin learns from her own conversations with Andika, without being told to.
 *
 * Every night (and on demand from Cockpit) the owner's sessions are read from where the last run
 * stopped, and a brain (DeepSeek first by default, Gemini as fallback) turns each transcript into:
 *   - facts about Andika        -> D1 memories (preference, habit, goal, …)
 *   - lessons: his corrections  -> D1 memories, category "lesson", importance 5, so they lead every
 *                                  prompt and Rin stops repeating the mistake
 *   - knowledge worth keeping   -> D1 knowledge docs
 *   - a summary of the talk     -> a journal note, AuraDB only (D1 already has the messages)
 * Everything new is mirrored into the AuraDB archive and linked SIMILAR_TO to related chats.
 *
 * Only sessions the owner used are read (owner key or an allow-listed Telegram chat), and only
 * from the moment he first used them, so guests' talk is never learned from. Each run also sends
 * AuraDB one query, which keeps the Free instance from pausing after three idle days.
 */
import { type AssistantDeps, type BrainProvider, askBrains, assistantDeps } from './assistant';
import { embedTexts } from './memory';
import { Neo4jEdgeClient } from './neo4j';
import { type NoteInput, knowledgeNoteInput, memoryNoteInput, mirrorNotes } from './notes';
import { type KnowledgeRow, type MemoryRow, type MessageRow, Repo, type ReflectionRunRow, textTokens } from './repo';

/** 03:17 WITA every day (cron runs in UTC). Must match the trigger in wrangler.jsonc. */
export const REFLECTION_CRON = '17 19 * * *';

const MAX_SESSIONS_PER_RUN = 4;
const MAX_MESSAGES = 400;
const MAX_TRANSCRIPT_CHARS = 28_000;
const MESSAGE_CHARS = 1_500;
/** Messages newer than this are left for the next run, so a conversation is not cut mid-way. */
const QUIET_MINUTES = 20;
const MAX_FACTS = 5;
const MAX_LESSONS = 3;
const MAX_KNOWLEDGE = 3;
const FACT_CATEGORIES = new Set(['preference', 'habit', 'goal', 'constraint', 'decision', 'fact']);
/**
 * bge-m3 cosine at which a new memory restates a stored one and is skipped. Calibrated on real
 * pairs: paraphrases 0.90-0.96, but a contradiction ("likes short answers" vs "likes long ones")
 * reaches 0.87, and an update must never be dropped, so only near-identical ones are skipped.
 */
const MEMORY_DUPLICATE_COSINE = 0.92;
/**
 * From this cosine up to MEMORY_DUPLICATE_COSINE a new memory may or may not restate a stored one
 * (reworded repeats score 0.90, but so does "no emoji" vs "no formal language"), so a brain decides.
 */
const MEMORY_CHECK_COSINE = 0.8;
const STORED_EMBED_LIMIT = 60;
/**
 * Share of the smaller doc's words found in a stored doc at which new knowledge is a restatement.
 * Calibrated: a reworded duplicate 0.78, different docs on the same project at most 0.43.
 */
const KNOWLEDGE_DUPLICATE_CONTAINMENT = 0.65;

export interface ReflectionResult {
  title: string;
  summary: string;
  facts: Array<{ content: string; category: string }>;
  lessons: string[];
  knowledge: Array<{ title: string; content: string }>;
}

const REFLECTION_SYSTEM = [
  "You are Rin's reflection process. Rin is Andika's personal AI assistant. You read a transcript of Andika talking with Rin (text chat and voice calls; voice lines are speech-to-text and can be garbled) and decide what Rin should durably learn from it.",
  'Return ONLY a json object with exactly these keys:',
  '{"title": "short title of what the conversation was about", "summary": "3-6 sentences: what was discussed, decided, done and learned; empty string if it was only small talk or testing", "facts": [{"content": "...", "category": "preference|habit|goal|constraint|decision|fact"}], "lessons": [{"content": "..."}], "knowledge": [{"title": "...", "content": "..."}]}',
  `- facts: lasting things about Andika himself (preferences, habits, goals, constraints, decisions, personal facts). At most ${MAX_FACTS}.`,
  `- lessons: only where Andika corrected Rin, complained about her answer, or told her how to behave. Write each as an instruction to Rin (e.g. "Kalau Andika tanya soal X, langsung cari di arsip chat lamanya dulu"). At most ${MAX_LESSONS}.`,
  `- knowledge: substantial information Andika explained, or that was worked out together, worth recalling later (project details, technical decisions, how-tos). Not general trivia. At most ${MAX_KNOWLEDGE}.`,
  '- Say each thing once: details of a project or topic go in knowledge; facts are only about Andika as a person.',
  '- Only what Andika clearly stated or agreed to. Never invent or guess. Skip jokes, role-play, tests, and things said by other people in the room.',
  '- Skip anything already covered by KNOWN MEMORY or KNOWN KNOWLEDGE, including whatever Rin says in the transcript she already saved ("sudah aku simpan/catat"). Empty arrays are fine and common.',
  '- Write in Indonesian, concise, each item self-contained (understandable without the transcript).',
].join('\n');

/** Brains for reflection: REFLECTION_PROVIDER first (default DeepSeek), the other as fallback. */
export function reflectionOrder(env: Env, deps: Pick<AssistantDeps, 'gemini' | 'deepseek'>): BrainProvider[] {
  const pref = String(env.REFLECTION_PROVIDER || 'deepseek').trim().toLowerCase();
  const order: BrainProvider[] = pref === 'gemini' ? ['gemini', 'deepseek'] : ['deepseek', 'gemini'];
  return order.filter((p) => (p === 'gemini' ? deps.gemini : deps.deepseek));
}

function clip(text: string, max: number): string {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
}

/** The transcript the brain reads, oldest first, cut at a message boundary to fit. */
export function buildTranscript(
  messages: MessageRow[],
  timezone: string,
  assistantName: string,
): { text: string; used: MessageRow[] } {
  const lines: string[] = [];
  const used: MessageRow[] = [];
  let size = 0;
  for (const m of messages) {
    const when = new Date(m.created_at).toLocaleString('id-ID', {
      timeZone: timezone,
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
    const line = `[${when}] ${m.role === 'user' ? 'Andika' : assistantName}: ${clip(m.content, MESSAGE_CHARS)}`;
    if (used.length > 0 && size + line.length + 1 > MAX_TRANSCRIPT_CHARS) break;
    lines.push(line);
    used.push(m);
    size += line.length + 1;
  }
  return { text: lines.join('\n'), used };
}

function str(v: unknown, max: number): string {
  return typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '';
}

/** Validates and caps whatever the brain returned. */
export function parseReflection(raw: unknown): ReflectionResult {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const arr = (v: unknown) => (Array.isArray(v) ? v : []);
  const facts = arr(o.facts)
    .map((f) => {
      const r = (f && typeof f === 'object' ? f : {}) as Record<string, unknown>;
      const category = str(r.category, 20).toLowerCase();
      return { content: str(r.content, 500), category: FACT_CATEGORIES.has(category) ? category : 'fact' };
    })
    .filter((f) => f.content.length >= 8)
    .slice(0, MAX_FACTS);
  const lessons = arr(o.lessons)
    .map((l) => str(l && typeof l === 'object' ? (l as Record<string, unknown>).content : l, 500))
    .filter((l) => l.length >= 8)
    .slice(0, MAX_LESSONS);
  const knowledge = arr(o.knowledge)
    .map((k) => {
      const r = (k && typeof k === 'object' ? k : {}) as Record<string, unknown>;
      // Knowledge keeps its line breaks: it can be a how-to.
      const content = typeof r.content === 'string' ? r.content.trim().slice(0, 8_000) : '';
      return { title: str(r.title, 160) || content.slice(0, 80), content };
    })
    .filter((k) => k.content.length >= 40)
    .slice(0, MAX_KNOWLEDGE);
  return { title: str(o.title, 120), summary: str(o.summary, 2_000), facts, lessons, knowledge };
}

/**
 * True when a stored doc already holds most of `candidate`: 80%+ of the smaller text's words
 * appear in the other. Catches a doc the chat already saved in different wording.
 */
export function knowledgeCovered(existing: Array<Pick<KnowledgeRow, 'title' | 'content'>>, candidate: { title: string; content: string }): boolean {
  const cand = textTokens(`${candidate.title}\n${candidate.content}`);
  if (cand.size === 0) return true;
  return existing.some((doc) => {
    const cur = textTokens(`${doc.title}\n${doc.content}`);
    let shared = 0;
    for (const t of cand) if (cur.has(t)) shared += 1;
    return shared / Math.min(cand.size, cur.size || 1) >= KNOWLEDGE_DUPLICATE_CONTAINMENT;
  });
}

function unit(v: number[]): number[] {
  const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
  return v.map((x) => x / norm);
}

function dot(a: number[], b: number[]): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

export type MemoryVerdict = { verdict: 'new' | 'duplicate' | 'check'; nearest: number };

/**
 * For each candidate (unit vectors): its nearest stored-or-earlier-candidate memory, and whether
 * it is clearly new, clearly a restatement, or needs a brain to decide. `nearest` indexes
 * `[...stored, ...candidates]`.
 */
export function classifyMemories(candidates: number[][], stored: number[][]): MemoryVerdict[] {
  const pool = [...stored];
  return candidates.map((v) => {
    let best = -1;
    let nearest = -1;
    pool.forEach((p, i) => {
      const s = dot(v, p);
      if (s > best) [best, nearest] = [s, i];
    });
    pool.push(v);
    const verdict = best >= MEMORY_DUPLICATE_COSINE ? 'duplicate' : best >= MEMORY_CHECK_COSINE ? 'check' : 'new';
    return { verdict, nearest };
  });
}

const SAME_MEMORY_SYSTEM = [
  "You check notes Rin keeps about Andika for repeats. For each pair, decide whether NEW adds nothing to OLD: the same meaning in other words, or less detail.",
  'If NEW adds a detail, changes a value (a date, a number, a preference), contradicts OLD, or is about a different situation or topic, it is NOT the same.',
  'Return ONLY a json object: {"same": [the pair numbers where NEW adds nothing]}',
].join('\n');

/**
 * The most important / newest stored memories, embedded once per run. Capped so the vectors stay
 * cheap to parse within the Workers Free CPU budget; word overlap in addMemories covers all.
 */
async function embedStored(ai: Ai, memories: MemoryRow[]): Promise<{ texts: string[]; vecs: number[][] }> {
  const texts = memories.slice(0, STORED_EMBED_LIMIT).map((m) => m.content);
  return { texts, vecs: (await embedTexts(ai, texts)).map(unit) };
}

function emptyRun(trigger: string): ReflectionRunRow {
  return {
    id: crypto.randomUUID(),
    ran_at: new Date().toISOString(),
    trigger,
    sessions: 0,
    messages: 0,
    facts: 0,
    lessons: 0,
    knowledge: 0,
    journals: 0,
    skipped: 0,
    archived: 0,
    archive_alive: 0,
    engine: null,
    error: null,
  };
}

export async function runReflection(
  env: Env,
  opts: { trigger: 'cron' | 'manual'; quietMinutes?: number } = { trigger: 'cron' },
): Promise<ReflectionRunRow> {
  const repo = new Repo(env.DB);
  const run = emptyRun(opts.trigger);
  const errors: string[] = [];
  const timezone = env.ASSISTANT_TIMEZONE || 'Asia/Makassar';
  const name = env.ASSISTANT_NAME || 'Rin';
  // Reflection acts for the owner: it may write his archive.
  const deps = assistantDeps(env, repo, { owner: true });

  const neo4j = Neo4jEdgeClient.fromEnv(env);
  if (neo4j) {
    try {
      await neo4j.run('RETURN 1 AS ok');
      run.archive_alive = 1;
    } catch (err) {
      errors.push(`auradb: ${String(err).slice(0, 160)}`);
    }
  }

  const order = reflectionOrder(env, deps);
  if (order.length === 0) {
    run.error = 'No brain configured (DEEPSEEK_API_KEY / GOOGLE_API_KEY).';
    await repo.logReflectionRun(run);
    return run;
  }

  const until = new Date(Date.now() - (opts.quietMinutes ?? QUIET_MINUTES) * 60_000).toISOString();
  const sessions = await repo.sessionsToReflect(until, MAX_SESSIONS_PER_RUN);
  // Loaded once and kept current, so dedupe works across sessions without re-reading D1
  // (Workers Free allows 50 subrequests per invocation; a session costs about 8).
  let memories = await repo.listMemories();
  let knowledgeDocs = await repo.listKnowledge();
  let stored: { texts: string[]; vecs: number[][] } | undefined;

  for (const session of sessions) {
    const messages = await repo.messagesBetween(session.session_id, session.since, until, MAX_MESSAGES);
    if (messages.length === 0) continue;
    const { text, used } = buildTranscript(messages, timezone, name);
    const lastAt = used[used.length - 1].created_at;
    if (!used.some((m) => m.role === 'user')) {
      await repo.setReflectedUntil(session.session_id, lastAt);
      continue;
    }
    run.sessions += 1;
    run.messages += used.length;

    let result: ReflectionResult;
    try {
      const known = memories
        .slice(0, 80)
        .map((m) => `- [${m.category}] ${clip(m.content, 200)}`)
        .join('\n');
      const knownDocs = knowledgeDocs
        .slice(0, 40)
        .map((d) => `- ${clip(d.title, 120)}: ${clip(d.content, 160)}`)
        .join('\n');
      const prompt = `KNOWN MEMORY:\n${known || '- (empty)'}\n\nKNOWN KNOWLEDGE:\n${knownDocs || '- (empty)'}\n\nTRANSCRIPT (${timezone}):\n${text}`;
      const answer = await askBrains<unknown>(deps, order, REFLECTION_SYSTEM, [{ role: 'user', parts: [{ text: prompt }] }], {
        maxTokens: 2_500,
        deepseekTimeoutMs: 60_000,
      });
      run.engine = answer.engine;
      result = parseReflection(answer.data);
    } catch (err) {
      // The checkpoint stays put, so the next run tries this stretch again.
      errors.push(`${session.session_id}: ${String(err).slice(0, 160)}`);
      continue;
    }

    let candidates = [
      ...result.facts.map((f) => ({ content: f.content, category: f.category, importance: 3 })),
      ...result.lessons.map((l) => ({ content: l, category: 'lesson', importance: 5 })),
    ];
    if (candidates.length && env.AI) {
      // Paraphrases slip past addMemories' word-overlap check, so meanings are compared too:
      // near-identical ones are dropped, borderline ones go to a brain. Stored memories are
      // embedded once per run. Any failure here keeps the candidates (a repeat beats a loss).
      try {
        stored ??= await embedStored(env.AI, memories);
        const vecs = (await embedTexts(env.AI, candidates.map((c) => c.content))).map(unit);
        const verdicts = classifyMemories(vecs, stored.vecs);
        const poolTexts = [...stored.texts, ...candidates.map((c) => c.content)];
        const drop = verdicts.map((v) => v.verdict === 'duplicate');
        const checks = verdicts.flatMap((v, i) => (v.verdict === 'check' ? [{ i, old: poolTexts[v.nearest] }] : []));
        if (checks.length) {
          try {
            const pairs = checks.map((c, n) => ({ pair: n, OLD: c.old, NEW: candidates[c.i].content }));
            const answer = await askBrains<{ same?: unknown }>(
              deps,
              order,
              SAME_MEMORY_SYSTEM,
              [{ role: 'user', parts: [{ text: JSON.stringify(pairs) }] }],
              { maxTokens: 300, deepseekTimeoutMs: 30_000 },
            );
            const same = new Set(Array.isArray(answer.data?.same) ? answer.data.same.map(Number) : []);
            checks.forEach((c, n) => {
              if (same.has(n)) drop[c.i] = true;
            });
          } catch (err) {
            errors.push(`dedupe check: ${String(err).slice(0, 120)}`);
          }
        }
        run.skipped += drop.filter(Boolean).length;
        vecs.forEach((v, i) => {
          if (drop[i] || !stored) return;
          stored.vecs.push(v);
          stored.texts.push(candidates[i].content);
        });
        candidates = candidates.filter((_, i) => !drop[i]);
      } catch (err) {
        errors.push(`dedupe: ${String(err).slice(0, 120)}`);
      }
    }
    const saved = await repo.addMemories(candidates, 'reflection', memories);
    const fresh: typeof result.knowledge = [];
    for (const k of result.knowledge) {
      if (knowledgeCovered([...knowledgeDocs, ...fresh], k)) run.skipped += 1;
      else fresh.push(k);
    }
    const docs = await repo.addKnowledgeDocs(fresh.map((k) => ({ title: k.title, content: k.content, tags: ['auto-belajar'] })));
    knowledgeDocs = [...docs, ...knowledgeDocs];
    const savedIds = new Set(saved.map((m) => m.id));
    memories = [...saved, ...memories.filter((m) => !savedIds.has(m.id))];
    run.facts += saved.filter((m) => m.category !== 'lesson').length;
    run.lessons += saved.filter((m) => m.category === 'lesson').length;
    run.knowledge += docs.length;
    const notes: NoteInput[] = [...saved.map(memoryNoteInput), ...docs.map(knowledgeNoteInput)];
    if (result.summary) {
      const day = new Date(used[0].created_at).toLocaleDateString('sv-SE', { timeZone: timezone });
      notes.push({
        id: `${session.session_id}-${lastAt.replace(/\D/g, '').slice(0, 14)}`,
        kind: 'journal',
        title: `Obrolan dengan ${name} ${day}${result.title ? `: ${result.title}` : ''}`,
        content: result.summary,
        createdAt: used[0].created_at,
      });
      run.journals += 1;
    }
    const archived = await mirrorNotes(deps.notes, notes);
    if (notes.length && deps.notes && !archived) errors.push(`${session.session_id}: archive write failed`);
    run.archived += archived?.length ?? 0;
    await repo.setReflectedUntil(session.session_id, lastAt);
  }

  run.error = errors.length ? errors.join(' | ').slice(0, 1_000) : null;
  await repo.logReflectionRun(run);
  console.log(JSON.stringify({ message: 'reflection_run', ...run }));
  return run;
}
