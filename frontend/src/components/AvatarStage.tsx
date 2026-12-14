import React, { useEffect, useRef, useState } from 'react';
import { Loader2, Orbit, Sparkles, Video, Volume2, VolumeX } from 'lucide-react';
import {
  HaerinCustom3DEngine,
  HAERIN_STYLES,
  INTERACTIVE_POSES,
  type HaerinStyleId,
  type HaerinStyleMeta,
  type InteractivePoseId,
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
  assistantName: string;
  emotion: AvatarEmotion;
  animationSignal: { anim: AvatarAnimation; seq: number };
  isThinking: boolean;
  isSpeaking: boolean;
  isConnected: boolean;
  autoplayBlocked: boolean;
  cameraPreset: CameraPreset;
  activeStyleId: HaerinStyleId;
  subtitle: string;
  interimSpeech: string;
  engineLabel: string;
  sampleLipSync: () => LipSyncFrame;
  sceneRef: React.MutableRefObject<HaerinCustom3DEngine | null>;
  onStyleInfo: (style: HaerinStyleMeta) => void;
  onSelectStyle: (id: HaerinStyleId) => void;
  onSelectCameraPreset: (preset: CameraPreset) => void;
  onPlayPose: (pose: InteractivePoseId) => void;
  onUploadGlb: (file: File) => void;
  onUnlockAudio: () => void;
  onTestVoice: () => void;
  onCycleEmotion: () => void;
}

export const AvatarStage: React.FC<AvatarStageProps> = ({
  assistantName,
  emotion,
  animationSignal,
  isThinking,
  isSpeaking,
  isConnected,
  autoplayBlocked,
  cameraPreset,
  activeStyleId,
  subtitle,
  interimSpeech,
  engineLabel,
  sampleLipSync,
  sceneRef,
  onStyleInfo,
  onSelectStyle,
  onSelectCameraPreset,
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
  const [interactionToast, setInteractionToast] = useState('');
  const [dragOver, setDragOver] = useState(false);
  const toastTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const el = mountRef.current;
    if (!el) return;
    const engine = new HaerinCustom3DEngine(
      el,
      () => sampleLipSyncRef.current(),
      {
        onStyleChanged: (style) => onStyleInfoRef.current(style),
        onLoadingChange: (isLoading) => setLoading(isLoading),
        onInteractionToast: (msg) => {
          setInteractionToast(msg);
          if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
          toastTimerRef.current = window.setTimeout(() => setInteractionToast(''), 2800);
        },
      },
      activeStyleId,
      cameraPreset,
    );
    sceneRef.current = engine;
    return () => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
      engine.dispose();
      sceneRef.current = null;
    };
  }, [sceneRef]);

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
        <div className="pointer-events-auto flex flex-col gap-2">
          <div className="flex items-center gap-2.5 rounded-2xl border border-white/10 bg-slate-950/65 px-3.5 py-2 backdrop-blur-xl shadow-lg">
            <div className="relative flex h-2.5 w-2.5">
              {isConnected && (
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
              )}
              <span
                className={`relative inline-flex h-2.5 w-2.5 rounded-full ${
                  isConnected ? 'bg-emerald-400' : 'bg-rose-400'
                }`}
              />
            </div>
            <div>
              <div className="flex items-center gap-1.5 text-sm font-semibold tracking-tight text-white">
                <Video className="h-3.5 w-3.5 text-violet-400" />
                <span>{assistantName} Live2D Studio</span>
              </div>
              <p className="text-[11px] text-slate-400">{engineLabel}</p>
            </div>
          </div>

          {/* Custom 3D 360° Haerin Character Switcher */}
          <div className="flex flex-wrap items-center gap-1 rounded-2xl border border-white/10 bg-slate-950/65 p-1 backdrop-blur-xl">
            {HAERIN_STYLES.map((style) => (
              <button
                key={style.id}
                type="button"
                onClick={() => onSelectStyle(style.id)}
                className={`rounded-xl px-2.5 py-1 text-[11px] font-medium transition cursor-pointer ${
                  activeStyleId === style.id
                    ? 'bg-violet-600 text-white shadow'
                    : 'text-slate-300 hover:bg-white/10 hover:text-white'
                }`}
              >
                {style.name}
              </button>
            ))}
          </div>
        </div>

        {/* Right HUD: Live Emotion + 360° Camera Presets + LFM3 Voice Test */}
        <div className="pointer-events-auto flex flex-col items-end gap-2">
          <div className="flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              onClick={onTestVoice}
              className="flex items-center gap-1.5 rounded-full border border-violet-400/40 bg-violet-600/80 px-3 py-1.5 text-xs font-medium text-white hover:bg-violet-500 backdrop-blur-xl shadow cursor-pointer transition"
              title="Dengar suara natural 48kHz Bahasa Indonesia Rin (VoxCPM2 MLX) sekarang"
            >
              <Volume2 className="h-3.5 w-3.5" />
              <span>Test Suara</span>
            </button>

            <button
              type="button"
              onClick={onCycleEmotion}
              title="Klik untuk preview ekspresi wajah Haerin secara langsung"
              className={`flex items-center gap-2 rounded-full border px-3.5 py-1.5 text-xs font-medium backdrop-blur-xl transition-all duration-300 hover:brightness-125 cursor-pointer ${badge.color}`}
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

          <span className="pointer-events-none pr-1 text-[10px] text-slate-400/85">
            Klik kepala (headpat) · Klik badan (pose) · Geser 2.5D parallax
          </span>

          {autoplayBlocked && (
            <button
              type="button"
              onClick={onUnlockAudio}
              className="flex items-center gap-1.5 rounded-xl border border-amber-400/60 bg-amber-500/25 px-3 py-1.5 text-xs font-semibold text-amber-100 hover:bg-amber-500/40 backdrop-blur-xl animate-pulse cursor-pointer"
            >
              <VolumeX className="h-3.5 w-3.5" />
              <span>Browser menahan suara — Klik untuk Aktifkan Suara Rin</span>
            </button>
          )}
        </div>
      </div>

      {/* Left Interactive Anime Motion & Reaction Dock */}
      <div className="pointer-events-auto absolute left-4 top-1/2 -translate-y-1/2 hidden sm:flex flex-col gap-1.5 rounded-2xl border border-white/10 bg-slate-950/60 p-1.5 backdrop-blur-xl shadow-xl">
        {INTERACTIVE_POSES.map((pose) => (
          <button
            key={pose.id}
            type="button"
            onClick={() => onPlayPose(pose.id)}
            className="flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-[11px] font-medium text-slate-200 hover:bg-violet-500/25 hover:text-white transition cursor-pointer"
            title={`Animasi interaktif: ${pose.label}`}
          >
            <span>{pose.emoji}</span>
            <span>{pose.label}</span>
          </button>
        ))}
      </div>

      {/* Floating 3D Touch / Pose Reaction Toast (cleanly above bottom bar — never blocks Haerin's head/beanie!) */}
      {interactionToast && (
        <div className="pointer-events-none absolute bottom-24 left-1/2 -translate-x-1/2 z-20">
          <div className="rounded-full border border-pink-400/40 bg-slate-950/85 px-4 py-1.5 text-xs font-medium text-pink-100 shadow-2xl backdrop-blur-xl">
            {interactionToast}
          </div>
        </div>
      )}

      {/* Live Closed Captions / Interim Speech Overlay */}
      {(subtitle || interimSpeech) && (
        <div className="pointer-events-none absolute bottom-[5.25rem] left-1/2 w-[min(88%,560px)] -translate-x-1/2 px-3">
          {interimSpeech && (
            <div className="mb-1.5 flex justify-center">
              <div className="rounded-full border border-emerald-400/30 bg-emerald-950/75 px-3.5 py-1 text-xs text-emerald-200 backdrop-blur-lg">
                🎤 {interimSpeech}
              </div>
            </div>
          )}
          {subtitle && (
            <div className="rounded-2xl border border-white/12 bg-slate-950/76 px-4 py-2 text-center text-xs leading-relaxed text-slate-100 shadow-2xl backdrop-blur-xl">
              {subtitle.length > 260 ? `${subtitle.slice(0, 260)}…` : subtitle}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
