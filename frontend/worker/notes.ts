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
import { MEMORY_EMBED_MODEL, embedTexts } from './memory';
import { Neo4jEdgeClient } from './neo4j';
import type { KnowledgeRow, MemoryRow, SegmentRow } from './repo';

export const NOTE_SOURCE = 'rin';
/**
 * memory: a D1 memory row · knowledge: a D1 knowledge doc · adlc: an ADLC document · journal: what a
 * night's reflection made of a conversation · talk: a summarised stretch of one.
 */
export type NoteKind = 'memory' | 'knowledge' | 'adlc' | 'journal' | 'talk';

export interface NoteInput {
  /** The D1 row id (memories.id or knowledge_docs.id); for journal and talk, session and time; for adlc, run and phase. */
  id: string;
  kind: NoteKind;
  title: string;
  content: string;
  category?: string | null;
  createdAt?: string | null;
  /** Size of the passages it is cut into; small ones for a text about many things. */
  chunkChars?: number;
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
const BATCH_TIMEOUT_MS = 30_000;
/** Workers AI takes at most 100 texts per bge-m3 call. */
const EMBED_BATCH = 96;

export function memoryNoteInput(row: MemoryRow): NoteInput {
  return {
    id: row.id,
    kind: 'memory',
    title: `Catatan (${row.category}): ${row.content.slice(0, 80)}`,
    content: row.content,
    category: row.category,
    createdAt: row.created_at,
  };
}

export function knowledgeNoteInput(doc: KnowledgeRow): NoteInput {
  return { id: doc.id, kind: 'knowledge', title: doc.title, content: doc.content, createdAt: doc.updated_at };
}

export function noteKey(kind: NoteKind, id: string): string {
  return `${NOTE_SOURCE}:${kind}-${id}`;
}

const TALK_CHUNK_CHARS = 500;
const talkId = (s: Pick<SegmentRow, 'session_id' | 'until_at'>) => `${s.session_id}@${s.until_at}`;

export const talkKey = (s: Pick<SegmentRow, 'session_id' | 'until_at'>): string => noteKey('talk', talkId(s));

/** The stretch a talk note is about; null for any other note. */
export function talkOf(convKey: string): Pick<SegmentRow, 'session_id' | 'until_at'> | null {
  const prefix = noteKey('talk', '');
  const at = convKey.lastIndexOf('@');
  return convKey.startsWith(prefix) && at > prefix.length ? { session_id: convKey.slice(prefix.length, at), until_at: convKey.slice(at + 1) } : null;
}

/** A summarised stretch of a conversation, so that it can be found by meaning. */
export function talkNoteInput(s: SegmentRow, name: string, timezone: string, channel: string): NoteInput {
  const day = (iso: string) => new Date(iso).toLocaleDateString('id-ID', { timeZone: timezone, day: 'numeric', month: 'short', year: 'numeric' });
  const [from, until] = [day(s.from_at), day(s.until_at)];
  return {
    id: talkId(s),
    kind: 'talk',
    title: `Obrolan dengan ${name} ${from === until ? from : `${from} – ${until}`} (${channel})`,
    // One stretch jumps between topics: a blank line per point lets splitNote cut between them.
    content: s.summary.replace(/\n+(?=- )/g, '\n\n'),
    createdAt: s.from_at,
    chunkChars: TALK_CHUNK_CHARS,
  };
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

export function withTimeout<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} timed out`)), ms);
  });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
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

  private embed(texts: string[]): Promise<number[][]> {
    return embedTexts(this.ai, texts, EMBED_BATCH);
  }

  /** Writes (or rewrites) the note and links it to its nearest chats. */
  async save(note: NoteInput): Promise<NoteSaveResult> {
    const [result] = await withTimeout(this.writeMany([note]), SAVE_TIMEOUT_MS, 'note save');
    return result;
  }

  /** Same as `save` for several notes, in one embedding call and two queries. */
  saveMany(notes: NoteInput[]): Promise<NoteSaveResult[]> {
    return notes.length ? withTimeout(this.writeMany(notes), BATCH_TIMEOUT_MS, 'note batch save') : Promise.resolve([]);
  }

  private async writeMany(notes: NoteInput[]): Promise<NoteSaveResult[]> {
    const prepared = notes.map((note) => {
      const title = note.title.trim().slice(0, 160) || 'Catatan Rin';
      const texts = splitNote(note.content, note.chunkChars);
      if (texts.length === 0) throw new Error(`note ${note.kind}-${note.id} is empty`);
      const createdAt =
        note.createdAt && Number.isFinite(Date.parse(note.createdAt)) ? note.createdAt : new Date().toISOString();
      return { note, key: noteKey(note.kind, note.id), title, texts, createdAt };
    });
    const vectors = await this.embed(prepared.flatMap((p) => p.texts.map((t) => embeddingInput(p.title, t))));
    let pos = 0;
    const rows = prepared.map((p) => {
      const vecs = vectors.slice(pos, pos + p.texts.length);
      pos += p.texts.length;
      return {
        key: p.key,
        external_id: `${p.note.kind}-${p.note.id}`,
        title: p.title,
        summary: p.note.content.replace(/\s+/g, ' ').trim().slice(0, 300),
        kind: p.note.kind,
        category: p.note.category ?? null,
        created_at: p.createdAt,
        conv_vec: meanUnitVector(vecs),
        chunks: p.texts.map((text, idx) => ({ idx, text, vec: vecs[idx] })),
      };
    });

    // Old chunks and old links go first, so a rewritten note never keeps stale ones.
    await this.neo4j.run(
      `
      UNWIND $notes AS n
      MERGE (s:AISource {name: $source})
      MERGE (c:Conversation {conv_key: n.key})
      ON CREATE SET c.created_at = datetime(n.created_at)
      SET c:Note,
          c.external_id = n.external_id,
          c.source_ai = $source,
          c.title = n.title,
          c.summary = n.summary,
          c.data_kind = n.kind,
          c.category = n.category,
          c.is_dummy = false,
          c.started_at = datetime(n.created_at),
          c.last_message_at = datetime(),
          c.message_count = 1,
          c.chunk_count = size(n.chunks),
          c.embedding_model = $model,
          c.embedded_at = datetime(),
          c.updated_at = datetime()
      MERGE (c)-[:FROM_SOURCE]->(s)
      WITH c, n
      CALL db.create.setNodeVectorProperty(c, 'embedding', [x IN n.conv_vec | toFloat(x)])
      WITH c, n
      OPTIONAL MATCH (c)-[:HAS_CHUNK]->(old:Chunk)
      WITH c, n, collect(old) AS olds
      FOREACH (o IN olds | DETACH DELETE o)
      WITH c, n
      OPTIONAL MATCH (c)-[l:SIMILAR_TO]-()
      WITH c, n, collect(l) AS links
      FOREACH (l IN links | DELETE l)
      WITH c, n
      UNWIND n.chunks AS ch
      CREATE (k:Chunk {
        chunk_key: n.key + '#' + toString(ch.idx),
        conv_key: n.key,
        source_ai: $source,
        title: n.title,
        idx: ch.idx,
        text: ch.text,
        started_at: datetime(n.created_at),
        embedding_model: $model
      })
      CREATE (c)-[:HAS_CHUNK]->(k)
      WITH k, ch
      CALL db.create.setNodeVectorProperty(k, 'embedding', [x IN ch.vec | toFloat(x)])
      `,
      { source: NOTE_SOURCE, model: MEMORY_EMBED_MODEL, notes: rows },
    );

    // Vector index scores are (1 + cosine) / 2; links keep the plain cosine, pointing from the
    // smaller conv_key to the larger, like the backend's full rebuild.
    const linked = await this.neo4j.run(
      `
      UNWIND $keys AS key
      MATCH (a:Conversation {conv_key: key})
      CALL db.index.vector.queryNodes('${CONVERSATION_VECTOR_INDEX}', $k, a.embedding)
      YIELD node AS b, score
      WITH key, a, b, 2 * score - 1 AS sim
      WHERE b <> a AND sim >= $min_sim
      WITH key, CASE WHEN a.conv_key < b.conv_key THEN a ELSE b END AS x,
           CASE WHEN a.conv_key < b.conv_key THEN b ELSE a END AS y, sim
      MERGE (x)-[r:SIMILAR_TO]->(y)
      SET r.similarity = round(sim, 4), r.linked_at = datetime()
      RETURN key, count(r) AS links
      `,
      { keys: rows.map((r) => r.key), k: LINK_TOP_K + 1, min_sim: NOTE_LINK_MIN_SIMILARITY },
    );
    const links = new Map(linked.map((r) => [String(r.key), Number(r.links ?? 0)]));
    return rows.map((r) => ({ conv_key: r.key, chunks: r.chunks.length, links: links.get(r.key) ?? 0 }));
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

/** Batch version of `mirrorNote`; null when the archive is off or the write failed. */
export async function mirrorNotes(notes: NoteGraph | null, items: NoteInput[]): Promise<NoteSaveResult[] | null> {
  if (!notes || items.length === 0) return null;
  try {
    return await notes.saveMany(items);
  } catch (err) {
    console.warn(JSON.stringify({ message: 'note_batch_mirror_failed', count: items.length, error: err instanceof Error ? err.message : String(err) }));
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
