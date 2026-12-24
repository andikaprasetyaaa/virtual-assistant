import React, { useEffect, useRef, useState } from 'react';
import { Check, Code2, Lock, Sparkles, UserRound, Workflow } from 'lucide-react';
import { HEAD_MODES, type Workbench, headLabel } from '../hooks/useWorkbench';
import type { HeadMode } from '../types/workbench';

export const HEAD_ICON: Record<HeadMode, typeof Sparkles> = {
  auto: Sparkles,
  asisten: UserRound,
  developer: Code2,
  adlc: Workflow,
};

export const HEAD_TONE: Record<HeadMode, string> = {
  auto: 'text-white/75',
  asisten: 'text-pink-300',
  developer: 'text-sky-300',
  adlc: 'text-amber-300',
};

interface HeadSwitchProps {
  workbench: Workbench;
  /** Shows where to enter the owner key. */
  onNeedsUnlock: () => void;
}

/** Picks which head answers, and which project it is about. */
export const HeadSwitch: React.FC<HeadSwitchProps> = ({ workbench, onNeedsUnlock }) => {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const { mode, status, projects, project } = workbench;
  const locked = status === 'locked';
  const Icon = HEAD_ICON[mode];

  useEffect(() => {
    if (!open) return;
    const onDown = (ev: PointerEvent) => {
      if (!rootRef.current?.contains(ev.target as Node)) setOpen(false);
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setOpen(false);
    };
    window.addEventListener('pointerdown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const pick = (next: HeadMode) => {
    setOpen(false);
    if (next === 'adlc' && locked) onNeedsUnlock();
    else workbench.setMode(next);
  };

  return (
    <div ref={rootRef} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Kepala Rin: ${headLabel(mode)}`}
        title={`Kepala Rin: ${headLabel(mode)}${project ? ` · ${project.name}` : ''}`}
        className={`flex h-9 items-center gap-1.5 rounded-full px-2 text-xs font-medium transition cursor-pointer hover:bg-white/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-white/60 sm:h-10 sm:px-2.5 ${HEAD_TONE[mode]} ${mode === 'auto' ? '' : 'bg-white/8'}`}
      >
        <Icon className="h-4 w-4" strokeWidth={1.8} />
        <span className="hidden sm:inline">{headLabel(mode)}</span>
      </button>

      {open && (
        <div
          role="menu"
          aria-label="Pilih kepala Rin"
          className="rin-anim-pill-pop absolute bottom-full left-0 z-50 mb-2.5 w-64 rounded-2xl border border-white/12 bg-zinc-950/95 p-1.5 shadow-2xl backdrop-blur-xl"
        >
          {HEAD_MODES.map((h) => {
            const RowIcon = HEAD_ICON[h.id];
            const needsKey = h.id === 'adlc' && locked;
            return (
              <button
                key={h.id}
                type="button"
                role="menuitemradio"
                aria-checked={mode === h.id}
                onClick={() => pick(h.id)}
                className={`flex w-full items-start gap-2.5 rounded-xl px-2.5 py-2 text-left transition cursor-pointer hover:bg-white/10 ${mode === h.id ? 'bg-white/8' : ''}`}
              >
                <RowIcon className={`mt-0.5 h-4 w-4 shrink-0 ${HEAD_TONE[h.id]}`} strokeWidth={1.8} />
                <span className="min-w-0 flex-1">
                  <span className="block text-xs font-semibold text-white">{h.label}</span>
                  <span className="block text-[11px] leading-snug text-zinc-400">
                    {needsKey ? 'Terkunci di perangkat ini. Ketuk untuk membuka.' : h.description}
                  </span>
                </span>
                {needsKey ? (
                  <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-zinc-500" />
                ) : (
                  mode === h.id && <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-white" />
                )}
              </button>
            );
          })}

          {projects.length > 0 && (
            <label className="mt-1 flex items-center gap-2 border-t border-white/10 px-2.5 pt-2.5 pb-1.5 text-[11px] text-zinc-400">
              Project
              <select
                value={project?.slug ?? ''}
                onChange={(e) => workbench.setProject(e.target.value || null)}
                className="min-w-0 flex-1 rounded-lg border border-white/10 bg-zinc-900 px-2 py-1 text-xs text-white outline-none focus:border-white/40"
              >
                <option value="">Tidak ada fokus</option>
                {projects.map((p) => (
                  <option key={p.slug} value={p.slug}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      )}
    </div>
  );
};
