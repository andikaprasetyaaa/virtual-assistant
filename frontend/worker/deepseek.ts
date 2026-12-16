/**
 * DeepSeek adapter (OpenAI-compatible Chat Completions, https://api-docs.deepseek.com).
 *
 * - `generateJson`: cheap JSON-mode reasoning, used as Rin's fallback brain when Gemini is
 *   out of quota (or as the main brain with CHAT_PROVIDER=deepseek).
 * - `webSearch`: the server-side `deepseek_web_search` tool. The search itself is not billed,
 *   only model tokens are. It cannot be combined with JSON mode or function tools in one request,
 *   so it runs as a separate research call.
 * - `fetchPage`: the standalone Fetch API (page -> Markdown).
 */
import { type GeminiContent, type WebSource, parseModelJson } from './gemini';

const API_BASE = 'https://api.deepseek.com';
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
  constructor(
    private readonly apiKey: string,
    readonly model: string = DEFAULT_DEEPSEEK_MODEL,
  ) {}

  private async post<T>(path: string, body: unknown, timeoutMs: number): Promise<T> {
    let res: Response;
    try {
      res = await fetch(`${API_BASE}${path}`, {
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
    // The docs warn JSON mode can rarely return blank content; one retry covers it.
    for (let attempt = 0; attempt < 2; attempt++) {
      const data = await this.post<ChatCompletion>('/chat/completions', body, timeoutMs);
      const raw = data.choices?.[0]?.message?.content?.trim() ?? '';
      if (raw) return parseModelJson<T>(raw);
    }
    throw new DeepSeekError('DeepSeek returned empty JSON content', 502);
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
    const data = await this.post<{ title?: string; content?: string }>('/v1/tools/fetch', { url }, timeoutMs);
    const content = data.content?.trim() ?? '';
    if (!content) throw new DeepSeekError(`DeepSeek fetch returned no content for ${url}`, 502);
    return { title: data.title?.trim() || url, content };
  }
}
