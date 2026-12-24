import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  BookOpen,
  Database,
  Layers,
  Maximize2,
  Network,
  RefreshCw,
  Search,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { apiClient, isLocked } from '../services/apiClient';
import { OwnerUnlock } from './OwnerUnlock';
import type {
  GraphEdge,
  GraphEntityDetail,
  GraphNode,
  GraphOntologySchema,
  GraphStatsResponse,
} from '../types/graph';

interface KnowledgeGraphViewProps {
  onBackToStudio: () => void;
}

interface SimNode extends GraphNode {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
}

const DEFAULT_TYPE_COLOR: Record<string, string> = {
  Person: '#f472b6',
  Project: '#38bdf8',
  Technology: '#34d399',
  Tool: '#fbbf24',
  Concept: '#a78bfa',
  Goal: '#fb7185',
  Preference: '#2dd4bf',
  Decision: '#f97316',
  Organization: '#94a3b8',
  Topic: '#818cf8',
};

const SOURCE_FILTERS = [
  { id: 'all', label: 'All AIs' },
  { id: 'claude', label: 'Claude' },
  { id: 'chatgpt', label: 'ChatGPT' },
  { id: 'gemini', label: 'Gemini' },
  { id: 'rin', label: 'RIN' },
] as const;

/** What the page draws: entities from his chats, or his projects with their technologies and documents. */
const SHOWN = [
  { id: 'chats', label: 'Chat' },
  { id: 'projects', label: 'Project' },
] as const;
type Shown = (typeof SHOWN)[number]['id'];

export const KnowledgeGraphView: React.FC<KnowledgeGraphViewProps> = ({ onBackToStudio }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const [nodes, setNodes] = useState<GraphNode[]>([]);
  const [edges, setEdges] = useState<GraphEdge[]>([]);
  const [stats, setStats] = useState<GraphStatsResponse | null>(null);
  const [ontology, setOntology] = useState<GraphOntologySchema | null>(null);

  const [shown, setShown] = useState<Shown>(() =>
    new URLSearchParams(window.location.search).get('show') === 'projects' ? 'projects' : 'chats',
  );
  const [locked, setLocked] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const loadSeq = useRef(0);
  const [sourceFilter, setSourceFilter] = useState<string>('all');
  const [typeFilter, setTypeFilter] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [entityDetail, setEntityDetail] = useState<GraphEntityDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [ontologyOpen, setOntologyOpen] = useState(false);

  // Mutable simulation & camera state for 60 FPS canvas loop
  const simNodesRef = useRef<SimNode[]>([]);
  const simMapRef = useRef<Map<string, SimNode>>(new Map());
  const edgesRef = useRef<GraphEdge[]>([]);
  const cameraRef = useRef({ x: 0, y: 0, scale: 1 });
  const dragRef = useRef<{
    kind: 'pan' | 'node' | null;
    nodeId: string | null;
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
    moved: boolean;
  }>({ kind: null, nodeId: null, startX: 0, startY: 0, lastX: 0, lastY: 0, moved: false });
  const hoveredRef = useRef<string | null>(null);
  const selectedRef = useRef<string | null>(null);
  const searchRef = useRef('');

  hoveredRef.current = hoveredId;
  selectedRef.current = selectedId;
  searchRef.current = searchQuery.trim().toLowerCase();

  const colorMap = useMemo(() => {
    const m: Record<string, string> = { ...DEFAULT_TYPE_COLOR };
    for (const nt of ontology?.node_types ?? []) {
      m[nt.label] = nt.color;
    }
    return m;
  }, [ontology]);

  const loadGraph = useCallback(async () => {
    const seq = ++loadSeq.current;
    setLoading(true);
    setError('');
    try {
      const res =
        shown === 'projects'
          ? await apiClient.getProjectGraph()
          : await apiClient.getGraphSubgraph({
              sourceAi: sourceFilter === 'all' ? null : sourceFilter,
              entityType: typeFilter,
              limit: 160,
            });
      if (seq !== loadSeq.current) return; // Another view or filter was picked meanwhile.
      setLocked(false);
      // The project graph comes whole; a type then shows what the projects have of it.
      const all = shown === 'chats' || !typeFilter;
      setNodes(all ? res.nodes : res.nodes.filter((n) => n.entity_type === typeFilter || n.entity_type === 'Project'));
      setEdges(res.edges);
      setStats(res.stats);
      setOntology(res.ontology);
      if (!res.stats.connected) {
        setError(res.stats.error || 'Neo4j AuraDB is not connected.');
      }
    } catch (err) {
      if (seq !== loadSeq.current) return;
      if (isLocked(err)) {
        // Nothing of the graph stays behind the card.
        setLocked(true);
        setNodes([]);
        setEdges([]);
        setStats(null);
        setOntology(null);
        setSelectedId(null);
        setHoveredId(null);
        setEntityDetail(null);
      } else setError(err instanceof Error ? err.message : 'Failed to load Knowledge Graph');
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  }, [shown, sourceFilter, typeFilter]);

  const show = (next: Shown) => {
    setShown(next);
    setTypeFilter(null);
    setSelectedId(null);
    setHoveredId(null);
    window.history.replaceState({}, '', next === 'projects' ? '/graph?show=projects' : '/graph');
  };

  useEffect(() => {
    void loadGraph();
  }, [loadGraph]);

  // Fetch deep entity detail when a node is selected
  useEffect(() => {
    if (!selectedId) {
      setEntityDetail(null);
      return;
    }
    if (shown === 'projects') {
      // Everything about a project node came with the graph itself.
      const name = (id: string) => nodes.find((n) => n.id === id)?.label ?? id;
      const own = edges.filter((e) => e.source === selectedId || e.target === selectedId);
      setEntityDetail({
        found: true,
        entity: null,
        conversations: [],
        neighbors: [],
        edges: own.map((e) => ({ ...e, source_name: name(e.source), target_name: name(e.target) })),
      });
      return;
    }
    let cancelled = false;
    setDetailLoading(true);
    void apiClient
      .getGraphEntity(selectedId)
      .then((d) => {
        if (!cancelled) setEntityDetail(d);
      })
      .catch(() => {
        if (!cancelled) setEntityDetail(null);
      })
      .finally(() => {
        if (!cancelled) setDetailLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [edges, nodes, selectedId, shown]);

  const fitView = useCallback(() => {
    const el = containerRef.current;
    const list = simNodesRef.current;
    if (!el || list.length === 0) {
      cameraRef.current = { x: 0, y: 0, scale: 1 };
      return;
    }
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const n of list) {
      if (n.x < minX) minX = n.x;
      if (n.x > maxX) maxX = n.x;
      if (n.y < minY) minY = n.y;
      if (n.y > maxY) maxY = n.y;
    }
    const spanX = Math.max(220, maxX - minX + 160);
    const spanY = Math.max(220, maxY - minY + 160);
    const w = el.clientWidth || 800;
    const h = el.clientHeight || 600;
    const scale = Math.max(0.35, Math.min(1.35, Math.min((w * 0.82) / spanX, (h * 0.78) / spanY)));
    cameraRef.current = {
      x: (minX + maxX) * 0.5,
      y: (minY + maxY) * 0.5,
      scale,
    };
  }, []);

  // Initialize force-directed positions deterministically when graph data changes
  useEffect(() => {
    const prevMap = simMapRef.current;
    const nextNodes: SimNode[] = nodes.map((n, idx) => {
      const prev = prevMap.get(n.id);
      const angle = (idx / Math.max(1, nodes.length)) * Math.PI * 2;
      const ring = n.mention_count >= 3 ? 65 : 175 + (idx % 3) * 65;
      return {
        ...n,
        x: prev ? prev.x : Math.cos(angle) * ring,
        y: prev ? prev.y : Math.sin(angle) * ring,
        vx: 0,
        vy: 0,
        radius: Math.max(8, Math.min(20, 7 + Math.sqrt(Math.max(1, n.mention_count)) * 4.2)),
      };
    });
    simNodesRef.current = nextNodes;
    simMapRef.current = new Map(nextNodes.map((n) => [n.id, n]));
    edgesRef.current = edges;
    cameraRef.current = { x: 0, y: 0, scale: nodes.length > 0 ? 0.96 : 1 };
    const t = window.setTimeout(() => fitView(), 650);
    return () => window.clearTimeout(t);
  }, [nodes, edges, fitView]);

  // 60 FPS Force Simulation & Canvas Renderer
  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    let rafId = 0;
    let tick = 0;

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.max(1, container.clientWidth);
      const h = Math.max(1, container.clientHeight);
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(container);

    const stepAndDraw = () => {
      rafId = window.requestAnimationFrame(stepAndDraw);
      const list = simNodesRef.current;
      const edgeList = edgesRef.current;
      const nodeMap = simMapRef.current;

      // 1. Damped force layout physics
      tick += 1;
      const activeAlpha = tick < 240 ? 0.9 : 0.14;
      const nCount = list.length;

      for (let i = 0; i < nCount; i++) {
        const a = list[i];
        // Soft center gravity
        a.vx -= a.x * 0.0022 * activeAlpha;
        a.vy -= a.y * 0.0022 * activeAlpha;

        for (let j = i + 1; j < nCount; j++) {
          const b = list[j];
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const distSq = dx * dx + dy * dy + 120;
          const repulse = (3200 / distSq) * activeAlpha;
          const dist = Math.sqrt(distSq);
          const fx = (dx / dist) * repulse;
          const fy = (dy / dist) * repulse;
          a.vx -= fx;
          a.vy -= fy;
          b.vx += fx;
          b.vy += fy;
        }
      }

      for (const e of edgeList) {
        const s = nodeMap.get(e.source);
        const t = nodeMap.get(e.target);
        if (!s || !t) continue;
        const dx = t.x - s.x;
        const dy = t.y - s.y;
        const dist = Math.max(1, Math.hypot(dx, dy));
        const targetLen = 148;
        const spring = (dist - targetLen) * 0.014 * activeAlpha;
        const fx = (dx / dist) * spring;
        const fy = (dy / dist) * spring;
        s.vx += fx;
        s.vy += fy;
        t.vx -= fx;
        t.vy -= fy;
      }

      for (const n of list) {
        if (dragRef.current.kind === 'node' && dragRef.current.nodeId === n.id) {
          n.vx = 0;
          n.vy = 0;
          continue;
        }
        n.vx *= 0.84;
        n.vy *= 0.84;
        n.x += n.vx;
        n.y += n.vy;
      }

      // 2. Canvas render
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = canvas.width / dpr;
      const h = canvas.height / dpr;
      ctx.save();
      ctx.scale(dpr, dpr);

      // Background subtle radial depth
      const bg = ctx.createRadialGradient(w * 0.5, h * 0.45, 20, w * 0.5, h * 0.5, Math.max(w, h) * 0.72);
      bg.addColorStop(0, '#161b2e');
      bg.addColorStop(1, '#090b12');
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, w, h);

      const cam = cameraRef.current;
      ctx.translate(w * 0.5 - cam.x * cam.scale, h * 0.5 - cam.y * cam.scale);
      ctx.scale(cam.scale, cam.scale);

      const focusId = hoveredRef.current || selectedRef.current;
      const focusNeighbors = new Set<string>();
      if (focusId) {
        focusNeighbors.add(focusId);
        for (const e of edgeList) {
          if (e.source === focusId) focusNeighbors.add(e.target);
          if (e.target === focusId) focusNeighbors.add(e.source);
        }
      }
      const q = searchRef.current;

      // Draw directed edges + relation predicate labels when highlighted or zoomed in
      for (const e of edgeList) {
        const s = nodeMap.get(e.source);
        const t = nodeMap.get(e.target);
        if (!s || !t) continue;
        const isHighlighted = Boolean(focusId && (e.source === focusId || e.target === focusId));
        const dimmed = Boolean(focusId && !isHighlighted);

        ctx.strokeStyle = isHighlighted
          ? 'rgba(255, 255, 255, 0.72)'
          : dimmed
            ? 'rgba(255, 255, 255, 0.06)'
            : 'rgba(148, 163, 184, 0.25)';
        ctx.lineWidth = isHighlighted ? 1.8 / cam.scale : 1.0 / cam.scale;

        ctx.beginPath();
        ctx.moveTo(s.x, s.y);
        ctx.lineTo(t.x, t.y);
        ctx.stroke();

        // Directional arrowhead near target radius
        const dx = t.x - s.x;
        const dy = t.y - s.y;
        const dist = Math.max(1, Math.hypot(dx, dy));
        const ux = dx / dist;
        const uy = dy / dist;
        const ax = t.x - ux * (t.radius + 4);
        const ay = t.y - uy * (t.radius + 4);
        const arrowLen = isHighlighted ? 7 : 5;
        ctx.fillStyle = ctx.strokeStyle;
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.lineTo(ax - ux * arrowLen - uy * arrowLen * 0.48, ay - uy * arrowLen + ux * arrowLen * 0.48);
        ctx.lineTo(ax - ux * arrowLen + uy * arrowLen * 0.48, ay - uy * arrowLen - ux * arrowLen * 0.48);
        ctx.closePath();
        ctx.fill();

        if (isHighlighted || cam.scale > 1.12) {
          const mx = (s.x + t.x) * 0.5;
          const my = (s.y + t.y) * 0.5;
          ctx.font = `600 ${Math.max(8, 9.5 / Math.max(0.75, cam.scale))}px Inter, system-ui, sans-serif`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillStyle = isHighlighted ? 'rgba(255,255,255,0.92)' : 'rgba(203,213,225,0.55)';
          ctx.fillText(e.relation_type, mx, my - 4);
        }
      }

      // Draw Entity Nodes
      for (const n of list) {
        const col = colorMap[n.entity_type] || '#94a3b8';
        const isSelected = selectedRef.current === n.id;
        const isHovered = hoveredRef.current === n.id;
        const matchesSearch = Boolean(
          q && (n.label.toLowerCase().includes(q) || n.entity_type.toLowerCase().includes(q)),
        );
        const isFocusNeighbor = !focusId || focusNeighbors.has(n.id);
        const alpha = matchesSearch ? 1 : q ? 0.2 : isFocusNeighbor ? 1 : 0.16;

        ctx.globalAlpha = alpha;

        // Multi-AI halo ring for cross-AI unified entities
        if (n.source_ais.length > 1 || isSelected || isHovered || matchesSearch) {
          ctx.beginPath();
          ctx.arc(n.x, n.y, n.radius + (isSelected ? 5 : 3.5), 0, Math.PI * 2);
          ctx.strokeStyle = isSelected || matchesSearch ? '#ffffff' : `${col}99`;
          ctx.lineWidth = (isSelected ? 2 : 1.3) / Math.max(0.7, cam.scale);
          ctx.stroke();
        }

        // Core node circle
        ctx.beginPath();
        ctx.arc(n.x, n.y, n.radius, 0, Math.PI * 2);
        ctx.fillStyle = col;
        ctx.fill();

        // Subtle crisp outline
        ctx.strokeStyle = 'rgba(9, 11, 18, 0.85)';
        ctx.lineWidth = 1.4 / Math.max(0.7, cam.scale);
        ctx.stroke();

        // Crisp label below node
        const fontSize = Math.max(9.5, 11 / Math.max(0.72, cam.scale));
        ctx.font = `${n.mention_count >= 2 || isSelected ? 600 : 500} ${fontSize}px Inter, system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillStyle = 'rgba(248, 250, 252, 0.94)';
        ctx.fillText(n.label, n.x, n.y + n.radius + 5);
        ctx.globalAlpha = 1;
      }

      ctx.restore();
    };

    rafId = window.requestAnimationFrame(stepAndDraw);
    return () => {
      window.cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  }, [colorMap]);

  const screenToWorld = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    const cam = cameraRef.current;
    return {
      x: (sx - rect.width * 0.5) / cam.scale + cam.x,
      y: (sy - rect.height * 0.5) / cam.scale + cam.y,
    };
  };

  const findHitNode = (wx: number, wy: number): SimNode | null => {
    const list = simNodesRef.current;
    for (let i = list.length - 1; i >= 0; i--) {
      const n = list[i];
      if (Math.hypot(wx - n.x, wy - n.y) <= n.radius + 8) {
        return n;
      }
    }
    return null;
  };

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const { x, y } = screenToWorld(e.clientX, e.clientY);
    const hit = findHitNode(x, y);
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      kind: hit ? 'node' : 'pan',
      nodeId: hit ? hit.id : null,
      startX: e.clientX,
      startY: e.clientY,
      lastX: e.clientX,
      lastY: e.clientY,
      moved: false,
    };
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const d = dragRef.current;
    if (d.kind === 'node' && d.nodeId) {
      if (Math.hypot(e.clientX - d.startX, e.clientY - d.startY) > 4) d.moved = true;
      const { x, y } = screenToWorld(e.clientX, e.clientY);
      const node = simMapRef.current.get(d.nodeId);
      if (node) {
        node.x = x;
        node.y = y;
      }
      d.lastX = e.clientX;
      d.lastY = e.clientY;
      return;
    }
    if (d.kind === 'pan') {
      const dx = e.clientX - d.lastX;
      const dy = e.clientY - d.lastY;
      if (Math.hypot(e.clientX - d.startX, e.clientY - d.startY) > 4) d.moved = true;
      cameraRef.current.x -= dx / cameraRef.current.scale;
      cameraRef.current.y -= dy / cameraRef.current.scale;
      d.lastX = e.clientX;
      d.lastY = e.clientY;
      return;
    }
    const { x, y } = screenToWorld(e.clientX, e.clientY);
    const hit = findHitNode(x, y);
    setHoveredId(hit ? hit.id : null);
  };

  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const d = dragRef.current;
    if (!d.moved) {
      const { x, y } = screenToWorld(e.clientX, e.clientY);
      const hit = findHitNode(x, y);
      setSelectedId(hit ? hit.id : null);
    }
    dragRef.current.kind = null;
    dragRef.current.nodeId = null;
  };

  const onWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    const factor = e.deltaY < 0 ? 1.1 : 0.91;
    cameraRef.current.scale = Math.max(0.28, Math.min(2.6, cameraRef.current.scale * factor));
  };

  const selectedNode = useMemo(
    () => nodes.find((n) => n.id === selectedId) ?? null,
    [nodes, selectedId],
  );

  return (
    <div className="relative flex h-[100dvh] w-full max-w-[100vw] flex-col overflow-hidden bg-[#090b12] text-zinc-100 select-none">
      {/* Interactive Canvas */}
      <div ref={containerRef} className="relative flex-1 min-h-0">
        <canvas
          ref={canvasRef}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onWheel={onWheel}
          className="block h-full w-full cursor-grab active:cursor-grabbing touch-none"
        />

        {/* Top Navigation & Filters Bar */}
        <header className="pointer-events-none absolute inset-x-3 top-[max(0.75rem,env(safe-area-inset-top))] sm:inset-x-4 sm:top-4 z-20 flex flex-wrap items-center justify-between gap-2">
          <div className="pointer-events-auto flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onBackToStudio}
              className="flex h-9 items-center gap-1.5 rounded-full border border-white/14 bg-black/65 px-3 text-xs font-medium text-white/90 backdrop-blur-2xl transition hover:bg-white hover:text-zinc-950 cursor-pointer"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Rin Studio</span>
            </button>

            <div className="flex h-9 items-center gap-2 rounded-full border border-white/12 bg-black/60 px-3 text-xs backdrop-blur-2xl">
              <span
                className={`h-2 w-2 rounded-full ${
                  stats?.connected ? 'bg-emerald-400' : 'bg-amber-400'
                }`}
              />
              <Database className="h-3.5 w-3.5 text-white/75" />
              <span className="font-semibold text-white">AuraDB Graph</span>
              {stats && !locked && (
                <span className="hidden md:inline text-zinc-400">
                  {stats.entity_count} entities · {stats.relation_count} relations · {stats.conversation_count}{' '}
                  {shown === 'projects' ? 'projects' : 'sources'}
                </span>
              )}
            </div>

            <div className="flex h-9 items-center gap-0.5 rounded-full border border-white/12 bg-black/60 p-1 backdrop-blur-2xl" role="group" aria-label="Isi graph">
              {SHOWN.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => show(s.id)}
                  aria-pressed={shown === s.id}
                  className={`rounded-full px-2.5 py-1 text-[11px] font-medium transition cursor-pointer ${
                    shown === s.id ? 'bg-white text-zinc-950' : 'text-zinc-400 hover:text-white'
                  }`}
                >
                  {s.label}
                </button>
              ))}
            </div>
          </div>

          <div className="pointer-events-auto flex flex-wrap items-center gap-1.5">
            {/* Search Box */}
            <div className="flex h-9 items-center gap-1.5 rounded-full border border-white/12 bg-black/62 px-3 backdrop-blur-2xl">
              <Search className="h-3.5 w-3.5 text-zinc-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Cari entity / topik…"
                className="w-28 sm:w-40 bg-transparent text-xs text-white placeholder-zinc-500 outline-none"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="text-zinc-400 hover:text-white cursor-pointer"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>

            {/* AI Provenance Filter */}
            <div className={`hidden h-9 items-center gap-0.5 rounded-full border border-white/12 bg-black/60 p-1 backdrop-blur-2xl ${shown === 'chats' ? 'lg:flex' : ''}`}>
              {SOURCE_FILTERS.map((sf) => (
                <button
                  key={sf.id}
                  type="button"
                  onClick={() => setSourceFilter(sf.id)}
                  className={`rounded-full px-2.5 py-1 text-[11px] font-medium transition cursor-pointer ${
                    sourceFilter === sf.id
                      ? 'bg-white text-zinc-950'
                      : 'text-zinc-400 hover:text-white'
                  }`}
                >
                  {sf.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => setOntologyOpen((v) => !v)}
              className={`flex h-9 items-center gap-1.5 rounded-full border px-3 text-xs font-medium backdrop-blur-2xl transition cursor-pointer ${
                ontologyOpen
                  ? 'border-white bg-white text-zinc-950'
                  : 'border-white/12 bg-black/62 text-white/85 hover:bg-black/80'
              }`}
            >
              <BookOpen className="h-3.5 w-3.5" />
              <span>Ontology</span>
            </button>

            <button
              type="button"
              onClick={() => void loadGraph()}
              title="Refresh dari Neo4j AuraDB"
              className="flex h-9 w-9 items-center justify-center rounded-full border border-white/12 bg-black/62 text-white/80 backdrop-blur-2xl transition hover:bg-black/80 hover:text-white cursor-pointer"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </header>

        {locked && (
          <div className="absolute inset-0 z-10 flex items-center justify-center p-4">
            <div className="w-full max-w-sm rounded-2xl bg-zinc-950/92 shadow-2xl backdrop-blur-xl">
              <OwnerUnlock reason="Graph pengetahuan ini cuma untuk Andika. Masukkan kunci akses sekali di perangkat ini." onUnlocked={loadGraph} />
            </div>
          </div>
        )}

        {/* Empty / Loading / Error Banner */}
        {!locked && (loading || error || nodes.length === 0) && (
          <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center p-4">
            <div className="pointer-events-auto max-w-md rounded-2xl border border-white/14 bg-zinc-950/88 p-5 text-center shadow-2xl backdrop-blur-xl">
              <Network className="mx-auto mb-2 h-6 w-6 text-white/75" />
              <p className="text-sm font-semibold text-white">
                {loading
                  ? 'Memuat Knowledge Graph dari Neo4j AuraDB…'
                  : error
                    ? 'Koneksi AuraDB Perlu Perhatian'
                    : 'Belum ada node pada filter ini'}
              </p>
              {error && <p className="mt-1.5 text-xs text-rose-300">{error}</p>}
              {!loading && !error && nodes.length === 0 && (
                <p className="mt-1.5 text-xs text-zinc-400">
                  {shown === 'projects' ? (
                    <>
                      Jalankan <code className="text-zinc-200">embed_projects</code> di Mac untuk memasukkan project.
                    </>
                  ) : (
                    <>
                      Coba reset filter AI / tipe entity di bawah atau import data di folder{' '}
                      <code className="text-zinc-200">data/knowledge/</code>.
                    </>
                  )}
                </p>
              )}
            </div>
          </div>
        )}

        {/* Bottom-Left Clickable Ontology Legend */}
        <div className="pointer-events-auto absolute bottom-[max(0.75rem,env(safe-area-inset-bottom))] left-3 sm:bottom-4 sm:left-4 z-20 flex max-w-[calc(100vw-6.5rem)] flex-wrap items-center gap-1 rounded-2xl border border-white/12 bg-black/62 p-1.5 backdrop-blur-2xl">
          {(ontology?.node_types ?? Object.entries(DEFAULT_TYPE_COLOR).map(([label, color]) => ({ label, color }))).map(
            (nt) => {
              const count = stats?.entity_types?.[nt.label] ?? 0;
              const active = typeFilter === nt.label;
              return (
                <button
                  key={nt.label}
                  type="button"
                  onClick={() => setTypeFilter((cur) => (cur === nt.label ? null : nt.label))}
                  className={`flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[10px] font-medium transition cursor-pointer ${
                    active
                      ? 'bg-white text-zinc-950'
                      : count > 0
                        ? 'bg-white/[0.06] text-zinc-200 hover:bg-white/14'
                        : 'text-zinc-500 hover:text-zinc-300'
                  }`}
                >
                  <span
                    className="h-2 w-2 rounded-full shrink-0"
                    style={{ backgroundColor: nt.color }}
                  />
                  <span>{nt.label}</span>
                  {count > 0 && <span className="opacity-70">{count}</span>}
                </button>
              );
            },
          )}
        </div>

        {/* Bottom-Right Zoom Controls */}
        <div className="pointer-events-auto absolute bottom-[max(0.75rem,env(safe-area-inset-bottom))] right-3 sm:bottom-4 sm:right-4 z-20 flex flex-col gap-1 rounded-2xl border border-white/12 bg-black/65 p-1 backdrop-blur-2xl">
          <button
            type="button"
            onClick={() => {
              cameraRef.current.scale = Math.min(2.6, cameraRef.current.scale * 1.2);
            }}
            title="Zoom In"
            className="flex h-8 w-8 items-center justify-center rounded-xl text-white/80 hover:bg-white/12 hover:text-white cursor-pointer"
          >
            <ZoomIn className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => {
              cameraRef.current.scale = Math.max(0.28, cameraRef.current.scale * 0.82);
            }}
            title="Zoom Out"
            className="flex h-8 w-8 items-center justify-center rounded-xl text-white/80 hover:bg-white/12 hover:text-white cursor-pointer"
          >
            <ZoomOut className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={fitView}
            title="Fit View"
            className="flex h-8 w-8 items-center justify-center rounded-xl text-white/80 hover:bg-white/12 hover:text-white cursor-pointer"
          >
            <Maximize2 className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* Selected Node Inspector Drawer */}
        {selectedNode && (
          <aside className="pointer-events-auto absolute right-3 top-16 bottom-16 sm:right-4 sm:w-[340px] left-3 sm:left-auto z-30 flex flex-col rounded-3xl border border-white/14 bg-zinc-950/92 p-4 shadow-2xl backdrop-blur-2xl overflow-hidden">
            <div className="flex items-start justify-between gap-2 border-b border-white/10 pb-3">
              <div>
                <div className="flex items-center gap-1.5">
                  <span
                    className="h-2.5 w-2.5 rounded-full"
                    style={{ backgroundColor: colorMap[selectedNode.entity_type] || '#94a3b8' }}
                  />
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                    {selectedNode.entity_type}
                  </span>
                  <span className="text-[10px] text-zinc-500">
                    · {selectedNode.mention_count}x mentions
                  </span>
                </div>
                <h2 className="mt-1 text-base font-semibold text-white">{selectedNode.label}</h2>
                <div className="mt-1.5 flex flex-wrap gap-1">
                  {selectedNode.source_ais.map((s) => (
                    <span
                      key={s}
                      className="rounded-full border border-white/12 bg-white/8 px-2 py-0.5 text-[10px] uppercase text-zinc-200"
                    >
                      {s}
                    </span>
                  ))}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedId(null)}
                className="rounded-xl p-1 text-zinc-400 hover:bg-white/10 hover:text-white cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-3 flex-1 space-y-3 overflow-y-auto pr-1 text-xs">
              <p className="leading-relaxed text-zinc-200">
                {selectedNode.summary || 'No summary recorded yet.'}
              </p>

              {detailLoading ? (
                <p className="text-zinc-400">Memuat relasi & sumber percakapan…</p>
              ) : entityDetail?.found ? (
                <>
                  {entityDetail.edges.length > 0 && (
                    <div className="space-y-1.5">
                      <p className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                        Connected Facts ({entityDetail.edges.length})
                      </p>
                      {entityDetail.edges.map((ed, idx) => (
                        <button
                          key={`${ed.source}-${ed.relation_type}-${ed.target}-${idx}`}
                          type="button"
                          onClick={() =>
                            setSelectedId(ed.source === selectedNode.id ? ed.target : ed.source)
                          }
                          className="block w-full rounded-2xl border border-white/10 bg-white/[0.04] p-2.5 text-left transition hover:border-white/25 cursor-pointer"
                        >
                          <div className="flex flex-wrap items-center gap-1 text-[11px] font-medium text-white">
                            <span>{ed.source_name}</span>
                            <span className="rounded bg-white/12 px-1.5 py-0.5 text-[9px] font-semibold text-zinc-200">
                              {ed.relation_type}
                            </span>
                            <span>{ed.target_name}</span>
                          </div>
                          {ed.fact && <p className="mt-1 text-[11px] text-zinc-400">{ed.fact}</p>}
                        </button>
                      ))}
                    </div>
                  )}

                  {entityDetail.conversations.length > 0 && (
                    <div className="space-y-1.5">
                      <p className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                        Provenance Conversations ({entityDetail.conversations.length})
                      </p>
                      {entityDetail.conversations.map((c) => (
                        <div
                          key={c.conv_key}
                          className="rounded-xl border border-white/8 bg-white/[0.02] p-2"
                        >
                          <span className="text-[9px] font-semibold uppercase text-zinc-400">
                            {c.source_ai} {c.data_kind ? `· ${c.data_kind}` : ''}
                          </span>
                          <p className="mt-0.5 text-[11px] text-zinc-200">{c.title}</p>
                        </div>
                      ))}
                    </div>
                  )}
                </>
              ) : null}
            </div>
          </aside>
        )}

        {/* Ontology Reference Modal */}
        {ontologyOpen && ontology && (
          <div className="pointer-events-auto fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-sm">
            <div className="flex max-h-[85dvh] w-full max-w-2xl flex-col rounded-3xl border border-white/14 bg-zinc-950/95 p-5 shadow-2xl">
              <div className="flex items-center justify-between border-b border-white/10 pb-3">
                <div className="flex items-center gap-2">
                  <Layers className="h-4 w-4 text-white/80" />
                  <h3 className="text-sm font-semibold text-white">
                    RIN Knowledge Graph Ontology v{ontology.version}
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => setOntologyOpen(false)}
                  className="rounded-xl p-1 text-zinc-400 hover:bg-white/10 hover:text-white cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="mt-3 flex-1 space-y-4 overflow-y-auto pr-1 text-xs">
                <div>
                  <p className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                    Entity Node Classes ({ontology.node_types.length})
                  </p>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {ontology.node_types.map((nt) => (
                      <div
                        key={nt.label}
                        className="rounded-2xl border border-white/10 bg-white/[0.03] p-2.5"
                      >
                        <div className="flex items-center gap-2 font-semibold text-white">
                          <span
                            className="h-2.5 w-2.5 rounded-full"
                            style={{ backgroundColor: nt.color }}
                          />
                          <span>:Entity:{nt.label}</span>
                        </div>
                        <p className="mt-1 text-[11px] text-zinc-400">{nt.description}</p>
                      </div>
                    ))}
                  </div>
                </div>

                <div>
                  <p className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                    Typed Directed Predicates ({ontology.relation_types.length})
                  </p>
                  <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                    {ontology.relation_types.map((rt) => (
                      <div
                        key={rt.type}
                        className="rounded-xl border border-white/10 bg-white/[0.02] p-2"
                      >
                        <p className="font-mono text-[11px] font-semibold text-white">
                          [:{rt.type}]
                        </p>
                        <p className="text-[10px] text-zinc-400">{rt.description}</p>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
