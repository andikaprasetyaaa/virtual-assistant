import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FakeD1, actions, assistantFor, doc, jsonResponse, network, quiet, rin, say } from './support.mjs';

const { brief, live, telegram, worker } = rin;
const BOT = { TELEGRAM_BOT_TOKEN: 'uji', TELEGRAM_CHAT_IDS: '9' };
const environment = (d1, over = {}) => ({ DB: d1, RIN_ACCESS_KEY: 'kunci-uji', ASSISTANT_TIMEZONE: 'Asia/Makassar', ...BOT, ...over });
const message = (text, chat = 9) => ({ update_id: 1, message: { message_id: 1, chat: { id: chat, type: 'private' }, from: { id: chat }, text } });
const setting = (d1) => d1.all('SELECT at, last_day FROM daily_brief')[0];
/** What went out as chat messages. */
const texts = (calls) => calls.filter((c) => c.url.endsWith('/sendMessage')).map((c) => [String(c.body.chat_id), c.body.text]);

async function minute(env, iso) {
  const work = [];
  await worker.scheduled({ cron: '* * * * *', scheduledTime: Date.parse(iso) }, env, { waitUntil: (p) => work.push(p) });
  await Promise.all(work);
}

test('the time for the brief is read the way he would type it', () => {
  for (const [text, time] of [
    ['07:00', '07:00'],
    ['on 07:00', '07:00'],
    ['on', '07:00'],
    ['7', '07:00'],
    ['jam 6.30', '06:30'],
    [' OFF ', 'off'],
    ['matikan', 'off'],
    ['24:00', null],
    ['7:5', null],
    ['besok pagi', null],
    ['', null],
  ])
    assert.equal(brief.parseBriefTime(text), time, text);
});

test('the brief goes out once a day at his local time, to his chats only', async (t) => {
  quiet(t);
  const sent = network(t, () => jsonResponse({ ok: true }));
  const d1 = new FakeD1();
  const env = environment(d1, { TELEGRAM_CHAT_IDS: '9, 10' });
  // Off until he asks for it.
  await minute(env, '2026-12-23T23:00:00Z');
  assert.deepEqual(texts(sent), []);
  // 07:00 in Makassar is 23:00 UTC the day before.
  await new rin.Repo(d1).saveBrief('07:00', null);
  await minute(env, '2026-12-23T22:59:00Z');
  assert.deepEqual(texts(sent), []);
  await minute(env, '2026-12-23T23:00:00Z');
  assert.deepEqual(texts(sent).map(([chat]) => chat), ['9', '10']);
  assert.match(texts(sent)[0][1], /Kamis, 24 Desember 2026[\s\S]*Matikan: \/brief off$/);
  for (const later of ['2026-12-23T23:01:00Z', '2026-12-24T10:00:00Z', '2026-12-24T22:59:00Z']) await minute(env, later);
  assert.equal(texts(sent).length, 2);
  // A minute the cron missed is made up for.
  await minute(env, '2026-12-24T23:04:00Z');
  assert.equal(texts(sent).length, 4);
  // Without Telegram nothing is claimed.
  await minute({ ...env, TELEGRAM_CHAT_IDS: '' }, '2026-12-25T23:00:00Z');
  assert.equal(setting(d1).last_day, '2026-12-25');
});

test('the brief holds the day: tasks, alarms, gates and what she learned', async () => {
  const d1 = new FakeD1();
  const { repo, deps } = assistantFor(d1);
  const now = new Date('2026-12-23T23:00:00Z');
  assert.match(await brief.briefText(repo, 'Asia/Makassar', now), /^☀️ Kabar hari ini · Kamis, 24 Desember 2026\n\n📋 0 tugas aktif, 0 overdue\n\n▶️ Mulai dari: Belum ada tugas aktif[^\n]*$/);
  const ticket = await repo.createTicket({ title: 'Laporan bulanan', description: '', priority: 'high', deadline: '2026-12-24T09:00:00.000Z', estimatedMinutes: 30, riskScore: 1, critiqueNotes: '' });
  await repo.replaceSubtasks(ticket.id, [['Buka data penjualan', 30]]);
  const alarm = (title, remindAt) => repo.createReminder({ title, message: title, remindAt, timezone: 'Asia/Makassar' });
  await alarm('Standup', '2026-12-24T00:30:00.000Z');
  await alarm('Tadi malam', '2026-12-23T15:00:00.000Z');
  await alarm('Besok', '2026-12-24T16:00:00.000Z');
  const { view } = await deps.adlc.start({ title: 'Kasir', track: 'fast', content: doc('# Brief') });
  await deps.adlc.save(view, 'spec', doc('# PRD\n- [ ] AC-1 login di bawah 2 detik'), 0);
  await repo.addMemory('Andika lebih suka rapat pagi', 'preference', 3, 'reflection');
  await repo.addMemory('Dia sendiri yang menyuruh simpan', 'fact', 3, 'web');
  d1.db.exec(`UPDATE memories SET created_at = '${now.toISOString()}'`);
  const text = await brief.briefText(repo, 'Asia/Makassar', now);
  for (const part of [`• ${ticket.code} Laporan bulanan (deadline`, '▶️ Mulai dari: Buka data penjualan', 'Standup', '• ADLC-001 "Kasir": G1, spec-nya benar?', '• Andika lebih suka rapat pagi']) assert.ok(text.includes(part), `${part}\n${text}`);
  for (const part of ['Tadi malam', 'Besok', 'menyuruh simpan']) assert.ok(!text.includes(part), part);
});

test('/brief shows it, switches it on and off; an "oke" to it opens no gate', async (t) => {
  quiet(t);
  const sent = network(t, () => jsonResponse({ ok: true }));
  const d1 = new FakeD1();
  const env = environment(d1);
  const type = async (text, chat) => {
    await telegram.handleTelegramUpdate(message(text, chat), env, '');
    return texts(sent).at(-1)[1];
  };
  await new rin.Repo(d1).saveSessionState('tg-9', { asked_gate: 'x:G1:1' });
  assert.match(await type('/brief'), /Kabar hari ini[\s\S]*belum aktif\. Nyalakan: \/brief 07:00$/);
  assert.equal(d1.all("SELECT asked_gate FROM session_state WHERE session_id = 'tg-9'")[0].asked_gate, null);
  assert.equal(d1.all("SELECT content FROM messages WHERE session_id = 'tg-9' AND role = 'assistant'").length, 1);
  assert.match(await type('/brief@RinBot 6.30'), /tiap hari jam 06:30/);
  assert.equal(setting(d1).at, '06:30');
  assert.match(await type('/brief besok'), /Formatnya/);
  assert.match(await type('/brief off', 666), /Akses ditolak/);
  assert.equal(setting(d1).at, '06:30');
  assert.match(await type('/brief off'), /dimatikan/);
  assert.equal(setting(d1), undefined);
});

test('a time that has passed starts tomorrow, one still to come today', async () => {
  const d1 = new FakeD1();
  const repo = new rin.Repo(d1);
  const at = new Date('2026-12-24T02:00:00Z'); // 10:00 in Makassar
  assert.match(await brief.setBrief(repo, '07:00', 'Asia/Makassar', at), /mulai besok/);
  assert.equal(await brief.claimBrief(repo, 'Asia/Makassar', at), false);
  assert.match(await brief.setBrief(repo, '10:30', 'Asia/Makassar', at), /mulai hari ini/);
  assert.equal(await brief.claimBrief(repo, 'Asia/Makassar', at), false);
  assert.equal(await brief.claimBrief(repo, 'Asia/Makassar', new Date('2026-12-24T02:30:00Z')), true);
});

test('he can ask for the brief in chat and on a call', async () => {
  const d1 = new FakeD1();
  const ask = (time) => actions('Siap.', { type: 'morning_brief', time });
  const a = assistantFor(d1, { telegram: true, replies: [ask('07:00'), ask('nanti'), ask('off')] });
  const on = await say(a, 'web-1', 'kirimi aku kabar tiap pagi ya');
  assert.match(on.display_text, /☀️ Kabar pagi aktif: tiap hari jam 07:00/);
  assert.ok(on.tool_trace.includes('morning_brief:07:00'));
  assert.equal((await say(a, 'web-1', 'ganti jamnya')).display_text, 'Siap.');
  assert.equal(setting(d1).at, '07:00');
  assert.match((await say(a, 'web-1', 'stop kabar paginya')).display_text, /dimatikan/);
  assert.equal(setting(d1), undefined);
  // Without Telegram she says so instead of promising something that never comes.
  const b = assistantFor(d1, { replies: [ask('07:00')] });
  assert.match((await say(b, 'web-1', 'kirimi aku kabar tiap pagi ya')).display_text, /belum tersambung/);
  const onCall = async (telegramOn, time) => (await live.executeLiveTool({ owner: true, repo: a.repo, telegram: telegramOn, timezone: 'Asia/Makassar' }, 'set_morning_brief', { time })).result;
  assert.match((await onCall(false, '07:00')).error, /not connected/);
  assert.match((await onCall(true, 'pagi')).error, /Say a time/);
  assert.equal(setting(d1), undefined);
  assert.match((await onCall(true, '8')).message, /jam 08:00/);
  assert.equal(setting(d1).at, '08:00');
});
