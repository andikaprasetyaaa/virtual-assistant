/**
 * Web Audio Polyphonic Ringtone, Mobile Vibration & Browser Notification Engine
 * for RIN Auto-Call & Task Deadline Alarms.
 *
 * Synthesizes a clean, pleasant modern chime ringtone natively in Web Audio API
 * (zero external audio asset dependencies, <5ms instant stop, Android vibration
 * support on Galaxy S22 Ultra, and OS Notification API integration).
 */
export class AlarmEngine {
  private ctx: AudioContext | null = null;
  private ringTimer: number | null = null;
  private activeOscillators = new Set<OscillatorNode>();
  private ringing = false;
  private audioBlocked = false;

  get isRinging(): boolean {
    return this.ringing;
  }

  get isAudioBlocked(): boolean {
    return this.audioBlocked;
  }

  private ensureCtx(): AudioContext {
    if (!this.ctx || this.ctx.state === 'closed') {
      const Ctx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new Ctx();
    }
    return this.ctx;
  }

  /** Call inside user gesture handlers (pointerdown / keydown) to keep ringtone unlocked. */
  unlock(): void {
    try {
      const ctx = this.ensureCtx();
      if (ctx.state === 'suspended') {
        void ctx.resume().then(() => {
          if (ctx.state === 'running') {
            this.audioBlocked = false;
            if (this.ringing) this.playRingCycle();
          }
        });
      } else {
        this.audioBlocked = false;
      }
    } catch {
      // Ignore if AudioContext unavailable
    }
  }

  /** Starts looping a soft polyphonic chime ringtone + mobile vibration until stopped. */
  startRinging(onBlockedChange?: (blocked: boolean) => void): void {
    if (this.ringing) return;
    this.ringing = true;

    try {
      const ctx = this.ensureCtx();
      if (ctx.state === 'suspended') {
        void ctx.resume().catch(() => {});
      }
      this.audioBlocked = ctx.state !== 'running';
      onBlockedChange?.(this.audioBlocked);
    } catch {
      this.audioBlocked = true;
      onBlockedChange?.(true);
    }

    this.playRingCycle();
    this.ringTimer = window.setInterval(() => {
      if (!this.ringing) return;
      if (this.ctx && this.ctx.state === 'running' && this.audioBlocked) {
        this.audioBlocked = false;
        onBlockedChange?.(false);
      }
      this.playRingCycle();
    }, 2500);
  }

  /** Instantly (<5ms) silences ringtone and cancels mobile vibration. */
  stopRinging(): void {
    this.ringing = false;
    if (this.ringTimer !== null) {
      window.clearInterval(this.ringTimer);
      this.ringTimer = null;
    }
    for (const osc of this.activeOscillators) {
      try {
        osc.stop();
        osc.disconnect();
      } catch {
        // Already stopped
      }
    }
    this.activeOscillators.clear();
    if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
      try {
        navigator.vibrate(0);
      } catch {
        // Ignore
      }
    }
  }

  private playRingCycle(): void {
    // Gentle modern vibration pattern on supported mobile browsers (e.g. Galaxy S22 Ultra Chrome)
    if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
      try {
        navigator.vibrate([220, 130, 220]);
      } catch {
        // Ignore
      }
    }

    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return;

    // Warm, non-jarring modern marimba/chime phrase: E5 -> G#5 -> B5 -> E6 (two gentle pulses)
    const now = ctx.currentTime + 0.02;
    const notes: Array<{ freq: number; start: number; dur: number; peak: number }> = [
      { freq: 659.25, start: 0.0, dur: 0.34, peak: 0.14 },
      { freq: 830.61, start: 0.14, dur: 0.36, peak: 0.13 },
      { freq: 987.77, start: 0.28, dur: 0.42, peak: 0.12 },
      { freq: 1318.51, start: 0.44, dur: 0.65, peak: 0.11 },
      { freq: 987.77, start: 0.92, dur: 0.36, peak: 0.1 },
      { freq: 1318.51, start: 1.08, dur: 0.68, peak: 0.11 },
    ];

    for (const n of notes) {
      const osc = ctx.createOscillator();
      const harm = ctx.createOscillator();
      const gain = ctx.createGain();
      const harmGain = ctx.createGain();

      osc.type = 'sine';
      osc.frequency.setValueAtTime(n.freq, now + n.start);
      harm.type = 'triangle';
      harm.frequency.setValueAtTime(n.freq * 2, now + n.start);

      gain.gain.setValueAtTime(0.0001, now + n.start);
      gain.gain.exponentialRampToValueAtTime(n.peak, now + n.start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + n.start + n.dur);

      harmGain.gain.setValueAtTime(0.0001, now + n.start);
      harmGain.gain.exponentialRampToValueAtTime(n.peak * 0.16, now + n.start + 0.015);
      harmGain.gain.exponentialRampToValueAtTime(0.0001, now + n.start + n.dur * 0.6);

      osc.connect(gain);
      harm.connect(harmGain);
      gain.connect(ctx.destination);
      harmGain.connect(ctx.destination);

      this.activeOscillators.add(osc);
      this.activeOscillators.add(harm);
      osc.onended = () => this.activeOscillators.delete(osc);
      harm.onended = () => this.activeOscillators.delete(harm);

      osc.start(now + n.start);
      harm.start(now + n.start);
      osc.stop(now + n.start + n.dur + 0.04);
      harm.stop(now + n.start + n.dur + 0.04);
    }
  }

  /** Shows a native OS Browser Notification when permitted so background tabs still alert you. */
  notifyOs(title: string, body: string, tag?: string, onClick?: () => void): void {
    if (typeof window === 'undefined' || !('Notification' in window)) return;
    if (Notification.permission !== 'granted') return;
    try {
      const n = new Notification(title, {
        body,
        tag: tag || `rin-alarm-${Date.now()}`,
        requireInteraction: true,
        silent: false,
      });
      n.onclick = () => {
        window.focus();
        onClick?.();
        n.close();
      };
    } catch {
      // Some mobile WebViews restrict direct Notification construction
    }
  }

  getNotificationPermission(): NotificationPermission | 'unsupported' {
    if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported';
    return Notification.permission;
  }

  async requestNotificationPermission(): Promise<NotificationPermission | 'unsupported'> {
    if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported';
    if (Notification.permission === 'granted') return 'granted';
    try {
      return await Notification.requestPermission();
    } catch {
      return Notification.permission;
    }
  }
}
