/**
 * DeepSeek adapter (OpenAI-compatible Chat Completions, https://api-docs.deepseek.com).
 *
 * - `generateJson`: cheap JSON-mode reasoning, used as Rin's fallback brain when Gemini is
 *   out of quota (or as the main brain with CHAT_PROVIDER=deepseek).
 * - `webSearch`: the server-side `deepseek_web_search` tool. The search itself is not billed,
 *   only model tokens are. It cannot be combined with JSON mode or function tools in one request,
 *   so it runs as a separate research call.
 * - `fetchPage`: the standalone Fetch API (page -> Markdown).
 *
 * `DEEPSEEK_BASE_URL` points it at another OpenAI-compatible endpoint serving DeepSeek models (a
 * reseller such as api.kelontongai.id/v1). Those serve chat completions only, so web search and
 * page fetch stay off there (`hasDeepSeekTools`).
 */
import { type GeminiContent, type WebSource, parseModelJson } from './gemini';

export const OFFICIAL_DEEPSEEK_BASE = 'https://api.deepseek.com';
export const DEFAULT_DEEPSEEK_MODEL = 'deepseek-flash';

export class DeepSeekError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

interface ChatCompletion {
  choices?: Array<{
    message?: {
      content?: string | null;
      annotations?: Array<{ type?: string; url_citation?: { url?: string; title?: string } }>;
      server_tool_calls?: Array<{ calls?: Array<{ sources?: unknown }> }>;
    };
    finish_reason?: string | null;
  }>;
}

function toChatMessages(system: string, contents: GeminiContent[]): ChatMessage[] {
  const messages: ChatMessage[] = [{ role: 'system', content: system }];
  for (const c of contents) {
    const text = c.parts
      .map((p) => p.text ?? '')
      .join('')
      .trim();
    if (text) messages.push({ role: c.role === 'model' ? 'assistant' : 'user', content: text });
  }
  return messages;
}

/** Collect {title,url} pairs from citations and from the raw search-step sources (shape not fully documented). */
function collectSources(message: NonNullable<NonNullable<ChatCompletion['choices']>[number]['message']>): WebSource[] {
  const out: WebSource[] = [];
  for (const a of message.annotations ?? []) {
    const url = a.url_citation?.url;
    if (url) out.push({ title: a.url_citation?.title || url, url });
  }
  for (const step of message.server_tool_calls ?? []) {
    for (const call of step.calls ?? []) {
      if (!Array.isArray(call.sources)) continue;
      for (const s of call.sources as Array<Record<string, unknown>>) {
        const url = typeof s?.url === 'string' ? s.url : '';
        if (url) out.push({ title: typeof s.title === 'string' && s.title ? s.title : url, url });
      }
    }
  }
  return out;
}

export class DeepSeekClient {
  private readonly baseUrl: string;
  /** True only on DeepSeek's own API: the server-side web search and the Fetch API exist there. */
  readonly hasDeepSeekTools: boolean;

  constructor(
    private readonly apiKey: string,
    readonly model: string = DEFAULT_DEEPSEEK_MODEL,
    baseUrl: string = OFFICIAL_DEEPSEEK_BASE,
  ) {
    this.baseUrl = (baseUrl.trim() || OFFICIAL_DEEPSEEK_BASE).replace(/\/+$/, '');
    this.hasDeepSeekTools = /^https:\/\/api\.deepseek\.com(\/v1)?$/i.test(this.baseUrl);
  }

  private async post<T>(path: string, body: unknown, timeoutMs: number): Promise<T> {
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.apiKey}` },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      throw new DeepSeekError(`DeepSeek ${path} network/timeout: ${String(err)}`, 0);
    }
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new DeepSeekError(`DeepSeek ${path} ${res.status}: ${detail.slice(0, 240)}`, res.status);
    }
    return (await res.json()) as T;
  }

  /** JSON-mode reply. Thinking is switched off: it is on by default and only adds latency here. */
  async generateJson<T>(system: string, contents: GeminiContent[], maxTokens = 2048, timeoutMs = 25_000): Promise<T> {
    const body = {
      model: this.model,
      // JSON mode requires the literal word "json" somewhere in the prompt.
      messages: toChatMessages(`${system}\nOutput: exactly one json object.`, contents),
      thinking: { type: 'disabled' },
      response_format: { type: 'json_object' },
      temperature: 0.7,
      max_tokens: maxTokens,
    };
    // JSON mode can return blank content, and OpenAI-compatible resellers do not always enforce
    // it: after a history of plain-text turns the model may answer in prose. One retry covers
    // both: blank -> ask again with more room; prose -> hand the answer back and ask for json.
    let problem = 'empty content';
    let request = body;
    for (let attempt = 0; attempt < 2; attempt++) {
      const data = await this.post<ChatCompletion>('/chat/completions', request, timeoutMs);
      const choice = data.choices?.[0];
      const raw = choice?.message?.content?.trim() ?? '';
      if (!raw) {
        request = { ...body, max_tokens: Math.min(maxTokens * 2, 8_192) };
        continue;
      }
      try {
        return parseModelJson<T>(raw);
      } catch {
        problem = `unparseable (finish_reason=${choice?.finish_reason ?? '?'}, ${raw.length} chars)`;
        request = {
          ...body,
          max_tokens: Math.min(maxTokens * 2, 8_192),
          messages: [
            ...body.messages,
            { role: 'assistant', content: raw.slice(0, 4_000) },
            {
              role: 'user',
              content:
                'That reply was not valid json. Send the same answer again as exactly one json object with the keys the system message asks for, and nothing outside it.',
            },
          ],
        };
      }
    }
    throw new DeepSeekError(`DeepSeek returned no usable json: ${problem}`, 502);
  }

  /** Let deepseek-flash search the web server-side and answer with citations. */
  async webSearch(query: string, question: string, timeoutMs = 15_000): Promise<{ text: string; sources: WebSource[] }> {
    const data = await this.post<ChatCompletion>(
      '/chat/completions',
      {
        model: this.model,
        messages: [
          {
            role: 'system',
            content:
              'You are a web research assistant. Always search the web before answering. ' +
              'Answer concisely with concrete facts (numbers, dates, names) and note when sources disagree ' +
              'or nothing reliable was found. Answer in the language of the user question.',
          },
          { role: 'user', content: `${question.slice(0, 1500)}\n\nSearch focus: ${query}` },
        ],
        tools: [{ type: 'deepseek_web_search' }],
        thinking: { type: 'disabled' },
        max_tokens: 1200,
      },
      timeoutMs,
    );
    const message = data.choices?.[0]?.message;
    const text = message?.content?.trim() ?? '';
    if (!message || !text) throw new DeepSeekError('DeepSeek web search returned no answer', 502);
    return { text, sources: collectSources(message) };
  }

  /** Standalone Fetch API: one page as Markdown. */
  async fetchPage(url: string, timeoutMs = 12_000): Promise<{ title: string; content: string }> {
    const path = this.baseUrl.endsWith('/v1') ? '/tools/fetch' : '/v1/tools/fetch';
    const data = await this.post<{ title?: string; content?: string }>(path, { url }, timeoutMs);
    const content = data.content?.trim() ?? '';
    if (!content) throw new DeepSeekError(`DeepSeek fetch returned no content for ${url}`, 502);
    return { title: data.title?.trim() || url, content };
  }
}
