import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FakeD1, actions, assistantFor, doc, fakeArchive, fakeNotes, jsonResponse, network, passage, project, quiet, rin, talk } from './support.mjs';

const { worker, live, telegram, reflection } = rin;
const KEY = 'kunci-uji';
const SPEC = doc('# PRD\n- [ ] AC-1 login di bawah 2 detik');

/** A Worker environment with stand-in names for every secret. */
const environment = (d1, over = {}) => ({ DB: d1, RIN_ACCESS_KEY: KEY, ASSISTANT_TIMEZONE: 'Asia/Makassar', ...over });

/** Runs a request and everything it left for after the answer. */
async function call(env, path, { method = 'GET', body, key = KEY, headers = {} } = {}) {
  const work = [];
  const request = new Request(`https://rin.test${path}`, {
    method,
    headers: { ...(key ? { 'X-Rin-Key': key } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const res = await worker.fetch(request, env, { waitUntil: (p) => work.push(p) });
  await Promise.all(work);
  return res;
}

/** A run whose spec waits for G1. */
async function waitingRun(d1) {
  const { deps, repo } = assistantFor(d1);
  let { view } = await deps.adlc.start({ title: 'Login', track: 'fast', content: doc('# Brief') });
  ({ view } = await deps.adlc.save(view, 'spec', SPEC, 0));
  return { view, adlc: deps.adlc, repo };
}

test('the head switch is stored per session', async () => {
  const env = environment(new FakeD1());
  assert.equal((await (await call(env, '/api/v1/heads?session_id=web-1')).json()).mode, 'auto');
  const put = await call(env, '/api/v1/heads', { method: 'PUT', body: { session_id: 'web-1', mode: 'developer' } });
  assert.equal(put.headers.get('Cache-Control'), 'no-store');
  const saved = await put.json();
  assert.equal(saved.mode, 'developer');
  assert.deepEqual(saved.heads.map((h) => h.id), ['asisten', 'developer', 'adlc']);
  assert.equal((await (await call(env, '/api/v1/heads?session_id=web-2')).json()).mode, 'auto');
  assert.equal((await call(env, '/api/v1/heads', { method: 'PUT', body: { session_id: 'web-1', mode: 'admin' } })).status, 400);
  assert.equal((await call(env, '/api/v1/heads', { method: 'PUT', body: { mode: 'auto' } })).status, 400);
  assert.equal((await call(env, '/api/v1/heads', { method: 'PUT', body: { session_id: 'web-1', project: 'zzz' } })).status, 404);
  assert.equal((await call(env, '/api/v1/heads?session_id=web-1', { method: 'DELETE' })).status, 405);
});

test('the board: open a gate once, reopen, export, cancel', async () => {
  const d1 = new FakeD1();
  await waitingRun(d1);
  const env = environment(d1);
  const post = (verb, body) => call(env, `/api/v1/adlc/ADLC-001/${verb}`, { method: 'POST', body });
  const list = await (await call(env, '/api/v1/adlc')).json();
  assert.equal(list.runs[0].waiting_gate, 'G1');
  assert.equal((await post('gate', { gate: 'G9' })).status, 400);
  assert.equal((await post('gate', { gate: 'G5', version: 1 })).status, 409);
  assert.equal((await post('gate', { gate: 'G1' })).status, 400);
  const opened = await post('gate', { gate: 'G1', session_id: 'web-1', version: 1 });
  assert.equal(opened.status, 200);
  assert.equal((await opened.json()).run.phase, 'build');
  assert.equal((await post('gate', { gate: 'G1', version: 1 })).status, 409);
  const zip = await call(env, '/api/v1/adlc/adlc-001/export');
  assert.equal(zip.headers.get('Content-Type'), 'application/zip');
  assert.match(zip.headers.get('Content-Disposition'), /ADLC-001-login\.zip/);
  assert.deepEqual([...new Uint8Array(await zip.arrayBuffer()).slice(0, 4)], [0x50, 0x4b, 3, 4]);
  assert.equal((await (await post('reopen', { phase: 'spec', note: 'kurang AC' })).json()).run.phase, 'spec');
  assert.equal((await post('reopen', { phase: 'x' })).status, 400);
  assert.equal((await (await post('cancel', {})).json()).run.status, 'cancelled');
  assert.equal((await call(env, '/api/v1/adlc/ADLC-404')).status, 404);
  assert.equal((await call(env, '/api/v1/projects')).status, 503);
});

test('the project graph ties projects together by what they share', async () => {
  const info = (over) => project({ commit_count: 3, path: '~/x', ...over });
  const { nodes, edges, stats, ontology } = rin.workbench.projectGraph([
    info({ slug: 'a', name: 'Satu', languages: ['TypeScript'], stack: ['React', 'typescript'], docs: ['README.md', 'docs/README.md', 'code:map', 'git:log'] }),
    info({ slug: 'b', name: 'Dua', stack: ['react'], docs: [] }),
  ]);
  const byId = Object.fromEntries(nodes.map((n) => [n.id, n]));
  assert.deepEqual(Object.keys(byId), ['project:a', 'tech:typescript', 'tech:react', 'doc:a/README.md', 'doc:a/docs/README.md', 'project:b']);
  assert.deepEqual(byId['tech:react'].source_ais, ['a', 'b']);
  assert.equal(byId['tech:react'].mention_count, 2);
  assert.deepEqual(edges.map((e) => `${e.source}>${e.target}`), ['project:a>tech:typescript', 'project:a>tech:react', 'project:a>doc:a/README.md', 'project:a>doc:a/docs/README.md', 'project:b>tech:react']);
  assert.deepEqual(stats.entity_types, { Project: 2, Technology: 2, Document: 2 });
  // Every kind of node and line it uses is explained on the page.
  for (const n of nodes) assert.ok(ontology.node_types.some((t) => t.label === n.entity_type), n.entity_type);
  for (const e of edges) assert.ok(ontology.relation_types.some((t) => t.type === e.relation_type), e.relation_type);
  assert.deepEqual(rin.workbench.projectGraph([]).nodes, []);
});

test('chat over HTTP: the owner’s head sticks, a guest’s request for ADLC does not', async (t) => {
  quiet(t);
  const d1 = new FakeD1();
  const reply = { reply: 'Siap.', spoken: 'Siap.', emotion: 'warm', animation: 'nod', actions: [] };
  const calls = network(t, () => jsonResponse({ candidates: [{ content: { parts: [{ text: JSON.stringify(reply) }] } }] }));
  const env = environment(d1, { GOOGLE_API_KEY: 'uji', CHAT_MODEL: 'cepat', DEEP_MODEL: 'dalam' });
  const chat = async (key, body) => (await call(env, '/api/v1/chat', { method: 'POST', key, body })).json();
  const mine = await chat(KEY, { session_id: 'web-1', message: 'halo', head: 'developer' });
  assert.equal(mine.head, 'developer');
  assert.match(calls[0].url, /dalam:generateContent/);
  assert.equal(d1.all('SELECT head_mode FROM session_state')[0].head_mode, 'developer');
  const guest = await chat(null, { session_id: 'tamu', message: 'halo', head: 'adlc' });
  assert.equal(guest.head, 'asisten');
  assert.equal(guest.adlc, null);
  assert.match(calls[1].url, /cepat:generateContent/);
  assert.equal(d1.all('SELECT * FROM owner_sessions').length, 1);
});

// ---------- Telegram ----------

const TELEGRAM = { TELEGRAM_BOT_TOKEN: 'uji', TELEGRAM_CHAT_IDS: '9', GOOGLE_API_KEY: 'uji' };

function telegramNetwork(t, reply) {
  const calls = network(t, ({ url }) =>
    url.includes('api.telegram.org') ? jsonResponse({ ok: true, result: {} }) : jsonResponse({ candidates: [{ content: { parts: [{ text: JSON.stringify(reply) }] } }] }),
  );
  return { calls, sent: (method) => calls.filter((c) => c.url.endsWith(`/${method}`)).map((c) => c.body) };
}

const message = (text, chat = 9) => ({ update_id: 1, message: { message_id: 1, chat: { id: chat, type: 'private' }, text } });
const button = (data, chat = 9) => ({ update_id: 1, callback_query: { id: 'q', data, from: { id: chat }, message: { message_id: 5, chat: { id: chat, type: 'private' } } } });

test('Telegram: a saved document arrives as a file, with a button for its gate', async (t) => {
  quiet(t);
  const d1 = new FakeD1();
  const { deps, repo } = assistantFor(d1);
  const { view } = await deps.adlc.start({ title: 'Login', track: 'fast', content: doc('# Brief') });
  await repo.saveSessionState('tg-9', { adlc_run: view.run.id, head_mode: 'adlc' });
  const { sent } = telegramNetwork(t, actions('Spec siap.', { type: 'adlc_save', phase: 'spec', content: SPEC }));
  await telegram.handleTelegramUpdate(message('lanjut'), environment(d1, TELEGRAM), 'https://rin.test');
  const [text] = sent('sendMessage');
  assert.match(text.text, /⏳ G1 ADLC-001 menunggu/);
  assert.deepEqual(text.reply_markup.inline_keyboard[0][0], { text: '✅ Setujui G1', callback_data: 'adlc_ok:ADLC-001:G1:1' });
  const [file] = sent('sendDocument');
  assert.equal(file.document.name, 'ADLC-001-02-prd.md');
  assert.equal(await file.document.text(), SPEC.trim());
});

test('Telegram: only his own chat can press the gate button, and only once', async (t) => {
  quiet(t);
  const d1 = new FakeD1();
  await waitingRun(d1);
  const { sent } = telegramNetwork(t, {});
  const env = environment(d1, TELEGRAM);
  await telegram.handleTelegramUpdate(button('adlc_ok:ADLC-001:G1:1', 666), env, '');
  // With an empty allow list nobody is him.
  await telegram.handleTelegramUpdate(button('adlc_ok:ADLC-001:G1:1', 9), { ...env, TELEGRAM_CHAT_IDS: '' }, '');
  await telegram.handleTelegramUpdate(button('adlc_ok:ADLC-001:G5:1'), env, '');
  await telegram.handleTelegramUpdate(button('adlc_ok:ADLC-404:G1:1'), env, '');
  await telegram.handleTelegramUpdate(button('adlc_ok:ADLC-001:G1'), env, '');
  assert.equal(d1.all('SELECT * FROM adlc_gates').length, 0);
  await telegram.handleTelegramUpdate(button('adlc_ok:ADLC-001:G1:1'), env, '');
  await telegram.handleTelegramUpdate(button('adlc_ok:ADLC-001:G1:1'), env, '');
  assert.deepEqual(d1.all('SELECT gate, quote, session_id FROM adlc_gates'), [{ gate: 'G1', quote: '(tombol Telegram) Setujui G1', session_id: 'tg-9' }]);
  assert.match(sent('sendMessage').at(-1).text, /✅ G1 ADLC-001 disetujui\. Sekarang fase Build/);
  assert.equal(sent('sendMessage').length, 1);
});

test('Telegram: head commands work, strangers are refused', async (t) => {
  quiet(t);
  const d1 = new FakeD1();
  const { calls, sent } = telegramNetwork(t, {});
  const env = environment(d1, TELEGRAM);
  await telegram.handleTelegramUpdate(message('/dev'), env, '');
  assert.match(sent('sendMessage')[0].text, /mode developer aktif/);
  await telegram.handleTelegramUpdate(message('/adlc', 666), env, '');
  assert.match(sent('sendMessage')[1].text, /Akses ditolak/);
  assert.equal(calls.filter((c) => !c.url.includes('telegram')).length, 0);
  assert.deepEqual(d1.all('SELECT session_id, head_mode FROM session_state'), [{ session_id: 'tg-9', head_mode: 'developer' }]);
});

test('Telegram: long answers are split, nothing is cut off', () => {
  const text = Array.from({ length: 900 }, (_, i) => `Kalimat nomor ${i}.${i % 9 ? '' : '\n\n'}`).join(' ');
  const parts = telegram.splitMessage(text);
  assert.ok(parts.length > 3);
  assert.ok(parts.every((p) => p.length <= 3_900 && p.length > 0));
  assert.equal(parts.join(' ').replace(/\s+/g, ' '), text.trim().replace(/\s+/g, ' '));
  assert.deepEqual(telegram.splitMessage('pendek'), ['pendek']);
  assert.equal(telegram.splitMessage('x'.repeat(8_000)).join('').length, 8_000);
});

// ---------- Calls ----------

function onCall(d1, said, graph) {
  const { repo, deps } = assistantFor(d1);
  return { owner: true, repo, research: deps.research, memory: null, notes: null, archive: fakeArchive(graph), adlc: deps.adlc, telegram: false, sessionId: 'call-1', name: 'Rin', timezone: 'Asia/Makassar', said, before: '', links: new rin.links.KnownLinks() };
}

test('calls: a gate opens on what he said, not on what the model claims', async () => {
  const d1 = new FakeD1();
  await waitingRun(d1);
  const approve = async (said, gate = 'G1') => (await live.executeLiveTool(onCall(d1, said), 'approve_gate', { gate })).result;
  for (const said of ['', 'belum, jangan dulu', 'setuju nggak ya?', 'oke', 'aku mau pesan kopi']) assert.equal((await approve(said)).approved, false, said);
  assert.equal((await approve('setuju gerbang satu', 'G5')).approved, false);
  assert.equal(d1.all('SELECT * FROM adlc_gates').length, 0);
  const done = await approve('iya, gerbang satu aku setuju');
  assert.equal(done.approved, true);
  assert.equal(done.phase, 'build');
});

test('calls: projects, older talks and runs', async () => {
  const d1 = new FakeD1();
  talk(d1, 'web-1', ['servis motor di bengkel Pak Made', 'oke']);
  const ctx = onCall(d1, '', { passages: [passage()] });
  const run = async (name, args) => (await live.executeLiveTool(ctx, name, args)).result;
  assert.match((await run('search_projects', { query: 'stamina', project: 'arena duel' })).passages, /combat\.ts/);
  assert.match((await run('search_conversations', { query: 'bengkel motor' })).passages, /Pak Made/);
  assert.match((await run('adlc_status', {})).error, /no open ADLC run/);
  const started = await run('start_adlc', { title: 'Aplikasi kasir', brief: doc('Kasir untuk warung'), track: 'fast' });
  assert.equal(started.code, 'ADLC-001');
  assert.match((await run('adlc_status', {})).current_document, /not written yet/);
});

test('calls: the briefing differs for the owner and a guest', async (t) => {
  quiet(t);
  const d1 = new FakeD1();
  await waitingRun(d1);
  talk(d1, 'web-1', ['servis motor hari Sabtu', 'oke']);
  const repo = new rin.Repo(d1);
  const brief = (owner) => live.buildLiveSystemInstruction(environment(d1), repo, 'call-1', { owner, pastChats: owner, archive: owner ? fakeArchive() : null, device: null });
  const mine = await brief(true);
  for (const part of ['ADLC-001 "Login" · fase Spec (PRD) · menunggu G1', 'Arena Duel', 'servis motor hari Sabtu', 'approve_gate']) assert.ok(mine.includes(part), part);
  const guest = await brief(false);
  for (const part of ['ADLC-001', 'Arena Duel', 'servis motor', 'approve_gate']) assert.ok(!guest.includes(part), part);
});

// ---------- Summaries of long conversations ----------

const summaries = (t, answer) => network(t, () => jsonResponse({ choices: [{ message: { content: answer() }, finish_reason: 'stop' }] }));
const BRAIN = { DEEPSEEK_API_KEY: 'uji', DEEPSEEK_BASE_URL: 'https://otak.test/v1' };

test('the cron summarises a long backlog bit by bit, only of his own sessions', async (t) => {
  quiet(t);
  const d1 = new FakeD1();
  talk(d1, 'web-1', Array.from({ length: 200 }, (_, i) => `pesan ${i}`));
  talk(d1, 'tamu', Array.from({ length: 200 }, (_, i) => `tamu ${i}`), { owner: false });
  const calls = summaries(t, () => JSON.stringify({ summary: '- ringkasan' }));
  const env = environment(d1, BRAIN);
  assert.deepEqual(await reflection.summariseStretches(env), { stretches: 3, messages: 120, archived: 0, error: null });
  assert.deepEqual(await reflection.summariseStretches(env), { stretches: 1, messages: 40, archived: 0, error: null });
  assert.deepEqual(await reflection.summariseStretches(env), { stretches: 0, messages: 0, archived: 0, error: null });
  assert.equal(calls.length, 4);
  const asked = calls.map((c) => c.body.messages.at(-1).content).join('\n');
  // Each of the first 160 was read exactly once; the last 40 are still sent word for word.
  for (let i = 0; i < 160; i++) assert.equal(asked.split(new RegExp(`: pesan ${i}\\b`)).length - 1, 1, `pesan ${i}`);
  assert.doesNotMatch(asked, /tamu|pesan 160\b/);
  assert.deepEqual(d1.all('SELECT session_id, SUM(message_count) AS n FROM session_segments GROUP BY 1'), [{ session_id: 'web-1', n: 160 }]);
});

test('a failed summary loses nothing and is tried again', async (t) => {
  quiet(t);
  const d1 = new FakeD1();
  talk(d1, 'web-1', Array.from({ length: 60 }, (_, i) => `pesan ${i}`));
  let answer = JSON.stringify({ summary: '' });
  summaries(t, () => answer);
  const env = environment(d1, BRAIN);
  assert.match((await reflection.summariseStretches(env)).error, /no summary/);
  assert.equal(d1.all('SELECT * FROM session_segments').length, 0);
  answer = JSON.stringify({ summary: '- beres' });
  assert.equal((await reflection.summariseStretches(env)).stretches, 1);
  // Before the migration it does nothing and does not throw.
  assert.match((await reflection.summariseStretches(environment(new FakeD1('0003'), BRAIN))).error, /no such table/);
});

test('summaries go to the archive once, small talk does not, and a sleeping AuraDB loses nothing', async (t) => {
  quiet(t);
  const d1 = new FakeD1();
  const repo = new rin.Repo(d1);
  const at = (hour) => `2026-12-20T0${hour}:00:00.000Z`;
  const segment = (session_id, hour, summary) => repo.addSegment({ session_id, from_at: at(hour), until_at: at(hour + 1), message_count: 20, summary, engine: 'x' });
  await segment('tg-9', 1, '- Servis motor di bengkel Pak Made, Rp450.000\n- Ban belakang diganti Januari');
  await segment('web-1', 3, '- (obrolan ringan)');
  await segment('web-1', 5, '- Kasir warung pakai Supabase');
  const notes = fakeNotes();
  const archive = () => reflection.archiveStretches(repo, notes.graph, 'Rin', 'Asia/Makassar');
  notes.down = true;
  assert.equal(await archive(), 0);
  assert.equal((await repo.segmentsToArchive(9)).length, 3);
  notes.down = false;
  assert.equal(await archive(), 2);
  assert.equal(await archive(), 0);
  assert.deepEqual(await repo.segmentsToArchive(9), []);
  const [first, second] = [...notes.saved.values()];
  assert.equal(first.title, 'Obrolan dengan Rin 20 Des 2026 (Telegram)');
  assert.equal(first.kind, 'talk');
  assert.match(first.chunks[0].text, /Pak Made, Rp450\.000/);
  assert.match(second.key, /^rin:talk-web-1@/);
  assert.deepEqual(rin.notes.talkOf(first.key), { session_id: 'tg-9', until_at: at(2) });
  assert.equal(rin.notes.talkOf('rin:memory-7'), null);
  // A long stretch is cut between its points, so that each topic is found on its own.
  const long = rin.notes.talkNoteInput({ session_id: 'w', from_at: at(1), until_at: at(2), summary: Array.from({ length: 8 }, (_, i) => `- Topik ${i}: ${'x'.repeat(200)}`).join('\n') }, 'Rin', 'Asia/Makassar', 'web');
  const cut = rin.notes.splitNote(long.content, long.chunkChars);
  assert.equal(cut.length, 4);
  for (const c of cut) assert.match(c, /^- Topik \d/);
});

test('the cron archives what it has just summarised', async (t) => {
  quiet(t);
  const d1 = new FakeD1();
  talk(d1, 'web-1', Array.from({ length: 60 }, (_, i) => `pesan ${i}`));
  const saved = [];
  network(t, (request) => {
    if (request.url.startsWith(BRAIN.DEEPSEEK_BASE_URL)) return jsonResponse({ choices: [{ message: { content: JSON.stringify({ summary: '- beli kopi' }) }, finish_reason: 'stop' }] });
    saved.push(...(request.body.parameters.notes ?? []));
    return jsonResponse({ data: { fields: [], values: [] } });
  });
  const AI = { run: async (_model, { text }) => ({ data: text.map(() => [1, 0, 0]) }) };
  const env = environment(d1, { ...BRAIN, AI, NEO4J_URI: 'neo4j+s://uji.databases.neo4j.io', NEO4J_USERNAME: 'uji', NEO4J_PASSWORD: 'uji' });
  assert.deepEqual(await reflection.summariseStretches(env), { stretches: 1, messages: 30, archived: 1, error: null });
  assert.deepEqual(saved.map((n) => [n.kind, n.chunks[0].text]), [['talk', '- beli kopi']]);
});

test('the minute cron runs the summaries every third minute', async (t) => {
  quiet(t);
  const d1 = new FakeD1();
  talk(d1, 'web-1', Array.from({ length: 60 }, (_, i) => `pesan ${i}`));
  summaries(t, () => JSON.stringify({ summary: '- ok' }));
  const tick = async (minute) => {
    const work = [];
    await worker.scheduled({ cron: '* * * * *', scheduledTime: Date.UTC(2026, 11, 23, 5, minute) }, environment(d1, BRAIN), { waitUntil: (p) => work.push(p) });
    await Promise.all(work);
    return d1.all('SELECT * FROM session_segments').length;
  };
  assert.equal(await tick(1), 0);
  assert.equal(await tick(2), 0);
  assert.equal(await tick(3), 1);
});
