/** Stand-ins for what the Worker talks to: D1, the AI models, AuraDB, and the network. */
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const rin = await import(pathToFileURL(process.env.RIN_WORKER_BUNDLE).href);
const { Repo, adlc, archive } = rin;

// Workers have this one; Node does not.
crypto.subtle.timingSafeEqual ??= (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;

/** Tests that need the network install their own `fetch` with `network(t, handler)`. */
const offline = (input) => Promise.reject(new Error(`unexpected network call: ${typeof input === 'string' ? input : input.url}`));
globalThis.fetch = offline;

export function network(t, handler) {
  const calls = [];
  globalThis.fetch = async (input, init = {}) => {
    const call = { url: typeof input === 'string' ? input : input.url, init, body: undefined };
    if (typeof init.body === 'string') call.body = JSON.parse(init.body);
    if (init.body instanceof FormData) call.body = Object.fromEntries(init.body);
    calls.push(call);
    return handler(call);
  };
  t.after(() => {
    globalThis.fetch = offline;
  });
  return calls;
}

export const jsonResponse = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });

/** Hides the Worker's own log lines; returns them. */
export function quiet(t) {
  const lines = [];
  for (const level of ['warn', 'error', 'log']) t.mock.method(console, level, (line) => lines.push(line));
  return lines;
}

// ---------- D1 ----------

const MIGRATIONS = join(dirname(fileURLToPath(import.meta.url)), '../migrations');

/** One prepared statement with D1's own rules: no undefined values, short LIKE patterns. */
class Statement {
  constructor(d1, sql, params = []) {
    Object.assign(this, { d1, sql, params });
  }

  bind(...params) {
    if (params.length > 100) throw new Error('D1_ERROR: too many SQL variables');
    for (const p of params) {
      if (p === undefined) throw new Error("D1_TYPE_ERROR: Type 'undefined' not supported for value 'undefined'");
      if (/\bLIKE\b/.test(this.sql) && typeof p === 'string' && p.startsWith('%') && Buffer.byteLength(p) > 50) {
        throw new Error('D1_ERROR: LIKE or GLOB pattern too complex');
      }
    }
    return new Statement(this.d1, this.sql, params);
  }

  rows() {
    this.d1.queries += 1;
    return this.d1.db.prepare(this.sql).all(...this.params).map((r) => ({ ...r }));
  }

  async first(column) {
    const [row] = this.rows();
    return row ? (column ? row[column] : row) : null;
  }

  async all() {
    return { success: true, results: this.rows(), meta: { changes: 0 } };
  }

  async run() {
    this.d1.queries += 1;
    const { changes } = this.d1.db.prepare(this.sql).run(...this.params);
    return { success: true, results: [], meta: { changes: Number(changes) } };
  }
}

export class FakeD1 {
  queries = 0;

  /** `upTo`: the last migration that has run, e.g. '0003'. */
  constructor(upTo = '9999') {
    this.db = new DatabaseSync(':memory:');
    for (const file of readdirSync(MIGRATIONS).sort()) {
      if (file.slice(0, 4) <= upTo) this.db.exec(readFileSync(join(MIGRATIONS, file), 'utf8'));
    }
  }

  prepare(sql) {
    return new Statement(this, sql);
  }

  /** Runs in one go, as in D1: batches wait for each other, nothing gets in between, and it counts as one query. */
  async batch(statements) {
    const queries = this.queries + 1;
    this.db.exec('BEGIN');
    try {
      const results = statements.map((s) => ({ success: true, results: s.rows(), meta: { changes: 0 } }));
      this.db.exec('COMMIT');
      return results;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    } finally {
      this.queries = queries;
    }
  }

  all(sql, ...params) {
    return this.db.prepare(sql).all(...params).map((r) => ({ ...r }));
  }

  /** Every row of every table, to show that something changed nothing. */
  snapshot({ except = [] } = {}) {
    const tables = this.all("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").map((t) => t.name);
    return JSON.stringify(tables.filter((t) => !except.includes(t)).map((t) => [t, this.all(`SELECT * FROM ${t}`)]));
  }
}

const MINUTE = 60_000;
let serial = 0;

/**
 * Stores a conversation, one message a minute, the last one a minute ago (or ending at `endAt`).
 * `lines` are strings: user and assistant in turn, or { role, content }.
 */
export function talk(d1, sessionId, lines, { endAt = Date.now() - MINUTE, owner = true } = {}) {
  const insert = d1.db.prepare('INSERT INTO messages (id, session_id, role, content, created_at) VALUES (?1, ?2, ?3, ?4, ?5)');
  const at = (i) => new Date(endAt - (lines.length - 1 - i) * MINUTE).toISOString();
  lines.forEach((line, i) => {
    const m = typeof line === 'string' ? { role: i % 2 ? 'assistant' : 'user', content: line } : line;
    insert.run(`m${(serial += 1)}`, sessionId, m.role, m.content, at(i));
  });
  if (owner) {
    d1.db
      .prepare('INSERT INTO owner_sessions (session_id, first_seen, last_seen) VALUES (?1, ?2, ?3) ON CONFLICT(session_id) DO UPDATE SET last_seen = excluded.last_seen')
      .run(sessionId, at(0), at(lines.length - 1));
  }
}

// ---------- AI and AuraDB ----------

/** A brain that gives the scripted replies in order, and keeps what it was asked. */
export function fakeBrain(replies) {
  const queue = [...replies];
  const calls = [];
  return {
    calls,
    async generateJson(model, system, contents, opts) {
      calls.push({ model, system, contents: structuredClone(contents), opts });
      if (queue.length === 0) throw new Error('the test brain has no reply left');
      const next = queue.shift();
      const reply = typeof next === 'function' ? next(calls.at(-1)) : next;
      if (reply instanceof Error) throw reply;
      return { data: typeof reply === 'string' ? { reply, spoken: reply, emotion: 'warm', animation: 'nod', actions: [] } : reply, model };
    },
  };
}

export const project = (over) => ({
  slug: 'x',
  name: 'X',
  aliases: [],
  summary: '',
  stack: [],
  languages: [],
  path: '~/x',
  repo: '',
  commit_count: 1,
  recent_commits: [],
  last_commit_at: '2026-12-20T00:00:00Z',
  synced_at: '2026-12-23T00:00:00Z',
  docs: [],
  ...over,
});

/** Made-up projects next to this one, so that "Rin, …" is tested against the project called RIN. */
export const PROJECTS = [
  project({ slug: 'galeriku', name: 'galeriku', aliases: ['contoh-portofolio', 'contoh-ai-portfolio'], summary: 'Galeri foto.' }),
  project({ slug: 'virtual-assisten', name: 'Virtual Assisten', aliases: ['virtual-assistant', 'RIN', 'rin-assistant', 'rin-3d-studio'], summary: 'Rin, asisten virtual.' }),
  project({ slug: 'arena-duel', name: 'Arena Duel', aliases: [], summary: 'Game duel di browser.', stack: ['Three.js'], docs: ['README.md', 'docs/ARCHITECTURE.md'], recent_commits: ['2026-12-20 atur ulang stamina'] }),
  project({ slug: 'markas-4100', name: 'markas-4100', aliases: ['config-4100'], summary: 'Server di rumah.' }),
  project({ slug: 'serba-agent', name: 'serba-agent', aliases: [], summary: 'Kumpulan skill agent.' }),
  project({ slug: 'lumbung-data', name: 'lumbung-data', aliases: ['lumbung-frontend'], summary: 'Dashboard toko.' }),
];

export const passage = (over) => ({ project: 'arena-duel', doc_path: 'docs/ARCHITECTURE.md', title: 'Architecture', idx: 1, text: 'Stamina turun 8 per pukulan di src/sim/combat.ts.', score: 0.86, before: '', after: '', ...over });
export const chunk = (over) => ({ chunk_key: 'c1', conv_key: 'chatgpt:1', title: 'Chat lama', source_ai: 'chatgpt', idx: 0, chunk_index: 0, text: 'Isi chat lama.', started_at: '2026-01-02T00:00:00Z', score: 0.85, ...over });

export function fakeArchive({ projects = PROJECTS, passages = [], chunks = [], notes = [], talks = [], files = [], maps = [], down = false } = {}) {
  archive.clearProjectCache();
  const queries = [];
  const graph = {
    async run(query, params = {}) {
      queries.push({ query, params });
      if (down) throw new Error('AuraDB is paused');
      if (query.includes('MATCH (p:CodeProject)')) return projects;
      if (query.includes('AS files')) return [{ files, maps }];
      if (query.includes('ProjectChunk') || query.includes('rin_project_chunk_embedding')) {
        return passages.filter((p) => !params.project || p.project === params.project).slice(0, params.limit);
      }
      if (query.includes('(n:Note)')) return params.talks ? talks : notes;
      return [];
    },
    async searchChunks(_vec, { limit = 6 } = {}) {
      if (down) throw new Error('AuraDB is paused');
      return chunks.slice(0, limit);
    },
  };
  return Object.assign(new archive.Archive(async () => [1, 0, 0], graph), { queries });
}

/** AuraDB's side of saving notes: keeps what arrived, by conv_key. */
export function fakeNotes() {
  const saved = new Map();
  const state = { down: false, saved };
  const ai = { run: async (_model, { text }) => ({ data: text.map(() => [1, 0, 0]) }) };
  const neo4j = {
    async run(_query, params = {}) {
      if (state.down) throw new Error('AuraDB is paused');
      for (const n of params.notes ?? []) saved.set(n.key, n);
      return [];
    },
  };
  return Object.assign(state, { graph: new rin.notes.NoteGraph(ai, neo4j) });
}

/** What runAssistantTurn needs, for the owner or for a guest. */
export function assistantFor(d1, { owner = true, replies = [], graph = {}, ...over } = {}) {
  const repo = new Repo(d1);
  const brain = fakeBrain(replies);
  return {
    repo,
    brain,
    deps: {
      repo,
      name: 'Rin',
      timezone: 'Asia/Makassar',
      provider: 'auto',
      gemini: brain,
      geminiModel: 'fast-model',
      deepModel: 'deep-model',
      deepseek: null,
      research: { gemini: null, geminiModel: 'fast-model', deepseek: null, tavilyKey: null },
      owner,
      archive: owner ? fakeArchive(graph) : null,
      pastChats: owner,
      notes: null,
      adlc: owner ? new adlc.Adlc(repo) : null,
      telegram: false,
      ...over,
    },
  };
}

/** One chat turn as the routes run it: the message is stored first, the answer after. */
export async function say(a, sessionId, text, opts) {
  if (a.deps.owner) await a.repo.markOwnerSession(sessionId);
  await a.repo.addMessage(sessionId, 'user', text);
  const turn = await rin.assistant.runAssistantTurn(a.deps, sessionId, text, opts);
  await a.repo.addMessage(sessionId, 'assistant', turn.display_text, turn.emotion, turn.animation);
  return turn;
}

export const actions = (reply, ...list) => ({ reply, spoken: reply, emotion: 'warm', animation: 'nod', actions: list });

/** Long enough for a document to be decided on. */
export const doc = (text) => `${text}\n\n${'Isi dokumen yang cukup panjang untuk diputuskan. '.repeat(3)}`;
