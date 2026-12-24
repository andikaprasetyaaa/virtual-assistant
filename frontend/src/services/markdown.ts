/**
 * The small part of Markdown Rin's answers and ADLC documents use, as plain data. RichText.tsx
 * turns it into React elements, so nothing in a reply can ever become HTML.
 */
export type MdBlock =
  | { type: 'heading'; level: number; text: string }
  | { type: 'paragraph'; text: string }
  | { type: 'code'; lang: string; code: string }
  | { type: 'list'; items: Array<{ depth: number; marker: string; checked: boolean | null; text: string }> }
  | { type: 'quote'; text: string }
  | { type: 'table'; header: string[]; rows: string[][] }
  | { type: 'rule' };

const FENCE = /^(\s*)(```+|~~~+)\s*([\w+#./-]*)[^`]*$/;
const HEADING = /^(#{1,6})\s+(.+?)\s*#*$/;
const LIST_ITEM = /^(\s*)([-*+•]|\d{1,3}[.)])\s+(.*)$/;
const RULE = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/;
const TABLE_RULE = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;

function cells(line: string): string[] {
  const inner = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return inner.split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));
}

export function parseMarkdown(source: string): MdBlock[] {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const blocks: MdBlock[] = [];
  let paragraph: string[] = [];
  const flush = () => {
    const text = paragraph.join('\n').trim();
    if (text) blocks.push({ type: 'paragraph', text });
    paragraph = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    const fence = FENCE.exec(line);
    if (fence) {
      flush();
      const [, indent, mark, lang] = fence;
      const code: string[] = [];
      // A reply cut off by its length limit has no closing fence: the rest is still code.
      for (i++; i < lines.length; i++) {
        const closing = lines[i].trim();
        if (closing.startsWith(mark) && closing.replaceAll(mark[0], '') === '') break;
        code.push(indent && lines[i].startsWith(indent) ? lines[i].slice(indent.length) : lines[i]);
      }
      blocks.push({ type: 'code', lang: lang.toLowerCase(), code: code.join('\n') });
      continue;
    }

    if (!line.trim()) {
      flush();
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      flush();
      blocks.push({ type: 'heading', level: heading[1].length, text: heading[2] });
      continue;
    }

    if (RULE.test(line)) {
      flush();
      blocks.push({ type: 'rule' });
      continue;
    }

    if (line.includes('|') && TABLE_RULE.test(lines[i + 1] ?? '') && (lines[i + 1] ?? '').includes('|')) {
      flush();
      const header = cells(line);
      const rows: string[][] = [];
      for (i += 2; i < lines.length && lines[i].includes('|') && lines[i].trim(); i++) rows.push(cells(lines[i]));
      i--;
      blocks.push({ type: 'table', header, rows });
      continue;
    }

    if (LIST_ITEM.test(line)) {
      flush();
      const items: Extract<MdBlock, { type: 'list' }>['items'] = [];
      const indents: number[] = [];
      for (; i < lines.length; i++) {
        const item = LIST_ITEM.exec(lines[i]);
        if (item && !RULE.test(lines[i])) {
          const indent = item[1].replace(/\t/g, '    ').length;
          while (indents.length && indents[indents.length - 1] > indent) indents.pop();
          if (!indents.length || indents[indents.length - 1] < indent) indents.push(indent);
          const box = /^\[([ xX])\]\s+(.*)$/.exec(item[3]);
          items.push({
            depth: Math.min(indents.length - 1, 4),
            marker: /\d/.test(item[2]) ? item[2] : '•',
            checked: box ? box[1] !== ' ' : null,
            text: box ? box[2] : item[3],
          });
          continue;
        }
        // An indented line without a marker belongs to the item above it.
        if (lines[i].trim() && /^\s{2,}/.test(lines[i]) && !FENCE.test(lines[i])) {
          items[items.length - 1].text += `\n${lines[i].trim()}`;
          continue;
        }
        break;
      }
      i--;
      blocks.push({ type: 'list', items });
      continue;
    }

    if (/^\s*>/.test(line)) {
      flush();
      const quote: string[] = [];
      for (; i < lines.length && /^\s*>/.test(lines[i]); i++) quote.push(lines[i].replace(/^\s*>\s?/, ''));
      i--;
      blocks.push({ type: 'quote', text: quote.join('\n').trim() });
      continue;
    }

    paragraph.push(line);
  }
  flush();
  return blocks;
}

export type MdInline =
  | { type: 'text'; text: string }
  | { type: 'code'; text: string }
  | { type: 'strong'; text: string }
  | { type: 'em'; text: string }
  | { type: 'link'; text: string; href: string };

/**
 * `code`, **bold**, *italic*, [text](https://…) and bare links. Links are http(s) only.
 * Single underscores stay as they are: file and variable names are full of them.
 */
const INLINE =
  /(?<code>`+)(?<codeText>[^`]|[^`][\s\S]*?[^`])\k<code>(?!`)|\*\*(?<strong>\S(?:[\s\S]*?\S)?)\*\*|(?<![*\w])\*(?<em>[^\s*](?:[^*\n]*[^\s*])?)\*(?![*\w])|\[(?<label>[^\]\n]+)\]\((?<href>https?:\/\/[^\s)]+)\)|(?<url>https?:\/\/[^\s<>"'`]+)/g;

/** Splits off the punctuation (and unbalanced closing brackets) that directly follows a URL. */
function splitTrailing(raw: string): [string, string] {
  let href = raw;
  let tail = '';
  const count = (s: string, ch: string) => s.split(ch).length - 1;
  while (href.length > 0) {
    const ch = href[href.length - 1];
    const unbalanced = (ch === ')' && count(href, '(') < count(href, ')')) || (ch === ']' && count(href, '[') < count(href, ']'));
    if (!'.,;:!?*'.includes(ch) && !unbalanced) break;
    tail = ch + tail;
    href = href.slice(0, -1);
  }
  return [href, tail];
}

export function parseInline(text: string): MdInline[] {
  const out: MdInline[] = [];
  const plain = (s: string) => {
    if (!s) return;
    const last = out[out.length - 1];
    if (last?.type === 'text') last.text += s;
    else out.push({ type: 'text', text: s });
  };
  let at = 0;
  for (const m of text.matchAll(INLINE)) {
    plain(text.slice(at, m.index));
    at = m.index + m[0].length;
    const g = m.groups ?? {};
    if (g.codeText !== undefined) out.push({ type: 'code', text: g.codeText });
    else if (g.strong !== undefined) out.push({ type: 'strong', text: g.strong });
    else if (g.em !== undefined) out.push({ type: 'em', text: g.em });
    else if (g.href !== undefined) out.push({ type: 'link', text: g.label, href: g.href });
    else {
      const [href, tail] = splitTrailing(g.url);
      out.push({ type: 'link', text: href, href });
      plain(tail);
    }
  }
  plain(text.slice(at));
  return out;
}

const inlineText = (text: string): string =>
  parseInline(text)
    .map((part) => (part.type === 'strong' || part.type === 'em' ? inlineText(part.text) : part.text))
    .join('');

/** Reading text without marks, code blocks or tables: for captions and for the voice. */
export function plainText(source: string): string {
  return parseMarkdown(source)
    .map((b) => {
      if (b.type === 'heading' || b.type === 'paragraph' || b.type === 'quote') return inlineText(b.text);
      if (b.type === 'list') return b.items.map((it) => `${b.items.length > 1 && it.marker !== '•' ? `${it.marker} ` : ''}${inlineText(it.text)}`).join('\n');
      return '';
    })
    .filter(Boolean)
    .join('\n');
}
