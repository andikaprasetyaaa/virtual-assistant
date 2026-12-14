import { wsUrl } from './endpoints';
import type { AvatarEmotion } from '../types/assistant';

export interface LiveVoiceCallCallbacks {
  onStatus: (status: string) => void;
  onReady: (model: string) => void;
  onAudioChunk: (pcmBase64: string, sampleRate: number) => void;
  onUserTranscript: (text: string) => void;
  onAssistantTranscript: (text: string, emotion: AvatarEmotion) => void;
  onInterrupted: () => void;
  onTurnComplete: (turn: { userText: string; assistantText: string; emotion: AvatarEmotion }) => void;
  onWorkspaceUpdated: () => void;
  onEnded: (reason?: string) => void;
}

const WORKLET_CODE = `
class Pcm16Downsampler extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buf = [];
  }
  process(inputs) {
    const input = inputs[0]?.[0];
    if (input && input.length > 0) {
      this.buf.push(new Float32Array(input));
      let total = 0;
      for (const c of this.buf) total += c.length;
      if (total >= 2048) {
        const merged = new Float32Array(total);
        let off = 0;
        for (const c of this.buf) { merged.set(c, off); off += c.length; }
        this.buf = [];
        this.port.postMessage(merged, [merged.buffer]);
      }
    }
    return true;
  }
}
registerProcessor('pcm16-downsampler', Pcm16Downsampler);
`;

function float32ToPcm16Base64(input: Float32Array, inputRate: number, targetRate = 16000): string {
  const ratio = inputRate / targetRate;
  const outLen = Math.max(1, Math.floor(input.length / ratio));
  const out = new Int16Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const idx = Math.min(input.length - 1, Math.floor(i * ratio));
    const s = Math.max(-1, Math.min(1, input[idx]));
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  const bytes = new Uint8Array(out.buffer);
  let bin = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    bin += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(bin);
}

/**
 * Full-Duplex Sub-Second Streaming Voice Call Client.
 *
 * Streams continuous 16 kHz PCM mic frames to Cloudflare Worker `/ws/live/:sessionId`
 * (backed by Gemini 4 Live / Gemini 3.1 Live) and receives gapless 24 kHz PCM chunks
 * back in ~0.2–0.5 seconds with automatic server-side VAD and barge-in interruption!
 */
export class LiveVoiceCallClient {
  private ws: WebSocket | null = null;
  private stream: MediaStream | null = null;
  private micCtx: AudioContext | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private scriptNode: ScriptProcessorNode | null = null;
  private muteGain: GainNode | null = null;
  private workletBlobUrl: string | null = null;
  private pingTimer: number | null = null;

  private active = false;
  private liveReady = false;
  private stoppedManually = false;

  get isActive(): boolean {
    return this.active;
  }

  get isReady(): boolean {
    return this.active && this.liveReady;
  }

  async start(sessionId: string, voice: string, cbs: LiveVoiceCallCallbacks): Promise<void> {
    if (this.active) return;
    this.stoppedManually = false;
    this.liveReady = false;
    this.active = true;
    cbs.onStatus('Menyambungkan panggilan suara live…');

    try {
      // 1) Acquire microphone with hardware echo cancellation for natural speakerphone barge-in
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1,
        },
      });
      if (this.stoppedManually) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      this.stream = stream;

      // 2) Open real-time WebSocket relay to Cloudflare Worker /ws/live/:sessionId
      const targetUrl = wsUrl(
        `/ws/live/${encodeURIComponent(sessionId)}?voice=${encodeURIComponent(voice || 'Leda')}`,
      );
      const ws = new WebSocket(targetUrl);
      this.ws = ws;

      await new Promise<void>((resolve, reject) => {
        const timeout = window.setTimeout(() => {
          reject(new Error('Live voice handshake timed out'));
        }, 9000);

        ws.onerror = () => {
          window.clearTimeout(timeout);
          reject(new Error('Live voice WebSocket error'));
        };

        ws.onclose = (ev) => {
          window.clearTimeout(timeout);
          if (!this.liveReady) {
            reject(new Error(ev.reason || 'Live voice closed before ready'));
            return;
          }
          const wasManual = this.stoppedManually;
          this.cleanup();
          if (!wasManual) {
            cbs.onEnded('Panggilan selesai.');
          }
        };

        ws.onmessage = (ev) => {
          let msg: Record<string, unknown>;
          try {
            msg = JSON.parse(String(ev.data)) as Record<string, unknown>;
          } catch {
            return;
          }

          if (msg.type === 'live_ready') {
            window.clearTimeout(timeout);
            this.liveReady = true;
            cbs.onReady(String(msg.model || 'gemini-4-live'));
            cbs.onStatus('Live · Langsung bicara aja');
            resolve();
            return;
          }

          if (msg.type === 'audio_chunk' && typeof msg.pcm_base64 === 'string') {
            cbs.onAudioChunk(msg.pcm_base64, Number(msg.sample_rate) || 24000);
            return;
          }

          if (msg.type === 'user_transcript_delta' && typeof msg.text === 'string') {
            cbs.onUserTranscript(msg.text);
            return;
          }

          if (msg.type === 'assistant_transcript_delta' && typeof msg.text === 'string') {
            cbs.onAssistantTranscript(msg.text, (msg.emotion as AvatarEmotion) || 'warm');
            return;
          }

          if (msg.type === 'interrupted') {
            cbs.onInterrupted();
            return;
          }

          if (msg.type === 'turn_complete') {
            cbs.onTurnComplete({
              userText: String(msg.user_text || ''),
              assistantText: String(msg.assistant_text || ''),
              emotion: (msg.emotion as AvatarEmotion) || 'warm',
            });
            return;
          }

          if (msg.type === 'workspace_updated') {
            cbs.onWorkspaceUpdated();
            return;
          }

          if (msg.type === 'error' && typeof msg.message === 'string') {
            cbs.onStatus(msg.message);
          }
        };
      });

      if (this.stoppedManually) {
        this.cleanup();
        return;
      }

      // 3) Start streaming continuous 16kHz PCM mic frames (~100ms chunks)
      await this.startMicStreaming(stream, ws);

      this.pingTimer = window.setInterval(() => {
        if (this.ws && this.ws.readyState === WebSocket.OPEN) {
          this.ws.send(JSON.stringify({ type: 'ping' }));
        }
      }, 22_000);
    } catch (err) {
      this.cleanup();
      throw err;
    }
  }

  private async startMicStreaming(stream: MediaStream, ws: WebSocket): Promise<void> {
    const Ctx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new Ctx();
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }
    this.micCtx = ctx;

    const source = ctx.createMediaStreamSource(stream);
    const mute = ctx.createGain();
    mute.gain.value = 0; // Zero speaker feedback!
    mute.connect(ctx.destination);
    this.muteGain = mute;

    const sendFloatChunk = (samples: Float32Array) => {
      if (!this.active || !this.liveReady || ws.readyState !== WebSocket.OPEN) return;
      const b64 = float32ToPcm16Base64(samples, ctx.sampleRate, 16000);
      ws.send(JSON.stringify({ type: 'audio_chunk', pcm_base64: b64, sample_rate: 16000 }));
    };

    if (ctx.audioWorklet) {
      try {
        const blob = new Blob([WORKLET_CODE], { type: 'application/javascript' });
        const url = URL.createObjectURL(blob);
        this.workletBlobUrl = url;
        await ctx.audioWorklet.addModule(url);
        const node = new AudioWorkletNode(ctx, 'pcm16-downsampler');
        node.port.onmessage = (ev) => {
          if (ev.data instanceof Float32Array) sendFloatChunk(ev.data);
        };
        source.connect(node);
        node.connect(mute);
        this.workletNode = node;
        return;
      } catch {
        // Fall through cleanly to ScriptProcessorNode if AudioWorklet is blocked by CSP/WebView
      }
    }

    const proc = ctx.createScriptProcessor(4096, 1, 1);
    proc.onaudioprocess = (ev) => {
      sendFloatChunk(new Float32Array(ev.inputBuffer.getChannelData(0)));
    };
    source.connect(proc);
    proc.connect(mute);
    this.scriptNode = proc;
  }

  sendText(text: string): boolean {
    if (!this.active || !this.liveReady || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return false;
    }
    this.ws.send(JSON.stringify({ type: 'text_turn', text }));
    return true;
  }

  stop(): void {
    this.stoppedManually = true;
    this.cleanup();
  }

  private cleanup(): void {
    this.active = false;
    this.liveReady = false;
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.workletNode) {
      try {
        this.workletNode.disconnect();
      } catch {
        // ignore
      }
      this.workletNode = null;
    }
    if (this.scriptNode) {
      try {
        this.scriptNode.disconnect();
      } catch {
        // ignore
      }
      this.scriptNode = null;
    }
    if (this.muteGain) {
      try {
        this.muteGain.disconnect();
      } catch {
        // ignore
      }
      this.muteGain = null;
    }
    if (this.workletBlobUrl) {
      URL.revokeObjectURL(this.workletBlobUrl);
      this.workletBlobUrl = null;
    }
    if (this.micCtx) {
      void this.micCtx.close().catch(() => {});
      this.micCtx = null;
    }
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
    if (this.ws) {
      try {
        this.ws.onclose = null;
        this.ws.onerror = null;
        this.ws.onmessage = null;
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
  }
}
