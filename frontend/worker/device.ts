/**
 * Device bridge: Rin's hands on Andika's own devices.
 *
 * A device app (Rin Desktop on the Mac, desktop/mac; Rin for Android, android/) joins a live voice
 * call with `?device=mac` or `?device=android`. For the owner, Gemini Live then also gets the tools
 * below. Their calls are not run in the Worker: each is sent to the device as
 * `{type: 'device_action', id, name, args}`, the device runs it and answers
 * `{type: 'device_result', id, result}`, and the result goes back to the model.
 *
 * Messages are never sent on the model's own say-so: `compose_message` only types a draft, and
 * `press_send` is refused here unless a draft exists and Andika's latest words confirm it.
 */

export type DeviceKind = 'mac' | 'android';

export function parseDevice(value: string | null | undefined): DeviceKind | null {
  const v = String(value || '')
    .trim()
    .toLowerCase();
  return v === 'mac' || v === 'android' ? v : null;
}

type Declaration = {
  name: string;
  description: string;
  parameters?: { type: 'OBJECT'; properties: Record<string, unknown>; required?: string[] };
};

const str = (description: string, extra: Record<string, unknown> = {}) => ({ type: 'STRING', description, ...extra });

/** The same tools on every device; each app maps them to what its platform can do. */
export const DEVICE_FUNCTIONS: Declaration[] = [
  {
    name: 'open_app',
    description: "Open an app on Andika's device, or bring it to the front, by name (e.g. WhatsApp, Safari, Spotify, Notes, Calendar).",
    parameters: { type: 'OBJECT', properties: { name: str('App name as Andika says it') }, required: ['name'] },
  },
  {
    name: 'open_url',
    description: 'Open a web address or app link on the device (https://…, mailto:…, whatsapp://…, maps).',
    parameters: { type: 'OBJECT', properties: { url: str('Full URL') }, required: ['url'] },
  },
  {
    name: 'read_screen',
    description:
      'See what is on screen in the front app: its name, the window title, and numbered buttons, links, fields and texts. Call it before clicking or typing somewhere you have not seen yet.',
  },
  {
    name: 'click',
    description: 'Click a control in the front app: by its number from the last read_screen (preferred) or by its visible text.',
    parameters: {
      type: 'OBJECT',
      properties: {
        index: { type: 'INTEGER', description: 'Number from read_screen' },
        text: str('Visible text or label of the control, when there is no number'),
      },
    },
  },
  {
    name: 'type_text',
    description: 'Type text into the focused field of the front app. It does not press Enter.',
    parameters: { type: 'OBJECT', properties: { text: str('Exact text to type') }, required: ['text'] },
  },
  {
    name: 'press_keys',
    description:
      'Press a key or shortcut, e.g. "cmd+t", "cmd+f", "cmd+w", "tab", "esc", "down", "enter". Enter is refused in chat apps: messages go through compose_message and press_send.',
    parameters: { type: 'OBJECT', properties: { keys: str('Key or shortcut') }, required: ['keys'] },
  },
  {
    name: 'compose_message',
    description:
      'Open a chat and type a message there WITHOUT sending it. After it, read the recipient and the text back to Andika and wait for his go-ahead.',
    parameters: {
      type: 'OBJECT',
      properties: {
        app: str('Chat app', { enum: ['whatsapp', 'telegram', 'messages'] }),
        to: str('Contact name as saved, or phone number with country code'),
        text: str('The message, in the words Andika wants'),
      },
      required: ['app', 'to', 'text'],
    },
  },
  {
    name: 'press_send',
    description:
      'Send the message prepared by compose_message. Only after Andika clearly told you to send it (kirim / ya / gas) in his latest words; never on your own.',
  },
  {
    name: 'media_control',
    description: 'Music and volume: play_pause, next, previous, volume_up, volume_down, mute, or set_volume with a level 0-100.',
    parameters: {
      type: 'OBJECT',
      properties: {
        action: str('What to do', {
          enum: ['play_pause', 'next', 'previous', 'volume_up', 'volume_down', 'mute', 'set_volume'],
        }),
        level: { type: 'INTEGER', description: 'Volume 0-100, for set_volume' },
      },
      required: ['action'],
    },
  },
  {
    name: 'run_shortcut',
    description: 'Run one of Andika\'s Shortcuts (Apple Shortcuts on the Mac) by name, with optional text input. Use name "?" to list them.',
    parameters: {
      type: 'OBJECT',
      properties: { name: str('Shortcut name, or "?" to list'), input: str('Optional text input') },
      required: ['name'],
    },
  },
];

const DEVICE_FUNCTION_NAMES = new Set(DEVICE_FUNCTIONS.map((f) => f.name));

/** Phone keys instead of Mac shortcuts; Apple Shortcuts only exist on the Mac. */
const ANDROID_PRESS_KEYS: Declaration = {
  name: 'press_keys',
  description:
    'Press a phone key: "back", "home", "recents", "notifications", "quick settings", "enter" (submit or search in the focused field), "scroll down", "scroll up", "screenshot", "lock". Enter is refused in chat apps: messages go through compose_message and press_send.',
  parameters: { type: 'OBJECT', properties: { keys: str('Key name') }, required: ['keys'] },
};

export function deviceFunctions(device: DeviceKind): Declaration[] {
  if (device === 'mac') return DEVICE_FUNCTIONS;
  return DEVICE_FUNCTIONS.filter((f) => f.name !== 'run_shortcut').map((f) => (f.name === 'press_keys' ? ANDROID_PRESS_KEYS : f));
}

export function deviceRules(device: DeviceKind): string {
  const where = device === 'mac' ? "Andika's Mac (Rin Desktop)" : "Andika's Android phone (Rin app)";
  const tools = deviceFunctions(device)
    .map((f) => f.name)
    .join(', ');
  return [
    `DEVICE: this call runs on ${where}, and you have hands on it: ${tools}. He may open with "Hai Rin".`,
    ...(device === 'android'
      ? [
          'ANDROID: compose_message finds a contact by name in his phone contacts; if it answers with several candidates, ask which one. The screen is small, so read_screen often before clicking.',
        ]
      : []),
    'When he asks you to do something on the device (buka, ketik, klik, putar lagu, kirim pesan), do it with these tools right away instead of explaining how, saying only a few words first ("Oke, aku buka WhatsApp"). Chain steps yourself: open the app, read_screen, click or type, then check with read_screen. If a step fails, say what blocked it in one sentence.',
    'Schedules, tasks and reminders still go to create_ticket / create_reminder (Rin\'s own planner), not to device apps, unless he names an app.',
    'MESSAGES: never send by yourself. Use compose_message, then read back who it goes to and the text, and call press_send only after he clearly says to send it (kirim / ya / gas). If he changes the text, compose again.',
  ].join('\n');
}

/** Andika's words say "send it", and nothing in them says "don't". */
const CONFIRM_WORDS = /\b(kirim(in|kan)?|send|ya+|iya+|yap|yup|oke+|ok|okay|gas+|boleh|lanjut|sip|yes|betul|bener)\b/i;
const DENY_WORDS = /\b(jangan|batal(in|kan)?|cancel|enggak|nggak|ngga|gak|ga|tidak|no|nanti|tunggu|bentar|stop)\b/i;

export function sendConfirmed(userText: string): boolean {
  const t = userText.trim();
  return CONFIRM_WORDS.test(t) && !DENY_WORDS.test(t);
}

const DRAFT_TTL_MS = 5 * 60_000;
const ACTION_TIMEOUT_MS = 25_000;

export class DeviceBridge {
  private pending = new Map<string, (result: Record<string, unknown>) => void>();
  private draftAt = 0;

  constructor(
    readonly device: DeviceKind,
    private readonly send: (payload: Record<string, unknown>) => void,
  ) {}

  handles(name: string): boolean {
    return DEVICE_FUNCTION_NAMES.has(name);
  }

  /**
   * Runs one device tool call. `userText` is what Andika has said in the current turn, used to
   * gate press_send.
   */
  async run(name: string, args: Record<string, unknown>, userText: string): Promise<Record<string, unknown>> {
    if (name === 'press_send') {
      if (!this.draftAt || Date.now() - this.draftAt > DRAFT_TTL_MS) {
        return { sent: false, error: 'Nothing is ready to send. Use compose_message first.' };
      }
      if (!sendConfirmed(userText)) {
        return {
          sent: false,
          error: 'Not confirmed. Read the recipient and the text back to Andika and wait until he says to send it.',
        };
      }
    }
    const result = await this.call(name, args);
    if (name === 'compose_message' && result.composed === true) this.draftAt = Date.now();
    if (name === 'press_send' && result.sent === true) this.draftAt = 0;
    return result;
  }

  private call(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    const id = crypto.randomUUID();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolve({ error: 'The device did not answer in time.' });
      }, ACTION_TIMEOUT_MS);
      this.pending.set(id, (result) => {
        clearTimeout(timer);
        resolve(result);
      });
      this.send({ type: 'device_action', id, name, args });
    });
  }

  /** A `device_result` from the app. Unknown or late ids are ignored. */
  resolve(id: unknown, result: unknown): void {
    const done = typeof id === 'string' ? this.pending.get(id) : undefined;
    if (!done) return;
    this.pending.delete(id as string);
    done(result && typeof result === 'object' ? (result as Record<string, unknown>) : { result });
  }

  /** The call ended: anything still waiting gets an error instead of hanging. */
  closeAll(): void {
    for (const done of this.pending.values()) done({ error: 'The device disconnected.' });
    this.pending.clear();
  }
}
