import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AudioLines,
  ChevronDown,
  ChevronUp,
  CloudMoon,
  Eye,
  EyeOff,
  Focus,
  Loader2,
  MessageSquareText,
  Mic,
  Moon,
  Orbit,
  RotateCcw,
  Sun,
  Sunset,
  VolumeX,
  X,
} from 'lucide-react';
import {
  HaerinCustom3DEngine,
  STUDIO_LIGHT_MODES,
  type HaerinStyleId,
  type HaerinStyleMeta,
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
  skeptical: { label: 'Critical', dot: 'bg-amber-400' },
  thinking: { label: 'Thinking', dot: 'bg-indigo-300' },
  concerned: { label: 'Careful', dot: 'bg-rose-400' },
  proud: { label: 'Proud', dot: 'bg-emerald-400' },
  surprised: { label: 'Alert', dot: 'bg-pink-400' },
  warm: { label: 'Warm', dot: 'bg-violet-300' },
};

const CAMERA_OPTIONS: Array<{ id: CameraPreset; label: string }> = [
  { id: 'portrait', label: 'Portrait' },
  { id: 'closeup', label: 'Close-Up' },
  { id: 'orbit', label: 'Full' },
];

const LIGHT_ICON: Record<StudioLightMode, React.ReactNode> = {
  morning: <Sun className="h-3.5 w-3.5 text-amber-200" strokeWidth={1.7} />,
  golden: <Sunset className="h-3.5 w-3.5 text-orange-300" strokeWidth={1.7} />,
  twilight: <CloudMoon className="h-3.5 w-3.5 text-violet-300" strokeWidth={1.7} />,
  moonlit: <Moon className="h-3.5 w-3.5 text-sky-200" strokeWidth={1.7} />,
};

interface AvatarStageProps {
  emotion: AvatarEmotion;
  animationSignal: { anim: AvatarAnimation; seq: number };
  isThinking: boolean;
  isListening: boolean;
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
  onSelectLightMode: (mode: StudioLightMode) => void;
  onCycleLightMode: () => void;
  onToggleZenMode: () => void;
  onUploadGlb: (file: File) => void;
  onUnlockAudio: () => void;
  onTestVoice: () => void;
  onCycleEmotion: () => void;
}

export const AvatarStage: React.FC<AvatarStageProps> = ({
  emotion,
  animationSignal,
  isThinking,
  isListening,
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
  onSelectStyle: _onSelectStyle,
  onSelectCameraPreset,
  onSelectLightMode,
  onCycleLightMode: _onCycleLightMode,
  onToggleZenMode,
  onUploadGlb,
  onUnlockAudio,
  onTestVoice,
  onCycleEmotion,
}) => {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const sampleLipSyncRef = useRef(sampleLipSync);
  sampleLipSyncRef.current = sampleLipSync;
  const onStyleInfoRef = useRef(onStyleInfo);
  onStyleInfoRef.current = onStyleInfo;

  const [loading, setLoading] = useState(true);
  const [topBarOpen, setTopBarOpen] = useState(true);
  const [mobileLightMenuOpen, setMobileLightMenuOpen] = useState(false);
  const [orbitDeg, setOrbitDeg] = useState(0);

  // Two-phase animated Reaction Toast (silky rise-in & float-out)
  const [interactionToast, setInteractionToast] = useState('');
  const [toastClosing, setToastClosing] = useState(false);
  const toastTimerRef = useRef<number | null>(null);
  const toastUnmountRef = useRef<number | null>(null);

  // Two-phase animated Auto-Hide Live Subtitle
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
        onOrbitAngleChange: (deg) => setOrbitDeg(deg),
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
    sceneRef.current?.setListening(isListening);
  }, [isListening, sceneRef]);

  useEffect(() => {
    sceneRef.current?.setCameraPreset(cameraPreset);
  }, [cameraPreset, sceneRef]);

  const moodMeta = EMOTION_META[isThinking ? 'thinking' : emotion];
  const hideTop = zenMode || !topBarOpen;
  const activeLightLabel = (
    STUDIO_LIGHT_MODES.find((m) => m.id === lightMode)?.label ?? 'Morning Sun'
  ).replace(/\s+(Sun|Hour)$/, '');
  const isRotatedFromFront = Math.abs(orbitDeg) > 10;

  const cycleCameraMobile = () => {
    const idx = CAMERA_OPTIONS.findIndex((c) => c.id === cameraPreset);
    onSelectCameraPreset(CAMERA_OPTIONS[(idx + 1) % CAMERA_OPTIONS.length].id);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    const file = e.dataTransfer.files?.[0];
    if (file && /\.(glb|gltf|png|jpe?g|webp)$/i.test(file.name)) {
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
        <div className="pointer-events-none absolute inset-4 z-30 flex items-center justify-center rounded-3xl border border-dashed border-white/50 bg-zinc-950/65 backdrop-blur-sm">
          <p className="px-4 text-center text-sm font-medium text-white">
            Lepaskan model 3D (.glb / .gltf) atau gambar portrait (.png / .jpg / .webp)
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

      {/* Permanent Ultra-Minimal Zen / Hide UI Toggle (stage top-right corner) */}
      <div className="pointer-events-auto absolute top-[max(0.75rem,env(safe-area-inset-top))] right-3 sm:top-4 sm:right-4 z-30 flex items-center gap-1.5">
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
          onClick={() => {
            setMobileLightMenuOpen(false);
            onToggleZenMode();
          }}
          title={zenMode ? 'Tampilkan kontrol (H)' : 'Sembunyikan semua UI (H)'}
          className={`flex h-8 items-center gap-1.5 rounded-full border backdrop-blur-xl transition-all duration-300 cursor-pointer focus:outline-none ${
            zenMode
              ? 'w-8 justify-center border-white/18 bg-zinc-950/45 text-white/80 opacity-60 hover:opacity-100 hover:bg-zinc-950/80 hover:text-white'
              : 'w-8 justify-center md:w-auto md:px-2.5 border-white/18 bg-zinc-950/72 text-[11px] font-medium text-white/90 hover:bg-zinc-950/88 hover:text-white shadow-lg'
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

      {/* Responsive Collapsible Top HUD (1 crisp row on Galaxy S22 Ultra & iPhone, full pills on Desktop!) */}
      <div
        className={`pointer-events-none absolute top-[max(0.75rem,env(safe-area-inset-top))] left-3 right-12 sm:top-4 sm:left-4 md:right-28 z-20 flex flex-wrap items-start justify-between gap-2 transition-all duration-400 ease-[cubic-bezier(0.22,1,0.36,1)] ${
          hideTop
            ? '-translate-y-6 opacity-0 blur-[4px]'
            : 'translate-y-0 opacity-100 blur-0'
        }`}
      >
        {/* Mobile (< md): Compact Conservatory Lighting Dropdown Pill */}
        <div className={`relative md:hidden ${hideTop ? 'pointer-events-none' : 'pointer-events-auto'}`}>
          <button
            type="button"
            onClick={() => setMobileLightMenuOpen((v) => !v)}
            className="flex h-8 items-center gap-1.5 rounded-full border border-white/18 bg-zinc-950/72 pl-2.5 pr-2.5 text-[11px] font-medium text-white/95 backdrop-blur-2xl shadow-lg cursor-pointer focus:outline-none"
          >
            <span
              title={isConnected ? 'Terhubung' : 'Offline'}
              className={`inline-flex h-1.5 w-1.5 rounded-full ${
                isConnected ? 'bg-emerald-400' : 'bg-zinc-500'
              }`}
            />
            {LIGHT_ICON[lightMode]}
            <span className="max-w-[92px] truncate">{activeLightLabel}</span>
            <ChevronDown
              className={`h-3 w-3 text-white/65 transition-transform ${
                mobileLightMenuOpen ? 'rotate-180' : ''
              }`}
              strokeWidth={1.8}
            />
          </button>

          {mobileLightMenuOpen && !hideTop && (
            <div className="rin-anim-pill-pop absolute left-0 top-10 z-40 flex w-44 flex-col gap-0.5 rounded-2xl border border-white/16 bg-zinc-950/92 p-1.5 shadow-2xl backdrop-blur-2xl">
              {STUDIO_LIGHT_MODES.map((mode) => (
                <button
                  key={mode.id}
                  type="button"
                  onClick={() => {
                    onSelectLightMode(mode.id);
                    setMobileLightMenuOpen(false);
                  }}
                  className={`flex items-center gap-2 rounded-xl px-3 py-2 text-left text-xs font-medium transition cursor-pointer ${
                    lightMode === mode.id
                      ? 'bg-white text-zinc-950'
                      : 'text-white/80 hover:bg-white/10 hover:text-white'
                  }`}
                >
                  {LIGHT_ICON[mode.id]}
                  <span>{mode.label}</span>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Desktop (md+): Inline 4-Mode Conservatory Lighting Switcher */}
        <div
          className={`hidden md:flex items-center gap-0.5 rounded-full border border-white/18 bg-zinc-950/72 p-1 backdrop-blur-2xl shadow-lg ${
            hideTop ? 'pointer-events-none' : 'pointer-events-auto'
          }`}
        >
          <span
            title={isConnected ? 'Terhubung' : 'Offline'}
            className={`ml-2 mr-1.5 inline-flex h-1.5 w-1.5 rounded-full ${
              isConnected ? 'bg-emerald-400' : 'bg-zinc-500'
            }`}
          />
          {STUDIO_LIGHT_MODES.map((mode) => (
            <button
              key={mode.id}
              type="button"
              onClick={() => onSelectLightMode(mode.id)}
              className={`flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium transition-all cursor-pointer focus:outline-none ${
                lightMode === mode.id
                  ? 'bg-white text-zinc-950 shadow-xs'
                  : 'text-white/75 hover:bg-white/12 hover:text-white'
              }`}
            >
              {LIGHT_ICON[mode.id]}
              <span>{mode.label.replace(/\s+(Sun|Hour)$/, '')}</span>
            </button>
          ))}
        </div>

        {/* Right Compact Controls: 360° Orbit / Reset + Voice + Mood + Camera */}
        <div
          className={`flex flex-col items-end gap-1.5 ${
            hideTop ? 'pointer-events-none' : 'pointer-events-auto'
          }`}
        >
          <div className="flex items-center justify-end gap-1 sm:gap-1.5">
            <button
              type="button"
              onClick={() => {
                if (isRotatedFromFront) {
                  sceneRef.current?.resetOrbitToFront();
                } else {
                  sceneRef.current?.playInteractivePose('spin', true);
                }
              }}
              title={isRotatedFromFront ? `Kembali ke depan 0° (${orbitDeg}°)` : 'Putar Turntable 360°'}
              className={`flex h-8 items-center justify-center gap-1.5 rounded-full border px-2.5 text-[11px] font-medium backdrop-blur-2xl transition cursor-pointer focus:outline-none shadow-lg ${
                isRotatedFromFront
                  ? 'border-white bg-white text-zinc-950 hover:bg-zinc-200'
                  : 'border-white/18 bg-zinc-950/72 text-white/90 hover:bg-zinc-950/88 hover:text-white'
              }`}
            >
              {isRotatedFromFront ? (
                <>
                  <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.7} />
                  <span className="hidden sm:inline">Reset 0°</span>
                </>
              ) : (
                <>
                  <Orbit className="h-3.5 w-3.5" strokeWidth={1.7} />
                  <span className="hidden lg:inline">360°</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={onTestVoice}
              title="Putar sampel suara Haerin"
              className="flex h-8 w-8 sm:w-auto items-center justify-center sm:gap-1.5 rounded-full border border-white/18 bg-zinc-950/72 sm:px-3 text-[11px] font-medium text-white/90 backdrop-blur-2xl transition hover:bg-zinc-950/88 hover:text-white shadow-lg cursor-pointer focus:outline-none"
            >
              <AudioLines className="h-3.5 w-3.5 text-white/85" strokeWidth={1.7} />
              <span className="hidden sm:inline">Suara</span>
            </button>

            <button
              type="button"
              onClick={onCycleEmotion}
              title="Ekspresi wajah"
              className="hidden sm:flex h-8 items-center gap-2 rounded-full border border-white/18 bg-zinc-950/72 px-3 text-[11px] font-medium text-white/95 backdrop-blur-2xl transition hover:bg-zinc-950/88 shadow-lg cursor-pointer focus:outline-none"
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

            {/* Mobile (< lg): 1-tap Camera Framing Cycle */}
            <button
              type="button"
              onClick={cycleCameraMobile}
              title={`Kamera: ${CAMERA_OPTIONS.find((c) => c.id === cameraPreset)?.label ?? 'Portrait'}`}
              className="flex lg:hidden h-8 w-8 items-center justify-center rounded-full border border-white/18 bg-zinc-950/72 text-white/90 backdrop-blur-2xl transition hover:bg-zinc-950/88 hover:text-white shadow-lg cursor-pointer focus:outline-none"
            >
              <Focus className="h-3.5 w-3.5" strokeWidth={1.7} />
            </button>

            {/* Desktop (lg+): 3-Way Camera Segmented Control */}
            <div className="hidden lg:flex h-8 items-center gap-0.5 rounded-full border border-white/18 bg-zinc-950/72 p-0.5 backdrop-blur-2xl shadow-lg">
              <Focus className="ml-2 mr-0.5 h-3.5 w-3.5 text-white/55" strokeWidth={1.65} />
              {CAMERA_OPTIONS.map((cam) => (
                <button
                  key={cam.id}
                  type="button"
                  onClick={() => onSelectCameraPreset(cam.id)}
                  className={`rounded-full px-2.5 py-1 text-[11px] font-medium transition cursor-pointer focus:outline-none ${
                    cameraPreset === cam.id
                      ? 'bg-white text-zinc-950'
                      : 'text-white/70 hover:text-white'
                  }`}
                >
                  {cam.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => {
                setMobileLightMenuOpen(false);
                setTopBarOpen(false);
              }}
              title="Sembunyikan bar atas"
              className="flex h-8 w-8 items-center justify-center rounded-full border border-white/18 bg-zinc-950/72 text-white/75 backdrop-blur-2xl transition hover:bg-zinc-950/88 hover:text-white shadow-lg cursor-pointer focus:outline-none"
            >
              <ChevronUp className="h-3.5 w-3.5" strokeWidth={1.7} />
            </button>
          </div>

          {autoplayBlocked && (
            <button
              type="button"
              onClick={onUnlockAudio}
              className="rin-anim-pill-pop flex items-center gap-1.5 rounded-full border border-amber-300/40 bg-black/75 px-3 py-1.5 text-xs font-medium text-amber-200 hover:bg-black/90 backdrop-blur-xl cursor-pointer focus:outline-none"
            >
              <VolumeX className="h-3.5 w-3.5" strokeWidth={1.7} />
              <span>Aktifkan Suara</span>
            </button>
          )}
        </div>
      </div>

      {/* Animated Floating Reaction Toast */}
      {interactionToast && (
        <div className="pointer-events-none absolute bottom-20 left-1/2 -translate-x-1/2 z-20 max-w-[90vw]">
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
        <div className="pointer-events-none absolute bottom-[4.75rem] sm:bottom-[5rem] left-1/2 w-[min(92%,540px)] -translate-x-1/2 px-2 z-20">
          {interimSpeech && (
            <div className="mb-1.5 flex justify-center">
              <div className="rin-anim-caption-in flex items-center gap-1.5 rounded-full border border-white/15 bg-black/72 px-3.5 py-1 text-xs text-white/90 shadow-lg backdrop-blur-xl">
                <Mic className="h-3 w-3 text-emerald-400 shrink-0" strokeWidth={1.8} />
                <span className="truncate max-w-[78vw]">{interimSpeech}</span>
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
          className="rin-anim-pill-pop pointer-events-auto absolute bottom-[4.75rem] right-3 sm:bottom-20 sm:right-4 z-20 flex items-center gap-1.5 rounded-full border border-white/12 bg-black/50 px-3 py-1.5 text-[11px] font-medium text-white/75 opacity-75 shadow-lg backdrop-blur-xl transition hover:opacity-100 hover:bg-black/75 hover:text-white cursor-pointer focus:outline-none"
        >
          <MessageSquareText className="h-3.5 w-3.5" strokeWidth={1.7} />
          <span>Teks</span>
        </button>
      )}
    </div>
  );
};
