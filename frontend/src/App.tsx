import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  HaerinCustom3DEngine,
  HaerinStyleId,
  HaerinStyleMeta,
  StudioLightMode,
} from './avatar/HaerinCustom3DEngine';
import { AvatarStage } from './components/AvatarStage';
import { CallControls } from './components/CallControls';
import { CockpitDrawer, type CockpitTab } from './components/CockpitDrawer';
import { IncomingCallOverlay, type IncomingAlarmData } from './components/IncomingCallOverlay';
import { KnowledgeGraphView } from './components/KnowledgeGraphView';
import { ProactiveToastStack } from './components/ProactiveToastStack';
import { SettingsModal } from './components/SettingsModal';
import { useWorkbench } from './hooks/useWorkbench';
import { AlarmEngine } from './services/alarmEngine';
import { apiClient, isLocked } from './services/apiClient';
import { NaturalAudioEngine, VoiceInputController } from './services/audioEngine';
import { CallSocketClient, type ServerCallEvent } from './services/callSocket';
import { LiveVoiceCallClient } from './services/liveVoiceCall';
import { plainText } from './services/markdown';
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
import type { HeadMode } from './types/workbench';

const LIGHT_CYCLE: StudioLightMode[] = ['morning', 'golden', 'twilight', 'moonlit'];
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

const RinStudioApp: React.FC = () => {
  const sessionId = useMemo(() => {
    const existing = window.localStorage.getItem('rin_session_id');
    if (existing) return existing;
    const fresh = `call-${Math.random().toString(36).slice(2, 10)}`;
    window.localStorage.setItem('rin_session_id', fresh);
    return fresh;
  }, []);
  const workbench = useWorkbench(sessionId);
  const { absorb: absorbFrame, refresh: recheckAccess, requestHead } = workbench;
  /** Whether this device may show what is his. The local Python backend has no lock and no heads: `error`. */
  const accessKnown = workbench.status !== 'loading';
  const unlocked = workbench.status === 'ready' || workbench.status === 'error';
  const unlockedRef = useRef(unlocked);
  unlockedRef.current = unlocked;

  const audioEngine = useMemo(() => new NaturalAudioEngine(), []);
  const alarmEngine = useMemo(() => new AlarmEngine(), []);
  const voiceInput = useMemo(() => new VoiceInputController(), []);
  const liveCall = useMemo(() => new LiveVoiceCallClient(), []);
  const sceneRef = useRef<HaerinCustom3DEngine | null>(null);
  const socketRef = useRef<CallSocketClient | null>(null);

  const urlParams = useMemo(() => new URLSearchParams(window.location.search), []);
  const initialStyle = useMemo<HaerinStyleId>(() => {
    const s = urlParams.get('style');
    if (s === 'haerin_360') {
      return s;
    }
    return 'haerin_360';
  }, [urlParams]);
  const initialCam = useMemo<CameraPreset>(() => {
    const c = urlParams.get('cam');
    if (c === 'portrait' || c === 'closeup' || c === 'orbit') return c;
    return 'portrait';
  }, [urlParams]);
  const initialLight = useMemo<StudioLightMode>(() => {
    const l = urlParams.get('light');
    if (l === 'morning' || l === 'golden' || l === 'twilight' || l === 'moonlit') return l;
    return 'morning';
  }, [urlParams]);

  const [isConnected, setIsConnected] = useState(false);
  const [isThinking, setIsThinking] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [voiceCallActive, setVoiceCallActive] = useState(false);
  const voiceCallActiveRef = useRef(false);
  const isThinkingRef = useRef(false);
  const chatSeqRef = useRef(0);
  const resumeListenTimerRef = useRef<number | null>(null);
  const beginListeningTurnRef = useRef<() => void>(() => {});
  const [voiceEnabled, setVoiceEnabled] = useState(true);
  const voiceEnabledRef = useRef(true);
  voiceEnabledRef.current = voiceEnabled;
  const [drawerOpen, setDrawerOpen] = useState(() => urlParams.get('drawer') === '1');
  const [drawerTab, setDrawerTab] = useState<CockpitTab>('chat');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [cameraPreset, setCameraPreset] = useState<CameraPreset>(initialCam);
  const [activeStyleId, setActiveStyleId] = useState<HaerinStyleId>(initialStyle);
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
  const [autoCallEnabled, setAutoCallEnabled] = useState<boolean>(() => {
    const saved = window.localStorage.getItem('rin_autocall_enabled');
    return saved === null ? true : saved === '1';
  });
  const autoCallEnabledRef = useRef(autoCallEnabled);
  autoCallEnabledRef.current = autoCallEnabled;
  const [incomingAlarm, setIncomingAlarm] = useState<IncomingAlarmData | null>(() => {
    if (urlParams.get('demo_ui') === 'call') {
      return {
        id: 'demo-call-1',
        title: 'Alarm Deadline · RIN-001',
        message: 'Deadline review API tinggal 15 menit lagi! Angkat panggilan ini biar kita pastikan semua beres.',
        kind: 'deadline_soon',
        emotion: 'concerned',
        ticket_id: null,
        reminder_id: null,
      };
    }
    return null;
  });
  const [ringtoneMutedByBrowser, setRingtoneMutedByBrowser] = useState(false);
  const [notificationPermission, setNotificationPermission] = useState<
    NotificationPermission | 'unsupported'
  >(() => alarmEngine.getNotificationPermission());
  const seenAlarmIdsRef = useRef<Set<string>>(new Set());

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
    const unlockOnce = () => {
      audioEngine.unlock();
      alarmEngine.unlock();
      if (!alarmEngine.isAudioBlocked) {
        setRingtoneMutedByBrowser(false);
      }
    };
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
  }, [alarmEngine, audioEngine]);

  /** What anyone may see: health, skills and voices. */
  const loadPublicInfo = useCallback(async () => {
    try {
      const [h, s, v] = await Promise.all([apiClient.getHealth(), apiClient.listSkills(), apiClient.listVoices()]);
      setHealth(h);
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

  /** His lists. A locked device has none and asks for none. */
  const refreshWorkspace = useCallback(async () => {
    if (!unlockedRef.current) return;
    try {
      const [t, r, m, k] = await Promise.all([
        apiClient.listTickets(),
        apiClient.listReminders(),
        apiClient.listMemories(),
        apiClient.listKnowledge(),
      ]);
      if (!unlockedRef.current) return; // Locked while this was loading.
      setTickets(t);
      setReminders(r);
      setMemories(m);
      setDocs(k);
    } catch (err) {
      if (isLocked(err)) void recheckAccess();
    }
  }, [recheckAccess]);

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
    void loadPublicInfo();
    return () => {
      if (resumeListenTimerRef.current !== null) {
        window.clearTimeout(resumeListenTimerRef.current);
      }
      alarmEngine.stopRinging();
      liveCall.stop();
      voiceInput.shutdown();
    };
  }, [alarmEngine, audioEngine, liveCall, loadPublicInfo, scheduleResumeListening, voiceInput]);

  // Opening or locking this device changes what it may show, so everything on screen is replaced:
  // locking leaves nothing of his behind, also not a reply or a call that was still on its way.
  useEffect(() => {
    if (!accessKnown) return;
    if (unlocked) {
      void refreshWorkspace();
    } else {
      chatSeqRef.current += 1;
      setIsThinking(false);
      if (liveCall.isActive) liveCall.stop();
      audioEngine.stop();
      alarmEngine.stopRinging();
      setIncomingAlarm(null);
      setMessages([]);
      setTickets([]);
      setReminders([]);
      setMemories([]);
      setDocs([]);
      setAlerts([]);
      setSubtitle('');
    }
    let current = true;
    const askedAt = new Date().toISOString();
    void apiClient
      .getChatHistory(sessionId)
      .then((hist) => {
        if (!current) return;
        const stored = hist.map((m) => ({
          id: m.id,
          role: m.role,
          content: m.content,
          emotion: m.emotion as AvatarEmotion,
          animation: m.animation as AvatarAnimation,
          created_at: m.created_at,
        }));
        // Written while this was loading: not in the answer, unless the server had it already.
        const isStored = (m: ChatMessage) => stored.slice(-2).some((s) => s.role === m.role && s.content === m.content);
        setMessages((prev) => [...stored, ...prev.filter((m) => m.created_at >= askedAt && !isStored(m))]);
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [accessKnown, alarmEngine, audioEngine, liveCall, refreshWorkspace, sessionId, unlocked]);

  const receiveAlarmEvent = useCallback(
    (
      ev: {
        title: string;
        message: string;
        kind: string;
        emotion?: string;
        ticket_id?: string | null;
        reminder_id?: string | null;
        remind_at?: string | null;
        recurrence_label?: string | null;
      },
      opts?: { forceOverlay?: boolean },
    ) => {
      if (!unlockedRef.current) return; // Locked while this was loading.
      // Deduplicate per reminder occurrence (id + remind_at) so recurring routines ring cleanly every cycle!
      const dedupeKey = ev.reminder_id
        ? `${ev.reminder_id}@${ev.remind_at || ''}`
        : `${ev.title}:${ev.message}`;
      if (!opts?.forceOverlay && seenAlarmIdsRef.current.has(dedupeKey)) return;
      seenAlarmIdsRef.current.add(dedupeKey);

      const em = (ev.emotion || 'concerned') as AvatarEmotion;
      const alertId = `alert-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      setEmotion(em);
      setAnimationSignal((s) => ({ anim: 'lean_in', seq: s.seq + 1 }));
      setSubtitle(`${ev.title}: ${ev.message}`);

      setAlerts((prev) => [
        {
          id: alertId,
          title: ev.title,
          message: ev.message,
          kind: ev.kind,
          emotion: em,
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
          emotion: em,
          created_at: new Date().toISOString(),
        },
      ]);

      alarmEngine.notifyOs(ev.title, ev.message, dedupeKey);

      if (opts?.forceOverlay || autoCallEnabledRef.current) {
        audioEngine.stop();
        setIncomingAlarm({
          id: alertId,
          title: ev.title,
          message: ev.message,
          kind: ev.kind,
          emotion: em,
          ticket_id: ev.ticket_id,
          reminder_id: ev.reminder_id,
          remind_at: ev.remind_at,
          recurrence_label: ev.recurrence_label,
        });
        alarmEngine.startRinging((blocked) => setRingtoneMutedByBrowser(blocked));
      } else if (voiceEnabledRef.current) {
        void audioEngine.speakTextViaApi(`${ev.title}. ${ev.message}`, em, selectedVoice);
      }

      void refreshWorkspace();
    },
    [alarmEngine, audioEngine, refreshWorkspace, selectedVoice],
  );

  // Triple-redundant real-time alarm poller (mount + every 15s + tab focus)
  const pollEdgeAlarms = useCallback(async () => {
    try {
      const res = await apiClient.checkAlarms();
      for (const alarm of res.alarms) {
        receiveAlarmEvent(alarm);
      }
    } catch (err) {
      // Otherwise: offline, or a local backend without /api/v1/alarms/check
      if (isLocked(err)) void recheckAccess();
    }
  }, [receiveAlarmEvent, recheckAccess]);

  useEffect(() => {
    if (!unlocked) return;
    void pollEdgeAlarms();
    const timer = window.setInterval(() => {
      void pollEdgeAlarms();
    }, 15_000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        void pollEdgeAlarms();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [pollEdgeAlarms, unlocked]);

  // Exact-second client timer for the soonest upcoming pending/snoozed reminder
  useEffect(() => {
    const upcoming = reminders
      .filter((r) => (r.status === 'pending' || r.status === 'snoozed') && r.active !== false)
      .map((r) => ({ r, ms: Date.parse(r.remind_at) }))
      .filter((x) => Number.isFinite(x.ms))
      .sort((a, b) => a.ms - b.ms)[0];
    if (!upcoming) return;
    const delayMs = upcoming.ms - Date.now();
    if (delayMs <= 0) {
      void pollEdgeAlarms();
      return;
    }
    if (delayMs > 60 * 60_000) return; // Poll will pick it up later
    const t = window.setTimeout(() => {
      void pollEdgeAlarms();
    }, delayMs + 250);
    return () => window.clearTimeout(t);
  }, [reminders, pollEdgeAlarms]);

  // Handle Telegram "Angkat Call Rin" deep-link (?autocall=1&alarm_id=...)
  const autocallDone = useRef(false);
  useEffect(() => {
    if (urlParams.get('autocall') !== '1' || !accessKnown || autocallDone.current) return;
    if (!unlocked) {
      // The first time in this browser (Telegram has its own): the alarm follows once it is open.
      setSubtitle('Buka dulu dengan kunci akses ya, setelah itu alarmnya aku tampilkan.');
      setDrawerTab('work');
      setDrawerOpen(true);
      return;
    }
    autocallDone.current = true;
    const alarmId = urlParams.get('alarm_id');
    if (alarmId) {
      void apiClient
        .getReminder(alarmId)
        .then((rem) => {
          receiveAlarmEvent(
            rem.event || {
              title: rem.title,
              message: rem.message,
              kind: rem.kind,
              emotion: 'concerned',
              ticket_id: rem.ticket_id,
              reminder_id: rem.id,
              remind_at: rem.remind_at,
            },
            { forceOverlay: true },
          );
        })
        .catch(() => {
          void pollEdgeAlarms();
        });
    } else {
      void pollEdgeAlarms();
    }
  }, [accessKnown, pollEdgeAlarms, receiveAlarmEvent, unlocked, urlParams]);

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
        setSubtitle(plainText(ev.display_text) || ev.spoken_text);
        absorbFrame(ev);
        setMessages((prev) => [
          ...prev,
          {
            id: `a-${Date.now()}`,
            role: 'assistant',
            content: ev.display_text,
            spoken: ev.spoken_text,
            head: ev.head,
            documents: ev.documents,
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
        receiveAlarmEvent(ev);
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
    [absorbFrame, audioEngine, receiveAlarmEvent, refreshWorkspace, scheduleResumeListening, selectedVoice, voiceEnabled],
  );

  const handleServerEventRef = useRef(handleServerEvent);
  handleServerEventRef.current = handleServerEvent;

  // The server decides what a connection may do when it opens, so opening or locking needs a new one.
  useEffect(() => {
    if (!accessKnown) return;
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
  }, [accessKnown, sessionId, unlocked]);

  const sendText = useCallback(
    (text: string, head?: HeadMode) => {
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
      // Reliable direct HTTP/3 edge chat (immune to stateless WebSocket idle stalls on mobile/Cloudflare!)
      const mySeq = ++chatSeqRef.current;
      setIsThinking(true);
      setEmotion('thinking');
      setAnimationSignal((s) => ({ anim: 'tilt', seq: s.seq + 1 }));
      void apiClient
        .chat({
          session_id: sessionId,
          message: text,
          voice_enabled: false,
          voice_override: selectedVoice,
          head: head ?? requestHead,
        })
        .then((res) => {
          if (mySeq !== chatSeqRef.current) return; // Interrupted by newer turn or barge-in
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
            head: res.head,
            head_mode: res.head_mode,
            project: res.project,
            adlc: res.adlc,
            documents: res.documents,
          });
        })
        .catch(() => {
          if (mySeq !== chatSeqRef.current) return;
          setIsThinking(false);
          const problem = 'Koneksi ke Rin sedang tersendat — coba kirim ulang ya.';
          setSubtitle(problem);
          setMessages((prev) => [
            ...prev,
            { id: `e-${Date.now()}`, role: 'proactive', content: problem, created_at: new Date().toISOString() },
          ]);
          if (voiceCallActiveRef.current) scheduleResumeListening(900);
        });
    },
    [audioEngine, liveCall, requestHead, scheduleResumeListening, selectedVoice, sessionId],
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
    (message: ChatMessage) => {
      audioEngine.unlock();
      const em = message.emotion || 'warm';
      setEmotion(em);
      // Code and tables are for reading: aloud, only the sentences around them make sense.
      void audioEngine.speakTextViaApi(message.spoken || plainText(message.content) || message.content, em, selectedVoice);
    },
    [audioEngine, selectedVoice],
  );

  const handleInterrupt = useCallback(() => {
    chatSeqRef.current += 1;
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

  const startLiveVoiceCall = useCallback(
    (opts?: {
      initialPrompt?: string;
      fallbackSpokenText?: string;
      fallbackEmotion?: AvatarEmotion;
    }) => {
      audioEngine.unlock();
      alarmEngine.stopRinging();
      audioEngine.stop();
      setVoiceCallActive(true);
      setIsRecording(true);
      void liveCall
        .start(sessionId, selectedVoice, {
          onStatus: (msg) => setInterimSpeech(msg),
          onReady: () => {
            setIsRecording(true);
            if (opts?.initialPrompt) {
              liveCall.sendText(opts.initialPrompt);
            }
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
            if (opts?.fallbackSpokenText && voiceEnabledRef.current) {
              void audioEngine.speakTextViaApi(
                opts.fallbackSpokenText,
                opts.fallbackEmotion || 'warm',
                selectedVoice,
              );
            } else {
              setSubtitle(
                'Izin mikrofon belum aktif. Izinkan akses mic di browser untuk ngobrol langsung.',
              );
            }
            return;
          }
          if (opts?.fallbackSpokenText && voiceEnabledRef.current) {
            void audioEngine.speakTextViaApi(
              opts.fallbackSpokenText,
              opts.fallbackEmotion || 'warm',
              selectedVoice,
            );
          }
          // Fallback seamlessly to VAD voice loop (e.g., local Python backend without /ws/live)
          voiceCallActiveRef.current = true;
          beginListeningTurn();
        });
    },
    [alarmEngine, audioEngine, beginListeningTurn, liveCall, refreshWorkspace, selectedVoice, sessionId],
  );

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

    startLiveVoiceCall();
  }, [audioEngine, isRecording, liveCall, startLiveVoiceCall, voiceInput]);

  const handleAnswerAlarm = useCallback(
    (alarm: IncomingAlarmData) => {
      audioEngine.unlock();
      alarmEngine.unlock();
      alarmEngine.stopRinging();
      setIncomingAlarm(null);
      setEmotion('warm');
      setAnimationSignal((s) => ({ anim: 'wave', seq: s.seq + 1 }));
      setSubtitle(`${alarm.title} — ${alarm.message}`);

      if (alarm.reminder_id) {
        void apiClient
          .completeReminder(alarm.reminder_id)
          .then(() => refreshWorkspace())
          .catch(() => {});
      }

      startLiveVoiceCall({
        initialPrompt:
          `[AUTO-CALL ALARM ANSWERED] Alarm title: "${alarm.title}". Details: "${alarm.message}". ` +
          `Greet Andika right away in the same language as the alarm title/message, concisely remind him about this task in 1-2 warm natural sentences, and ask if he wants to start step 1 now or snooze/reschedule.`,
        fallbackSpokenText: `Hai Andika! ${alarm.title}. ${alarm.message}`,
        fallbackEmotion: alarm.emotion || 'warm',
      });
    },
    [alarmEngine, audioEngine, refreshWorkspace, startLiveVoiceCall],
  );

  const handleSnoozeAlarm = useCallback(
    (alarm: IncomingAlarmData, minutes = 10) => {
      alarmEngine.stopRinging();
      setIncomingAlarm(null);
      setSubtitle(`Alarm "${alarm.title}" ditunda ${minutes} menit — Rin akan panggil lagi nanti.`);
      if (alarm.reminder_id) {
        seenAlarmIdsRef.current.delete(`${alarm.reminder_id}@${alarm.remind_at || ''}`);
        void apiClient
          .snoozeReminder(alarm.reminder_id, minutes)
          .then(() => refreshWorkspace())
          .catch(() => {});
      }
    },
    [alarmEngine, refreshWorkspace],
  );

  const handleDismissAlarm = useCallback(
    (alarm: IncomingAlarmData) => {
      alarmEngine.stopRinging();
      setIncomingAlarm(null);
      if (alarm.reminder_id) {
        void apiClient
          .completeReminder(alarm.reminder_id)
          .then(() => refreshWorkspace())
          .catch(() => {});
      }
    },
    [alarmEngine, refreshWorkspace],
  );

  const handleToggleAutoCall = useCallback(() => {
    setAutoCallEnabled((prev) => {
      const next = !prev;
      window.localStorage.setItem('rin_autocall_enabled', next ? '1' : '0');
      return next;
    });
  }, []);

  const handleRequestNotifications = useCallback(() => {
    void alarmEngine.requestNotificationPermission().then((perm) => {
      setNotificationPermission(perm);
    });
  }, [alarmEngine]);

  const handleTriggerTestCall = useCallback(() => {
    audioEngine.unlock();
    alarmEngine.unlock();
    receiveAlarmEvent(
      {
        title: 'Test Auto-Call Rin',
        message:
          'Hai Andika! Ini simulasi panggilan alarm tugas — klik Angkat untuk langsung ngobrol bareng Rin.',
        kind: 'task_alarm',
        emotion: 'warm',
        ticket_id: null,
        reminder_id: null,
      },
      { forceOverlay: true },
    );
  }, [alarmEngine, audioEngine, receiveAlarmEvent]);

  const handleTriggerTestTelegram = useCallback(async () => {
    await apiClient.triggerTestAlarm({
      title: 'Alarm Tugas · Test Telegram',
      message: 'Halo Andika! Alarm Telegram 24/7 Rin aktif — ketuk tombol Angkat Call Rin untuk langsung tersambung.',
      send_telegram: true,
    });
    void refreshWorkspace();
  }, [refreshWorkspace]);

  const handleAuditResult = useCallback(
    (res: TicketAuditResponse) => {
      if (!unlockedRef.current) return; // Locked while this was loading.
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

  const handleSelectStyle = useCallback((id: HaerinStyleId) => {
    setActiveStyleId(id);
    void sceneRef.current?.setStyle(id);
  }, []);

  const handleStyleInfo = useCallback((style: HaerinStyleMeta) => {
    setActiveStyleId(style.id);
  }, []);

  const handleUploadGlb = useCallback((file: File) => {
    void sceneRef.current?.loadCustomGlbFile(file);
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
          sampleLipSync={sampleLipSync}
          sceneRef={sceneRef}
          onStyleInfo={handleStyleInfo}
          onSelectStyle={handleSelectStyle}
          onSelectCameraPreset={setCameraPreset}
          onSelectLightMode={setLightMode}
          onCycleLightMode={handleCycleLightMode}
          onToggleZenMode={() => setZenMode((v) => !v)}
          onUploadGlb={handleUploadGlb}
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
          workbench={workbench}
          onNeedsUnlock={() => {
            setDrawerTab('work');
            setDrawerOpen(true);
          }}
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
        tab={drawerTab}
        onTabChange={setDrawerTab}
        workbench={workbench}
        isThinking={isThinking}
        messages={messages}
        tickets={tickets}
        reminders={reminders}
        memories={memories}
        docs={docs}
        skills={skills}
        connectors={connectors}
        health={health}
        autoCallEnabled={autoCallEnabled}
        notificationPermission={notificationPermission}
        onToggleAutoCall={handleToggleAutoCall}
        onRequestNotifications={handleRequestNotifications}
        onTriggerTestCall={handleTriggerTestCall}
        onTriggerTestTelegram={handleTriggerTestTelegram}
        onQuickPrompt={sendText}
        onReplayMessage={handleReplayMessage}
        onRefreshAll={() => {
          void loadPublicInfo();
          void refreshWorkspace();
        }}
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

      {/* Incoming Auto-Call / Task Deadline Alarm Modal */}
      <IncomingCallOverlay
        alarm={incomingAlarm}
        ringtoneMutedByBrowser={ringtoneMutedByBrowser}
        onUnlockRingtone={() => {
          alarmEngine.unlock();
          audioEngine.unlock();
          setRingtoneMutedByBrowser(false);
        }}
        onAnswerVoiceCall={handleAnswerAlarm}
        onSnooze={handleSnoozeAlarm}
        onDismissComplete={handleDismissAlarm}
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
        onUploadGlb={handleUploadGlb}
        onTestExpression={(em, anim) => {
          setEmotion(em);
          setAnimationSignal((s) => ({ anim, seq: s.seq + 1 }));
        }}
        onSpin360={() => {
          sceneRef.current?.playInteractivePose('spin', true);
        }}
      />
    </div>
  );
};

export const App: React.FC = () => {
  const [view, setView] = useState<'studio' | 'graph'>(() => {
    if (
      window.location.pathname.startsWith('/graph') ||
      new URLSearchParams(window.location.search).get('view') === 'graph'
    ) {
      return 'graph';
    }
    return 'studio';
  });

  useEffect(() => {
    const onPop = () => {
      const isGraph =
        window.location.pathname.startsWith('/graph') ||
        new URLSearchParams(window.location.search).get('view') === 'graph';
      setView(isGraph ? 'graph' : 'studio');
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  if (view === 'graph') {
    return (
      <KnowledgeGraphView
        onBackToStudio={() => {
          window.history.pushState({}, '', '/');
          setView('studio');
        }}
      />
    );
  }

  return <RinStudioApp />;
};

export default App;
