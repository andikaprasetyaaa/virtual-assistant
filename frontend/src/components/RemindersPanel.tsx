import React, { useState } from 'react';
import {
  Bell,
  BellRing,
  Brain,
  Check,
  Clock,
  Pause,
  PhoneCall,
  Play,
  Plus,
  RefreshCw,
  Repeat,
  Send,
  Trash2,
} from 'lucide-react';
import { apiClient } from '../services/apiClient';
import type { RecurrenceKind, Reminder, Ticket } from '../types/assistant';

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

const RECURRENCE_OPTIONS: Array<{ id: RecurrenceKind; label: string }> = [
  { id: 'once', label: 'Sekali' },
  { id: 'daily', label: 'Tiap Hari' },
  { id: 'weekdays', label: 'Sen–Jum' },
  { id: 'weekly', label: 'Mingguan' },
  { id: 'interval_minutes', label: 'Tiap X Jam' },
];

const WEEKDAYS = [
  { id: 1, label: 'Sen' },
  { id: 2, label: 'Sel' },
  { id: 3, label: 'Rab' },
  { id: 4, label: 'Kam' },
  { id: 5, label: 'Jum' },
  { id: 6, label: 'Sab' },
  { id: 0, label: 'Min' },
];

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
  const [recurrence, setRecurrence] = useState<RecurrenceKind>('daily');
  const [scheduleMode, setScheduleMode] = useState<'countdown' | 'clock'>('clock');
  const [inMinutes, setInMinutes] = useState(10);
  const [intervalHours, setIntervalHours] = useState(2);
  const [weeklyDays, setWeeklyDays] = useState<number[]>([1, 3, 5]);
  const [saveAsMemory, setSaveAsMemory] = useState(true);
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

  const toggleDay = (dayId: number) => {
    setWeeklyDays((prev) =>
      prev.includes(dayId)
        ? prev.length > 1
          ? prev.filter((d) => d !== dayId)
          : prev
        : [...prev, dayId].sort((a, b) => a - b),
    );
  };

  const handleAdd = async (ev: React.FormEvent) => {
    ev.preventDefault();
    if (!title.trim()) return;

    const isClockRecurring =
      recurrence === 'daily' || recurrence === 'weekdays' || recurrence === 'weekly';

    let remindAtIso: string | undefined;
    if (recurrence === 'once' && scheduleMode === 'clock' && /^\d{2}:\d{2}$/.test(clockTime)) {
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
      message:
        message.trim() ||
        `Waktunya "${title.trim()}"! Angkat panggilan untuk mulai bersama Rin.`,
      in_minutes:
        recurrence === 'once' && scheduleMode === 'countdown'
          ? Math.max(1, inMinutes)
          : undefined,
      remind_at: remindAtIso,
      kind: recurrence !== 'once' ? 'recurring_routine' : 'task_alarm',
      ticket_id: linkedTicketId || null,
      recurrence,
      recurrence_time: isClockRecurring ? clockTime : null,
      recurrence_days: recurrence === 'weekly' ? weeklyDays : [],
      interval_minutes:
        recurrence === 'interval_minutes'
          ? Math.max(5, Math.round(intervalHours * 60))
          : null,
      save_as_memory: recurrence !== 'once' || saveAsMemory,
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

  // Sort active recurring routines & pending alarms to the top!
  const sortedReminders = [...reminders].sort((a, b) => {
    const aActive = a.status !== 'completed' && a.active !== false ? 0 : 1;
    const bActive = b.status !== 'completed' && b.active !== false ? 0 : 1;
    if (aActive !== bActive) return aActive - bActive;
    const aRec = a.recurrence && a.recurrence !== 'once' ? 0 : 1;
    const bRec = b.recurrence && b.recurrence !== 'once' ? 0 : 1;
    if (aRec !== bRec) return aRec - bRec;
    return Date.parse(a.remind_at) - Date.parse(b.remind_at);
  });

  return (
    <div className="flex h-full flex-col gap-3">
      {/* Header */}
      <div className="flex items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-white">Auto-Call &amp; Rutinitas Berkala</h3>
          <p className="text-[11px] text-zinc-400">
            Tersimpan permanen di Memori D1 · Web &amp; Telegram 24/7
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

        {tgNotice && <p className="text-[11px] font-medium text-emerald-300">{tgNotice}</p>}
      </div>

      {/* Add Persistent Recurring / One-Shot Alarm Form */}
      <form
        onSubmit={handleAdd}
        className="space-y-2 rounded-2xl border border-white/10 bg-white/[0.03] p-3"
      >
        <input
          type="text"
          required
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Judul alarm / rutinitas (mis. Makan siang / Latihan boxing)…"
          className="w-full rounded-xl border border-white/10 bg-white/5 px-3 py-1.5 text-xs text-white placeholder-zinc-400 outline-none focus:border-white/35"
        />

        {/* Recurrence Mode Chips */}
        <div className="flex flex-wrap gap-1">
          {RECURRENCE_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => setRecurrence(opt.id)}
              className={`rounded-full px-2.5 py-1 text-[10px] font-medium transition cursor-pointer ${
                recurrence === opt.id
                  ? 'bg-white text-zinc-950'
                  : 'bg-white/6 text-zinc-400 hover:text-white'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>

        {/* Weekly Day Picker */}
        {recurrence === 'weekly' && (
          <div className="flex flex-wrap gap-1">
            {WEEKDAYS.map((d) => (
              <button
                key={d.id}
                type="button"
                onClick={() => toggleDay(d.id)}
                className={`rounded-lg px-2 py-0.5 text-[10px] font-medium transition cursor-pointer ${
                  weeklyDays.includes(d.id)
                    ? 'bg-white/25 text-white border border-white/30'
                    : 'bg-white/5 text-zinc-400 border border-transparent hover:text-white'
                }`}
              >
                {d.label}
              </button>
            ))}
          </div>
        )}

        {/* Once sub-mode (countdown vs exact clock) */}
        {recurrence === 'once' && (
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setScheduleMode('countdown')}
              className={`rounded-full px-2 py-0.5 text-[10px] font-medium cursor-pointer ${
                scheduleMode === 'countdown'
                  ? 'bg-white/20 text-white'
                  : 'bg-white/5 text-zinc-400 hover:text-white'
              }`}
            >
              Menit Lagi
            </button>
            <button
              type="button"
              onClick={() => setScheduleMode('clock')}
              className={`rounded-full px-2 py-0.5 text-[10px] font-medium cursor-pointer ${
                scheduleMode === 'clock'
                  ? 'bg-white/20 text-white'
                  : 'bg-white/5 text-zinc-400 hover:text-white'
              }`}
            >
              Jam
            </button>
            {scheduleMode === 'countdown' && (
              <div className="ml-auto flex items-center gap-1">
                {QUICK_MINUTES.map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setInMinutes(m)}
                    className={`rounded-lg px-1.5 py-0.5 text-[10px] font-medium cursor-pointer ${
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
        )}

        <div className="flex gap-2">
          <input
            type="text"
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            placeholder="Catatan yang diucapkan Rin (opsional)…"
            className="flex-1 rounded-xl border border-white/10 bg-white/5 px-3 py-1.5 text-xs text-white placeholder-zinc-400 outline-none focus:border-white/35"
          />

          {recurrence === 'interval_minutes' ? (
            <div className="flex items-center gap-1 rounded-xl border border-white/10 bg-white/5 px-2">
              <input
                type="number"
                min={0.25}
                step={0.5}
                max={24}
                value={intervalHours}
                onChange={(e) => setIntervalHours(Number(e.target.value))}
                className="w-11 bg-transparent py-1.5 text-xs text-white outline-none"
                title="Interval jam"
              />
              <span className="text-[10px] text-zinc-400">jam</span>
            </div>
          ) : recurrence === 'once' && scheduleMode === 'countdown' ? (
            <input
              type="number"
              min={1}
              value={inMinutes}
              onChange={(e) => setInMinutes(Number(e.target.value))}
              className="w-16 rounded-xl border border-white/10 bg-white/5 px-2 py-1.5 text-xs text-white"
              title="Dalam berapa menit"
            />
          ) : (
            <input
              type="time"
              value={clockTime}
              onChange={(e) => setClockTime(e.target.value)}
              className="w-24 rounded-xl border border-white/10 bg-white/5 px-2 py-1.5 text-xs text-white"
              title="Jam alarm (WITA)"
            />
          )}

          <button
            type="submit"
            title="Simpan alarm"
            className="flex items-center justify-center rounded-xl bg-white px-3 text-zinc-950 hover:bg-zinc-200 cursor-pointer"
          >
            <Plus className="h-4 w-4" />
          </button>
        </div>

        {/* Save to Long-Term Memory indicator + optional Ticket link */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
          <label className="flex items-center gap-1.5 text-[10px] text-zinc-300 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={recurrence !== 'once' ? true : saveAsMemory}
              disabled={recurrence !== 'once'}
              onChange={(e) => setSaveAsMemory(e.target.checked)}
              className="rounded border-white/20 accent-white"
            />
            <Brain className="h-3 w-3 text-white/70" />
            <span>Simpan permanen ke Memori Jangka Panjang</span>
          </label>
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

      {/* Scheduled Routines & Alarms List */}
      <div className="flex-1 space-y-2 overflow-y-auto pr-1">
        {sortedReminders.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-white/12 p-6 text-center text-xs text-zinc-400">
            Belum ada jadwal rutin atau alarm. Tambahkan rutinitas harian/berkala di atas atau bilang langsung ke Rin di chat!
          </div>
        ) : (
          sortedReminders.map((r) => {
            const isRecurring = Boolean(r.recurrence && r.recurrence !== 'once');
            const isPaused = r.active === false;
            const isCompleted = r.status === 'completed' && !isRecurring;
            return (
              <div
                key={r.id}
                className={`rounded-2xl border p-3 transition ${
                  isCompleted || isPaused
                    ? 'border-white/5 bg-white/[0.02] opacity-60'
                    : isRecurring
                      ? 'border-white/18 bg-white/[0.06]'
                      : 'border-white/10 bg-white/[0.04]'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-white">
                      {isRecurring ? (
                        <Repeat className="h-3.5 w-3.5 text-white/85 shrink-0" strokeWidth={1.8} />
                      ) : (
                        <Bell className="h-3.5 w-3.5 text-white/75 shrink-0" strokeWidth={1.7} />
                      )}
                      <span className="truncate">{r.title}</span>
                    </div>
                    {isRecurring && r.recurrence_label && (
                      <span className="mt-1 inline-flex items-center gap-1 rounded-full bg-white/10 px-2 py-0.5 text-[10px] font-medium text-white/90">
                        {r.recurrence_label}
                        {r.memory_id ? ' · Tersimpan di Memori' : ''}
                      </span>
                    )}
                  </div>
                  <span className="shrink-0 rounded-md bg-white/8 px-1.5 py-0.5 text-[10px] uppercase text-zinc-300">
                    {isPaused ? 'paused' : isRecurring ? 'rutin' : r.status}
                  </span>
                </div>

                <p className="mt-1 text-[11px] text-zinc-300">{r.message}</p>

                <div className="mt-2 flex flex-wrap items-center justify-between gap-1.5 text-[10px] text-zinc-400">
                  <span className="flex items-center gap-1">
                    <Clock className="h-3 w-3" />
                    {new Date(r.remind_at).toLocaleString('id-ID', {
                      dateStyle: 'short',
                      timeStyle: 'short',
                    })}
                  </span>

                  <div className="flex items-center gap-1">
                    {isRecurring && (
                      <button
                        type="button"
                        title={isPaused ? 'Aktifkan jadwal rutin' : 'Jeda jadwal rutin'}
                        onClick={async () => {
                          await apiClient.updateReminder(r.id, { active: isPaused });
                          onRefresh();
                        }}
                        className="flex items-center gap-0.5 rounded-lg border border-white/12 px-2 py-0.5 text-zinc-200 hover:bg-white/10 cursor-pointer"
                      >
                        {isPaused ? <Play className="h-2.5 w-2.5" /> : <Pause className="h-2.5 w-2.5" />}
                        <span>{isPaused ? 'Aktifkan' : 'Pause'}</span>
                      </button>
                    )}

                    {!isCompleted && !isPaused && (
                      <>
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
                          <span>{isRecurring ? 'Skip' : 'Done'}</span>
                        </button>
                      </>
                    )}

                    <button
                      type="button"
                      title="Hapus alarm"
                      onClick={async () => {
                        await apiClient.deleteReminder(r.id);
                        onRefresh();
                      }}
                      className="rounded-lg p-1 text-zinc-500 hover:bg-rose-500/15 hover:text-rose-300 cursor-pointer"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
