import React, { useState } from 'react';
import {
  Bell,
  BellRing,
  Check,
  Clock,
  PhoneCall,
  Plus,
  RefreshCw,
  Send,
} from 'lucide-react';
import { apiClient } from '../services/apiClient';
import type { Reminder, Ticket } from '../types/assistant';

interface RemindersPanelProps {
  reminders: Reminder[];
  tickets: Ticket[];
  autoCallEnabled: boolean;
  notificationPermission: NotificationPermission | 'unsupported';
  onToggleAutoCall: () => void;
  onRequestNotifications: () => void;
  onTriggerTestCall: () => void;
  onTriggerTestTelegram: () => Promise<void>;
  onRefresh: () => void;
}

const QUICK_MINUTES = [1, 5, 15, 30];

export const RemindersPanel: React.FC<RemindersPanelProps> = ({
  reminders,
  tickets,
  autoCallEnabled,
  notificationPermission,
  onToggleAutoCall,
  onRequestNotifications,
  onTriggerTestCall,
  onTriggerTestTelegram,
  onRefresh,
}) => {
  const [title, setTitle] = useState('');
  const [message, setMessage] = useState('');
  const [scheduleMode, setScheduleMode] = useState<'countdown' | 'clock'>('countdown');
  const [inMinutes, setInMinutes] = useState(10);
  const [clockTime, setClockTime] = useState(() => {
    const d = new Date(Date.now() + 15 * 60_000);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  });
  const [linkedTicketId, setLinkedTicketId] = useState('');
  const [scanning, setScanning] = useState(false);
  const [sendingTg, setSendingTg] = useState(false);
  const [tgNotice, setTgNotice] = useState('');

  const activeTickets = tickets.filter(
    (t) => t.status !== 'done' && t.status !== 'cancelled',
  );

  const handleAdd = async (ev: React.FormEvent) => {
    ev.preventDefault();
    if (!title.trim()) return;

    let remindAtIso: string | undefined;
    if (scheduleMode === 'clock' && /^\d{2}:\d{2}$/.test(clockTime)) {
      const [hh, mm] = clockTime.split(':').map(Number);
      const target = new Date();
      target.setHours(hh, mm, 0, 0);
      if (target.getTime() <= Date.now()) {
        target.setDate(target.getDate() + 1);
      }
      remindAtIso = target.toISOString();
    }

    await apiClient.createReminder({
      title: title.trim(),
      message: message.trim() || `Waktunya "${title.trim()}"! Angkat panggilan untuk mulai bersama Rin.`,
      in_minutes: scheduleMode === 'countdown' ? Math.max(1, inMinutes) : undefined,
      remind_at: remindAtIso,
      kind: 'task_alarm',
      ticket_id: linkedTicketId || null,
    });
    setTitle('');
    setMessage('');
    setLinkedTicketId('');
    onRefresh();
  };

  const handleScanAll = async () => {
    setScanning(true);
    try {
      await apiClient.scanBreakdowns();
      onRefresh();
    } finally {
      setScanning(false);
    }
  };

  const handleTestTelegram = async () => {
    setSendingTg(true);
    setTgNotice('');
    try {
      await onTriggerTestTelegram();
      setTgNotice('Alarm terkirim ke Telegram!');
      window.setTimeout(() => setTgNotice(''), 3500);
    } finally {
      setSendingTg(false);
    }
  };

  return (
    <div className="flex h-full flex-col gap-3">
      {/* Header */}
      <div className="flex items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-white">Auto-Call &amp; Alarm Tugas</h3>
          <p className="text-[11px] text-zinc-400">
            Web Auto-Call + Telegram 24/7 (cek otomatis tiap 1 menit)
          </p>
        </div>
        <button
          type="button"
          disabled={scanning}
          onClick={() => void handleScanAll()}
          className="flex items-center gap-1 rounded-xl border border-white/15 bg-white/8 px-2.5 py-1.5 text-[11px] font-medium text-white/85 hover:bg-white/15 cursor-pointer"
        >
          <RefreshCw className={`h-3 w-3 ${scanning ? 'animate-spin' : ''}`} />
          {scanning ? 'Cek…' : 'Cek Deadline'}
        </button>
      </div>

      {/* Auto-Call Controls & Live Testing Strip */}
      <div className="rounded-2xl border border-white/12 bg-white/[0.04] p-3 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <PhoneCall className="h-3.5 w-3.5 text-white/80" strokeWidth={1.7} />
            <div>
              <p className="text-xs font-medium text-white">Auto-Call Saat Alarm Tiba</p>
              <p className="text-[10px] text-zinc-400">
                Dering otomatis + angkat langsung ngobrol suara
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onToggleAutoCall}
            className={`rounded-full px-3 py-1 text-[11px] font-semibold transition cursor-pointer ${
              autoCallEnabled
                ? 'bg-white text-zinc-950'
                : 'border border-white/15 bg-white/5 text-zinc-400 hover:text-white'
            }`}
          >
            {autoCallEnabled ? 'Aktif' : 'Nonaktif'}
          </button>
        </div>

        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            onClick={onTriggerTestCall}
            className="flex items-center gap-1.5 rounded-full bg-white px-3 py-1.5 text-[11px] font-medium text-zinc-950 hover:bg-zinc-200 cursor-pointer"
          >
            <BellRing className="h-3 w-3" strokeWidth={1.9} />
            <span>Test Auto-Call</span>
          </button>

          <button
            type="button"
            disabled={sendingTg}
            onClick={() => void handleTestTelegram()}
            className="flex items-center gap-1.5 rounded-full border border-white/15 bg-white/8 px-3 py-1.5 text-[11px] font-medium text-white/90 hover:bg-white/15 disabled:opacity-50 cursor-pointer"
          >
            <Send className="h-3 w-3" strokeWidth={1.8} />
            <span>{sendingTg ? 'Mengirim…' : 'Test Telegram'}</span>
          </button>

          {notificationPermission !== 'unsupported' && (
            <button
              type="button"
              onClick={onRequestNotifications}
              className={`flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-[11px] font-medium transition cursor-pointer ${
                notificationPermission === 'granted'
                  ? 'border-emerald-400/35 bg-emerald-500/12 text-emerald-300'
                  : 'border-white/15 bg-white/5 text-zinc-300 hover:bg-white/12 hover:text-white'
              }`}
            >
              <Bell className="h-3 w-3" strokeWidth={1.8} />
              <span>
                {notificationPermission === 'granted' ? 'Notif Aktif' : 'Izinkan Notif'}
              </span>
            </button>
          )}
        </div>

        {tgNotice && (
          <p className="text-[11px] font-medium text-emerald-300">{tgNotice}</p>
        )}
      </div>

      {/* Add Alarm Form (Countdown OR Exact Clock Time + Optional Ticket) */}
      <form
        onSubmit={handleAdd}
        className="space-y-2 rounded-2xl border border-white/10 bg-white/[0.03] p-3"
      >
        <input
          type="text"
          required
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Judul alarm / tugas (mis. Review PR Backend)…"
          className="w-full rounded-xl border border-white/10 bg-white/5 px-3 py-1.5 text-xs text-white placeholder-zinc-400 outline-none focus:border-white/35"
        />

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setScheduleMode('countdown')}
            className={`rounded-full px-2.5 py-1 text-[10px] font-medium cursor-pointer ${
              scheduleMode === 'countdown'
                ? 'bg-white text-zinc-950'
                : 'bg-white/6 text-zinc-400 hover:text-white'
            }`}
          >
            Menit Lagi
          </button>
          <button
            type="button"
            onClick={() => setScheduleMode('clock')}
            className={`rounded-full px-2.5 py-1 text-[10px] font-medium cursor-pointer ${
              scheduleMode === 'clock'
                ? 'bg-white text-zinc-950'
                : 'bg-white/6 text-zinc-400 hover:text-white'
            }`}
          >
            Jam Spesifik
          </button>

          {scheduleMode === 'countdown' && (
            <div className="ml-auto flex items-center gap-1">
              {QUICK_MINUTES.map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setInMinutes(m)}
                  className={`rounded-lg px-2 py-0.5 text-[10px] font-medium cursor-pointer ${
                    inMinutes === m
                      ? 'bg-white/20 text-white'
                      : 'bg-white/5 text-zinc-400 hover:text-white'
                  }`}
                >
                  {m}m
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="flex gap-2">
          <input
            type="text"
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            placeholder="Catatan yang diucapkan Rin (opsional)…"
            className="flex-1 rounded-xl border border-white/10 bg-white/5 px-3 py-1.5 text-xs text-white placeholder-zinc-400 outline-none focus:border-white/35"
          />
          {scheduleMode === 'countdown' ? (
            <input
              type="number"
              min={1}
              value={inMinutes}
              onChange={(e) => setInMinutes(Number(e.target.value))}
              className="w-18 rounded-xl border border-white/10 bg-white/5 px-2 py-1.5 text-xs text-white"
              title="Dalam berapa menit"
            />
          ) : (
            <input
              type="time"
              value={clockTime}
              onChange={(e) => setClockTime(e.target.value)}
              className="w-26 rounded-xl border border-white/10 bg-white/5 px-2 py-1.5 text-xs text-white"
              title="Jam alarm"
            />
          )}
          <button
            type="submit"
            title="Pasang alarm"
            className="flex items-center justify-center rounded-xl bg-white px-3 text-zinc-950 hover:bg-zinc-200 cursor-pointer"
          >
            <Plus className="h-4 w-4" />
          </button>
        </div>

        {activeTickets.length > 0 && (
          <select
            value={linkedTicketId}
            onChange={(e) => setLinkedTicketId(e.target.value)}
            className="w-full rounded-xl border border-white/10 bg-zinc-900 px-2.5 py-1.5 text-[11px] text-zinc-300 outline-none focus:border-white/35"
          >
            <option value="">Kaitkan ke tugas (opsional)…</option>
            {activeTickets.map((t) => (
              <option key={t.id} value={t.id}>
                {t.code} · {t.title}
              </option>
            ))}
          </select>
        )}
      </form>

      {/* Scheduled Alarms List */}
      <div className="flex-1 space-y-2 overflow-y-auto pr-1">
        {reminders.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-white/12 p-6 text-center text-xs text-zinc-400">
            Belum ada alarm terjadwal. Buat tugas dengan deadline atau pasang alarm di atas!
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
                <span className="rounded-md bg-white/8 px-1.5 py-0.5 text-[10px] uppercase text-zinc-300">
                  {r.status}
                </span>
              </div>
              <p className="mt-1 text-[11px] text-zinc-300">{r.message}</p>
              <div className="mt-2 flex items-center justify-between text-[10px] text-zinc-400">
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
                        await apiClient.snoozeReminder(r.id, 10);
                        onRefresh();
                      }}
                      className="rounded-lg border border-white/10 px-2 py-0.5 text-zinc-200 hover:bg-white/10 cursor-pointer"
                    >
                      +10m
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
