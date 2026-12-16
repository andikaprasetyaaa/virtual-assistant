import React, { useRef } from 'react';
import { Activity, Layers, Orbit, Upload, Volume2, X } from 'lucide-react';
import { HAERIN_STYLES, type HaerinStyleId } from '../avatar/HaerinCustom3DEngine';
import type { AvatarAnimation, AvatarEmotion, VoiceOption } from '../types/assistant';

interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
  activeStyleId: HaerinStyleId;
  voices: VoiceOption[];
  selectedVoice: string;
  onSelectVoice: (voiceId: string) => void;
  onTestVoice: () => void;
  onSelectStyle: (id: HaerinStyleId) => void;
  onUploadGlb: (file: File) => void;
  onTestExpression: (emotion: AvatarEmotion, animation: AvatarAnimation) => void;
  onSpin360?: () => void;
}

const TEST_EXPRESSIONS: Array<{
  label: string;
  emotion: AvatarEmotion;
  animation: AvatarAnimation;
}> = [
  { label: 'Warm Smile', emotion: 'warm', animation: 'tilt' },
  { label: 'Critical Pushback', emotion: 'skeptical', animation: 'shake_head' },
  { label: 'Thinking Gaze', emotion: 'thinking', animation: 'tilt' },
  { label: 'Happy Smile', emotion: 'happy', animation: 'nod' },
  { label: 'Surprised', emotion: 'surprised', animation: 'lean_in' },
  { label: 'Concerned', emotion: 'concerned', animation: 'lean_in' },
  { label: 'Proud', emotion: 'proud', animation: 'clap' },
  { label: 'Calm Neutral', emotion: 'neutral', animation: 'idle' },
];

export const SettingsModal: React.FC<SettingsModalProps> = ({
  open,
  onClose,
  activeStyleId,
  voices,
  selectedVoice,
  onSelectVoice,
  onTestVoice,
  onSelectStyle,
  onUploadGlb,
  onTestExpression,
  onSpin360,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/65 p-2.5 sm:p-4 backdrop-blur-sm">
      <div className="w-full max-w-xl rounded-3xl border border-white/12 bg-zinc-950/95 p-4 sm:p-6 shadow-2xl max-h-[88dvh] overflow-y-auto">
        <div className="flex items-center justify-between">
          <h2 className="text-sm sm:text-base font-semibold text-white">
            Pengaturan Karakter &amp; Suara Haerin
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl p-1.5 text-slate-400 hover:bg-white/10 hover:text-white cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Custom 3D 360° Haerin Character Gallery + Custom .glb Upload */}
        <div className="mt-5 space-y-2.5">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-400">
              <Layers className="h-3.5 w-3.5 text-white/70" strokeWidth={1.7} />
              <span>Karakter 360° Haerin Conservatory</span>
            </div>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="flex items-center gap-1 rounded-xl border border-white/15 bg-white/5 px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:bg-white/10 cursor-pointer"
            >
              <Upload className="h-3 w-3" />
              Upload .GLB / Portrait
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".glb,.gltf,.png,.jpg,.jpeg,.webp"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) onUploadGlb(file);
                e.target.value = '';
              }}
            />
          </div>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            {HAERIN_STYLES.map((style) => (
              <button
                key={style.id}
                type="button"
                onClick={() => onSelectStyle(style.id)}
                className={`group flex items-center gap-3 overflow-hidden rounded-2xl border p-2 text-left transition cursor-pointer ${
                  activeStyleId === style.id
                    ? 'border-white ring-1 ring-white/50 bg-white/10'
                    : 'border-white/10 bg-white/[0.03] hover:border-white/25'
                }`}
              >
                <div className="h-16 w-16 shrink-0 overflow-hidden rounded-xl bg-slate-900">
                  <img
                    src={style.thumbUrl}
                    alt={style.name}
                    className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                  />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-semibold text-white">{style.name}</p>
                  <p className="mt-0.5 line-clamp-2 text-[10px] leading-tight text-slate-400">
                    {style.subtitle}
                  </p>
                </div>
              </button>
            ))}
            {onSpin360 && (
              <button
                type="button"
                onClick={() => {
                  onSpin360();
                  onClose();
                }}
                className="flex items-center justify-center gap-2 rounded-2xl border border-white/12 bg-white/[0.04] p-3 text-xs font-medium text-zinc-200 hover:border-white/30 hover:bg-white/10 transition cursor-pointer"
              >
                <Orbit className="h-4 w-4 text-white/80" />
                <span>Preview Putar 360°</span>
              </button>
            )}
          </div>
        </div>

        {/* Local VoxCPM2 48kHz Natural Bahasa Indonesia Cute Asian Female Voice Picker */}
        <div className="mt-5 space-y-2.5">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-400">
              <Volume2 className="h-3.5 w-3.5 text-white/70" strokeWidth={1.7} />
              <span>Suara Natural Bahasa Indonesia (Nada Haerin)</span>
            </div>
            <button
              type="button"
              onClick={onTestVoice}
              className="flex items-center gap-1 rounded-full bg-white px-3.5 py-1 text-xs font-medium text-zinc-950 hover:bg-zinc-200 cursor-pointer"
            >
              <Volume2 className="h-3.5 w-3.5" />
              Test Suara
            </button>
          </div>
          <select
            value={selectedVoice}
            onChange={(e) => onSelectVoice(e.target.value)}
            className="w-full rounded-2xl border border-white/12 bg-zinc-900 px-3.5 py-2.5 text-sm text-white outline-none focus:border-white/40"
          >
            {voices.map((v) => (
              <option key={v.id} value={v.id}>
                {v.label}
              </option>
            ))}
          </select>
          <p className="text-[11px] text-zinc-400">
            Suara neural lembut Bahasa Indonesia yang disesuaikan dengan intonasi, jeda tenang,
            dan warna vokal ala Haerin — aktif otomatis di web hosting Cloudflare maupun lokal.
          </p>
        </div>

        {/* Live Anime Expression Tester */}
        <div className="mt-5 space-y-2.5">
          <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-zinc-400">
            <Activity className="h-3.5 w-3.5 text-white/70" strokeWidth={1.7} />
            <span>Preview Ekspresi (Gerakan Tubuh &amp; Tangan Berjalan Otomatis)</span>
          </div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {TEST_EXPRESSIONS.map((item) => (
              <button
                key={item.label}
                type="button"
                onClick={() => onTestExpression(item.emotion, item.animation)}
                className="rounded-xl border border-white/10 bg-white/5 px-2.5 py-2 text-xs text-zinc-200 hover:border-white/30 hover:bg-white/12 transition cursor-pointer"
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};
