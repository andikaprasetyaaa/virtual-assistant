import React, { useState } from 'react';
import {
  ArrowUp,
  ChevronDown,
  MessageCircle,
  Mic,
  MicOff,
  PanelRight,
  SlidersHorizontal,
  Square,
  Volume2,
  VolumeX,
} from 'lucide-react';

interface CallControlsProps {
  isRecording: boolean;
  isSpeaking: boolean;
  isThinking: boolean;
  voiceEnabled: boolean;
  drawerOpen: boolean;
  zenMode: boolean;
  onToggleMic: () => void;
  onInterrupt: () => void;
  onToggleVoice: () => void;
  onToggleDrawer: () => void;
  onOpenSettings: () => void;
  onSendText: (text: string) => void;
}

export const CallControls: React.FC<CallControlsProps> = ({
  isRecording,
  isSpeaking,
  isThinking,
  voiceEnabled,
  drawerOpen,
  zenMode,
  onToggleMic,
  onInterrupt,
  onToggleVoice,
  onToggleDrawer,
  onOpenSettings,
  onSendText,
}) => {
  const [draft, setDraft] = useState('');
  const [barCollapsed, setBarCollapsed] = useState(false);

  const submit = (ev: React.FormEvent) => {
    ev.preventDefault();
    const cleaned = draft.trim();
    if (!cleaned) return;
    onSendText(cleaned);
    setDraft('');
  };

  return (
    <div
      className={`pointer-events-none absolute bottom-[max(0.75rem,env(safe-area-inset-bottom))] left-2.5 right-2.5 sm:bottom-4 sm:left-4 sm:right-4 z-20 flex justify-center transition-all duration-400 ease-[cubic-bezier(0.22,1,0.36,1)] ${
        zenMode ? 'translate-y-10 opacity-0 blur-[4px]' : 'translate-y-0 opacity-100 blur-0'
      }`}
    >
      {/* Collapsed Mini Floating Pill (when user hides bottom bar independently) */}
      {barCollapsed && !zenMode && (
        <div className="rin-anim-pill-pop pointer-events-auto flex items-center gap-1.5 rounded-full border border-white/12 bg-zinc-950/78 p-1.5 shadow-2xl backdrop-blur-md">
          <button
            type="button"
            onClick={onToggleMic}
            title={isRecording ? 'Stop Bicara' : 'Bicara ke Rin'}
            className={`relative flex h-9 w-9 items-center justify-center rounded-full transition-all cursor-pointer focus:outline-none ${
              isRecording
                ? 'bg-rose-500 text-white shadow-md shadow-rose-500/35'
                : 'bg-white text-zinc-950 hover:bg-zinc-200'
            }`}
          >
            {isRecording && (
              <span className="animate-pulse-ring absolute inset-0 rounded-full border-2 border-rose-300" />
            )}
            {isRecording ? (
              <MicOff className="h-4 w-4" strokeWidth={1.8} />
            ) : (
              <Mic className="h-4 w-4" strokeWidth={1.8} />
            )}
          </button>

          <button
            type="button"
            onClick={() => setBarCollapsed(false)}
            title="Tampilkan kolom chat"
            className="flex h-9 items-center gap-1.5 rounded-full px-3 text-xs font-medium text-white/80 transition hover:bg-white/10 hover:text-white cursor-pointer focus:outline-none"
          >
            <MessageCircle className="h-3.5 w-3.5" strokeWidth={1.7} />
            <span>Chat</span>
          </button>
        </div>
      )}

      {/* Full Minimalist Frosted Glass Dock (Mobile & Desktop Responsive) */}
      {!barCollapsed && (
        <div
          className={`pointer-events-auto flex w-full max-w-2xl items-center gap-1 sm:gap-1.5 rounded-full border border-white/12 bg-zinc-950/78 p-1 sm:p-1.5 shadow-2xl backdrop-blur-md transition-all duration-300 ${
            zenMode ? 'pointer-events-none' : ''
          }`}
        >
          {/* Minimalist High-Contrast Mic Button */}
          <button
            type="button"
            onClick={onToggleMic}
            title={isRecording ? 'Stop Bicara' : 'Bicara ke Rin (Voice Call)'}
            className={`relative flex h-9 w-9 sm:h-10 sm:w-10 shrink-0 items-center justify-center rounded-full transition-all cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-white/60 ${
              isRecording
                ? 'bg-rose-500 text-white shadow-lg shadow-rose-500/35'
                : 'bg-white text-zinc-950 hover:bg-zinc-200 shadow-sm'
            }`}
          >
            {isRecording && (
              <span className="animate-pulse-ring absolute inset-0 rounded-full border-2 border-rose-300" />
            )}
            {isRecording ? (
              <MicOff className="h-4 w-4" strokeWidth={1.8} />
            ) : (
              <Mic className="h-4 w-4" strokeWidth={1.8} />
            )}
          </button>

          {/* Barge-in Stop/Interrupt */}
          {(isSpeaking || isThinking) && (
            <button
              type="button"
              onClick={onInterrupt}
              title="Hentikan (Barge-In)"
              className="flex h-9 sm:h-10 shrink-0 items-center gap-1.5 rounded-full border border-white/15 bg-white/10 px-2.5 sm:px-3 text-xs font-medium text-white hover:bg-white/20 transition cursor-pointer focus:outline-none"
            >
              <Square className="h-3 w-3 fill-current" strokeWidth={1.8} />
              <span className="hidden sm:inline">Stop</span>
            </button>
          )}

          {/* Clean Borderless Text Input */}
          <form onSubmit={submit} className="flex flex-1 items-center gap-1 sm:gap-1.5 min-w-0">
            <input
              type="text"
              size={1}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder="Tanya Rin…"
              className="h-9 sm:h-10 w-full min-w-0 rounded-full bg-transparent px-2 sm:px-3.5 text-[13px] sm:text-sm text-white placeholder-white/40 outline-none"
            />
            <button
              type="submit"
              disabled={!draft.trim()}
              className={`flex h-7 w-7 sm:h-9 sm:w-9 shrink-0 items-center justify-center rounded-full transition-all cursor-pointer focus:outline-none ${
                draft.trim()
                  ? 'bg-white text-zinc-950 hover:bg-zinc-200'
                  : 'bg-white/8 text-white/30 cursor-not-allowed'
              }`}
              title="Kirim"
            >
              <ArrowUp className="h-3.5 w-3.5 sm:h-4 sm:w-4" strokeWidth={2} />
            </button>
          </form>

          <div className="mx-0.5 hidden sm:block h-5 w-px bg-white/10 shrink-0" />

          {/* Secondary Monochrome Controls */}
          <div className="flex items-center gap-0.5 sm:gap-1 shrink-0">
            <button
              type="button"
              onClick={onToggleVoice}
              title={voiceEnabled ? 'Matikan Suara' : 'Aktifkan Suara'}
              className={`flex h-7 w-7 sm:h-9 sm:w-9 items-center justify-center rounded-full transition cursor-pointer focus:outline-none ${
                voiceEnabled
                  ? 'text-white/75 hover:bg-white/10 hover:text-white'
                  : 'bg-rose-500/20 text-rose-300 hover:bg-rose-500/30'
              }`}
            >
              {voiceEnabled ? (
                <Volume2 className="h-3.5 w-3.5 sm:h-4 sm:w-4" strokeWidth={1.7} />
              ) : (
                <VolumeX className="h-3.5 w-3.5 sm:h-4 sm:w-4" strokeWidth={1.7} />
              )}
            </button>

            <button
              type="button"
              onClick={onOpenSettings}
              title="Pengaturan Suara & Avatar"
              className="flex h-7 w-7 sm:h-9 sm:w-9 items-center justify-center rounded-full text-white/75 transition hover:bg-white/10 hover:text-white cursor-pointer focus:outline-none"
            >
              <SlidersHorizontal className="h-3.5 w-3.5 sm:h-4 sm:w-4" strokeWidth={1.7} />
            </button>

            <button
              type="button"
              onClick={onToggleDrawer}
              title={drawerOpen ? 'Tutup Workspace' : 'Buka Workspace'}
              className={`flex h-7 w-7 sm:h-9 sm:w-9 items-center justify-center rounded-full transition cursor-pointer focus:outline-none ${
                drawerOpen
                  ? 'bg-white text-zinc-950'
                  : 'text-white/75 hover:bg-white/10 hover:text-white'
              }`}
            >
              <PanelRight className="h-3.5 w-3.5 sm:h-4 sm:w-4" strokeWidth={1.7} />
            </button>

            <button
              type="button"
              onClick={() => setBarCollapsed(true)}
              title="Sembunyikan bar bawah"
              className="flex h-7 w-7 sm:h-9 sm:w-9 items-center justify-center rounded-full text-white/55 transition hover:bg-white/10 hover:text-white cursor-pointer focus:outline-none"
            >
              <ChevronDown className="h-3.5 w-3.5 sm:h-4 sm:w-4" strokeWidth={1.7} />
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
