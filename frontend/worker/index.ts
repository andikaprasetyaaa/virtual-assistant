/**
 * RIN Cloudflare Worker — Full-Stack Edge API, Real-Time WebSocket Call Server,
 * Natural Haerin-Tuned Indonesian Voice Engine, D1 Persistence, and SPA Asset Server.
 */
import { assistantDeps, brainOrder, runAssistantTurn } from './assistant';
import { optional } from './context';
import { asPriority, safeJsonArray, ticketDto } from './domain';
import { searchProviders } from './research';
import { asRecurrence, formatRecurrenceLabel, normalizeDays } from './recurrence';
import {
  GeminiClient,
  VOICE_OPTIONS,
  bytesToBase64,
  haerinVoiceStyle,
  resolveVoice,
} from './gemini';
import { type ReminderRow, Repo, searchKnowledge } from './repo';
import {
  auditExistingTicket,
  createAuditedTicket,
  dailyTriage,
  reminderEvent,
  scanBreakdownNudges,
  scanTaskDeadlineAlarms,
} from './usecases';
import {
  type TelegramUpdate,
  handleTelegramUpdate,
  sendTelegramAlarm,
  sendDueBrief,
  verifyTelegramSecret,
} from './telegram';
import { handleLiveVoiceWebSocket } from './live';
import { NoteGraph, knowledgeNoteInput, memoryNoteInput, mirrorNote, unmirrorNote } from './notes';
import { HEADS } from './heads';
import { REFLECTION_CRON, runReflection, summariseStretches } from './reflection';
import {
  MEMORY_EMBED_MODEL,
  clearOwnerCookie,
  isOwnerRequest,
  isValidOwnerKey,
  memoryConfigured,
  ownerCookie,
  searchMemory,
} from './memory';
import { Neo4jEdgeClient, ONTOLOGY_SCHEMA } from './neo4j';
import { MAX_MESSAGE_CHARS, ownerChats, sessionFor, telegramReady } from './sessions';
import { WORKBENCH_PATH, handleWorkbench } from './workbench';

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Rin-Key',
};

/** Every third minute the cron also summarises long conversations. */
const STRETCH_EVERY_MINUTES = 3;

/**
 * What answers without the owner key: status, talking and the voice. Everything else is Andika's: his
 * tasks, alarms, memories, knowledge, the graph, his projects and ADLC runs. A new route is locked
 * until it is listed here.
 */
const OPEN_ROUTES: ReadonlyArray<[method: string, path: RegExp]> = [
  ['GET', /^\/api\/v1\/(health|skills|memory\/status|voice\/voices)$/],
  ['GET', /^\/api\/v1\/chat\/[^/]+\/history$/],
  ['POST', /^\/api\/v1\/(chat|access\/unlock|access\/lock|voice\/synthesize|voice\/transcribe)$/],
];

const isOpenRoute = (method: string, path: string): boolean => OPEN_ROUTES.some(([m, re]) => m === method && re.test(path));

const BUILTIN_SKILLS = [
  {
    name: 'developer_head',
    category: 'heads',
    description: 'Kepala developer: bantu ngoding dengan konteks project Andika (dokumen, keputusan, peta kode di AuraDB).',
    enabled: true,
  },
  {
    name: 'adlc_head',
    category: 'heads',
    description: 'Kepala ADLC: brief, riset, spec, desain, build, review, test, rilis dan retro, dengan pemeriksa kedua dan gerbang G1–G5 yang cuma Andika bisa buka.',
    enabled: true,
  },
  {
    name: 'conversation_thread',
    category: 'memory',
    description: 'Ingat percakapan panjang: ringkasan bertahap, sambungan antar perangkat, dan pencarian lewat makna sampai pesan aslinya.',
    enabled: true,
  },
  {
    name: 'ticketing_critical_audit',
    category: 'planning',
    description: 'Evaluasi risiko deadline, bentrok beban kerja, dan penolakan kritis (devil’s advocate).',
    enabled: true,
  },
  {
    name: 'atomic_task_breakdown',
    category: 'planning',
    description: 'Memecah tugas besar/abstrak menjadi 3–5 langkah fokus 25–45 menit.',
    enabled: true,
  },
  {
    name: 'proactive_reminders',
    category: 'automation',
    description: 'Pengingat fokus & checkpoint deadline otomatis ke Web & Telegram.',
    enabled: true,
  },
  {
    name: 'morning_brief',
    category: 'automation',
    description: 'Kabar pagi di Telegram: tugas, alarm, gerbang ADLC yang menunggu, dan yang dipelajari kemarin (/brief 07:00).',
    enabled: true,
  },
  {
    name: 'long_term_memory',
    category: 'memory',
    description: 'Menyimpan preferensi kerja, batasan, dan keputusan penting di Cloudflare D1.',
    enabled: true,
  },
  {
    name: 'knowledge_rag',
    category: 'knowledge',
    description: 'Pencarian konteks dokumen SOP, OKR, dan catatan sistem pribadi.',
    enabled: true,
  },
  {
    name: 'haerin_neural_voice',
    category: 'voice',
    description: 'Suara neural Bahasa Indonesia lembut berlogat & bernada Haerin via Gemini 3.8 Audio.',
    enabled: true,
  },
  {
    name: 'web_research',
    category: 'knowledge',
    description: 'Web search info terbaru & baca link (Gemini → DeepSeek → Tavily → Wikipedia), jawaban disertai sumber.',
    enabled: true,
  },
];

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...CORS_HEADERS },
  });
}

async function readJson<T = Record<string, unknown>>(req: Request): Promise<T> {
  try {
    return (await req.json()) as T;
  } catch {
    return {} as T;
  }
}

function reminderDto(r: ReminderRow) {
  const rec = asRecurrence(r.recurrence);
  const days = normalizeDays(r.recurrence_days);
  return {
    ...r,
    channel_targets: safeJsonArray(r.channel_targets),
    recurrence: rec,
    recurrence_days: days,
    recurrence_label: formatRecurrenceLabel(rec, r.recurrence_time, days, r.interval_minutes),
    active: r.active === 1,
  };
}

function getGemini(env: Env): GeminiClient | null {
  const key = env.GOOGLE_API_KEY?.trim();
  return key ? new GeminiClient(key) : null;
}

async function synthesizeReplyAudio(
  env: Env,
  text: string,
  emotion: string,
  voiceOverride?: string | null,
): Promise<{ audio_base64: string; audio_mime_type: string; tts_provider: string } | null> {
  const gemini = getGemini(env);
  const cleaned = text.trim();
  if (!gemini || !cleaned) return null;
  const voice = resolveVoice(voiceOverride, env.TTS_DEFAULT_VOICE || 'Leda');
  try {
    const wav = await gemini.synthesize(
      env.TTS_MODEL || 'gemini-3.8-flash-lite-tts',
      cleaned.slice(0, 700),
      voice,
      haerinVoiceStyle(emotion),
    );
    return {
      audio_base64: bytesToBase64(wav),
      audio_mime_type: 'audio/wav',
      tts_provider: `${env.TTS_MODEL || 'gemini-3.8-flash-lite-tts'}:${voice}`,
    };
  } catch (err) {
    console.error(
      JSON.stringify({
        message: 'tts_synthesis_failed',
        voice,
        error: err instanceof Error ? err.message : String(err),
      }),
    );
    return null;
  }
}

async function handleApi(request: Request, env: Env, url: URL, ctx: ExecutionContext): Promise<Response> {
  const path = url.pathname;
  const method = request.method;

  // 0) 24/7 Telegram BotFather Webhook (returns 200 immediately; processes async in waitUntil)
  if (path === '/api/v1/telegram/webhook' && method === 'POST') {
    if (!verifyTelegramSecret(request, env)) {
      return json({ error: 'Unauthorized webhook' }, 401);
    }
    const update = await readJson<TelegramUpdate>(request);
    ctx.waitUntil(
      handleTelegramUpdate(update, env, url.origin).catch((err) => {
        console.error(JSON.stringify({ message: 'telegram_webhook_error', error: String(err) }));
      }),
    );
    return json({ ok: true });
  }

  const owner = await isOwnerRequest(request, env);
  if (!owner && !isOpenRoute(method, path)) return json({ error: 'Owner key required' }, 401);

  const repo = new Repo(env.DB);
  const chatModel = env.CHAT_MODEL || 'gemini-3.1-flash-lite';
  const ttsModel = env.TTS_MODEL || 'gemini-3.8-flash-lite-tts';
  const defaultVoice = env.TTS_DEFAULT_VOICE || 'Leda';
  const assistantName = env.ASSISTANT_NAME || 'Rin';
  const timezone = env.ASSISTANT_TIMEZONE || 'Asia/Jakarta';
  const telegramConfigured = Boolean(env.TELEGRAM_BOT_TOKEN?.trim());

  // 1) Health
  if (path === '/api/v1/health' && method === 'GET') {
    const deps = assistantDeps(env, repo);
    const brains = brainOrder(deps);
    return json({
      status: 'ok',
      assistant_name: assistantName,
      language: 'id',
      strictness: 'balanced',
      agents: {
        framework: 'Cloudflare Edge + Gemini/DeepSeek Orchestrator',
        mode: brains.length > 0 ? 'live-edge' : 'offline-no-key',
        model: chatModel,
        brain_order: brains,
        deepseek_model: deps.deepseek?.model ?? null,
        web_search_providers: searchProviders(deps.research),
        root_agent: 'rin_edge_orchestrator',
        sub_agents: Object.keys(HEADS),
        memory_service: 'Cloudflare D1 SQLite',
      },
      voice: {
        tts_provider: ttsModel,
        default_voice: defaultVoice,
        stt_provider: 'gemini_audio',
      },
      scheduler_running: true,
      telegram: {
        configured: telegramConfigured,
        running: telegramConfigured,
        allowed_chat_ids_count: ownerChats(env).length,
        webapp_url: url.origin,
        voice_replies: true,
      },
      active_ws_calls: 1,
    });
  }

  // 2) Chat & History
  if (path === '/api/v1/chat' && method === 'POST') {
    const body = await readJson<{
      session_id?: string;
      message?: string;
      voice_enabled?: boolean;
      voice_override?: string | null;
      head?: string | null;
    }>(request);
    const requested = (body.session_id || 'default').slice(0, 80);
    const message = (body.message || '').trim();
    if (!message) return json({ error: 'message is required' }, 400);
    if (message.length > MAX_MESSAGE_CHARS[owner ? 'owner' : 'guest']) return json({ error: 'message is too long' }, 413);
    const sessionId = sessionFor(requested, owner);
    const deps = assistantDeps(env, repo, { owner, later: (work) => ctx.waitUntil(work) });
    if (brainOrder(deps).length === 0) {
      return json({ error: 'No AI key configured: set the GOOGLE_API_KEY or DEEPSEEK_API_KEY secret' }, 503);
    }

    // Owner sessions are the ones nightly reflection learns from.
    if (owner) await repo.markOwnerSession(sessionId);
    await repo.addMessage(sessionId, 'user', message);
    const turn = await runAssistantTurn(deps, sessionId, message, { head: body.head });
    await repo.addMessage(sessionId, 'assistant', turn.display_text, turn.emotion, turn.animation);

    const audio = body.voice_enabled
      ? await synthesizeReplyAudio(env, turn.spoken_text, turn.emotion, body.voice_override)
      : null;

    return json({
      session_id: requested,
      ...turn,
      cues: [{ emotion: turn.emotion, animation: turn.animation, position_ratio: 0, intensity: 1 }],
      audio_base64: audio?.audio_base64 ?? null,
      audio_mime_type: audio?.audio_mime_type ?? null,
      tts_provider: audio?.tts_provider ?? ttsModel,
    });
  }

  const histMatch = /^\/api\/v1\/chat\/([^/]+)\/history$/.exec(path);
  if (histMatch && method === 'GET') {
    const rows = await repo.history(sessionFor(decodeURIComponent(histMatch[1]), owner), 60);
    return json(
      rows.map((r) => ({
        id: r.id,
        role: r.role,
        content: r.content,
        emotion: r.emotion,
        animation: r.animation,
        created_at: r.created_at,
      })),
    );
  }

  // 3) Tickets + Audit + Subtasks + Triage
  if (path === '/api/v1/tickets' && method === 'GET') {
    const activeOnly = url.searchParams.get('active_only') === 'true';
    const list = await repo.listTickets(activeOnly);
    return json(list.map(ticketDto));
  }

  if (path === '/api/v1/tickets' && method === 'POST') {
    const body = await readJson<{
      title?: string;
      description?: string;
      priority?: string;
      deadline?: string | null;
      estimated_minutes?: number;
      auto_breakdown?: boolean;
    }>(request);
    const title = (body.title || '').trim();
    if (!title) return json({ error: 'title is required' }, 400);
    const deadline =
      body.deadline && Number.isFinite(Date.parse(body.deadline))
        ? new Date(body.deadline).toISOString()
        : null;
    const res = await createAuditedTicket(
      repo,
      {
        title: title.slice(0, 160),
        description: (body.description || '').slice(0, 2000),
        priority: asPriority(body.priority),
        deadline,
        estimatedMinutes: Math.max(15, Math.min(2400, Number(body.estimated_minutes) || 60)),
      },
      { autoBreakdown: body.auto_breakdown !== false, scheduleReminders: true },
    );
    return json({ ...res, ticket: res.ticket ? ticketDto(res.ticket) : null }, 201);
  }

  const auditMatch = /^\/api\/v1\/tickets\/([^/]+)\/audit$/.exec(path);
  if (auditMatch && method === 'POST') {
    const ref = decodeURIComponent(auditMatch[1]);
    const schedule = url.searchParams.get('schedule_reminders') !== 'false';
    const res = await auditExistingTicket(repo, ref, schedule);
    if (!res) return json({ error: 'Ticket not found' }, 404);
    return json({ ...res, ticket: res.ticket ? ticketDto(res.ticket) : null });
  }

  const ticketMatch = /^\/api\/v1\/tickets\/([^/]+)$/.exec(path);
  if (ticketMatch) {
    const ref = decodeURIComponent(ticketMatch[1]);
    if (method === 'PATCH') {
      const patch = await readJson(request);
      const updated = await repo.updateTicket(ref, patch);
      if (!updated) return json({ error: 'Ticket not found' }, 404);
      return json(ticketDto(updated));
    }
    if (method === 'DELETE') {
      const ok = await repo.deleteTicket(ref);
      return json({ deleted: ok }, ok ? 200 : 404);
    }
  }

  const subMatch = /^\/api\/v1\/subtasks\/([^/]+)$/.exec(path);
  if (subMatch && method === 'PATCH') {
    const body = await readJson<{ is_done?: boolean }>(request);
    const updated = await repo.toggleSubtask(decodeURIComponent(subMatch[1]), Boolean(body.is_done));
    if (!updated) return json({ error: 'Subtask not found' }, 404);
    return json(updated);
  }

  if (path === '/api/v1/triage' && method === 'GET') {
    return json(await dailyTriage(repo));
  }

  // 4) Reminders & Persistent Recurring Routines
  if (path === '/api/v1/reminders' && method === 'GET') {
    const rows = await repo.listReminders();
    return json(rows.map(reminderDto));
  }

  if (path === '/api/v1/reminders' && method === 'POST') {
    const body = await readJson<{
      title?: string;
      message?: string;
      in_minutes?: number;
      remind_at?: string;
      kind?: string;
      ticket_id?: string | null;
      recurrence?: string;
      recurrence_time?: string | null;
      recurrence_days?: number[];
      interval_minutes?: number | null;
      save_as_memory?: boolean;
    }>(request);
    const title = (body.title || '').trim();
    if (!title) return json({ error: 'title is required' }, 400);
    const rec = asRecurrence(body.recurrence);
    const days = normalizeDays(body.recurrence_days);
    const hasRemindAt = body.remind_at && Number.isFinite(Date.parse(body.remind_at));
    const inMins = body.in_minutes !== undefined ? Math.max(0, Number(body.in_minutes)) : 20;
    const explicitRemindAt =
      rec === 'once'
        ? hasRemindAt
          ? new Date(body.remind_at!).toISOString()
          : new Date(Date.now() + inMins * 60_000).toISOString()
        : hasRemindAt
          ? new Date(body.remind_at!).toISOString()
          : undefined;

    const msgClean = (body.message || title).slice(0, 500);
    let memoryId: string | null = null;
    if (body.save_as_memory || rec !== 'once') {
      const label = formatRecurrenceLabel(rec, body.recurrence_time, days, body.interval_minutes);
      const mem = await repo.addMemory(
        `Routine (${label}): ${title.slice(0, 120)} — ${msgClean}`,
        'habit',
        4,
        'web_routine',
      );
      memoryId = mem.id;
    }

    const row = await repo.createReminder({
      title: title.slice(0, 120),
      message: msgClean,
      remindAt: explicitRemindAt,
      kind: body.kind || (rec !== 'once' ? 'recurring_routine' : 'task_alarm'),
      ticketId: body.ticket_id ?? null,
      recurrence: rec,
      recurrenceTime: body.recurrence_time ?? null,
      recurrenceDays: days,
      intervalMinutes: body.interval_minutes ?? null,
      memoryId,
      timezone,
    });
    return json(reminderDto(row), 201);
  }

  if (path === '/api/v1/reminders/scan-breakdowns' && method === 'POST') {
    await repo.advanceStaleRecurringReminders(timezone).catch(() => {});
    const [deadlines, breakdowns] = await Promise.all([
      scanTaskDeadlineAlarms(repo),
      scanBreakdownNudges(repo),
    ]);
    return json({ ...breakdowns, deadline_alarms_created: deadlines.alarms_created });
  }

  // Real-time Auto-Call & Task Alarm check endpoint (polled by Web app & triggered on tab wake)
  if (path === '/api/v1/alarms/check' && method === 'POST') {
    await repo.advanceStaleRecurringReminders(timezone).catch(() => {});
    await scanTaskDeadlineAlarms(repo).catch(() => {});
    await scanBreakdownNudges(repo).catch(() => {});
    const due = await repo.claimDueReminders('web', 5, timezone);
    return json({
      alarms: due.map(reminderEvent),
      checked_at: new Date().toISOString(),
    });
  }

  // One-click real Auto-Call / Alarm Test (Web + optional live Telegram dispatch!)
  if (path === '/api/v1/alarms/test' && method === 'POST') {
    const body = await readJson<{
      title?: string;
      message?: string;
      send_telegram?: boolean;
      ticket_id?: string | null;
    }>(request);
    const row = await repo.createReminder({
      title: (body.title || 'Test Auto-Call Rin').slice(0, 120),
      message: (
        body.message ||
        'Hai Andika! Ini simulasi panggilan alarm tugas dari Rin — semua sistem alarm Web & Telegram berjalan lancar.'
      ).slice(0, 500),
      remindAt: new Date().toISOString(),
      kind: 'task_alarm',
      ticketId: body.ticket_id ?? null,
      channelTargets: body.send_telegram ? ['telegram'] : [],
      timezone,
    });
    let telegramSent = 0;
    if (body.send_telegram) {
      telegramSent = await sendTelegramAlarm(env, url.origin, row);
      await repo.completeReminder(row.id, timezone);
    }
    return json({
      alarm: reminderEvent(row),
      telegram_sent: telegramSent,
    });
  }

  const singleRemMatch = /^\/api\/v1\/reminders\/([^/]+)$/.exec(path);
  if (singleRemMatch) {
    const remId = decodeURIComponent(singleRemMatch[1]);
    if (method === 'GET') {
      const row = await repo.getReminder(remId);
      if (!row) return json({ error: 'Reminder not found' }, 404);
      return json({ ...reminderDto(row), event: reminderEvent(row) });
    }
    if (method === 'PATCH') {
      const patch = await readJson<{
        title?: string;
        message?: string;
        active?: boolean;
        recurrence?: string;
        recurrence_time?: string | null;
        recurrence_days?: number[];
        interval_minutes?: number | null;
        remind_at?: string;
      }>(request);
      const updated = await repo.updateReminder(remId, patch, timezone);
      if (!updated) return json({ error: 'Reminder not found' }, 404);
      return json(reminderDto(updated));
    }
    if (method === 'DELETE') {
      const deleted = await repo.deleteReminder(remId);
      return json({ deleted }, deleted ? 200 : 404);
    }
  }

  const snoozeMatch = /^\/api\/v1\/reminders\/([^/]+)\/snooze$/.exec(path);
  if (snoozeMatch && method === 'POST') {
    const mins = Math.max(1, Number(url.searchParams.get('minutes')) || 30);
    const row = await repo.snoozeReminder(decodeURIComponent(snoozeMatch[1]), mins);
    if (!row) return json({ error: 'Reminder not found' }, 404);
    return json(reminderDto(row));
  }

  const completeMatch = /^\/api\/v1\/reminders\/([^/]+)\/complete$/.exec(path);
  if (completeMatch && method === 'POST') {
    const res = await repo.completeReminder(decodeURIComponent(completeMatch[1]), timezone);
    return json({
      status: res.rolledOver ? 'scheduled_next' : 'completed',
      rolled_over: res.rolledOver,
      next_remind_at: res.nextRemindAt,
      reminder: res.reminder ? reminderDto(res.reminder) : null,
    });
  }

  // 5) Memories
  if (path === '/api/v1/memories' && method === 'GET') {
    const q = url.searchParams.get('query') || undefined;
    const rows = await repo.listMemories(q);
    return json(
      rows.map((m) => ({
        ...m,
        user_id: 'default',
        tags: safeJsonArray(m.tags),
      })),
    );
  }

  if (path === '/api/v1/memories' && method === 'POST') {
    const body = await readJson<{ content?: string; category?: string; importance?: number }>(request);
    const content = (body.content || '').trim();
    if (!content) return json({ error: 'content is required' }, 400);
    const row = await repo.addMemory(content.slice(0, 600), body.category || 'fact', Number(body.importance) || 3, 'web');
    await mirrorNote(NoteGraph.fromEnv(env), memoryNoteInput(row));
    return json({ ...row, user_id: 'default', tags: safeJsonArray(row.tags) }, 201);
  }

  const memMatch = /^\/api\/v1\/memories\/([^/]+)$/.exec(path);
  if (memMatch) {
    const memId = decodeURIComponent(memMatch[1]);
    if (method === 'PATCH') {
      const patch = await readJson<{ content?: string; category?: string; importance?: number }>(request);
      const updated = await repo.updateMemory(memId, patch);
      if (!updated) return json({ error: 'Memory not found' }, 404);
      await mirrorNote(NoteGraph.fromEnv(env), memoryNoteInput(updated));
      return json({ ...updated, user_id: 'default', tags: safeJsonArray(updated.tags) });
    }
    if (method === 'DELETE') {
      const deleted = await repo.deleteMemory(memId);
      // The archive copy goes with it, so AuraDB never keeps a note D1 lost.
      if (deleted) await unmirrorNote(NoteGraph.fromEnv(env), 'memory', memId);
      return json({ deleted }, deleted ? 200 : 404);
    }
  }

  // 6) Knowledge RAG
  if (path === '/api/v1/knowledge' && method === 'GET') {
    const rows = await repo.listKnowledge();
    return json(
      rows.map((d) => ({
        id: d.id,
        title: d.title,
        source_path: 'cloudflare-d1',
        tags: safeJsonArray(d.tags),
        chunk_count: Math.max(1, d.content.split(/\n{2,}/).filter((c) => c.trim()).length),
        preview: d.content.slice(0, 220),
        updated_at: d.updated_at,
      })),
    );
  }

  if (path === '/api/v1/knowledge' && method === 'POST') {
    const body = await readJson<{ title?: string; content?: string; tags?: string[] }>(request);
    const title = (body.title || '').trim();
    const content = (body.content || '').trim();
    if (!title || !content) return json({ error: 'title and content are required' }, 400);
    const row = await repo.addKnowledge(title.slice(0, 160), content.slice(0, 40_000), body.tags || []);
    const archived = await mirrorNote(NoteGraph.fromEnv(env), knowledgeNoteInput(row));
    return json(
      {
        id: row.id,
        title: row.title,
        source_path: 'cloudflare-d1',
        tags: safeJsonArray(row.tags),
        chunk_count: Math.max(1, row.content.split(/\n{2,}/).filter((c) => c.trim()).length),
        preview: row.content.slice(0, 220),
        updated_at: row.updated_at,
        in_archive: Boolean(archived),
      },
      201,
    );
  }

  if (path === '/api/v1/knowledge/search' && method === 'GET') {
    const q = (url.searchParams.get('q') || '').trim();
    const docs = await repo.listKnowledge();
    return json(searchKnowledge(docs, q, 5));
  }

  const kbMatch = /^\/api\/v1\/knowledge\/([^/]+)$/.exec(path);
  if (kbMatch && method === 'DELETE') {
    const docId = decodeURIComponent(kbMatch[1]);
    const deleted = await repo.deleteKnowledge(docId);
    if (deleted) await unmirrorNote(NoteGraph.fromEnv(env), 'knowledge', docId);
    return json({ deleted }, deleted ? 200 : 404);
  }

  // 6.3) Heads, projects and ADLC runs
  if (WORKBENCH_PATH.test(path)) return handleWorkbench(request, env, url, repo, ctx);

  // 6.4) Owner access + semantic memory of past AI chats (AuraDB chunks, Workers AI bge-m3)
  if (path === '/api/v1/access/unlock' && method === 'POST') {
    const body = await readJson<{ key?: string }>(request);
    if (!(await isValidOwnerKey(env, body.key))) {
      return json({ unlocked: false, error: env.RIN_ACCESS_KEY ? 'Kunci akses salah.' : 'RIN_ACCESS_KEY belum diset di Worker.' }, 401);
    }
    return new Response(JSON.stringify({ unlocked: true }), {
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Set-Cookie': ownerCookie(String(body.key).trim(), url.protocol === 'https:'),
        'Cache-Control': 'no-store',
      },
    });
  }

  if (path === '/api/v1/access/lock' && method === 'POST') {
    return new Response(JSON.stringify({ unlocked: false }), {
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Set-Cookie': clearOwnerCookie(url.protocol === 'https:'),
        'Cache-Control': 'no-store',
      },
    });
  }

  if (path === '/api/v1/memory/status' && method === 'GET') {
    // Strangers only learn whether the archive is set up: the counts cost several graph queries.
    const neo4j = owner ? Neo4jEdgeClient.fromEnv(env) : null;
    const stats = neo4j ? await neo4j.getStatus() : null;
    return json({
      configured: memoryConfigured(env),
      unlocked: owner,
      embed_model: MEMORY_EMBED_MODEL,
      connected: stats?.connected ?? false,
      chunk_count: stats?.chunk_count ?? 0,
      embedded_conversation_count: stats?.embedded_conversation_count ?? 0,
      sources: stats?.sources ?? {},
      last_reflection: owner ? await repo.lastReflectionRun() : null,
    });
  }

  // Self-learning on demand: the same reflection the nightly cron runs.
  if (path === '/api/v1/memory/reflect' && method === 'POST') {
    const run = await runReflection(env, { trigger: 'manual', quietMinutes: 0 });
    return json(run);
  }

  if (path === '/api/v1/memory/search' && method === 'GET') {
    const q = (url.searchParams.get('q') || '').trim().slice(0, 500);
    if (!q) return json({ error: 'q is required' }, 400);
    const limit = Math.max(1, Math.min(20, Number(url.searchParams.get('limit')) || 8));
    const started = Date.now();
    const hits = await searchMemory(env, q, { sourceAi: url.searchParams.get('source_ai'), limit });
    return json({ query: q, embed_model: MEMORY_EMBED_MODEL, took_ms: Date.now() - started, hits });
  }

  // 6.5) Neo4j AuraDB Cross-AI Knowledge Graph (HTTP Query API v2 + Ontology)
  if (path === '/api/v1/graph/ontology' && method === 'GET') {
    return json(ONTOLOGY_SCHEMA);
  }

  if (path === '/api/v1/graph/status' && method === 'GET') {
    const neo4j = Neo4jEdgeClient.fromEnv(env);
    if (!neo4j) {
      return json({
        connected: false,
        backend: 'disabled',
        entity_count: 0,
        relation_count: 0,
        conversation_count: 0,
        multi_ai_entity_count: 0,
        sources: {},
        entity_types: {},
      });
    }
    return json(await neo4j.getStatus());
  }

  if (path === '/api/v1/graph/subgraph' && method === 'GET') {
    const neo4j = Neo4jEdgeClient.fromEnv(env);
    if (!neo4j) {
      return json({
        nodes: [],
        edges: [],
        stats: {
          connected: false,
          backend: 'disabled',
          entity_count: 0,
          relation_count: 0,
          conversation_count: 0,
          multi_ai_entity_count: 0,
          sources: {},
          entity_types: {},
        },
        ontology: ONTOLOGY_SCHEMA,
      });
    }
    const sourceAi = url.searchParams.get('source_ai');
    const entityType = url.searchParams.get('entity_type');
    const limit = Math.max(1, Math.min(250, Number(url.searchParams.get('limit')) || 120));
    const [subgraph, stats] = await Promise.all([
      neo4j.getSubgraph({ sourceAi, entityType, limit }),
      neo4j.getStatus(),
    ]);
    return json({
      ...subgraph,
      stats,
      ontology: ONTOLOGY_SCHEMA,
    });
  }

  if (path === '/api/v1/graph/search' && method === 'GET') {
    const q = (url.searchParams.get('q') || '').trim();
    if (!q) return json([]);
    const neo4j = Neo4jEdgeClient.fromEnv(env);
    if (!neo4j) return json([]);
    const sourceAi = url.searchParams.get('source_ai');
    const limit = Math.max(1, Math.min(30, Number(url.searchParams.get('limit')) || 10));
    return json(await neo4j.search(q, { sourceAi, limit }));
  }

  const graphEntityMatch = /^\/api\/v1\/graph\/entity\/([^/]+)$/.exec(path);
  if (graphEntityMatch && method === 'GET') {
    const neo4j = Neo4jEdgeClient.fromEnv(env);
    if (!neo4j) {
      return json({ found: false, entity: null, neighbors: [], edges: [], conversations: [] });
    }
    const limit = Math.max(1, Math.min(100, Number(url.searchParams.get('limit')) || 40));
    return json(await neo4j.getEntity(decodeURIComponent(graphEntityMatch[1]), limit));
  }

  // 7) Skills & Connectors
  if (path === '/api/v1/skills' && method === 'GET') {
    return json({
      skills: BUILTIN_SKILLS,
      connectors: [
        {
          name: 'telegram_botfather',
          description: 'Kirim reminder proaktif & buka Web App Live2D langsung dari Telegram.',
          configured: telegramConfigured,
        },
        {
          name: 'cloudflare_d1_storage',
          description: 'Penyimpanan persisten tiket, subtask, memori & knowledge di edge APAC.',
          configured: true,
        },
        {
          name: 'gemini_3_8_haerin_voice',
          description: 'Mesin suara neural Bahasa Indonesia bernada & berlogat lembut ala Haerin.',
          configured: Boolean(env.GOOGLE_API_KEY?.trim()),
        },
        {
          name: 'deepseek_flash_brain',
          description: `Otak cadangan (${env.DEEPSEEK_MODEL?.trim() || 'deepseek-flash'}) saat Gemini gagal, dan otak belajar-sendiri tiap malam.`,
          configured: Boolean(env.DEEPSEEK_API_KEY?.trim()),
        },
        {
          name: 'tavily_web_search',
          description: 'Provider web search tambahan (opsional, 1.000 kredit gratis/bulan).',
          configured: Boolean(env.TAVILY_API_KEY?.trim()),
        },
      ],
    });
  }

  // 8) Voice Catalog, Synthesis (Haerin Indonesian Neural WAV), & Transcription
  if (path === '/api/v1/voice/voices' && method === 'GET') {
    return json({
      active_provider: ttsModel,
      default_voice: defaultVoice,
      curated_voices: VOICE_OPTIONS.map((v) => ({
        id: v.id,
        label: v.label,
        provider: ttsModel,
        language: 'id',
      })),
    });
  }

  if (path === '/api/v1/voice/synthesize' && method === 'POST') {
    const body = await readJson<{
      text?: string;
      emotion?: string;
      voice_override?: string | null;
    }>(request);
    const text = (body.text || '').trim();
    if (!text) return json({ error: 'text is required' }, 400);
    const gemini = getGemini(env);
    if (!gemini) return json({ error: 'GOOGLE_API_KEY secret is not configured' }, 503);

    const voice = resolveVoice(body.voice_override, defaultVoice);
    const emotion = body.emotion || 'warm';
    try {
      const wav = await gemini.synthesize(ttsModel, text.slice(0, 700), voice, haerinVoiceStyle(emotion));
      return new Response(wav, {
        status: 200,
        headers: {
          'Content-Type': 'audio/wav',
          'Cache-Control': 'no-store',
          'X-Rin-Voice': voice,
          ...CORS_HEADERS,
        },
      });
    } catch (err) {
      console.error(
        JSON.stringify({
          message: 'voice_synthesize_error',
          voice,
          error: err instanceof Error ? err.message : String(err),
        }),
      );
      return json({ error: 'Gagal mensintesis suara Haerin. Coba ulangi sebentar lagi.' }, 502);
    }
  }

  if (path === '/api/v1/voice/transcribe' && method === 'POST') {
    const body = await readJson<{
      audio_base64?: string;
      pcm_base64?: string;
      sample_rate?: number;
      mime_type?: string;
    }>(request);
    const gemini = getGemini(env);
    if (!gemini) return json({ error: 'GOOGLE_API_KEY secret is not configured' }, 503);
    let transcript = '';
    if (body.audio_base64) {
      transcript = await gemini.transcribeAudio(chatModel, body.audio_base64, body.mime_type || 'audio/webm');
    } else if (body.pcm_base64) {
      transcript = await gemini.transcribePcm(chatModel, body.pcm_base64, Number(body.sample_rate) || 16000);
    } else {
      return json({ error: 'audio_base64 or pcm_base64 is required' }, 400);
    }
    const cleaned = /^silence$/i.test(transcript.trim()) ? '' : transcript.trim();
    return json({ text: cleaned });
  }

  return json({ error: 'Not Found' }, 404);
}

function handleCallWebSocket(request: Request, env: Env, requestedSession: string, ctx: ExecutionContext): Response {
  if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
    return new Response('Expected WebSocket upgrade', { status: 426 });
  }

  const pair = new WebSocketPair();
  const [client, server] = Object.values(pair);
  server.accept();

  const repo = new Repo(env.DB);
  const ownerCheck = isOwnerRequest(request, env).catch(() => false);
  const target = ownerCheck.then((owner) => sessionFor(requestedSession, owner));
  const chatModel = env.CHAT_MODEL || 'gemini-3.1-flash-lite';
  const ttsModel = env.TTS_MODEL || 'gemini-3.8-flash-lite-tts';
  const assistantName = env.ASSISTANT_NAME || 'Rin';
  const timezone = env.ASSISTANT_TIMEZONE || 'Asia/Jakarta';

  const send = (payload: Record<string, unknown>) => {
    try {
      server.send(JSON.stringify(payload));
    } catch {
      // Socket closed
    }
  };

  send({
    type: 'ready',
    session_id: requestedSession,
    assistant_name: assistantName,
    tts_provider: ttsModel,
  });

  // Advance stale recurring routines, scan deadline alarms & deliver any due web alarms. They are
  // his: a guest's socket neither shows nor claims them, and the cron makes them every minute anyway.
  const sendDue = async () => {
    if (!(await ownerCheck)) return;
    await repo.advanceStaleRecurringReminders(timezone).catch(() => {});
    await scanTaskDeadlineAlarms(repo).catch(() => {});
    for (const r of await repo.claimDueReminders('web', 3, timezone).catch(() => [])) send(reminderEvent(r));
  };
  ctx.waitUntil(sendDue());

  let activeGeneration = 0;

  const processUserTurn = async (userText: string, head: unknown) => {
    const gen = ++activeGeneration;
    const owner = await ownerCheck;
    if (userText.length > MAX_MESSAGE_CHARS[owner ? 'owner' : 'guest']) {
      send({ type: 'error', message: 'Pesannya kepanjangan. Potong jadi beberapa bagian ya.' });
      return;
    }
    const deps = assistantDeps(env, repo, { owner, later: (work) => ctx.waitUntil(work) });
    if (brainOrder(deps).length === 0) {
      send({ type: 'error', message: 'Belum ada API key AI (GOOGLE_API_KEY / DEEPSEEK_API_KEY) di Cloudflare Worker.' });
      return;
    }

    send({ type: 'assistant_thinking', emotion: 'thinking', animation: 'tilt' });
    try {
      const sessionId = await target;
      if (owner) await repo.markOwnerSession(sessionId);
      await repo.addMessage(sessionId, 'user', userText);

      const turn = await runAssistantTurn(deps, sessionId, userText, { head: typeof head === 'string' ? head : null });
      if (gen !== activeGeneration) return; // Interrupted by barge-in

      await repo.addMessage(sessionId, 'assistant', turn.display_text, turn.emotion, turn.animation);

      // Send reply immediately (~1.2s) without blocking WS or exceeding Cloudflare's 1 MiB WS frame cap;
      // client streams Haerin WAV directly via POST /api/v1/voice/synthesize!
      send({
        type: 'assistant_reply',
        session_id: requestedSession,
        ...turn,
        cues: [{ emotion: turn.emotion, animation: turn.animation, position_ratio: 0, intensity: 1 }],
        audio_base64: null,
        audio_mime_type: null,
        tts_provider: ttsModel,
      });
    } catch (err) {
      console.error(JSON.stringify({ message: 'ws_turn_error', error: String(err) }));
      if (gen === activeGeneration) {
        send({ type: 'error', message: 'Koneksi ke Rin sempat tersendat — coba kirim ulang ya.' });
      }
    }
  };

  server.addEventListener('message', (ev) => {
    void (async () => {
      try {
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(String(ev.data)) as Record<string, unknown>;
        } catch {
          return;
        }
        const type = msg.type;
        if (type === 'ping') {
          send({ type: 'pong' });
          await sendDue();
          return;
        }
        if (type === 'interrupt') {
          activeGeneration += 1;
          send({ type: 'interrupted' });
          return;
        }
        if (type === 'user_text') {
          const text = String(msg.text || '').trim();
          if (!text) return;
          await processUserTurn(text, msg.head);
          return;
        }
        if (type === 'user_pcm_audio' || type === 'user_audio') {
          const gemini = getGemini(env);
          if (!gemini) {
            send({ type: 'error', message: 'GOOGLE_API_KEY belum terpasang di Cloudflare Worker.' });
            return;
          }
          send({ type: 'assistant_thinking', emotion: 'thinking', animation: 'lean_in' });
          try {
            const transcript =
              type === 'user_pcm_audio'
                ? await gemini.transcribePcm(
                    chatModel,
                    String(msg.pcm_base64 || ''),
                    Number(msg.sample_rate) || 16000,
                  )
                : await gemini.transcribeAudio(
                    chatModel,
                    String(msg.audio_base64 || ''),
                    String(msg.mime_type || 'audio/webm'),
                  );
            if (!transcript || /^silence$/i.test(transcript)) {
              send({
                type: 'transcription_empty',
                message: 'Suaramu belum terdengar jelas — coba bicara sedikit lebih dekat ya.',
              });
              return;
            }
            send({ type: 'user_transcript', text: transcript });
            await processUserTurn(transcript, msg.head);
          } catch (err) {
            console.error(JSON.stringify({ message: 'ws_stt_error', error: String(err) }));
            send({ type: 'error', message: 'Gagal mengenali suara. Coba ucapkan lagi ya.' });
          }
        }
      } catch (err) {
        console.error(JSON.stringify({ message: 'ws_message_unhandled', error: String(err) }));
        send({ type: 'error', message: 'Terjadi gangguan sementara — coba kirim lagi ya.' });
      }
    })();
  });

  return new Response(null, { status: 101, webSocket: client });
}

async function dispatchTelegramReminders(env: Env): Promise<void> {
  if (!telegramReady(env)) return;

  const origin = env.WEBAPP_ORIGIN || 'https://rin-virtual-assistant.roronoaandikaprasetya.workers.dev';
  const timezone = env.ASSISTANT_TIMEZONE || 'Asia/Makassar';
  const repo = new Repo(env.DB);
  const due = await repo.claimDueReminders('telegram', 10, timezone);
  for (const r of due) {
    await sendTelegramAlarm(env, origin, r);
  }
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === 'OPTIONS' && url.pathname.startsWith('/api/')) {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const liveMatch = /^\/ws\/live\/([^/]+)$/.exec(url.pathname);
    if (liveMatch) {
      return handleLiveVoiceWebSocket(request, env, decodeURIComponent(liveMatch[1]), url, ctx);
    }

    const wsMatch = /^\/ws\/call\/([^/]+)$/.exec(url.pathname);
    if (wsMatch) {
      return handleCallWebSocket(request, env, decodeURIComponent(wsMatch[1]), ctx);
    }

    if (url.pathname.startsWith('/api/')) {
      try {
        return await handleApi(request, env, url, ctx);
      } catch (err) {
        console.error(
          JSON.stringify({
            message: 'api_unhandled_error',
            method: request.method,
            path: url.pathname,
            error: err instanceof Error ? err.message : String(err),
          }),
        );
        return json({ error: 'Internal Server Error' }, 500);
      }
    }

    return env.ASSETS.fetch(request);
  },

  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    if (controller.cron === REFLECTION_CRON) {
      ctx.waitUntil(runReflection(env, { trigger: 'cron' }).then(() => undefined));
      return;
    }
    const now = new Date(controller.scheduledTime);
    if (now.getUTCMinutes() % STRETCH_EVERY_MINUTES === 0) ctx.waitUntil(summariseStretches(env));
    ctx.waitUntil(optional(sendDueBrief(env, now), false, 'morning brief'));
    ctx.waitUntil(
      (async () => {
        const timezone = env.ASSISTANT_TIMEZONE || 'Asia/Makassar';
        const repo = new Repo(env.DB);
        await repo.advanceStaleRecurringReminders(timezone);
        await scanTaskDeadlineAlarms(repo);
        await scanBreakdownNudges(repo);
        await dispatchTelegramReminders(env);
      })(),
    );
  },
} satisfies ExportedHandler<Env>;
