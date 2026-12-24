/**
 * Whose conversation a request belongs to.
 *
 * Anyone may chat with Rin, and session ids are not secret (the device apps use fixed ones). What
 * Andika says in one session reaches all his others, so nobody else may read or write his: without
 * the owner key every id leads to a separate guest conversation. That also counts for a browser he
 * unlocks later: what was said there before stays out.
 */
const SESSION_ID_CHARS = 80;

/** Longest message a turn takes: his pasted logs and files fit, a stranger's flood does not. */
export const MAX_MESSAGE_CHARS = { owner: 100_000, guest: 20_000 } as const;

/** The session a request writes to and reads from. */
export const sessionFor = (requested: string, owner: boolean): string => (owner ? requested.replace(/^(guest-)+/, '') : `guest-${requested}`).slice(0, SESSION_ID_CHARS);

/** The Telegram chats that are his. Nobody else gets an answer there, also when this list is empty. */
export function ownerChats(env: Env): string[] {
  return (env.TELEGRAM_CHAT_IDS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Whether Rin can write to him on Telegram. */
export const telegramReady = (env: Env): boolean => Boolean(env.TELEGRAM_BOT_TOKEN?.trim()) && ownerChats(env).length > 0;
