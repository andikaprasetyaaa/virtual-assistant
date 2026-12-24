import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiClient, isLocked } from '../services/apiClient';
import type { AdlcRunSummary, HeadId, HeadMode, ProjectInfo, TurnFrame } from '../types/workbench';

const MODE_KEY = 'rin_head_mode';

export const HEAD_MODES: ReadonlyArray<{ id: HeadMode; label: string; description: string }> = [
  { id: 'auto', label: 'Auto', description: 'Rin pilih sendiri sesuai pesanmu.' },
  { id: 'asisten', label: 'Asisten', description: 'Tugas, pengingat, riset web, tulis dan ringkas.' },
  { id: 'developer', label: 'Developer', description: 'Teman ngoding yang kenal project-projectmu.' },
  { id: 'adlc', label: 'ADLC', description: 'Dari ide sampai rilis, dengan gerbang persetujuanmu.' },
];

export const headLabel = (id: HeadMode): string => HEAD_MODES.find((h) => h.id === id)?.label ?? id;

function storedMode(): HeadMode {
  const raw = window.localStorage.getItem(MODE_KEY);
  // ADLC needs the owner key, so it is only ever restored from the server.
  return raw === 'asisten' || raw === 'developer' ? raw : 'auto';
}

export interface Workbench {
  sessionId: string;
  /** `locked`: this device has not been opened with the owner key. `error`: no answer, or a backend without heads. */
  status: 'loading' | 'locked' | 'ready' | 'error';
  error: string | null;
  mode: HeadMode;
  /** The head to send with a message; undefined until the saved choice is known. */
  requestHead: HeadMode | undefined;
  lastHead: HeadId | null;
  projects: ProjectInfo[];
  project: ProjectInfo | null;
  run: AdlcRunSummary | null;
  runs: AdlcRunSummary[];
  setMode: (mode: HeadMode) => void;
  setProject: (slug: string | null) => void;
  /** Takes over what a chat reply says about head, project and run. */
  absorb: (frame: TurnFrame) => void;
  refresh: () => Promise<void>;
  /** This device was locked: nothing of his stays on the screen, also when the network is gone by now. */
  lock: () => void;
}

/** The head, project and ADLC run of this chat, kept in step with the server. */
export function useWorkbench(sessionId: string): Workbench {
  const [status, setStatus] = useState<Workbench['status']>('loading');
  const [error, setError] = useState<string | null>(null);
  const [mode, setModeState] = useState<HeadMode>(storedMode);
  const [lastHead, setLastHead] = useState<HeadId | null>(null);
  const [projects, setProjects] = useState<ProjectInfo[]>([]);
  const [projectSlug, setProjectSlug] = useState<string | null>(null);
  const [run, setRun] = useState<AdlcRunSummary | null>(null);
  const [runs, setRuns] = useState<AdlcRunSummary[]>([]);
  /** Counts local choices, so a slower answer from the server never undoes a newer one. */
  const choice = useRef(0);
  /** Counts locks, so an answer that was still on its way does not open the page again. */
  const lockedAt = useRef(0);

  const keepMode = useCallback((next: HeadMode) => {
    setModeState(next);
    window.localStorage.setItem(MODE_KEY, next);
  }, []);

  const lock = useCallback(() => {
    lockedAt.current += 1;
    setStatus('locked');
    setError(null);
    setProjects([]);
    setProjectSlug(null);
    setRun(null);
    setRuns([]);
    setModeState((m) => (m === 'adlc' ? 'auto' : m));
  }, []);

  const failed = useCallback(
    (err: unknown) => {
      if (isLocked(err)) return lock();
      setStatus((s) => (s === 'loading' ? 'error' : s));
      setError('Kepala, project dan ADLC belum bisa dimuat dari server.');
    },
    [lock],
  );

  const refresh = useCallback(async () => {
    const at = choice.current;
    const locks = lockedAt.current;
    try {
      const state = await apiClient.getHeads(sessionId);
      if (locks !== lockedAt.current) return;
      if (at === choice.current) {
        keepMode(state.mode);
        setProjectSlug(state.project);
      }
      setLastHead(state.last_head);
      setRun(state.adlc);
      setStatus('ready');
      setError(null);
    } catch (err) {
      return failed(err);
    }
    // Each list may be missing on its own (AuraDB asleep), without hiding the other.
    const [projectList, runList] = await Promise.allSettled([apiClient.listProjects(), apiClient.listAdlcRuns()]);
    if (locks !== lockedAt.current) return;
    if (projectList.status === 'fulfilled') setProjects(projectList.value);
    if (runList.status === 'fulfilled') setRuns(runList.value);
    if (projectList.status === 'rejected' || runList.status === 'rejected') {
      setError('Sebagian data project atau ADLC belum bisa dimuat.');
    }
  }, [failed, keepMode, sessionId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const save = useCallback(
    (patch: { mode?: HeadMode; project?: string | null }) => {
      choice.current += 1;
      if (status !== 'ready') return;
      apiClient.setHeads(sessionId, patch).catch(failed);
    },
    [failed, sessionId, status],
  );

  const setMode = useCallback(
    (next: HeadMode) => {
      keepMode(next);
      save({ mode: next });
    },
    [keepMode, save],
  );

  const setProject = useCallback(
    (slug: string | null) => {
      setProjectSlug(slug);
      save({ project: slug });
    },
    [save],
  );

  const absorb = useCallback(
    (frame: TurnFrame) => {
      if (frame.head) setLastHead(frame.head);
      if (frame.head_mode) keepMode(frame.head_mode);
      if (frame.project !== undefined) setProjectSlug(frame.project);
      if (frame.adlc !== undefined) {
        setRun(frame.adlc);
        const latest = frame.adlc;
        if (latest) setRuns((prev) => [latest, ...prev.filter((r) => r.code !== latest.code)]);
      }
    },
    [keepMode],
  );

  const project = useMemo(() => projects.find((p) => p.slug === projectSlug) ?? null, [projects, projectSlug]);

  return {
    sessionId,
    status,
    error,
    mode,
    requestHead: status === 'ready' || status === 'locked' ? mode : undefined,
    lastHead,
    projects,
    project,
    run,
    runs,
    setMode,
    setProject,
    absorb,
    refresh,
    lock,
  };
}
