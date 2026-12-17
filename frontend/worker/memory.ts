/**
 * Rin's semantic memory of Andika's past AI chats (ChatGPT, Gemini, …).
 *
 * The backend CLI `embed_knowledge` splits every exported chat into passages, embeds them locally
 * with BAAI/bge-m3 and stores them in Neo4j AuraDB. Here, online, the question is embedded with the
 * same model on Workers AI (`@cf/baai/bge-m3`), so both sides share one vector space, and AuraDB's
 * vector index returns the closest passages.
 *
 * These are private conversations. They are only served to the owner: a request must carry the
 * owner key (`RIN_ACCESS_KEY` secret) in the HttpOnly cookie set by /api/v1/access/unlock or in an
 * `X-Rin-Key` header. Without that secret configured, the memory stays locked for everyone.
 */
import { type MemoryChunkHit, Neo4jEdgeClient } from './neo4j';

export const MEMORY_EMBED_MODEL = '@cf/baai/bge-m3';
export const OWNER_COOKIE = 'rin_owner';
const OWNER_COOKIE_MAX_AGE = 60 * 60 * 24 * 180;

/**
 * bge-m3 cosine scores run high: on Andika's chats, small talk and unrelated questions still reach
 * 0.71–0.79, while passages that really match score 0.82+. Below 0.80 a passage is noise.
 */
export const MIN_MEMORY_SCORE = 0.8;

export type MemorySearch = (query: string, limit?: number, sourceAi?: string | null) => Promise<MemoryChunkHit[]>;

/** Whether this request may use past chats: `on`, `locked` (not the owner) or `not_set_up` (no key). */
export type MemoryAccess = 'on' | 'locked' | 'not_set_up';

export function memoryAccess(env: Env, isOwner: boolean): MemoryAccess {
  if (!memoryConfigured(env)) return 'not_set_up';
  return isOwner ? 'on' : 'locked';
}

/** What the model is told when it cannot reach past chats, so it says so instead of guessing. */
export function memoryOffNote(access: MemoryAccess): string {
  if (access === 'not_set_up') {
    return 'PAST AI CHATS are switched off: the owner key (RIN_ACCESS_KEY) is not set up on the server yet. If Andika asks about his past chats or knowledge archive, tell him that plainly and that it needs `wrangler secret put RIN_ACCESS_KEY`; do not pretend to remember them.';
  }
  if (access === 'locked') {
    return 'PAST AI CHATS are locked on this device. If Andika asks about his past chats or knowledge archive, tell him to unlock them once in Cockpit → Brain → Chat AI with his key; do not pretend to remember them.';
  }
  return '';
}

/** Embeds a search query. bge-m3 needs no query instruction prefix. */
export async function embedQuery(env: Env, text: string): Promise<number[] | null> {
  const out = (await env.AI.run(MEMORY_EMBED_MODEL, { text: [text.slice(0, 4000)] })) as { data?: number[][] };
  const vec = out?.data?.[0];
  return Array.isArray(vec) && vec.length > 0 ? vec : null;
}

/** Embeds texts with bge-m3, at most 96 per Workers AI call; throws if a vector is missing. */
export async function embedTexts(ai: Ai, texts: string[], batch = 96): Promise<number[][]> {
  const vectors: number[][] = [];
  for (let i = 0; i < texts.length; i += batch) {
    const part = texts.slice(i, i + batch);
    const out = (await ai.run(MEMORY_EMBED_MODEL, { text: part })) as { data?: number[][] };
    const data = out?.data ?? [];
    if (data.length !== part.length) throw new Error(`embedding returned ${data.length} of ${part.length} vectors`);
    vectors.push(...data);
  }
  return vectors;
}

export function memoryConfigured(env: Env): boolean {
  return Boolean(env.AI && env.RIN_ACCESS_KEY?.trim() && Neo4jEdgeClient.fromEnv(env));
}

export async function searchMemory(
  env: Env,
  query: string,
  opts: { sourceAi?: string | null; limit?: number } = {},
): Promise<MemoryChunkHit[]> {
  const neo4j = Neo4jEdgeClient.fromEnv(env);
  const q = query.trim();
  if (!neo4j || !q) return [];
  const vec = await embedQuery(env, q);
  if (!vec) return [];
  return neo4j.searchChunks(vec, { sourceAi: opts.sourceAi, limit: opts.limit });
}

/** Memory lookup for the owner's chat turns; null when the request is not the owner's. */
export function ownerMemory(env: Env, isOwner: boolean): MemorySearch | null {
  if (!isOwner || !memoryConfigured(env)) return null;
  return (query, limit = 4, sourceAi = null) => searchMemory(env, query, { limit, sourceAi });
}

function readCookie(request: Request, name: string): string | null {
  const header = request.headers.get('Cookie') || '';
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0 && part.slice(0, idx).trim() === name) {
      try {
        return decodeURIComponent(part.slice(idx + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

async function sameSecret(given: string, expected: string): Promise<boolean> {
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(given)),
    crypto.subtle.digest('SHA-256', enc.encode(expected)),
  ]);
  return crypto.subtle.timingSafeEqual(a, b);
}

export async function isValidOwnerKey(env: Env, key: string | null | undefined): Promise<boolean> {
  const expected = env.RIN_ACCESS_KEY?.trim();
  const given = key?.trim();
  if (!expected || !given) return false;
  return sameSecret(given, expected);
}

/** True when the request carries the owner key (cookie from /api/v1/access/unlock, or X-Rin-Key). */
export async function isOwnerRequest(request: Request, env: Env): Promise<boolean> {
  const key = request.headers.get('X-Rin-Key') || readCookie(request, OWNER_COOKIE);
  return isValidOwnerKey(env, key);
}

export function ownerCookie(key: string, secure: boolean): string {
  return `${OWNER_COOKIE}=${encodeURIComponent(key)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${OWNER_COOKIE_MAX_AGE}${secure ? '; Secure' : ''}`;
}

export function clearOwnerCookie(secure: boolean): string {
  return `${OWNER_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure ? '; Secure' : ''}`;
}

/** Context block for the chat model: the passages, labelled with source, date and title. */
export function formatMemoryForModel(hits: MemoryChunkHit[], maxChars = 700): string {
  return hits
    .map((h) => {
      const date = h.started_at ? h.started_at.slice(0, 10) : 'tanpa tanggal';
      const text = h.text.replace(/\s+/g, ' ').trim();
      const body = text.length > maxChars ? `${text.slice(0, maxChars)}…` : text;
      const source = h.source_ai === 'rin' ? 'catatan yang Andika simpan ke Rin' : h.source_ai;
      return `- [${source} · ${date} · "${h.title}" · relevance ${h.score.toFixed(2)}] ${body}`;
    })
    .join('\n');
}
