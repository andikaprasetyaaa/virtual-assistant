export interface GraphNode {
  id: string;
  label: string;
  entity_type: string;
  summary: string;
  aliases: string[];
  source_ais: string[];
  mention_count: number;
  confidence?: number;
}

export interface GraphEdge {
  source: string;
  target: string;
  relation_type: string;
  fact: string;
  source_ai: string;
  confidence?: number;
}

export interface GraphStatsResponse {
  connected: boolean;
  backend: string;
  entity_count: number;
  relation_count: number;
  conversation_count: number;
  multi_ai_entity_count?: number;
  sources: Record<string, number>;
  entity_types: Record<string, number>;
  error?: string;
}

export interface OntologyNodeTypeSpec {
  label: string;
  color: string;
  description: string;
}

export interface OntologyRelationTypeSpec {
  type: string;
  domain: string[];
  range: string[];
  description: string;
}

export interface GraphOntologySchema {
  version: string;
  node_types: OntologyNodeTypeSpec[];
  provenance_nodes: Array<{
    label: string;
    properties: string[];
    description: string;
  }>;
  relation_types: OntologyRelationTypeSpec[];
}

export interface GraphSubgraphResponse {
  nodes: GraphNode[];
  edges: GraphEdge[];
  stats: GraphStatsResponse;
  ontology: GraphOntologySchema;
}

export interface GraphSearchConnection {
  target_key: string;
  target_name: string;
  relation_type: string;
  fact: string;
  source_ai: string;
}

export interface GraphSearchHit {
  canonical_key: string;
  name: string;
  entity_type: string;
  summary: string;
  source_ais: string[];
  score: number;
  connections: GraphSearchConnection[];
}

export interface GraphEntityDetail {
  found: boolean;
  entity: {
    canonical_key: string;
    name: string;
    entity_type: string;
    summary: string;
    aliases: string[];
    source_ais: string[];
    mention_count: number;
  } | null;
  conversations: Array<{
    conv_key: string;
    source_ai: string;
    title: string;
    data_kind?: string;
  }>;
  neighbors: Array<{
    canonical_key: string;
    name: string;
    entity_type: string;
  }>;
  edges: Array<{
    source: string;
    source_name: string;
    target: string;
    target_name: string;
    relation_type: string;
    fact: string;
    source_ai: string;
  }>;
}

/** Semantic memory of past AI chats (AuraDB chunks embedded with bge-m3). */
export interface PastChatMemoryStatus {
  configured: boolean;
  unlocked: boolean;
  embed_model: string;
  connected: boolean;
  chunk_count: number;
  embedded_conversation_count: number;
  sources: Record<string, number>;
  /** Latest self-learning run; only sent to the owner. */
  last_reflection?: ReflectionRun | null;
}

/** One self-learning run: Rin reflecting on her conversations with Andika. */
export interface ReflectionRun {
  id: string;
  ran_at: string;
  trigger: string;
  sessions: number;
  messages: number;
  facts: number;
  lessons: number;
  knowledge: number;
  journals: number;
  skipped: number;
  archived: number;
  archive_alive: number;
  engine: string | null;
  error: string | null;
}

export interface PastChatHit {
  chunk_key: string;
  conv_key: string;
  title: string;
  source_ai: string;
  chunk_index: number;
  text: string;
  started_at: string | null;
  score: number;
}

export interface PastChatSearchResponse {
  query: string;
  embed_model: string;
  took_ms: number;
  hits: PastChatHit[];
}
