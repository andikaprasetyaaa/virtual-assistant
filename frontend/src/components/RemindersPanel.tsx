import React, { useState } from 'react';
import { Bell, Check, Clock, Plus, RefreshCw } from 'lucide-react';
import { apiClient } from '../services/apiClient';
import type { Reminder } from '../types/assistant';

interface RemindersPanelProps {
  reminders: Reminder[];
  onRefresh: () => void;
}

export const RemindersPanel: React.FC<RemindersPanelProps> = ({ reminders, onRefresh }) => {
  const [title, setTitle] = useState('');
  const [message, setMessage] = useState('');
  const [inMinutes, setInMinutes] = useState(20);
  const [scanning, setScanning] = useState(false);

  const handleAdd = async (ev: React.FormEvent) => {
    ev.preventDefault();
    if (!title.trim()) return;
    await apiClient.createReminder({
      title: title.trim(),
      message: message.trim() || title.trim(),
      in_minutes: inMinutes,
    });
    setTitle('');
    setMessage('');
    onRefresh();
  };

  const handleScanBreakdowns = async () => {
    setScanning(true);
    try {
      await apiClient.scanBreakdowns();
      onRefresh();
    } finally {
      setScanning(false);
    }
  };

  return (
    <div className="flex h-full flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-white">Proactive Reminders</h3>
          <p className="text-[11px] text-slate-400">Terkirim otomatis ke Web 3D Call &amp; Telegram</p>
        </div>
        <button
          type="button"
          disabled={scanning}
          onClick={() => void handleScanBreakdowns()}
          className="flex items-center gap-1 rounded-xl border border-amber-400/35 bg-amber-500/15 px-2.5 py-1.5 text-[11px] font-medium text-amber-200 hover:bg-amber-500/25 cursor-pointer"
        >
          <RefreshCw className={`h-3 w-3 ${scanning ? 'animate-spin' : ''}`} />
          {scanning ? 'Scanning…' : 'Cek Breakdown'}
        </button>
      </div>

      <form
        onSubmit={handleAdd}
        className="space-y-2 rounded-2xl border border-white/10 bg-white/[0.03] p-3"
      >
        <input
          type="text"
          required
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Judul reminder (mis. Review PR Backend)…"
          className="w-full rounded-xl border border-white/10 bg-white/5 px-3 py-1.5 text-xs text-white placeholder-slate-400 outline-none focus:border-violet-400"
        />
        <div className="flex gap-2">
          <input
            type="text"
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            placeholder="Pesan opsional…"
            className="flex-1 rounded-xl border border-white/10 bg-white/5 px-3 py-1.5 text-xs text-white placeholder-slate-400 outline-none focus:border-violet-400"
          />
          <input
            type="number"
            min={1}
            value={inMinutes}
            onChange={(e) => setInMinutes(Number(e.target.value))}
            className="w-20 rounded-xl border border-white/10 bg-white/5 px-2 py-1.5 text-xs text-white"
            title="Dalam berapa menit"
          />
          <button
            type="submit"
            className="flex items-center justify-center rounded-xl bg-white px-3 text-zinc-950 hover:bg-zinc-200 cursor-pointer"
          >
            <Plus className="h-4 w-4" />
          </button>
        </div>
      </form>

      <div className="flex-1 space-y-2 overflow-y-auto pr-1">
        {reminders.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-white/12 p-6 text-center text-xs text-slate-400">
            Belum ada reminder terjadwal.
          </div>
        ) : (
          reminders.map((r) => (
            <div
              key={r.id}
              className={`rounded-2xl border p-3 ${
                r.status === 'completed'
                  ? 'border-white/5 bg-white/[0.02] opacity-55'
                  : 'border-white/10 bg-white/[0.04]'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-white">
                  <Bell className="h-3.5 w-3.5 text-white/75 shrink-0" strokeWidth={1.7} />
                  <span>{r.title}</span>
                </div>
                <span className="rounded-md bg-white/8 px-1.5 py-0.5 text-[10px] uppercase text-slate-300">
                  {r.status}
                </span>
              </div>
              <p className="mt-1 text-[11px] text-slate-300">{r.message}</p>
              <div className="mt-2 flex items-center justify-between text-[10px] text-slate-400">
                <span className="flex items-center gap-1">
                  <Clock className="h-3 w-3" />
                  {new Date(r.remind_at).toLocaleString('id-ID', {
                    dateStyle: 'short',
                    timeStyle: 'short',
                  })}
                </span>
                {r.status !== 'completed' && (
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      onClick={async () => {
                        await apiClient.snoozeReminder(r.id, 30);
                        onRefresh();
                      }}
                      className="rounded-lg border border-white/10 px-2 py-0.5 text-slate-200 hover:bg-white/10 cursor-pointer"
                    >
                      +30m
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        await apiClient.completeReminder(r.id);
                        onRefresh();
                      }}
                      className="flex items-center gap-0.5 rounded-lg bg-emerald-500/20 px-2 py-0.5 text-emerald-300 hover:bg-emerald-500/30 cursor-pointer"
                    >
                      <Check className="h-3 w-3" />
                      Done
                    </button>
                  </div>
                )}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
};
