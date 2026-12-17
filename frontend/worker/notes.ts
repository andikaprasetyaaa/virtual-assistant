/**
 * What Andika tells Rin to remember or learn, mirrored into his AuraDB archive.
 *
 * D1 stays the source of truth (`memories`, `knowledge_docs`). Each saved item also becomes a
 * `(:Conversation:Note {source_ai: 'rin'})` with embedded chunks, so `search_past_chats` finds it
 * next to his ChatGPT and Gemini chats, and it is linked SIMILAR_TO to the closest chats right away.
 * Chunks are embedded with Workers AI bge-m3, the model the backend uses, so they share one vector
 * space with the archive.
 *
 * Only the owner's saves are mirrored: the archive is private and must not take writes from guests.
 */
import { MEMORY_EMBED_MODEL } from './memory';
import { Neo4jEdgeClient } from './neo4j';

export const NOTE_SOURCE = 'rin';
export type NoteKind = 'memory' | 'knowledge';

export interface NoteInput {
  /** The D1 row id (memories.id or knowledge_docs.id). */
  id: string;
  kind: NoteKind;
  title: string;
  content: string;
  category?: string | null;
  createdAt?: string | null;
}

export interface NoteSaveResult {
  conv_key: string;
  chunks: number;
  links: number;
}

const NOTE_CHUNK_CHARS = 2000;
const MAX_NOTE_CHUNKS = 24;
// A short note is never as close to a whole chat's mean vector as two chats on one topic are to
// each other: on Andika's archive, notes on a topic he chatted about reach 0.71–0.79 against those
// chats, unrelated personal notes stay at or below 0.67. So links that touch a note use 0.70, not
// the 0.85 used between chats. Keep in step with the backend's KNOWLEDGE_NOTE_LINK_MIN_SIMILARITY.
const NOTE_LINK_MIN_SIMILARITY = 0.7;
const LINK_TOP_K = 5;
const CONVERSATION_VECTOR_INDEX = 'rin_conversation_embedding';
const SAVE_TIMEOUT_MS = 12_000;

export function noteKey(kind: NoteKind, id: string): string {
  return `${NOTE_SOURCE}:${kind}-${id}`;
}

/** Splits text into passages of at most `max` characters, on paragraph breaks where it can. */
export function splitNote(text: string, max = NOTE_CHUNK_CHARS): string[] {
  const paragraphs = text
    .replace(/\r\n/g, '\n')
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);
  const pieces: string[] = [];
  for (const p of paragraphs) {
    for (let i = 0; i < p.length; i += max) pieces.push(p.slice(i, i + max));
  }
  const chunks: string[] = [];
  let current = '';
  for (const piece of pieces) {
    if (current && current.length + 2 + piece.length > max) {
      chunks.push(current);
      current = piece;
    } else {
      current = current ? `${current}\n\n${piece}` : piece;
    }
  }
  if (current) chunks.push(current);
  return chunks.slice(0, MAX_NOTE_CHUNKS);
}

/** Mean of the vectors scaled to unit length: one vector for the whole note. */
export function meanUnitVector(vectors: number[][]): number[] {
  if (vectors.length === 0) return [];
  const total = new Array<number>(vectors[0].length).fill(0);
  for (const v of vectors) v.forEach((x, i) => (total[i] += x));
  const norm = Math.sqrt(total.reduce((s, x) => s + x * x, 0));
  return norm ? total.map((x) => x / norm) : total;
}

/** The text a chunk is embedded as; matches the backend's `embedding_input`. */
function embeddingInput(title: string, text: string): string {
  return `Judul: ${title}\n\n${text}`;
}

function withTimeout<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`${what} timed out`)), ms)),
  ]);
}

export class NoteGraph {
  constructor(
    private readonly ai: Ai,
    private readonly neo4j: Pick<Neo4jEdgeClient, 'run'>,
  ) {}

  /** Null when AuraDB or Workers AI is not configured. Callers decide whether the caller may write. */
  static fromEnv(env: Env): NoteGraph | null {
    const neo4j = Neo4jEdgeClient.fromEnv(env);
    return env.AI && neo4j ? new NoteGraph(env.AI, neo4j) : null;
  }

  private async embed(texts: string[]): Promise<number[][]> {
    const out = (await this.ai.run(MEMORY_EMBED_MODEL, { text: texts })) as { data?: number[][] };
    const data = out?.data ?? [];
    if (data.length !== texts.length) throw new Error(`embedding returned ${data.length} of ${texts.length} vectors`);
    return data;
  }

  /** Writes (or rewrites) the note and links it to its nearest chats. */
  save(note: NoteInput): Promise<NoteSaveResult> {
    return withTimeout(this.write(note), SAVE_TIMEOUT_MS, 'note save');
  }

  private async write(note: NoteInput): Promise<NoteSaveResult> {
    const key = noteKey(note.kind, note.id);
    const title = note.title.trim().slice(0, 160) || 'Catatan Rin';
    const texts = splitNote(note.content);
    if (texts.length === 0) throw new Error('note is empty');
    const vectors = await this.embed(texts.map((t) => embeddingInput(title, t)));
    const createdAt = note.createdAt && Number.isFinite(Date.parse(note.createdAt)) ? note.createdAt : new Date().toISOString();

    await this.neo4j.run(
      `
      MERGE (s:AISource {name: $source})
      MERGE (c:Conversation {conv_key: $key})
      ON CREATE SET c.created_at = datetime($created_at)
      SET c:Note,
          c.external_id = $external_id,
          c.source_ai = $source,
          c.title = $title,
          c.summary = $summary,
          c.data_kind = $kind,
          c.category = $category,
          c.is_dummy = false,
          c.started_at = datetime($created_at),
          c.last_message_at = datetime(),
          c.message_count = 1,
          c.chunk_count = size($chunks),
          c.embedding_model = $model,
          c.embedded_at = datetime(),
          c.updated_at = datetime()
      MERGE (c)-[:FROM_SOURCE]->(s)
      WITH c
      CALL db.create.setNodeVectorProperty(c, 'embedding', [x IN $conv_vec | toFloat(x)])
      WITH c
      OPTIONAL MATCH (c)-[:HAS_CHUNK]->(old:Chunk)
      WITH c, collect(old) AS olds
      FOREACH (o IN olds | DETACH DELETE o)
      WITH c
      UNWIND $chunks AS ch
      CREATE (k:Chunk {
        chunk_key: $key + '#' + toString(ch.idx),
        conv_key: $key,
        source_ai: $source,
        title: $title,
        idx: ch.idx,
        text: ch.text,
        started_at: datetime($created_at),
        embedding_model: $model
      })
      CREATE (c)-[:HAS_CHUNK]->(k)
      WITH k, ch
      CALL db.create.setNodeVectorProperty(k, 'embedding', [x IN ch.vec | toFloat(x)])
      `,
      {
        source: NOTE_SOURCE,
        key,
        external_id: `${note.kind}-${note.id}`,
        title,
        summary: note.content.replace(/\s+/g, ' ').trim().slice(0, 300),
        kind: note.kind,
        category: note.category ?? null,
        created_at: createdAt,
        model: MEMORY_EMBED_MODEL,
        conv_vec: meanUnitVector(vectors),
        chunks: texts.map((text, idx) => ({ idx, text, vec: vectors[idx] })),
      },
    );

    // Vector index scores are (1 + cosine) / 2; links keep the plain cosine, pointing from the
    // smaller conv_key to the larger, like the backend's full rebuild.
    const linked = await this.neo4j.run(
      `
      MATCH (a:Conversation {conv_key: $key})
      OPTIONAL MATCH (a)-[old:SIMILAR_TO]-()
      DELETE old
      WITH DISTINCT a
      CALL db.index.vector.queryNodes('${CONVERSATION_VECTOR_INDEX}', $k, a.embedding)
      YIELD node AS b, score
      WITH a, b, 2 * score - 1 AS sim
      WHERE b <> a AND sim >= $min_sim
      WITH CASE WHEN a.conv_key < b.conv_key THEN a ELSE b END AS x,
           CASE WHEN a.conv_key < b.conv_key THEN b ELSE a END AS y, sim
      MERGE (x)-[r:SIMILAR_TO]->(y)
      SET r.similarity = round(sim, 4), r.linked_at = datetime()
      RETURN count(r) AS links
      `,
      { key, k: LINK_TOP_K + 1, min_sim: NOTE_LINK_MIN_SIMILARITY },
    );
    return { conv_key: key, chunks: texts.length, links: Number(linked[0]?.links ?? 0) };
  }

  /** Removes the note and its chunks; true when it existed. */
  async remove(kind: NoteKind, id: string): Promise<boolean> {
    const rows = await this.neo4j.run(
      `
      MATCH (c:Conversation {conv_key: $key})
      OPTIONAL MATCH (c)-[:HAS_CHUNK]->(k:Chunk)
      WITH c, collect(k) AS ks
      FOREACH (k IN ks | DETACH DELETE k)
      DETACH DELETE c
      RETURN count(*) AS deleted
      `,
      { key: noteKey(kind, id) },
    );
    return Number(rows[0]?.deleted ?? 0) > 0;
  }
}

/**
 * Saves a note to the archive without ever failing the caller: D1 already holds it, so a graph
 * error is logged and reported, not thrown. Returns a short status for traces and tool results.
 */
export async function mirrorNote(notes: NoteGraph | null, note: NoteInput): Promise<NoteSaveResult | null> {
  if (!notes) return null;
  try {
    return await notes.save(note);
  } catch (err) {
    console.warn(JSON.stringify({ message: 'note_mirror_failed', kind: note.kind, error: err instanceof Error ? err.message : String(err) }));
    return null;
  }
}

export async function unmirrorNote(notes: NoteGraph | null, kind: NoteKind, id: string): Promise<void> {
  if (!notes) return;
  try {
    await notes.remove(kind, id);
  } catch (err) {
    console.warn(JSON.stringify({ message: 'note_unmirror_failed', kind, error: err instanceof Error ? err.message : String(err) }));
  }
}
