import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PROJECTS, rin } from './support.mjs';

const { asHeadMode, parseHeadCommand, routeHead } = rin.heads;
const { findProject, matchProjects } = rin.archive;

const route = (text, over = {}) =>
  routeHead({ mode: 'auto', text, owner: true, projectMentioned: matchProjects(text, PROJECTS).length > 0, ...over });

test('auto mode picks the head from the message', () => {
  const cases = {
    asisten: [
      'Rin, prioritas hari ini apa?',
      'ingatkan aku deploy galeriku jam 5',
      'besok ingetin aku push kode ke repo arena duel',
      'tolong terjemahkan kalimat ini ke Inggris',
      'cari kurs dolar hari ini',
      'aku capek banget hari ini',
      'jadwalkan meeting sama tim jam 3',
      'resep nasi goreng dong',
    ],
    developer: [
      'kenapa stamina di arena duel turun cepat banget?',
      'TypeError: Cannot read properties of undefined (reading "map")',
      'ini kenapa error ya:\n```ts\nconst a = b.c\n```',
      'gimana cara npm run build biar lebih cepat',
      'refactor fungsi ini dong',
      'src/App.tsx itu isinya apa?',
      'project rin pakai database apa?',
      'bikin endpoint baru buat backend galeriku',
    ],
    adlc: [
      'mulai ADLC buat fitur login',
      'ADLC-003 sampai mana?',
      'bikin PRD buat dashboard toko',
      'setuju G1',
      'buatkan spec untuk halaman checkout',
      'mulai project baru: aplikasi kasir',
      'acceptance criteria-nya apa aja?',
    ],
  };
  for (const [head, texts] of Object.entries(cases)) {
    for (const text of texts) assert.equal(route(text).head, head, text);
  }
});

test('a short follow-up stays with the head that answered last, but not for long', () => {
  const now = Date.parse('2026-12-23T10:00:00Z');
  const before = (minutes) => new Date(now - minutes * 60_000).toISOString();
  assert.deepEqual(route('terus gimana?', { lastHead: 'developer', lastHeadAt: before(5), now }), { head: 'developer', reason: 'follow_up' });
  assert.deepEqual(route('lanjut', { lastHead: 'adlc', lastHeadAt: before(20), now }), { head: 'adlc', reason: 'follow_up' });
  assert.equal(route('terus gimana?', { lastHead: 'developer', lastHeadAt: before(90), now }).head, 'asisten');
  // An errand leaves the head even right after code talk.
  assert.equal(route('ingetin aku makan jam 12', { lastHead: 'developer', lastHeadAt: before(1), now }).head, 'asisten');
  assert.equal(route('terus gimana?', { lastHead: 'developer', lastHeadAt: null, now }).head, 'asisten');
});

test('a pinned head answers everything', () => {
  assert.deepEqual(route('resep nasi goreng dong', { mode: 'developer' }), { head: 'developer', reason: 'pinned' });
  assert.deepEqual(route('TypeError: x is not a function', { mode: 'asisten' }), { head: 'asisten', reason: 'pinned' });
});

test('guests never get the ADLC head', () => {
  assert.equal(route('mulai ADLC buat fitur login', { owner: false }).head, 'asisten');
  assert.equal(route('halo', { owner: false, mode: 'adlc' }).head, 'asisten');
  assert.equal(route('lanjut', { owner: false, lastHead: 'adlc', lastHeadAt: new Date().toISOString() }).head, 'asisten');
  assert.equal(route('refactor fungsi ini dong', { owner: false }).head, 'developer');
});

test('switch phrases change the mode and keep the rest of the message', () => {
  const cases = [
    ['/dev', 'developer', ''],
    ['/dev kenapa build gagal?', 'developer', 'kenapa build gagal?'],
    ['/adlc@rin_bot', 'adlc', ''],
    ['/asisten', 'asisten', ''],
    ['/auto', 'auto', ''],
    ['mode developer', 'developer', ''],
    ['Mode Developer.', 'developer', ''],
    ['ganti ke mode asisten', 'asisten', ''],
    ['balik ke asisten dulu ya', 'asisten', ''],
    ['Rin, pindah ke mode ADLC dulu: aku mau bikin aplikasi kasir', 'adlc', 'aku mau bikin aplikasi kasir'],
    ['jadi developer dulu dong, kenapa ini error?', 'developer', 'kenapa ini error?'],
    ['hai rin, pakai kepala developer', 'developer', ''],
    ['mode otomatis aja', 'auto', ''],
    ['kembali ke mode normal', 'auto', ''],
  ];
  for (const [text, mode, rest] of cases) assert.deepEqual(parseHeadCommand(text), { mode, rest }, text);
});

test('talk about modes and roles is not a command', () => {
  for (const text of [
    'cara aktifkan mode developer di Android',
    'jadi developer itu susah ya',
    'asisten',
    'developer',
    'aku mau jadi developer',
    'biasa',
    'ubah mode developer jadi default di HP gimana?',
    'dev server-nya mati',
    'auto',
    '/tasks',
    '/normal',
    'normal aja sih',
    'mode developer di Chrome ada di mana?',
  ]) {
    assert.equal(parseHeadCommand(text), null, text);
  }
});

test('"Rin" is the assistant; the project called RIN needs a cue', () => {
  const slugs = (text) => matchProjects(text, PROJECTS).map((p) => p.slug);
  assert.deepEqual(slugs('Rin, prioritas hari ini apa?'), []);
  assert.deepEqual(slugs('rin tolong bantu aku'), []);
  assert.deepEqual(slugs('project rin pakai database apa?'), ['virtual-assisten']);
  assert.deepEqual(slugs('di kodenya Rin, cron-nya di mana?'), ['virtual-assisten']);
  assert.deepEqual(slugs('arenaduel sama galeriku mana yang lebih berat?'), ['arena-duel', 'galeriku']);
  assert.deepEqual(slugs('Arena-Duel udah rilis?'), ['arena-duel']);
  assert.deepEqual(slugs('server markas 4100 mati'), ['markas-4100']);
  assert.deepEqual(slugs('aku nonton cage fight'), []);
});

test('a project is found the way he would type it', () => {
  const slug = (ref) => findProject(ref, PROJECTS)?.slug;
  assert.equal(slug('Arena Duel'), 'arena-duel');
  assert.equal(slug('arenaduel'), 'arena-duel');
  assert.equal(slug('rin'), 'virtual-assisten');
  assert.equal(slug('lumbung'), 'lumbung-data');
  assert.equal(slug('markas'), 'markas-4100');
  assert.equal(slug('cla'), undefined);
  assert.equal(slug(''), undefined);
  assert.equal(slug('tidak ada'), undefined);
});

test('unknown modes are refused', () => {
  assert.equal(asHeadMode('Developer '), 'developer');
  assert.equal(asHeadMode('admin'), null);
  assert.equal(asHeadMode(7), null);
});
