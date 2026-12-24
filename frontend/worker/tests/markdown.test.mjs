/** The web app's reader for Rin's Markdown (src/services/markdown.ts). */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rin } from './support.mjs';

const { parseMarkdown, parseInline, plainText } = rin.markdown;
const types = (s) => parseMarkdown(s).map((b) => b.type);

test('an answer with prose, code, a list and a table becomes blocks in order', () => {
  const blocks = parseMarkdown(
    ['## Rencana', 'Baris satu', 'baris dua', '', '```ts', 'const a = 1;', '', '  if (a) {}', '```', '1. Pertama', '2. Kedua', '   - anak', '', '| A | B |', '|---|:-:|', '| 1 | x \\| y |', '', '> kutipan', '---'].join('\n'),
  );
  assert.deepEqual(blocks.map((b) => b.type), ['heading', 'paragraph', 'code', 'list', 'table', 'quote', 'rule']);
  assert.equal(blocks[1].text, 'Baris satu\nbaris dua', 'single line breaks stay, as in chat');
  assert.deepEqual(blocks[2], { type: 'code', lang: 'ts', code: 'const a = 1;\n\n  if (a) {}' });
  assert.deepEqual(blocks[3].items.map((i) => [i.depth, i.marker, i.text]), [[0, '1.', 'Pertama'], [0, '2.', 'Kedua'], [1, '•', 'anak']]);
  assert.deepEqual(blocks[4].rows, [['1', 'x | y']]);
});

test('markup inside code is never read as markup', () => {
  assert.deepEqual(types('```\n# not a heading\n| a | b |\n|---|---|\n- no list\n```'), ['code']);
  assert.deepEqual(parseInline('pakai `**kwargs` dan `a_b`'), [
    { type: 'text', text: 'pakai ' },
    { type: 'code', text: '**kwargs' },
    { type: 'text', text: ' dan ' },
    { type: 'code', text: 'a_b' },
  ]);
});

test('a reply cut off inside a code block still shows the code', () => {
  assert.deepEqual(parseMarkdown('Ini:\n```py\nprint(1)\nprint(2)'), [
    { type: 'paragraph', text: 'Ini:' },
    { type: 'code', lang: 'py', code: 'print(1)\nprint(2)' },
  ]);
});

test('ordinary chat text is left alone', () => {
  for (const s of ['snake_case_name dan __init__.py', '2 * 3 * 4 = 24', 'harga 5*10 atau 5 *kali* lipat?', 'a | b tanpa tabel']) {
    const text = parseInline(s).map((p) => p.text).join('');
    assert.equal(text.replaceAll('*', ''), s.replaceAll('*', ''));
    assert.deepEqual(types(s), ['paragraph']);
  }
  assert.deepEqual(parseInline('2 * 3 * 4 = 24'), [{ type: 'text', text: '2 * 3 * 4 = 24' }]);
});

test('only http(s) links become links, without the sentence punctuation', () => {
  assert.deepEqual(parseInline('Lihat https://a.id/x_(y)). Ok'), [
    { type: 'text', text: 'Lihat ' },
    { type: 'link', text: 'https://a.id/x_(y)', href: 'https://a.id/x_(y)' },
    { type: 'text', text: '). Ok' },
  ]);
  assert.deepEqual(parseInline('[docs](https://a.id/b)'), [{ type: 'link', text: 'docs', href: 'https://a.id/b' }]);
  for (const s of ['[x](javascript:alert(1))', '[x](data:text/html,1)', '<img src=x onerror=alert(1)>', '[x]( javascript:1)']) {
    assert.ok(parseInline(s).every((p) => p.type !== 'link'), s);
    assert.equal(parseInline(s).map((p) => p.text).join(''), s, 'shown as the text it is');
  }
});

test('captions and the voice get sentences, not marks or code', () => {
  assert.equal(plainText('## Hasil\n**Aman**, lihat `a.ts`.\n\n```ts\nx()\n```\n- satu\n- dua'), 'Hasil\nAman, lihat a.ts.\nsatu\ndua');
  assert.equal(plainText('```ts\nx()\n```'), '');
});

test('hostile input is read in reasonable time', () => {
  const started = performance.now();
  for (const s of ['*'.repeat(20_000), '`'.repeat(20_000), '['.repeat(20_000), '**a'.repeat(7_000), '|'.repeat(20_000), '- '.repeat(10_000), '`a'.repeat(10_000)]) {
    parseMarkdown(s);
    parseInline(s);
  }
  const ms = performance.now() - started;
  assert.ok(ms < 2_000, `took ${Math.round(ms)} ms`);
});
