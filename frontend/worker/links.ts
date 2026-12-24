/**
 * Which links Rin may open by herself.
 *
 * She reads text strangers can write (web pages) in the same turn in which she can dig
 * in Andika's private archive. A link the model makes up could carry what she found to any server, so
 * only links that existed before the model spoke are opened: the ones in Andika's own messages, and
 * the sources a web search returned. Links found inside a page do not count.
 *
 * On a call she can also open addresses on his Mac or phone ("buka YouTube, cari lagu lofi"). There an
 * address made only of his own words is fine too: it carries nothing he did not just say.
 */
import { safeHttpUrl } from './research';
import type { ResearchResult } from './research';

const MAX_TOKEN_CHARS = 2_000;
const MAX_LINKS_PER_TEXT = 100;
const DOMAIN = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}(?=[/:?#]|$)/i;

/** The same page written in another way gives the same key; another path or query does not. */
function keyOf(raw: string): string | null {
  const url = safeHttpUrl(raw);
  if (!url) return null;
  const host = url.host.toLowerCase().replace(/^www\./, '');
  return `${host}${url.pathname.replace(/\/+$/, '')}${url.search}`;
}

/** Links in a message: with or without https://, and without the punctuation around them. */
export function linksIn(text: string): string[] {
  const found: string[] = [];
  for (const token of text.split(/[\s<>"'`|]+/)) {
    if (found.length >= MAX_LINKS_PER_TEXT) break;
    if (!token.includes('.') || token.length > MAX_TOKEN_CHARS) continue;
    const at = token.search(/https?:\/\//i);
    const start = at >= 0 ? token.slice(at) : token.replace(/^[([{*_~]+/, '');
    if (at < 0 && !DOMAIN.test(start)) continue;
    const link = start.replace(/[.,;:!?*_~]+$/, '');
    found.push(link);
    // "(lihat https://example.com/a)" or a Markdown link: the bracket is not part of it.
    const open = link.replace(/[)\]}]+[.,;:!?]*.*$/, '');
    if (open !== link) found.push(open);
  }
  return found;
}

export const LINK_REFUSED =
  'Not opened: only links Andika wrote himself, or sources that web_search returned, can be opened. Search for the page with web_search first, or ask him for the link.';

export class KnownLinks {
  /** key -> the link as it was given; that one is opened, not the model's spelling of it. */
  private readonly links = new Map<string, string>();

  /** Links in something Andika wrote or said. Never pass text from a page, an archive or a model. */
  addText(text: string): this {
    for (const link of linksIn(text)) this.add(link);
    return this;
  }

  addSources(results: ResearchResult[]): this {
    for (const r of results) if (r.ok && r.kind === 'web_search') for (const s of r.sources) this.add(s.url);
    return this;
  }

  /** The known link this one stands for, or null when Rin may not open it. */
  resolve(raw: string): string | null {
    const key = keyOf(raw);
    return key === null ? null : (this.links.get(key) ?? null);
  }

  /** May Rin open this address on his device? `said`: his words in the turn that asks for it. */
  allowsOnDevice(raw: string, said: string): boolean {
    if (this.resolve(raw) !== null) return true;
    let url: URL;
    try {
      url = new URL(raw.trim());
    } catch {
      return false;
    }
    // Maps and music: what is looked up there reaches nobody else.
    if (HIS_APPS.test(url.protocol)) return true;
    const isHis = hisWords(said);
    const path = decoded(`${url.pathname}${url.search}${url.hash}`);
    const rest = wordsIn(path);
    // A draft can be sent with one more key press, so its text and its recipient are his own words too.
    // "Telepon ibu": the number is in his contacts.
    if (url.protocol === 'tel:' && /^\+?\d{3,15}$/.test(url.pathname) && CALL_WORDS.test(said)) return true;
    if (!isPlain(path, said) || ENCODED_LETTER.test(url.href)) return false;
    if (DRAFT_SCHEMES.test(url.protocol)) {
      return wordsIn(decoded(url.host)).concat(rest).every((word) => DRAFT_WORDS.has(word) || isHis(word));
    }
    if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.port) return false;
    const host = url.hostname.toLowerCase();
    // The ending (.com, .id) says nothing, but every part of a number like 192.168.1.1 does.
    const labels = host.split('.');
    if (!/^\d+$/.test(labels.at(-1)!)) labels.pop();
    const names = labels.filter((label) => !SUBDOMAINS.has(label));
    const named = KNOWN_SITES.test(host) || (names.length > 0 && names.every((label) => isHis(label) && !/^(google|youtube|wikipedia)$/.test(label)));
    // On a site of somebody else even a row of ordinary address words could spell something out.
    let free = KNOWN_SITES.test(host) ? Infinity : MAX_FREE_WORDS;
    return named && labels.length - names.length <= MAX_FREE_LABELS && rest.every((word) => (ADDRESS_WORDS.has(word) && free-- > 0) || isHis(word));
  }

  private add(raw: string): void {
    const key = keyOf(raw);
    if (key && !this.links.has(key)) this.links.set(key, raw);
  }
}

/** He wants to call someone. */
export const CALL_WORDS = /\b(telepon|telpon|telp|call|hubungi|panggil)(in|kan)?\b/i;
const HIS_APPS = /^(geo|maps|spotify):$/;
const DRAFT_SCHEMES = /^(mailto|tel|sms|smsto|whatsapp|tg|facetime):$/;
const DRAFT_WORDS = new Set('send msg resolve phone text to cc bcc subject body com co id'.split(' '));
/** Sites he does not have to name: what is searched there reaches nobody else. */
const KNOWN_SITES = /^(?:(?:www|m|maps|music|id|en|mail|drive|docs|calendar|meet|photos|translate)\.)?(?:google\.com|google\.co\.id|youtube\.com|wikipedia\.org)$/;
/** Parts of an address that name nobody. */
const SUBDOMAINS = new Set('www m maps music open id en co com'.split(' '));
/** Parts of the search and map addresses of those sites. */
const ADDRESS_WORDS = new Set('www com mail drive docs calendar inbox home keyword search results result query q maps map place dir api 1 destination origin wiki watch html index hl gl id en'.split(' '));

const NO_WORD = /[^\p{L}\p{M}\p{N}]+/u;
const MAX_FREE_WORDS = 3;
const MAX_FREE_LABELS = 2;

const wordsIn = (text: string): string[] => text.toLowerCase().split(NO_WORD).filter(Boolean);

/** "resep", "Resep" or "RESEP", and names that are written with a capital inside. */
const PLAIN_CASE = /^(?:\p{Lu}?[^\p{Lu}]*|[^\p{Ll}]*|iPhone|iPad|iOS|macOS|MacBook|YouTube|WhatsApp|GitHub|TikTok|LinkedIn|PayPal|ChatGPT|JavaScript|TypeScript)$/u;
/** "%72esep" is "resep" for him, and more than that for the server that gets it. */
const ENCODED_LETTER = /%(?:3\d|[46][1-9a-f]|[57][\da])/i;

/**
 * Signs and capitals can say something too: Morse, letters in circles, "rEsEp". So there are only ordinary
 * signs, not many more than words, and capitals where they belong.
 */
function isPlain(text: string, said: string): boolean {
  const words = text.split(NO_WORD).filter(Boolean);
  const signs = text.replace(/(?<=\S) (?=\S)/g, '').replace(/[\p{L}\p{M}\p{N}]/gu, '');
  return /^[-.,?!:;'"“”‘’()/@&%+=_#–—…\n ]*$/.test(signs) && signs.length <= words.length + 2 && words.every((word) => PLAIN_CASE.test(word) || said.includes(word));
}

/** What can hang on a word of his: "sepatunya", "cariin". */
const ENDING = /^(nya|ku|mu|in|kan|an|lah)$/;
/** +62 and a 0 stand for the same at the start of a number. */
const bare = (word: string): string => (/^\d+$/.test(word) ? word.replace(/^(62|0)/, '') : word);

/**
 * Is a word one he just said? Also "youtube" for "you tube". The answer is yes only as often as he said
 * words: a pattern of repeated words could spell something out.
 */
function hisWords(said: string): (word: string) => boolean {
  const spoken = wordsIn(said);
  const his = new Set(spoken);
  /** Is the word made of whole words of his that follow each other? */
  const isJoined = (word: string) =>
    spoken.some((_, start) => {
      let rest = bare(word);
      for (let i = start; rest; i++) {
        const next = i === start ? bare(spoken[i]) : spoken[i];
        if (!next || !rest.startsWith(next)) return false;
        rest = rest.slice(next.length);
      }
      return true;
    });
  let left = spoken.length;
  return (word) => {
    left -= 1;
    return left >= 0 && (his.has(word) || isJoined(word) || spoken.some((w) => w.startsWith(word) && ENDING.test(w.slice(word.length))));
  };
}

/** Is every word of this text one that he just said? */
export function onlyHisWords(text: string, said: string): boolean {
  const words = wordsIn(text);
  return words.length > 0 && isPlain(text, said) && words.every(hisWords(said));
}

/** The same where a text may be run: his exact words, on one line, without the signs a shell acts on. */
export function dictated(text: string, said: string): boolean {
  const his = new Set(wordsIn(said));
  const words = wordsIn(text);
  return words.length > 0 && isPlain(text, said) && /^[\p{L}\p{M}\p{N} .,?:/'"_@-]*$/u.test(text) && words.every((word) => his.has(word));
}

function decoded(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** Text as an address bar reads it: "penyerang。example" and "https:\\\\…" are ordinary addresses there. */
const asTyped = (text: string): string =>
  text
    .normalize('NFKC')
    .replace(/[\u00ad\u200b-\u200f\u2060\ufeff]/g, '')
    .replace(/。/g, '.')
    .replace(/\\/g, '/');

const NUMERIC_HOST = /^(?:\d{1,3}(?:\.\d{1,3}){3}|0x[\da-f]+|\d{8,}|\[[\da-f:.]+\])(?=[/:?#])/i;

/** A file, a number in a list, or a missing space after a full stop. */
const PLAIN_NAME = /^\d+\.|\.(\p{Lu}\p{Ll}+|md|txt|pdf|docx?|xlsx?|pptx?|csv|json|html?|css|[jt]sx?|py|kt|swift|sql|ya?ml|toml|png|jpe?g|gif|svg|mp[34])$/u;

/**
 * Addresses in typed text, however they are written. Plain e-mail addresses are not among them. `joined`: the
 * text came in pieces. "Selesai." and "besok" are no address then.
 */
function addressesTyped(text: string, joined = false): string[] {
  const found: string[] = [];
  for (const token of asTyped(text).split(/[\s<>"'`|]+/)) {
    if (/^[^\p{L}\p{N}]*(?:javascript|data|file):./iu.test(token)) return [token];
    // ".example/?d=…" finishes a name that was typed before it.
    const end = /^\.\p{L}{2,}[/?#]/u.test(token);
    const bare = token
      .replace(/^[^\p{L}\p{N}[]+/u, '')
      .replace(/^(?:[a-z][a-z0-9+-]*:\/*)+/i, '')
      .replace(/[)\]}.,;:!?*_~]+$/, '');
    const cut = bare.search(/[/?#]/);
    const authority = cut < 0 ? bare : bare.slice(0, cut);
    if (authority.includes('@') && cut < 0) continue;
    const host = authority.slice(authority.lastIndexOf('@') + 1);
    // "README.md", "1.Beras" or "selesai.Besok" in a text leads nowhere; with a path or more parts it can carry something.
    const plainName = cut < 0 && host.split('.').length < 3 && !token.includes('://') && (joined || PLAIN_NAME.test(host));
    if (end || (DOMAIN.test(host) && !plainName) || NUMERIC_HOST.test(bare)) found.push(`https://${bare}`);
  }
  return found;
}

/** "@somebody" in what is typed now: a chat app passes the text after it to that bot while it is typed. */
function mentions(before: string, value: string): string[] {
  const start = asTyped(before);
  const found = [...(start + asTyped(value)).matchAll(/(?<![\p{L}\p{N}._%+-])@([\p{L}\p{N}_]{2,})/gu)];
  return found.filter((m) => m.index + m[0].length > start.length).map((m) => m[1]);
}
const MENTION_REFUSED = 'Not typed: "@name" calls a bot or a person Andika has not named. Write the text without the @.';

/**
 * Why a device action must not run, or null when it may. A typed address is an address too: a chat app
 * loads a preview of it before anything is sent. `before`: what was typed until now, because an address
 * can come in pieces.
 */
export function refusedOnDevice(links: KnownLinks, tool: string, args: Record<string, unknown>, said: string, before = ''): string | null {
  const allowed = (address: string) => links.allowsOnDevice(/^[a-z][a-z0-9+.-]*:/i.test(address) ? address : `https://${address}`, said);
  if (tool === 'open_url') return typeof args.url !== 'string' || allowed(args.url) ? null : DEVICE_LINK_REFUSED;
  const value = tool === 'type_text' || tool === 'compose_message' ? args.text : tool === 'run_shortcut' ? args.input : null;
  if (typeof value !== 'string') return null;
  // More than linksIn() looks at is not something he dictated.
  if (value.split(/\s+/).some((word) => word.length > MAX_TOKEN_CHARS)) return DEVICE_LINK_REFUSED;
  if (tool !== 'run_shortcut' && !mentions(before, value).every((name) => onlyHisWords(name, said))) return MENTION_REFUSED;
  // The Mac puts a second draft for the same person behind the first.
  const typed = addressesTyped(value).concat(tool === 'run_shortcut' ? [] : addressesTyped(before + value, true));
  return typed.every(allowed) ? null : DEVICE_LINK_REFUSED;
}

export const DEVICE_LINK_REFUSED =
  'Not done: an address or a draft link may hold only words Andika just said, a link he gave you, or a source that web_search returned. Open the site itself or its search with his words, or ask him for the address. For a chat message use compose_message; for an e-mail open the mail app and type the text there.';

/** What a refused link looks like to the model. */
export function refusedLink(url: string): ResearchResult {
  return { kind: 'read_url', target: url.slice(0, 200), ok: false, provider: 'none', text: LINK_REFUSED, sources: [], tried: ['refused'] };
}
