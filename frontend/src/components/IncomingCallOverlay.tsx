import React from 'react';
import { Check, Clock, Phone, PhoneIncoming, Repeat, Volume2 } from 'lucide-react';
import type { AvatarEmotion } from '../types/assistant';

export interface IncomingAlarmData {
  id: string;
  title: string;
  message: string;
  kind: string;
  emotion: AvatarEmotion;
  ticket_id?: string | null;
  reminder_id?: string | null;
  remind_at?: string | null;
  recurrence_label?: string | null;
}

interface IncomingCallOverlayProps {
  alarm: IncomingAlarmData | null;
  ringtoneMutedByBrowser: boolean;
  onUnlockRingtone: () => void;
  onAnswerVoiceCall: (alarm: IncomingAlarmData) => void;
  onSnooze: (alarm: IncomingAlarmData, minutes: number) => void;
  onDismissComplete: (alarm: IncomingAlarmData) => void;
}

export const IncomingCallOverlay: React.FC<IncomingCallOverlayProps> = ({
  alarm,
  ringtoneMutedByBrowser,
  onUnlockRingtone,
  onAnswerVoiceCall,
  onSnooze,
  onDismissComplete,
}) => {
  if (!alarm) return null;

  const isUrgent =
    alarm.kind === 'deadline_due' ||
    alarm.kind === 'deadline_soon' ||
    alarm.kind === 'task_alarm';

  return (
    <div
      onPointerDown={() => {
        if (ringtoneMutedByBrowser) onUnlockRingtone();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/48 p-4 backdrop-blur-xs"
    >
      <div className="rin-anim-caption-in w-[min(92vw,390px)] rounded-3xl border border-white/15 bg-zinc-950/88 p-5 sm:p-6 text-center shadow-2xl backdrop-blur-2xl">
        {/* Pulsing Minimal Call Indicator */}
        <div className="relative mx-auto mb-4 flex h-16 w-16 items-center justify-center">
          <span className="absolute inset-0 animate-ping rounded-full bg-white/18 [animation-duration:1.8s]" />
          <span className="absolute inset-1.5 rounded-full border border-white/25 bg-white/10" />
          <PhoneIncoming className="relative h-6 w-6 text-white" strokeWidth={1.8} />
        </div>

        <div className="inline-flex items-center gap-1.5 rounded-full border border-white/12 bg-white/8 px-3 py-0.5 text-[10px] font-semibold uppercase tracking-widest text-white/80">
          <span
            className={`h-1.5 w-1.5 rounded-full ${
              isUrgent ? 'bg-amber-400 animate-pulse' : 'bg-emerald-400 animate-pulse'
            }`}
          />
          <span>Panggilan Alarm · Rin</span>
        </div>

        <h3 className="mt-3 text-base font-semibold text-white leading-snug">
          {alarm.title}
        </h3>
        {alarm.recurrence_label && alarm.recurrence_label !== 'Sekali' && (
          <div className="mt-1.5 inline-flex items-center gap-1 rounded-full border border-white/12 bg-white/[0.06] px-2.5 py-0.5 text-[10px] font-medium text-zinc-200">
            <Repeat className="h-2.5 w-2.5" strokeWidth={1.8} />
            <span>{alarm.recurrence_label}</span>
          </div>
        )}
        <p className="mt-1.5 text-xs leading-relaxed text-zinc-300">
          {alarm.message}
        </p>

        {ringtoneMutedByBrowser && (
          <button
            type="button"
            onClick={onUnlockRingtone}
            className="mt-3 inline-flex items-center gap-1.5 rounded-full border border-amber-300/35 bg-amber-500/12 px-3 py-1 text-[11px] font-medium text-amber-200 hover:bg-amber-500/20 cursor-pointer"
          >
            <Volume2 className="h-3.5 w-3.5" strokeWidth={1.7} />
            <span>Ketuk untuk bunyikan dering</span>
          </button>
        )}

        {/* Primary Action: Answer Live Voice Call */}
        <div className="mt-5 flex flex-col gap-2">
          <button
            type="button"
            onClick={() => onAnswerVoiceCall(alarm)}
            className="flex w-full items-center justify-center gap-2 rounded-full bg-white py-3 text-xs font-semibold text-zinc-950 shadow-lg transition hover:bg-zinc-200 active:scale-[0.98] cursor-pointer focus:outline-none"
          >
            <Phone className="h-4 w-4" strokeWidth={2} />
            <span>Angkat &amp; Bicara dengan Rin</span>
          </button>

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => onSnooze(alarm, 10)}
              className="flex items-center justify-center gap-1.5 rounded-full border border-white/15 bg-white/8 py-2.5 text-xs font-medium text-white/90 transition hover:bg-white/15 cursor-pointer focus:outline-none"
            >
              <Clock className="h-3.5 w-3.5" strokeWidth={1.8} />
              <span>Snooze 10m</span>
            </button>
            <button
              type="button"
              onClick={() => onDismissComplete(alarm)}
              className="flex items-center justify-center gap-1.5 rounded-full border border-white/12 bg-white/[0.04] py-2.5 text-xs font-medium text-zinc-300 transition hover:bg-white/12 hover:text-white cursor-pointer focus:outline-none"
            >
              <Check className="h-3.5 w-3.5" strokeWidth={1.8} />
              <span>Selesai</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
