import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FakeD1, quiet, rin, talk } from './support.mjs';

const { MAX_WINDOW_MESSAGES, STRETCH_MESSAGES, WINDOW_MESSAGES, clipWindow, loadThread, memoryLines, pickSegments, pickStretch, pickWindow, rankMemories, searchTerms, threadBlock } =
  rin.context;

const memory = (content, importance = 3, category = 'fact') => ({ id: content, category, content, importance, tags: '[]', source: 'chat', created_at: '2026-12-01T00:00:00Z' });

test('memories: every one fits the prompt, far past the old limit of 30', () => {
  const memories = Array.from({ length: 45 }, (_, i) => memory(`Fakta nomor ${i} tentang Andika`, 5 - (i % 5)));
  const { shown, hidden } = rankMemories(memories, 'apa kabar?');
  assert.equal(shown.length, 45);
  assert.equal(hidden, 0);
});

test('memories: when space runs out, lessons and what the message is about stay', () => {
  const filler = Array.from({ length: 80 }, (_, i) => memory(`Catatan panjang ${i} ${'x'.repeat(200)}`, 4));
  const allergy = memory('Andika alergi kacang mede sejak kecil', 2);
  const lesson = memory('Jangan jawab panjang kalau ditanya jam', 1, 'lesson');
  const { shown, hidden } = rankMemories([...filler, allergy, lesson], 'aku boleh makan kacang mede nggak?', 6_000);
  assert.equal(shown[0], lesson);
  assert.equal(shown[1], allergy);
  assert.equal(shown.length + hidden, 82);
  assert.ok(hidden > 0);
  const lines = memoryLines([...filler, allergy, lesson], 'kacang mede', 6_000);
  assert.match(lines, new RegExp(`\\+${hidden} more memories`));
  assert.ok(lines.length < 6_300);
});

test('search words: filler is dropped, endings are cut, numbers come first', () => {
  assert.deepEqual(searchTerms('Rin, tadi aku bilang nomor resinya berapa ya?').sort(), ['nomor', 'resi']);
  assert.equal(searchTerms('kode booking hotelku ABC1234 kapan?')[0], 'abc1234');
  assert.deepEqual(searchTerms('apa itu?'), []);
  assert.ok(searchTerms('satu dua tiga empat lima enam tujuh delapan sembilan').length <= 6);
});

const message = (i, at = i) => ({ id: `m${i}`, session_id: 's', role: i % 2 ? 'assistant' : 'user', content: `pesan ${i}`, emotion: '', animation: '', created_at: new Date(Date.UTC(2026, 11, 1) + at * 60_000).toISOString() });

test('every message is always summarised or in the window, however the cron falls', () => {
  // A conversation grows one message at a time; the cron comes by every `every` messages and does
  // up to 3 stretches, like summariseStretches. Up to 31 messages between two runs nothing is lost.
  for (const every of [1, 7, 25, 31]) {
    const all = [];
    const segments = [];
    const coveredUntil = () => segments.at(-1)?.until_at ?? '';
    for (let i = 0; i < 400; i++) {
      all.push(message(i));
      const window = pickWindow(all.slice(-MAX_WINDOW_MESSAGES), coveredUntil() || null);
      const lost = all.filter((m) => m.created_at > coveredUntil() && m.created_at < window[0].created_at);
      assert.equal(lost.length, 0, `cron every ${every}, message ${i}`);
      assert.ok(window.length >= Math.min(WINDOW_MESSAGES, all.length));
      for (let run = 0; i % every === 0 && run < 3; run++) {
        const open = all.filter((m) => m.created_at > coveredUntil());
        const stretch = pickStretch(open.slice(0, STRETCH_MESSAGES + 1), open.length);
        if (stretch.length === 0) break;
        segments.push({ from_at: stretch[0].created_at, until_at: stretch.at(-1).created_at, n: stretch.length });
      }
    }
    for (let i = 1; i < segments.length; i++) assert.ok(segments[i].from_at > segments[i - 1].until_at);
    assert.ok(segments.length > 5);
    const summarised = segments.reduce((n, s) => n + s.n, 0);
    assert.equal(summarised, all.filter((m) => m.created_at <= coveredUntil()).length);
  }
});

test('a stretch never splits messages with the same timestamp', () => {
  // 40 would cut between messages 39 and 40, which arrived in the same millisecond.
  const open = Array.from({ length: 80 }, (_, i) => message(i, i === 40 ? 39 : i));
  const stretch = pickStretch(open);
  assert.equal(stretch.at(-1).id, 'm38');
  assert.deepEqual(pickStretch(open.slice(0, WINDOW_MESSAGES + 19)), []);
});

test('a window that is too long shortens the oldest messages, not the newest', () => {
  const rows = [{ content: 'a'.repeat(900) }, { content: 'b'.repeat(900) }, { content: 'c'.repeat(900) }];
  const out = clipWindow(rows, 1_900);
  assert.equal(out[2].content.length, 900);
  assert.equal(out[1].content.length, 900);
  assert.ok(out[0].content.length < 450);
  assert.match(out[0].content, /dipotong/);
});

test('stretches: the newest plus older ones about the same thing, in order', () => {
  const segments = Array.from({ length: 12 }, (_, i) => ({
    session_id: 's',
    from_at: `2026-11-${String(i + 1).padStart(2, '0')}`,
    until_at: `2026-11-${String(i + 1).padStart(2, '0')}T12`,
    message_count: 40,
    summary: `- ${i === 1 ? 'Nomor resi paket keyboard JX998' : `Obrolan ${i}`} ${'.'.repeat(900)}`,
    engine: null,
    created_at: '',
  }));
  const shown = pickSegments(segments, 'nomor resi keyboard kemarin apa?', 4_000);
  assert.ok(shown.includes(segments[1]));
  assert.ok(shown.includes(segments[11]));
  assert.ok(shown.reduce((n, s) => n + s.summary.length, 0) <= 4_000);
  assert.deepEqual(shown, [...shown].sort((a, b) => a.until_at.localeCompare(b.until_at)));
});

test('a long conversation: the window, summaries, echoes and other devices reach the owner', async () => {
  const d1 = new FakeD1();
  const repo = new rin.Repo(d1);
  const lines = Array.from({ length: 200 }, (_, i) => `obrolan biasa ${i}`);
  lines[10] = 'nomor resi paket keyboard aku JX998877';
  lines[150] = 'kopi di Ubud enak';
  talk(d1, 'web-1', lines);
  talk(d1, 'tg-9', ['dari telegram: servis motor hari Sabtu', 'oke, aku catat'], { endAt: Date.now() - 3_600_000 });
  talk(d1, 'orang-lain', ['nomor resi rahasia tamu', 'hm'], { owner: false });
  await repo.addMessage('web-1', 'user', 'nomor resi keyboard aku berapa ya?');

  const before = await loadThread(repo, 'web-1', 'nomor resi keyboard aku berapa ya?', true);
  assert.equal(before.window.length, MAX_WINDOW_MESSAGES);
  assert.equal(before.waiting, 120);
  assert.deepEqual(before.echoes.map((m) => m.content), ['nomor resi paket keyboard aku JX998877']);
  assert.deepEqual(before.others.map((o) => o.session_id), ['tg-9']);
  assert.notEqual(before.window.at(-1).content, 'nomor resi keyboard aku berapa ya?');

  const all = d1.all("SELECT * FROM messages WHERE session_id = 'web-1' ORDER BY created_at");
  await repo.addSegment({ session_id: 'web-1', from_at: all[0].created_at, until_at: all[165].created_at, message_count: 166, summary: '- Paket keyboard, resi JX998877', engine: 'x' });
  const after = await loadThread(repo, 'web-1', 'nomor resi keyboard aku berapa ya?', true);
  assert.equal(after.window[0].content, 'obrolan biasa 166');
  assert.equal(after.waiting, 0);
  const block = threadBlock(after, 'nomor resi keyboard', { name: 'Rin', timezone: 'Asia/Makassar' });
  assert.match(block, /summaries of 166 older messages/);
  assert.match(block, /JX998877/);
  assert.match(block, /Telegram.*\n.*servis motor/);
  assert.doesNotMatch(block, /rahasia tamu/);
});

test('guests get the plain window and nothing else', async () => {
  const d1 = new FakeD1();
  const repo = new rin.Repo(d1);
  talk(d1, 'tamu', Array.from({ length: 100 }, (_, i) => `pesan ${i}`), { owner: false });
  talk(d1, 'web-1', ['rahasia Andika', 'oke']);
  const thread = await loadThread(repo, 'tamu', 'rahasia pesan', false);
  assert.equal(thread.window.length, WINDOW_MESSAGES);
  assert.deepEqual([thread.segments, thread.echoes, thread.others, thread.waiting], [[], [], [], 0]);
});

test('without migration 0004 the thread is just the window', async (t) => {
  const lines = quiet(t);
  const d1 = new FakeD1('0003');
  const repo = new rin.Repo(d1);
  talk(d1, 'web-1', Array.from({ length: 100 }, (_, i) => `pesan ${i}`));
  const thread = await loadThread(repo, 'web-1', 'halo', true);
  assert.equal(thread.window.length, MAX_WINDOW_MESSAGES);
  assert.deepEqual(thread.segments, []);
  assert.ok(lines.some((l) => l.includes('session_segments')));
});

test('keyword search survives wildcards, long words and other alphabets', async () => {
  const d1 = new FakeD1();
  const repo = new rin.Repo(d1);
  talk(d1, 'web-1', ['diskon 100% untuk kode under_score', 'oke', 'ヴァーチャルアシスタントの設計書について話した', 'baik', `x${'panjang'.repeat(20)}`, 'ya']);
  const find = async (...terms) => (await repo.searchMessages({ terms, limit: 5 })).map((m) => m.content);
  assert.deepEqual(await find('100%'), ['diskon 100% untuk kode under_score']);
  assert.deepEqual(await find('r_s'), ['diskon 100% untuk kode under_score']);
  assert.deepEqual(await find('%'), ['diskon 100% untuk kode under_score']);
  assert.equal((await find('ヴァーチャルアシスタントの設計書について話した')).length, 1);
  assert.equal((await find('panjang'.repeat(20))).length, 1);
  assert.deepEqual(await find(), []);
});
