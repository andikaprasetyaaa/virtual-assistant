/**
 * 24/7 Cloudflare Worker Telegram BotFather Webhook Handler.
 * Supports text chat, voice notes (STT -> Rin AI -> Haerin WAV voice reply),
 * slash commands (/start, /call, /tasks, /triage, /brief, /reminders, /memory; /asisten, /dev, /adlc,
 * /auto and /project pick the head and project, see focus.ts),
 * shared D1 state with the Web Live2D App, and inline Telegram Mini App button.
 */
import { Adlc, PHASES, asGate, phaseOf } from './adlc';
import { type AssistantTurn, assistantDeps, brainOrder, runAssistantTurn } from './assistant';
import { briefStatus, briefText, claimBrief, parseBriefTime, setBrief } from './brief';
import { optional } from './context';
import { isActive, urgencyScore } from './domain';
import { GeminiClient, bytesToBase64, haerinVoiceStyle, resolveVoice } from './gemini';
import {
  type RecurrenceKind,
  asRecurrence,
  formatLocalTime,
  formatRecurrenceLabel,
  normalizeDays,
  parseClockHHMM,
} from './recurrence';
import { NoteGraph } from './notes';
import { type ReminderRow, Repo } from './repo';
import { ownerChats, telegramReady } from './sessions';
import { dailyTriage } from './usecases';

interface TelegramUser {
  id: number;
  first_name?: string;
  username?: string;
}

interface TelegramChat {
  id: number;
  type: string;
}

interface TelegramVoice {
  file_id: string;
  mime_type?: string;
  duration?: number;
}

interface TelegramMessage {
  message_id: number;
  from?: TelegramUser;
  chat: TelegramChat;
  text?: string;
  caption?: string;
  voice?: TelegramVoice;
  audio?: TelegramVoice;
}

interface TelegramCallbackQuery {
  id: string;
  from?: TelegramUser;
  message?: TelegramMessage;
  data?: string;
}

export interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  callback_query?: TelegramCallbackQuery;
}

function timingSafeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  if (ab.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ab.length; i++) diff |= ab[i] ^ bb[i];
  return diff === 0;
}

/** A chat id decides who is Andika, so an update only counts with the secret Telegram got from us. */
export function verifyTelegramSecret(request: Request, env: Env): boolean {
  const expected = env.TELEGRAM_WEBHOOK_SECRET?.trim();
  if (!expected) return false;
  const got = request.headers.get('X-Telegram-Bot-Api-Secret-Token') ?? '';
  return timingSafeEqual(got, expected);
}

async function tgApi(token: string, method: string, payload: Record<string, unknown>): Promise<void> {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    // No previews: Telegram would open every link in a reply at once, also one that carries data.
    body: JSON.stringify(method === 'sendMessage' ? { link_preview_options: { is_disabled: true }, ...payload } : payload),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    console.error(JSON.stringify({ message: 'telegram_api_error', method, status: res.status, body: body.slice(0, 240) }));
  }
}

/** Telegram refuses messages over 4,096 characters. */
const MESSAGE_CHARS = 3_900;

/** Splits a long reply on paragraph, line or word breaks. */
export function splitMessage(text: string, max = MESSAGE_CHARS): string[] {
  const parts: string[] = [];
  let rest = text.trim();
  while (rest.length > max) {
    const head = rest.slice(0, max);
    const cut = [head.lastIndexOf('\n\n'), head.lastIndexOf('\n'), head.lastIndexOf(' ')].find((i) => i > max / 2) ?? max;
    parts.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  if (rest) parts.push(rest);
  return parts;
}

async function tgSendDocument(token: string, chatId: number, filename: string, content: string, caption: string): Promise<void> {
  const form = new FormData();
  form.append('chat_id', String(chatId));
  form.append('caption', caption.slice(0, 950));
  form.append('document', new Blob([content], { type: 'text/markdown' }), filename);
  const res = await fetch(`https://api.telegram.org/bot${token}/sendDocument`, { method: 'POST', body: form });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    console.error(JSON.stringify({ message: 'telegram_send_document_error', status: res.status, body: body.slice(0, 240) }));
  }
}

/** One tap opens the gate that waits, instead of typing "setuju G1". */
function gateReplyMarkup(turn: AssistantTurn) {
  const gate = turn.head === 'adlc' ? turn.adlc?.waiting_gate : null;
  if (!gate || !turn.adlc) return undefined;
  const label = gate === 'G5' ? `🚀 Setujui rilis ke produksi (${gate})` : `✅ Setujui ${gate}`;
  return { inline_keyboard: [[{ text: label, callback_data: `adlc_ok:${turn.adlc.code}:${gate}:${turn.adlc.waiting_version ?? 0}` }]] };
}

async function tgSendAudioWav(
  token: string,
  chatId: number,
  wavBytes: Uint8Array,
  caption: string,
): Promise<void> {
  const form = new FormData();
  form.append('chat_id', String(chatId));
  form.append('title', 'Rin Voice Reply');
  form.append('performer', 'Rin');
  if (caption) form.append('caption', caption.slice(0, 950));
  form.append('audio', new Blob([wavBytes], { type: 'audio/wav' }), 'rin_voice.wav');
  const res = await fetch(`https://api.telegram.org/bot${token}/sendAudio`, {
    method: 'POST',
    body: form,
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    console.error(JSON.stringify({ message: 'telegram_send_audio_error', status: res.status, body: body.slice(0, 240) }));
  }
}

async function tgDownloadFile(token: string, fileId: string): Promise<{ base64: string; mimeType: string } | null> {
  const metaRes = await fetch(`https://api.telegram.org/bot${token}/getFile?file_id=${encodeURIComponent(fileId)}`);
  if (!metaRes.ok) return null;
  const meta = (await metaRes.json()) as { ok: boolean; result?: { file_path?: string } };
  const filePath = meta.result?.file_path;
  if (!meta.ok || !filePath) return null;

  const fileRes = await fetch(`https://api.telegram.org/file/bot${token}/${filePath}`);
  if (!fileRes.ok) return null;
  const buf = new Uint8Array(await fileRes.arrayBuffer());
  const mime = filePath.endsWith('.ogg') || filePath.endsWith('.oga')
    ? 'audio/ogg'
    : filePath.endsWith('.mp3')
      ? 'audio/mpeg'
      : filePath.endsWith('.m4a')
        ? 'audio/mp4'
        : filePath.endsWith('.wav')
          ? 'audio/wav'
          : 'audio/ogg';
  return { base64: bytesToBase64(buf), mimeType: mime };
}

function webAppReplyMarkup(origin: string) {
  return {
    inline_keyboard: [
      [
        {
          text: 'Buka Video Call Rin',
          web_app: { url: origin },
        },
      ],
    ],
  };
}

/**
 * Before a message that is not part of the conversation (an alarm, a list): an "oke" to it must not
 * open the ADLC gate Rin asked about before it.
 */
async function stopWaitingForYes(repo: Repo, chatId: number | string): Promise<void> {
  await optional(repo.forgetAskedGate(`tg-${chatId}`), undefined, 'session_state');
}

/**
 * Dispatches an interactive Task / Auto-Call Alarm to Telegram with:
 * 1) One-tap "Angkat Call Rin" Mini App button (?autocall=1&alarm_id=...)
 * 2) Live Snooze 10m & Selesai callback buttons
 * 3) Short natural Haerin voice note alarm (non-blocking graceful fallback)
 */
export async function sendTelegramAlarm(
  env: Env,
  origin: string,
  r: ReminderRow,
): Promise<number> {
  const token = env.TELEGRAM_BOT_TOKEN?.trim();
  const chatIds = ownerChats(env);
  if (!token || chatIds.length === 0) return 0;

  const callUrl = `${origin.replace(/\/$/, '')}/?autocall=1&alarm_id=${encodeURIComponent(r.id)}`;
  const rec = asRecurrence(r.recurrence);
  const recLabel =
    rec !== 'once'
      ? formatRecurrenceLabel(rec, r.recurrence_time, normalizeDays(r.recurrence_days), r.interval_minutes)
      : '';
  const isUrgent =
    r.kind === 'deadline_due' ||
    r.kind === 'deadline_soon' ||
    r.kind === 'task_alarm' ||
    r.kind === 'recurring_routine';
  const header = isUrgent ? `📞 PANGGILAN ALARM RIN\n${r.title}` : `🔔 ${r.title}`;
  const routineTag = recLabel ? `\n🔁 Jadwal Rutin: ${recLabel}` : '';
  const text = `${header}${routineTag}\n\n${r.message}\n\nKetuk tombol di bawah untuk langsung angkat panggilan suara bersama Rin.`;

  const replyMarkup = {
    inline_keyboard: [
      [
        {
          text: '📞 Angkat Call Rin',
          web_app: { url: callUrl },
        },
      ],
      [
        { text: '⏰ Snooze 10m', callback_data: `alarm_snooze:${r.id}:10` },
        { text: '✅ Selesai', callback_data: `alarm_done:${r.id}` },
      ],
      ...(rec !== 'once'
        ? [[{ text: '⏸ Pause Rutin Ini', callback_data: `alarm_pause:${r.id}` }]]
        : []),
    ],
  };

  // Pre-synthesize one short Haerin voice alarm audio (best-effort)
  let wavBytes: Uint8Array | null = null;
  const apiKey = env.GOOGLE_API_KEY?.trim();
  if (apiKey) {
    try {
      const gemini = new GeminiClient(apiKey);
      const spokenLine = `Halo Andika! ${r.title}. ${r.message}`.slice(0, 260);
      wavBytes = await gemini.synthesize(
        env.TTS_MODEL || 'gemini-3.8-flash-tts',
        spokenLine,
        resolveVoice(env.TTS_DEFAULT_VOICE, 'Leda'),
        haerinVoiceStyle(isUrgent ? 'concerned' : 'warm'),
      );
    } catch (err) {
      console.error(JSON.stringify({ message: 'telegram_alarm_voice_skipped', error: String(err) }));
    }
  }

  let delivered = 0;
  const repo = new Repo(env.DB);
  for (const chatId of chatIds) {
    try {
      await stopWaitingForYes(repo, chatId);
      await tgApi(token, 'sendMessage', {
        chat_id: chatId,
        text,
        reply_markup: replyMarkup,
      });
      delivered += 1;
      if (wavBytes) {
        await tgSendAudioWav(token, Number(chatId), wavBytes, '');
      }
    } catch (err) {
      console.error(JSON.stringify({ message: 'telegram_alarm_send_failed', chatId, error: String(err) }));
    }
  }
  return delivered;
}

/** Sends the morning brief when its time has come (brief.ts). Called every minute. */
export async function sendDueBrief(env: Env, now: Date): Promise<boolean> {
  if (!telegramReady(env)) return false;
  const repo = new Repo(env.DB);
  const timezone = env.ASSISTANT_TIMEZONE || 'Asia/Makassar';
  if (!(await claimBrief(repo, timezone, now))) return false;
  const text = `${await briefText(repo, timezone, now)}\n\n${await briefStatus(repo)}`;
  for (const chatId of ownerChats(env)) await sendBrief(env, repo, chatId, text);
  return true;
}

async function sendBrief(env: Env, repo: Repo, chatId: number | string, text: string): Promise<void> {
  await stopWaitingForYes(repo, chatId);
  // Kept in the conversation too, so that "yang pertama sudah beres" has something to follow.
  await repo.addMessage(`tg-${chatId}`, 'assistant', text, 'warm', 'wave');
  for (const part of splitMessage(text)) await tgApi(env.TELEGRAM_BOT_TOKEN!.trim(), 'sendMessage', { chat_id: chatId, text: part });
}

/**
 * The webhook answers at once and works on in waitUntil, which Cloudflare ends after 30 s: the reply
 * has to be written by then.
 */
const TURN_BUDGET_MS = 25_000;

export async function handleTelegramUpdate(update: TelegramUpdate, env: Env, origin: string): Promise<void> {
  const startedAt = Date.now();
  const token = env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token) return;

  const allowed = ownerChats(env);

  // 0) Inline Alarm Button Callbacks (Snooze 10m / Selesai)
  if (update.callback_query) {
    const cq = update.callback_query;
    const chatId = cq.message?.chat.id ?? cq.from?.id;
    if (!chatId || !allowed.includes(String(chatId))) {
      await tgApi(token, 'answerCallbackQuery', { callback_query_id: cq.id, text: 'Akses ditolak.' });
      return;
    }
    const data = cq.data || '';
    const repo = new Repo(env.DB);
    await stopWaitingForYes(repo, chatId);

    if (data.startsWith('alarm_snooze:')) {
      const [, remId, minsRaw] = data.split(':');
      const mins = Math.max(1, Number(minsRaw) || 10);
      if (remId) await repo.snoozeReminder(remId, mins);
      await tgApi(token, 'answerCallbackQuery', {
        callback_query_id: cq.id,
        text: `Alarm di-snooze ${mins} menit (Web & Telegram)!`,
      });
      if (cq.message) {
        await tgApi(token, 'editMessageReplyMarkup', {
          chat_id: chatId,
          message_id: cq.message.message_id,
          reply_markup: { inline_keyboard: [] },
        });
      }
      await tgApi(token, 'sendMessage', {
        chat_id: chatId,
        text: `⏰ Sip! Alarm sudah aku tunda ${mins} menit lagi — nanti aku panggil lagi ya.`,
      });
      return;
    }

    if (data.startsWith('alarm_done:')) {
      const [, remId] = data.split(':');
      const timezone = env.ASSISTANT_TIMEZONE || 'Asia/Makassar';
      const doneRes = remId ? await repo.completeReminder(remId, timezone) : null;
      await tgApi(token, 'answerCallbackQuery', {
        callback_query_id: cq.id,
        text: doneRes?.rolledOver ? 'Selesai! Jadwal rutin berikutnya aktif.' : 'Alarm ditandai selesai!',
      });
      if (cq.message) {
        await tgApi(token, 'editMessageReplyMarkup', {
          chat_id: chatId,
          message_id: cq.message.message_id,
          reply_markup: { inline_keyboard: [] },
        });
      }
      const nextNote =
        doneRes?.rolledOver && doneRes.nextRemindAt
          ? `✅ Mantap! Jadwal rutin berikutnya otomatis aktif pada ${formatLocalTime(doneRes.nextRemindAt, timezone)} WITA.`
          : '✅ Mantap, alarm sudah selesai. Fokus lanjut ke langkah berikutnya ya!';
      await tgApi(token, 'sendMessage', {
        chat_id: chatId,
        text: nextNote,
      });
      return;
    }

    if (data.startsWith('alarm_pause:')) {
      const [, remId] = data.split(':');
      if (remId) await repo.updateReminder(remId, { active: false }, env.ASSISTANT_TIMEZONE || 'Asia/Makassar');
      await tgApi(token, 'answerCallbackQuery', {
        callback_query_id: cq.id,
        text: 'Jadwal rutin dijeda.',
      });
      if (cq.message) {
        await tgApi(token, 'editMessageReplyMarkup', {
          chat_id: chatId,
          message_id: cq.message.message_id,
          reply_markup: { inline_keyboard: [] },
        });
      }
      await tgApi(token, 'sendMessage', {
        chat_id: chatId,
        text: '⏸ Jadwal rutin tersebut sudah dijeda. Kamu bisa aktifkan lagi kapan aja di Web atau chat aku.',
      });
      return;
    }

    if (data.startsWith('adlc_ok:')) {
      const [, code, gateId, shownVersion] = data.split(':');
      const gate = asGate(gateId);
      const adlc = new Adlc(repo, NoteGraph.fromEnv(env));
      const view = code ? await adlc.view(code) : null;
      const outcome = gate && view ? await adlc.approve(view, gate, `(tombol Telegram) Setujui ${gate}`, `tg-${chatId}`, Number(shownVersion ?? NaN)) : null;
      await tgApi(token, 'answerCallbackQuery', {
        callback_query_id: cq.id,
        text: outcome?.ok ? `${gate} disetujui.` : (outcome?.message ?? 'Run ini tidak ada.').slice(0, 190),
      });
      if (cq.message) {
        await tgApi(token, 'editMessageReplyMarkup', {
          chat_id: chatId,
          message_id: cq.message.message_id,
          reply_markup: { inline_keyboard: [] },
        });
      }
      if (outcome?.ok) {
        const { run } = outcome.view;
        const next = run.status === 'done' ? 'Run ini selesai.' : `Sekarang fase ${PHASES[phaseOf(run).id].label}. Balas "lanjut", nanti aku kerjakan.`;
        const text = `✅ ${gate} ${run.code} disetujui. ${next}`;
        // Kept in the conversation too, so "lanjut" has something to follow.
        await repo.addMessage(`tg-${chatId}`, 'assistant', text, 'warm', 'nod');
        await tgApi(token, 'sendMessage', { chat_id: chatId, text });
      }
      return;
    }

    await tgApi(token, 'answerCallbackQuery', { callback_query_id: cq.id });
    return;
  }

  const msg = update.message;
  if (!msg) return;

  const chatId = msg.chat.id;
  if (!allowed.includes(String(chatId))) {
    await tgApi(token, 'sendMessage', {
      chat_id: chatId,
      text: `Akses ditolak. Chat ID kamu (${chatId}) belum terdaftar di TELEGRAM_CHAT_IDS.`,
    });
    return;
  }

  const repo = new Repo(env.DB);
  const chatModel = env.CHAT_MODEL || 'gemini-3.1-flash-lite';
  const ttsModel = env.TTS_MODEL || 'gemini-3.8-flash-lite-tts';
  const defaultVoice = env.TTS_DEFAULT_VOICE || 'Leda';
  const assistantName = env.ASSISTANT_NAME || 'Rin';
  const timezone = env.ASSISTANT_TIMEZONE || 'Asia/Jakarta';
  const apiKey = env.GOOGLE_API_KEY?.trim();
  const gemini = apiKey ? new GeminiClient(apiKey) : null;
  const sessionId = `tg-${chatId}`;

  const rawText = (msg.text || msg.caption || '').trim();
  const cmd = rawText.startsWith('/') ? rawText.split(/[\s@]/)[0].toLowerCase() : '';

  if (cmd) await stopWaitingForYes(repo, chatId);

  // 1) Slash Commands
  if (cmd === '/start' || cmd === '/call' || cmd === '/help') {
    const firstName = msg.from?.first_name || 'kamu';
    await tgApi(token, 'sendMessage', {
      chat_id: chatId,
      text:
        `Hai ${firstName}! Aku ${assistantName}, asisten virtual kamu — aktif 24/7 dan tersinkron langsung dengan Web Live2D.\n\n` +
        `Kamu bisa:\n` +
        `• Langsung chat atau kirim voice note untuk ngobrol, catat tugas, atau uji deadline\n` +
        `• Minta cari info terbaru (mis. "cari kurs dolar hari ini") atau kirim link untuk diringkas\n` +
        `• /dev — mode developer: bantu ngoding dengan konteks project-projectmu\n` +
        `• /adlc — mode ADLC: dari ide sampai rilis, gerbangnya kamu yang buka\n` +
        `• /asisten — mode asisten; /auto — aku pilih sendiri mode yang pas\n` +
        `• /project <nama> — fokus ke satu project\n` +
        `• /tasks — lihat daftar ticket & progress\n` +
        `• /triage — cek prioritas utama hari ini\n` +
        `• /brief — kabar hari ini; /brief 07:00 supaya datang tiap pagi, /brief off untuk berhenti\n` +
        `• /reminders — lihat pengingat & alarm aktif\n` +
        `• /alarm <menit> <pesan> — pasang alarm Auto-Call cepat (mis. /alarm 5 Cek deploy)\n` +
        `• /memory — lihat preferensi tersimpan\n` +
        `• /call — buka video call Live2D`,
      reply_markup: webAppReplyMarkup(origin),
    });
    return;
  }

  if (cmd === '/alarm') {
    const rest = rawText.replace(/^\/alarm(@\S+)?\s*/i, '').trim();
    if (!rest) {
      await tgApi(token, 'sendMessage', {
        chat_id: chatId,
        text:
          'Format /alarm:\n' +
          '• Sekali: /alarm 5 Review PR backend\n' +
          '• Tiap hari: /alarm daily 12:00 Makan siang\n' +
          '• Sen–Jum: /alarm weekdays 14:00 Mulai kerja fokus\n' +
          '• Berkala: /alarm every 2h Minum air & stretching',
      });
      return;
    }

    // 1) Recurring daily / weekdays / weekends: /alarm daily 12:00 Makan siang
    const recClockMatch = /^(daily|weekdays|weekends)\s+(\d{1,2}[:.]\d{2})\s+(.+)$/i.exec(rest);
    if (recClockMatch) {
      const rec = asRecurrence(recClockMatch[1]) as RecurrenceKind;
      const clock = parseClockHHMM(recClockMatch[2]);
      const label = recClockMatch[3].trim();
      if (clock) {
        const hhmm = `${String(clock.hour).padStart(2, '0')}:${String(clock.minute).padStart(2, '0')}`;
        const recText = formatRecurrenceLabel(rec, hhmm);
        const mem = await repo.addMemory(`Routine (${recText}): ${label}`, 'habit', 4, 'telegram');
        const row = await repo.createReminder({
          title: label.slice(0, 100),
          message: `Waktunya "${label}"! Angkat panggilan untuk mulai bersama Rin.`,
          kind: 'recurring_routine',
          recurrence: rec,
          recurrenceTime: hhmm,
          memoryId: mem.id,
          timezone,
        });
        await tgApi(token, 'sendMessage', {
          chat_id: chatId,
          text:
            `🔁 Alarm Rutin & Memori Jangka Panjang tersimpan!\n` +
            `• ${row.title}\n` +
            `• Jadwal: ${recText} (WITA)\n` +
            `• Berikutnya: ${formatLocalTime(row.remind_at, timezone)}`,
          reply_markup: webAppReplyMarkup(origin),
        });
        return;
      }
    }

    // 2) Periodic interval: /alarm every 2h Minum air   OR  /alarm every 45m Stretch
    const everyMatch = /^every\s+(\d+)\s*(h|hr|jam|m|min|menit)\s+(.+)$/i.exec(rest);
    if (everyMatch) {
      const qty = Math.max(1, Number(everyMatch[1]));
      const unit = everyMatch[2].toLowerCase();
      const mins = unit.startsWith('h') || unit.startsWith('j') ? qty * 60 : Math.max(5, qty);
      const label = everyMatch[3].trim();
      const recText = formatRecurrenceLabel('interval_minutes', null, [], mins);
      const mem = await repo.addMemory(`Routine (${recText}): ${label}`, 'habit', 4, 'telegram');
      const row = await repo.createReminder({
        title: label.slice(0, 100),
        message: `Waktunya "${label}"! (${recText})`,
        kind: 'recurring_routine',
        recurrence: 'interval_minutes',
        intervalMinutes: mins,
        memoryId: mem.id,
        timezone,
      });
      await tgApi(token, 'sendMessage', {
        chat_id: chatId,
        text:
          `🔁 Alarm Berkala & Memori Jangka Panjang tersimpan!\n` +
          `• ${row.title}\n` +
          `• Jadwal: ${recText}\n` +
          `• Berikutnya: ${formatLocalTime(row.remind_at, timezone)}`,
        reply_markup: webAppReplyMarkup(origin),
      });
      return;
    }

    // 3) One-shot countdown: /alarm 5 Cek deploy
    const m = /^(\d+)\s*(.*)$/.exec(rest);
    if (!m) {
      await tgApi(token, 'sendMessage', {
        chat_id: chatId,
        text: 'Format: /alarm <menit> <pesan> atau /alarm daily 12:00 <pesan>',
      });
      return;
    }
    const mins = Math.max(1, Math.min(60 * 24 * 7, Number(m[1])));
    const label = (m[2] || 'Alarm Fokus Tugas').trim();
    const remindAt = new Date(Date.now() + mins * 60_000).toISOString();
    await repo.createReminder({
      title: `Alarm · ${label.slice(0, 80)}`,
      message: `Waktunya "${label}"! Angkat panggilan untuk langsung mulai bersama Rin.`,
      remindAt,
      kind: 'task_alarm',
      timezone,
    });
    await tgApi(token, 'sendMessage', {
      chat_id: chatId,
      text: `⏰ Alarm Auto-Call terpasang ${mins} menit lagi untuk: "${label}"\nNanti Rin akan langsung menelepon di Web & mengirim alarm ke Telegram!`,
      reply_markup: webAppReplyMarkup(origin),
    });
    return;
  }

  if (cmd === '/tasks' || cmd === '/tickets') {
    const active = (await repo.listTickets(true)).filter(isActive).sort((a, b) => urgencyScore(b) - urgencyScore(a));
    if (active.length === 0) {
      await tgApi(token, 'sendMessage', {
        chat_id: chatId,
        text: 'Belum ada ticket aktif. Kirim pesan seperti "Tambah tugas review API besok jam 5 sore" biar aku bantu catat & audit!',
      });
      return;
    }
    const lines = active.slice(0, 12).map((t) => {
      const done = t.subtasks.filter((s) => s.is_done).length;
      const dl = t.deadline ? ` | DL: ${t.deadline.slice(0, 16).replace('T', ' ')}` : '';
      return `• ${t.code} [${t.priority.toUpperCase()}] ${t.title}${dl} (${done}/${t.subtasks.length} step, risk ${t.risk_score})`;
    });
    await tgApi(token, 'sendMessage', {
      chat_id: chatId,
      text: `Daftar Tugas Aktif (${active.length}):\n\n${lines.join('\n')}`,
      reply_markup: webAppReplyMarkup(origin),
    });
    return;
  }

  if (cmd === '/triage') {
    const tri = await dailyTriage(repo);
    const warnings = tri.critical_warnings.length ? `\n\nPeringatan:\n• ${tri.critical_warnings.join('\n• ')}` : '';
    await tgApi(token, 'sendMessage', {
      chat_id: chatId,
      text: `Triage Hari Ini: ${tri.headline}\n\nLangkah pertama sekarang:\n${tri.recommended_first_action}${warnings}`,
    });
    return;
  }

  if (cmd === '/brief') {
    const wish = rawText.replace(/^\S+\s*/, '');
    if (!wish) {
      await sendBrief(env, repo, chatId, `${await briefText(repo, timezone)}\n\n${await briefStatus(repo)}`);
      return;
    }
    const time = parseBriefTime(wish);
    const text = time ? await setBrief(repo, time, timezone) : 'Formatnya: /brief 07:00 atau /brief off.';
    await tgApi(token, 'sendMessage', { chat_id: chatId, text });
    return;
  }

  if (cmd === '/reminders') {
    const rems = (await repo.listReminders()).filter(
      (r) => (r.status === 'pending' || r.status === 'snoozed') && r.active === 1,
    );
    if (rems.length === 0) {
      await tgApi(token, 'sendMessage', {
        chat_id: chatId,
        text: 'Belum ada alarm/rutinitas aktif. Coba ketik "/alarm daily 12:00 Makan siang" atau chat langsung ke Rin!',
      });
      return;
    }
    const lines = rems.slice(0, 14).map((r) => {
      const rec = asRecurrence(r.recurrence);
      const badge =
        rec !== 'once'
          ? `🔁 [${formatRecurrenceLabel(rec, r.recurrence_time, normalizeDays(r.recurrence_days), r.interval_minutes)}] `
          : '⏰ ';
      return `• ${badge}${r.title}\n  Berikutnya: ${formatLocalTime(r.remind_at, timezone)} WITA`;
    });
    await tgApi(token, 'sendMessage', {
      chat_id: chatId,
      text: `Alarm & Rutinitas Aktif (${rems.length}):\n\n${lines.join('\n')}`,
      reply_markup: webAppReplyMarkup(origin),
    });
    return;
  }

  if (cmd === '/memory') {
    const mems = await repo.listMemories();
    if (mems.length === 0) {
      await tgApi(token, 'sendMessage', {
        chat_id: chatId,
        text: 'Memori jangka panjang masih kosong. Bilang aja misal "Ingat aku fokus deep work jam 9-12 pagi".',
      });
      return;
    }
    const lines = mems.slice(0, 12).map((m) => `• [${m.category}] ${m.content}`);
    await tgApi(token, 'sendMessage', {
      chat_id: chatId,
      text: `Memori Tersimpan (${mems.length}):\n\n${lines.join('\n')}`,
    });
    return;
  }

  const deps = assistantDeps(env, repo, { owner: true });
  if (brainOrder(deps).length === 0) {
    await tgApi(token, 'sendMessage', {
      chat_id: chatId,
      text: 'Belum ada API key AI (GOOGLE_API_KEY / DEEPSEEK_API_KEY) di Cloudflare Worker.',
    });
    return;
  }
  // His Telegram chat is one of the sessions nightly reflection learns from.
  await repo.markOwnerSession(sessionId).catch(() => {});

  // 2) Voice Note or Text Message -> Full Agentic Turn (+ Haerin Voice Reply on voice notes!)
  const incomingVoice = msg.voice || msg.audio;
  let userText = rawText;
  let replyWithVoice = Boolean(incomingVoice) || cmd === '/voice';

  if (cmd === '/voice') {
    userText = rawText.replace(/^\/voice(@\S+)?\s*/i, '').trim() || 'Sapa aku singkat dan tanya fokusku hari ini';
  }

  if (incomingVoice) {
    if (!gemini) {
      await tgApi(token, 'sendMessage', {
        chat_id: chatId,
        text: 'Voice note butuh GOOGLE_API_KEY (Gemini speech-to-text). Kirim pesan teks dulu ya.',
      });
      return;
    }
    await tgApi(token, 'sendChatAction', { chat_id: chatId, action: 'record_voice' });
    const downloaded = await tgDownloadFile(token, incomingVoice.file_id);
    if (!downloaded) {
      await tgApi(token, 'sendMessage', {
        chat_id: chatId,
        text: 'Maaf, voice note-nya gagal aku unduh. Coba kirim ulang ya.',
      });
      return;
    }
    const transcript = await gemini.transcribeAudio(
      chatModel,
      downloaded.base64,
      incomingVoice.mime_type || downloaded.mimeType,
    );
    if (!transcript || /^silence$/i.test(transcript)) {
      await tgApi(token, 'sendMessage', {
        chat_id: chatId,
        text: 'Suaramu belum terdengar jelas di voice note tadi — coba rekam sedikit lebih dekat ya.',
      });
      return;
    }
    userText = transcript;
  } else {
    if (!userText) return;
    await tgApi(token, 'sendChatAction', { chat_id: chatId, action: 'typing' });
  }

  await repo.addMessage(sessionId, 'user', userText);
  const turn = await runAssistantTurn(deps, sessionId, userText, {
    budgetMs: Math.max(10_000, TURN_BUDGET_MS - (Date.now() - startedAt)),
  });
  await repo.addMessage(sessionId, 'assistant', turn.display_text, turn.emotion, turn.animation);

  const prefix = incomingVoice ? `Kamu: "${userText}"\n\n` : '';
  let fullText = `${prefix}${turn.display_text}`;
  if (turn.critique?.should_pushback && turn.critique.counter_proposals.length > 0) {
    fullText += `\n\nAudit Kritis (Risk ${turn.critique.risk_score}/100):\n• ${turn.critique.counter_proposals.join('\n• ')}`;
  }

  const parts = splitMessage(fullText);
  for (const [i, text] of parts.entries()) {
    const last = i === parts.length - 1;
    await tgApi(token, 'sendMessage', {
      chat_id: chatId,
      text,
      reply_markup: last ? (gateReplyMarkup(turn) ?? (turn.created_ticket_ids.length > 0 ? webAppReplyMarkup(origin) : undefined)) : undefined,
    });
  }
  for (const doc of turn.documents) {
    await tgSendDocument(token, chatId, `${doc.run}-${doc.file}`, doc.content, `${doc.run} · ${doc.label} v${doc.version}`);
  }

  if (replyWithVoice && turn.spoken_text && gemini) {
    try {
      const voice = resolveVoice(defaultVoice, 'Leda');
      const wav = await gemini.synthesize(ttsModel, turn.spoken_text.slice(0, 650), voice, haerinVoiceStyle(turn.emotion));
      await tgSendAudioWav(token, chatId, wav, '');
    } catch (err) {
      console.error(JSON.stringify({ message: 'telegram_voice_reply_failed', error: String(err) }));
    }
  }
}
