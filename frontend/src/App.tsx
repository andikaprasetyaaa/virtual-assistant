import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  getStyleMode,
  isAvatarStyleId,
  type AvatarEngineController,
  type AvatarStyleId,
  type AvatarStyleMeta,
  type StudioLightMode,
} from './avatar/types';
import { AvatarStage } from './components/AvatarStage';
import { CallControls } from './components/CallControls';
import { CockpitDrawer } from './components/CockpitDrawer';
import { ProactiveToastStack } from './components/ProactiveToastStack';
import { SettingsModal } from './components/SettingsModal';
import { apiClient } from './services/apiClient';
import { NaturalAudioEngine, VoiceInputController } from './services/audioEngine';
import { CallSocketClient, type ServerCallEvent } from './services/callSocket';
import { LiveVoiceCallClient } from './services/liveVoiceCall';
import type {
  AvatarAnimation,
  AvatarEmotion,
  CameraPreset,
  ChatMessage,
  ConnectorInfo,
  HealthStatus,
  KnowledgeDoc,
  MemoryItem,
  ProactiveAlert,
  Reminder,
  SkillInfo,
  Ticket,
  TicketAuditResponse,
  VoiceOption,
} from './types/assistant';

const LIGHT_CYCLE: StudioLightMode[] = ['studio', 'daylight', 'sunset'];
const EMOTION_CYCLE: AvatarEmotion[] = [
  'warm',
  'happy',
  'proud',
  'thinking',
  'skeptical',
  'concerned',
  'surprised',
  'neutral',
];

export const App: React.FC = () => {
  const sessionId = useMemo(() => {
    const existing = window.localStorage.getItem('rin_session_id');
    if (existing) return existing;
    const fresh = `call-${Math.random().toString(36).slice(2, 10)}`;
    window.localStorage.setItem('rin_session_id', fresh);
    return fresh;
  }, []);

  const audioEngine = useMemo(() => new NaturalAudioEngine(), []);
  const voiceInput = useMemo(() => new VoiceInputController(), []);
  const liveCall = useMemo(() => new LiveVoiceCallClient(), []);
  const sceneRef = useRef<AvatarEngineController | null>(null);
  const socketRef = useRef<CallSocketClient | null>(null);

  const urlParams = useMemo(() => new URLSearchParams(window.location.search), []);
  const initialStyle = useMemo<AvatarStyleId>(() => {
    const s = urlParams.get('style');
    if (isAvatarStyleId(s)) {
      return s;
    }
    const mode = urlParams.get('mode');
    if (mode === '2d') return 'haerin_star';
    return 'vrm_noir';
  }, [urlParams]);
  const initialCam = useMemo<CameraPreset>(() => {
    const c = urlParams.get('cam');
    if (c === 'portrait' || c === 'closeup' || c === 'orbit') return c;
    return 'portrait';
  }, [urlParams]);
  const initialLight = useMemo<StudioLightMode>(() => {
    const l = urlParams.get('light');
    if (l === 'studio' || l === 'daylight' || l === 'sunset') return l;
    return 'studio';
  }, [urlParams]);

  const [isConnected, setIsConnected] = useState(false);
  const [isThinking, setIsThinking] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [voiceCallActive, setVoiceCallActive] = useState(false);
  const voiceCallActiveRef = useRef(false);
  const isThinkingRef = useRef(false);
  const resumeListenTimerRef = useRef<number | null>(null);
  const beginListeningTurnRef = useRef<() => void>(() => {});
  const [voiceEnabled, setVoiceEnabled] = useState(true);
  const voiceEnabledRef = useRef(true);
  voiceEnabledRef.current = voiceEnabled;
  const [drawerOpen, setDrawerOpen] = useState(() => urlParams.get('drawer') === '1');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [cameraPreset, setCameraPreset] = useState<CameraPreset>(initialCam);
  const [activeStyleId, setActiveStyleId] = useState<AvatarStyleId>(initialStyle);
  const [pendingCustomFile, setPendingCustomFile] = useState<{ file: File; seq: number } | null>(null);
  const [lightMode, setLightMode] = useState<StudioLightMode>(initialLight);
  const [zenMode, setZenMode] = useState(() => urlParams.get('zen') === '1');

  const [emotion, setEmotion] = useState<AvatarEmotion>('warm');
  const [animationSignal, setAnimationSignal] = useState<{
    anim: AvatarAnimation;
    seq: number;
  }>({ anim: 'idle', seq: 0 });
  const [subtitle, setSubtitle] = useState('');
  const [interimSpeech, setInterimSpeech] = useState('');

  const [health, setHealth] = useState<HealthStatus | null>(null);
  const [voices, setVoices] = useState<VoiceOption[]>([]);
  const [selectedVoice, setSelectedVoice] = useState('Leda');

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [reminders, setReminders] = useState<Reminder[]>([]);
  const [memories, setMemories] = useState<MemoryItem[]>([]);
  const [docs, setDocs] = useState<KnowledgeDoc[]>([]);
  const [skills, setSkills] = useState<SkillInfo[]>([]);
  const [connectors, setConnectors] = useState<ConnectorInfo[]>([]);
  const [alerts, setAlerts] = useState<ProactiveAlert[]>(() => {
    if (urlParams.get('demo_ui') === 'notif') {
      return [
        {
          id: 'demo-alert-1',
          title: 'Deadline & Breakdown Check',
          message: 'Tugas API auth kamu sisa 2 jam lagi — mau aku pecah jadi 3 langkah fokus sekarang?',
          kind: 'breakdown_nudge',
          emotion: 'concerned',
          ticket_id: 'demo-ticket',
          reminder_id: 'demo-rem',
        },
      ];
    }
    return [];
  });

  const sampleLipSync = useCallback(() => audioEngine.sampleLipSync(), [audioEngine]);

  useEffect(() => {
    const unlockOnce = () => audioEngine.unlock();
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'h' || e.key === 'H') {
        setZenMode((v) => !v);
      } else if (e.key === 'Escape') {
        setZenMode(false);
      }
    };
    window.addEventListener('pointerdown', unlockOnce, { passive: true });
    window.addEventListener('keydown', unlockOnce, { passive: true });
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', unlockOnce);
      window.removeEventListener('keydown', unlockOnce);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [audioEngine]);

  const refreshWorkspace = useCallback(async () => {
    try {
      const [h, t, r, m, k, s, v] = await Promise.all([
        apiClient.getHealth(),
        apiClient.listTickets(),
        apiClient.listReminders(),
        apiClient.listMemories(),
        apiClient.listKnowledge(),
        apiClient.listSkills(),
        apiClient.listVoices(),
      ]);
      setHealth(h);
      setTickets(t);
      setReminders(r);
      setMemories(m);
      setDocs(k);
      setSkills(s.skills);
      setConnectors(s.connectors);
      setVoices(v.curated_voices);
      setSelectedVoice((prev) =>
        v.curated_voices.some((opt) => opt.id === prev) ? prev : v.default_voice,
      );
    } catch {
      // Backend might still be booting
    }
  }, []);

  useEffect(() => {
    const tg = (
      window as unknown as {
        Telegram?: { WebApp?: { initData?: string; ready: () => void; expand: () => void } };
      }
    ).Telegram?.WebApp;
    if (tg && tg.initData) {
      tg.ready();
      tg.expand();
      setDrawerOpen(false);
    }
  }, []);

  useEffect(() => {
    isThinkingRef.current = isThinking;
  }, [isThinking]);

  const scheduleResumeListening = useCallback((delayMs = 420) => {
    if (resumeListenTimerRef.current !== null) {
      window.clearTimeout(resumeListenTimerRef.current);
      resumeListenTimerRef.current = null;
    }
    if (!voiceCallActiveRef.current) return;
    resumeListenTimerRef.current = window.setTimeout(() => {
      resumeListenTimerRef.current = null;
      if (voiceCallActiveRef.current && !audioEngine.isPlaying && !isThinkingRef.current) {
        beginListeningTurnRef.current();
      }
    }, delayMs);
  }, [audioEngine]);

  useEffect(() => {
    let wasSpeaking = false;
    audioEngine.setCallbacks({
      onSpeakingChange: (speaking) => {
        setIsSpeaking(speaking);
        if (wasSpeaking && !speaking && voiceCallActiveRef.current) {
          scheduleResumeListening(420);
        }
        wasSpeaking = speaking;
      },
      onAutoplayBlocked: setAutoplayBlocked,
      onError: (msg) => setSubtitle(msg),
    });
    void refreshWorkspace();
    void apiClient
      .getChatHistory(sessionId)
      .then((hist) => {
        if (hist.length > 0) {
          setMessages(
            hist.map((m) => ({
              id: m.id,
              role: m.role,
              content: m.content,
              emotion: m.emotion as AvatarEmotion,
              animation: m.animation as AvatarAnimation,
              created_at: m.created_at,
            })),
          );
        }
      })
      .catch(() => {});
    return () => {
      if (resumeListenTimerRef.current !== null) {
        window.clearTimeout(resumeListenTimerRef.current);
      }
      liveCall.stop();
      voiceInput.shutdown();
    };
  }, [audioEngine, liveCall, refreshWorkspace, scheduleResumeListening, sessionId, voiceInput]);

  const handleServerEvent = useCallback(
    (ev: ServerCallEvent) => {
      if (ev.type === 'assistant_thinking') {
        setIsThinking(true);
        setEmotion('thinking');
        setAnimationSignal((s) => ({ anim: 'tilt', seq: s.seq + 1 }));
        return;
      }

      if (ev.type === 'user_transcript') {
        setInterimSpeech('');
        setMessages((prev) => [
          ...prev,
          {
            id: `u-${Date.now()}`,
            role: 'user',
            content: ev.text,
            created_at: new Date().toISOString(),
          },
        ]);
        return;
      }

      if (ev.type === 'assistant_reply') {
        setIsThinking(false);
        setEmotion(ev.emotion);
        setAnimationSignal((s) => ({ anim: ev.animation, seq: s.seq + 1 }));
        setSubtitle(ev.display_text);
        setMessages((prev) => [
          ...prev,
          {
            id: `a-${Date.now()}`,
            role: 'assistant',
            content: ev.display_text,
            emotion: ev.emotion,
            animation: ev.animation,
            critique: ev.critique,
            tool_trace: ev.tool_trace,
            engine_used: ev.engine_used,
            created_at: new Date().toISOString(),
          },
        ]);

        const speakLine = (ev.spoken_text || ev.display_text || '').trim();
        if (voiceEnabled && ev.audio_base64) {
          void audioEngine.playBase64Audio(
            ev.audio_base64,
            ev.audio_mime_type || 'audio/wav',
          );
        } else if (voiceEnabled && speakLine) {
          void audioEngine.speakTextViaApi(speakLine, ev.emotion || 'warm', selectedVoice);
        } else if (voiceCallActiveRef.current) {
          scheduleResumeListening(480);
        }
        void refreshWorkspace();
        return;
      }

      if (ev.type === 'proactive_notification') {
        setEmotion(ev.emotion || 'concerned');
        setAnimationSignal((s) => ({ anim: 'lean_in', seq: s.seq + 1 }));
        setSubtitle(`${ev.title}: ${ev.message}`);
        if (voiceEnabled) {
          void audioEngine.speakTextViaApi(ev.message, ev.emotion || 'warm', selectedVoice);
        }
        const alertId = `alert-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        setAlerts((prev) => [
          {
            id: alertId,
            title: ev.title,
            message: ev.message,
            kind: ev.kind,
            emotion: ev.emotion,
            ticket_id: ev.ticket_id,
            reminder_id: ev.reminder_id,
          },
          ...prev.slice(0, 3),
        ]);
        setMessages((prev) => [
          ...prev,
          {
            id: alertId,
            role: 'proactive',
            content: `${ev.title}\n${ev.message}`,
            emotion: ev.emotion,
            created_at: new Date().toISOString(),
          },
        ]);
        void refreshWorkspace();
        return;
      }

      if (ev.type === 'interrupted') {
        setIsThinking(false);
        audioEngine.stop();
        return;
      }

      if (ev.type === 'error' || ev.type === 'transcription_empty') {
        setIsThinking(false);
        setSubtitle(ev.message);
        if (voiceCallActiveRef.current) {
          scheduleResumeListening(650);
        }
      }
    },
    [audioEngine, refreshWorkspace, scheduleResumeListening, selectedVoice, voiceEnabled],
  );

  const handleServerEventRef = useRef(handleServerEvent);
  handleServerEventRef.current = handleServerEvent;

  useEffect(() => {
    const client = new CallSocketClient(
      sessionId,
      (ev) => handleServerEventRef.current(ev),
      setIsConnected,
    );
    socketRef.current = client;
    client.connect();
    return () => {
      client.disconnect();
      socketRef.current = null;
    };
  }, [sessionId]);

  const sendText = useCallback(
    (text: string) => {
      audioEngine.unlock();
      audioEngine.stop();
      setMessages((prev) => [
        ...prev,
        {
          id: `u-${Date.now()}`,
          role: 'user',
          content: text,
          created_at: new Date().toISOString(),
        },
      ]);
      if (liveCall.isReady) {
        liveCall.sendText(text);
        return;
      }
      if (socketRef.current?.isOpen) {
        socketRef.current.sendText(text, voiceEnabled, selectedVoice);
        return;
      }
      // Graceful REST fallback if WebSocket is reconnecting (e.g., mobile wake from sleep)
      setIsThinking(true);
      setEmotion('thinking');
      setAnimationSignal((s) => ({ anim: 'tilt', seq: s.seq + 1 }));
      void apiClient
        .chat({
          session_id: sessionId,
          message: text,
          voice_enabled: false,
          voice_override: selectedVoice,
        })
        .then((res) => {
          handleServerEventRef.current({
            type: 'assistant_reply',
            session_id: res.session_id,
            display_text: res.display_text,
            spoken_text: res.spoken_text,
            emotion: (res.emotion || 'warm') as AvatarEmotion,
            animation: (res.animation || 'nod') as AvatarAnimation,
            cues: [],
            critique: res.critique,
            audio_base64: res.audio_base64,
            audio_mime_type: res.audio_mime_type,
            tts_provider: res.tts_provider,
            created_ticket_ids: res.created_ticket_ids ?? [],
            scheduled_reminder_ids: res.scheduled_reminder_ids ?? [],
            tool_trace: res.tool_trace ?? [],
            engine_used: res.engine_used,
          });
        })
        .catch(() => {
          setIsThinking(false);
          setSubtitle('Koneksi ke Rin sedang tersendat — coba kirim ulang ya.');
          if (voiceCallActiveRef.current) scheduleResumeListening(900);
        });
    },
    [audioEngine, liveCall, scheduleResumeListening, selectedVoice, sessionId, voiceEnabled],
  );

  const handleTestVoice = useCallback(() => {
    audioEngine.unlock();
    const greeting =
      'Hai! Aku Rin. Suaraku sudah aktif dan siap nemenin kamu ngobrol. Ada tugas atau deadline yang mau kita beresin bareng hari ini?';
    setEmotion('happy');
    setAnimationSignal((s) => ({ anim: 'wave', seq: s.seq + 1 }));
    setSubtitle(greeting);
    void audioEngine.speakTextViaApi(greeting, 'happy', selectedVoice);
  }, [audioEngine, selectedVoice]);

  const handleReplayMessage = useCallback(
    (text: string, msgEmotion?: AvatarEmotion) => {
      audioEngine.unlock();
      const em = msgEmotion || 'warm';
      setEmotion(em);
      void audioEngine.speakTextViaApi(text, em, selectedVoice);
    },
    [audioEngine, selectedVoice],
  );

  const handleInterrupt = useCallback(() => {
    audioEngine.stop();
    socketRef.current?.interrupt();
    setIsThinking(false);
    if (voiceCallActiveRef.current) {
      scheduleResumeListening(250);
    }
  }, [audioEngine, scheduleResumeListening]);

  const beginListeningTurn = useCallback(() => {
    if (!voiceCallActiveRef.current) return;
    void voiceInput
      .startUtterance({
        onInterimText: setInterimSpeech,
        onStateChange: setIsRecording,
        onAudioCaptured: (b64, mime) => {
          setInterimSpeech('Memahami suaramu…');
          setIsThinking(true);
          setEmotion('thinking');
          void apiClient
            .transcribeAudio({ audio_base64: b64, mime_type: mime })
            .then(({ text }) => {
              setInterimSpeech('');
              const cleaned = (text || '').trim();
              if (!cleaned) {
                setIsThinking(false);
                if (voiceCallActiveRef.current) {
                  scheduleResumeListening(300);
                } else {
                  setSubtitle('Suaramu belum terdengar jelas — coba bicara sedikit lebih dekat ya.');
                }
                return;
              }
              sendText(cleaned);
            })
            .catch(() => {
              setInterimSpeech('');
              setIsThinking(false);
              setSubtitle('Gagal memproses suara — coba ucapkan lagi ya.');
              if (voiceCallActiveRef.current) scheduleResumeListening(650);
            });
        },
      })
      .catch(() => {
        voiceCallActiveRef.current = false;
        setVoiceCallActive(false);
        setIsRecording(false);
        setInterimSpeech('');
        setSubtitle('Izin mikrofon belum aktif. Izinkan akses mic di browser untuk ngobrol langsung.');
      });
  }, [scheduleResumeListening, sendText, voiceInput]);

  beginListeningTurnRef.current = beginListeningTurn;

  const handleToggleMic = useCallback(() => {
    audioEngine.unlock();

    // Stop active Live Voice Call or VAD Voice Call
    if (liveCall.isActive || voiceCallActiveRef.current || isRecording) {
      if (resumeListenTimerRef.current !== null) {
        window.clearTimeout(resumeListenTimerRef.current);
        resumeListenTimerRef.current = null;
      }
      if (liveCall.isActive) {
        liveCall.stop();
        audioEngine.clearStreamQueue();
        voiceCallActiveRef.current = false;
        setVoiceCallActive(false);
        setIsRecording(false);
        setInterimSpeech('');
        return;
      }
      const hadMidSentence = voiceInput.hasSpoken;
      voiceCallActiveRef.current = false;
      setVoiceCallActive(false);
      if (hadMidSentence) {
        voiceInput.finishUtterance();
      } else {
        voiceInput.shutdown();
        setIsRecording(false);
        setInterimSpeech('');
      }
      return;
    }

    // Start Sub-Second Full-Duplex Gemini Live Voice Call (auto-fallback to VAD if /ws/live unavailable!)
    audioEngine.stop();
    setVoiceCallActive(true);
    setIsRecording(true);
    void liveCall
      .start(sessionId, selectedVoice, {
        onStatus: (msg) => setInterimSpeech(msg),
        onReady: () => {
          setIsRecording(true);
          window.setTimeout(() => {
            setInterimSpeech((prev) => (prev.startsWith('Live') ? '' : prev));
          }, 2600);
        },
        onAudioChunk: (pcmB64, rate) => {
          if (voiceEnabledRef.current) {
            audioEngine.enqueuePcm16Chunk(pcmB64, rate);
          }
        },
        onUserTranscript: (text) => {
          if (text) setInterimSpeech(text);
        },
        onAssistantTranscript: (text, em) => {
          setInterimSpeech('');
          setEmotion(em);
          if (text) setSubtitle(text);
        },
        onInterrupted: () => {
          audioEngine.clearStreamQueue();
        },
        onTurnComplete: ({ userText, assistantText, emotion: em }) => {
          setInterimSpeech('');
          setEmotion(em);
          if (userText || assistantText) {
            setMessages((prev) => [
              ...prev,
              ...(userText
                ? [
                    {
                      id: `u-live-${Date.now()}`,
                      role: 'user' as const,
                      content: userText,
                      created_at: new Date().toISOString(),
                    },
                  ]
                : []),
              ...(assistantText
                ? [
                    {
                      id: `a-live-${Date.now() + 1}`,
                      role: 'assistant' as const,
                      content: assistantText,
                      emotion: em,
                      engine_used: 'gemini-4-live',
                      created_at: new Date().toISOString(),
                    },
                  ]
                : []),
            ]);
          }
        },
        onWorkspaceUpdated: () => {
          void refreshWorkspace();
        },
        onEnded: () => {
          setVoiceCallActive(false);
          setIsRecording(false);
          setInterimSpeech('');
        },
      })
      .catch((err) => {
        const errMsg = err instanceof Error ? err.message : String(err);
        if (/Permission|NotAllowedError|NotFoundError/i.test(errMsg)) {
          setVoiceCallActive(false);
          setIsRecording(false);
          setInterimSpeech('');
          setSubtitle('Izin mikrofon belum aktif. Izinkan akses mic di browser untuk ngobrol langsung.');
          return;
        }
        // Fallback seamlessly to VAD voice loop (e.g., local Python backend without /ws/live)
        voiceCallActiveRef.current = true;
        beginListeningTurn();
      });
  }, [
    audioEngine,
    beginListeningTurn,
    isRecording,
    liveCall,
    refreshWorkspace,
    selectedVoice,
    sessionId,
    voiceEnabled,
    voiceInput,
  ]);

  const handleAuditResult = useCallback(
    (res: TicketAuditResponse) => {
      audioEngine.unlock();
      const pushback = res.assessment.should_pushback;
      const em: AvatarEmotion = pushback ? 'skeptical' : 'happy';
      const cleanMsg =
        res.advisor_message.replace(/\[(face|anim):[^\]]+\]/gi, '').trim() ||
        `Audit selesai (Risk ${res.assessment.risk_score}/100).`;
      setEmotion(em);
      setAnimationSignal((s) => ({ anim: pushback ? 'shake_head' : 'nod', seq: s.seq + 1 }));
      setSubtitle(cleanMsg);
      setMessages((prev) => [
        ...prev,
        {
          id: `audit-${Date.now()}`,
          role: 'assistant',
          content: cleanMsg,
          emotion: em,
          critique: res.assessment,
          tool_trace: res.workflow_trace,
          created_at: new Date().toISOString(),
        },
      ]);
      if (voiceEnabled && cleanMsg) {
        void audioEngine.speakTextViaApi(cleanMsg, em, selectedVoice);
      }
    },
    [audioEngine, selectedVoice, voiceEnabled],
  );

  const handleSelectStyle = useCallback((id: AvatarStyleId) => {
    setActiveStyleId((prev) => {
      // Only call setStyle directly when staying inside the same render engine (3D<->3D or 2D<->2D)
      if (getStyleMode(prev) === getStyleMode(id)) {
        void sceneRef.current?.setStyle(id);
      }
      return id;
    });
  }, []);

  const handleStyleInfo = useCallback((style: AvatarStyleMeta) => {
    setActiveStyleId(style.id);
  }, []);

  const handleUploadAvatarFile = useCallback((file: File) => {
    const isVrm = /\.vrm$/i.test(file.name);
    setActiveStyleId((prev) => {
      const currentMode = getStyleMode(prev);
      if (isVrm && currentMode !== '3d') return 'vrm_noir';
      if (!isVrm && currentMode !== '2d') return 'haerin_star';
      return prev;
    });
    setPendingCustomFile((prev) => ({ file, seq: (prev?.seq ?? 0) + 1 }));
  }, []);

  const handleCycleEmotion = () => {
    const idx = EMOTION_CYCLE.indexOf(emotion);
    setEmotion(EMOTION_CYCLE[(idx + 1) % EMOTION_CYCLE.length]);
  };

  const handleCycleLightMode = () => {
    const idx = LIGHT_CYCLE.indexOf(lightMode);
    setLightMode(LIGHT_CYCLE[(idx + 1) % LIGHT_CYCLE.length]);
  };

  return (
    <div className="flex h-[100dvh] w-full max-w-[100vw] overflow-hidden bg-[#141828] text-slate-100">
      {/* Main Haerin Studio Video-Call Viewport */}
      <main className="relative flex-1 h-full min-w-0">
        <AvatarStage
          emotion={emotion}
          animationSignal={animationSignal}
          isThinking={isThinking}
          isListening={isRecording}
          isSpeaking={isSpeaking}
          isConnected={isConnected}
          autoplayBlocked={autoplayBlocked}
          cameraPreset={cameraPreset}
          activeStyleId={activeStyleId}
          lightMode={lightMode}
          zenMode={zenMode}
          subtitle={subtitle}
          interimSpeech={interimSpeech}
          pendingCustomFile={pendingCustomFile}
          sampleLipSync={sampleLipSync}
          sceneRef={sceneRef}
          onStyleInfo={handleStyleInfo}
          onSelectStyle={handleSelectStyle}
          onSelectCameraPreset={setCameraPreset}
          onCycleLightMode={handleCycleLightMode}
          onToggleZenMode={() => setZenMode((v) => !v)}
          onUploadAvatarFile={handleUploadAvatarFile}
          onUnlockAudio={() => audioEngine.unlock()}
          onTestVoice={handleTestVoice}
          onCycleEmotion={handleCycleEmotion}
        />

        <CallControls
          isRecording={voiceCallActive || isRecording}
          isSpeaking={isSpeaking}
          isThinking={isThinking}
          voiceEnabled={voiceEnabled}
          drawerOpen={drawerOpen}
          zenMode={zenMode}
          onToggleMic={handleToggleMic}
          onInterrupt={handleInterrupt}
          onToggleVoice={() => {
            audioEngine.unlock();
            if (voiceEnabled) audioEngine.stop();
            setVoiceEnabled((v) => !v);
          }}
          onToggleDrawer={() => setDrawerOpen((v) => !v)}
          onOpenSettings={() => setSettingsOpen(true)}
          onSendText={sendText}
        />
      </main>

      {/* Collapsible Agentic Workspace Drawer */}
      <CockpitDrawer
        open={drawerOpen && !zenMode}
        onClose={() => setDrawerOpen(false)}
        messages={messages}
        tickets={tickets}
        reminders={reminders}
        memories={memories}
        docs={docs}
        skills={skills}
        connectors={connectors}
        health={health}
        onQuickPrompt={sendText}
        onReplayMessage={handleReplayMessage}
        onRefreshAll={() => void refreshWorkspace()}
        onAuditResult={handleAuditResult}
      />

      {/* Live Proactive Notifications Stack */}
      <ProactiveToastStack
        alerts={alerts}
        zenMode={zenMode}
        onDismiss={(id) => setAlerts((prev) => prev.filter((a) => a.id !== id))}
        onBreakdownTicket={async (ticketId, alertId) => {
          setAlerts((prev) => prev.filter((a) => a.id !== alertId));
          const res = await apiClient.auditAndBreakdownTicket(ticketId, true);
          handleAuditResult(res);
          void refreshWorkspace();
        }}
        onSnoozeReminder={async (remId, alertId) => {
          setAlerts((prev) => prev.filter((a) => a.id !== alertId));
          await apiClient.snoozeReminder(remId, 30);
          void refreshWorkspace();
        }}
      />

      {/* Haerin Styles & Natural Indonesian Voice Settings Modal */}
      <SettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        activeStyleId={activeStyleId}
        voices={voices}
        selectedVoice={selectedVoice}
        onSelectVoice={setSelectedVoice}
        onTestVoice={handleTestVoice}
        onSelectStyle={handleSelectStyle}
        onUploadAvatarFile={handleUploadAvatarFile}
        onTestExpression={(em, anim) => {
          setEmotion(em);
          setAnimationSignal((s) => ({ anim, seq: s.seq + 1 }));
        }}
      />
    </div>
  );
};

export default App;
