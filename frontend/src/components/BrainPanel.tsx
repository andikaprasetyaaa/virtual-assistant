import React, { useState } from 'react';
import { BookOpen, Brain, ExternalLink, MessagesSquare, Network, Plus, Search, Trash2 } from 'lucide-react';
import { apiClient } from '../services/apiClient';
import { PastChatsPanel } from './PastChatsPanel';
import type { KnowledgeDoc, KnowledgeSearchHit, MemoryItem } from '../types/assistant';

interface BrainPanelProps {
  memories: MemoryItem[];
  docs: KnowledgeDoc[];
  onRefresh: () => void;
  onLocked: () => void;
}

export const BrainPanel: React.FC<BrainPanelProps> = ({ memories, docs, onRefresh, onLocked }) => {
  const [subTab, setSubTab] = useState<'memory' | 'knowledge' | 'chats'>('memory');
  const [memContent, setMemContent] = useState('');
  const [memCategory, setMemCategory] = useState('preference');

  const [docTitle, setDocTitle] = useState('');
  const [docContent, setDocContent] = useState('');
  const [searchQ, setSearchQ] = useState('');
  const [hits, setHits] = useState<KnowledgeSearchHit[]>([]);

  const handleAddMemory = async (ev: React.FormEvent) => {
    ev.preventDefault();
    if (!memContent.trim()) return;
    await apiClient.addMemory({
      content: memContent.trim(),
      category: memCategory,
      importance: 4,
    });
    setMemContent('');
    onRefresh();
  };

  const handleIngestDoc = async (ev: React.FormEvent) => {
    ev.preventDefault();
    if (!docTitle.trim() || !docContent.trim()) return;
    await apiClient.ingestKnowledge({
      title: docTitle.trim(),
      content: docContent.trim(),
    });
    setDocTitle('');
    setDocContent('');
    onRefresh();
  };

  const handleSearch = async (ev: React.FormEvent) => {
    ev.preventDefault();
    if (!searchQ.trim()) {
      setHits([]);
      return;
    }
    const res = await apiClient.searchKnowledge(searchQ.trim());
    setHits(res);
  };

  return (
    <div className="flex h-full flex-col gap-3">
      <div className="grid grid-cols-3 gap-1.5 rounded-2xl bg-white/5 p-1">
        <button
          type="button"
          onClick={() => setSubTab('memory')}
          className={`flex items-center justify-center gap-1.5 rounded-xl py-1.5 text-xs font-medium transition cursor-pointer ${
            subTab === 'memory' ? 'bg-white text-zinc-950' : 'text-zinc-300 hover:text-white'
          }`}
        >
          <Brain className="h-3.5 w-3.5" />
          Long-Term Memory ({memories.length})
        </button>
        <button
          type="button"
          onClick={() => setSubTab('knowledge')}
          className={`flex items-center justify-center gap-1.5 rounded-xl py-1.5 text-xs font-medium transition cursor-pointer ${
            subTab === 'knowledge' ? 'bg-white text-zinc-950' : 'text-zinc-300 hover:text-white'
          }`}
        >
          <BookOpen className="h-3.5 w-3.5" />
          Knowledge RAG ({docs.length})
        </button>
        <button
          type="button"
          onClick={() => setSubTab('chats')}
          className={`flex items-center justify-center gap-1.5 rounded-xl py-1.5 text-xs font-medium transition cursor-pointer ${
            subTab === 'chats' ? 'bg-white text-zinc-950' : 'text-zinc-300 hover:text-white'
          }`}
        >
          <MessagesSquare className="h-3.5 w-3.5" />
          Chat AI
        </button>
      </div>

      <a
        href="/graph"
        className="flex items-center justify-between rounded-2xl border border-white/12 bg-white/[0.04] px-3 py-2 text-xs text-white/90 transition hover:border-white/30 hover:bg-white/[0.08]"
      >
        <span className="flex items-center gap-2 font-medium">
          <Network className="h-3.5 w-3.5 text-white/80" />
          Open Neo4j AuraDB Knowledge Graph
        </span>
        <ExternalLink className="h-3 w-3 text-zinc-400" />
      </a>

      {subTab === 'chats' ? (
        <PastChatsPanel onLocked={onLocked} />
      ) : subTab === 'memory' ? (
        <>
          <form onSubmit={handleAddMemory} className="space-y-2 rounded-2xl border border-white/10 bg-white/[0.03] p-3">
            <input
              type="text"
              required
              value={memContent}
              onChange={(e) => setMemContent(e.target.value)}
              placeholder="Simpan aturan/preferensi (mis. Deep work 09:00-12:00)…"
              className="w-full rounded-xl border border-white/10 bg-white/5 px-3 py-1.5 text-xs text-white placeholder-slate-400 outline-none focus:border-violet-400"
            />
            <div className="flex gap-2">
              <select
                value={memCategory}
                onChange={(e) => setMemCategory(e.target.value)}
                className="flex-1 rounded-xl border border-white/10 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-200"
              >
                <option value="preference">Preference</option>
                <option value="constraint">Constraint</option>
                <option value="goal">Goal</option>
                <option value="habit">Habit</option>
                <option value="decision">Decision</option>
                <option value="fact">Fact</option>
              </select>
              <button
                type="submit"
                className="flex items-center gap-1 rounded-xl bg-white px-3 py-1.5 text-xs font-medium text-zinc-950 hover:bg-zinc-200 cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" />
                Simpan
              </button>
            </div>
          </form>

          <div className="flex-1 space-y-2 overflow-y-auto pr-1">
            {memories.map((m) => (
              <div
                key={m.id}
                className="flex items-start justify-between gap-2 rounded-2xl border border-white/10 bg-white/[0.03] p-3"
              >
                <div>
                  <span className="rounded-md bg-white/10 px-1.5 py-0.5 text-[10px] uppercase text-zinc-200">
                    {m.category}
                  </span>
                  <p className="mt-1 text-xs text-slate-200">{m.content}</p>
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    await apiClient.deleteMemory(m.id);
                    onRefresh();
                  }}
                  className="rounded-lg p-1 text-slate-500 hover:bg-rose-500/15 hover:text-rose-300 cursor-pointer"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
        </>
      ) : (
        <>
          <form onSubmit={handleSearch} className="flex gap-2">
            <input
              type="text"
              value={searchQ}
              onChange={(e) => setSearchQ(e.target.value)}
              placeholder="Cari di Knowledge Base (RAG)…"
              className="flex-1 rounded-xl border border-white/10 bg-white/5 px-3 py-1.5 text-xs text-white placeholder-slate-400 outline-none focus:border-violet-400"
            />
            <button
              type="submit"
              className="rounded-xl bg-white/10 px-3 text-zinc-200 hover:bg-white hover:text-zinc-950 cursor-pointer"
            >
              <Search className="h-3.5 w-3.5" />
            </button>
          </form>

          {hits.length > 0 && (
            <div className="space-y-1.5 rounded-2xl border border-sky-400/30 bg-sky-950/20 p-2.5">
              <p className="text-[10px] font-semibold uppercase text-sky-300">Hasil RAG Search</p>
              {hits.map((h) => (
                <div key={`${h.document_id}_${h.chunk_index}`} className="text-[11px] text-slate-200">
                  <span className="font-semibold text-sky-200">[{h.document_title}]</span>{' '}
                  {h.content.slice(0, 150)}…
                </div>
              ))}
            </div>
          )}

          <form onSubmit={handleIngestDoc} className="space-y-2 rounded-2xl border border-white/10 bg-white/[0.03] p-3">
            <input
              type="text"
              required
              value={docTitle}
              onChange={(e) => setDocTitle(e.target.value)}
              placeholder="Judul dokumen knowledge (SOP, OKR, Sistem)…"
              className="w-full rounded-xl border border-white/10 bg-white/5 px-3 py-1.5 text-xs text-white placeholder-slate-400 outline-none focus:border-violet-400"
            />
            <textarea
              rows={2}
              required
              value={docContent}
              onChange={(e) => setDocContent(e.target.value)}
              placeholder="Tempel konten markdown/teks (atau taruh file ke folder knowledge/)…"
              className="w-full rounded-xl border border-white/10 bg-white/5 px-3 py-1.5 text-xs text-white placeholder-slate-400 outline-none focus:border-violet-400"
            />
            <button
              type="submit"
              className="w-full rounded-xl bg-white py-1.5 text-xs font-medium text-zinc-950 hover:bg-zinc-200 cursor-pointer"
            >
              Index ke Knowledge Base
            </button>
          </form>

          <div className="flex-1 space-y-2 overflow-y-auto pr-1">
            {docs.map((d) => (
              <div
                key={d.id}
                className="flex items-start justify-between gap-2 rounded-2xl border border-white/10 bg-white/[0.03] p-3"
              >
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-white">{d.title}</p>
                  <p className="text-[10px] text-slate-400">
                    {d.source_path} · {d.chunk_count} chunk(s)
                  </p>
                  <p className="mt-1 line-clamp-2 text-[11px] text-slate-300">{d.preview}</p>
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    await apiClient.deleteKnowledge(d.id);
                    onRefresh();
                  }}
                  className="rounded-lg p-1 text-slate-500 hover:bg-rose-500/15 hover:text-rose-300 cursor-pointer"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
};
