import React from 'react';
import { Cpu, Plug, Send, ShieldCheck, Terminal } from 'lucide-react';
import type { ConnectorInfo, HealthStatus, SkillInfo } from '../types/assistant';

interface OrchestratorPanelProps {
  health: HealthStatus | null;
  skills: SkillInfo[];
  connectors: ConnectorInfo[];
}

export const OrchestratorPanel: React.FC<OrchestratorPanelProps> = ({
  health,
  skills,
  connectors,
}) => {
  return (
    <div className="flex h-full flex-col gap-3 overflow-y-auto pr-1">
      {/* Google ADK + LangGraph Status */}
      <div className="rounded-2xl border border-white/12 bg-white/[0.04] p-3.5">
        <div className="flex items-center gap-2 text-xs font-semibold text-white">
          <Cpu className="h-4 w-4 text-white/75" strokeWidth={1.7} />
          <span>Google ADK + LangGraph Orchestrator</span>
        </div>
        {health ? (
          <div className="mt-2 space-y-1 text-[11px] text-slate-300">
            <p>
              Mode:{' '}
              <span className="font-mono text-emerald-300">{health.agents.mode}</span>
            </p>
            <p>
              Model: <span className="font-mono text-white">{health.agents.model}</span>
            </p>
            <p>
              Memory: <span className="font-mono text-slate-200">{health.agents.memory_service}</span>
            </p>
            <div className="mt-2 flex flex-wrap gap-1">
              {health.agents.sub_agents.map((sa) => (
                <span
                  key={sa}
                  className="rounded-lg border border-white/12 bg-white/8 px-2 py-0.5 font-mono text-[10px] text-zinc-200"
                >
                  {sa}
                </span>
              ))}
            </div>
          </div>
        ) : (
          <p className="mt-1 text-xs text-slate-400">Menghubungkan ke backend…</p>
        )}
      </div>

      {/* Telegram BotFather Status */}
      <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-3.5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-xs font-semibold text-white">
            <Send className="h-4 w-4 text-sky-400" />
            <span>Telegram BotFather</span>
          </div>
          <span
            className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
              health?.telegram.running
                ? 'bg-emerald-500/20 text-emerald-300'
                : 'bg-amber-500/20 text-amber-200'
            }`}
          >
            {health?.telegram.running ? 'Connected' : 'Ready for Token'}
          </span>
        </div>
        <p className="mt-1.5 text-[11px] text-slate-400">
          {health?.telegram.running
            ? 'Bot aktif — kirim chat, voice note, atau /call untuk Mini App 3D.'
            : 'Isi TELEGRAM_BOT_TOKEN & TELEGRAM_ALLOWED_CHAT_IDS di file .env lalu restart backend untuk mengaktifkan.'}
        </p>
      </div>

      {/* Modular Skills */}
      <div className="space-y-1.5">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-300">
          <Terminal className="h-3.5 w-3.5 text-white/70" strokeWidth={1.7} />
          <span>Registered Skills ({skills.length})</span>
        </div>
        {skills.map((s) => (
          <div
            key={s.name}
            className="rounded-xl border border-white/8 bg-white/[0.03] px-3 py-2"
          >
            <div className="flex items-center justify-between">
              <span className="font-mono text-[11px] font-semibold text-white">{s.name}</span>
              <span className="rounded-md bg-white/8 px-1.5 py-0.5 text-[10px] text-slate-300">
                {s.category}
              </span>
            </div>
            <p className="mt-0.5 text-[11px] text-slate-400">{s.description}</p>
          </div>
        ))}
      </div>

      {/* Extensible External System Connectors */}
      <div className="space-y-1.5">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-300">
          <Plug className="h-3.5 w-3.5 text-emerald-400" />
          <span>External System Connectors</span>
        </div>
        {connectors.map((c) => (
          <div
            key={c.name}
            className="rounded-xl border border-white/8 bg-white/[0.03] px-3 py-2"
          >
            <div className="flex items-center justify-between">
              <span className="font-mono text-[11px] font-semibold text-white">{c.name}</span>
              <span className="flex items-center gap-1 text-[10px] text-emerald-300">
                <ShieldCheck className="h-3 w-3" />
                {c.configured ? 'Active' : 'Extensible Hook'}
              </span>
            </div>
            <p className="mt-0.5 text-[11px] text-slate-400">{c.description}</p>
          </div>
        ))}
      </div>
    </div>
  );
};
