import React, { useEffect, useRef, useState } from 'react';
import {
  Bell,
  Brain,
  CheckSquare,
  Cpu,
  Layers,
  MessageSquare,
  ShieldAlert,
  Volume2,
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
import { BrainPanel } from './BrainPanel';
import { OrchestratorPanel } from './OrchestratorPanel';
import { RemindersPanel } from './RemindersPanel';
import { TicketsPanel } from './TicketsPanel';

type TabId = 'chat' | 'tickets' | 'reminders' | 'brain' | 'orchestrator';

const URL_SPLIT = /(https?:\/\/[^\s<>"'`]+)/g;

function shortUrl(raw: string): string {
  try {
    const u = new URL(raw);
    const path = u.pathname.length > 1 ? u.pathname : '';
    return `${u.hostname.replace(/^www\./, '')}${path.length > 28 ? `${path.slice(0, 28)}…` : path}`;
  } catch {
    return raw;
  }
}

/** Split sentence punctuation (and unbalanced closing brackets) that directly follows a URL. */
function splitTrailing(raw: string): [string, string] {
  let href = raw;
  let tail = '';
  const count = (s: string, ch: string) => s.split(ch).length - 1;
  while (href.length > 0) {
    const ch = href[href.length - 1];
    const unbalanced =
      (ch === ')' && count(href, '(') < count(href, ')')) || (ch === ']' && count(href, '[') < count(href, ']'));
    if (!'.,;:!?'.includes(ch) && !unbalanced) break;
    tail = ch + tail;
    href = href.slice(0, -1);
  }
  return [href, tail];
}

/** Chat text with http(s) links made clickable (e.g. the "Sumber:" list after a web search). */
function LinkifiedText({ text }: { text: string }) {
  return (
    <>
      {text.split(URL_SPLIT).map((part, i) => {
        if (i % 2 === 0) return <React.Fragment key={i}>{part}</React.Fragment>;
        const [href, tail] = splitTrailing(part);
        return (
          <React.Fragment key={i}>
            <a
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              title={href}
              className="break-all text-pink-300 underline decoration-pink-300/40 underline-offset-2 hover:text-pink-200"
            >
              {shortUrl(href)}
            </a>
            {tail}
          </React.Fragment>
        );
      })}
    </>
  );
}

interface CockpitDrawerProps {
  open: boolean;
  onClose: () => void;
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
  onQuickPrompt: (prompt: string) => void;
  onReplayMessage: (text: string, emotion?: ChatMessage['emotion']) => void;
  onRefreshAll: () => void;
  onAuditResult: (res: TicketAuditResponse) => void;
}

const STARTER_PROMPTS = [
  'Apa step prioritas yang harus aku lakukan sekarang?',
  'Tambah tugas selesaikan semua fitur aplikasi malam ini juga',
  'Ingatkan aku 25 menit lagi untuk cek progress breakdown',
  'Ingat preferensi: deep work pagi jam 09:00-12:00 tanpa meeting',
];

export const CockpitDrawer: React.FC<CockpitDrawerProps> = ({
  open,
  onClose,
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
  const [tab, setTab] = useState<TabId>('chat');
  const endRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (tab === 'chat') {
      endRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages, tab]);

  if (!open) return null;

  const activeTicketCount = tickets.filter((t) => t.status !== 'done' && t.status !== 'cancelled').length;
  const pendingRemCount = reminders.filter((r) => r.status === 'pending' || r.status === 'snoozed').length;

  const tabs: Array<{ id: TabId; label: string; icon: React.ReactNode; badge?: number }> = [
    { id: 'chat', label: 'Chat', icon: <MessageSquare className="h-3.5 w-3.5" /> },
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

        <div className="grid grid-cols-5 gap-1 rounded-2xl bg-white/5 p-1">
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
                    Halo! Aku siap jadi partner berpikir kritis, mengatur ticket &amp; deadline,
                    dan mengingatkan langkah breakdown kamu. Coba salah satu prompt di bawah atau
                    langsung klik tombol <b>Mic</b>!
                  </div>
                  <div className="space-y-1.5">
                    {STARTER_PROMPTS.map((p) => (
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
                      className={`max-w-[90%] rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed whitespace-pre-wrap ${
                        m.role === 'user'
                          ? 'bg-white text-zinc-950'
                          : m.role === 'proactive'
                            ? 'border border-amber-400/40 bg-amber-950/35 text-amber-100'
                            : 'border border-white/10 bg-white/[0.05] text-zinc-100'
                      }`}
                    >
                      <LinkifiedText text={m.content} />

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
                            onClick={() => onReplayMessage(m.content, m.emotion)}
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
              <div ref={endRef} />
            </div>
          </div>
        )}

        {tab === 'tickets' && (
          <TicketsPanel
            tickets={tickets}
            onRefresh={onRefreshAll}
            onAuditResult={onAuditResult}
          />
        )}

        {tab === 'reminders' && (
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

        {tab === 'brain' && (
          <BrainPanel memories={memories} docs={docs} onRefresh={onRefreshAll} />
        )}

        {tab === 'orchestrator' && (
          <OrchestratorPanel health={health} skills={skills} connectors={connectors} />
        )}
      </div>
    </aside>
    </>
  );
};
