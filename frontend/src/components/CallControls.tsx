import React, { useState } from 'react';
import {
  Camera,
  Hand,
  Mic,
  MicOff,
  PanelRight,
  Send,
  Settings,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { CameraPreset } from '../types/assistant';

interface CallControlsProps {
  isRecording: boolean;
  isSpeaking: boolean;
  isThinking: boolean;
  voiceEnabled: boolean;
  cameraPreset: CameraPreset;
  drawerOpen: boolean;
  onToggleMic: () => void;
  onInterrupt: () => void;
  onToggleVoice: () => void;
  onCycleCamera: () => void;
  onToggleDrawer: () => void;
  onOpenSettings: () => void;
  onSendText: (text: string) => void;
}

export const CallControls: React.FC<CallControlsProps> = ({
  isRecording,
  isSpeaking,
  isThinking,
  voiceEnabled,
  cameraPreset,
  drawerOpen,
  onToggleMic,
  onInterrupt,
  onToggleVoice,
  onCycleCamera,
  onToggleDrawer,
  onOpenSettings,
  onSendText,
}) => {
  const [draft, setDraft] = useState('');

  const submit = (ev: React.FormEvent) => {
    ev.preventDefault();
    const cleaned = draft.trim();
    if (!cleaned) return;
    onSendText(cleaned);
    setDraft('');
  };

  return (
    <div className="pointer-events-none absolute bottom-4 left-4 right-4 z-20 flex justify-center">
      <div className="pointer-events-auto flex w-full max-w-3xl flex-wrap items-center gap-2 rounded-3xl border border-white/12 bg-slate-950/78 p-2.5 shadow-2xl backdrop-blur-2xl">
        {/* Mic Talk Button */}
        <button
          type="button"
          onClick={onToggleMic}
          title={isRecording ? 'Stop Bicara' : 'Bicara ke Rin (Voice Call)'}
          className={`relative flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl transition-all cursor-pointer ${
            isRecording
              ? 'bg-rose-500 text-white shadow-lg shadow-rose-500/40'
              : 'bg-violet-600 text-white hover:bg-violet-500 shadow-lg shadow-violet-600/30'
          }`}
        >
          {isRecording && (
            <span className="animate-pulse-ring absolute inset-0 rounded-2xl border-2 border-rose-300" />
          )}
          {isRecording ? <MicOff className="h-5 w-5" /> : <Mic className="h-5 w-5" />}
        </button>

        {/* Barge-in Interrupt (visible while Rin is speaking/thinking) */}
        {(isSpeaking || isThinking) && (
          <button
            type="button"
            onClick={onInterrupt}
            title="Potong / Interrupt (Barge-In)"
            className="flex h-11 items-center gap-1.5 rounded-2xl border border-amber-400/40 bg-amber-500/20 px-3 text-xs font-semibold text-amber-200 hover:bg-amber-500/30 transition cursor-pointer"
          >
            <Hand className="h-4 w-4" />
            <span className="hidden sm:inline">Interrupt</span>
          </button>
        )}

        {/* Quick Text Input Inside Call Bar */}
        <form onSubmit={submit} className="flex flex-1 items-center gap-2 min-w-[180px]">
          <input
            type="text"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="Ngobrol, minta breakdown tugas, atau uji deadline kamu…"
            className="h-11 w-full rounded-2xl border border-white/10 bg-white/5 px-4 text-sm text-white placeholder-slate-400 outline-none focus:border-violet-400/60 focus:bg-white/10 transition"
          />
          <button
            type="submit"
            disabled={!draft.trim()}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-white/10 text-white hover:bg-violet-600 disabled:opacity-40 transition cursor-pointer"
            title="Kirim"
          >
            <Send className="h-4 w-4" />
          </button>
        </form>

        {/* Secondary Call Studio Controls */}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onToggleVoice}
            title={voiceEnabled ? 'Matikan Suara Neural' : 'Aktifkan Suara Neural'}
            className={`flex h-10 w-10 items-center justify-center rounded-xl border transition cursor-pointer ${
              voiceEnabled
                ? 'border-white/10 bg-white/5 text-slate-200 hover:bg-white/10'
                : 'border-rose-500/40 bg-rose-500/15 text-rose-300'
            }`}
          >
            {voiceEnabled ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />}
          </button>

          <button
            type="button"
            onClick={onCycleCamera}
            title={`Kamera: ${cameraPreset === 'orbit' ? 'Full View' : cameraPreset === 'closeup' ? 'Close-Up' : 'Portrait'}`}
            className="flex h-10 items-center gap-1 rounded-xl border border-white/10 bg-white/5 px-2.5 text-xs text-slate-200 hover:bg-white/10 transition cursor-pointer"
          >
            <Camera className="h-4 w-4" />
            <span className="hidden md:inline">
              {cameraPreset === 'orbit' ? 'Full View' : cameraPreset === 'closeup' ? 'Close-Up' : 'Portrait'}
            </span>
          </button>

          <button
            type="button"
            onClick={onOpenSettings}
            title="Voice & Live2D Studio Settings"
            className="flex h-10 w-10 items-center justify-center rounded-xl border border-white/10 bg-white/5 text-slate-200 hover:bg-white/10 transition cursor-pointer"
          >
            <Settings className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={onToggleDrawer}
            title={drawerOpen ? 'Tutup Workspace Panel' : 'Buka Workspace Panel'}
            className={`flex h-10 w-10 items-center justify-center rounded-xl border transition cursor-pointer ${
              drawerOpen
                ? 'border-violet-400/50 bg-violet-500/20 text-violet-200'
                : 'border-white/10 bg-white/5 text-slate-200 hover:bg-white/10'
            }`}
          >
            <PanelRight className="h-4 w-4" />
          </button>
        </div>
      </div>
    </div>
  );
};
