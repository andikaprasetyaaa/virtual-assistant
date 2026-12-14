import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  AudioLines,
  ChevronDown,
  ChevronLeft,
  ChevronUp,
  Eye,
  EyeOff,
  Focus,
  Hand,
  Heart,
  Lamp,
  Loader2,
  MessageSquareText,
  Mic,
  MoveHorizontal,
  Music2,
  Smile,
  Star,
  Sun,
  Sunset,
  VolumeX,
  X,
} from 'lucide-react';
import {
  HaerinCustom3DEngine,
  HAERIN_STYLES,
  INTERACTIVE_POSES,
  STUDIO_LIGHT_MODES,
  type HaerinStyleId,
  type HaerinStyleMeta,
  type InteractivePoseId,
  type StudioLightMode,
} from '../avatar/HaerinCustom3DEngine';
import type {
  AvatarAnimation,
  AvatarEmotion,
  CameraPreset,
  LipSyncFrame,
} from '../types/assistant';

const EMOTION_META: Record<AvatarEmotion, { label: string; dot: string }> = {
  neutral: { label: 'Focused', dot: 'bg-zinc-300' },
  happy: { label: 'Happy', dot: 'bg-sky-400' },
  warm: { label: 'Warm', dot: 'bg-violet-300' },
  proud: { label: 'Proud', dot: 'bg-emerald-400' },
  thinking: { label: 'Thinking', dot: 'bg-indigo-300' },
  skeptical: { label: 'Critical', dot: 'bg-amber-400' },
  concerned: { label: 'Alert', dot: 'bg-rose-400' },
  surprised: { label: 'Surprised', dot: 'bg-fuchsia-300' },
};

const CAMERA_OPTIONS: Array<{ id: CameraPreset; label: string }> = [
  { id: 'portrait', label: 'Portrait' },
  { id: 'closeup', label: 'Close-Up' },
  { id: 'orbit', label: 'Full' },
];

const POSE_ICON: Record<InteractivePoseId, React.ReactNode> = {
  greeting: <Hand className="h-3.5 w-3.5" strokeWidth={1.65} />,
  peace: <Smile className="h-3.5 w-3.5" strokeWidth={1.65} />,
  headpat: <Heart className="h-3.5 w-3.5" strokeWidth={1.65} />,
  model: <Star className="h-3.5 w-3.5" strokeWidth={1.65} />,
  shoot: <Eye className="h-3.5 w-3.5" strokeWidth={1.65} />,
  spin: <MoveHorizontal className="h-3.5 w-3.5" strokeWidth={1.65} />,
  dance: <Music2 className="h-3.5 w-3.5" strokeWidth={1.65} />,
};

const LIGHT_ICON: Record<StudioLightMode, React.ReactNode> = {
  studio: <Lamp className="h-3.5 w-3.5 text-white/80" strokeWidth={1.65} />,
  daylight: <Sun className="h-3.5 w-3.5 text-amber-200" strokeWidth={1.65} />,
  sunset: <Sunset className="h-3.5 w-3.5 text-amber-300" strokeWidth={1.65} />,
};

interface AvatarStageProps {
  emotion: AvatarEmotion;
  animationSignal: { anim: AvatarAnimation; seq: number };
  isThinking: boolean;
  isSpeaking: boolean;
  isConnected: boolean;
  autoplayBlocked: boolean;
  cameraPreset: CameraPreset;
  activeStyleId: HaerinStyleId;
  lightMode: StudioLightMode;
  zenMode: boolean;
  subtitle: string;
  interimSpeech: string;
  sampleLipSync: () => LipSyncFrame;
  sceneRef: React.MutableRefObject<HaerinCustom3DEngine | null>;
  onStyleInfo: (style: HaerinStyleMeta) => void;
  onSelectStyle: (id: HaerinStyleId) => void;
  onSelectCameraPreset: (preset: CameraPreset) => void;
  onCycleLightMode: () => void;
  onToggleZenMode: () => void;
  onPlayPose: (pose: InteractivePoseId) => void;
  onUploadGlb: (file: File) => void;
  onUnlockAudio: () => void;
  onTestVoice: () => void;
  onCycleEmotion: () => void;
}

export const AvatarStage: React.FC<AvatarStageProps> = ({
  emotion,
  animationSignal,
  isThinking,
  isSpeaking,
  isConnected,
  autoplayBlocked,
  cameraPreset,
  activeStyleId,
  lightMode,
  zenMode,
  subtitle,
  interimSpeech,
  sampleLipSync,
  sceneRef,
  onStyleInfo,
  onSelectStyle,
  onSelectCameraPreset,
  onCycleLightMode,
  onToggleZenMode,
  onPlayPose,
  onUploadGlb,
  onUnlockAudio,
  onTestVoice,
  onCycleEmotion,
}) => {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const sampleLipSyncRef = useRef(sampleLipSync);
  const onStyleInfoRef = useRef(onStyleInfo);
  sampleLipSyncRef.current = sampleLipSync;
  onStyleInfoRef.current = onStyleInfo;

  const [loading, setLoading] = useState(true);
  const [activePose, setActivePose] = useState<InteractivePoseId | null>(null);
  const [topBarOpen, setTopBarOpen] = useState(true);
  const [poseDockOpen, setPoseDockOpen] = useState(false);

  // Two-phase animated Reaction Toast (silky rise-in & float-out!)
  const [interactionToast, setInteractionToast] = useState('');
  const [toastClosing, setToastClosing] = useState(false);
  const toastTimerRef = useRef<number | null>(null);
  const toastUnmountRef = useRef<number | null>(null);

  // Two-phase animated Auto-Hide Live Subtitle (hides smoothly after Rin stops speaking!)
  const [captionVisible, setCaptionVisible] = useState(false);
  const [captionClosing, setCaptionClosing] = useState(false);
  const captionTimerRef = useRef<number | null>(null);
  const captionUnmountRef = useRef<number | null>(null);
  const lastSubtitleRef = useRef('');

  const [dragOver, setDragOver] = useState(false);

  const dismissReactionToast = useCallback(() => {
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    if (toastUnmountRef.current) window.clearTimeout(toastUnmountRef.current);
    setToastClosing(true);
    toastUnmountRef.current = window.setTimeout(() => {
      setInteractionToast('');
      setToastClosing(false);
    }, 280);
  }, []);

  const hideCaptionSmoothly = useCallback(() => {
    if (captionTimerRef.current) window.clearTimeout(captionTimerRef.current);
    if (captionUnmountRef.current) window.clearTimeout(captionUnmountRef.current);
    setCaptionClosing(true);
    captionUnmountRef.current = window.setTimeout(() => {
      setCaptionVisible(false);
      setCaptionClosing(false);
    }, 280);
  }, []);

  // Smoothly reveal new subtitle & auto-hide gracefully after Rin finishes speaking
  useEffect(() => {
    if (subtitle && subtitle !== lastSubtitleRef.current) {
      lastSubtitleRef.current = subtitle;
      if (captionUnmountRef.current) window.clearTimeout(captionUnmountRef.current);
      setCaptionClosing(false);
      setCaptionVisible(true);
    } else if (!subtitle) {
      lastSubtitleRef.current = '';
      setCaptionVisible(false);
      setCaptionClosing(false);
    }
  }, [subtitle]);

  // Re-show caption smoothly whenever Rin starts speaking again
  useEffect(() => {
    if (isSpeaking && subtitle) {
      if (captionUnmountRef.current) window.clearTimeout(captionUnmountRef.current);
      setCaptionClosing(false);
      setCaptionVisible(true);
    }
  }, [isSpeaking, subtitle]);

  useEffect(() => {
    if (captionTimerRef.current) {
      window.clearTimeout(captionTimerRef.current);
      captionTimerRef.current = null;
    }
    if (captionVisible && !captionClosing && !isSpeaking && subtitle) {
      captionTimerRef.current = window.setTimeout(() => {
        hideCaptionSmoothly();
      }, 4200);
    }
    return () => {
      if (captionTimerRef.current) window.clearTimeout(captionTimerRef.current);
    };
  }, [captionVisible, captionClosing, isSpeaking, subtitle, hideCaptionSmoothly]);

  useEffect(() => {
    const el = mountRef.current;
    if (!el) return;
    const engine = new HaerinCustom3DEngine(
      el,
      () => sampleLipSyncRef.current(),
      {
        onStyleChanged: (style) => onStyleInfoRef.current(style),
        onLoadingChange: (isLoading) => setLoading(isLoading),
        onActivePoseChange: (pose) => setActivePose(pose),
        onInteractionToast: (msg) => {
          if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
          if (toastUnmountRef.current) window.clearTimeout(toastUnmountRef.current);
          setToastClosing(false);
          setInteractionToast(msg);
          toastTimerRef.current = window.setTimeout(() => {
            dismissReactionToast();
          }, 2500);
        },
      },
      activeStyleId,
      cameraPreset,
      lightMode,
    );
    sceneRef.current = engine;
    return () => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
      if (toastUnmountRef.current) window.clearTimeout(toastUnmountRef.current);
      if (captionTimerRef.current) window.clearTimeout(captionTimerRef.current);
      if (captionUnmountRef.current) window.clearTimeout(captionUnmountRef.current);
      engine.dispose();
      sceneRef.current = null;
    };
  }, [sceneRef, dismissReactionToast]);

  useEffect(() => {
    sceneRef.current?.setLightMode(lightMode);
  }, [lightMode, sceneRef]);

  useEffect(() => {
    sceneRef.current?.setEmotion(emotion);
  }, [emotion, sceneRef]);

  useEffect(() => {
    if (animationSignal.seq > 0) {
      sceneRef.current?.triggerAnimation(animationSignal.anim);
    }
  }, [animationSignal, sceneRef]);

  useEffect(() => {
    sceneRef.current?.setThinking(isThinking);
  }, [isThinking, sceneRef]);

  useEffect(() => {
    sceneRef.current?.setCameraPreset(cameraPreset);
  }, [cameraPreset, sceneRef]);

  const moodMeta = EMOTION_META[isThinking ? 'thinking' : emotion];
  const hideTop = zenMode || !topBarOpen;

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    const file = e.dataTransfer.files?.[0];
    if (file && /\.(png|jpe?g|webp)$/i.test(file.name)) {
      onUploadGlb(file);
    }
  };

  return (
    <div
      className="relative h-full w-full overflow-hidden select-none bg-[#141828]"
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={handleDrop}
    >
      {/* Live2D WebGL2 Canvas */}
      <div ref={mountRef} className="h-full w-full" />

      {dragOver && (
        <div className="pointer-events-none absolute inset-4 z-30 flex items-center justify-center rounded-3xl border border-dashed border-white/40 bg-black/50 backdrop-blur-sm">
          <p className="text-sm font-medium text-white">
            Lepaskan gambar portrait (.png / .jpg / .webp) untuk Live2D custom
          </p>
        </div>
      )}

      {loading && (
        <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center bg-black/40 backdrop-blur-xs">
          <div className="flex items-center gap-2.5 rounded-full border border-white/15 bg-black/75 px-4 py-2 shadow-2xl">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-white/80" strokeWidth={1.8} />
            <span className="text-xs font-medium text-white/85">Memuat Live2D…</span>
          </div>
        </div>
      )}

      {/* Permanent Ultra-Minimal Zen / Clean Mode Toggle (stage top-right corner) */}
      <div className="pointer-events-auto absolute top-4 right-4 z-30 flex items-center gap-1.5">
        {!zenMode && !topBarOpen && (
          <button
            type="button"
            onClick={() => setTopBarOpen(true)}
            title="Tampilkan bar atas"
            className="rin-anim-pill-pop flex h-8 w-8 items-center justify-center rounded-full border border-white/12 bg-black/45 text-white/70 backdrop-blur-xl transition hover:bg-black/70 hover:text-white cursor-pointer focus:outline-none"
          >
            <ChevronDown className="h-3.5 w-3.5" strokeWidth={1.7} />
          </button>
        )}
        <button
          type="button"
          onClick={onToggleZenMode}
          title={zenMode ? 'Tampilkan kontrol (H)' : 'Mode bersih / Sembunyikan semua UI (H)'}
          className={`flex h-8 items-center gap-1.5 rounded-full border backdrop-blur-xl transition-all duration-300 cursor-pointer focus:outline-none ${
            zenMode
              ? 'w-8 justify-center border-white/15 bg-black/30 text-white/60 opacity-45 hover:opacity-100 hover:bg-black/65 hover:text-white'
              : 'border-white/12 bg-black/50 px-2.5 text-[11px] font-medium text-white/75 hover:bg-black/75 hover:text-white'
          }`}
        >
          {zenMode ? (
            <Eye className="h-3.5 w-3.5" strokeWidth={1.7} />
          ) : (
            <>
              <EyeOff className="h-3.5 w-3.5" strokeWidth={1.7} />
              <span className="hidden md:inline">Hide UI</span>
            </>
          )}
        </button>
      </div>

      {/* Collapsible Top HUD (Slides smoothly upward when hidden or in Zen Mode) */}
      <div
        className={`pointer-events-none absolute top-4 left-4 right-28 flex flex-wrap items-start justify-between gap-2.5 transition-all duration-400 ease-[cubic-bezier(0.22,1,0.36,1)] ${
          hideTop
            ? '-translate-y-6 opacity-0 blur-[4px]'
            : 'translate-y-0 opacity-100 blur-0'
        }`}
      >
        {/* Minimal Monochrome Style Switcher */}
        <div
          className={`flex items-center gap-0.5 rounded-full border border-white/12 bg-black/52 p-1 backdrop-blur-2xl shadow-lg ${
            hideTop ? 'pointer-events-none' : 'pointer-events-auto'
          }`}
        >
          <span
            title={isConnected ? 'Terhubung' : 'Offline'}
            className={`ml-2 mr-1.5 inline-flex h-1.5 w-1.5 rounded-full ${
              isConnected ? 'bg-emerald-400' : 'bg-zinc-500'
            }`}
          />
          {HAERIN_STYLES.map((style) => (
            <button
              key={style.id}
              type="button"
              onClick={() => onSelectStyle(style.id)}
              className={`rounded-full px-3 py-1 text-[11px] font-medium transition-all cursor-pointer focus:outline-none ${
                activeStyleId === style.id
                  ? 'bg-white text-zinc-950 shadow-xs'
                  : 'text-white/65 hover:bg-white/10 hover:text-white'
              }`}
            >
              {style.name.replace(/^Haerin\s+/, '')}
            </button>
          ))}
        </div>

        {/* Right Compact Controls: Light + Voice + Mood + Camera + Top-Bar Collapse */}
        <div
          className={`flex flex-col items-end gap-1.5 ${
            hideTop ? 'pointer-events-none' : 'pointer-events-auto'
          }`}
        >
          <div className="flex flex-wrap items-center justify-end gap-1.5">
            <button
              type="button"
              onClick={onCycleLightMode}
              title="Ganti pencahayaan studio"
              className="flex h-8 items-center gap-1.5 rounded-full border border-white/12 bg-black/52 px-3 text-[11px] font-medium text-white/85 backdrop-blur-2xl transition hover:bg-black/72 hover:text-white cursor-pointer focus:outline-none"
            >
              {LIGHT_ICON[lightMode]}
              <span>{STUDIO_LIGHT_MODES.find((m) => m.id === lightMode)?.label ?? 'Studio'}</span>
            </button>

            <button
              type="button"
              onClick={onTestVoice}
              title="Putar sampel suara natural 48kHz"
              className="flex h-8 items-center gap-1.5 rounded-full border border-white/12 bg-black/52 px-3 text-[11px] font-medium text-white/85 backdrop-blur-2xl transition hover:bg-black/72 hover:text-white cursor-pointer focus:outline-none"
            >
              <AudioLines className="h-3.5 w-3.5 text-white/80" strokeWidth={1.7} />
              <span>Suara</span>
            </button>

            <button
              type="button"
              onClick={onCycleEmotion}
              title="Ganti ekspresi wajah"
              className="flex h-8 items-center gap-2 rounded-full border border-white/12 bg-black/52 px-3 text-[11px] font-medium text-white/90 backdrop-blur-2xl transition hover:bg-black/72 cursor-pointer focus:outline-none"
            >
              <span className={`h-1.5 w-1.5 rounded-full ${moodMeta.dot}`} />
              <span>{moodMeta.label}</span>
              {isSpeaking && (
                <span className="flex items-center gap-0.5 text-white/75">
                  <span className="h-2 w-0.5 animate-bounce rounded-full bg-current" />
                  <span className="h-3 w-0.5 animate-bounce rounded-full bg-current [animation-delay:120ms]" />
                  <span className="h-2 w-0.5 animate-bounce rounded-full bg-current [animation-delay:240ms]" />
                </span>
              )}
            </button>

            <div className="flex h-8 items-center gap-0.5 rounded-full border border-white/12 bg-black/52 p-0.5 backdrop-blur-2xl">
              <Focus className="ml-2 mr-0.5 h-3.5 w-3.5 text-white/45" strokeWidth={1.65} />
              {CAMERA_OPTIONS.map((cam) => (
                <button
                  key={cam.id}
                  type="button"
                  onClick={() => onSelectCameraPreset(cam.id)}
                  className={`rounded-full px-2.5 py-1 text-[11px] font-medium transition cursor-pointer focus:outline-none ${
                    cameraPreset === cam.id
                      ? 'bg-white text-zinc-950'
                      : 'text-white/60 hover:text-white'
                  }`}
                >
                  {cam.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => setTopBarOpen(false)}
              title="Sembunyikan bar atas"
              className="flex h-8 w-8 items-center justify-center rounded-full border border-white/12 bg-black/52 text-white/60 backdrop-blur-2xl transition hover:bg-black/72 hover:text-white cursor-pointer focus:outline-none"
            >
              <ChevronUp className="h-3.5 w-3.5" strokeWidth={1.7} />
            </button>
          </div>

          {autoplayBlocked && (
            <button
              type="button"
              onClick={onUnlockAudio}
              className="rin-anim-pill-pop flex items-center gap-1.5 rounded-full border border-amber-300/40 bg-black/70 px-3 py-1.5 text-xs font-medium text-amber-200 hover:bg-black/85 backdrop-blur-xl cursor-pointer focus:outline-none"
            >
              <VolumeX className="h-3.5 w-3.5" strokeWidth={1.7} />
              <span>Aktifkan Audio Browser</span>
            </button>
          )}
        </div>
      </div>

      {/* Left Collapsible Motion Dock (Zero emojis, clean vector icons, hides completely in Zen Mode!) */}
      <div
        className={`pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 hidden sm:flex items-center transition-all duration-400 ease-[cubic-bezier(0.22,1,0.36,1)] ${
          zenMode ? '-translate-x-10 opacity-0 blur-[4px]' : 'translate-x-0 opacity-100 blur-0'
        }`}
      >
        <div
          className={`flex flex-col gap-0.5 rounded-2xl border border-white/12 bg-black/55 p-1.5 backdrop-blur-2xl shadow-2xl transition-all duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
            poseDockOpen && !zenMode
              ? 'pointer-events-auto opacity-100 translate-x-0 scale-100'
              : 'pointer-events-none -translate-x-6 scale-95 opacity-0 w-0 overflow-hidden p-0 border-0'
          }`}
        >
          <div className="flex items-center justify-between px-2 pb-1 pt-0.5">
            <span className="text-[10px] font-medium tracking-wider uppercase text-white/45">
              Motion
            </span>
            <button
              type="button"
              onClick={() => setPoseDockOpen(false)}
              title="Sembunyikan menu gerakan"
              className="rounded-full p-0.5 text-white/50 transition hover:bg-white/10 hover:text-white cursor-pointer focus:outline-none"
            >
              <ChevronLeft className="h-3.5 w-3.5" strokeWidth={1.7} />
            </button>
          </div>
          {INTERACTIVE_POSES.map((pose) => {
            const isActive = activePose === pose.id;
            return (
              <button
                key={pose.id}
                type="button"
                onClick={() => onPlayPose(pose.id)}
                className={`flex items-center gap-2 rounded-xl px-2.5 py-1.5 text-[11px] font-medium transition-all duration-200 cursor-pointer focus:outline-none ${
                  isActive
                    ? 'bg-white text-zinc-950 shadow-xs'
                    : 'text-white/75 hover:bg-white/10 hover:text-white'
                }`}
              >
                {POSE_ICON[pose.id]}
                <span>{pose.label}</span>
              </button>
            );
          })}
        </div>

        {!poseDockOpen && !zenMode && (
          <button
            type="button"
            onClick={() => setPoseDockOpen(true)}
            title="Buka menu gerakan"
            className="rin-anim-pill-pop pointer-events-auto flex items-center gap-1.5 rounded-full border border-white/12 bg-black/48 px-3 py-1.5 text-[11px] font-medium text-white/75 shadow-xl backdrop-blur-2xl transition hover:bg-black/72 hover:text-white cursor-pointer focus:outline-none"
          >
            <Activity className="h-3.5 w-3.5" strokeWidth={1.7} />
            <span>Motion</span>
          </button>
        )}
      </div>

      {/* Animated Floating Reaction Toast (clean monochrome frosted pill, click to dismiss) */}
      {interactionToast && (
        <div className="pointer-events-none absolute bottom-20 left-1/2 -translate-x-1/2 z-20">
          <button
            type="button"
            onClick={dismissReactionToast}
            title="Klik untuk menyembunyikan"
            className={`pointer-events-auto rounded-full border border-white/15 bg-black/68 px-4 py-1.5 text-xs font-medium text-white/90 shadow-2xl backdrop-blur-2xl cursor-pointer transition hover:bg-black/85 focus:outline-none ${
              toastClosing ? 'rin-anim-caption-out' : 'rin-anim-caption-in'
            }`}
          >
            {interactionToast}
          </button>
        </div>
      )}

      {/* Animated Auto-Hide Live Subtitle & Interim Speech */}
      {(interimSpeech || (captionVisible && subtitle)) && (
        <div className="pointer-events-none absolute bottom-[4.75rem] left-1/2 w-[min(88%,540px)] -translate-x-1/2 px-3 z-20">
          {interimSpeech && (
            <div className="mb-1.5 flex justify-center">
              <div className="rin-anim-caption-in flex items-center gap-1.5 rounded-full border border-white/15 bg-black/72 px-3.5 py-1 text-xs text-white/90 shadow-lg backdrop-blur-xl">
                <Mic className="h-3 w-3 text-emerald-400" strokeWidth={1.8} />
                <span>{interimSpeech}</span>
              </div>
            </div>
          )}
          {captionVisible && subtitle && (
            <div
              className={`pointer-events-auto relative rounded-2xl border border-white/12 bg-black/68 pl-4 pr-9 py-2.5 text-center text-xs leading-relaxed text-white/90 shadow-2xl backdrop-blur-2xl ${
                captionClosing ? 'rin-anim-caption-out' : 'rin-anim-caption-in'
              }`}
            >
              <span>{subtitle.length > 260 ? `${subtitle.slice(0, 260)}…` : subtitle}</span>
              <button
                type="button"
                onClick={hideCaptionSmoothly}
                title="Sembunyikan teks"
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full p-1 text-white/50 transition hover:bg-white/10 hover:text-white cursor-pointer focus:outline-none"
              >
                <X className="h-3.5 w-3.5" strokeWidth={1.7} />
              </button>
            </div>
          )}
        </div>
      )}

      {/* Subtle Floating Toggle to Re-Show Last Caption When Auto-Hidden */}
      {subtitle && !captionVisible && !interactionToast && !zenMode && (
        <button
          type="button"
          onClick={() => {
            setCaptionClosing(false);
            setCaptionVisible(true);
          }}
          title="Tampilkan teks terakhir"
          className="rin-anim-pill-pop pointer-events-auto absolute bottom-20 right-4 z-20 flex items-center gap-1.5 rounded-full border border-white/12 bg-black/50 px-3 py-1.5 text-[11px] font-medium text-white/75 opacity-75 shadow-lg backdrop-blur-xl transition hover:opacity-100 hover:bg-black/75 hover:text-white cursor-pointer focus:outline-none"
        >
          <MessageSquareText className="h-3.5 w-3.5" strokeWidth={1.7} />
          <span>Teks</span>
        </button>
      )}
    </div>
  );
};
