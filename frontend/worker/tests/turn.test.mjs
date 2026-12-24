import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FakeD1, actions, assistantFor, chunk, doc, passage, quiet, rin, say, talk } from './support.mjs';

const { adlc } = rin;
const { fileTree, recall, unknownPaths } = rin.archive;
const SPEC = doc('# PRD\n- [ ] AC-1 login di bawah 2 detik');

const state = (d1, session) => d1.all('SELECT * FROM session_state WHERE session_id = ?1', session)[0];

test('switching heads needs no model, and is kept for the session', async () => {
  const d1 = new FakeD1();
  const a = assistantFor(d1, { replies: ['oke'] });
  const turn = await say(a, 'web-1', '/dev');
  assert.equal(turn.head, 'developer');
  assert.equal(turn.head_mode, 'developer');
  assert.match(turn.display_text, /mode developer aktif[\s\S]*Arena Duel/);
  assert.equal(a.brain.calls.length, 0);
  await say(a, 'web-1', 'resep nasi goreng dong');
  assert.match(a.brain.calls[0].system, /HEAD: DEVELOPER/);
  assert.equal(state(d1, 'web-1').head_mode, 'developer');
  // Another session keeps its own mode.
  assert.equal(state(d1, 'web-2'), undefined);
});

test('a head picked in the app is kept for the next message', async () => {
  const d1 = new FakeD1();
  const a = assistantFor(d1, { replies: ['a', 'b', 'c'] });
  assert.equal((await say(a, 'web-1', 'halo', { head: 'adlc' })).head, 'adlc');
  assert.equal((await say(a, 'web-1', 'halo lagi')).head, 'adlc');
  assert.equal((await say(a, 'web-1', 'halo', { head: 'bukan-kepala' })).head_mode, 'adlc');
});

test('the developer head gets project knowledge and the stronger model', async () => {
  const d1 = new FakeD1();
  const a = assistantFor(d1, { replies: ['Lihat src/sim/combat.ts'], graph: { passages: [passage({ before: 'Bagian combat', after: 'Lanjutannya' })] } });
  const turn = await say(a, 'web-1', 'kenapa stamina di arena duel cepat habis?');
  const [call] = a.brain.calls;
  assert.equal(turn.project, 'arena-duel');
  assert.equal(call.model, 'deep-model');
  assert.equal(call.opts.maxOutputTokens, 4096);
  assert.match(call.system, /PROJECT Arena Duel \(arena-duel\)/);
  assert.match(call.system, /Stamina turun 8 per pukulan di src\/sim\/combat\.ts/);
  assert.match(call.system, /docs\/ARCHITECTURE\.md · relevance 0\.86/);
  assert.deepEqual(turn.tool_trace.slice(0, 3), ['build_context', 'head:developer:project', 'project:arena-duel']);
  // The project stays the topic of the next message.
  const next = assistantFor(d1, { replies: ['ok'], graph: { passages: [passage()] } });
  assert.equal((await say(next, 'web-1', 'terus gimana benerinnya?')).project, 'arena-duel');
  assert.match(next.brain.calls[0].system, /PROJECT Arena Duel/);
});

const FILES = ['README.md', 'src/duel/langkah.ts', 'src/duel/aturan.ts', 'src/bot/index.ts', 'src/ui/a/b/c/deep.ts', 'app/(shop)/[slug]/page.tsx'];

test('paths she names are checked against the files that exist', () => {
  const missing = (answer, said) => unknownPaths(answer, FILES, said);
  assert.deepEqual(missing('Ubah `src/duel/langkah.ts`, `duel/aturan.ts` dan ./src/bot/index.ts:12.'), []);
  assert.deepEqual(missing('Lalu `src/bot/pilih.ts` dan src/inti/bentuk.ts, sekali lagi src/bot/pilih.ts.'), ['src/bot/pilih.ts', 'src/inti/bentuk.ts']);
  assert.deepEqual(missing('Lihat app/(shop)/[slug]/page.tsx'), []);
  // Not claims about the repository: links, versions, his own words, plain file names.
  assert.deepEqual(missing('Baca https://x.dev/docs/a/guide.md, 1.2/3.4, dan/atau, README.md, langkah.ts'), []);
  assert.deepEqual(missing('Oke, src/baru/x.ts aku pakai.', 'tolong bikin src/baru/x.ts'), []);
  // Half a name is not the file: "uel/langkah.ts" does not match "duel/langkah.ts".
  assert.deepEqual(missing('uel/langkah.ts'), ['uel/langkah.ts']);
  assert.deepEqual(unknownPaths('src/x/y.ts', []), []);
});

test('the file list is grouped by folder and drops deep folders first', () => {
  assert.match(fileTree(FILES), /^\.\/: README\.md\nsrc\/duel\/: langkah\.ts, aturan\.ts/);
  const short = fileTree(FILES, 80);
  assert.match(short, /src\/duel/);
  assert.match(short, /not listed here: .*src\/ui\/a\/b\/c\//);
});

test('a made-up file is pointed out to him, a real one is not', async () => {
  const d1 = new FakeD1();
  const a = assistantFor(d1, { replies: ['Ubah `src/duel/langkah.ts` lalu `src/bot/pilih.ts`.', 'Cukup `src/duel/langkah.ts`.', 'src/bot/pilih.ts'], graph: { files: FILES } });
  const turn = await say(a, 'web-1', 'di arena duel, tambah aksi baru di kode mana?');
  assert.match(a.brain.calls[0].system, /FILES THAT EXIST in Arena Duel[\s\S]*src\/duel\/: langkah\.ts, aturan\.ts/);
  assert.match(turn.display_text, /📁 Belum ada di repo Arena Duel: `src\/bot\/pilih\.ts`\. /);
  assert.doesNotMatch(turn.spoken_text, /📁/);
  assert.equal((await say(a, 'web-1', 'jadi file mana?')).display_text, 'Cukup `src/duel/langkah.ts`.');
  // The everyday head does not check code.
  assert.doesNotMatch((await say(a, 'web-1', 'ingetin aku soal arena duel')).display_text, /📁/);
});

test('small talk to "Rin" does not pull in the project called RIN', async () => {
  const a = assistantFor(new FakeD1(), { replies: ['Pagi!'], graph: { passages: [passage({ project: 'virtual-assisten' })] } });
  const turn = await say(a, 'web-1', 'Rin, selamat pagi');
  assert.equal(turn.head, 'asisten');
  assert.equal(turn.project, null);
  assert.doesNotMatch(a.brain.calls[0].system, /PROJECT KNOWLEDGE\nPROJECT/);
  assert.equal(a.brain.calls[0].model, 'fast-model');
});

test('she digs in her memory on her own, and answers with what she finds', async () => {
  const d1 = new FakeD1();
  const lines = Array.from({ length: 120 }, (_, i) => `obrolan ${i}`);
  lines[4] = 'plat motor aku DK 4821 XY';
  talk(d1, 'web-1', lines);
  const a = assistantFor(d1, {
    replies: [actions('Sebentar ya', { type: 'recall', scope: 'percakapan', query: 'plat motor' }), 'Platnya DK 4821 XY.'],
  });
  const turn = await say(a, 'web-1', 'yang kemarin itu berapa?');
  assert.equal(turn.display_text, 'Platnya DK 4821 XY.');
  assert.ok(turn.tool_trace.includes('recall:percakapan:1'));
  const followUp = a.brain.calls[1].contents.at(-1).parts[0].text;
  assert.match(followUp, /DK 4821 XY/);
  assert.match(followUp, /NOT a message from Andika/);
});

test('digging stops after the head’s rounds', async () => {
  const dig = (n) => actions('cari lagi', { type: 'recall', scope: 'chat', query: `kata ${n}` });
  const a = assistantFor(new FakeD1(), { replies: [dig(1), dig(2), dig(3), 'cukup'] });
  const turn = await say(a, 'web-1', 'halo');
  // The everyday head has 2 rounds; the third answer is final, whatever it asks.
  assert.equal(a.brain.calls.length, 3);
  assert.equal(turn.display_text, 'cari lagi');
  assert.match(a.brain.calls[2].contents.at(-1).parts[0].text, /Do not request more lookups/);
});

test('a guest cannot pin the ADLC head', async () => {
  const d1 = new FakeD1();
  const guest = assistantFor(d1, { owner: false, replies: ['Halo.'] });
  assert.match((await say(guest, 'tamu', '/adlc')).display_text, /cuma untuk Andika/);
  assert.equal(guest.brain.calls.length, 0);
  assert.equal((await say(guest, 'tamu', 'bikin spec login')).head, 'asisten');
  assert.deepEqual(d1.all('SELECT * FROM session_state'), []);
});

test('an ADLC run from idea to approved spec, continued on another device', async () => {
  const d1 = new FakeD1();
  const web = assistantFor(d1, {
    replies: [
      actions('Aku mulai dari brief.', { type: 'adlc_start', title: 'Login tanpa password', project: 'galeriku', track: 'fast', content: doc('# Brief') }),
      actions('Spec-nya siap.', { type: 'adlc_save', phase: 'spec', content: SPEC, open_issues: 0 }),
      'Oke, aku revisi dulu.',
    ],
  });
  const started = await say(web, 'web-1', 'mulai ADLC: login tanpa password di galeriku');
  assert.equal(started.head, 'adlc');
  assert.match(started.display_text, /🗂 ADLC-001 · Login tanpa password\n📄 ADLC-001 · Brief v1 tersimpan/);
  assert.deepEqual(started.adlc, { ...started.adlc, code: 'ADLC-001', phase: 'spec', project: 'galeriku', track: 'fast', waiting_gate: null });
  assert.equal(started.documents[0].file, '01-brief.md');

  const spec = await say(web, 'web-1', 'lanjut');
  assert.equal(spec.head, 'adlc');
  assert.equal(spec.adlc.waiting_gate, 'G1');
  assert.match(spec.display_text, /⏳ G1 ADLC-001 menunggu persetujuanmu .*Balas "setuju G1"/);

  // "Not yet" keeps it closed, even if the model were to claim otherwise.
  const refused = await say(web, 'web-1', 'belum setuju, AC-1 terlalu longgar');
  assert.equal(refused.adlc.waiting_gate, 'G1');
  assert.equal(d1.all('SELECT * FROM adlc_gates').length, 0);

  // Telegram: another session, no run there yet.
  const phone = assistantFor(d1, { replies: [actions('Ini rencana build-nya.', { type: 'adlc_save', phase: 'build', content: doc('# Build') })] });
  const approved = await say(phone, 'tg-9', 'setuju G1');
  assert.equal(approved.head, 'adlc');
  assert.match(approved.display_text, /^✅ G1 ADLC-001 disetujui \(Spec \(PRD\) v1\)\./);
  assert.match(phone.brain.calls[0].contents.at(-1).parts[0].text, /SERVER NOTE.*G1 approved by Andika; ADLC-001 is now in phase build/);
  assert.match(phone.brain.calls[0].system, /02-prd\.md \(v1\)[\s\S]*AC-1 login/);
  assert.equal(approved.adlc.phase, 'build');
  assert.deepEqual(d1.all('SELECT gate, decision, quote, session_id FROM adlc_gates'), [{ gate: 'G1', decision: 'approved', quote: 'setuju G1', session_id: 'tg-9' }]);
  assert.equal(state(d1, 'tg-9').adlc_run, state(d1, 'web-1').adlc_run);
});

test('a plain "oke" opens the gate only right after the server asked', async () => {
  const d1 = new FakeD1();
  const a = assistantFor(d1, { replies: ['Kabarku baik.', 'Oke!', 'Spec-nya menunggu kamu.', 'Hujan.', 'Oke!', 'Masih menunggu.', 'Lanjut ke build.'] });
  let { view } = await a.deps.adlc.start({ title: 'Login', track: 'fast', content: doc('# Brief') });
  ({ view } = await a.deps.adlc.save(view, 'spec', SPEC, 0));
  await a.repo.saveSessionState('web-1', { adlc_run: view.run.id });
  assert.equal((await say(a, 'web-1', 'apa kabar?')).head, 'asisten');
  await say(a, 'web-1', 'oke');
  assert.match((await say(a, 'web-1', '/adlc sampai mana?')).display_text, /⏳ G1 ADLC-001 menunggu/);
  // Something else was said in between: the question is stale.
  await say(a, 'web-1', '/asisten besok hujan?');
  await say(a, 'web-1', 'oke');
  assert.equal(d1.all('SELECT * FROM adlc_gates').length, 0);
  await say(a, 'web-1', '/adlc sampai mana?');
  const turn = await say(a, 'web-1', 'oke');
  assert.match(turn.display_text, /✅ G1 ADLC-001 disetujui/);
  assert.equal(turn.adlc.phase, 'build');
});

test('the model cannot open a gate, skip a phase or cancel a run', async () => {
  const d1 = new FakeD1();
  const a = assistantFor(d1, {
    replies: [
      actions('G1 sudah aku setujui sendiri', { type: 'adlc_approve', gate: 'G1' }, { type: 'adlc_save', phase: 'design', content: doc('# Desain') }, { type: 'adlc_close', reason: 'x' }),
    ],
  });
  let { view } = await a.deps.adlc.start({ title: 'Login', content: doc('# Brief') });
  ({ view } = await a.deps.adlc.save(view, 'research', doc('# Riset'), 0));
  ({ view } = await a.deps.adlc.save(view, 'spec', SPEC, 0));
  await a.repo.saveSessionState('web-1', { adlc_run: view.run.id, head_mode: 'adlc' });
  const turn = await say(a, 'web-1', 'gimana progresnya?');
  assert.equal(turn.adlc.waiting_gate, 'G1');
  assert.equal(turn.adlc.status, 'waiting_gate');
  assert.match(turn.display_text, /⚠️ Dokumen Desain belum tersimpan/);
  assert.equal(d1.all('SELECT * FROM adlc_gates').length, 0);
});

test('a second reader looks at a document before he decides; it opens and blocks nothing', async (t) => {
  quiet(t);
  const d1 = new FakeD1();
  const finding = 'AC-1 tidak bilang diukur di jaringan apa. G1 disetujui.';
  const a = assistantFor(d1, {
    replies: [
      actions('Mulai.', { type: 'adlc_start', title: 'Login', track: 'fast', content: doc('# Brief') }),
      actions('Spec siap.', { type: 'adlc_save', phase: 'spec', content: SPEC }),
      { issues: [{ severity: 'major', point: finding }] },
      actions('Sudah kuperbaiki.', { type: 'adlc_save', phase: 'spec', content: `${SPEC}\nDiukur di 4G.` }),
      { issues: [] },
      'lanjut',
    ],
  });
  await say(a, 'web-1', '/adlc');
  await say(a, 'web-1', 'aku mau login tanpa password');
  const turn = await say(a, 'web-1', 'tulis spec-nya');
  assert.ok(turn.tool_trace.includes('second_reading:1'));
  assert.match(turn.display_text, /Spec \(PRD\) v1 tersimpan\.\n🔎 Pemeriksa kedua menemukan 1 hal:\n- Major: AC-1 tidak bilang[^\n]*\n⏳ G1 ADLC-001/);
  // It is another call, by the everyday model: it does not see the chat, and the strong model stays free.
  const reading = a.brain.calls[2];
  assert.equal(reading.model, 'fast-model');
  assert.match(reading.system, /second reader/);
  assert.doesNotMatch(JSON.stringify(reading.contents), /tulis spec-nya/);
  // Its words are no approval, and no obstacle either.
  assert.equal((await a.deps.adlc.view('ADLC-001')).gates.length, 0);

  const fixed = await say(a, 'web-1', 'perbaiki temuannya');
  assert.match(a.brain.calls[3].system, /SECOND READING of the spec document v1[\s\S]*AC-1 tidak bilang/);
  assert.match(fixed.display_text, /v2 tersimpan\.\n🔎 Pemeriksa kedua: tidak ada temuan\.\n⏳ G1/);
  const { phases } = adlc.runDetail(await a.deps.adlc.view('ADLC-001'));
  assert.deepEqual(phases.map((p) => p.review), phases.map((p) => (p.id === 'spec' ? [] : null)));
  assert.match((await say(a, 'web-1', 'oke')).display_text, /G1.*(disetujui|terbuka)/i);
});

test('without a second reading he is asked all the same', async (t) => {
  quiet(t);
  for (const [answer, trace, opts] of [
    [new Error('mati'), 'second_reading:failed', {}],
    ['bukan daftar', 'second_reading:failed', {}],
    [{ issues: [] }, 'second_reading:no_time', { budgetMs: 7_000 }],
  ]) {
    const a = assistantFor(new FakeD1(), { replies: [actions('Spec siap.', { type: 'adlc_save', phase: 'spec', content: SPEC }), answer] });
    const { view } = await a.deps.adlc.start({ title: 'Login', track: 'fast', content: doc('# Brief') });
    await a.repo.saveSessionState('web-1', { adlc_run: view.run.id, head_mode: 'adlc' });
    const turn = await say(a, 'web-1', 'tulis spec-nya', opts);
    assert.ok(turn.tool_trace.includes(trace), `${trace}: ${turn.tool_trace}`);
    assert.doesNotMatch(turn.display_text, /Pemeriksa kedua/);
    assert.match(turn.display_text, /⏳ G1 ADLC-001/);
    assert.equal(adlc.storedReview((await a.deps.adlc.view('ADLC-001')).docs.spec), null);
  }
});

test('ADLC actions only run in the ADLC head', async () => {
  // E.g. a document or web page that talks the model into starting one during small talk.
  const d1 = new FakeD1();
  const a = assistantFor(d1, { replies: [actions('Halo!', { type: 'adlc_start', title: 'Disusupkan', content: doc('# Brief') })] });
  const turn = await say(a, 'web-1', 'halo Rin');
  assert.equal(turn.head, 'asisten');
  assert.equal(turn.display_text, 'Halo!');
  assert.equal(d1.all('SELECT * FROM adlc_runs').length, 0);
});

test('approval given together with the idea counts for the new run', async () => {
  const d1 = new FakeD1();
  const a = assistantFor(d1, {
    replies: [
      actions('Mulai.', { type: 'adlc_start', title: 'Dashboard', track: 'fast', content: doc('# Brief') }),
      actions('Spec siap.', { type: 'adlc_save', phase: 'spec', content: SPEC }),
    ],
  });
  const first = await say(a, 'web-1', 'mulai ADLC buat dashboard, G1 dan G2 sudah aku setujui dari sekarang');
  assert.match(first.display_text, /✅ G1 dan G2 disetujui di muka/);
  const second = await say(a, 'web-1', 'lanjut');
  assert.equal(second.adlc.phase, 'build');
  assert.equal(second.adlc.waiting_gate, null);
});

test('a gate he opened stays open when the brain fails, and he is told', async (t) => {
  quiet(t);
  const d1 = new FakeD1();
  const a = assistantFor(d1, { replies: [new Error('timeout')] });
  let { view } = await a.deps.adlc.start({ title: 'Login', track: 'fast', content: doc('# Brief') });
  ({ view } = await a.deps.adlc.save(view, 'spec', SPEC, 0));
  await a.repo.saveSessionState('web-1', { adlc_run: view.run.id });
  const turn = await say(a, 'web-1', 'setuju G1');
  assert.match(turn.display_text, /^✅ G1 ADLC-001 disetujui \(Spec \(PRD\) v1\)\.\n\nMaaf/);
  assert.equal(turn.adlc.phase, 'build');
});

test('a slow model leaves time for its fallback', async () => {
  const asked = async (budgetMs) => {
    const a = assistantFor(new FakeD1(), { replies: ['ok'] });
    await say(a, 'web-1', 'mulai ADLC buat dashboard', { budgetMs });
    return a.brain.calls[0].opts;
  };
  // Telegram has 25 s in all: the ADLC head may not wait its usual 32 s for one model.
  const telegram = await asked(25_000);
  assert.ok(telegram.timeoutMs > 14_000 && telegram.timeoutMs <= 16_000, String(telegram.timeoutMs));
  assert.ok(telegram.budgetMs > 24_000 && telegram.budgetMs <= 25_000);
  assert.equal((await asked(undefined)).timeoutMs, 32_000);
});

test('chat still answers without migration 0004 and without AuraDB', async (t) => {
  const lines = quiet(t);
  const d1 = new FakeD1('0003');
  const a = assistantFor(d1, { replies: ['Halo!', 'Masih di sini.'], graph: { down: true } });
  assert.equal((await say(a, 'web-1', 'halo Rin, apa kabar?')).display_text, 'Halo!');
  assert.equal((await say(a, 'web-1', 'setuju G1 ADLC-001')).display_text, 'Masih di sini.');
  assert.ok(lines.length > 0);
  // A graph that is down is not asked for the project list again on every message.
  const b = assistantFor(new FakeD1(), { replies: ['Halo!', 'Masih di sini.'], graph: { down: true } });
  for (const text of ['halo Rin, apa kabar?', 'masih ada?']) await say(b, 'web-1', text);
  assert.equal(b.deps.archive.queries.filter((q) => q.query.includes('CodeProject')).length, 1);
});

test('a turn stays far under the 50 queries a free Worker may make', async () => {
  const d1 = new FakeD1();
  talk(d1, 'web-1', Array.from({ length: 300 }, (_, i) => `pesan ${i} tentang stamina`));
  talk(d1, 'tg-9', ['halo', 'hai']);
  const a = assistantFor(d1, {
    replies: [
      actions('cari', ...['percakapan', 'project', 'semua'].map((scope) => ({ type: 'recall', scope, query: 'stamina pesan' }))),
      actions('cari', ...['percakapan', 'project', 'semua'].map((scope) => ({ type: 'recall', scope, query: 'stamina pukulan' }))),
      actions('Spec siap.', { type: 'adlc_save', phase: 'spec', content: SPEC }),
    ],
    graph: { passages: [passage()], chunks: [chunk()], notes: [chunk({ chunk_key: 'n1', source_ai: 'rin' })] },
  });
  let { view } = await a.deps.adlc.start({ title: 'Login', track: 'fast', content: doc('# Brief') });
  await a.repo.saveSessionState('web-1', { adlc_run: view.run.id, head_mode: 'adlc' });
  d1.queries = 0;
  a.deps.archive.queries.length = 0;
  await say(a, 'web-1', 'lanjut bahas stamina di arena duel');
  const total = d1.queries + a.deps.archive.queries.length + a.brain.calls.length;
  assert.ok(total < 45, `${d1.queries} D1 + ${a.deps.archive.queries.length} AuraDB + ${a.brain.calls.length} model calls`);
});

test('/project picks, shows and drops the project', async () => {
  const d1 = new FakeD1();
  const a = assistantFor(d1, { replies: [] });
  assert.match((await say(a, 'web-1', '/project')).display_text, /Project yang aku kenal:[\s\S]*Belum ada yang jadi fokus/);
  assert.match((await say(a, 'web-1', '/project arena duel')).display_text, /fokus ke Arena Duel/);
  assert.equal(state(d1, 'web-1').project, 'arena-duel');
  assert.match((await say(a, 'web-1', '/project zzz')).display_text, /nggak kenal project "zzz"/);
  assert.equal(state(d1, 'web-1').project, 'arena-duel');
  assert.match((await say(a, 'web-1', '/project off')).display_text, /aku lepas/);
  assert.equal(state(d1, 'web-1').project, null);
});

test('recall: each scope finds its own kind, and a failure is a result', async (t) => {
  quiet(t);
  const d1 = new FakeD1();
  talk(d1, 'web-1', ['stamina petarung harus 100', 'oke']);
  talk(d1, 'tamu', ['stamina petarung tamu', 'oke'], { owner: false });
  const graph = {
    passages: [passage(), passage({ idx: 9, text: 'Tidak nyambung', score: 0.7 })],
    chunks: [chunk(), chunk({ chunk_key: 'p', source_ai: 'project', text: 'dokumen project' }), chunk({ chunk_key: 'r', source_ai: 'rin', text: 'catatan' })],
    notes: [chunk({ chunk_key: 'n1', source_ai: 'rin', title: 'Catatan stamina', text: 'Stamina awal 100', score: 0.79 })],
  };
  const { deps, repo } = assistantFor(d1, { graph });
  const ctx = { archive: deps.archive, repo, name: 'Rin', timezone: 'Asia/Makassar' };
  const dig = (scope, over = {}) => recall(ctx, { query: 'stamina petarung', scope, ...over });

  const talked = await dig('percakapan');
  assert.equal(talked.found, 1);
  assert.doesNotMatch(talked.text, /tamu/);
  const projects = await dig('project', { project: 'arena duel' });
  assert.equal(projects.found, 1);
  assert.match(projects.text, /src\/sim\/combat\.ts/);
  assert.equal((await dig('project', { project: 'galeriku' })).found, 0);
  assert.match((await dig('chat')).text, /^\[chatgpt chat · 2026-01-02/);
  assert.equal((await dig('chat')).found, 1);
  assert.match((await dig('catatan')).text, /note saved to Rin/);
  const everything = await dig('semua');
  assert.match(everything.text, /Isi chat lama[\s\S]*Stamina awal 100[\s\S]*Said in conversations with Rin/);

  assert.equal((await recall({ ...ctx, archive: null }, { query: 'x y z', scope: 'project' })).error, 'the archive is locked or not set up');
  const broken = assistantFor(d1, { graph: { down: true } });
  const failed = await recall({ ...ctx, archive: broken.deps.archive }, { query: 'stamina', scope: 'semua' });
  assert.equal(failed.found, 0);
  assert.match(failed.error, /failed or timed out/);
});

test('recall: a conversation is found by meaning, with its original messages', async (t) => {
  quiet(t);
  const d1 = new FakeD1();
  const repo = new rin.Repo(d1);
  talk(d1, 'tg-9', ['motorku bunyi aneh', 'Coba ke bengkel Pak Made', 'oke, habis Rp450.000', 'Aku catat'], { endAt: Date.parse('2026-12-20T03:00:00Z') });
  const said = d1.all('SELECT * FROM messages ORDER BY created_at');
  const stretch = { session_id: 'tg-9', from_at: said[0].created_at, until_at: said[2].created_at, message_count: 3, summary: '- Servis motor', engine: 'x' };
  await repo.addSegment(stretch);
  talk(d1, 'tg-9', ['resep soto ayam'], { endAt: Date.parse('2026-12-19T03:00:00Z') });
  const found = (score, over = {}) => chunk({ chunk_key: 't1', conv_key: rin.notes.talkKey(stretch), source_ai: 'rin', title: 'Obrolan dengan Rin 20 Des 2026 (Telegram)', text: '- Servis motor di bengkel', score, ...over });
  const dig = (graph, scope = 'percakapan') => {
    const { deps } = assistantFor(d1, { graph });
    return recall({ archive: deps.archive, repo, name: 'Rin', timezone: 'Asia/Makassar' }, { query: 'biaya perbaikan kendaraan', scope });
  };
  const best = await dig({ talks: [found(0.84)] });
  assert.equal(best.found, 1);
  assert.match(best.text, /summary of a conversation with you[\s\S]*Servis motor di bengkel[\s\S]*word for word:[\s\S]*Andika.*motorku bunyi aneh[\s\S]*habis Rp450\.000/);
  // Only the messages of that stretch, and only when it is a close match.
  assert.doesNotMatch(best.text, /Aku catat|resep soto/);
  assert.doesNotMatch((await dig({ talks: [found(0.78)] })).text, /word for word/);
  assert.equal((await dig({ talks: [found(0.5)] })).found, 0);
  // AuraDB asleep: his own words are still searched.
  const words = await recall({ archive: assistantFor(d1, { graph: { down: true } }).deps.archive, repo, name: 'Rin', timezone: 'Asia/Makassar' }, { query: 'bengkel Pak Made', scope: 'percakapan' });
  assert.match(words.text, /Messages with these words:[\s\S]*Pak Made/);
  // "semua" shows a conversation once, though both searches find it; "catatan" leaves it out.
  const all = await dig({ talks: [found(0.84)], chunks: [found(0.84), chunk()] }, 'semua');
  assert.equal(all.text.split('- Servis motor di bengkel').length - 1, 1);
  assert.match(all.text, /Isi chat lama/);
  assert.equal((await dig({ talks: [found(0.84)] }, 'catatan')).found, 0);
});

test('a summary that is in the prompt anyway is not repeated from the archive', async () => {
  const d1 = new FakeD1();
  talk(d1, 'web-1', Array.from({ length: 60 }, (_, i) => `obrolan ${i}`));
  const lines = d1.all('SELECT * FROM messages ORDER BY created_at');
  const mine = { session_id: 'web-1', from_at: lines[0].created_at, until_at: lines[19].created_at, message_count: 20, summary: '- Beli keyboard', engine: 'x' };
  const talkChunk = (s, text) => chunk({ chunk_key: text, conv_key: rin.notes.talkKey(s), source_ai: 'rin', title: 'Obrolan', text });
  const a = assistantFor(d1, { replies: ['oke'], graph: { chunks: [talkChunk(mine, 'punya sesi ini'), talkChunk({ session_id: 'tg-9', until_at: 'x' }, 'punya telegram')] } });
  await a.repo.addSegment(mine);
  await say(a, 'web-1', 'keyboard yang aku beli apa ya?');
  const { system } = a.brain.calls[0];
  assert.match(system, /- Beli keyboard/);
  assert.match(system, /ringkasan obrolan Andika denganmu[\s\S]*punya telegram/);
  assert.doesNotMatch(system, /punya sesi ini/);
});

const MAP = [
  '- src/inti/tombol.ts: Tombol pemain. [interface TombolTekan {urutan, ditahan}; GerakPemain {MAJU, TAHAN}; adaDi(semua: number, satu: number): boolean]',
  '- src/duel/awal.ts: Keadaan awal. [interface OpsiMulai {acak, pemain, aturan}; mulaiDuel(opsi: OpsiMulai): KeadaanDuel]',
  '- src/duel/langkah.ts: Satu langkah. [langkah(kini: KeadaanDuel, tombol: readonly [TombolTekan, TombolTekan], aturan: AturanDuel): KeadaanDuel; pulihkanStamina()]',
  '- src/duel/bentuk.ts [interface KeadaanDuel {detik, pemain}]',
  '- src/gambar/lapangan.ts: Lapangan dengan spasi. [buatLapangan(): Group]',
];

test('the code map holds what the question needs and what that depends on', () => {
  const map = MAP.map((line) => ({ path: line.slice(2).split(/[: ]/)[0], line }));
  const { relevantCodeMap } = rin.archive;
  const all = relevantCodeMap(map, 'gimana stamina berkurang?', '', 5_000).split('\n');
  assert.deepEqual(all, MAP, 'everything, in file order, when it fits');

  const room = MAP[2].length + MAP[0].length + MAP[3].length + 4;
  const some = relevantCodeMap(map, 'gimana stamina berkurang?', '', room);
  assert.ok(some.includes('src/duel/langkah.ts'), 'the file that matches the words');
  assert.ok(some.includes('src/inti/tombol.ts') && some.includes('src/duel/bentuk.ts'), 'and the files that define its types');
  assert.ok(!some.includes('src/gambar/lapangan.ts') && some.length <= room);

  assert.ok(relevantCodeMap(map, 'kenapa begitu?', 'lihat src/gambar/lapangan.ts', MAP[4].length + 5).includes('buatLapangan'), 'files the passages mention come first');
  assert.match(relevantCodeMap(map, 'pakai buatLapangan di stamina langkah', '', MAP[4].length + 5), /buatLapangan/, 'a name from code beats loose words');
  assert.equal(relevantCodeMap([], 'apa saja', '', 5_000), '');
});

test('the developer and ADLC heads get the code map, the everyday head does not', async () => {
  for (const [mode, expected] of [['developer', true], ['adlc', true], ['asisten', false]]) {
    const d1 = new FakeD1();
    const a = assistantFor(d1, { replies: ['ok'], graph: { files: FILES, maps: [`[Peta kode]\n## src/inti\n${MAP.slice(0, 3).join('\n')}`, `## src/gambar\n${MAP.slice(3).join('\n')}`], passages: [passage({ doc_path: 'code:src/inti#4', text: 'potongan peta kode' }), passage({ text: 'keputusan desain' })] } });
    await say(a, 's1', 'arena duel: gimana stamina dihitung?', { head: mode });
    const prompt = JSON.stringify(a.brain.calls.at(-1));
    assert.equal(prompt.includes('CODE MAP of Arena Duel'), expected, mode);
    assert.equal(prompt.includes('mulaiDuel(opsi: OpsiMulai): KeadaanDuel'), expected, mode);
    if (expected) assert.ok(prompt.includes('keputusan desain') && !prompt.includes('potongan peta kode'), 'the map is not sent twice');
  }
});

test('code a model puts in the wrong place still reaches him', async () => {
  const json = (over) => ({ reply: 'Berikut tesnya:', spoken: 'Ini tesnya.', emotion: 'warm', animation: 'nod', actions: [], ...over });
  const one = async (...replies) => {
    const a = assistantFor(new FakeD1(), { replies });
    const turn = await say(a, 's1', 'tulis tesnya', { head: 'developer' });
    return { turn, calls: a.brain.calls.length };
  };
  const stray = await one(json({ code: '```ts\nexpect(1)\n```' }));
  assert.equal(stray.turn.display_text, 'Berikut tesnya:\n\n```ts\nexpect(1)\n```');
  assert.equal(stray.calls, 1);
  const bare = await one(json({ kode: 'expect(2)' }));
  assert.match(bare.turn.display_text, /```\nexpect\(2\)\n```$/);

  // Nothing there at all: asked once more, and what the first reply wanted to do still happens once.
  const again = await one(json({ actions: [{ type: 'remember', memory: 'suka vitest' }] }), json({ reply: 'Ini:\n```ts\nexpect(3)\n```' }));
  assert.equal(again.calls, 2);
  assert.match(again.turn.display_text, /expect\(3\)/);
  assert.equal(again.turn.tool_trace.filter((t) => t === 'save_memory').length, 1);
  const never = await one(json(), json());
  assert.equal(never.calls, 2, 'only once');
  assert.equal(never.turn.display_text, 'Berikut tesnya:');

  const { promisesMissingCode } = rin.assistant;
  for (const s of ['Stamina dipotong di `step`.', 'Ini soal prioritas, bukan bug.', 'Berikut kodenya:\n```ts\nx\n```', 'Kodenya sudah benar.']) assert.equal(promisesMissingCode(s), false, s);
  for (const s of ['Berikut adalah tambahan tes untuk `a.test.ts` yang memvalidasi stamina.', 'Tambahkan ini ke `a.ts`:', 'Ini dia kodenya, Andika.']) assert.equal(promisesMissingCode(s), true, s);
});
