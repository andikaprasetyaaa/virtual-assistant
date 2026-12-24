import React, { useEffect, useRef, useState } from 'react';
import {
  Bell,
  Brain,
  CheckSquare,
  Cpu,
  FileText,
  Layers,
  MessageSquare,
  ShieldAlert,
  Volume2,
  Workflow,
  X,
} from 'lucide-react';
import type {
  ChatMessage,
  ConnectorInfo,
  HealthStatus,
  KnowledgeDoc,
  MemoryItem,
  Reminder,
  SkillInfo,
  Ticket,
  TicketAuditResponse,
} from '../types/assistant';
import type { HeadMode } from '../types/workbench';
import { type Workbench, headLabel } from '../hooks/useWorkbench';
import { BrainPanel } from './BrainPanel';
import { ChatComposer } from './ChatComposer';
import { HEAD_ICON, HEAD_TONE, HeadSwitch } from './HeadSwitch';
import { OrchestratorPanel } from './OrchestratorPanel';
import { OwnerUnlock } from './OwnerUnlock';
import { RemindersPanel } from './RemindersPanel';
import { RichText } from './RichText';
import { TicketsPanel } from './TicketsPanel';
import { type RunTarget, WorkbenchPanel } from './WorkbenchPanel';

export type CockpitTab = 'chat' | 'work' | 'tickets' | 'reminders' | 'brain' | 'orchestrator';

interface CockpitDrawerProps {
  open: boolean;
  onClose: () => void;
  tab: CockpitTab;
  onTabChange: (tab: CockpitTab) => void;
  workbench: Workbench;
  isThinking: boolean;
  messages: ChatMessage[];
  tickets: Ticket[];
  reminders: Reminder[];
  memories: MemoryItem[];
  docs: KnowledgeDoc[];
  skills: SkillInfo[];
  connectors: ConnectorInfo[];
  health: HealthStatus | null;
  autoCallEnabled: boolean;
  notificationPermission: NotificationPermission | 'unsupported';
  onToggleAutoCall: () => void;
  onRequestNotifications: () => void;
  onTriggerTestCall: () => void;
  onTriggerTestTelegram: () => Promise<void>;
  /** Sends a message, with another head than the current one when given. */
  onQuickPrompt: (prompt: string, head?: HeadMode) => void;
  onReplayMessage: (message: ChatMessage) => void;
  onRefreshAll: () => void;
  onAuditResult: (res: TicketAuditResponse) => void;
}

function HeadBadge({ head }: { head: HeadMode }) {
  const Icon = HEAD_ICON[head];
  return (
    <p className={`mb-1.5 flex items-center gap-1 text-[10px] font-medium ${HEAD_TONE[head]}`}>
      <Icon className="h-3 w-3" /> {headLabel(head)}
    </p>
  );
}

const STARTER_PROMPTS = [
  'Apa step prioritas yang harus aku lakukan sekarang?',
  'Tambah tugas selesaikan semua fitur aplikasi malam ini juga',
  'Ingatkan aku 25 menit lagi untuk cek progress breakdown',
  'Ingat preferensi: deep work pagi jam 09:00-12:00 tanpa meeting',
];

/** Without the key Rin talks and looks things up; what is his stays closed. */
const GUEST_PROMPTS = [
  'Kamu bisa bantu apa saja?',
  'Cari berita teknologi hari ini, rangkum tiga yang paling penting',
  'Jelaskan cara kerja RAG dengan bahasa sederhana',
];

const LOCKED_TABS: Partial<Record<CockpitTab, string>> = {
  work: 'Project dan ADLC cuma untuk Andika.',
  tickets: 'Daftar tugas ini cuma untuk Andika.',
  reminders: 'Alarm dan pengingat cuma untuk Andika.',
  brain: 'Ingatan dan pengetahuan Rin cuma untuk Andika.',
};

export const CockpitDrawer: React.FC<CockpitDrawerProps> = ({
  open,
  onClose,
  tab,
  onTabChange: setTab,
  workbench,
  isThinking,
  messages,
  tickets,
  reminders,
  memories,
  docs,
  skills,
  connectors,
  health,
  autoCallEnabled,
  notificationPermission,
  onToggleAutoCall,
  onRequestNotifications,
  onTriggerTestCall,
  onTriggerTestTelegram,
  onQuickPrompt,
  onReplayMessage,
  onRefreshAll,
  onAuditResult,
}) => {
  const [runTarget, setRunTarget] = useState<RunTarget | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (tab === 'chat') {
      endRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages, isThinking, open, tab]);

  if (!open) return null;

  const locked = workbench.status === 'locked';
  const closed = locked ? LOCKED_TABS[tab] : undefined;

  const activeTicketCount = tickets.filter((t) => t.status !== 'done' && t.status !== 'cancelled').length;
  const pendingRemCount = reminders.filter((r) => r.status === 'pending' || r.status === 'snoozed').length;

  const waitingGates = workbench.runs.filter((r) => r.waiting_gate).length;
  const openRun = (target: RunTarget) => {
    setRunTarget(target);
    setTab('work');
  };
  const ask = (text: string, head: HeadMode) => {
    // In Auto, Rin finds the right head from the message itself; only a pinned head has to change.
    onQuickPrompt(text, workbench.mode === 'auto' ? undefined : head);
    setTab('chat');
  };

  const tabs: Array<{ id: CockpitTab; label: string; icon: React.ReactNode; badge?: number }> = [
    { id: 'chat', label: 'Chat', icon: <MessageSquare className="h-3.5 w-3.5" /> },
    { id: 'work', label: 'Project', icon: <Workflow className="h-3.5 w-3.5" />, badge: waitingGates || undefined },
    {
      id: 'tickets',
      label: 'Tickets',
      icon: <CheckSquare className="h-3.5 w-3.5" />,
      badge: activeTicketCount || undefined,
    },
    {
      id: 'reminders',
      label: 'Alerts',
      icon: <Bell className="h-3.5 w-3.5" />,
      badge: pendingRemCount || undefined,
    },
    { id: 'brain', label: 'Brain', icon: <Brain className="h-3.5 w-3.5" /> },
    { id: 'orchestrator', label: 'ADK', icon: <Cpu className="h-3.5 w-3.5" /> },
  ];

  return (
    <>
      <div
        onClick={onClose}
        className="fixed inset-0 z-30 bg-black/45 backdrop-blur-xs lg:hidden"
        aria-hidden="true"
      />
      <aside className="fixed inset-x-2.5 bottom-[max(0.65rem,env(safe-area-inset-bottom))] top-[max(3.5rem,env(safe-area-inset-top))] sm:inset-y-3 sm:left-auto sm:right-3 sm:w-[410px] z-40 flex flex-col rounded-3xl border border-white/12 bg-zinc-950/92 shadow-2xl backdrop-blur-2xl lg:static lg:inset-auto lg:m-3 lg:ml-0 lg:w-[410px] lg:shrink-0">
      {/* Header + Navigation Tabs */}
      <div className="border-b border-white/10 p-3">
        <div className="flex items-center justify-between mb-2.5">
          <div className="flex items-center gap-2">
            <Layers className="h-4 w-4 text-white/75" strokeWidth={1.7} />
            <span className="text-xs font-semibold tracking-wide uppercase text-slate-200">
              Workspace
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl p-1 text-slate-400 hover:bg-white/10 hover:text-white cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="grid grid-cols-6 gap-1 rounded-2xl bg-white/5 p-1">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`relative flex flex-col items-center justify-center gap-0.5 rounded-xl py-1.5 text-[10px] font-medium transition cursor-pointer ${
                tab === t.id
                  ? 'bg-white text-zinc-950 shadow-xs'
                  : 'text-zinc-400 hover:text-white'
              }`}
            >
              {t.icon}
              <span>{t.label}</span>
              {t.badge !== undefined && (
                <span className="absolute top-1 right-1.5 rounded-full bg-rose-500 px-1 text-[9px] font-bold text-white">
                  {t.badge}
                </span>
              )}
            </button>
          ))}
        </div>
      </div>

      {/* Tab Body */}
      <div className="flex-1 overflow-hidden p-3.5">
        {tab === 'chat' && (
          <div className="flex h-full flex-col gap-3">
            <div className="flex-1 space-y-3 overflow-y-auto pr-1">
              {messages.length === 0 ? (
                <div className="space-y-3 pt-2">
                  <div className="rounded-2xl border border-white/10 bg-white/[0.04] p-3.5 text-xs leading-relaxed text-slate-200">
                    {locked ? (
                      <>
                        Halo! Kita bisa ngobrol dan cari info di web. Tugas, ingatan dan project Andika baru
                        terbuka dengan kunci akses, di tab <b>Project</b>.
                      </>
                    ) : (
                      <>
                        Halo! Aku siap jadi partner berpikir kritis, mengatur ticket &amp; deadline,
                        dan mengingatkan langkah breakdown kamu. Coba salah satu prompt di bawah atau
                        langsung klik tombol <b>Mic</b>!
                      </>
                    )}
                  </div>
                  <div className="space-y-1.5">
                    {(locked ? GUEST_PROMPTS : STARTER_PROMPTS).map((p) => (
                      <button
                        key={p}
                        type="button"
                        onClick={() => onQuickPrompt(p)}
                        className="w-full rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2 text-left text-xs text-zinc-300 hover:border-white/25 hover:bg-white/10 hover:text-white transition cursor-pointer"
                      >
                        “{p}”
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                messages.map((m) => (
                  <div
                    key={m.id}
                    className={`flex flex-col ${m.role === 'user' ? 'items-end' : 'items-start'}`}
                  >
                    <div
                      className={`rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed ${
                        m.role === 'user'
                          ? 'max-w-[90%] bg-white text-zinc-950 whitespace-pre-wrap [overflow-wrap:anywhere]'
                          : m.role === 'proactive'
                            ? 'max-w-full border border-amber-400/40 bg-amber-950/35 text-amber-100'
                            : 'max-w-full border border-white/10 bg-white/[0.05] text-zinc-100'
                      }`}
                    >
                      {m.head && m.head !== 'asisten' && <HeadBadge head={m.head} />}
                      {m.role === 'user' ? m.content : <RichText text={m.content} />}

                      {m.documents && m.documents.length > 0 && (
                        <div className="mt-2.5 space-y-1.5">
                          {m.documents.map((d) => (
                            <button
                              key={`${d.run}-${d.phase}-${d.version}`}
                              type="button"
                              onClick={() => openRun({ code: d.run, phase: d.phase })}
                              className="flex w-full items-center gap-2 rounded-xl border border-amber-300/25 bg-amber-400/8 px-2.5 py-2 text-left text-[11px] text-amber-100 hover:bg-amber-400/15 cursor-pointer"
                            >
                              <FileText className="h-3.5 w-3.5 shrink-0" />
                              <span className="min-w-0 flex-1 truncate">
                                {d.label} v{d.version}
                              </span>
                              <span className="shrink-0 text-amber-200/70">{d.run}</span>
                            </button>
                          ))}
                        </div>
                      )}

                      {/* Critical Pushback Structured Callout */}
                      {m.critique && m.critique.should_pushback && (
                        <div className="mt-2.5 rounded-xl border border-amber-400/40 bg-amber-950/40 p-2.5 text-[11px] text-amber-100">
                          <div className="flex items-center gap-1.5 font-semibold text-amber-300">
                            <ShieldAlert className="h-3.5 w-3.5" />
                            <span>Devil&apos;s Advocate Pushback — Risk {m.critique.risk_score}/100</span>
                          </div>
                          {m.critique.counter_proposals.length > 0 && (
                            <ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-amber-200/90">
                              {m.critique.counter_proposals.map((cp, idx) => (
                                <li key={idx}>{cp}</li>
                              ))}
                            </ul>
                          )}
                        </div>
                      )}

                      {m.tool_trace && m.tool_trace.length > 0 && (
                        <div className="mt-2 flex flex-wrap gap-1">
                          {m.tool_trace.map((tr, i) => (
                            <span
                              key={i}
                              className="rounded-md bg-black/35 px-1.5 py-0.5 font-mono text-[9px] text-zinc-300"
                            >
                              {tr}
                            </span>
                          ))}
                        </div>
                      )}

                      {m.role !== 'user' && (
                        <div className="mt-2 flex justify-end">
                          <button
                            type="button"
                            onClick={() => onReplayMessage(m)}
                            className="flex items-center gap-1 rounded-lg bg-white/8 px-2 py-0.5 text-[10px] text-zinc-300 hover:bg-white/18 hover:text-white transition cursor-pointer"
                            title="Putar suara jawaban ini"
                          >
                            <Volume2 className="h-3 w-3" />
                            <span>Putar Suara</span>
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                ))
              )}
              {isThinking && (
                <p className="flex items-center gap-1.5 text-[11px] text-zinc-400" role="status">
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-zinc-300" /> Rin sedang berpikir…
                </p>
              )}
              <div ref={endRef} />
            </div>

            {/* On phones the drawer covers the dock, so the chat has its own text box. */}
            <div className="flex items-end gap-1 rounded-3xl border border-white/12 bg-white/[0.04] p-1 lg:hidden">
              <HeadSwitch workbench={workbench} onNeedsUnlock={() => setTab('work')} />
              <ChatComposer onSend={onQuickPrompt} />
            </div>
          </div>
        )}

        {closed && <OwnerUnlock reason={`${closed} Masukkan kunci akses sekali di perangkat ini.`} onUnlocked={workbench.refresh} />}

        {tab === 'work' && !closed && <WorkbenchPanel workbench={workbench} target={runTarget} onTarget={setRunTarget} onAsk={ask} />}

        {tab === 'tickets' && !closed && (
          <TicketsPanel
            tickets={tickets}
            onRefresh={onRefreshAll}
            onAuditResult={onAuditResult}
          />
        )}

        {tab === 'reminders' && !closed && (
          <RemindersPanel
            reminders={reminders}
            tickets={tickets}
            autoCallEnabled={autoCallEnabled}
            notificationPermission={notificationPermission}
            onToggleAutoCall={onToggleAutoCall}
            onRequestNotifications={onRequestNotifications}
            onTriggerTestCall={onTriggerTestCall}
            onTriggerTestTelegram={onTriggerTestTelegram}
            onRefresh={onRefreshAll}
          />
        )}

        {tab === 'brain' && !closed && (
          <BrainPanel memories={memories} docs={docs} onRefresh={onRefreshAll} onLocked={workbench.lock} />
        )}

        {tab === 'orchestrator' && (
          <OrchestratorPanel health={health} skills={skills} connectors={connectors} />
        )}
      </div>
    </aside>
    </>
  );
};
