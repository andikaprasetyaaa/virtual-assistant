import React, { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, Check, ChevronDown, CircleDot, Circle, Crosshair, Download, FolderGit2, Network, Plus, RefreshCw, Workflow } from 'lucide-react';
import { apiClient } from '../services/apiClient';
import { type Workbench, headLabel } from '../hooks/useWorkbench';
import type { AdlcOutcome, AdlcPhase, AdlcRunDetail, AdlcRunSummary, HeadMode, ProjectInfo, ReviewIssue } from '../types/workbench';
import { HEAD_ICON, HEAD_TONE } from './HeadSwitch';
import { RichText } from './RichText';

export interface RunTarget {
  code: string;
  phase?: string;
}

interface WorkbenchPanelProps {
  workbench: Workbench;
  target: RunTarget | null;
  onTarget: (target: RunTarget | null) => void;
  /** Sends a message to Rin with a given head, and shows the chat. */
  onAsk: (text: string, head: HeadMode) => void;
}

const CARD = 'rounded-2xl border border-white/10 bg-white/[0.03]';
const QUIET_BUTTON =
  'flex items-center justify-center gap-1.5 rounded-xl bg-white/10 px-3 py-1.5 text-xs text-zinc-100 hover:bg-white/20 disabled:opacity-50 cursor-pointer';
const MAIN_BUTTON =
  'flex items-center justify-center gap-1.5 rounded-xl bg-white px-3 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-zinc-200 disabled:opacity-50 cursor-pointer';
const FIELD =
  'w-full rounded-xl border border-white/10 bg-white/5 px-3 py-1.5 text-xs text-white placeholder-slate-500 outline-none focus:border-white/40';

const day = (iso: string | null): string =>
  iso && !Number.isNaN(Date.parse(iso)) ? new Date(iso).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' }) : '';

const isOpen = (run: AdlcRunSummary) => run.status === 'active' || run.status === 'waiting_gate';

function StatusPill({ run }: { run: AdlcRunSummary }) {
  const [text, tone] =
    run.status === 'done'
      ? ['Selesai', 'bg-emerald-400/15 text-emerald-200']
      : run.status === 'cancelled'
        ? ['Dibatalkan', 'bg-white/8 text-zinc-400']
        : run.waiting_gate
          ? [`Menunggu ${run.waiting_gate}`, 'bg-amber-400/20 text-amber-200']
          : [run.phase_label, 'bg-sky-400/15 text-sky-200'];
  return <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium ${tone}`}>{text}</span>;
}

function NewRunForm({ workbench, onAsk }: Pick<WorkbenchPanelProps, 'workbench' | 'onAsk'>) {
  const [idea, setIdea] = useState('');
  const [slug, setSlug] = useState(workbench.project?.slug ?? '');
  const [fast, setFast] = useState(false);

  const start = (ev: React.FormEvent) => {
    ev.preventDefault();
    if (!idea.trim()) return;
    const project = workbench.projects.find((p) => p.slug === slug);
    onAsk(
      `Mulai run ADLC baru${project ? ` untuk project ${project.name}` : ''}, jalur ${fast ? 'fast (tanpa riset dan desain)' : 'full'}: ${idea.trim()}`,
      'adlc',
    );
  };

  return (
    <form onSubmit={start} className={`${CARD} space-y-2 p-3`}>
      <textarea
        rows={3}
        value={idea}
        onChange={(e) => setIdea(e.target.value)}
        placeholder="Mau bikin atau ubah apa, dan buat siapa?"
        aria-label="Ide untuk run ADLC"
        className={`${FIELD} resize-none`}
      />
      <select value={slug} onChange={(e) => setSlug(e.target.value)} aria-label="Project" className={`${FIELD} bg-zinc-900`}>
        <option value="">Tanpa project</option>
        {workbench.projects.map((p) => (
          <option key={p.slug} value={p.slug}>
            {p.name}
          </option>
        ))}
      </select>
      <div className="flex items-center justify-between gap-2">
        <label className="flex items-center gap-1.5 text-[11px] text-zinc-300 cursor-pointer">
          <input type="checkbox" checked={fast} onChange={(e) => setFast(e.target.checked)} className="accent-white" />
          Jalur cepat, tanpa riset dan desain
        </label>
        <button type="submit" disabled={!idea.trim()} className={MAIN_BUTTON}>
          Mulai
        </button>
      </div>
    </form>
  );
}

function ProjectCard({ project, workbench, onAsk }: { project: ProjectInfo } & Pick<WorkbenchPanelProps, 'workbench' | 'onAsk'>) {
  const [open, setOpen] = useState(false);
  const focused = workbench.project?.slug === project.slug;
  return (
    <div className={`${CARD} ${focused ? 'border-sky-300/40' : ''}`}>
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="flex w-full items-start gap-2 p-3 text-left cursor-pointer">
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5 text-xs font-semibold text-white">
            {project.name}
            {focused && <span className="rounded-full bg-sky-400/15 px-1.5 text-[10px] font-medium text-sky-200">fokus</span>}
          </span>
          <span className={`mt-0.5 text-[11px] leading-snug text-zinc-400 ${open ? 'block' : 'line-clamp-2'}`}>{project.summary}</span>
        </span>
        <ChevronDown className={`mt-0.5 h-3.5 w-3.5 shrink-0 text-zinc-500 transition ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <div className="space-y-2.5 border-t border-white/8 p-3">
          {project.stack.length > 0 && <p className="text-[11px] text-zinc-300">{project.stack.join(', ')}</p>}
          <p className="text-[11px] text-zinc-500">
            {project.docs.length} dokumen, {project.commit_count} commit
            {project.last_commit_at ? `, terakhir ${day(project.last_commit_at)}` : ''}
            {project.synced_at ? `. Disalin ke AuraDB ${day(project.synced_at)}.` : '.'}
          </p>
          <div className="flex gap-2">
            <button type="button" onClick={() => workbench.setProject(focused ? null : project.slug)} className={QUIET_BUTTON}>
              <Crosshair className="h-3.5 w-3.5" />
              {focused ? 'Lepas fokus' : 'Jadikan fokus'}
            </button>
            <button
              type="button"
              onClick={() => onAsk(`Di project ${project.name}, apa yang terakhir dikerjakan dan apa langkah berikutnya yang paling masuk akal?`, 'developer')}
              className={QUIET_BUTTON}
            >
              Tanya langkah berikutnya
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

const SEVERITY: Record<ReviewIssue['severity'], { label: string; tone: string }> = {
  blocker: { label: 'Blocker', tone: 'text-rose-300' },
  major: { label: 'Major', tone: 'text-amber-300' },
  minor: { label: 'Minor', tone: 'text-zinc-400' },
};

function SecondReading({ issues }: { issues: ReviewIssue[] }) {
  return (
    <div className="mb-2 rounded-xl border border-sky-300/20 bg-sky-400/5 px-3 py-2 text-[11px] leading-snug text-zinc-300">
      <p className="font-medium text-sky-200">{issues.length ? `Pemeriksa kedua menemukan ${issues.length} hal` : 'Pemeriksa kedua tidak menemukan masalah'}</p>
      {issues.map((issue, i) => (
        <p key={i} className="mt-1">
          <span className={`font-medium ${SEVERITY[issue.severity].tone}`}>{SEVERITY[issue.severity].label}</span> {issue.point}
        </p>
      ))}
    </div>
  );
}

function PhaseRow({ phase, open, onToggle }: { phase: AdlcPhase; open: boolean; onToggle: () => void }) {
  const Mark = phase.state === 'done' ? Check : phase.state === 'current' ? CircleDot : Circle;
  const tone = phase.state === 'done' ? 'text-emerald-300' : phase.state === 'current' ? 'text-amber-300' : 'text-zinc-600';
  return (
    <li>
      <button
        type="button"
        disabled={!phase.content}
        onClick={onToggle}
        aria-expanded={phase.content ? open : undefined}
        className="flex w-full items-center gap-2.5 rounded-xl px-2 py-2 text-left enabled:cursor-pointer enabled:hover:bg-white/8"
      >
        <Mark className={`h-3.5 w-3.5 shrink-0 ${tone}`} strokeWidth={2.2} />
        <span className="min-w-0 flex-1">
          <span className={`text-xs ${phase.state === 'next' ? 'text-zinc-500' : 'font-medium text-white'}`}>{phase.label}</span>
          <span className="ml-1.5 text-[10px] text-zinc-500">{phase.owner}</span>
        </span>
        {phase.open_issues > 0 && <span className="text-[10px] text-rose-300">{phase.open_issues} belum beres</span>}
        {phase.gate && <span className="text-[10px] text-zinc-500">{phase.gate}</span>}
        {phase.version !== null && <span className="text-[10px] tabular-nums text-zinc-400">v{phase.version}</span>}
        <ChevronDown className={`h-3.5 w-3.5 shrink-0 transition ${phase.content ? 'text-zinc-500' : 'invisible'} ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && phase.review && <SecondReading issues={phase.review} />}
      {open && phase.content && (
        <div className="mb-2 rounded-xl border border-white/8 bg-black/25 p-3 text-xs leading-relaxed text-zinc-200">
          <RichText text={phase.content} />
        </div>
      )}
    </li>
  );
}

function RunView({ code, phase: startPhase, workbench, onBack, onAsk }: { code: string; phase?: string; onBack: () => void } & Pick<WorkbenchPanelProps, 'workbench' | 'onAsk'>) {
  const [run, setRun] = useState<AdlcRunDetail | null>(null);
  const [openPhase, setOpenPhase] = useState<string | null>(startPhase ?? null);
  const [confirming, setConfirming] = useState<'gate' | 'cancel' | null>(null);
  const [revising, setRevising] = useState(false);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const { sessionId, refresh } = workbench;

  useEffect(() => {
    let live = true;
    apiClient
      .getAdlcRun(code)
      .then((r) => {
        if (!live) return;
        setRun(r);
        // Something waiting for a decision should be readable at once.
        if (!startPhase && r.waiting_gate) setOpenPhase(r.phase);
      })
      .catch(() => live && setMessage({ ok: false, text: 'Run ini belum bisa dimuat.' }));
    return () => {
      live = false;
    };
  }, [code, startPhase]);

  const act = async (action: () => Promise<AdlcOutcome>, done: (r: AdlcRunDetail) => string): Promise<AdlcRunDetail | null> => {
    setBusy(true);
    setMessage(null);
    setConfirming(null);
    try {
      const outcome = await action();
      setRun(outcome.run);
      setMessage({ ok: outcome.ok, text: outcome.ok ? done(outcome.run) : `Belum bisa: ${outcome.message}.` });
      void refresh();
      return outcome.ok ? outcome.run : null;
    } catch {
      setMessage({ ok: false, text: 'Server belum bisa dihubungi. Coba lagi.' });
      return null;
    } finally {
      setBusy(false);
    }
  };

  const back = (
    <button type="button" onClick={onBack} className="flex items-center gap-1.5 text-[11px] text-zinc-400 hover:text-white cursor-pointer">
      <ArrowLeft className="h-3.5 w-3.5" /> Semua project dan run
    </button>
  );
  if (!run) {
    return (
      <div className="space-y-3">
        {back}
        <p className="text-xs text-zinc-400">{message?.text ?? 'Memuat…'}</p>
      </div>
    );
  }

  const gate = run.waiting_gate;
  const current = run.phases.find((p) => p.state === 'current');
  const approve = () =>
    void act(
      () => apiClient.approveGate(run.code, gate!, run.waiting_version ?? 0, sessionId),
      (r) => (r.status === 'done' ? `${gate} disetujui. Run selesai.` : `${gate} disetujui. Sekarang fase ${r.phase_label}.`),
    );
  const revise = async (ev: React.FormEvent) => {
    ev.preventDefault();
    if (!note.trim() || !current) return;
    const reopened = await act(
      () => apiClient.reopenPhase(run.code, current.id, note.trim(), sessionId),
      () => 'Dibuka lagi untuk revisi.',
    );
    if (reopened) onAsk(`Revisi dokumen ${current.label} di ${run.code}: ${note.trim()}`, 'adlc');
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        {back}
        <a href={apiClient.adlcExportUrl(run.code)} download className="flex items-center gap-1 text-[11px] text-zinc-400 hover:text-white">
          <Download className="h-3.5 w-3.5" /> Unduh .zip
        </a>
      </div>

      <div>
        <div className="flex items-start justify-between gap-2">
          <h3 className="text-sm font-semibold text-white [overflow-wrap:anywhere]">{run.title}</h3>
          <StatusPill run={run} />
        </div>
        <p className="mt-0.5 text-[11px] text-zinc-500">
          {run.code}
          {run.project ? `, ${run.project}` : ''}, jalur {run.track === 'fast' ? 'cepat' : 'lengkap'}, mulai {day(run.created_at)}
        </p>
      </div>

      {gate && current && (
        <div className="space-y-2.5 rounded-2xl border border-amber-400/35 bg-amber-950/25 p-3">
          <p className="text-xs text-amber-100">
            <b>{gate} menunggu keputusanmu.</b> Menyetujui artinya {run.gate_decides}. Baca dulu dokumen {current.label} di bawah.
          </p>
          {confirming === 'gate' ? (
            <div className="space-y-2">
              <p className="text-[11px] text-amber-200">G5 berarti kamu mengizinkan rilis ke produksi. Yakin?</p>
              <div className="flex gap-2">
                <button type="button" disabled={busy} onClick={approve} className={MAIN_BUTTON}>
                  Ya, izinkan rilis
                </button>
                <button type="button" onClick={() => setConfirming(null)} className={QUIET_BUTTON}>
                  Belum
                </button>
              </div>
            </div>
          ) : revising ? (
            <form onSubmit={(ev) => void revise(ev)} className="space-y-2">
              <textarea
                rows={3}
                autoFocus
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Apa yang perlu diubah?"
                aria-label="Catatan revisi"
                className={`${FIELD} resize-none`}
              />
              <div className="flex gap-2">
                <button type="submit" disabled={busy || !note.trim()} className={MAIN_BUTTON}>
                  Kirim ke Rin
                </button>
                <button type="button" onClick={() => setRevising(false)} className={QUIET_BUTTON}>
                  Batal
                </button>
              </div>
            </form>
          ) : (
            <div className="flex gap-2">
              <button type="button" disabled={busy} onClick={() => (gate === 'G5' ? setConfirming('gate') : approve())} className={MAIN_BUTTON}>
                <Check className="h-3.5 w-3.5" /> Setujui {gate}
              </button>
              <button type="button" disabled={busy} onClick={() => setRevising(true)} className={QUIET_BUTTON}>
                Minta revisi
              </button>
            </div>
          )}
        </div>
      )}

      {message && <p className={`text-[11px] ${message.ok ? 'text-emerald-300' : 'text-rose-300'}`}>{message.text}</p>}

      {isOpen(run) && !gate && current && (
        <div className="flex flex-wrap gap-2">
          {current.id === 'build' && current.content ? (
            <button type="button" onClick={() => onAsk(`Build ${run.code} sudah selesai aku kerjakan. Masuk ke review.`, 'adlc')} className={MAIN_BUTTON}>
              Build sudah selesai
            </button>
          ) : (
            <button type="button" onClick={() => onAsk(`Kerjakan fase ${current.label} untuk ${run.code}.`, 'adlc')} className={MAIN_BUTTON}>
              {current.content ? `Teruskan ${current.label}` : `Kerjakan ${current.label}`}
            </button>
          )}
        </div>
      )}

      <ol className={`${CARD} p-1.5`}>
        {run.phases.map((p) => (
          <PhaseRow key={p.id} phase={p} open={openPhase === p.id} onToggle={() => setOpenPhase((v) => (v === p.id ? null : p.id))} />
        ))}
      </ol>

      {run.decisions.length > 0 && (
        <div className="space-y-1.5">
          <h4 className="text-[11px] font-semibold text-zinc-300">Keputusanmu</h4>
          {run.decisions.map((d, i) => (
            <p key={i} className="text-[11px] leading-snug text-zinc-400">
              <span className="text-zinc-200">
                {d.gate} {d.decision === 'reopened' ? 'dibuka lagi' : d.decision === 'pre_approved' ? 'disetujui di muka' : 'disetujui'}
              </span>{' '}
              {day(d.created_at)}: “{d.quote}”
            </p>
          ))}
        </div>
      )}

      {isOpen(run) &&
        (confirming === 'cancel' ? (
          <div className="flex items-center gap-2 text-[11px] text-zinc-300">
            <span className="flex-1">Batalkan run ini? Dokumennya tetap disimpan.</span>
            <button type="button" disabled={busy} onClick={() => void act(() => apiClient.cancelAdlcRun(run.code), () => 'Run dibatalkan.')} className={QUIET_BUTTON}>
              Ya, batalkan
            </button>
            <button type="button" onClick={() => setConfirming(null)} className={QUIET_BUTTON}>
              Tidak
            </button>
          </div>
        ) : (
          <button type="button" onClick={() => setConfirming('cancel')} className="text-[11px] text-zinc-500 underline underline-offset-2 hover:text-zinc-200 cursor-pointer">
            Batalkan run
          </button>
        ))}
    </div>
  );
}

/** The heads' work: what is in focus, ADLC runs with their gates, and the projects Rin knows. */
export const WorkbenchPanel: React.FC<WorkbenchPanelProps> = ({ workbench, target, onTarget, onAsk }) => {
  const [adding, setAdding] = useState(false);
  const { status, error, mode, project, runs, projects, refresh } = workbench;
  const back = useCallback(() => onTarget(null), [onTarget]);

  if (target) {
    return (
      <div className="h-full overflow-y-auto pr-1">
        <RunView key={`${target.code}/${target.phase ?? ''}`} code={target.code} phase={target.phase} workbench={workbench} onBack={back} onAsk={onAsk} />
      </div>
    );
  }

  const ModeIcon = HEAD_ICON[mode];
  const sorted = [...runs].sort((a, b) => Number(isOpen(b)) - Number(isOpen(a)) || b.updated_at.localeCompare(a.updated_at));

  return (
    <div className="h-full space-y-4 overflow-y-auto pr-1">
      <div className="flex items-center gap-2 text-[11px] text-zinc-400">
        <ModeIcon className={`h-4 w-4 shrink-0 ${HEAD_TONE[mode]}`} strokeWidth={1.8} />
        <span className="min-w-0 flex-1 truncate">
          Kepala <b className="font-semibold text-white">{headLabel(mode)}</b>, fokus <b className="font-semibold text-white">{project?.name ?? 'belum ada'}</b>
        </span>
        <button type="button" onClick={() => void refresh()} title="Muat ulang" aria-label="Muat ulang" className="rounded-lg p-1 hover:bg-white/10 hover:text-white cursor-pointer">
          <RefreshCw className={`h-3.5 w-3.5 ${status === 'loading' ? 'animate-spin' : ''}`} />
        </button>
      </div>
      {error && <p className="text-[11px] text-rose-300">{error}</p>}

      <section className="space-y-2">
        <div className="flex items-center justify-between">
          <h3 className="flex items-center gap-1.5 text-xs font-semibold text-white">
            <Workflow className="h-3.5 w-3.5 text-amber-300" /> Run ADLC
          </h3>
          <button type="button" onClick={() => setAdding((v) => !v)} aria-expanded={adding} className="flex items-center gap-1 text-[11px] text-zinc-300 hover:text-white cursor-pointer">
            <Plus className={`h-3.5 w-3.5 transition ${adding ? 'rotate-45' : ''}`} /> {adding ? 'Tutup' : 'Run baru'}
          </button>
        </div>
        {adding && <NewRunForm workbench={workbench} onAsk={onAsk} />}
        {sorted.length === 0 && !adding && status === 'ready' && (
          <p className="text-[11px] leading-snug text-zinc-400">
            Belum ada run. Satu run membawa satu ide dari brief sampai rilis, dan berhenti di tiap gerbang sampai kamu setuju.
          </p>
        )}
        {sorted.map((r) => (
          <button key={r.code} type="button" onClick={() => onTarget({ code: r.code })} className={`${CARD} flex w-full items-start gap-2 p-3 text-left hover:border-white/25 cursor-pointer`}>
            <span className="min-w-0 flex-1">
              <span className="block text-xs font-medium text-white [overflow-wrap:anywhere]">{r.title}</span>
              <span className="mt-0.5 block text-[11px] text-zinc-500">
                {r.code}
                {r.project ? `, ${r.project}` : ''}, {day(r.updated_at)}
              </span>
            </span>
            <StatusPill run={r} />
          </button>
        ))}
      </section>

      <section className="space-y-2">
        <div className="flex items-center justify-between">
          <h3 className="flex items-center gap-1.5 text-xs font-semibold text-white">
            <FolderGit2 className="h-3.5 w-3.5 text-sky-300" /> Project yang Rin kenal
          </h3>
          {projects.length > 0 && (
            <a href="/graph?show=projects" className="flex items-center gap-1 text-[11px] text-zinc-300 hover:text-white">
              <Network className="h-3.5 w-3.5" /> Lihat petanya
            </a>
          )}
        </div>
        {projects.length === 0 && status === 'ready' && <p className="text-[11px] text-zinc-400">Belum ada project di AuraDB, atau AuraDB sedang tidur.</p>}
        {projects.map((p) => (
          <ProjectCard key={p.slug} project={p} workbench={workbench} onAsk={onAsk} />
        ))}
      </section>
    </div>
  );
};
