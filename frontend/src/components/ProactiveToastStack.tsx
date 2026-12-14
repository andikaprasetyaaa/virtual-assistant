import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Bell, BellRing, ChevronUp, Clock, ListChecks, X } from 'lucide-react';
import type { ProactiveAlert } from '../types/assistant';

interface ProactiveToastStackProps {
  alerts: ProactiveAlert[];
  zenMode?: boolean;
  onDismiss: (id: string) => void;
  onBreakdownTicket: (ticketId: string, alertId: string) => void;
  onSnoozeReminder: (reminderId: string, alertId: string) => void;
}

const AUTO_HIDE_MS = 6500;
const EXIT_ANIM_MS = 260;

export const ProactiveToastStack: React.FC<ProactiveToastStackProps> = ({
  alerts,
  zenMode = false,
  onDismiss,
  onBreakdownTicket,
  onSnoozeReminder,
}) => {
  const [expanded, setExpanded] = useState(true);
  const [panelClosing, setPanelClosing] = useState(false);
  const [closingIds, setClosingIds] = useState<Set<string>>(() => new Set());
  const [isHovered, setIsHovered] = useState(false);
  const [countdownKey, setCountdownKey] = useState(0);
  const prevTopIdRef = useRef<string | null>(null);
  const hideTimerRef = useRef<number | null>(null);

  const smoothHidePanel = useCallback(() => {
    setPanelClosing(true);
    window.setTimeout(() => {
      setExpanded(false);
      setPanelClosing(false);
    }, EXIT_ANIM_MS);
  }, []);

  const smoothDismissItem = useCallback(
    (id: string, after?: () => void) => {
      setClosingIds((prev) => new Set(prev).add(id));
      window.setTimeout(() => {
        setClosingIds((prev) => {
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
        if (after) after();
        else onDismiss(id);
      }, EXIT_ANIM_MS);
    },
    [onDismiss],
  );

  // Auto-reveal smoothly whenever a fresh notification arrives
  useEffect(() => {
    const topId = alerts[0]?.id ?? null;
    if (topId && topId !== prevTopIdRef.current) {
      prevTopIdRef.current = topId;
      setPanelClosing(false);
      setExpanded(true);
      setCountdownKey((k) => k + 1);
    } else if (!topId) {
      prevTopIdRef.current = null;
      setExpanded(false);
      setPanelClosing(false);
    }
  }, [alerts]);

  // Gracefully auto-hide stack into the compact bell badge after 6.5s (pauses on hover!)
  useEffect(() => {
    if (hideTimerRef.current) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
    if (alerts.length > 0 && expanded && !panelClosing && !isHovered) {
      hideTimerRef.current = window.setTimeout(() => {
        smoothHidePanel();
      }, AUTO_HIDE_MS);
    }
    return () => {
      if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    };
  }, [alerts.length, expanded, panelClosing, isHovered, countdownKey, smoothHidePanel]);

  if (alerts.length === 0 || zenMode) return null;

  return (
    <div className="pointer-events-none fixed top-[max(3.5rem,calc(env(safe-area-inset-top)+2.75rem))] left-3 sm:top-16 sm:left-4 z-40 flex flex-col items-start gap-2">
      {/* Compact Animated Bell Pill when notifications are hidden */}
      {!expanded && (
        <button
          type="button"
          onClick={() => {
            setPanelClosing(false);
            setExpanded(true);
            setCountdownKey((k) => k + 1);
          }}
          title="Tampilkan notifikasi pengingat"
          className="rin-anim-pill-pop pointer-events-auto group flex items-center gap-2 rounded-full border border-white/15 bg-black/58 px-3 py-1.5 text-[11px] font-medium text-white/85 shadow-xl backdrop-blur-2xl transition hover:bg-black/78 hover:text-white cursor-pointer focus:outline-none"
        >
          <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />
          <Bell className="h-3.5 w-3.5 text-white/75" strokeWidth={1.7} />
          <span>{alerts.length} Notifikasi</span>
        </button>
      )}

      {/* Animated Expandable Notification Stack */}
      {expanded && (
        <div
          onMouseEnter={() => setIsHovered(true)}
          onMouseLeave={() => setIsHovered(false)}
          className={`flex w-[min(92vw,356px)] flex-col gap-2 ${
            panelClosing ? 'rin-anim-toast-out' : 'rin-anim-toast-in'
          }`}
        >
          {/* Compact Hide Controls Bar */}
          <div className="pointer-events-auto flex items-center justify-between px-1">
            <span className="text-[10px] font-medium tracking-wide uppercase text-white/65 drop-shadow">
              Notifikasi ({alerts.length})
            </span>
            <button
              type="button"
              onClick={smoothHidePanel}
              className="flex items-center gap-1 rounded-full border border-white/15 bg-black/68 px-2.5 py-0.5 text-[10px] font-medium text-white/80 backdrop-blur-xl transition hover:bg-white/15 hover:text-white cursor-pointer focus:outline-none"
            >
              <ChevronUp className="h-3 w-3" />
              <span>Sembunyikan</span>
            </button>
          </div>

          {alerts.map((alert) => {
            const isClosing = closingIds.has(alert.id);
            return (
              <div
                key={alert.id}
                className={`group pointer-events-auto relative overflow-hidden rounded-2xl border border-white/12 bg-black/72 p-3.5 shadow-2xl backdrop-blur-2xl transition hover:border-white/25 ${
                  isClosing ? 'rin-anim-toast-out' : 'rin-anim-toast-in'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-medium text-white">
                    <BellRing className="h-3.5 w-3.5 text-white/70 shrink-0" strokeWidth={1.7} />
                    <span>{alert.title}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => smoothDismissItem(alert.id)}
                    title="Tutup notifikasi"
                    className="rounded-full p-1 text-white/45 transition hover:bg-white/10 hover:text-white cursor-pointer focus:outline-none"
                  >
                    <X className="h-3.5 w-3.5" strokeWidth={1.7} />
                  </button>
                </div>

                <p className="mt-1.5 text-xs leading-relaxed text-white/70">{alert.message}</p>

                {(alert.ticket_id || alert.reminder_id) && (
                  <div className="mt-2.5 flex flex-wrap gap-1.5">
                    {alert.ticket_id && (
                      <button
                        type="button"
                        onClick={() =>
                          smoothDismissItem(alert.id, () =>
                            onBreakdownTicket(alert.ticket_id!, alert.id),
                          )
                        }
                        className="flex items-center gap-1.5 rounded-full bg-white px-3 py-1 text-[11px] font-medium text-zinc-950 transition hover:bg-zinc-200 cursor-pointer focus:outline-none"
                      >
                        <ListChecks className="h-3 w-3" strokeWidth={1.8} />
                        Breakdown
                      </button>
                    )}
                    {alert.reminder_id && (
                      <button
                        type="button"
                        onClick={() =>
                          smoothDismissItem(alert.id, () =>
                            onSnoozeReminder(alert.reminder_id!, alert.id),
                          )
                        }
                        className="flex items-center gap-1.5 rounded-full border border-white/15 bg-white/8 px-3 py-1 text-[11px] text-white/85 transition hover:bg-white/15 cursor-pointer focus:outline-none"
                      >
                        <Clock className="h-3 w-3" strokeWidth={1.7} />
                        Snooze 30m
                      </button>
                    )}
                  </div>
                )}

                {/* Subtle monochrome auto-hide progress bar (pauses while hovering!) */}
                <div className="absolute inset-x-0 bottom-0 h-[1.5px] bg-white/8">
                  <div
                    key={`${alert.id}-${countdownKey}`}
                    className="rin-countdown-bar h-full w-full bg-white/60"
                    style={{ animationPlayState: isHovered ? 'paused' : 'running' }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
