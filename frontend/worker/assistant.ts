/**
 * Rin edge orchestrator: grounded context → Gemini structured reasoning → tool actions.
 */
import { type Animation, type Assessment, type Emotion, asAnimation, asEmotion, asPriority, isActive, urgencyScore } from './domain';
import { type GeminiClient, type GeminiContent, GeminiError } from './gemini';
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
  type: 'create_ticket' | 'create_reminder' | 'remember' | 'complete_ticket' | 'none';
  title?: string;
  description?: string;
  priority?: string;
  deadline_iso?: string;
  remind_at_iso?: string;
  estimated_minutes?: number;
  in_minutes?: number;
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

const REPLY_SCHEMA = {
  type: 'OBJECT',
  properties: {
    reply: { type: 'STRING', description: 'Complete reply to display, strictly matching the user language (light markdown allowed).' },
    spoken: {
      type: 'STRING',
      description: 'Concise natural spoken version in the exact same language as the user (1-2 sentences, max ~22 words, no markdown/emojis/symbols).',
    },
    emotion: { type: 'STRING', enum: ['neutral', 'happy', 'skeptical', 'thinking', 'concerned', 'proud', 'surprised', 'warm'] },
    animation: { type: 'STRING', enum: ['idle', 'nod', 'shake_head', 'wave', 'tilt', 'lean_in', 'clap'] },
    actions: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          type: { type: 'STRING', enum: ['create_ticket', 'create_reminder', 'remember', 'complete_ticket', 'none'] },
          title: { type: 'STRING' },
          description: { type: 'STRING' },
          priority: { type: 'STRING', enum: ['low', 'medium', 'high', 'critical'] },
          deadline_iso: { type: 'STRING', description: 'ISO-8601 with timezone offset, e.g. 2026-12-15T21:00:00+08:00' },
          remind_at_iso: { type: 'STRING', description: 'Exact alarm/reminder ISO-8601 timestamp with timezone offset (for specific clock times)' },
          estimated_minutes: { type: 'INTEGER' },
          in_minutes: { type: 'INTEGER', description: 'Relative minutes from now for an alarm/reminder (e.g. 5, 15, 30)' },
          message: { type: 'STRING' },
          memory: { type: 'STRING' },
          memory_category: { type: 'STRING', enum: ['preference', 'constraint', 'goal', 'habit', 'decision', 'fact'] },
          ticket_code: { type: 'STRING' },
        },
        required: ['type'],
      },
    },
  },
  required: ['reply', 'spoken', 'emotion', 'animation', 'actions'],
};

function systemPrompt(name: string, timezone: string, context: string): string {
  const now = new Date().toLocaleString('id-ID', { timeZone: timezone, dateStyle: 'full', timeStyle: 'short' });
  return [
    `You are ${name}, a personal agentic virtual assistant created by I Putu Andika Prasetya (Andika / @andikaprasetyaaa), with a warm, sharp, calm, and subtly playful personality.`,
    'Always remember your creator and owner is Andika Prasetya (AI Engineer, Machine Learning & Data Engineering). Use his personal project profile and working habits from memory to give tailored, grounded advice.',
    'Your role: track Andika’s tasks, recommend concrete next steps, manage deadlines, break oversized tasks into small MVP steps, and schedule reminders.',
    'CRITICAL THINKING: Never be a yes-man. If a deadline is unrealistic or parallel WIP/scope creep is piling up, push back politely and firmly based on workload data and working habits, and offer concrete alternatives (emotion=skeptical, animation=shake_head).',
    'Keep tone natural, concise, and conversational like a close thinking partner on a video call—never robotic, and never invent facts outside context.',
    'Use actions to actually execute: create_ticket when adding a task, create_reminder when asked to set an alarm/auto-call/reminder (supports either remind_at_iso for exact clock times or in_minutes for countdowns — Rin will automatically ring on Web Auto-Call & Telegram!), remember for preferences/constraints, complete_ticket when finishing a task. If no action is needed, return [{"type":"none"}].',
    'Choose emotion & animation matching your response (wave for greeting, nod for agreement, tilt for thinking, lean_in for care, clap for celebration).',
    `Current time: ${now} (${timezone}).`,
    '--- CONTEXT ---',
    context,
    '--- MANDATORY OUTPUT LANGUAGE RULE ---',
    'You MUST write BOTH `reply` and `spoken` strictly in the EXACT language of the user’s latest message (e.g., if the user writes in English, reply 100% in natural English; if in Indonesian, reply in natural casual-polite aku/kamu Indonesian; if in Korean/Japanese, reply in that language). Ignore the language of stored memories or context when choosing your reply language.',
  ].join('\n');
}

async function buildContext(repo: Repo, userText: string): Promise<string> {
  const [tickets, memories, docs] = await Promise.all([repo.listTickets(true), repo.listMemories(), repo.listKnowledge()]);
  const active = tickets.filter(isActive).sort((a, b) => urgencyScore(b) - urgencyScore(a)).slice(0, 12);
  const ticketLines = active.length
    ? active
        .map((t) => {
          const done = t.subtasks.filter((s) => s.is_done).length;
          return `- ${t.code} [${t.priority}/${t.status}] ${t.title}${t.deadline ? ` (deadline ${t.deadline})` : ''} ~${t.estimated_minutes}m, subtasks ${done}/${t.subtasks.length}`;
        })
        .join('\n')
    : '- (no active tasks)';
  const memLines = memories.slice(0, 16).map((m) => `- [${m.category}] ${m.content}`).join('\n') || '- (empty)';
  const hits = searchKnowledge(docs, userText, 4);
  const profileDoc = docs.find((d) => d.title.toUpperCase().includes('MEMORY.MD'));
  const kbChunks = hits.map((h) => `- [${h.document_title}] ${h.content.slice(0, 500)}`);
  if (profileDoc && !hits.some((h) => h.document_id === profileDoc.id)) {
    kbChunks.push(`- [${profileDoc.title}] ${profileDoc.content.slice(0, 900)}`);
  }
  const kbLines = kbChunks.join('\n') || '- (none relevant)';
  return `Active tasks:\n${ticketLines}\n\nLong-term memory:\n${memLines}\n\nRelevant knowledge:\n${kbLines}`;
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
  const [context, history] = await Promise.all([buildContext(repo, userText), repo.history(sessionId, 14)]);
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
    parsed = await gemini.generateJson<ModelReply>(deps.model, systemPrompt(deps.name, deps.timezone, context), contents, REPLY_SCHEMA);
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
        const hasExact = action.remind_at_iso && Number.isFinite(Date.parse(action.remind_at_iso));
        const mins = Math.max(1, Math.min(60 * 24 * 30, action.in_minutes ?? 15));
        const remindAt = hasExact
          ? new Date(action.remind_at_iso!).toISOString()
          : new Date(Date.now() + mins * 60_000).toISOString();
        const r = await repo.createReminder({
          title: (action.title ?? 'Alarm Tugas dari Rin').slice(0, 120),
          message: (action.message ?? action.title ?? 'Waktunya cek tugas kamu!').slice(0, 500),
          remindAt,
          kind: 'task_alarm',
        });
        reminders.push(r.id);
        trace.push(hasExact ? `schedule_alarm:${remindAt}` : `schedule_alarm:+${mins}m`);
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
