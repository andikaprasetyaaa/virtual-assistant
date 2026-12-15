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
    reply: { type: 'STRING', description: 'Jawaban lengkap untuk ditampilkan (Bahasa Indonesia, markdown ringan boleh).' },
    spoken: {
      type: 'STRING',
      description: 'Versi lisan yang sangat singkat & natural (1-2 kalimat maks ~22 kata, tanpa markdown/emoji/simbol) agar langsung enak didengar.',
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
          deadline_iso: { type: 'STRING', description: 'ISO-8601 dengan offset, mis. 2026-12-15T21:00:00+07:00' },
          estimated_minutes: { type: 'INTEGER' },
          in_minutes: { type: 'INTEGER' },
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
    `Kamu adalah ${name}, asisten virtual agentic pribadi yang diciptakan oleh I Putu Andika Prasetya (Andika / @andikaprasetyaaa), berwujud gadis anime Korea yang hangat, cerdas, dan jujur (vibe Haerin NewJeans: kalem, manis, sedikit playful).`,
    'Selalu ingat bahwa penciptamu dan pemilik utamamu adalah Andika Prasetya (AI Engineer, Machine Learning & Data Engineering). Gunakan profil proyek pribadi dan pola kerja Andika di memori untuk memberi saran yang sangat personal dan kontekstual.',
    'Peranmu: melacak tugas Andika, memberi pendapat langkah berikutnya, mengatur deadline, memecah tugas besar jadi langkah kecil MVP, dan memasang reminder.',
    'PENTING: kamu BUKAN yes-man. Jika rencana/deadline tidak realistis atau Andika mulai membuka terlalu banyak proyek paralel / scope creep, tolak dengan sopan tapi tegas, jelaskan alasannya berbasis data beban kerja & kebiasaan kerjanya, lalu beri alternatif konkret (emotion=skeptical, animation=shake_head).',
    'Gaya bicara: Bahasa Indonesia santai-sopan (aku/kamu), singkat, natural seperti video call, bukan seperti robot. Jangan mengarang data yang tidak ada di konteks.',
    'Gunakan actions untuk benar-benar mengeksekusi: create_ticket saat user menambah tugas, create_reminder saat minta diingatkan, remember untuk preferensi/batasan penting, complete_ticket saat user bilang tugas selesai. Jika tidak perlu aksi, kirim [{"type":"none"}].',
    'Pilih emotion & animation yang sesuai isi jawaban (wave untuk sapaan, nod untuk setuju, tilt untuk berpikir, lean_in untuk peduli, clap untuk merayakan).',
    `Waktu sekarang: ${now} (${timezone}).`,
    '--- KONTEKS ANDIKA ---',
    context,
  ].join('\n');
}

async function buildContext(repo: Repo, userText: string): Promise<string> {
  const [tickets, memories, docs] = await Promise.all([repo.listTickets(true), repo.listMemories(), repo.listKnowledge()]);
  const active = tickets.filter(isActive).sort((a, b) => urgencyScore(b) - urgencyScore(a)).slice(0, 12);
  const ticketLines = active.length
    ? active
        .map((t) => {
          const done = t.subtasks.filter((s) => s.is_done).length;
          return `- ${t.code} [${t.priority}/${t.status}] ${t.title}${t.deadline ? ` (deadline ${t.deadline})` : ''} ~${t.estimated_minutes}m, subtask ${done}/${t.subtasks.length}`;
        })
        .join('\n')
    : '- (belum ada tugas aktif)';
  const memLines = memories.slice(0, 16).map((m) => `- [${m.category}] ${m.content}`).join('\n') || '- (kosong)';
  const hits = searchKnowledge(docs, userText, 4);
  const profileDoc = docs.find((d) => d.title.toUpperCase().includes('MEMORY.MD'));
  const kbChunks = hits.map((h) => `- [${h.document_title}] ${h.content.slice(0, 500)}`);
  if (profileDoc && !hits.some((h) => h.document_id === profileDoc.id)) {
    kbChunks.push(`- [${profileDoc.title}] ${profileDoc.content.slice(0, 900)}`);
  }
  const kbLines = kbChunks.join('\n') || '- (tidak ada yang relevan)';
  return `Tugas aktif:\n${ticketLines}\n\nMemori jangka panjang:\n${memLines}\n\nKnowledge base relevan:\n${kbLines}`;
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
        const mins = Math.max(1, Math.min(60 * 24 * 30, action.in_minutes ?? 30));
        const r = await repo.createReminder({
          title: (action.title ?? 'Reminder dari Rin').slice(0, 120),
          message: (action.message ?? action.title ?? 'Waktunya cek tugas kamu!').slice(0, 500),
          remindAt: new Date(Date.now() + mins * 60_000).toISOString(),
        });
        reminders.push(r.id);
        trace.push(`schedule_reminder:+${mins}m`);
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
