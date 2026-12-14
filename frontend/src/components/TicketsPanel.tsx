import React, { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Circle,
  Clock,
  Plus,
  ShieldAlert,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { apiClient } from '../services/apiClient';
import type { Ticket, TicketAuditResponse } from '../types/assistant';

interface TicketsPanelProps {
  tickets: Ticket[];
  onRefresh: () => void;
  onAuditResult: (res: TicketAuditResponse) => void;
}

const PRIORITY_STYLE: Record<string, string> = {
  critical: 'bg-rose-500/20 text-rose-300 border-rose-500/40',
  high: 'bg-amber-500/20 text-amber-300 border-amber-500/40',
  medium: 'bg-sky-500/20 text-sky-300 border-sky-500/40',
  low: 'bg-slate-500/20 text-slate-300 border-slate-500/40',
};

export const TicketsPanel: React.FC<TicketsPanelProps> = ({
  tickets,
  onRefresh,
  onAuditResult,
}) => {
  const [showForm, setShowForm] = useState(false);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [priority, setPriority] = useState('high');
  const [estimatedMinutes, setEstimatedMinutes] = useState(120);
  const [deadlineLocal, setDeadlineLocal] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const handleCreate = async (ev: React.FormEvent) => {
    ev.preventDefault();
    if (!title.trim()) return;
    setCreating(true);
    try {
      const deadlineIso = deadlineLocal ? new Date(deadlineLocal).toISOString() : null;
      const res = await apiClient.createTicket({
        title: title.trim(),
        description: description.trim(),
        priority,
        estimated_minutes: estimatedMinutes,
        deadline: deadlineIso,
        run_critical_audit: true,
        auto_breakdown: true,
      });
      setTitle('');
      setDescription('');
      setDeadlineLocal('');
      setShowForm(false);
      onAuditResult(res);
      onRefresh();
    } finally {
      setCreating(false);
    }
  };

  const handleAudit = async (code: string) => {
    setBusyId(code);
    try {
      const res = await apiClient.auditAndBreakdownTicket(code, true);
      onAuditResult(res);
      onRefresh();
    } finally {
      setBusyId(null);
    }
  };

  const handleToggleSub = async (subId: string, done: boolean) => {
    await apiClient.toggleSubtask(subId, !done);
    onRefresh();
  };

  const handleStatusChange = async (code: string, status: string) => {
    await apiClient.updateTicket(code, { status });
    onRefresh();
  };

  const handleDelete = async (code: string) => {
    await apiClient.deleteTicket(code);
    onRefresh();
  };

  return (
    <div className="flex h-full flex-col gap-3">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-sm font-semibold text-white">Task &amp; Ticket Tracker</h3>
          <p className="text-[11px] text-slate-400">
            LangGraph Critical Pushback + Auto-Breakdown
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowForm((v) => !v)}
          className="flex items-center gap-1 rounded-xl bg-violet-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-violet-500 cursor-pointer"
        >
          <Plus className="h-3.5 w-3.5" />
          Ticket Baru
        </button>
      </div>

      {showForm && (
        <form
          onSubmit={handleCreate}
          className="space-y-2.5 rounded-2xl border border-violet-400/30 bg-slate-900/80 p-3.5"
        >
          <input
            type="text"
            required
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Judul tugas / deliverable…"
            className="w-full rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-xs text-white placeholder-slate-400 outline-none focus:border-violet-400"
          />
          <textarea
            rows={2}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Detail konteks atau kriteria selesai…"
            className="w-full rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-xs text-white placeholder-slate-400 outline-none focus:border-violet-400"
          />
          <div className="grid grid-cols-2 gap-2">
            <select
              value={priority}
              onChange={(e) => setPriority(e.target.value)}
              className="rounded-xl border border-white/10 bg-slate-950 px-2.5 py-1.5 text-xs text-white"
            >
              <option value="low">Low</option>
              <option value="medium">Medium</option>
              <option value="high">High</option>
              <option value="critical">Critical</option>
            </select>
            <input
              type="number"
              min={15}
              step={15}
              value={estimatedMinutes}
              onChange={(e) => setEstimatedMinutes(Number(e.target.value))}
              className="rounded-xl border border-white/10 bg-white/5 px-2.5 py-1.5 text-xs text-white"
              title="Estimasi durasi (menit)"
              placeholder="Menit"
            />
          </div>
          <input
            type="datetime-local"
            value={deadlineLocal}
            onChange={(e) => setDeadlineLocal(e.target.value)}
            className="w-full rounded-xl border border-white/10 bg-white/5 px-3 py-1.5 text-xs text-slate-200"
          />
          <button
            type="submit"
            disabled={creating}
            className="w-full rounded-xl bg-violet-600 py-2 text-xs font-semibold text-white hover:bg-violet-500 disabled:opacity-50 cursor-pointer"
          >
            {creating ? 'Mengaudit dengan LangGraph…' : 'Audit Kritis & Buat Ticket'}
          </button>
        </form>
      )}

      <div className="flex-1 space-y-2.5 overflow-y-auto pr-1">
        {tickets.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-white/12 p-6 text-center text-xs text-slate-400">
            Belum ada ticket. Tambah tugas lewat tombol di atas atau langsung bilang ke Rin lewat suara!
          </div>
        ) : (
          tickets.map((t) => (
            <div
              key={t.id}
              className={`rounded-2xl border p-3.5 transition ${
                t.status === 'done'
                  ? 'border-emerald-500/20 bg-emerald-950/15 opacity-70'
                  : t.risk_score >= 55
                    ? 'border-amber-500/35 bg-amber-950/15'
                    : 'border-white/10 bg-white/[0.03]'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-mono text-[11px] font-semibold text-violet-300">
                      {t.code}
                    </span>
                    <span
                      className={`rounded-md border px-1.5 py-0.5 text-[10px] font-medium uppercase ${
                        PRIORITY_STYLE[t.priority] ?? PRIORITY_STYLE.medium
                      }`}
                    >
                      {t.priority}
                    </span>
                    {t.risk_score >= 55 && (
                      <span className="flex items-center gap-0.5 rounded-md bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                        <ShieldAlert className="h-3 w-3" />
                        Risk {t.risk_score}
                      </span>
                    )}
                    {t.is_overdue && (
                      <span className="flex items-center gap-0.5 rounded-md bg-rose-500/25 px-1.5 py-0.5 text-[10px] font-medium text-rose-200">
                        <AlertTriangle className="h-3 w-3" />
                        Overdue
                      </span>
                    )}
                  </div>
                  <p className="mt-1 text-xs font-semibold text-white">{t.title}</p>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  <select
                    value={t.status}
                    onChange={(e) => void handleStatusChange(t.code, e.target.value)}
                    className="rounded-lg border border-white/10 bg-slate-900 px-1.5 py-1 text-[10px] text-slate-200"
                  >
                    <option value="backlog">Backlog</option>
                    <option value="todo">Todo</option>
                    <option value="in_progress">In Progress</option>
                    <option value="blocked">Blocked</option>
                    <option value="done">Done</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => void handleDelete(t.code)}
                    className="rounded-lg p-1 text-slate-500 hover:bg-rose-500/15 hover:text-rose-300 cursor-pointer"
                    title="Hapus ticket"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              <div className="mt-2 flex flex-wrap items-center gap-3 text-[11px] text-slate-400">
                <span className="flex items-center gap-1">
                  <Clock className="h-3 w-3" />
                  {t.estimated_minutes}m
                </span>
                {t.deadline && (
                  <span>Due: {new Date(t.deadline).toLocaleString('id-ID', { dateStyle: 'short', timeStyle: 'short' })}</span>
                )}
                <span>Progress: {Math.round(t.completion_ratio * 100)}%</span>
              </div>

              {t.critique_notes && t.risk_score >= 35 && (
                <p className="mt-2 rounded-xl border border-amber-400/20 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-200/90">
                  🤨 {t.critique_notes}
                </p>
              )}

              {/* Subtasks */}
              {t.subtasks.length > 0 && (
                <div className="mt-2.5 space-y-1.5 border-t border-white/8 pt-2">
                  {t.subtasks.map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => void handleToggleSub(s.id, s.is_done)}
                      className="flex w-full items-start gap-2 rounded-lg px-1.5 py-1 text-left text-[11px] hover:bg-white/5 cursor-pointer"
                    >
                      {s.is_done ? (
                        <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
                      ) : (
                        <Circle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-500" />
                      )}
                      <span className={s.is_done ? 'line-through text-slate-500' : 'text-slate-200'}>
                        {s.title}{' '}
                        <span className="text-slate-500">({s.estimated_minutes}m)</span>
                      </span>
                    </button>
                  ))}
                </div>
              )}

              <div className="mt-2.5 flex justify-end">
                <button
                  type="button"
                  disabled={busyId === t.code}
                  onClick={() => void handleAudit(t.code)}
                  className="flex items-center gap-1 rounded-xl border border-violet-400/30 bg-violet-500/15 px-2.5 py-1 text-[11px] font-medium text-violet-200 hover:bg-violet-500/25 disabled:opacity-50 cursor-pointer"
                >
                  <Sparkles className="h-3 w-3" />
                  {busyId === t.code ? 'Auditing…' : 'Critique & Breakdown'}
                </button>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
};
