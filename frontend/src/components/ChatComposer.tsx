import React, { useLayoutEffect, useRef, useState } from 'react';
import { ArrowUp } from 'lucide-react';

const MAX_HEIGHT = 160;

interface ChatComposerProps {
  onSend: (text: string) => void;
  /** Tells the parent when the text needs more than one line. */
  onMultilineChange?: (multiline: boolean) => void;
}

/** Text box that keeps pasted lines: Enter sends, Shift+Enter starts a new line. */
export const ChatComposer: React.FC<ChatComposerProps> = ({ onSend, onMultilineChange }) => {
  const [draft, setDraft] = useState('');
  const boxRef = useRef<HTMLTextAreaElement | null>(null);

  useLayoutEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    box.style.height = 'auto';
    const height = Math.min(box.scrollHeight, MAX_HEIGHT);
    box.style.height = `${height}px`;
    box.style.overflowY = box.scrollHeight > MAX_HEIGHT ? 'auto' : 'hidden';
    onMultilineChange?.(height > 44);
  }, [draft, onMultilineChange]);

  const submit = () => {
    const cleaned = draft.trim();
    if (!cleaned) return;
    onSend(cleaned);
    setDraft('');
  };

  return (
    <form
      onSubmit={(ev) => {
        ev.preventDefault();
        submit();
      }}
      className="flex min-w-0 flex-1 items-end gap-1 sm:gap-1.5"
    >
      <textarea
        ref={boxRef}
        rows={1}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
          e.preventDefault();
          submit();
        }}
        placeholder="Tanya Rin…"
        aria-label="Pesan untuk Rin"
        enterKeyHint="send"
        className="no-scrollbar min-w-0 flex-1 resize-none self-center bg-transparent px-2 py-1.5 text-[13px] leading-5 text-white placeholder-white/40 outline-none sm:px-2.5 sm:py-2 sm:text-sm"
      />
      <button
        type="submit"
        disabled={!draft.trim()}
        title="Kirim"
        aria-label="Kirim"
        className={`mb-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-full transition-all focus:outline-none sm:mb-0.5 sm:h-9 sm:w-9 ${
          draft.trim() ? 'bg-white text-zinc-950 hover:bg-zinc-200 cursor-pointer' : 'bg-white/8 text-white/30 cursor-not-allowed'
        }`}
      >
        <ArrowUp className="h-3.5 w-3.5 sm:h-4 sm:w-4" strokeWidth={2} />
      </button>
    </form>
  );
};
