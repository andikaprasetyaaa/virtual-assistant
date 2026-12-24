/**
 * Owner-only API behind the web app's head switch, project list and ADLC board.
 * index.ts checks the owner key before any request gets here.
 */
import { Adlc, asGate, asPhase, exportFiles, runDetail, runSummary } from './adlc';
import { Archive, type ProjectInfo, findProject } from './archive';
import { optional } from './context';
import { HEADS, asHeadId, asHeadMode } from './heads';
import type { EdgeGraphEdge, EdgeGraphNode } from './neo4j';
import { NoteGraph } from './notes';
import type { Repo } from './repo';
import { zipFiles } from './zip';

function reply(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

async function body(request: Request): Promise<Record<string, unknown>> {
  try {
    const data = await request.json();
    return data && typeof data === 'object' ? (data as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** What the project graph is made of, in the form of the ontology that the graph page draws. */
const PROJECT_ONTOLOGY = {
  version: '1.0',
  node_types: [
    { label: 'Project', color: '#38bdf8', description: 'Repository Andika yang sudah dipelajari Rin.' },
    { label: 'Technology', color: '#34d399', description: 'Bahasa, framework atau layanan yang dipakai sebuah project.' },
    { label: 'Document', color: '#fbbf24', description: 'Dokumen project yang bisa dicari Rin lewat makna.' },
  ],
  provenance_nodes: [],
  relation_types: [
    { type: 'USES', domain: ['Project'], range: ['Technology'], description: 'Project memakai teknologi ini.' },
    { type: 'HAS_DOC', domain: ['Project'], range: ['Document'], description: 'Dokumen milik project ini.' },
  ],
};

/** His projects, what they are built with (shared technologies tie them together) and their documents. */
export function projectGraph(projects: ProjectInfo[]) {
  const nodes = new Map<string, EdgeGraphNode>();
  const edges: EdgeGraphEdge[] = [];
  const add = (id: string, entity_type: string, label: string, summary: string, slug: string, size: number) => {
    const node = nodes.get(id) ?? { id, label, entity_type, summary, aliases: [], source_ais: [], mention_count: size, confidence: 1 };
    if (!node.source_ais.includes(slug)) node.source_ais.push(slug);
    nodes.set(id, node);
    return node;
  };
  const link = (source: string, target: string, relation_type: string, slug: string) => edges.push({ source, target, relation_type, fact: '', source_ai: slug, confidence: 1 });
  for (const p of projects) {
    const id = `project:${p.slug}`;
    // The code map and the commit history are stored as documents too (code:…, git:…).
    const docs = p.docs.filter((d) => !/^(code|git):/.test(d));
    const facts = [p.summary, `${p.commit_count} commit${p.last_commit_at ? `, terakhir ${p.last_commit_at.slice(0, 10)}` : ''}`, p.path];
    add(id, 'Project', p.name, facts.filter(Boolean).join(' · '), p.slug, Math.max(6, docs.length)).aliases = p.aliases;
    for (const name of new Set([...p.languages, ...p.stack])) {
      const tech = `tech:${name.toLowerCase()}`;
      if (edges.some((e) => e.source === id && e.target === tech)) continue;
      const node = add(tech, 'Technology', name, '', p.slug, 1);
      node.mention_count = node.source_ais.length;
      node.summary = `Dipakai di ${node.source_ais.length} project: ${node.source_ais.join(', ')}.`;
      link(id, tech, 'USES', p.slug);
    }
    for (const path of docs) {
      const doc = `doc:${p.slug}/${path}`;
      add(doc, 'Document', path.split('/').at(-1)!, `${p.name}: ${path}`, p.slug, 1);
      link(id, doc, 'HAS_DOC', p.slug);
    }
  }
  const all = [...nodes.values()];
  const count = (type: string) => all.filter((n) => n.entity_type === type).length;
  return {
    nodes: all,
    edges,
    stats: {
      connected: true,
      backend: 'neo4j',
      entity_count: all.length,
      relation_count: edges.length,
      conversation_count: projects.length,
      sources: {},
      entity_types: Object.fromEntries(PROJECT_ONTOLOGY.node_types.map((t) => [t.label, count(t.label)])),
    },
    ontology: PROJECT_ONTOLOGY,
  };
}

/** Paths served here. */
export const WORKBENCH_PATH = /^\/api\/v1\/(heads|projects|adlc)(\/|$)/;

export async function handleWorkbench(request: Request, env: Env, url: URL, repo: Repo, ctx: ExecutionContext): Promise<Response> {
  const { method } = request;
  const [area, ref, verb] = url.pathname.replace('/api/v1/', '').split('/').map(decodeURIComponent);
  const archive = Archive.forOwner(env, true);

  if (area === 'heads' && !ref) {
    const input = method === 'PUT' ? await body(request) : {};
    const sessionId = text(input.session_id ?? url.searchParams.get('session_id'), 80);
    if (!sessionId) return reply({ error: 'session_id is required' }, 400);
    const projects = (await archive?.projects()) ?? [];
    if (method === 'PUT') {
      const mode = asHeadMode(input.mode);
      if (input.mode !== undefined && !mode) return reply({ error: 'mode must be auto, asisten, developer or adlc' }, 400);
      const project = typeof input.project === 'string' ? findProject(input.project, projects) : null;
      if (typeof input.project === 'string' && !project) return reply({ error: 'Unknown project' }, 404);
      await repo.saveSessionState(sessionId, {
        ...(mode ? { head_mode: mode } : {}),
        ...(input.project !== undefined ? { project: project?.slug ?? null, project_at: project ? new Date().toISOString() : null } : {}),
      });
    } else if (method !== 'GET') {
      return reply({ error: 'Method not allowed' }, 405);
    }
    const state = await optional(repo.getSessionState(sessionId), null, 'session_state');
    const run = state?.adlc_run ? await optional(repo.getAdlcRun(state.adlc_run), null, 'adlc run') : null;
    return reply({
      heads: Object.values(HEADS).map(({ id, label, description }) => ({ id, label, description })),
      mode: asHeadMode(state?.head_mode) ?? 'auto',
      last_head: asHeadId(state?.last_head),
      project: state?.project ?? null,
      adlc: run ? runSummary(run) : null,
    });
  }

  if (area === 'projects' && method === 'GET') {
    if (!archive) return reply({ error: 'AuraDB is not set up' }, 503);
    if (ref === 'search') {
      const q = text(url.searchParams.get('q'), 500);
      if (!q) return reply({ error: 'q is required' }, 400);
      const slug = text(url.searchParams.get('project'), 80);
      const project = slug ? findProject(slug, await archive.projects()) : null;
      if (slug && !project) return reply({ error: 'Unknown project' }, 404);
      const hits = await archive.searchProjects(q, { project: project?.slug, limit: 8 });
      return reply({ query: q, hits: hits.map(({ project: p, doc_path, title, text: passage, score }) => ({ project: p, doc_path, title, text: passage, score })) });
    }
    const projects = await archive.projects();
    if (!ref) return reply({ projects });
    if (ref === 'graph') return reply(projectGraph(projects));
    const project = findProject(ref, projects);
    return project ? reply(project) : reply({ error: 'Unknown project' }, 404);
  }

  if (area === 'adlc') {
    const adlc = new Adlc(repo, NoteGraph.fromEnv(env), (work) => ctx.waitUntil(work));
    if (!ref) {
      if (method !== 'GET') return reply({ error: 'Method not allowed' }, 405);
      return reply({ runs: (await repo.listAdlcRuns(50)).map((run) => runSummary(run)) });
    }
    const view = await adlc.view(ref);
    if (!view) return reply({ error: 'Unknown ADLC run' }, 404);
    if (!verb && method === 'GET') return reply(runDetail(view));
    if (verb === 'export' && method === 'GET') {
      return new Response(zipFiles(exportFiles(view)), {
        headers: {
          'Content-Type': 'application/zip',
          'Content-Disposition': `attachment; filename="${view.run.code}-${view.run.slug}.zip"`,
          'Cache-Control': 'no-store',
        },
      });
    }
    // Buttons on the board: pressing one is Andika's own decision, so no words have to be read.
    if (verb === 'gate' && method === 'POST') {
      const input = await body(request);
      const gate = asGate(input.gate);
      if (!gate) return reply({ error: 'gate must be G1 to G5' }, 400);
      if (typeof input.version !== 'number') return reply({ error: 'version of the approved document is required' }, 400);
      const outcome = await adlc.approve(view, gate, text(input.note, 400) || `(tombol) Setujui ${gate}`, text(input.session_id, 80) || null, input.version);
      return reply({ ok: outcome.ok, message: outcome.message, run: runDetail(outcome.view) }, outcome.ok ? 200 : 409);
    }
    if (verb === 'reopen' && method === 'POST') {
      const input = await body(request);
      const phase = asPhase(input.phase);
      if (!phase) return reply({ error: 'Unknown phase' }, 400);
      const outcome = await adlc.reopen(view, phase, text(input.note, 400) || '(tombol) Buka lagi', text(input.session_id, 80) || null);
      return reply({ ok: outcome.ok, message: outcome.message, run: runDetail(outcome.view) }, outcome.ok ? 200 : 409);
    }
    if (verb === 'cancel' && method === 'POST') {
      const outcome = await adlc.close(view);
      return reply({ ok: outcome.ok, message: outcome.message, run: runDetail(outcome.view) }, outcome.ok ? 200 : 409);
    }
  }

  return reply({ error: 'Not Found' }, 404);
}
