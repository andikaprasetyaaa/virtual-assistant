/**
 * Zero-dependency Neo4j AuraDB HTTP Query API v2 Edge Client for Cloudflare Workers
 * + Canonical Knowledge Graph Ontology Definition.
 */

export const ONTOLOGY_SCHEMA = {
  version: '1.0',
  node_types: [
    { label: 'Person', color: '#f472b6', description: 'User, creator, teammate, or named individual referenced in conversations.' },
    { label: 'Project', color: '#38bdf8', description: 'Software system, repository, product, or ongoing engineering initiative.' },
    { label: 'Technology', color: '#34d399', description: 'Programming language, framework, database, cloud platform, or AI model.' },
    { label: 'Tool', color: '#fbbf24', description: 'CLI, SDK, IDE, bot platform, or external API/automation utility.' },
    { label: 'Concept', color: '#a78bfa', description: 'Architectural pattern, methodology, ML paradigm, or domain concept.' },
    { label: 'Goal', color: '#fb7185', description: 'Personal, technical, career, or training objective.' },
    { label: 'Preference', color: '#2dd4bf', description: 'Working style, UX/communication rule, or engineering taste.' },
    { label: 'Decision', color: '#f97316', description: 'Explicit technical or strategic choice recorded across sessions.' },
    { label: 'Organization', color: '#94a3b8', description: 'Company, lab, community, or team.' },
    { label: 'Topic', color: '#818cf8', description: 'Broader subject domain or recurring knowledge theme.' },
  ],
  provenance_nodes: [
    { label: 'Conversation', properties: ['conv_key', 'source_ai', 'title', 'summary', 'data_kind', 'is_dummy'], description: 'Imported chat session, Claude Project, or Claude Memory snapshot.' },
    { label: 'AISource', properties: ['name'], description: 'Origin AI platform (claude, chatgpt, gemini, rin, etc.).' },
  ],
  relation_types: [
    { type: 'USES', domain: ['Person', 'Project'], range: ['Technology', 'Tool', 'Concept'], description: 'Actively uses a technology or tool.' },
    { type: 'WORKS_ON', domain: ['Person', 'Organization'], range: ['Project', 'Goal', 'Topic'], description: 'Builds, owns, or works on an initiative.' },
    { type: 'PREFERS', domain: ['Person'], range: ['Preference', 'Technology', 'Concept'], description: 'Favored approach, rule, or stack.' },
    { type: 'DECIDED', domain: ['Person', 'Project'], range: ['Decision', 'Technology', 'Concept'], description: 'Made a concrete technical or product decision.' },
    { type: 'SOLVED_WITH', domain: ['Project', 'Topic', 'Concept'], range: ['Technology', 'Concept', 'Tool'], description: 'Resolved a blocker or bug using a technique/tool.' },
    { type: 'LEARNED', domain: ['Person'], range: ['Concept', 'Technology', 'Topic'], description: 'Acquired skill, insight, or domain knowledge.' },
    { type: 'BUILT_WITH', domain: ['Project', 'Tool'], range: ['Technology', 'Tool', 'Concept'], description: 'Implementation stack of a system.' },
    { type: 'PART_OF', domain: ['Project', 'Concept', 'Tool', 'Technology'], range: ['Project', 'Topic', 'Concept'], description: 'Component or subsystem membership.' },
    { type: 'RELATES_TO', domain: ['Concept', 'Topic', 'Project'], range: ['Concept', 'Topic', 'Project'], description: 'Semantic association across topics.' },
    { type: 'DEPENDS_ON', domain: ['Project', 'Technology', 'Tool'], range: ['Technology', 'Tool', 'Concept'], description: 'Runtime or architectural dependency.' },
    { type: 'COMPARED_WITH', domain: ['Technology', 'Concept', 'Tool'], range: ['Technology', 'Concept', 'Tool'], description: 'Evaluated trade-offs between alternatives.' },
    { type: 'AVOIDS', domain: ['Person', 'Project'], range: ['Technology', 'Concept', 'Preference'], description: 'Explicitly rejected or avoided anti-pattern.' },
    { type: 'SUPERSEDES', domain: ['Decision', 'Technology', 'Concept'], range: ['Decision', 'Technology', 'Concept'], description: 'Replaces an older decision or tech choice.' },
    { type: 'GOAL_OF', domain: ['Goal', 'Project'], range: ['Person', 'Organization', 'Project'], description: 'Objective owned by a person or initiative.' },
    { type: 'BELONGS_TO', domain: ['Project', 'Goal', 'Preference'], range: ['Person', 'Organization', 'Topic'], description: 'Ownership or domain classification.' },
    { type: 'COLLABORATES_WITH', domain: ['Person', 'Organization'], range: ['Person', 'Organization', 'Project'], description: 'Working or organizational collaboration.' },
  ],
} as const;

export interface Neo4jQueryResult {
  data?: {
    fields?: string[];
    values?: unknown[][];
  };
  errors?: Array<{ code?: string; message?: string }>;
}

export interface EdgeGraphNode {
  id: string;
  label: string;
  entity_type: string;
  summary: string;
  aliases: string[];
  source_ais: string[];
  mention_count: number;
  confidence: number;
}

export interface EdgeGraphEdge {
  source: string;
  target: string;
  relation_type: string;
  fact: string;
  source_ai: string;
  confidence: number;
}

/** One passage of a past AI chat, found by vector similarity (see worker/memory.ts). */
export interface MemoryChunkHit {
  chunk_key: string;
  conv_key: string;
  title: string;
  source_ai: string;
  chunk_index: number;
  text: string;
  started_at: string | null;
  score: number;
}

/** Vector index over :Chunk embeddings, created by the backend's `embed_knowledge` CLI. */
export const CHUNK_VECTOR_INDEX = 'rin_chunk_embedding';

export interface EdgeGraphStats {
  connected: boolean;
  backend: string;
  entity_count: number;
  relation_count: number;
  conversation_count: number;
  multi_ai_entity_count: number;
  chunk_count: number;
  embedded_conversation_count: number;
  sources: Record<string, number>;
  entity_types: Record<string, number>;
  error?: string;
}

function toRecords(res: Neo4jQueryResult): Array<Record<string, unknown>> {
  const fields = res.data?.fields ?? [];
  const rows = res.data?.values ?? [];
  return rows.map((row) => {
    const obj: Record<string, unknown> = {};
    fields.forEach((f, idx) => {
      obj[f] = row[idx];
    });
    return obj;
  });
}

function normalizeKey(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s+#./-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[\W_]+|[\W_]+$/gu, '');
}

export class Neo4jEdgeClient {
  private readonly queryUrl: string;
  private readonly authHeader: string;

  constructor(uri: string, username: string, password: string, database = 'neo4j') {
    const host = uri
      .trim()
      .replace(/^neo4j\+s:\/\//i, '')
      .replace(/^bolt\+s:\/\//i, '')
      .replace(/^https?:\/\//i, '')
      .replace(/\/+$/, '');
    const db = (database || 'neo4j').trim();
    this.queryUrl = `https://${host}/db/${encodeURIComponent(db)}/query/v2`;
    this.authHeader = `Basic ${btoa(`${username.trim()}:${password.trim()}`)}`;
  }

  static fromEnv(env: Env): Neo4jEdgeClient | null {
    const uri = env.NEO4J_URI?.trim();
    const user = env.NEO4J_USERNAME?.trim();
    const pw = env.NEO4J_PASSWORD?.trim();
    if (!uri || !user || !pw) return null;
    return new Neo4jEdgeClient(uri, user, pw, env.NEO4J_DATABASE || 'neo4j');
  }

  async run(statement: string, parameters: Record<string, unknown> = {}): Promise<Array<Record<string, unknown>>> {
    const resp = await fetch(this.queryUrl, {
      method: 'POST',
      headers: {
        Authorization: this.authHeader,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ statement, parameters }),
      signal: AbortSignal.timeout(10_000),
    });

    if (!resp.ok) {
      const txt = await resp.text().catch(() => '');
      throw new Error(`Neo4j HTTP ${resp.status}: ${txt.slice(0, 200)}`);
    }
    const payload = (await resp.json()) as Neo4jQueryResult;
    if (payload.errors && payload.errors.length > 0) {
      throw new Error(payload.errors.map((e) => e.message || e.code).join('; '));
    }
    return toRecords(payload);
  }

  async getStatus(): Promise<EdgeGraphStats> {
    try {
      const [countRows, srcRows, typeRows] = await Promise.all([
        this.run(
          `
          OPTIONAL MATCH (e:Entity)
          WITH count(e) AS entities,
               sum(CASE WHEN size(coalesce(e.source_ais, [])) > 1 THEN 1 ELSE 0 END) AS multi_ai
          OPTIONAL MATCH (c:Conversation)
          WITH entities, multi_ai, count(c) AS conversations
          OPTIONAL MATCH (:Entity)-[r]->(:Entity)
          WITH entities, multi_ai, conversations, count(r) AS relations
          OPTIONAL MATCH (k:Chunk)
          WITH entities, multi_ai, conversations, relations, count(k) AS chunks
          OPTIONAL MATCH (ec:Conversation) WHERE ec.chunk_count > 0
          RETURN entities, multi_ai, conversations, relations, chunks, count(ec) AS embedded
          `,
        ),
        this.run(
          `
          MATCH (c:Conversation)
          RETURN coalesce(c.source_ai, 'unknown') AS source_ai, count(c) AS cnt
          `,
        ),
        this.run(
          `
          MATCH (e:Entity)
          RETURN coalesce(e.entity_type, 'Concept') AS etype, count(e) AS cnt
          `,
        ),
      ]);

      const c = countRows[0] ?? {};
      const sources: Record<string, number> = {};
      for (const r of srcRows) {
        if (r.source_ai) sources[String(r.source_ai)] = Number(r.cnt ?? 0);
      }
      const entityTypes: Record<string, number> = {};
      for (const r of typeRows) {
        if (r.etype) entityTypes[String(r.etype)] = Number(r.cnt ?? 0);
      }

      return {
        connected: true,
        backend: 'neo4j_aura_http',
        entity_count: Number(c.entities ?? 0),
        relation_count: Number(c.relations ?? 0),
        conversation_count: Number(c.conversations ?? 0),
        multi_ai_entity_count: Number(c.multi_ai ?? 0),
        chunk_count: Number(c.chunks ?? 0),
        embedded_conversation_count: Number(c.embedded ?? 0),
        sources,
        entity_types: entityTypes,
      };
    } catch (err) {
      return {
        connected: false,
        backend: 'neo4j_aura_http',
        entity_count: 0,
        relation_count: 0,
        conversation_count: 0,
        multi_ai_entity_count: 0,
        chunk_count: 0,
        embedded_conversation_count: 0,
        sources: {},
        entity_types: {},
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async getSubgraph(opts: {
    sourceAi?: string | null;
    entityType?: string | null;
    limit?: number;
  } = {}): Promise<{ nodes: EdgeGraphNode[]; edges: EdgeGraphEdge[] }> {
    const srcFilter = opts.sourceAi?.trim().toLowerCase() || null;
    const typeFilter = opts.entityType?.trim() || null;
    const limit = Math.max(1, Math.min(250, opts.limit ?? 120));

    const nodeRows = await this.run(
      `
      MATCH (e:Entity)
      WHERE ($source_ai IS NULL OR $source_ai IN coalesce(e.source_ais, []))
        AND ($entity_type IS NULL OR coalesce(e.entity_type, 'Concept') = $entity_type)
      RETURN e.canonical_key AS id,
             e.name AS label,
             coalesce(e.entity_type, 'Concept') AS entity_type,
             coalesce(e.summary, '') AS summary,
             coalesce(e.aliases, []) AS aliases,
             coalesce(e.source_ais, []) AS source_ais,
             coalesce(e.mention_count, 1) AS mention_count,
             coalesce(e.confidence, 0.8) AS confidence
      ORDER BY mention_count DESC, label ASC
      LIMIT $limit
      `,
      { source_ai: srcFilter, entity_type: typeFilter, limit },
    );

    const nodes: EdgeGraphNode[] = nodeRows.map((r) => ({
      id: String(r.id ?? ''),
      label: String(r.label ?? r.id ?? ''),
      entity_type: String(r.entity_type ?? 'Concept'),
      summary: String(r.summary ?? ''),
      aliases: Array.isArray(r.aliases) ? r.aliases.map(String) : [],
      source_ais: Array.isArray(r.source_ais) ? r.source_ais.map(String) : [],
      mention_count: Number(r.mention_count ?? 1),
      confidence: Number(r.confidence ?? 0.8),
    }));

    const ids = nodes.map((n) => n.id).filter(Boolean);
    let edges: EdgeGraphEdge[] = [];
    if (ids.length > 0) {
      const edgeRows = await this.run(
        `
        MATCH (a:Entity)-[r]->(b:Entity)
        WHERE a.canonical_key IN $ids AND b.canonical_key IN $ids
          AND ($source_ai IS NULL OR r.source_ai = $source_ai)
        RETURN a.canonical_key AS source,
               b.canonical_key AS target,
               type(r) AS relation_type,
               coalesce(r.fact, '') AS fact,
               coalesce(r.source_ai, '') AS source_ai,
               coalesce(r.confidence, 0.8) AS confidence
        LIMIT $edge_limit
        `,
        { ids, source_ai: srcFilter, edge_limit: limit * 4 },
      );
      edges = edgeRows.map((r) => ({
        source: String(r.source ?? ''),
        target: String(r.target ?? ''),
        relation_type: String(r.relation_type ?? 'RELATES_TO'),
        fact: String(r.fact ?? ''),
        source_ai: String(r.source_ai ?? ''),
        confidence: Number(r.confidence ?? 0.8),
      }));
    }

    return { nodes, edges };
  }

  /**
   * Nearest chat passages to `vector` (cosine). Keeps at most `maxPerConversation` passages per
   * conversation so one long chat cannot fill every slot.
   */
  async searchChunks(
    vector: number[],
    opts: { sourceAi?: string | null; limit?: number; maxPerConversation?: number } = {},
  ): Promise<MemoryChunkHit[]> {
    const limit = Math.max(1, Math.min(20, opts.limit ?? 6));
    const perConv = Math.max(1, opts.maxPerConversation ?? 2);
    const rows = await this.run(
      `
      CALL db.index.vector.queryNodes('${CHUNK_VECTOR_INDEX}', $top_k, [x IN $vec | toFloat(x)])
      YIELD node AS k, score
      WHERE $source_ai IS NULL OR k.source_ai = $source_ai
      RETURN k.chunk_key AS chunk_key, k.conv_key AS conv_key, k.title AS title,
             k.source_ai AS source_ai, k.idx AS idx, k.text AS text,
             toString(k.started_at) AS started_at, score
      ORDER BY score DESC
      `,
      { top_k: Math.min(120, limit * 6), vec: vector, source_ai: opts.sourceAi?.trim().toLowerCase() || null },
    );
    const seen = new Map<string, number>();
    const hits: MemoryChunkHit[] = [];
    for (const r of rows) {
      const conv = String(r.conv_key ?? '');
      const n = seen.get(conv) ?? 0;
      if (n >= perConv) continue;
      seen.set(conv, n + 1);
      hits.push({
        chunk_key: String(r.chunk_key ?? ''),
        conv_key: conv,
        title: String(r.title ?? ''),
        source_ai: String(r.source_ai ?? ''),
        chunk_index: Number(r.idx ?? 0),
        text: String(r.text ?? ''),
        started_at: r.started_at ? String(r.started_at) : null,
        score: Math.round(Number(r.score ?? 0) * 1000) / 1000,
      });
      if (hits.length >= limit) break;
    }
    return hits;
  }

  async search(query: string, opts: { sourceAi?: string | null; limit?: number } = {}) {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const srcFilter = opts.sourceAi?.trim().toLowerCase() || null;
    const limit = Math.max(1, Math.min(30, opts.limit ?? 10));

    const rows = await this.run(
      `
      MATCH (e:Entity)
      WHERE ($source_ai IS NULL OR $source_ai IN coalesce(e.source_ais, []))
        AND (
          toLower(coalesce(e.name, '')) CONTAINS $q
          OR toLower(coalesce(e.summary, '')) CONTAINS $q
          OR toLower(coalesce(e.aliases_text, '')) CONTAINS $q
          OR toLower(coalesce(e.entity_type, '')) CONTAINS $q
        )
      OPTIONAL MATCH (e)-[r]-(n:Entity)
      RETURN e.canonical_key AS canonical_key,
             e.name AS name,
             coalesce(e.entity_type, 'Concept') AS entity_type,
             coalesce(e.summary, '') AS summary,
             coalesce(e.source_ais, []) AS source_ais,
             coalesce(e.mention_count, 1) AS mention_count,
             collect(DISTINCT CASE WHEN n IS NOT NULL THEN {
               target_key: n.canonical_key,
               target_name: n.name,
               relation_type: type(r),
               fact: coalesce(r.fact, ''),
               source_ai: coalesce(r.source_ai, '')
             } ELSE null END)[0..8] AS connections
      ORDER BY mention_count DESC
      LIMIT $limit
      `,
      { q, source_ai: srcFilter, limit },
    );

    return rows.map((r) => ({
      canonical_key: String(r.canonical_key ?? ''),
      name: String(r.name ?? ''),
      entity_type: String(r.entity_type ?? 'Concept'),
      summary: String(r.summary ?? ''),
      source_ais: Array.isArray(r.source_ais) ? r.source_ais.map(String) : [],
      score: 1.0,
      connections: Array.isArray(r.connections) ? r.connections.filter(Boolean) : [],
    }));
  }

  async getEntity(keyOrName: string, limit = 40) {
    const key = normalizeKey(keyOrName);
    const entRows = await this.run(
      `
      MATCH (e:Entity)
      WHERE e.canonical_key = $key OR toLower(e.name) = toLower($raw)
      OPTIONAL MATCH (e)-[:MENTIONED_IN]->(c:Conversation)
      RETURN e.canonical_key AS canonical_key,
             e.name AS name,
             coalesce(e.entity_type, 'Concept') AS entity_type,
             coalesce(e.summary, '') AS summary,
             coalesce(e.aliases, []) AS aliases,
             coalesce(e.source_ais, []) AS source_ais,
             coalesce(e.mention_count, 1) AS mention_count,
             collect(DISTINCT CASE WHEN c IS NOT NULL THEN {
               conv_key: c.conv_key,
               source_ai: c.source_ai,
               title: c.title,
               data_kind: coalesce(c.data_kind, 'conversation')
             } ELSE null END) AS conversations
      LIMIT 1
      `,
      { key, raw: keyOrName },
    );

    if (entRows.length === 0 || !entRows[0].canonical_key) {
      return { found: false, entity: null, neighbors: [], edges: [], conversations: [] };
    }

    const row = entRows[0];
    const rootKey = String(row.canonical_key);
    const edgeRows = await this.run(
      `
      MATCH (a:Entity)-[r]->(b:Entity)
      WHERE a.canonical_key = $root_key OR b.canonical_key = $root_key
      RETURN a.canonical_key AS source,
             a.name AS source_name,
             coalesce(a.entity_type, 'Concept') AS source_type,
             b.canonical_key AS target,
             b.name AS target_name,
             coalesce(b.entity_type, 'Concept') AS target_type,
             type(r) AS relation_type,
             coalesce(r.fact, '') AS fact,
             coalesce(r.source_ai, '') AS source_ai
      LIMIT $limit
      `,
      { root_key: rootKey, limit },
    );

    const neighborsMap = new Map<string, { canonical_key: string; name: string; entity_type: string }>();
    const edges = edgeRows.map((er) => {
      const sk = String(er.source ?? '');
      const tk = String(er.target ?? '');
      if (sk !== rootKey && !neighborsMap.has(sk)) {
        neighborsMap.set(sk, {
          canonical_key: sk,
          name: String(er.source_name ?? sk),
          entity_type: String(er.source_type ?? 'Concept'),
        });
      }
      if (tk !== rootKey && !neighborsMap.has(tk)) {
        neighborsMap.set(tk, {
          canonical_key: tk,
          name: String(er.target_name ?? tk),
          entity_type: String(er.target_type ?? 'Concept'),
        });
      }
      return {
        source: sk,
        source_name: String(er.source_name ?? sk),
        target: tk,
        target_name: String(er.target_name ?? tk),
        relation_type: String(er.relation_type ?? 'RELATES_TO'),
        fact: String(er.fact ?? ''),
        source_ai: String(er.source_ai ?? ''),
      };
    });

    return {
      found: true,
      entity: {
        canonical_key: rootKey,
        name: String(row.name ?? rootKey),
        entity_type: String(row.entity_type ?? 'Concept'),
        summary: String(row.summary ?? ''),
        aliases: Array.isArray(row.aliases) ? row.aliases.map(String) : [],
        source_ais: Array.isArray(row.source_ais) ? row.source_ais.map(String) : [],
        mention_count: Number(row.mention_count ?? 1),
      },
      conversations: Array.isArray(row.conversations) ? row.conversations.filter(Boolean) : [],
      neighbors: [...neighborsMap.values()],
      edges,
    };
  }
}
