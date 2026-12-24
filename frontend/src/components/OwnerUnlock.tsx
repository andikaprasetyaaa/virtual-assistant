import React, { useState } from 'react';
import { KeyRound, Unlock } from 'lucide-react';
import { ApiError, apiClient } from '../services/apiClient';

/** Asks for the owner key once; the Worker then keeps it in an HttpOnly cookie on this device. */
export const OwnerUnlock: React.FC<{ reason: string; onUnlocked: () => void | Promise<void> }> = ({ reason, onUnlocked }) => {
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const unlock = async (ev: React.FormEvent) => {
    ev.preventDefault();
    if (!key.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await apiClient.unlockPastChats(key.trim());
      setKey('');
      await onUnlocked();
    } catch (err) {
      setError((err instanceof ApiError && err.reason) || 'Server belum bisa dihubungi. Coba lagi.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={unlock} className="space-y-2 rounded-2xl border border-white/10 bg-white/[0.03] p-3">
      <p className="flex items-start gap-1.5 text-[11px] text-slate-300">
        <KeyRound className="mt-px h-3.5 w-3.5 shrink-0" />
        {reason}
      </p>
      <div className="flex gap-2">
        <input
          type="password"
          autoComplete="current-password"
          value={key}
          onChange={(e) => setKey(e.target.value)}
          placeholder="Kunci akses"
          aria-label="Kunci akses pemilik"
          className="min-w-0 flex-1 rounded-xl border border-white/10 bg-white/5 px-3 py-1.5 text-xs text-white placeholder-slate-500 outline-none focus:border-violet-400"
        />
        <button
          type="submit"
          disabled={busy}
          className="flex items-center gap-1 rounded-xl bg-white px-3 py-1.5 text-xs font-medium text-zinc-950 hover:bg-zinc-200 disabled:opacity-50 cursor-pointer"
        >
          <Unlock className="h-3.5 w-3.5" /> Buka
        </button>
      </div>
      {error && <p className="text-[11px] text-rose-300">{error}</p>}
    </form>
  );
};
