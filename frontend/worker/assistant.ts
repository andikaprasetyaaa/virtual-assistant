/**
 * Rin edge orchestrator: grounded context → Gemini structured reasoning → tool actions.
 */
import { type Animation, type Assessment, type Emotion, asAnimation, asEmotion, asPriority, isActive, urgencyScore } from './domain';
import { type GeminiClient, type GeminiContent, GeminiError } from './gemini';
import { asRecurrence, formatLocalTime, formatRecurrenceLabel, normalizeDays } from './recurrence';
import { type Repo, searchKnowledge } from './repo';
import { type AuditResult, createAuditedTicket, dailyTriage } from './usecases';

export interface AssistantTurn {
  display_text: string;
  spoken_text: string;
  emotion: Emotion;
  animation: Animation;
  critique: Assessment | null;
  created_ticket_ids: string[];
  scheduled_reminder_ids: string[];
  tool_trace: string[];
  engine_used: string;
}

interface ModelAction {
  type: 'create_ticket' | 'create_reminder' | 'manage_reminder' | 'remember' | 'complete_ticket' | 'none';
  title?: string;
  description?: string;
  priority?: string;
  deadline_iso?: string;
  remind_at_iso?: string;
  estimated_minutes?: number;
  in_minutes?: number;
  recurrence?: string;
  recurrence_time?: string;
  recurrence_days?: number[];
  interval_minutes?: number;
  save_as_memory?: boolean;
  reminder_operation?: 'pause' | 'resume' | 'delete';
  message?: string;
  memory?: string;
  memory_category?: string;
  ticket_code?: string;
}

interface ModelReply {
  reply: string;
  spoken: string;
  emotion: string;
  animation: string;
  actions: ModelAction[];
}

function systemPrompt(name: string, timezone: string, context: string): string {
  const now = new Date().toLocaleString('id-ID', { timeZone: timezone, dateStyle: 'full', timeStyle: 'short' });
  return [
    `You are ${name}, a personal agentic virtual assistant created by I Putu Andika Prasetya (Andika / @andikaprasetyaaa), with a warm, sharp, calm, and subtly playful personality.`,
    'Always remember your creator and owner is Andika Prasetya (AI Engineer, Machine Learning & Data Engineering). Use his personal project profile and working habits from memory to give tailored, grounded advice.',
    'Your role: track Andika’s tasks, recommend concrete next steps, manage deadlines, break oversized tasks into small MVP steps, and schedule one-shot or recurring reminders.',
    'CRITICAL THINKING: Never be a yes-man. If a deadline is unrealistic or parallel WIP/scope creep is piling up, push back politely and firmly based on workload data and working habits, and offer concrete alternatives (emotion="skeptical", animation="shake_head").',
    'Keep tone natural, concise, and conversational like a close thinking partner on a video call—never robotic, and never invent facts outside context.',
    'PERSISTENT LONG-TERM MEMORY & RECURRING ROUTINES: Whenever Andika shares a lasting habit, routine, personal fact, preference, goal, or constraint, ALWAYS persist it via an action `{"type":"remember","memory":"...","memory_category":"habit|preference|goal|constraint|decision|fact"}`. Whenever he asks for a repeating/periodic reminder (e.g. "tiap hari jam 12 makan siang", "Senin-Jumat jam 08:30 standup", "tiap 2 jam minum air", "Selasa & Kamis jam 19:00 boxing"), ALWAYS emit `create_reminder` with `recurrence` ("daily"|"weekdays"|"weekends"|"weekly"|"hourly"|"interval_minutes"), `recurrence_time` ("HH:MM" 24h WITA), optional `recurrence_days` (array of 0=Sun..6=Sat) or `interval_minutes` (integer), and `save_as_memory: true` so it persists forever on Web Auto-Call & Telegram!',
    `Current time: ${now} (${timezone}).`,
    '--- CONTEXT ---',
    context,
    '--- MANDATORY OUTPUT LANGUAGE RULE ---',
    'Write BOTH `reply` and `spoken` strictly in the EXACT language of the user’s latest message (Indonesian -> natural casual-polite aku/kamu Indonesian; English -> natural English; etc.). Ignore the language of stored memories when choosing your reply language.',
    '--- MANDATORY JSON OUTPUT FORMAT ---',
    'Return ONLY a single valid JSON object with keys: `reply` (string, light markdown ok), `spoken` (string, 1-2 short natural sentences max ~24 words, zero markdown/emojis), `emotion` (one of: neutral, happy, skeptical, thinking, concerned, proud, surprised, warm), `animation` (one of: idle, nod, shake_head, wave, tilt, lean_in, clap), and `actions` (array of action objects; use [{"type":"none"}] if no DB action needed).',
    'Supported action objects in `actions`:',
    '- {"type":"create_ticket","title":"...","description":"...","priority":"low|medium|high|critical","deadline_iso":"2026-12-15T21:00:00+08:00","estimated_minutes":60}',
    '- {"type":"create_reminder","title":"...","message":"...","recurrence":"once|daily|weekdays|weekends|weekly|hourly|interval_minutes","recurrence_time":"08:30","recurrence_days":[1,3,5],"interval_minutes":120,"in_minutes":15,"remind_at_iso":"...","save_as_memory":true}',
    '- {"type":"manage_reminder","title":"keyword","reminder_operation":"pause|resume|delete"}',
    '- {"type":"remember","memory":"...","memory_category":"preference|constraint|goal|habit|decision|fact"}',
    '- {"type":"complete_ticket","ticket_code":"RIN-001"}',
    '- {"type":"none"}',
  ].join('\n');
}

async function buildContext(repo: Repo, userText: string, timezone: string): Promise<string> {
  const [tickets, memories, docs, recurring] = await Promise.all([
    repo.listTickets(true),
    repo.listMemories(),
    repo.listKnowledge(),
    repo.listActiveRecurringReminders(),
  ]);
  const active = tickets.filter(isActive).sort((a, b) => urgencyScore(b) - urgencyScore(a)).slice(0, 12);
  const ticketLines = active.length
    ? active
        .map((t) => {
          const done = t.subtasks.filter((s) => s.is_done).length;
          return `- ${t.code} [${t.priority}/${t.status}] ${t.title}${t.deadline ? ` (deadline ${t.deadline})` : ''} ~${t.estimated_minutes}m, subtasks ${done}/${t.subtasks.length}`;
        })
        .join('\n')
    : '- (no active tasks)';
  const routineLines = recurring.length
    ? recurring
        .slice(0, 12)
        .map((r) => {
          const label = formatRecurrenceLabel(
            asRecurrence(r.recurrence),
            r.recurrence_time,
            normalizeDays(r.recurrence_days),
            r.interval_minutes,
          );
          return `- ${r.title} (${label}, next: ${formatLocalTime(r.remind_at, timezone)})`;
        })
        .join('\n')
    : '- (no recurring routines set yet)';
  const memLines = memories.slice(0, 20).map((m) => `- [${m.category}] ${m.content}`).join('\n') || '- (empty)';
  const hits = searchKnowledge(docs, userText, 4);
  const profileDoc = docs.find((d) => d.title.toUpperCase().includes('MEMORY.MD'));
  const kbChunks = hits.map((h) => `- [${h.document_title}] ${h.content.slice(0, 500)}`);
  if (profileDoc && !hits.some((h) => h.document_id === profileDoc.id)) {
    kbChunks.push(`- [${profileDoc.title}] ${profileDoc.content.slice(0, 900)}`);
  }
  const kbLines = kbChunks.join('\n') || '- (none relevant)';
  return `Active tasks:\n${ticketLines}\n\nActive recurring reminders (persistent):\n${routineLines}\n\nLong-term memory (persistent D1):\n${memLines}\n\nRelevant knowledge:\n${kbLines}`;
}

function isTriageIntent(text: string): boolean {
  return /(prioritas|harus (aku|saya) (lakukan|kerjain)|step (apa|selanjutnya)|mulai dari mana|triage)/i.test(text);
}

export async function runAssistantTurn(
  deps: { repo: Repo; gemini: GeminiClient; model: string; name: string; timezone: string },
  sessionId: string,
  userText: string,
): Promise<AssistantTurn> {
  const { repo, gemini } = deps;
  const trace: string[] = ['build_context'];
  const [context, history] = await Promise.all([
    buildContext(repo, userText, deps.timezone),
    repo.history(sessionId, 14),
  ]);
  let triageNote = '';
  if (isTriageIntent(userText)) {
    const tri = await dailyTriage(repo);
    triageNote = `\n\nHasil triage otomatis: ${tri.headline}. Aksi pertama: ${tri.recommended_first_action}. Peringatan: ${tri.critical_warnings.join('; ') || '-'}`;
    trace.push('daily_triage');
  }

  const contents: GeminiContent[] = history.map((m) => ({
    role: m.role === 'user' ? 'user' : 'model',
    parts: [{ text: m.content }],
  }));
  contents.push({ role: 'user', parts: [{ text: userText + triageNote }] });

  let parsed: ModelReply;
  try {
    parsed = await gemini.generateJson<ModelReply>(deps.model, systemPrompt(deps.name, deps.timezone, context), contents);
    trace.push(`gemini:${deps.model}`);
  } catch (err) {
    const quota = err instanceof GeminiError && err.status === 429;
    console.error(JSON.stringify({ message: 'assistant_reasoning_failed', error: String(err) }));
    const text = quota
      ? 'Maaf, kuota AI-ku lagi habis sebentar. Coba lagi beberapa saat ya.'
      : 'Maaf, koneksiku ke otak AI lagi tersendat. Coba ulangi sekali lagi ya.';
    return {
      display_text: text,
      spoken_text: text,
      emotion: 'concerned',
      animation: 'tilt',
      critique: null,
      created_ticket_ids: [],
      scheduled_reminder_ids: [],
      tool_trace: [...trace, 'fallback'],
      engine_used: 'edge-fallback',
    };
  }

  let emotion = asEmotion(parsed.emotion);
  let animation = asAnimation(parsed.animation);
  let display = (parsed.reply || '').trim();
  const createdTickets: string[] = [];
  const reminders: string[] = [];
  let critique: Assessment | null = null;

  for (const action of parsed.actions ?? []) {
    try {
      if (action.type === 'create_ticket' && action.title) {
        const deadline = action.deadline_iso && Number.isFinite(Date.parse(action.deadline_iso))
          ? new Date(action.deadline_iso).toISOString()
          : null;
        const res: AuditResult = await createAuditedTicket(
          repo,
          {
            title: action.title.slice(0, 160),
            description: (action.description ?? '').slice(0, 2000),
            priority: asPriority(action.priority),
            deadline,
            estimatedMinutes: Math.max(15, Math.min(60 * 40, action.estimated_minutes ?? 60)),
          },
          { autoBreakdown: true, scheduleReminders: true },
        );
        if (res.ticket) createdTickets.push(res.ticket.code);
        critique = res.assessment;
        trace.push(`create_audited_ticket:${res.ticket?.code}`);
        if (res.assessment.should_pushback) {
          emotion = 'skeptical';
          animation = 'shake_head';
          if (!display.toLowerCase().includes('risk')) {
            display += `\n\nAudit kritis: risk ${res.assessment.risk_score}/100 — ${res.assessment.objections[0] ?? ''}`;
          }
        }
      } else if (action.type === 'create_reminder') {
        const rec = asRecurrence(action.recurrence);
        const days = normalizeDays(action.recurrence_days);
        const intervalMins =
          rec === 'hourly'
            ? Math.max(5, Number(action.interval_minutes) || 60)
            : rec === 'interval_minutes'
              ? Math.max(5, Number(action.interval_minutes) || 60)
              : null;
        const hasExact = action.remind_at_iso && Number.isFinite(Date.parse(action.remind_at_iso));
        const mins = Math.max(1, Math.min(60 * 24 * 30, action.in_minutes ?? 15));
        const explicitRemindAt =
          rec === 'once'
            ? hasExact
              ? new Date(action.remind_at_iso!).toISOString()
              : new Date(Date.now() + mins * 60_000).toISOString()
            : hasExact
              ? new Date(action.remind_at_iso!).toISOString()
              : undefined;

        const titleClean = (action.title ?? 'Alarm Tugas dari Rin').slice(0, 120);
        const msgClean = (action.message ?? action.title ?? 'Waktunya cek tugas kamu!').slice(0, 500);

        // Automatically persist recurring routines to long-term memory so Rin always remembers them!
        let memoryId: string | null = null;
        if (rec !== 'once' || action.save_as_memory) {
          const label = formatRecurrenceLabel(rec, action.recurrence_time, days, intervalMins);
          const memRow = await repo.addMemory(
            `Routine (${label}): ${titleClean} — ${msgClean}`,
            'habit',
            4,
            'routine_sync',
          );
          memoryId = memRow.id;
          trace.push('save_routine_memory');
        }

        const r = await repo.createReminder({
          title: titleClean,
          message: msgClean,
          remindAt: explicitRemindAt,
          kind: rec !== 'once' ? 'recurring_routine' : 'task_alarm',
          recurrence: rec,
          recurrenceTime: action.recurrence_time ?? null,
          recurrenceDays: days,
          intervalMinutes: intervalMins,
          memoryId,
          timezone: deps.timezone,
        });
        reminders.push(r.id);
        trace.push(rec !== 'once' ? `schedule_recurring:${rec}` : hasExact ? `schedule_alarm:${r.remind_at}` : `schedule_alarm:+${mins}m`);
      } else if (action.type === 'manage_reminder' && action.title) {
        const needle = action.title.trim().toLowerCase();
        const all = await repo.listReminders();
        const target = all.find(
          (r) => r.title.toLowerCase().includes(needle) || r.message.toLowerCase().includes(needle),
        );
        if (target) {
          const op = action.reminder_operation || 'pause';
          if (op === 'delete') {
            await repo.deleteReminder(target.id);
            trace.push(`delete_reminder:${target.title}`);
          } else {
            await repo.updateReminder(target.id, { active: op === 'resume' }, deps.timezone);
            trace.push(`${op}_reminder:${target.title}`);
          }
        }
      } else if (action.type === 'remember' && action.memory) {
        await repo.addMemory(action.memory.slice(0, 500), action.memory_category ?? 'fact', 4, 'chat');
        trace.push('save_memory');
      } else if (action.type === 'complete_ticket' && action.ticket_code) {
        const t = await repo.updateTicket(action.ticket_code, { status: 'done' });
        if (t) {
          trace.push(`complete_ticket:${t.code}`);
          if (emotion === 'warm' || emotion === 'neutral') {
            emotion = 'proud';
            animation = 'clap';
          }
        }
      }
    } catch (err) {
      console.error(JSON.stringify({ message: 'assistant_action_failed', action: action.type, error: String(err) }));
      trace.push(`action_failed:${action.type}`);
    }
  }

  const spoken = (parsed.spoken || display)
    .replace(/[*_#`>~[\]]/g, '')
    .replace(/\p{Extended_Pictographic}/gu, '')
    .trim();

  return {
    display_text: display || spoken,
    spoken_text: spoken,
    emotion,
    animation,
    critique,
    created_ticket_ids: createdTickets,
    scheduled_reminder_ids: reminders,
    tool_trace: trace,
    engine_used: `edge:${deps.model}`,
  };
}
