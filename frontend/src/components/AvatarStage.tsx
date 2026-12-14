import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ChevronLeft,
  Loader2,
  MessageSquareText,
  Orbit,
  Sparkles,
  Sun,
  Volume2,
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

const EMOTION_BADGE: Record<AvatarEmotion, { label: string; color: string }> = {
  neutral: { label: 'Calm & Focused', color: 'border-slate-500/40 bg-slate-900/70 text-slate-200' },
  happy: { label: 'Happy', color: 'border-sky-400/40 bg-sky-950/70 text-sky-200' },
  warm: { label: 'Warm Companion', color: 'border-violet-400/40 bg-violet-950/70 text-violet-200' },
  proud: { label: 'Proud of You', color: 'border-emerald-400/40 bg-emerald-950/70 text-emerald-200' },
  thinking: { label: 'Analyzing Steps…', color: 'border-indigo-400/40 bg-indigo-950/70 text-indigo-200' },
  skeptical: { label: 'Critical Pushback', color: 'border-amber-400/60 bg-amber-950/80 text-amber-200' },
  concerned: { label: 'Deadline Alert', color: 'border-rose-400/50 bg-rose-950/75 text-rose-200' },
  surprised: { label: 'Surprised', color: 'border-fuchsia-400/50 bg-fuchsia-950/75 text-fuchsia-200' },
};

const CAMERA_OPTIONS: Array<{ id: CameraPreset; label: string }> = [
  { id: 'portrait', label: 'Portrait' },
  { id: 'closeup', label: 'Close-Up' },
  { id: 'orbit', label: 'Full View' },
];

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
  subtitle: string;
  interimSpeech: string;
  sampleLipSync: () => LipSyncFrame;
  sceneRef: React.MutableRefObject<HaerinCustom3DEngine | null>;
  onStyleInfo: (style: HaerinStyleMeta) => void;
  onSelectStyle: (id: HaerinStyleId) => void;
  onSelectCameraPreset: (preset: CameraPreset) => void;
  onCycleLightMode: () => void;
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
  subtitle,
  interimSpeech,
  sampleLipSync,
  sceneRef,
  onStyleInfo,
  onSelectStyle,
  onSelectCameraPreset,
  onCycleLightMode,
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
  const [poseDockOpen, setPoseDockOpen] = useState(true);
  const [showHint, setShowHint] = useState(true);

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

  // Auto-fade subtle top-right helper hint after 7s so stage stays ultra-clean
  useEffect(() => {
    const id = window.setTimeout(() => setShowHint(false), 7000);
    return () => window.clearTimeout(id);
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

  // Re-show caption smoothly whenever Rin starts speaking again (even if same text)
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

  const badge = EMOTION_BADGE[isThinking ? 'thinking' : emotion];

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
      {/* Custom 3D 360° Haerin WebGL2 Canvas */}
      <div ref={mountRef} className="h-full w-full" />

      {dragOver && (
        <div className="pointer-events-none absolute inset-4 z-30 flex items-center justify-center rounded-3xl border-2 border-dashed border-violet-400 bg-violet-950/55 backdrop-blur-sm">
          <p className="text-sm font-semibold text-violet-100">
            Lepaskan gambar portrait (.png / .jpg / .webp) untuk Live2D Haerin custom ✨
          </p>
        </div>
      )}

      {loading && (
        <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center bg-slate-950/45 backdrop-blur-xs">
          <div className="flex items-center gap-2.5 rounded-2xl border border-violet-400/30 bg-slate-950/85 px-5 py-3 shadow-2xl">
            <Loader2 className="h-4 w-4 animate-spin text-violet-400" />
            <span className="text-xs font-medium text-violet-100">
              Memuat Genshin Live2D Haerin…
            </span>
          </div>
        </div>
      )}

      {/* Top Video-Call HUD */}
      <div className="pointer-events-none absolute top-4 left-4 right-4 flex flex-wrap items-start justify-between gap-3">
        <div className="pointer-events-auto flex items-center gap-1 rounded-2xl border border-white/10 bg-slate-950/65 p-1 backdrop-blur-xl shadow-lg">
          <span
            title={isConnected ? 'Terhubung' : 'Menghubungkan…'}
            className={`ml-1.5 mr-1 inline-flex h-2 w-2 rounded-full ${
              isConnected ? 'bg-emerald-400' : 'bg-rose-400'
            }`}
          />
          {HAERIN_STYLES.map((style) => (
            <button
              key={style.id}
              type="button"
              onClick={() => onSelectStyle(style.id)}
              className={`rounded-xl px-2.5 py-1 text-[11px] font-medium transition cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-400/70 ${
                activeStyleId === style.id
                  ? 'bg-violet-600 text-white shadow'
                  : 'text-slate-300 hover:bg-white/10 hover:text-white'
              }`}
            >
              {style.name}
            </button>
          ))}
        </div>

        {/* Right HUD: Studio Light + Voice Test + Live Emotion + Camera Presets */}
        <div className="pointer-events-auto flex flex-col items-end gap-2">
          <div className="flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              onClick={onCycleLightMode}
              className="flex items-center gap-1.5 rounded-full border border-amber-300/35 bg-slate-950/65 px-3 py-1.5 text-xs font-medium text-amber-100 hover:bg-amber-400/20 backdrop-blur-xl shadow cursor-pointer transition focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-300/70"
              title="Ganti pencahayaan studio (Studio Light / Daylight / Golden Hour)"
            >
              <Sun className="h-3.5 w-3.5 text-amber-300" />
              <span>{STUDIO_LIGHT_MODES.find((m) => m.id === lightMode)?.label ?? 'Studio Light'}</span>
            </button>

            <button
              type="button"
              onClick={onTestVoice}
              className="flex items-center gap-1.5 rounded-full border border-violet-400/40 bg-violet-600/80 px-3 py-1.5 text-xs font-medium text-white hover:bg-violet-500 backdrop-blur-xl shadow cursor-pointer transition focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-400/70"
              title="Dengar suara natural 48kHz Bahasa Indonesia Rin (VoxCPM2 MLX) sekarang"
            >
              <Volume2 className="h-3.5 w-3.5" />
              <span>Test Suara</span>
            </button>

            <button
              type="button"
              onClick={onCycleEmotion}
              title="Klik untuk preview ekspresi wajah Haerin secara langsung"
              className={`flex items-center gap-2 rounded-full border px-3.5 py-1.5 text-xs font-medium backdrop-blur-xl transition-all duration-300 hover:brightness-125 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-400/70 ${badge.color}`}
            >
              <Sparkles className="h-3.5 w-3.5" />
              <span>{badge.label}</span>
              {isSpeaking && (
                <span className="ml-1 flex items-center gap-0.5">
                  <span className="h-2.5 w-0.5 animate-bounce rounded-full bg-current" />
                  <span className="h-3.5 w-0.5 animate-bounce rounded-full bg-current [animation-delay:120ms]" />
                  <span className="h-2 w-0.5 animate-bounce rounded-full bg-current [animation-delay:240ms]" />
                </span>
              )}
            </button>
          </div>

          <div className="flex items-center gap-1.5 rounded-2xl border border-white/10 bg-slate-950/60 p-1 backdrop-blur-xl">
            <Orbit className="ml-1.5 h-3.5 w-3.5 text-slate-400" />
            {CAMERA_OPTIONS.map((cam) => (
              <button
                key={cam.id}
                type="button"
                onClick={() => onSelectCameraPreset(cam.id)}
                className={`rounded-xl px-2.5 py-1 text-[11px] font-medium transition cursor-pointer ${
                  cameraPreset === cam.id
                    ? 'bg-white/15 text-white'
                    : 'text-slate-400 hover:bg-white/10 hover:text-slate-200'
                }`}
              >
                {cam.label}
              </button>
            ))}
          </div>

          <span
            className={`pointer-events-none pr-1 text-[10px] text-slate-300/85 transition-all duration-700 ${
              showHint ? 'opacity-100 translate-y-0' : 'opacity-0 -translate-y-1'
            }`}
          >
            Klik kepala (headpat) · Klik badan (pose) · Geser 2.5D parallax
          </span>

          {autoplayBlocked && (
            <button
              type="button"
              onClick={onUnlockAudio}
              className="rin-anim-pill-pop flex items-center gap-1.5 rounded-xl border border-amber-400/60 bg-amber-500/25 px-3 py-1.5 text-xs font-semibold text-amber-100 hover:bg-amber-500/40 backdrop-blur-xl animate-pulse cursor-pointer focus:outline-none"
            >
              <VolumeX className="h-3.5 w-3.5" />
              <span>Browser menahan suara — Klik untuk Aktifkan Suara Rin</span>
            </button>
          )}
        </div>
      </div>

      {/* Left Collapsible Interactive Pose Dock (smooth animated hide/show!) */}
      <div className="pointer-events-auto absolute left-4 top-1/2 -translate-y-1/2 hidden sm:flex items-center">
        <div
          className={`flex flex-col gap-1 rounded-2xl border border-white/12 bg-slate-950/62 p-1.5 backdrop-blur-2xl shadow-xl transition-all duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
            poseDockOpen
              ? 'opacity-100 translate-x-0 scale-100'
              : 'pointer-events-none -translate-x-8 scale-95 opacity-0 w-0 overflow-hidden p-0 border-0'
          }`}
        >
          <div className="flex items-center justify-between px-1.5 pb-0.5 pt-0.5">
            <span className="text-[10px] font-semibold tracking-wider uppercase text-slate-400">
              Pose
            </span>
            <button
              type="button"
              onClick={() => setPoseDockOpen(false)}
              title="Sembunyikan panel pose"
              className="rounded-lg p-0.5 text-slate-400 transition hover:bg-white/10 hover:text-white cursor-pointer focus:outline-none"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
            </button>
          </div>
          {INTERACTIVE_POSES.map((pose) => {
            const isActive = activePose === pose.id;
            return (
              <button
                key={pose.id}
                type="button"
                onClick={() => onPlayPose(pose.id)}
                className={`flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-[11px] font-medium transition-all duration-200 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-400/70 ${
                  isActive
                    ? 'bg-violet-600/90 text-white shadow-md shadow-violet-500/30 scale-[1.02]'
                    : 'text-slate-200 hover:bg-white/10 hover:text-white hover:translate-x-0.5'
                }`}
                title={`Animasi interaktif: ${pose.label}`}
              >
                <span>{pose.emoji}</span>
                <span>{pose.label}</span>
              </button>
            );
          })}
        </div>

        {!poseDockOpen && (
          <button
            type="button"
            onClick={() => setPoseDockOpen(true)}
            title="Tampilkan panel pose interaktif"
            className="rin-anim-pill-pop flex items-center gap-1.5 rounded-full border border-white/15 bg-slate-950/65 px-3 py-2 text-xs font-medium text-violet-100 shadow-xl backdrop-blur-xl transition hover:scale-105 hover:border-violet-400/50 hover:bg-slate-900/80 cursor-pointer focus:outline-none"
          >
            <Sparkles className="h-3.5 w-3.5 text-violet-300" />
            <span>Pose</span>
          </button>
        )}
      </div>

      {/* Animated Floating Reaction Toast (silky rise-in & fade-out, click to hide anytime!) */}
      {interactionToast && (
        <div className="pointer-events-none absolute bottom-24 left-1/2 -translate-x-1/2 z-20">
          <button
            type="button"
            onClick={dismissReactionToast}
            title="Klik untuk menyembunyikan"
            className={`pointer-events-auto flex items-center gap-2 rounded-full border border-pink-300/40 bg-slate-950/82 px-4 py-1.5 text-xs font-medium text-pink-100 shadow-2xl shadow-pink-950/30 backdrop-blur-2xl cursor-pointer transition hover:bg-slate-900/90 focus:outline-none ${
              toastClosing ? 'rin-anim-caption-out' : 'rin-anim-caption-in'
            }`}
          >
            <span>{interactionToast}</span>
          </button>
        </div>
      )}

      {/* Animated Auto-Hide Closed Captions & Interim Mic Speech */}
      {(interimSpeech || (captionVisible && subtitle)) && (
        <div className="pointer-events-none absolute bottom-[5.25rem] left-1/2 w-[min(88%,560px)] -translate-x-1/2 px-3 z-20">
          {interimSpeech && (
            <div className="mb-1.5 flex justify-center">
              <div className="rin-anim-caption-in rounded-full border border-emerald-400/35 bg-emerald-950/80 px-3.5 py-1 text-xs text-emerald-200 shadow-lg backdrop-blur-xl">
                🎤 {interimSpeech}
              </div>
            </div>
          )}
          {captionVisible && subtitle && (
            <div
              className={`pointer-events-auto relative rounded-2xl border border-white/15 bg-slate-950/76 pl-4 pr-9 py-2.5 text-center text-xs leading-relaxed text-slate-100 shadow-2xl backdrop-blur-2xl ${
                captionClosing ? 'rin-anim-caption-out' : 'rin-anim-caption-in'
              }`}
            >
              <span>{subtitle.length > 260 ? `${subtitle.slice(0, 260)}…` : subtitle}</span>
              <button
                type="button"
                onClick={hideCaptionSmoothly}
                title="Sembunyikan teks"
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded-lg p-1 text-slate-400 transition hover:bg-white/10 hover:text-white cursor-pointer focus:outline-none"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </div>
      )}

      {/* Subtle Floating Toggle to Re-Show Last Caption When Auto-Hidden */}
      {subtitle && !captionVisible && !interactionToast && (
        <button
          type="button"
          onClick={() => {
            setCaptionClosing(false);
            setCaptionVisible(true);
          }}
          title="Tampilkan kembali teks terakhir Rin"
          className="rin-anim-pill-pop pointer-events-auto absolute bottom-20 right-4 z-20 flex items-center gap-1.5 rounded-full border border-white/15 bg-slate-950/65 px-3 py-1.5 text-[11px] font-medium text-slate-200 opacity-75 shadow-lg backdrop-blur-xl transition hover:opacity-100 hover:scale-105 hover:border-violet-400/45 cursor-pointer focus:outline-none"
        >
          <MessageSquareText className="h-3.5 w-3.5 text-violet-300" />
          <span>Teks</span>
        </button>
      )}
    </div>
  );
};
