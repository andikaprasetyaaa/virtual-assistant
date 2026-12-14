import { apiUrl } from './endpoints';
import type { AvatarEmotion, LipSyncFrame } from '../types/assistant';

/**
 * Bulletproof Natural Neural Audio Playback & 60 FPS Lip-Sync Engine.
 *
 * Fixes browser autoplay suspension by:
 * 1) Eagerly unlocking AudioContext on any user gesture (pointerdown/keydown/click)
 * 2) Explicitly awaiting `audioCtx.resume()` before playback
 * 3) Automatically falling back to HTMLAudioElement + natural vowel envelope if
 *    Web Audio decoding or AudioContext state is restricted
 * 4) Tracking queued audio so a 1-click "Aktifkan Suara" button can replay immediately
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
  private pendingReplay: { base64: string; mimeType: string } | null = null;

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

  /** Must be called synchronously inside user click / keydown / submit handlers. */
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

    // Play a 1-sample silent buffer to firmly unlock iOS/macOS Safari & Chrome audio
    try {
      const silent = ctx.createBuffer(1, 1, 22050);
      const src = ctx.createBufferSource();
      src.buffer = silent;
      src.connect(ctx.destination);
      src.start(0);
    } catch {
      // Ignore if already unlocked
    }

    // If audio was waiting for a user gesture, play it immediately
    if (this.pendingReplay && !this.playing) {
      const queued = this.pendingReplay;
      this.pendingReplay = null;
      void this.playBase64Audio(queued.base64, queued.mimeType);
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

  async playBase64Audio(base64Audio: string, mimeType = 'audio/mpeg'): Promise<void> {
    if (!base64Audio) return;
    this.stop();

    const bytes = this.base64ToBytes(base64Audio);

    // Path 1: Web Audio API (provides true 60 FPS FFT lip-sync!)
    try {
      const ctx = this.ensureContext();
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }
      if (ctx.state === 'running') {
        const decoded = await ctx.decodeAudioData(bytes.buffer.slice(0));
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

    // Path 2: Native HTMLAudioElement fallback (maximally compatible with MP3 streams)
    try {
      const blob = new Blob([bytes], { type: mimeType });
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
      this.pendingReplay = { base64: base64Audio, mimeType };
      this.onAutoplayBlocked?.(true);
      this.onError?.('Browser memblokir autoplay suara — klik tombol "Aktifkan Suara" untuk memutar.');
    }
  }

  /** Synthesizes and plays text directly via backend Haerin Neural Voice API. */
  async speakTextViaApi(
    text: string,
    emotion: AvatarEmotion = 'warm',
    voiceOverride?: string,
  ): Promise<void> {
    const cleaned = text.trim();
    if (!cleaned) return;
    this.unlock();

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
      if (!resp.ok) {
        this.onError?.(`Gagal memutar suara (${resp.status}). Coba lagi sebentar ya.`);
        return;
      }
      const mimeType = resp.headers.get('content-type') || 'audio/wav';
      const buf = await resp.arrayBuffer();
      const bytes = new Uint8Array(buf);
      let bin = '';
      const step = 0x8000;
      for (let i = 0; i < bytes.length; i += step) {
        bin += String.fromCharCode(...bytes.subarray(i, i + step));
      }
      await this.playBase64Audio(btoa(bin), mimeType);
    } catch (err) {
      console.warn('[AudioEngine] speakTextViaApi failed:', err);
      this.onError?.('Koneksi suara sedang terganggu — coba klik tombol Suara lagi.');
    }
  }

  /** Instant barge-in stop (<20ms). */
  stop(): void {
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

  /** Samples live audio energy & formant bands to drive 60 FPS anime VRM lip-sync. */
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

    // Synthetic smooth speech rhythm when HTMLAudio fallback is active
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

interface BrowserSpeechRecognition {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onerror: ((ev: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

export class VoiceInputController {
  private recognition: BrowserSpeechRecognition | null = null;
  private recorder: MediaRecorder | null = null;
  private pcmCtx: AudioContext | null = null;
  private pcmStream: MediaStream | null = null;
  private pcmProcessor: ScriptProcessorNode | null = null;
  private pcmChunks: Float32Array[] = [];
  private pcmOnComplete: ((pcmBase64: string, sampleRate: number) => void) | null = null;
  private pcmOnState: ((recording: boolean) => void) | null = null;
  private chunks: Blob[] = [];
  private active = false;

  get isRecording(): boolean {
    return this.active;
  }

  async start(opts: {
    language: string;
    preferNativePcm: boolean;
    preferServerStt: boolean;
    onInterimText: (text: string) => void;
    onFinalText: (text: string) => void;
    onAudioBlob: (base64: string, mimeType: string) => void;
    onPcmAudio: (pcmBase64: string, sampleRate: number) => void;
    onStateChange: (recording: boolean) => void;
  }): Promise<void> {
    if (this.active) return;

    // Path 1: TRUE Native Speech-to-Speech (raw 16kHz PCM16 straight to Gemini Live!)
    if (opts.preferNativePcm) {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 },
      });
      const Ctx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new Ctx();
      const source = ctx.createMediaStreamSource(stream);
      const processor = ctx.createScriptProcessor(4096, 1, 1);
      this.pcmChunks = [];
      processor.onaudioprocess = (ev) => {
        const input = ev.inputBuffer.getChannelData(0);
        this.pcmChunks.push(new Float32Array(input));
      };
      source.connect(processor);
      processor.connect(ctx.destination);

      this.pcmCtx = ctx;
      this.pcmStream = stream;
      this.pcmProcessor = processor;
      this.pcmOnComplete = opts.onPcmAudio;
      this.pcmOnState = opts.onStateChange;
      this.active = true;
      opts.onStateChange(true);
      opts.onInterimText('Mendengarkan suara Bahasa Indonesia kamu… Klik mic lagi untuk kirim.');
      return;
    }

    const win = window as unknown as {
      SpeechRecognition?: new () => BrowserSpeechRecognition;
      webkitSpeechRecognition?: new () => BrowserSpeechRecognition;
    };
    const SpeechRec = win.SpeechRecognition || win.webkitSpeechRecognition;

    if (!opts.preferServerStt && SpeechRec) {
      const rec = new SpeechRec();
      rec.lang = opts.language === 'id' ? 'id-ID' : 'en-US';
      rec.interimResults = true;
      rec.continuous = false;
      let latest = '';

      rec.onresult = (ev) => {
        let combined = '';
        let finalHit = false;
        for (let i = 0; i < ev.results.length; i++) {
          const item = ev.results[i];
          combined += item[0]?.transcript ?? '';
          if (item.isFinal) finalHit = true;
        }
        latest = combined.trim();
        opts.onInterimText(latest);
        if (finalHit && latest) {
          opts.onFinalText(latest);
          latest = '';
        }
      };
      rec.onerror = () => {
        this.active = false;
        opts.onStateChange(false);
      };
      rec.onend = () => {
        this.active = false;
        opts.onStateChange(false);
        if (latest) {
          opts.onFinalText(latest);
          latest = '';
        }
      };

      this.recognition = rec;
      this.active = true;
      opts.onStateChange(true);
      rec.start();
      return;
    }

    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
      ? 'audio/webm;codecs=opus'
      : 'audio/webm';
    const recorder = new MediaRecorder(stream, { mimeType });
    this.chunks = [];
    recorder.ondataavailable = (ev) => {
      if (ev.data.size > 0) this.chunks.push(ev.data);
    };
    recorder.onstop = async () => {
      stream.getTracks().forEach((t) => t.stop());
      this.active = false;
      opts.onStateChange(false);
      const blob = new Blob(this.chunks, { type: mimeType });
      if (blob.size < 400) return;
      const buf = await blob.arrayBuffer();
      const bytes = new Uint8Array(buf);
      let bin = '';
      const step = 0x8000;
      for (let i = 0; i < bytes.length; i += step) {
        bin += String.fromCharCode(...bytes.subarray(i, i + step));
      }
      opts.onAudioBlob(btoa(bin), mimeType.split(';')[0]);
    };

    this.recorder = recorder;
    this.active = true;
    opts.onStateChange(true);
    recorder.start();
  }

  stop(): void {
    if (this.pcmCtx && this.pcmProcessor) {
      const sourceRate = this.pcmCtx.sampleRate;
      const chunks = this.pcmChunks;
      const onComplete = this.pcmOnComplete;
      const onState = this.pcmOnState;

      try {
        this.pcmProcessor.disconnect();
        this.pcmStream?.getTracks().forEach((t) => t.stop());
        void this.pcmCtx.close();
      } catch {
        // ignore
      }
      this.pcmCtx = null;
      this.pcmStream = null;
      this.pcmProcessor = null;
      this.pcmChunks = [];
      this.pcmOnComplete = null;
      this.pcmOnState = null;
      this.active = false;
      onState?.(false);

      if (chunks.length > 0 && onComplete) {
        const pcm16 = downsampleTo16kPcm16(chunks, sourceRate);
        if (pcm16.byteLength > 1600) {
          const bytes = new Uint8Array(pcm16.buffer);
          let bin = '';
          const step = 0x8000;
          for (let i = 0; i < bytes.length; i += step) {
            bin += String.fromCharCode(...bytes.subarray(i, i + step));
          }
          onComplete(btoa(bin), 16000);
        }
      }
      return;
    }

    if (this.recognition) {
      try {
        this.recognition.stop();
      } catch {
        // ignore
      }
      this.recognition = null;
    }
    if (this.recorder && this.recorder.state !== 'inactive') {
      this.recorder.stop();
      this.recorder = null;
    }
    this.active = false;
  }
}

function downsampleTo16kPcm16(chunks: Float32Array[], inputSampleRate: number): Int16Array {
  const targetRate = 16000;
  let totalLen = 0;
  for (const c of chunks) totalLen += c.length;
  const merged = new Float32Array(totalLen);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.length;
  }

  const ratio = inputSampleRate / targetRate;
  const outLen = Math.max(1, Math.floor(merged.length / ratio));
  const out = new Int16Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const idx = Math.min(merged.length - 1, Math.floor(i * ratio));
    const s = Math.max(-1, Math.min(1, merged[idx]));
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return out;
}
