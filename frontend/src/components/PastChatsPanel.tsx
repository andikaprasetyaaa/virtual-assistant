import React, { useCallback, useEffect, useState } from 'react';
import { GraduationCap, KeyRound, Lock, MessagesSquare, Search, Unlock } from 'lucide-react';
import { apiClient } from '../services/apiClient';
import type { PastChatHit, PastChatMemoryStatus, ReflectionRun } from '../types/graph';

function reflectionSummary(run: ReflectionRun): string {
  const when = new Date(run.ran_at).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' });
  if (run.sessions === 0) return `${when} · belum ada obrolan baru untuk dipelajari`;
  return `${when} · ${run.sessions} obrolan, ${run.messages} pesan → ${run.facts} fakta, ${run.lessons} pelajaran, ${run.knowledge} pengetahuan, ${run.journals} jurnal${run.skipped ? ` (${run.skipped} sudah diketahui, dilewati)` : ''}`;
}

const SOURCE_STYLE: Record<string, string> = {
  chatgpt: 'border-emerald-400/40 text-emerald-200',
  gemini: 'border-sky-400/40 text-sky-200',
  claude: 'border-orange-400/40 text-orange-200',
  rin: 'border-pink-400/40 text-pink-200',
};

/**
 * Semantic search over Andika's past ChatGPT / Gemini chats (AuraDB). Private: it stays locked
 * until the owner key is entered; the Worker then keeps it in an HttpOnly cookie.
 */
export const PastChatsPanel: React.FC = () => {
  const [status, setStatus] = useState<PastChatMemoryStatus | null>(null);
  const [key, setKey] = useState('');
  const [query, setQuery] = useState('');
  const [sourceAi, setSourceAi] = useState('');
  const [hits, setHits] = useState<PastChatHit[] | null>(null);
  const [tookMs, setTookMs] = useState<number | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [learning, setLearning] = useState(false);

  const refresh = useCallback(async () => {
    try {
      setStatus(await apiClient.getPastChatStatus());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const unlock = async (ev: React.FormEvent) => {
    ev.preventDefault();
    if (!key.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await apiClient.unlockPastChats(key.trim());
      setKey('');
      await refresh();
    } catch {
      setError('Kunci akses salah.');
    } finally {
      setBusy(false);
    }
  };

  const lock = async () => {
    await apiClient.lockPastChats().catch(() => undefined);
    setHits(null);
    await refresh();
  };

  const learnNow = async () => {
    setLearning(true);
    setError(null);
    try {
      await apiClient.reflectNow();
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLearning(false);
    }
  };

  const search = async (ev: React.FormEvent) => {
    ev.preventDefault();
    if (!query.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await apiClient.searchPastChats(query.trim(), sourceAi || null);
      setHits(res.hits);
      setTookMs(res.took_ms);
      setOpen(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const sources = Object.entries(status?.sources ?? {})
    .filter(([s]) => s === 'chatgpt' || s === 'gemini' || s === 'claude' || s === 'rin')
    .map(([s, n]) => `${s} ${n}`)
    .join(' · ');

  return (
    <div className="flex h-full flex-col gap-3">
      <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-3 text-[11px] text-slate-300">
        <div className="flex items-center justify-between gap-2">
          <p className="flex items-center gap-1.5 font-semibold text-white">
            <MessagesSquare className="h-3.5 w-3.5" />
            Memori chat AI (AuraDB)
          </p>
          {status?.unlocked && (
            <button
              type="button"
              onClick={lock}
              className="flex items-center gap-1 rounded-lg px-2 py-0.5 text-[10px] text-slate-400 hover:bg-white/10 hover:text-white cursor-pointer"
            >
              <Lock className="h-3 w-3" /> Kunci
            </button>
          )}
        </div>
        <p className="mt-1">
          {status
            ? `${status.chunk_count.toLocaleString('id-ID')} potongan dari ${status.embedded_conversation_count.toLocaleString('id-ID')} chat · ${status.embed_model}`
            : 'Memuat status…'}
        </p>
        {sources && <p className="text-[10px] text-slate-500">{sources}</p>}
      </div>

      {status?.unlocked && (
        <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-3 text-[11px] text-slate-300">
          <div className="flex items-center justify-between gap-2">
            <p className="flex items-center gap-1.5 font-semibold text-white">
              <GraduationCap className="h-3.5 w-3.5" />
              Belajar sendiri
            </p>
            <button
              type="button"
              onClick={learnNow}
              disabled={learning}
              className="rounded-lg bg-white/10 px-2 py-0.5 text-[10px] text-zinc-200 hover:bg-white hover:text-zinc-950 disabled:opacity-50 cursor-pointer"
            >
              {learning ? 'Sedang belajar…' : 'Belajar sekarang'}
            </button>
          </div>
          <p className="mt-1">
            {status.last_reflection
              ? reflectionSummary(status.last_reflection)
              : 'Tiap malam pukul 03.17 WITA Rin membaca obrolannya denganmu dan menyimpan fakta, pelajaran dan pengetahuan baru.'}
          </p>
          {status.last_reflection?.error && (
            <p className="mt-1 text-[10px] text-amber-300">{status.last_reflection.error}</p>
          )}
        </div>
      )}

      {status && !status.configured && (
        <p className="rounded-2xl border border-amber-400/30 bg-amber-950/20 p-3 text-[11px] text-amber-200">
          Belum aktif di server: set secret <code>RIN_ACCESS_KEY</code> (dan NEO4J_*) di Cloudflare Worker.
        </p>
      )}

      {status?.configured && !status.unlocked && (
        <form onSubmit={unlock} className="space-y-2 rounded-2xl border border-white/10 bg-white/[0.03] p-3">
          <p className="flex items-center gap-1.5 text-[11px] text-slate-300">
            <KeyRound className="h-3.5 w-3.5" />
            Isi chat pribadi: masukkan kunci akses pemilik sekali di perangkat ini.
          </p>
          <div className="flex gap-2">
            <input
              type="password"
              autoComplete="current-password"
              value={key}
              onChange={(e) => setKey(e.target.value)}
              placeholder="RIN_ACCESS_KEY"
              className="flex-1 rounded-xl border border-white/10 bg-white/5 px-3 py-1.5 text-xs text-white placeholder-slate-500 outline-none focus:border-violet-400"
            />
            <button
              type="submit"
              disabled={busy}
              className="flex items-center gap-1 rounded-xl bg-white px-3 py-1.5 text-xs font-medium text-zinc-950 hover:bg-zinc-200 disabled:opacity-50 cursor-pointer"
            >
              <Unlock className="h-3.5 w-3.5" /> Buka
            </button>
          </div>
        </form>
      )}

      {status?.unlocked && (
        <form onSubmit={search} className="flex gap-2">
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Cari berdasarkan makna, mis. “evaluasi ROUGE skripsi”…"
            className="flex-1 rounded-xl border border-white/10 bg-white/5 px-3 py-1.5 text-xs text-white placeholder-slate-400 outline-none focus:border-violet-400"
          />
          <select
            value={sourceAi}
            onChange={(e) => setSourceAi(e.target.value)}
            className="rounded-xl border border-white/10 bg-slate-950 px-2 py-1.5 text-xs text-slate-200"
          >
            <option value="">Semua</option>
            <option value="chatgpt">ChatGPT</option>
            <option value="gemini">Gemini</option>
            <option value="rin">Catatan Rin</option>
          </select>
          <button
            type="submit"
            disabled={busy}
            className="rounded-xl bg-white/10 px-3 text-zinc-200 hover:bg-white hover:text-zinc-950 disabled:opacity-50 cursor-pointer"
          >
            <Search className="h-3.5 w-3.5" />
          </button>
        </form>
      )}

      {error && <p className="text-[11px] text-rose-300">{error}</p>}

      {hits && (
        <div className="flex-1 space-y-2 overflow-y-auto pr-1">
          <p className="text-[10px] uppercase tracking-wide text-slate-500">
            {hits.length} hasil{tookMs !== null ? ` · ${tookMs} ms` : ''}
          </p>
          {hits.map((h) => {
            const expanded = open === h.chunk_key;
            return (
              <button
                key={h.chunk_key}
                type="button"
                onClick={() => setOpen(expanded ? null : h.chunk_key)}
                className="w-full rounded-2xl border border-white/10 bg-white/[0.03] p-3 text-left hover:border-white/25 cursor-pointer"
              >
                <div className="flex items-center gap-1.5 text-[10px] text-slate-400">
                  <span className={`rounded-full border px-1.5 ${SOURCE_STYLE[h.source_ai] ?? 'border-white/20 text-slate-300'}`}>
                    {h.source_ai}
                  </span>
                  <span>{h.started_at ? h.started_at.slice(0, 10) : '—'}</span>
                  <span className="ml-auto tabular-nums">{h.score.toFixed(2)}</span>
                </div>
                <p className="mt-1 text-xs font-semibold text-white">{h.title}</p>
                <p className={`mt-1 whitespace-pre-wrap text-[11px] text-slate-300 ${expanded ? '' : 'line-clamp-3'}`}>
                  {h.text}
                </p>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};
