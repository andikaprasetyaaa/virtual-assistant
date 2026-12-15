import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AudioLines,
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  Focus,
  Lamp,
  Loader2,
  MessageSquareText,
  Mic,
  Sun,
  Sunset,
  VolumeX,
  X,
} from 'lucide-react';
import {
  HaerinCustom3DEngine,
  type HaerinStyleId,
} from '../avatar/HaerinCustom3DEngine';
import { Vrm3DHaerinEngine } from '../avatar/Vrm3DHaerinEngine';
import {
  LIVE2D_STYLES,
  STUDIO_LIGHT_MODES,
  VRM_STYLES,
  getStyleMeta,
  getStyleMode,
  isVrmStyleId,
  type AvatarEngineController,
  type AvatarRenderMode,
  type AvatarStyleId,
  type AvatarStyleMeta,
  type StudioLightMode,
  type VrmStyleId,
} from '../avatar/types';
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
  studio: <Lamp className="h-3.5 w-3.5 text-white/80" strokeWidth={1.7} />,
  daylight: <Sun className="h-3.5 w-3.5 text-amber-200" strokeWidth={1.7} />,
  sunset: <Sunset className="h-3.5 w-3.5 text-orange-300" strokeWidth={1.7} />,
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
  activeStyleId: AvatarStyleId;
  lightMode: StudioLightMode;
  zenMode: boolean;
  subtitle: string;
  interimSpeech: string;
  pendingCustomFile: { file: File; seq: number } | null;
  sampleLipSync: () => LipSyncFrame;
  sceneRef: React.MutableRefObject<AvatarEngineController | null>;
  onStyleInfo: (style: AvatarStyleMeta) => void;
  onSelectStyle: (id: AvatarStyleId) => void;
  onSelectCameraPreset: (preset: CameraPreset) => void;
  onCycleLightMode: () => void;
  onToggleZenMode: () => void;
  onUploadAvatarFile: (file: File) => void;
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
  pendingCustomFile,
  sampleLipSync,
  sceneRef,
  onStyleInfo,
  onSelectStyle,
  onSelectCameraPreset,
  onCycleLightMode,
  onToggleZenMode,
  onUploadAvatarFile,
  onUnlockAudio,
  onTestVoice,
  onCycleEmotion,
}) => {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const sampleLipSyncRef = useRef(sampleLipSync);
  sampleLipSyncRef.current = sampleLipSync;
  const onStyleInfoRef = useRef(onStyleInfo);
  onStyleInfoRef.current = onStyleInfo;

  const renderMode: AvatarRenderMode = getStyleMode(activeStyleId);
  const activeStyleIdRef = useRef(activeStyleId);
  activeStyleIdRef.current = activeStyleId;
  const cameraPresetRef = useRef(cameraPreset);
  cameraPresetRef.current = cameraPreset;
  const lightModeRef = useRef(lightMode);
  lightModeRef.current = lightMode;
  const emotionRef = useRef(emotion);
  emotionRef.current = emotion;
  const isThinkingRef = useRef(isThinking);
  isThinkingRef.current = isThinking;
  const isListeningRef = useRef(isListening);
  isListeningRef.current = isListening;
  const lastHandledFileSeqRef = useRef(0);

  const [loading, setLoading] = useState(true);
  const [topBarOpen, setTopBarOpen] = useState(true);
  const [mobileStyleMenuOpen, setMobileStyleMenuOpen] = useState(false);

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

  // Mount either True 3D VRM Engine (default) or Live2D 2.5D Engine cleanly on renderMode change!
  useEffect(() => {
    const el = mountRef.current;
    if (!el) return;

    const showToast = (msg: string) => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
      if (toastUnmountRef.current) window.clearTimeout(toastUnmountRef.current);
      setToastClosing(false);
      setInteractionToast(msg);
      toastTimerRef.current = window.setTimeout(() => {
        dismissReactionToast();
      }, 2500);
    };

    let engine: AvatarEngineController;
    if (renderMode === '3d') {
      const initialVrm: VrmStyleId = isVrmStyleId(activeStyleIdRef.current)
        ? activeStyleIdRef.current
        : 'vrm_noir';
      engine = new Vrm3DHaerinEngine(
        el,
        () => sampleLipSyncRef.current(),
        {
          onStyleChanged: (style) => onStyleInfoRef.current(style),
          onLoadingChange: (isLoading) => setLoading(isLoading),
          onInteractionToast: showToast,
        },
        initialVrm,
        cameraPresetRef.current,
        lightModeRef.current,
      );
    } else {
      const initial2d: HaerinStyleId = !isVrmStyleId(activeStyleIdRef.current)
        ? (activeStyleIdRef.current as HaerinStyleId)
        : 'haerin_star';
      const l2d = new HaerinCustom3DEngine(
        el,
        () => sampleLipSyncRef.current(),
        {
          onStyleChanged: (style) => onStyleInfoRef.current(getStyleMeta(style.id)),
          onLoadingChange: (isLoading) => setLoading(isLoading),
          onInteractionToast: showToast,
        },
        initial2d,
        cameraPresetRef.current,
        lightModeRef.current,
      );
      engine = {
        setStyle: (id) => l2d.setStyle((isVrmStyleId(id) ? 'haerin_star' : id) as HaerinStyleId),
        loadCustomFile: (file) => l2d.loadCustomFile(file),
        setLightMode: (m) => l2d.setLightMode(m),
        setEmotion: (em) => l2d.setEmotion(em),
        setThinking: (t) => l2d.setThinking(t),
        setListening: (l) => l2d.setListening(l),
        triggerAnimation: (a) => l2d.triggerAnimation(a),
        setCameraPreset: (p, imm) => l2d.setCameraPreset(p, imm),
        dispose: () => l2d.dispose(),
      };
    }

    engine.setEmotion(emotionRef.current);
    engine.setThinking(isThinkingRef.current);
    engine.setListening(isListeningRef.current);
    sceneRef.current = engine;

    return () => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
      if (toastUnmountRef.current) window.clearTimeout(toastUnmountRef.current);
      if (captionTimerRef.current) window.clearTimeout(captionTimerRef.current);
      if (captionUnmountRef.current) window.clearTimeout(captionUnmountRef.current);
      engine.dispose();
      sceneRef.current = null;
    };
  }, [renderMode, sceneRef, dismissReactionToast]);

  // Apply custom dropped/uploaded .vrm or portrait file once the right engine is active!
  useEffect(() => {
    if (!pendingCustomFile || pendingCustomFile.seq === lastHandledFileSeqRef.current) return;
    const isVrmFile = /\.vrm$/i.test(pendingCustomFile.file.name);
    if ((isVrmFile && renderMode === '3d') || (!isVrmFile && renderMode === '2d')) {
      lastHandledFileSeqRef.current = pendingCustomFile.seq;
      void sceneRef.current?.loadCustomFile(pendingCustomFile.file);
    }
  }, [pendingCustomFile, renderMode, sceneRef]);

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
  const activeStyleMeta = getStyleMeta(activeStyleId);
  const currentModeStyles = renderMode === '3d' ? VRM_STYLES : LIVE2D_STYLES;

  const cycleCameraMobile = () => {
    const idx = CAMERA_OPTIONS.findIndex((c) => c.id === cameraPreset);
    onSelectCameraPreset(CAMERA_OPTIONS[(idx + 1) % CAMERA_OPTIONS.length].id);
  };

  const handleSwitchMode = (target: AvatarRenderMode) => {
    if (target === renderMode) return;
    onSelectStyle(target === '3d' ? 'vrm_noir' : 'haerin_star');
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    const file = e.dataTransfer.files?.[0];
    if (file && /\.(vrm|png|jpe?g|webp)$/i.test(file.name)) {
      onUploadAvatarFile(file);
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
      {/* True 3D VRM / Live2D WebGL2 Canvas */}
      <div ref={mountRef} className="h-full w-full" />

      {dragOver && (
        <div className="pointer-events-none absolute inset-4 z-30 flex items-center justify-center rounded-3xl border border-dashed border-white/40 bg-black/55 backdrop-blur-sm">
          <p className="px-4 text-center text-sm font-medium text-white">
            Lepaskan model 3D (.vrm) atau portrait (.png / .jpg / .webp)
          </p>
        </div>
      )}

      {loading && (
        <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center bg-black/40 backdrop-blur-xs">
          <div className="flex items-center gap-2.5 rounded-full border border-white/15 bg-black/75 px-4 py-2 shadow-2xl">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-white/80" strokeWidth={1.8} />
            <span className="text-xs font-medium text-white/85">
              {renderMode === '3d' ? 'Memuat 3D VRM…' : 'Memuat Live2D…'}
            </span>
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
            setMobileStyleMenuOpen(false);
            onToggleZenMode();
          }}
          title={zenMode ? 'Tampilkan kontrol (H)' : 'Sembunyikan semua UI (H)'}
          className={`flex h-8 items-center gap-1.5 rounded-full border backdrop-blur-xl transition-all duration-300 cursor-pointer focus:outline-none ${
            zenMode
              ? 'w-8 justify-center border-white/15 bg-black/30 text-white/60 opacity-45 hover:opacity-100 hover:bg-black/65 hover:text-white'
              : 'w-8 justify-center md:w-auto md:px-2.5 border-white/12 bg-black/50 text-[11px] font-medium text-white/75 hover:bg-black/75 hover:text-white'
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

      {/* Responsive Collapsible Top HUD (1 crisp row on Galaxy S22 Ultra & iPhone, full pills on Desktop) */}
      <div
        className={`pointer-events-none absolute top-[max(0.75rem,env(safe-area-inset-top))] left-3 right-12 sm:top-4 sm:left-4 md:right-28 z-20 flex flex-wrap items-start justify-between gap-2 transition-all duration-400 ease-[cubic-bezier(0.22,1,0.36,1)] ${
          hideTop
            ? '-translate-y-6 opacity-0 blur-[4px]'
            : 'translate-y-0 opacity-100 blur-0'
        }`}
      >
        {/* Mobile (< md): Compact Dual-Mode Dropdown Pill */}
        <div className={`relative md:hidden ${hideTop ? 'pointer-events-none' : 'pointer-events-auto'}`}>
          <button
            type="button"
            onClick={() => setMobileStyleMenuOpen((v) => !v)}
            className="flex h-8 items-center gap-1.5 rounded-full border border-white/12 bg-black/55 pl-2.5 pr-2.5 text-[11px] font-medium text-white/90 backdrop-blur-2xl shadow-lg cursor-pointer focus:outline-none"
          >
            <span
              title={isConnected ? 'Terhubung' : 'Offline'}
              className={`inline-flex h-1.5 w-1.5 rounded-full ${
                isConnected ? 'bg-emerald-400' : 'bg-zinc-500'
              }`}
            />
            <span className="max-w-[96px] truncate">{activeStyleMeta.shortName}</span>
            <ChevronDown
              className={`h-3 w-3 text-white/55 transition-transform ${
                mobileStyleMenuOpen ? 'rotate-180' : ''
              }`}
              strokeWidth={1.8}
            />
          </button>

          {mobileStyleMenuOpen && !hideTop && (
            <div className="rin-anim-pill-pop absolute left-0 top-10 z-40 flex w-44 flex-col gap-0.5 rounded-2xl border border-white/12 bg-zinc-950/94 p-1.5 shadow-2xl backdrop-blur-2xl">
              <span className="px-2.5 pt-1 pb-0.5 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                3D VRM · 360°
              </span>
              {VRM_STYLES.map((style) => (
                <button
                  key={style.id}
                  type="button"
                  onClick={() => {
                    onSelectStyle(style.id);
                    setMobileStyleMenuOpen(false);
                  }}
                  className={`rounded-xl px-3 py-1.5 text-left text-xs font-medium transition cursor-pointer ${
                    activeStyleId === style.id
                      ? 'bg-white text-zinc-950'
                      : 'text-white/75 hover:bg-white/10 hover:text-white'
                  }`}
                >
                  {style.shortName}
                </button>
              ))}
              <div className="my-1 border-t border-white/10" />
              <span className="px-2.5 pt-0.5 pb-0.5 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                Live2D · 2.5D
              </span>
              {LIVE2D_STYLES.map((style) => (
                <button
                  key={style.id}
                  type="button"
                  onClick={() => {
                    onSelectStyle(style.id);
                    setMobileStyleMenuOpen(false);
                  }}
                  className={`rounded-xl px-3 py-1.5 text-left text-xs font-medium transition cursor-pointer ${
                    activeStyleId === style.id
                      ? 'bg-white text-zinc-950'
                      : 'text-white/75 hover:bg-white/10 hover:text-white'
                  }`}
                >
                  {style.shortName}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Desktop (md+): Monochrome 3D / 2D Toggle + Active Mode Style Pills */}
        <div
          className={`hidden md:flex items-center gap-0.5 rounded-full border border-white/12 bg-black/52 p-1 backdrop-blur-2xl shadow-lg ${
            hideTop ? 'pointer-events-none' : 'pointer-events-auto'
          }`}
        >
          <span
            title={isConnected ? 'Terhubung' : 'Offline'}
            className={`ml-2 mr-1 inline-flex h-1.5 w-1.5 rounded-full ${
              isConnected ? 'bg-emerald-400' : 'bg-zinc-500'
            }`}
          />
          <button
            type="button"
            onClick={() => handleSwitchMode('3d')}
            className={`rounded-full px-2.5 py-1 text-[11px] font-semibold tracking-wide transition cursor-pointer focus:outline-none ${
              renderMode === '3d'
                ? 'bg-white/18 text-white'
                : 'text-white/45 hover:text-white/85'
            }`}
          >
            3D
          </button>
          <button
            type="button"
            onClick={() => handleSwitchMode('2d')}
            className={`rounded-full px-2.5 py-1 text-[11px] font-semibold tracking-wide transition cursor-pointer focus:outline-none ${
              renderMode === '2d'
                ? 'bg-white/18 text-white'
                : 'text-white/45 hover:text-white/85'
            }`}
          >
            2D
          </button>
          <span className="mx-1 h-3.5 w-px bg-white/12" />
          {currentModeStyles.map((style) => (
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
              {style.shortName}
            </button>
          ))}
        </div>

        {/* Right Compact Controls: Adaptive Icon-Only on Mobile, Full Labels on Desktop */}
        <div
          className={`flex flex-col items-end gap-1.5 ${
            hideTop ? 'pointer-events-none' : 'pointer-events-auto'
          }`}
        >
          <div className="flex items-center justify-end gap-1 sm:gap-1.5">
            <button
              type="button"
              onClick={onCycleLightMode}
              title="Ganti pencahayaan studio"
              className="flex h-8 w-8 lg:w-auto items-center justify-center lg:gap-1.5 rounded-full border border-white/12 bg-black/52 lg:px-3 text-[11px] font-medium text-white/85 backdrop-blur-2xl transition hover:bg-black/72 hover:text-white cursor-pointer focus:outline-none"
            >
              {LIGHT_ICON[lightMode]}
              <span className="hidden lg:inline">
                {STUDIO_LIGHT_MODES.find((m) => m.id === lightMode)?.label ?? 'Studio'}
              </span>
            </button>

            <button
              type="button"
              onClick={onTestVoice}
              title="Putar sampel suara Rin"
              className="flex h-8 w-8 sm:w-auto items-center justify-center sm:gap-1.5 rounded-full border border-white/12 bg-black/52 sm:px-3 text-[11px] font-medium text-white/85 backdrop-blur-2xl transition hover:bg-black/72 hover:text-white cursor-pointer focus:outline-none"
            >
              <AudioLines className="h-3.5 w-3.5 text-white/80" strokeWidth={1.7} />
              <span className="hidden sm:inline">Suara</span>
            </button>

            <button
              type="button"
              onClick={onCycleEmotion}
              title="Ekspresi wajah"
              className="hidden sm:flex h-8 items-center gap-2 rounded-full border border-white/12 bg-black/52 px-3 text-[11px] font-medium text-white/90 backdrop-blur-2xl transition hover:bg-black/72 cursor-pointer focus:outline-none"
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
              className="flex lg:hidden h-8 w-8 items-center justify-center rounded-full border border-white/12 bg-black/52 text-white/80 backdrop-blur-2xl transition hover:bg-black/72 hover:text-white cursor-pointer focus:outline-none"
            >
              <Focus className="h-3.5 w-3.5" strokeWidth={1.7} />
            </button>

            {/* Desktop (lg+): 3-Way Camera Segmented Control */}
            <div className="hidden lg:flex h-8 items-center gap-0.5 rounded-full border border-white/12 bg-black/52 p-0.5 backdrop-blur-2xl">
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
              onClick={() => {
                setMobileStyleMenuOpen(false);
                setTopBarOpen(false);
              }}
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
