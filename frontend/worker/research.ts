/**
 * Web research tools for Rin: `web_search` and `read_url`.
 *
 * Each tool walks a provider chain, so a missing key, an exhausted quota or an outage on one
 * provider falls through to the next one:
 *   web_search: Gemini Google Search grounding -> DeepSeek web search -> Tavily -> Wikipedia (no key)
 *   read_url:   direct fetch (HTML -> text)    -> Gemini url_context  -> DeepSeek Fetch API
 *
 * Providers that answer with a quota/auth/billing error are skipped for a while (per isolate),
 * so e.g. a free-tier Gemini key without grounding quota costs one fast 429, not one per question.
 */
import { DEFAULT_DEEPSEEK_MODEL, DeepSeekClient } from './deepseek';
import { GeminiClient, type WebSource } from './gemini';

export interface ResearchConfig {
  gemini: GeminiClient | null;
  geminiModel: string;
  deepseek: DeepSeekClient | null;
  tavilyKey: string | null;
}

export interface ResearchResult {
  kind: 'web_search' | 'read_url';
  /** The query or URL that was researched. */
  target: string;
  ok: boolean;
  /** Provider that produced the answer, or 'none'. */
  provider: string;
  text: string;
  sources: WebSource[];
  /** Provider attempts, for the tool trace. */
  tried: string[];
}

const PAGE_CHARS = 7_000;
const MAX_PAGE_BYTES = 800_000;
const QUOTA_STATUSES = new Set([401, 402, 403, 429, 432, 433]);
const COOLDOWN_MS = 15 * 60_000;
const BOT_UA = 'RinAssistant/1.0 (personal assistant; Cloudflare Worker)';
const BROWSER_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 RinAssistant/1.0';

const cooldownUntil = new Map<string, number>();

class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export function researchConfig(env: Env): ResearchConfig {
  const googleKey = env.GOOGLE_API_KEY?.trim();
  const deepseekKey = env.DEEPSEEK_API_KEY?.trim();
  return {
    gemini: googleKey ? new GeminiClient(googleKey) : null,
    geminiModel: env.CHAT_MODEL || 'gemini-3.1-flash-lite',
    deepseek: deepseekKey
      ? new DeepSeekClient(deepseekKey, env.DEEPSEEK_MODEL?.trim() || DEFAULT_DEEPSEEK_MODEL, env.DEEPSEEK_BASE_URL?.trim() || undefined)
      : null,
    tavilyKey: env.TAVILY_API_KEY?.trim() || null,
  };
}

/** Names of the search providers this deployment can use, in order. */
export function searchProviders(cfg: ResearchConfig): string[] {
  return [
    ...(cfg.gemini ? ['gemini_search'] : []),
    ...(cfg.deepseek?.hasDeepSeekTools ? ['deepseek_search'] : []),
    ...(cfg.tavilyKey ? ['tavily'] : []),
    'wikipedia',
  ];
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function statusOf(err: unknown): number {
  const s = typeof err === 'object' && err !== null ? (err as { status?: unknown }).status : undefined;
  return typeof s === 'number' ? s : 0;
}

interface Attempt {
  name: string;
  /** API providers go on cooldown after quota/auth errors; a website refusing us does not. */
  cooldown: boolean;
  run: (timeoutMs: number) => Promise<{ text: string; sources: WebSource[] }>;
}

async function runChain(
  kind: ResearchResult['kind'],
  target: string,
  attempts: Attempt[],
  deadline: number,
): Promise<ResearchResult> {
  const tried: string[] = [];
  for (const a of attempts) {
    if ((cooldownUntil.get(a.name) ?? 0) > Date.now()) {
      tried.push(`${a.name}:cooldown`);
      continue;
    }
    const remaining = deadline - Date.now();
    if (remaining < 1_500) {
      tried.push(`${a.name}:no_time`);
      break;
    }
    try {
      const out = await a.run(remaining);
      tried.push(a.name);
      const seen = new Set<string>();
      const sources = out.sources.filter((s) => !seen.has(s.url) && seen.add(s.url));
      return { kind, target, ok: true, provider: a.name, text: out.text, sources, tried };
    } catch (err) {
      if (a.cooldown && QUOTA_STATUSES.has(statusOf(err))) cooldownUntil.set(a.name, Date.now() + COOLDOWN_MS);
      tried.push(`${a.name}:failed`);
      console.warn(
        JSON.stringify({ message: 'research_provider_failed', kind, provider: a.name, error: String(err).slice(0, 300) }),
      );
    }
  }
  return {
    kind,
    target,
    ok: false,
    provider: 'none',
    text:
      kind === 'web_search'
        ? 'Web search failed on every available provider.'
        : 'The page could not be opened or read.',
    sources: [],
    tried,
  };
}

// ---------------------------------------------------------------- web_search

export function webSearch(
  cfg: ResearchConfig,
  query: string,
  question: string,
  deadline = Date.now() + 18_000,
): Promise<ResearchResult> {
  const q = query.replace(/\s+/g, ' ').trim().slice(0, 300);
  const attempts: Attempt[] = [];
  const { gemini, deepseek, tavilyKey } = cfg;
  if (gemini) {
    const prompt =
      `Search the web and answer: ${q}\n` +
      `The user's original message: "${question.slice(0, 800)}"\n` +
      "Answer concisely with concrete facts (numbers, dates, names) in the language of the user's message. " +
      'Say so plainly if you cannot find reliable, current information.';
    attempts.push({
      name: 'gemini_search',
      cooldown: true,
      run: (t) => gemini.groundedSearch(cfg.geminiModel, prompt, Math.min(t, 12_000)),
    });
  }
  if (deepseek?.hasDeepSeekTools) {
    attempts.push({
      name: 'deepseek_search',
      cooldown: true,
      run: (t) => deepseek.webSearch(q, question, Math.min(t, 15_000)),
    });
  }
  if (tavilyKey) {
    attempts.push({ name: 'tavily', cooldown: true, run: (t) => tavilySearch(tavilyKey, q, Math.min(t, 10_000)) });
  }
  attempts.push({ name: 'wikipedia', cooldown: true, run: (t) => wikipediaSearch(q, Math.min(t, 6_000)) });
  return runChain('web_search', q, attempts, deadline);
}

async function tavilySearch(key: string, query: string, timeoutMs: number): Promise<{ text: string; sources: WebSource[] }> {
  const res = await fetch('https://api.tavily.com/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({ query, search_depth: 'basic', max_results: 5, include_answer: 'basic' }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new ApiError(`tavily ${res.status}: ${detail.slice(0, 200)}`, res.status);
  }
  const data = (await res.json()) as {
    answer?: string | null;
    results?: Array<{ title?: string; url?: string; content?: string; published_date?: string | null }>;
  };
  const results = (data.results ?? []).filter((r): r is typeof r & { url: string } => Boolean(r.url));
  if (results.length === 0 && !data.answer) throw new ApiError('tavily returned no results', 404);
  const lines = results.map(
    (r, i) =>
      `[${i + 1}] ${r.title || r.url}${r.published_date ? ` (${r.published_date})` : ''}\n${clip(r.content ?? '', 700)}`,
  );
  return {
    text: [data.answer ? `Summary: ${data.answer}` : '', ...lines].filter(Boolean).join('\n\n'),
    sources: results.map((r) => ({ title: r.title || r.url, url: r.url })),
  };
}

async function wikipediaSearch(query: string, timeoutMs: number): Promise<{ text: string; sources: WebSource[] }> {
  type Page = { title?: string; extract?: string; fullurl?: string; index?: number };
  const settled = await Promise.allSettled(
    ['id', 'en'].map(async (lang) => {
      const params = new URLSearchParams({
        action: 'query',
        format: 'json',
        formatversion: '2',
        generator: 'search',
        gsrsearch: query,
        gsrlimit: '2',
        prop: 'extracts|info',
        exintro: '1',
        explaintext: '1',
        exchars: '900',
        inprop: 'url',
        redirects: '1',
      });
      const res = await fetch(`https://${lang}.wikipedia.org/w/api.php?${params}`, {
        headers: { 'User-Agent': BOT_UA },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) throw new ApiError(`wikipedia ${lang} ${res.status}`, res.status);
      const data = (await res.json()) as { query?: { pages?: Page[] } };
      return (data.query?.pages ?? []).sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
    }),
  );
  const pages = settled
    .flatMap((s) => (s.status === 'fulfilled' ? s.value : []))
    .filter((p): p is Page & { fullurl: string; extract: string } => Boolean(p.fullurl && p.extract?.trim()));
  if (pages.length === 0) throw new ApiError('Wikipedia found nothing', 404);
  return {
    text:
      'Note: Wikipedia results only (keyless fallback) — may be outdated for news, prices or schedules.\n\n' +
      pages.map((p, i) => `[${i + 1}] ${p.title}\n${p.extract.trim()}`).join('\n\n'),
    sources: pages.map((p) => ({ title: `${p.title} — Wikipedia`, url: p.fullurl })),
  };
}

// ---------------------------------------------------------------- read_url

const PRIVATE_HOST =
  /^(localhost|0\.0\.0\.0|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1\]?$|\[?f[cd][0-9a-f]{2}:|\[?fe80:)/i;

/** Accept only public http(s) URLs (a bare "example.com/page" gets https://). */
export function safeHttpUrl(raw: string): URL | null {
  let s = raw.trim();
  if (!/^[a-z][a-z0-9+.-]*:/i.test(s)) s = `https://${s}`;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  if (u.username || u.password) return null;
  const host = u.hostname.toLowerCase();
  if (PRIVATE_HOST.test(host) || host.endsWith('.local') || host.endsWith('.internal') || !host.includes('.')) {
    return null;
  }
  return u;
}

export function readUrl(
  cfg: ResearchConfig,
  rawUrl: string,
  question: string,
  deadline = Date.now() + 18_000,
): Promise<ResearchResult> {
  const url = safeHttpUrl(rawUrl);
  if (!url) {
    return Promise.resolve({
      kind: 'read_url',
      target: rawUrl.slice(0, 200),
      ok: false,
      provider: 'none',
      text: 'Invalid or blocked URL: only public http/https links can be opened.',
      sources: [],
      tried: [],
    });
  }
  const { gemini, deepseek } = cfg;
  const attempts: Attempt[] = [{ name: 'direct_fetch', cooldown: false, run: (t) => fetchReadable(url, Math.min(t, 8_000)) }];
  if (gemini) {
    attempts.push({
      name: 'gemini_url_context',
      cooldown: true,
      run: async (t) => ({
        text: await gemini.readUrlContext(cfg.geminiModel, url.href, question, Math.min(t, 12_000)),
        sources: [{ title: url.hostname, url: url.href }],
      }),
    });
  }
  if (deepseek?.hasDeepSeekTools) {
    attempts.push({
      name: 'deepseek_fetch',
      cooldown: true,
      run: async (t) => {
        const page = await deepseek.fetchPage(url.href, Math.min(t, 12_000));
        return { text: `${page.title}\n${clip(page.content, PAGE_CHARS)}`, sources: [{ title: page.title, url: url.href }] };
      },
    });
  }
  return runChain('read_url', url.href, attempts, deadline);
}

async function readCapped(res: Response, maxBytes: number): Promise<string> {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (total < maxBytes) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
  }
  await reader.cancel().catch(() => {});
  const buf = new Uint8Array(Math.min(total, maxBytes));
  let offset = 0;
  for (const c of chunks) {
    const n = Math.min(c.byteLength, buf.length - offset);
    buf.set(c.subarray(0, n), offset);
    offset += n;
    if (offset >= buf.length) break;
  }
  return new TextDecoder('utf-8').decode(buf);
}

const NAMED_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, code: string) => {
    if (code.startsWith('#')) {
      const n = code[1] === 'x' || code[1] === 'X' ? Number.parseInt(code.slice(2), 16) : Number.parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
    }
    return NAMED_ENTITIES[code.toLowerCase()] ?? m;
  });
}

/** Rough but dependency-free HTML -> readable text (prefers <article>/<main> when present). */
export function htmlToText(html: string): { title: string; text: string } {
  const title = decodeEntities(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
  let body = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<head\b[\s\S]*?<\/head\s*>/i, ' ')
    .replace(/<(script|style|noscript|svg|template|iframe|canvas|nav|footer|aside|form|button|select)\b[\s\S]*?<\/\1\s*>/gi, ' ');
  const main = /<(article|main)\b[^>]*>([\s\S]*?)<\/\1\s*>/i.exec(body)?.[2];
  if (main && main.replace(/<[^>]+>/g, '').trim().length > 500) body = main;
  const text = decodeEntities(
    body
      .replace(/<(br|hr)\b[^>]*>/gi, '\n')
      .replace(/<li\b[^>]*>/gi, '\n• ')
      .replace(/<\/(p|div|li|h[1-6]|tr|section|article|main|header|blockquote|pre|table|ul|ol|dd|dt|figcaption)\s*>/gi, '\n')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/[ \t\f\v ]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { title, text: dropMenuRuns(text) };
}

/** Remove long runs of very short lines (language pickers, menus, tag clouds) that waste the page budget. */
function dropMenuRuns(text: string): string {
  const lines = text.split('\n');
  const out: string[] = [];
  let run: string[] = [];
  const flush = () => {
    if (run.filter((l) => l.trim()).length < 15) out.push(...run);
    run = [];
  };
  for (const line of lines) {
    if (line.trim().length <= 25) run.push(line);
    else {
      flush();
      out.push(line);
    }
  }
  flush();
  return out
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

async function fetchReadable(url: URL, timeoutMs: number): Promise<{ text: string; sources: WebSource[] }> {
  const res = await fetch(url.href, {
    headers: {
      'User-Agent': BROWSER_UA,
      Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5',
      'Accept-Language': 'id,en;q=0.8',
    },
    redirect: 'follow',
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new ApiError(`HTTP ${res.status} for ${url.href}`, res.status);
  const type = (res.headers.get('content-type') ?? '').toLowerCase();
  const isHtml = type.includes('html') || type.includes('xml');
  const isText = type.startsWith('text/') || type.includes('json') || type.includes('markdown');
  // PDFs, images, etc.: let the next provider (Gemini url_context reads PDFs) handle them.
  if (!isHtml && !isText) throw new ApiError(`unsupported content-type "${type || 'unknown'}"`, 415);
  const raw = await readCapped(res, MAX_PAGE_BYTES);
  const { title, text } = isHtml ? htmlToText(raw) : { title: '', text: raw.trim() };
  if (text.length < 200) throw new ApiError('too little readable text (page probably renders with JavaScript)', 422);
  const finalUrl = res.url || url.href;
  return {
    text: `${title ? `${title}\n` : ''}${clip(text, PAGE_CHARS)}`,
    sources: [{ title: title || new URL(finalUrl).hostname, url: finalUrl }],
  };
}

// ---------------------------------------------------------------- formatting

/** Research results as a block the model reads as untrusted data. */
export function formatResearchForModel(results: ResearchResult[]): string {
  return results
    .map((r, i) => {
      const head = `#${i + 1} ${r.kind} ${JSON.stringify(r.target)} — ${r.ok ? `via ${r.provider}` : 'FAILED'}`;
      if (!r.ok) return `${head}\n${r.text}`;
      const src = r.sources
        .slice(0, 5)
        .map((s, j) => `[${j + 1}] ${s.title} — ${s.url}`)
        .join('\n');
      return `${head}\n${clip(r.text, 6_000)}${src ? `\nSources:\n${src}` : ''}`;
    })
    .join('\n\n');
}

/** Compact result for a voice (Gemini Live) function response. */
export function researchToolResponse(r: ResearchResult): Record<string, unknown> {
  return {
    ok: r.ok,
    provider: r.provider,
    answer: clip(r.text, 1_800),
    sources: r.sources.slice(0, 3).map((s) => s.title),
  };
}
