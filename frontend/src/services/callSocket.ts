import { wsUrl } from './endpoints';
import type {
  AvatarAnimation,
  AvatarCue,
  AvatarEmotion,
  CriticalAssessment,
} from '../types/assistant';
import type { TurnFrame } from '../types/workbench';

export interface AssistantReplyEvent extends TurnFrame {
  type: 'assistant_reply';
  session_id: string;
  display_text: string;
  spoken_text: string;
  emotion: AvatarEmotion;
  animation: AvatarAnimation;
  cues: AvatarCue[];
  critique?: CriticalAssessment | null;
  audio_base64?: string | null;
  audio_mime_type?: string | null;
  tts_provider?: string | null;
  created_ticket_ids: string[];
  scheduled_reminder_ids: string[];
  tool_trace: string[];
  engine_used: string;
}

export interface ProactiveNotificationEvent {
  type: 'proactive_notification';
  title: string;
  message: string;
  kind: string;
  emotion: AvatarEmotion;
  ticket_id?: string | null;
  reminder_id?: string | null;
}

export type ServerCallEvent =
  | {
      type: 'ready';
      session_id: string;
      assistant_name: string;
      tts_provider: string;
    }
  | { type: 'assistant_thinking'; emotion: AvatarEmotion; animation: AvatarAnimation }
  | AssistantReplyEvent
  | ProactiveNotificationEvent
  | { type: 'user_transcript'; text: string }
  | { type: 'transcription_empty'; message: string }
  | { type: 'interrupted' }
  | { type: 'pong' }
  | { type: 'error'; message: string };

export class CallSocketClient {
  private ws: WebSocket | null = null;
  private reconnectTimer: number | null = null;
  private pingTimer: number | null = null;
  private closedManually = false;

  constructor(
    private readonly sessionId: string,
    private readonly onEvent: (ev: ServerCallEvent) => void,
    private readonly onConnectionChange: (connected: boolean) => void,
  ) {}

  connect(): void {
    this.closedManually = false;
    const url = wsUrl(`/ws/call/${encodeURIComponent(this.sessionId)}`);

    try {
      this.ws = new WebSocket(url);
    } catch {
      this.scheduleReconnect();
      return;
    }

    this.ws.onopen = () => {
      this.onConnectionChange(true);
      this.startPing();
    };

    this.ws.onmessage = (ev) => {
      try {
        const parsed = JSON.parse(String(ev.data)) as ServerCallEvent;
        this.onEvent(parsed);
      } catch {
        // Ignore malformed frames
      }
    };

    this.ws.onclose = () => {
      this.onConnectionChange(false);
      this.stopPing();
      if (!this.closedManually) {
        this.scheduleReconnect();
      }
    };

    this.ws.onerror = () => {
      this.ws?.close();
    };
  }

  disconnect(): void {
    this.closedManually = true;
    this.stopPing();
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      // Its last events must not reach a page that has moved on to another connection.
      this.ws.onmessage = null;
      this.ws.onclose = null;
      this.ws.close();
      this.ws = null;
    }
    this.onConnectionChange(false);
  }

  get isOpen(): boolean {
    return this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  sendText(text: string, voiceEnabled: boolean, voiceOverride?: string): void {
    this.send({
      type: 'user_text',
      text,
      voice_enabled: voiceEnabled,
      voice_override: voiceOverride || null,
    });
  }

  sendAudioBase64(audioBase64: string, mimeType: string, voiceEnabled: boolean, voiceOverride?: string): void {
    this.send({
      type: 'user_audio',
      audio_base64: audioBase64,
      mime_type: mimeType,
      voice_enabled: voiceEnabled,
      voice_override: voiceOverride || null,
    });
  }

  sendPcmAudio(pcmBase64: string, sampleRate: number, voiceOverride?: string): void {
    this.send({
      type: 'user_pcm_audio',
      pcm_base64: pcmBase64,
      sample_rate: sampleRate,
      voice_override: voiceOverride || null,
    });
  }

  interrupt(): void {
    this.send({ type: 'interrupt' });
  }

  private send(payload: Record<string, unknown>): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
    }
  }

  private startPing(): void {
    this.stopPing();
    this.pingTimer = window.setInterval(() => {
      this.send({ type: 'ping' });
    }, 12000);
  }

  private stopPing(): void {
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer !== null) return;
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, 2200);
  }
}
