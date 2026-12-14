import { apiUrl } from './endpoints';
import type { AvatarEmotion, LipSyncFrame } from '../types/assistant';

/**
 * Bulletproof Natural Neural Audio Playback & 60 FPS Lip-Sync Engine.
 *
 * Uses a single persistently-unlocked Web Audio API `AudioContext` so async
 * cloud WAV replies play reliably on desktop Chrome, Galaxy S22 Ultra Chrome,
 * and iOS Safari without hitting mobile autoplay blocks or base64 overhead.
 */
export class NaturalAudioEngine {
  private audioCtx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private currentSource: AudioBufferSourceNode | null = null;
  private currentHtmlAudio: HTMLAudioElement | null = null;
  private currentBlobUrl: string | null = null;
  private freqData: Uint8Array<ArrayBuffer> | null = null;
  private timeData: Uint8Array<ArrayBuffer> | null = null;

  private playing = false;
  private htmlFallbackPlaying = false;
  private fallbackStartMs = 0;
  private smoothOpen = 0;
  private pendingReplay: { buffer: ArrayBuffer; mimeType: string } | null = null;
  private playbackSeq = 0;

  // Gapless streaming PCM16 queue for sub-second Gemini Live Voice Calls!
  private streamSources = new Set<AudioBufferSourceNode>();
  private streamNextTime = 0;

  private onSpeakingChange?: (speaking: boolean) => void;
  private onAutoplayBlocked?: (blocked: boolean) => void;
  private onError?: (message: string) => void;

  setCallbacks(cbs: {
    onSpeakingChange?: (speaking: boolean) => void;
    onAutoplayBlocked?: (blocked: boolean) => void;
    onError?: (message: string) => void;
  }): void {
    this.onSpeakingChange = cbs.onSpeakingChange;
    this.onAutoplayBlocked = cbs.onAutoplayBlocked;
    this.onError = cbs.onError;
  }

  get isPlaying(): boolean {
    return this.playing;
  }

  /** Must be called synchronously inside user click / tap / keydown handlers. */
  unlock(): void {
    const ctx = this.ensureContext();
    if (ctx.state === 'suspended') {
      void ctx.resume().then(() => {
        if (ctx.state === 'running') {
          this.onAutoplayBlocked?.(false);
        }
      });
    } else {
      this.onAutoplayBlocked?.(false);
    }

    // Play a 1-sample silent buffer to permanently unlock iOS/Android/macOS audio
    try {
      const silent = ctx.createBuffer(1, 1, 22050);
      const src = ctx.createBufferSource();
      src.buffer = silent;
      src.connect(ctx.destination);
      src.start(0);
    } catch {
      // Already unlocked
    }

    if (this.pendingReplay && !this.playing) {
      const queued = this.pendingReplay;
      this.pendingReplay = null;
      void this.playAudioArrayBuffer(queued.buffer, queued.mimeType);
    }
  }

  private ensureContext(): AudioContext {
    if (!this.audioCtx) {
      const Ctx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.audioCtx = new Ctx();
      this.analyser = this.audioCtx.createAnalyser();
      this.analyser.fftSize = 512;
      this.analyser.smoothingTimeConstant = 0.62;
      this.analyser.connect(this.audioCtx.destination);
      this.freqData = new Uint8Array(this.analyser.frequencyBinCount);
      this.timeData = new Uint8Array(this.analyser.fftSize);
    }
    return this.audioCtx;
  }

  async playAudioArrayBuffer(buffer: ArrayBuffer, mimeType = 'audio/wav'): Promise<void> {
    if (!buffer || buffer.byteLength < 64) return;
    this.stop();
    const mySeq = ++this.playbackSeq;

    // Path 1: Direct Web Audio API decode (60 FPS FFT lip-sync + mobile autoplay safe once unlocked!)
    try {
      const ctx = this.ensureContext();
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }
      if (mySeq !== this.playbackSeq) return;
      if (ctx.state === 'running') {
        const decoded = await ctx.decodeAudioData(buffer.slice(0));
        if (mySeq !== this.playbackSeq) return;

        const source = ctx.createBufferSource();
        source.buffer = decoded;
        if (this.analyser) {
          source.connect(this.analyser);
        } else {
          source.connect(ctx.destination);
        }

        this.currentSource = source;
        this.playing = true;
        this.htmlFallbackPlaying = false;
        this.onAutoplayBlocked?.(false);
        this.onSpeakingChange?.(true);

        await new Promise<void>((resolve) => {
          source.onended = () => {
            if (this.currentSource === source) {
              this.currentSource = null;
              this.playing = false;
              this.onSpeakingChange?.(false);
            }
            resolve();
          };
          source.start(0);
        });
        return;
      }
    } catch (webAudioErr) {
      console.warn('[AudioEngine] WebAudio path failed, switching to HTMLAudio fallback:', webAudioErr);
    }

    if (mySeq !== this.playbackSeq) return;

    // Path 2: Native HTMLAudioElement fallback
    try {
      const blob = new Blob([buffer], { type: mimeType });
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      audio.volume = 1.0;

      this.currentHtmlAudio = audio;
      this.currentBlobUrl = url;
      this.playing = true;
      this.htmlFallbackPlaying = true;
      this.fallbackStartMs = performance.now();
      this.onSpeakingChange?.(true);

      await new Promise<void>((resolve, reject) => {
        audio.onended = () => {
          this.cleanupHtmlAudio();
          resolve();
        };
        audio.onerror = () => {
          this.cleanupHtmlAudio();
          reject(new Error('HTMLAudio playback failed'));
        };
        audio.play().catch((err) => {
          this.cleanupHtmlAudio();
          reject(err);
        });
      });
      this.onAutoplayBlocked?.(false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn('[AudioEngine] Playback blocked or failed:', msg);
      this.pendingReplay = { buffer: buffer.slice(0), mimeType };
      this.onAutoplayBlocked?.(true);
      this.onError?.('Browser menahan suara — ketuk "Aktifkan Suara" sekali untuk memutar.');
    }
  }

  async playBase64Audio(base64Audio: string, mimeType = 'audio/wav'): Promise<void> {
    if (!base64Audio) return;
    const bytes = this.base64ToBytes(base64Audio);
    await this.playAudioArrayBuffer(bytes.buffer.slice(0), mimeType);
  }

  /** Synthesizes and plays text directly via backend Haerin Neural Voice API. */
  async speakTextViaApi(
    text: string,
    emotion: AvatarEmotion = 'warm',
    voiceOverride?: string,
  ): Promise<void> {
    const cleaned = text.trim();
    if (!cleaned) return;
    const mySeq = ++this.playbackSeq;

    try {
      const resp = await fetch(apiUrl('/api/v1/voice/synthesize'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: cleaned,
          emotion,
          voice_override: voiceOverride || null,
        }),
      });
      if (mySeq !== this.playbackSeq) return; // Interrupted while synthesizing
      if (!resp.ok) {
        this.onError?.(`Gagal memutar suara (${resp.status}). Coba lagi sebentar ya.`);
        return;
      }
      const mimeType = resp.headers.get('content-type') || 'audio/wav';
      const buf = await resp.arrayBuffer();
      if (mySeq !== this.playbackSeq) return;
      await this.playAudioArrayBuffer(buf, mimeType);
    } catch (err) {
      if (mySeq !== this.playbackSeq) return;
      console.warn('[AudioEngine] speakTextViaApi failed:', err);
      this.onError?.('Koneksi suara sedang terganggu — coba lagi sebentar ya.');
    }
  }

  /**
   * Gapless real-time 24kHz Int16 PCM streaming playback for sub-second Gemini Live Voice Calls.
   * Feeds directly into `this.analyser` so 60 FPS Live2D lip-sync & arm gestures start immediately!
   */
  enqueuePcm16Chunk(pcmBase64: string, sampleRate = 24000): void {
    if (!pcmBase64) return;
    try {
      const ctx = this.ensureContext();
      if (ctx.state === 'suspended') {
        void ctx.resume();
      }
      const bytes = this.base64ToBytes(pcmBase64);
      const sampleCount = Math.floor(bytes.byteLength / 2);
      if (sampleCount <= 0) return;

      const view = new DataView(bytes.buffer, bytes.byteOffset, sampleCount * 2);
      const floatSamples = new Float32Array(sampleCount);
      for (let i = 0; i < sampleCount; i++) {
        floatSamples[i] = view.getInt16(i * 2, true) / 32768;
      }

      const audioBuf = ctx.createBuffer(1, sampleCount, sampleRate);
      audioBuf.copyToChannel(floatSamples, 0);

      const src = ctx.createBufferSource();
      src.buffer = audioBuf;
      if (this.analyser) {
        src.connect(this.analyser);
      } else {
        src.connect(ctx.destination);
      }

      const now = ctx.currentTime;
      const startAt = Math.max(now + 0.012, this.streamNextTime);
      this.streamNextTime = startAt + audioBuf.duration;

      this.streamSources.add(src);
      if (!this.playing) {
        this.playing = true;
        this.htmlFallbackPlaying = false;
        this.onAutoplayBlocked?.(false);
        this.onSpeakingChange?.(true);
      }

      src.onended = () => {
        this.streamSources.delete(src);
        if (this.streamSources.size === 0 && !this.currentSource && !this.currentHtmlAudio) {
          this.streamNextTime = 0;
          if (this.playing) {
            this.playing = false;
            this.onSpeakingChange?.(false);
          }
        }
      };

      src.start(startAt);
    } catch (err) {
      console.warn('[AudioEngine] enqueuePcm16Chunk failed:', err);
    }
  }

  /** Instant (<15ms) interruption of streaming PCM playback during Live barge-in. */
  clearStreamQueue(): void {
    for (const src of this.streamSources) {
      try {
        src.onended = null;
        src.stop();
        src.disconnect();
      } catch {
        // ignore
      }
    }
    this.streamSources.clear();
    this.streamNextTime = 0;
    if (!this.currentSource && !this.currentHtmlAudio && this.playing) {
      this.playing = false;
      this.onSpeakingChange?.(false);
    }
  }

  /** Instant barge-in stop (<20ms). */
  stop(): void {
    this.playbackSeq += 1;
    this.clearStreamQueue();
    if (this.currentSource) {
      try {
        this.currentSource.onended = null;
        this.currentSource.stop();
        this.currentSource.disconnect();
      } catch {
        // Already stopped
      }
      this.currentSource = null;
    }
    this.cleanupHtmlAudio();
    if (this.playing) {
      this.playing = false;
      this.onSpeakingChange?.(false);
    }
  }

  private cleanupHtmlAudio(): void {
    if (this.currentHtmlAudio) {
      try {
        this.currentHtmlAudio.pause();
        this.currentHtmlAudio.src = '';
      } catch {
        // ignore
      }
      this.currentHtmlAudio = null;
    }
    if (this.currentBlobUrl) {
      URL.revokeObjectURL(this.currentBlobUrl);
      this.currentBlobUrl = null;
    }
    if (this.htmlFallbackPlaying) {
      this.htmlFallbackPlaying = false;
      this.playing = false;
      this.onSpeakingChange?.(false);
    }
  }

  private base64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }

  /** Samples live audio energy & formant bands to drive 60 FPS Live2D lip-sync. */
  sampleLipSync(): LipSyncFrame {
    if (!this.playing) {
      this.smoothOpen *= 0.8;
      return {
        openness: this.smoothOpen,
        aa: this.smoothOpen * 0.5,
        ih: 0,
        ou: 0,
        ee: 0,
        oh: 0,
        isSpeaking: false,
      };
    }

    if (this.htmlFallbackPlaying || !this.analyser || !this.timeData || !this.freqData) {
      const t = (performance.now() - this.fallbackStartMs) / 1000;
      const syll = Math.max(0, Math.sin(t * 11.5) * 0.55 + Math.sin(t * 17.3) * 0.35 + 0.25);
      const open = Math.min(0.85, syll * 0.85);
      return {
        openness: open,
        aa: open * 0.72,
        oh: open * (0.35 + 0.25 * Math.sin(t * 5.2)),
        ou: open * 0.2,
        ih: open * (0.25 + 0.25 * Math.cos(t * 7.1)),
        ee: open * 0.22,
        isSpeaking: true,
      };
    }

    this.analyser.getByteTimeDomainData(this.timeData);
    this.analyser.getByteFrequencyData(this.freqData);

    let sumSq = 0;
    for (let i = 0; i < this.timeData.length; i++) {
      const normalized = (this.timeData[i] - 128) / 128;
      sumSq += normalized * normalized;
    }
    const rms = Math.sqrt(sumSq / this.timeData.length);
    const targetOpen = Math.min(1, Math.max(0, (rms - 0.014) * 5.8));
    this.smoothOpen = this.smoothOpen * 0.48 + targetOpen * 0.52;

    const bandAvg = (start: number, end: number) => {
      let s = 0;
      const hi = Math.min(end, this.freqData!.length);
      for (let i = start; i < hi; i++) s += this.freqData![i];
      return s / Math.max(1, hi - start) / 255;
    };

    const low = bandAvg(2, 12);
    const mid = bandAvg(12, 34);
    const high = bandAvg(34, 80);
    const open = this.smoothOpen;

    return {
      openness: open,
      aa: Math.min(1, open * (0.62 + mid * 0.9)),
      oh: Math.min(1, open * low * 1.1),
      ou: Math.min(1, open * low * 0.75),
      ih: Math.min(1, open * high * 1.05),
      ee: Math.min(1, open * (mid * 0.4 + high * 0.7)),
      isSpeaking: true,
    };
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    bin += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(bin);
}

function pickRecorderMimeType(): string {
  if (typeof MediaRecorder === 'undefined') return '';
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
  ];
  for (const c of candidates) {
    if (MediaRecorder.isTypeSupported(c)) return c;
  }
  return '';
}

/**
 * Hands-Free Voice Call Input Controller with Live Silence Detection (VAD).
 *
 * - Keeps the microphone stream active across turns so Rin automatically
 *   hears when you start speaking and auto-sends ~1.25s after you pause!
 * - Zero deprecated ScriptProcessorNode; works cleanly on Galaxy S22 Ultra
 *   Chrome, iOS Safari, and Desktop Chrome/Edge/Firefox.
 */
export class VoiceInputController {
  private stream: MediaStream | null = null;
  private vadCtx: AudioContext | null = null;
  private vadAnalyser: AnalyserNode | null = null;
  private vadTimer: number | null = null;
  private recorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];

  private active = false;
  private speechDetected = false;
  private discardCurrent = false;
  private idleRefresh = false;

  get isRecording(): boolean {
    return this.active;
  }

  get hasSpoken(): boolean {
    return this.speechDetected;
  }

  private async ensureMicStream(): Promise<MediaStream> {
    if (this.stream && this.stream.getTracks().some((t) => t.readyState === 'live')) {
      return this.stream;
    }
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        channelCount: 1,
      },
    });
    this.stream = stream;
    return stream;
  }

  /**
   * Starts listening for ONE natural spoken utterance with automatic end-of-speech
   * silence detection (VAD). Resolves immediately once mic capture begins.
   */
  async startUtterance(opts: {
    onInterimText: (text: string) => void;
    onAudioCaptured: (base64: string, mimeType: string) => void;
    onStateChange: (recording: boolean) => void;
  }): Promise<void> {
    if (this.active) return;

    const stream = await this.ensureMicStream();
    const Ctx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;

    if (!this.vadCtx || this.vadCtx.state === 'closed') {
      this.vadCtx = new Ctx();
      const source = this.vadCtx.createMediaStreamSource(stream);
      this.vadAnalyser = this.vadCtx.createAnalyser();
      this.vadAnalyser.fftSize = 1024;
      this.vadAnalyser.smoothingTimeConstant = 0.5;
      source.connect(this.vadAnalyser);
    }
    if (this.vadCtx.state === 'suspended') {
      await this.vadCtx.resume();
    }

    const mimeType = pickRecorderMimeType();
    const recorder = mimeType
      ? new MediaRecorder(stream, { mimeType })
      : new MediaRecorder(stream);

    this.chunks = [];
    this.speechDetected = false;
    this.discardCurrent = false;
    this.idleRefresh = false;
    this.recorder = recorder;
    this.active = true;

    const actualMime = (recorder.mimeType || mimeType || 'audio/webm').split(';')[0];

    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) {
        this.chunks.push(ev.data);
      }
    };

    recorder.onstop = async () => {
      this.stopVadLoop();
      const shouldDiscard = this.discardCurrent;
      const shouldRefresh = this.idleRefresh;
      const hadSpeech = this.speechDetected;
      const captured = this.chunks;
      this.chunks = [];
      this.recorder = null;
      this.active = false;

      if (shouldRefresh && !shouldDiscard) {
        this.idleRefresh = false;
        void this.startUtterance(opts);
        return;
      }

      opts.onStateChange(false);
      if (shouldDiscard || !hadSpeech || captured.length === 0) return;

      const blob = new Blob(captured, { type: actualMime });
      if (blob.size < 900) return;
      const buf = await blob.arrayBuffer();
      opts.onAudioCaptured(bytesToBase64(new Uint8Array(buf)), actualMime);
    };

    opts.onStateChange(true);
    opts.onInterimText('Mendengarkan… langsung bicara aja');
    recorder.start(250);

    // Real-time RMS Voice Activity Detector (auto-sends ~1.25s after user finishes speaking!)
    const timeBuf = new Float32Array(this.vadAnalyser!.fftSize);
    const startedAt = performance.now();
    let speechFrames = 0;
    let speechStartedAt = 0;
    let lastVoiceAt = 0;

    this.stopVadLoop();
    this.vadTimer = window.setInterval(() => {
      if (!this.active || !this.vadAnalyser || !this.recorder || this.recorder.state !== 'recording') {
        return;
      }
      this.vadAnalyser.getFloatTimeDomainData(timeBuf);
      let sumSq = 0;
      for (let i = 0; i < timeBuf.length; i++) {
        sumSq += timeBuf[i] * timeBuf[i];
      }
      const rms = Math.sqrt(sumSq / timeBuf.length);
      const now = performance.now();

      // Adaptive speech detection threshold (catches soft conversational speech cleanly)
      if (rms > 0.015) {
        speechFrames += 1;
        lastVoiceAt = now;
        if (!this.speechDetected && speechFrames >= 3) {
          this.speechDetected = true;
          speechStartedAt = now;
          opts.onInterimText('Mendengarkan suaramu…');
        }
      } else if (!this.speechDetected && speechFrames > 0) {
        speechFrames = Math.max(0, speechFrames - 1);
      }

      if (this.speechDetected) {
        const spokeMs = now - speechStartedAt;
        const silentMs = now - lastVoiceAt;
        // Auto-send smoothly after 1.25s natural pause (or 18s max turn length)
        if ((spokeMs >= 320 && silentMs >= 1250) || spokeMs >= 18_000) {
          opts.onInterimText('Memahami suaramu…');
          this.finishUtterance();
        }
      } else if (now - startedAt > 45_000) {
        // Silently rotate MediaRecorder buffer after 45s of silence so memory stays tiny while keeping call open
        this.idleRefresh = true;
        this.finishUtterance();
      }
    }, 65);
  }

  /** Stops the current utterance and triggers onAudioCaptured (if speech was heard). */
  finishUtterance(): void {
    this.stopVadLoop();
    if (this.recorder && this.recorder.state === 'recording') {
      try {
        this.recorder.stop();
      } catch {
        // ignore
      }
    }
  }

  /** Cancels the current utterance without sending and fully releases the microphone. */
  shutdown(): void {
    this.discardCurrent = true;
    this.stopVadLoop();
    if (this.recorder && this.recorder.state !== 'inactive') {
      try {
        this.recorder.stop();
      } catch {
        // ignore
      }
    }
    this.recorder = null;
    this.active = false;
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
    if (this.vadCtx) {
      void this.vadCtx.close().catch(() => {});
      this.vadCtx = null;
      this.vadAnalyser = null;
    }
  }

  private stopVadLoop(): void {
    if (this.vadTimer !== null) {
      window.clearInterval(this.vadTimer);
      this.vadTimer = null;
    }
  }
}
