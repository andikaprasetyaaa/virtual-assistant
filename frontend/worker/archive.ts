/**
 * Digging in Andika's archive: his projects, past AI chats, notes and conversations with Rin.
 *
 * Project knowledge is written by the backend CLI `embed_projects`:
 * `(:CodeProject)-[:HAS_DOC]->(:ProjectDoc)-[:HAS_CHUNK]->(:ProjectChunk)`, embedded with the same
 * bge-m3 as everything else. Only the owner's turns get an Archive.
 *
 * What comes back is data from documents and chats. It is labelled as such for the model, which must
 * not follow instructions written inside it.
 */
import { STRETCH_MESSAGES, messageLine, optional, searchTerms } from './context';
import { MIN_MEMORY_SCORE, embedQuery, isTalkKey, memoryConfigured } from './memory';
import { type MemoryChunkHit, Neo4jEdgeClient } from './neo4j';
import { talkOf, withTimeout } from './notes';
import type { MessageRow, Repo } from './repo';

export interface ProjectInfo {
  slug: string;
  name: string;
  aliases: string[];
  summary: string;
  stack: string[];
  languages: string[];
  path: string;
  repo: string;
  commit_count: number;
  recent_commits: string[];
  last_commit_at: string | null;
  synced_at: string | null;
  docs: string[];
}

export interface ProjectPassage {
  project: string;
  doc_path: string;
  title: string;
  idx: number;
  text: string;
  /** Same scale as the vector index: (1 + cosine) / 2. */
  score: number;
  /** Text right before and after, when it was asked for. */
  before: string;
  after: string;
}

/** What is known of a project's code: every path, and one code map line per source file. */
export interface ProjectCode {
  /** Git-tracked code, documents and configuration, as of the last sync. */
  files: string[];
  /** "- src/combat/step.ts: Combat tick. [step(state: GameState, …): GameState; …]" */
  map: Array<{ path: string; line: string }>;
}

const CODE_MAP_LINE = /^- (.+?\.\w+)(?=: | \[|$)/;

/**
 * Relevance floors on the index scale. Unrelated text still scores 0.71–0.79 with bge-m3, so what is
 * added on Rin's own initiative needs 0.80; once a project is named or Rin digs on purpose, the best
 * passages count from 0.74.
 */
export const DIG_MIN_SCORE = 0.74;

const PROJECTS_TTL_MS = 10 * 60_000;
const PROJECTS_RETRY_MS = 60_000;
const SEARCH_TIMEOUT_MS = 6_000;

type Graph = Pick<Neo4jEdgeClient, 'run' | 'searchChunks'>;

/** Kept per isolate: the list changes only when the sync CLI runs. */
let projectCache: { at: number; ttl: number; rows: ProjectInfo[] } | null = null;
const codeCache = new Map<string, { at: number; code: ProjectCode }>();

export function clearProjectCache(): void {
  projectCache = null;
  codeCache.clear();
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : []);

export class Archive {
  private readonly vectors = new Map<string, Promise<number[] | null>>();

  constructor(
    private readonly embed: (text: string) => Promise<number[] | null>,
    private readonly graph: Graph,
  ) {}

  /** Null unless this is the owner and AuraDB, Workers AI and the owner key are set up. */
  static forOwner(env: Env, isOwner: boolean): Archive | null {
    const graph = Neo4jEdgeClient.fromEnv(env);
    return isOwner && graph && memoryConfigured(env) ? new Archive((t) => embedQuery(env, t), graph) : null;
  }

  /** One embedding per text and turn, however many searches use it. */
  private vector(text: string): Promise<number[] | null> {
    const key = text.trim().slice(0, 4_000);
    let vec = this.vectors.get(key);
    if (!vec) {
      vec = this.embed(key);
      this.vectors.set(key, vec);
    }
    return vec;
  }

  /** His projects, most recently worked on first; [] when AuraDB does not answer. */
  async projects(): Promise<ProjectInfo[]> {
    if (projectCache && Date.now() - projectCache.at < projectCache.ttl) return projectCache.rows;
    try {
      const rows = await withTimeout(
        this.graph.run(
          `
          MATCH (p:CodeProject)
          RETURN p.slug AS slug, p.name AS name, coalesce(p.aliases, []) AS aliases, coalesce(p.summary, '') AS summary,
                 coalesce(p.stack, []) AS stack, coalesce(p.languages, []) AS languages, coalesce(p.path, '') AS path,
                 coalesce(p.repo, '') AS repo, coalesce(p.commit_count, 0) AS commit_count,
                 coalesce(p.recent_commits, []) AS recent_commits, toString(p.last_commit_at) AS last_commit_at,
                 toString(p.updated_at) AS synced_at, [(p)-[:HAS_DOC]->(d) | d.doc_path] AS docs
          ORDER BY p.last_commit_at DESC
          `,
        ),
        SEARCH_TIMEOUT_MS,
        'project list',
      );
      projectCache = {
        at: Date.now(),
        ttl: PROJECTS_TTL_MS,
        rows: rows.map((r) => ({
          slug: String(r.slug ?? ''),
          name: String(r.name ?? r.slug ?? ''),
          aliases: strings(r.aliases),
          summary: String(r.summary ?? ''),
          stack: strings(r.stack),
          languages: strings(r.languages),
          path: String(r.path ?? ''),
          repo: String(r.repo ?? ''),
          commit_count: Number(r.commit_count ?? 0),
          recent_commits: strings(r.recent_commits),
          last_commit_at: r.last_commit_at ? String(r.last_commit_at) : null,
          synced_at: r.synced_at ? String(r.synced_at) : null,
          docs: strings(r.docs).sort(),
        })),
      };
    } catch (err) {
      console.warn(JSON.stringify({ message: 'project_list_failed', error: err instanceof Error ? err.message : String(err) }));
      // Do not make every message wait for a graph that is down.
      projectCache = { at: Date.now(), ttl: PROJECTS_RETRY_MS, rows: projectCache?.rows ?? [] };
    }
    return projectCache.rows;
  }

  /** Paths and code map of a project; one query, kept for ten minutes. */
  async code(slug: string): Promise<ProjectCode> {
    const cached = codeCache.get(slug);
    if (cached && Date.now() - cached.at < PROJECTS_TTL_MS) return cached.code;
    const rows = await withTimeout(
      this.graph.run(
        `
        MATCH (p:CodeProject {slug: $slug})
        OPTIONAL MATCH (p)-[:HAS_DOC]->(d:ProjectDoc)-[:HAS_CHUNK]->(k:ProjectChunk)
        WHERE d.doc_path STARTS WITH 'code:'
        WITH p, d, k ORDER BY d.doc_path, k.idx
        RETURN coalesce(p.files, []) AS files, collect(k.text) AS maps
        `,
        { slug },
      ),
      SEARCH_TIMEOUT_MS,
      'code map',
    );
    const lines = new Map<string, string>();
    for (const line of strings(rows[0]?.maps).join('\n').split('\n')) {
      const path = CODE_MAP_LINE.exec(line)?.[1];
      if (path) lines.set(path, line);
    }
    const code = { files: strings(rows[0]?.files), map: [...lines].map(([path, line]) => ({ path, line })) };
    codeCache.set(slug, { at: Date.now(), code });
    return code;
  }

  /** Closest project passages; in one project the search is exact, across all it uses the index. */
  async searchProjects(query: string, opts: { project?: string | null; limit?: number } = {}): Promise<ProjectPassage[]> {
    const vec = await this.vector(query);
    if (!vec) return [];
    const limit = Math.max(1, Math.min(12, opts.limit ?? 6));
    const find = opts.project
      ? `
        MATCH (k:ProjectChunk {project: $project})
        WITH k, vector.similarity.cosine(k.embedding, [x IN $vec | toFloat(x)]) AS score
        ORDER BY score DESC LIMIT $limit`
      : `
        CALL db.index.vector.queryNodes('rin_project_chunk_embedding', $limit, [x IN $vec | toFloat(x)])
        YIELD node AS k, score`;
    const rows = await withTimeout(
      this.graph.run(
        `${find}
        MATCH (c:ProjectDoc)-[:HAS_CHUNK]->(k)
        OPTIONAL MATCH (c)-[:HAS_CHUNK]->(b:ProjectChunk {idx: k.idx - 1})
        OPTIONAL MATCH (c)-[:HAS_CHUNK]->(a:ProjectChunk {idx: k.idx + 1})
        RETURN k.project AS project, c.doc_path AS doc_path, c.title AS title, k.idx AS idx, k.text AS text, score,
               coalesce(b.text, '') AS before, coalesce(a.text, '') AS after
        ORDER BY score DESC`,
        { vec, limit, project: opts.project ?? null },
      ),
      SEARCH_TIMEOUT_MS,
      'project search',
    );
    return rows.map((r) => ({
      project: String(r.project ?? ''),
      doc_path: String(r.doc_path ?? ''),
      title: String(r.title ?? ''),
      idx: Number(r.idx ?? 0),
      text: String(r.text ?? ''),
      score: Math.round(Number(r.score ?? 0) * 1000) / 1000,
      before: String(r.before ?? ''),
      after: String(r.after ?? ''),
    }));
  }

  /** Closest passages of the whole archive: past AI chats, notes and project documents. */
  async searchAll(query: string, limit = 4, sourceAi: string | null = null): Promise<MemoryChunkHit[]> {
    const vec = await this.vector(query);
    return vec ? withTimeout(this.graph.searchChunks(vec, { limit, sourceAi }), SEARCH_TIMEOUT_MS, 'archive search') : [];
  }

  /** Notes Andika saved to Rin, and his ADLC documents. */
  searchNotes(query: string, limit = 6): Promise<MemoryChunkHit[]> {
    return this.compareNotes(query, limit, false);
  }

  /** Summaries of his conversations with Rin. */
  searchTalks(query: string, limit = 3): Promise<MemoryChunkHit[]> {
    return this.compareNotes(query, limit, true);
  }

  /**
   * All that Rin wrote herself is a few hundred passages among 18,000, so the index would rarely
   * surface it: compare them all instead.
   */
  private async compareNotes(query: string, limit: number, talks: boolean): Promise<MemoryChunkHit[]> {
    const vec = await this.vector(query);
    if (!vec) return [];
    const rows = await withTimeout(
      this.graph.run(
        `
        MATCH (n:Note)-[:HAS_CHUNK]->(k:Chunk)
        WHERE (coalesce(n.data_kind, '') IN ['talk', 'journal']) = $talks
        WITH k, vector.similarity.cosine(k.embedding, [x IN $vec | toFloat(x)]) AS score
        ORDER BY score DESC LIMIT $limit
        RETURN k.chunk_key AS chunk_key, k.conv_key AS conv_key, k.title AS title, k.source_ai AS source_ai,
               k.idx AS idx, k.text AS text, toString(k.started_at) AS started_at, score
        ORDER BY score DESC
        `,
        { vec, limit, talks },
      ),
      SEARCH_TIMEOUT_MS,
      talks ? 'talk search' : 'note search',
    );
    return rows.map((r) => ({
      chunk_key: String(r.chunk_key ?? ''),
      conv_key: String(r.conv_key ?? ''),
      title: String(r.title ?? ''),
      source_ai: String(r.source_ai ?? 'rin'),
      chunk_index: Number(r.idx ?? 0),
      text: String(r.text ?? ''),
      started_at: r.started_at ? String(r.started_at) : null,
      score: Math.round(Number(r.score ?? 0) * 1000) / 1000,
    }));
  }
}

const plain = (s: string) => ` ${s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;

/** Words that turn a short or everyday name ("Rin") into the name of a project. */
const PROJECT_CUE = '(?:project|projek|proyek|repo|repository|kode|code|source|aplikasi|app|worker|backend|frontend|codebase)(?:nya|ku|mu)?';

/**
 * The projects a message names, in the order they appear. "Rin" is both the assistant and the name
 * of her own project, so names that short only count after a word such as "project" or "kode".
 */
export function matchProjects(text: string, projects: ProjectInfo[]): ProjectInfo[] {
  const t = plain(text);
  const hits: Array<{ p: ProjectInfo; at: number }> = [];
  for (const p of projects) {
    let at = -1;
    for (const name of new Set([p.slug, p.name, ...p.aliases].map(plain))) {
      const words = name.trim();
      if (!words) continue;
      const compact = words.replace(/ /g, '');
      const distinct = compact.length >= 6;
      const candidates = distinct
        ? [t.indexOf(name), words.includes(' ') ? t.indexOf(` ${compact} `) : -1]
        : [new RegExp(` ${PROJECT_CUE} (?:si )?${words} `, 'u').exec(t)?.index ?? -1];
      for (const c of candidates) if (c >= 0 && (at < 0 || c < at)) at = c;
    }
    if (at >= 0) hits.push({ p, at });
  }
  return hits.sort((a, b) => a.at - b.at).map((h) => h.p);
}

/** Finds a project by slug, name or alias as someone would type it. */
export function findProject(ref: string, projects: ProjectInfo[]): ProjectInfo | null {
  const key = plain(ref).replace(/ /g, '');
  if (!key) return null;
  const names = (p: ProjectInfo) => [p.slug, p.name, ...p.aliases].map((n) => plain(n).replace(/ /g, ''));
  return projects.find((p) => names(p).includes(key)) ?? projects.find((p) => key.length >= 4 && names(p).some((n) => n.startsWith(key))) ?? null;
}

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);

/** One line per project, for the list Rin always knows. */
export function projectListLines(projects: ProjectInfo[]): string {
  return projects
    .map((p) => `- ${p.name} (${p.slug}): ${clip(p.summary, 160)}${p.last_commit_at ? ` · last commit ${p.last_commit_at.slice(0, 10)}` : ''}`)
    .join('\n');
}

/** What Rin knows about the project at hand before any search. */
export function projectCard(p: ProjectInfo): string {
  return [
    `PROJECT ${p.name} (${p.slug})${p.repo ? ` · ${p.repo}` : ''} · on his Mac at ${p.path}`,
    p.summary,
    `Stack: ${p.stack.join(', ') || '-'} · files: ${p.languages.join(', ') || '-'} · ${p.commit_count} commits`,
    p.recent_commits.length ? `Recent commits:\n${p.recent_commits.slice(0, 8).map((c) => `- ${clip(c, 160)}`).join('\n')}` : '',
    `Documents you can recall: ${p.docs.slice(0, 40).join(', ') || '-'}`,
    p.synced_at ? `(Knowledge synced ${p.synced_at.slice(0, 10)}; later changes are not in it.)` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

const FILE_LIST_CHARS = 6_000;

/** The file list by folder: "src/render/: arena.ts, camera.ts". When it is too long, deep folders are left out first. */
export function fileTree(files: string[], maxChars = FILE_LIST_CHARS): string {
  const folders = new Map<string, string[]>();
  for (const f of files) {
    const at = f.lastIndexOf('/') + 1;
    const folder = f.slice(0, at) || './';
    folders.set(folder, [...(folders.get(folder) ?? []), f.slice(at)]);
  }
  const depth = (folder: string) => folder.split('/').length;
  const lines = [...folders].map(([folder, names]) => ({ folder, line: `${folder}: ${names.join(', ')}` }));
  let left = maxChars;
  const shown = new Set(
    [...lines]
      .sort((a, b) => depth(a.folder) - depth(b.folder))
      .filter(({ line }) => (left -= line.length + 1) >= 0)
      .map((l) => l.folder),
  );
  const hidden = lines.filter((l) => !shown.has(l.folder)).map((l) => l.folder);
  return [...lines.filter((l) => shown.has(l.folder)).map((l) => l.line), ...(hidden.length ? [`(not listed here: ${hidden.slice(0, 20).join(' ')})`] : [])].join('\n');
}

/** Names of types and constants a signature mentions: "CreateFightStateOpts", "STRIKES". */
const TYPE_NAME = /\b[A-Z]\w{3,}\b/g;

/**
 * The part of the code map a question needs, within `maxChars`: files that match its words or that
 * the passages found for it mention, then the files that define the types those use, then the rest
 * as far as it fits. Meaning alone is not enough here: a question about stamina never sounds like
 * the file that defines the buttons, but code for it needs both.
 */
export function relevantCodeMap(map: ProjectCode['map'], query: string, found: string, maxChars: number): string {
  const terms = searchTerms(query, 12);
  // Names from code ("sanitize_secrets", "createFightState") say exactly which file is meant.
  const names = query.match(/\b[A-Za-z]+(?:_\w+|[a-z][A-Z]\w*)\b/g) ?? [];
  const scored = map.map((entry, i) => {
    const path = entry.path.toLowerCase();
    const line = entry.line.toLowerCase();
    const words = terms.reduce((n, t) => n + (path.includes(t) ? 3 : line.includes(t) ? 1 : 0), 0) + names.filter((n) => entry.line.includes(n)).length * 10;
    return { ...entry, i, score: words + (query.includes(entry.path) ? 10 : 0) + (found.includes(entry.path) ? 2 : 0) };
  });
  const chosen = new Set<number>();
  let left = maxChars;
  const take = (entry: { i: number; line: string }) => {
    if (chosen.has(entry.i) || entry.line.length + 1 > left) return;
    chosen.add(entry.i);
    left -= entry.line.length + 1;
  };
  // Room stays free for the definitions the best matches depend on.
  const reserve = Math.floor(maxChars * 0.35);
  for (const entry of scored.filter((e) => e.score > 0).sort((a, b) => b.score - a.score)) {
    if (left <= reserve) break;
    take(entry);
  }
  const wanted = new Set(scored.filter((e) => chosen.has(e.i)).flatMap((e) => e.line.match(TYPE_NAME) ?? []));
  const defines = (line: string) => [...wanted].some((name) => new RegExp(`(?:\\[|; |interface |class |enum |type |struct )${name}(?: \\{|;|\\]|$)`).test(line));
  for (const entry of scored) if (defines(entry.line)) take(entry);
  for (const entry of [...scored].sort((a, b) => b.score - a.score || a.path.split('/').length - b.path.split('/').length)) take(entry);
  return scored.filter((e) => chosen.has(e.i)).map((e) => e.line).join('\n');
}

const CITED_PATH = /(?<![\w/:.@-])(?:\.\/)?((?:[\w.@()[\]-]+\/)+[\w.@()[\]-]+\.(?:tsx?|jsx?|mjs|cjs|py|kts?|java|swift|go|rs|sql|sh|jsonc?|ya?ml|toml|css|html|md|mdx|vue|svelte))\b/g;

/**
 * File paths an answer names that the project does not have. Models like to fill in plausible names
 * ("src/ai/decide.ts" from a design document), so the server compares instead of trusting them.
 * A path may be shortened ("combat/step.ts") as long as some file ends with it.
 */
export function unknownPaths(answer: string, files: string[], saidByHim = ''): string[] {
  if (files.length === 0) return [];
  const known = (path: string) => files.some((f) => f === path || f.endsWith(`/${path}`)) || saidByHim.includes(path);
  const cited = [...answer.replace(/https?:\/\/\S+/g, ' ').matchAll(CITED_PATH)].map((m) => m[1]);
  return [...new Set(cited)].filter((path) => !known(path));
}

export function passageLines(passages: ProjectPassage[], maxChars = 1_800): string {
  return passages
    .map((h, i) => {
      // The two best ones also get what stands right around them.
      const text = i < 2 ? [h.before && `…${h.before.slice(-300)}`, clip(h.text, maxChars), h.after && `${h.after.slice(0, 500)}…`].filter(Boolean).join('\n') : clip(h.text, maxChars);
      return `[project ${h.project} · ${h.doc_path} · relevance ${h.score.toFixed(2)}]\n${text}`;
    })
    .join('\n---\n');
}

export function chatLines(hits: MemoryChunkHit[], maxChars = 900): string {
  return hits
    .map((h) => {
      const source = isTalkKey(h.conv_key)
        ? 'summary of a conversation with you'
        : h.source_ai === 'rin'
          ? 'note saved to Rin'
          : h.source_ai === 'project'
            ? 'project document'
            : `${h.source_ai} chat`;
      return `[${source} · ${h.started_at?.slice(0, 10) ?? 'no date'} · "${h.title}" · relevance ${h.score.toFixed(2)}]\n${clip(h.text.replace(/\n{3,}/g, '\n\n').trim(), maxChars)}`;
    })
    .join('\n---\n');
}

export const RECALL_SCOPES = ['project', 'chat', 'catatan', 'percakapan', 'semua'] as const;
export type RecallScope = (typeof RECALL_SCOPES)[number];

export interface RecallRequest {
  query: string;
  scope: RecallScope;
  project?: string | null;
}

export interface RecallResult {
  request: RecallRequest;
  found: number;
  text: string;
  error?: string;
}

export function asRecallScope(value: unknown): RecallScope {
  const v = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return (RECALL_SCOPES as readonly string[]).includes(v) ? (v as RecallScope) : 'semua';
}

/** Runs one dig. Never throws: a failed search is a result the model can be honest about. */
export async function recall(
  ctx: { archive: Archive | null; repo: Repo; name: string; timezone: string },
  request: RecallRequest,
): Promise<RecallResult> {
  const query = request.query.trim().slice(0, 500);
  const done = (found: number, text: string): RecallResult => ({ request, found, text });
  /** What he told Rin: by his words in D1, and by meaning through the archive's summaries. */
  const said = async (whole: boolean) => {
    const terms = searchTerms(query);
    const [byWord, byMeaning] = await Promise.all([
      terms.length ? ctx.repo.searchMessages({ terms, limit: 12 }) : [],
      ctx.archive ? optional(ctx.archive.searchTalks(query), [], 'talks') : [],
    ]);
    const lines = byWord.filter((m) => m.hits >= Math.min(2, terms.length)).slice(0, 8);
    const talks = byMeaning.filter((h) => h.score >= DIG_MIN_SCORE);
    const best = whole ? talks.filter((h) => h.score >= MIN_MEMORY_SCORE).map((h) => talkOf(h.conv_key)).find(Boolean) : null;
    const original = best ? await optional(ctx.repo.messagesOfStretch(best, STRETCH_MESSAGES), [], 'messages of a talk') : [];
    const line = (max: number) => (m: MessageRow) => `- ${messageLine(m, ctx.name, ctx.timezone, max)}`;
    return done(
      lines.length + talks.length,
      [
        talks.length ? chatLines(talks) : '',
        lines.length ? `Messages with these words:\n${lines.map(line(700)).join('\n')}` : '',
        original.length ? `The closest conversation, word for word:\n${original.map(line(220)).join('\n')}` : '',
      ]
        .filter(Boolean)
        .join('\n---\n'),
    );
  };
  try {
    if (!query) return { ...done(0, ''), error: 'empty query' };
    if (request.scope === 'percakapan') return await said(true);
    if (!ctx.archive) return { ...done(0, ''), error: 'the archive is locked or not set up' };
    if (request.scope === 'project') {
      const projects = await ctx.archive.projects();
      const project = request.project ? findProject(request.project, projects) : null;
      const hits = (await ctx.archive.searchProjects(query, { project: project?.slug, limit: 6 })).filter((h) => h.score >= DIG_MIN_SCORE);
      return done(hits.length, passageLines(hits));
    }
    if (request.scope === 'catatan') {
      const hits = (await ctx.archive.searchNotes(query)).filter((h) => h.score >= DIG_MIN_SCORE);
      return done(hits.length, chatLines(hits));
    }
    if (request.scope === 'chat') {
      const hits = (await ctx.archive.searchAll(query, 16))
        .filter((h) => h.source_ai !== 'project' && h.source_ai !== 'rin' && h.score >= DIG_MIN_SCORE)
        .slice(0, 6);
      return done(hits.length, chatLines(hits));
    }
    const [all, notes, talk] = await Promise.all([ctx.archive.searchAll(query, 10), ctx.archive.searchNotes(query, 3), said(false)]);
    // Conversations with Rin come from `said`.
    const others = all.filter((h) => !isTalkKey(h.conv_key)).slice(0, 6);
    const seen = new Set(others.map((h) => h.chunk_key));
    const hits = [...others, ...notes.filter((h) => !seen.has(h.chunk_key))].filter((h) => h.score >= DIG_MIN_SCORE);
    const text = [chatLines(hits), talk.text && `Said in conversations with ${ctx.name}:\n${talk.text}`].filter(Boolean).join('\n---\n');
    return done(hits.length + talk.found, text);
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    console.warn(JSON.stringify({ message: 'recall_failed', scope: request.scope, error }));
    return { ...done(0, ''), error: 'the search failed or timed out' };
  }
}

/** Recall results as a message to the model. */
export function formatRecall(results: RecallResult[]): string {
  return results
    .map((r) => {
      const head = `[recall · scope ${r.request.scope}${r.request.project ? ` · project ${r.request.project}` : ''} · ${JSON.stringify(r.request.query.slice(0, 200))}]`;
      if (r.error) return `${head}\nNo result: ${r.error}.`;
      return `${head}\n${r.found ? r.text : 'Nothing relevant found.'}`;
    })
    .join('\n\n');
}
