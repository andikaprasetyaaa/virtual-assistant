import React from 'react';
import { BellRing, Clock, Sparkles, X } from 'lucide-react';
import type { ProactiveAlert } from '../types/assistant';

interface ProactiveToastStackProps {
  alerts: ProactiveAlert[];
  onDismiss: (id: string) => void;
  onBreakdownTicket: (ticketId: string, alertId: string) => void;
  onSnoozeReminder: (reminderId: string, alertId: string) => void;
}

export const ProactiveToastStack: React.FC<ProactiveToastStackProps> = ({
  alerts,
  onDismiss,
  onBreakdownTicket,
  onSnoozeReminder,
}) => {
  if (alerts.length === 0) return null;

  return (
    <div className="pointer-events-none fixed top-20 left-4 z-40 flex w-[min(92vw,370px)] flex-col gap-2.5">
      {alerts.map((alert) => (
        <div
          key={alert.id}
          className="pointer-events-auto rounded-2xl border border-violet-400/35 bg-slate-950/88 p-3.5 shadow-2xl backdrop-blur-xl"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-violet-200">
              <BellRing className="h-4 w-4 text-amber-400 shrink-0" />
              <span>{alert.title}</span>
            </div>
            <button
              type="button"
              onClick={() => onDismiss(alert.id)}
              className="rounded-lg p-0.5 text-slate-400 hover:bg-white/10 hover:text-white cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <p className="mt-1.5 text-xs leading-relaxed text-slate-300">{alert.message}</p>
          <div className="mt-2.5 flex flex-wrap gap-1.5">
            {alert.ticket_id && (
              <button
                type="button"
                onClick={() => onBreakdownTicket(alert.ticket_id!, alert.id)}
                className="flex items-center gap-1 rounded-xl bg-violet-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-violet-500 cursor-pointer"
              >
                <Sparkles className="h-3 w-3" />
                Breakdown Sekarang
              </button>
            )}
            {alert.reminder_id && (
              <button
                type="button"
                onClick={() => onSnoozeReminder(alert.reminder_id!, alert.id)}
                className="flex items-center gap-1 rounded-xl border border-white/15 bg-white/5 px-2.5 py-1 text-[11px] text-slate-200 hover:bg-white/10 cursor-pointer"
              >
                <Clock className="h-3 w-3" />
                Snooze 30m
              </button>
            )}
          </div>
        </div>
      ))}
    </div>
  );
};
