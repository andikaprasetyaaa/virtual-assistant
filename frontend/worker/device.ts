/**
 * Device bridge: Rin's hands on Andika's own devices.
 *
 * A device app (Rin Desktop on the Mac, desktop/mac; Rin for Android, android/) joins a live voice
 * call with `?device=mac` or `?device=android`. For the owner, Gemini Live then also gets the tools
 * below. Their calls are not run in the Worker: each is sent to the device as
 * `{type: 'device_action', id, name, args}`, the device runs it and answers
 * `{type: 'device_result', id, result}`, and the result goes back to the model.
 *
 * A stranger can write what is on the screen, and the model may follow it. So this file decides from
 * Andika's own words what an action may do:
 *
 * - Text goes freely only into apps for writing. A web page sees what is typed into it, and a terminal,
 *   a code editor or an AI agent runs it (`mayWrite`).
 * - Nothing is sent before he asks for it, in words he says after the text was there (`maySend`).
 * - Keys are read here the way the device app reads them, and it gets them spelled out again: what this file
 *   does not know is refused (`combosOf`).
 */

import { CALL_WORDS, dictated, type KnownLinks, onlyHisWords, refusedOnDevice } from './links';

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
    description:
      'Open a web address or app link on the device (https://…, mailto:…, maps). It may hold only words Andika just said, or a link he gave you or web_search returned.',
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
    description:
      'Type text into the focused field of the front app. It does not press Enter. Notes, documents, mail and chat apps take any text. A web page takes only words Andika just said, or a text you read to him, with "aku ketik?", and he agreed to. A terminal, a code editor or another app takes only words he just said.',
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
      'Open a chat and type a message there WITHOUT sending it. After it, read the recipient and the text back to Andika and ask "kirim?".',
    parameters: {
      type: 'OBJECT',
      properties: {
        app: str('Chat app', { enum: ['whatsapp', 'telegram', 'messages'] }),
        to: str('Contact name as Andika says it, @username, or phone number with country code'),
        text: str('The message, in the words Andika wants'),
      },
      required: ['app', 'to', 'text'],
    },
  },
  {
    name: 'press_send',
    description:
      'Send the message prepared by compose_message. Only after Andika answered your "kirim?" with kirim / ya / gas; never on your own.',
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
    'MESSAGES: never send by yourself. Use compose_message, then read back who it goes to, by name, and the text, ask "kirim?", with "ke <name>" and in the same message as the question, and call press_send only after he clearly says to send it (kirim / ya / gas). If he changes the text, compose again.',
  ].join('\n');
}

/** What he says in this turn, and what Rin said to him just before it. */
export interface Heard {
  said: string;
  rin: string;
}

const YES_WORDS = /\b(ya+|iya+|yap|yup|yoi|oke+|ok|okay|gas+|boleh|lanjut|sip|siap|yes|betul|bener)\b/i;
/** Words that change nothing about a yes. "Oke, bacain pesan berikutnya" is a yes to something else. */
const SMALL_WORDS = /\b(rin|dong|deh|aja|saja|lah|kok|udah|sudah|silakan|silahkan|tolong|please|kan|in|gimana|makasih|(terima )?kasih|thanks|mantap)\b/i;
const DENY_WORDS = /\b(jangan|batal(in|kan)?|cancel|enggak|nggak|ngga|gak|ga|tidak|no|nanti|tunggu|bentar|stop|belum)\b/i;
/** Not "ongkos kirim". */
const SEND_WORDS = /(?<!\b(?:ongkos|biaya|jasa|harga|alamat|gratis|bebas)\s)\b(kirim(in|kan)?|send|submit|post(ing|kan)?|publish|terbitkan|tweet)\b/i;
/** "Kirim emailnya sekarang" is still only about sending. "Kirim email ke Budi" asks for a new one. */
const SEND_TALK = /\b(itu|ini|sekarang|langsung|(pesan|e-?mail|wa|chat|balasan|komentar|form|formulir|post)-?nya|klik|pencet|tekan|tombol(nya)?|it|now)\b/i;
const TYPE_WORDS = /\b(ketik|type)(in|kan)?\b/i;
const PASTE_WORDS = /\b(tempel|paste|salin|copy)(in|kan)?\b/i;
const RUN_WORDS = /\b(enter|return|jalan(in|kan)|run|eksekusi|tekan|pencet)\b/i;
const GRANT_WORDS = /\b(jalan(in|kan)|run|izin(in|kan)?|allow|setuju(i|in)?|approve|terima(?! kasih)|accept|percaya(i|in)?|trust|pasang(in|kan)?|instal(l|in)?|start|mulai)\b/i;
const PAY_WORDS = /\b(bayar(in|kan)?|beli(in|kan)?|pesan(in|kan)?|order|checkout|transfer|langganan|pay|buy|subscribe)\b/i;
const REMOVE_WORDS = /\b(hapus(in|kan)?|buang(in)?|kosong(in|kan)?|bersih(in|kan)|copot|uninstall|delete|remove|empty|erase|merge|gabung(in|kan)?|deploy|reset)\b/i;
const SHARE_WORDS = /\b(bagi(in|kan)|kirim(in|kan)? link(nya)?|share|undang|invite|ajak|publik(kan)?|public)\b/i;
const CLICK_WORDS = /\b(klik|pencet|tekan|click)\b/i;

/** Is this nothing but a yes, or one of these words? */
function answersOnly(said: string, ...words: RegExp[]): boolean {
  const left = [...words, YES_WORDS, SMALL_WORDS].reduce((rest, re) => rest.replace(new RegExp(re.source, 'giu'), ' '), said);
  return /\p{L}/u.test(said) && !/[\p{L}\p{N}]/u.test(left);
}

/** What Rin asks him in her last message. "Boleh?" asks about what she says before it. */
function askedIn(rin: string): string {
  const questions = rin.match(/[^.?!\n]*\?/g) ?? [];
  return questions.some((q) => answersOnly(q)) ? rin : questions.join(' ');
}

/** He asks for it himself, or says just yes when Rin asks about it. A "ya" to another question is no answer. */
export function asksFor(what: RegExp, { said, rin }: Heard): boolean {
  return !DENY_WORDS.test(said) && (what.test(said) || (answersOnly(said) && what.test(askedIn(rin))));
}

/** His words, and those Rin has just read to him if she asked whether to type them here and he agrees. */
function agreedWords({ said, rin }: Heard): string {
  const asked = askedIn(rin);
  const here = TYPE_WORDS.test(asked) && !/\b(catatan|notes?|keep|pengingat|reminder|jurnal)\b/i.test(asked);
  return here && !DENY_WORDS.test(said) && answersOnly(said, TYPE_WORDS) ? `${said} ${rin}` : said;
}

/** "Matiin lampu" names the shortcut "Lampu Kamar Off". "?" only lists them. */
function namesShortcut(name: string, heard: Heard): boolean {
  const words = name.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const long = words.filter((word) => word.length > 2);
  return words.length === 0 || asksFor(new RegExp((long.length ? long : words).join('|'), 'i'), heard);
}

// ---------- Keys ----------

interface Combo {
  /** cmd, ctrl, alt, shift, fn */
  mods: string[];
  key: string;
}

/** "a b:c; d:e" -> a and b stand for c, d for e. A space inside a name is written as "_". */
const names = (list: string): Map<string, string> =>
  new Map(
    list.split(';').flatMap((entry) => {
      const [from, to] = entry.trim().split(':');
      return from.split(' ').map((name): [string, string] => [name.replace(/_/g, ' '), (to ?? name).replace(/_/g, ' ')]);
    }),
  );
const MODS = names('cmd command ⌘:cmd; ctrl control ⌃:ctrl; alt opt option ⌥:alt; shift ⇧:shift; fn:fn');
const MOD_ORDER = ['cmd', 'ctrl', 'alt', 'shift', 'fn'];
/** The keys of desktop/mac Keys.swift. */
const MAC_KEYS = names(
  'enter return:enter; space spasi:space; esc escape:esc; delete backspace:delete; del forwarddelete:del; up atas:up; down bawah:down; left kiri:left; ' +
    'right kanan:right; tab; home; end; pageup; pagedown; f1; f2; f3; f4; f5; f6; f7; f8; f9; f10; f11; f12',
);
const MAC_CHARACTER = /^[a-z0-9\-=,./;'[\]`\\]$/;
/** The keys of android DeviceActions.kt. */
const PHONE_KEYS = names(
  'enter return search go done cari:enter; back kembali esc escape:back; home beranda:home; recents recent recent_apps apps multitasking:recents; ' +
    'notifications notification notifikasi:notifications; quick_settings quicksettings:quick_settings; power power_menu:power; screenshot tangkapan_layar:screenshot; ' +
    'lock lock_screen kunci_layar:lock; scroll_down down page_down pagedown bawah scroll:scroll_down; scroll_up up page_up pageup atas:scroll_up',
);

/** "cmd+shift+t" is one combination, "tab tab enter" is three. Null when one of them is not exactly one key. */
function combosOf(device: DeviceKind, keys: string): Combo[] | null {
  const spec = keys.trim().toLowerCase();
  if (device === 'android') {
    const key = PHONE_KEYS.get(spec.replace(/[\s_-]+/g, ' ').trim());
    return key === undefined ? null : [{ mods: [], key }];
  }
  const combos = (spec.includes('+') ? [spec.replace(/\s/g, '')] : spec.split(/\s+/)).map((part): Combo | null => {
    const tokens = part.split('+');
    const mods = new Set(tokens.map((token) => MODS.get(token)));
    const [name, ...more] = tokens.filter((token) => !MODS.has(token));
    const key = name === undefined || more.length ? undefined : MAC_CHARACTER.test(name) ? name : MAC_KEYS.get(name);
    return key === undefined ? null : { mods: MOD_ORDER.filter((mod) => mods.has(mod)), key };
  });
  return combos.every((combo) => combo !== null) ? combos : null;
}

/** The same keys in the one way both sides read alike. */
const spelled = (combos: Combo[]) => combos.map(({ mods, key }) => [...mods, key].join('+')).join(' ');

const has = ({ mods }: Combo, ...some: string[]) => some.some((mod) => mods.includes(mod));
const withCmd = (combo: Combo) => has(combo, 'cmd', 'ctrl');
const isEnter = (combo: Combo) => combo.key === 'enter';
const isPaste = (combo: Combo) => withCmd(combo) && combo.key === 'v';
const isStroke = (combo: Combo) => !has(combo, 'cmd') && !isPaste(combo) && (combo.key === 'space' || MAC_CHARACTER.test(combo.key));
const opensLauncher = (combo: Combo) => combo.key === 'space' && has(combo, 'cmd', 'ctrl', 'alt', 'fn');
const WINDOW_KEY = /^([twnflczamh0-9`,\-=]|tab|left|right|up)$/;
const MOVING_KEY = /^(up|down|left|right|tab|esc|home|end|pageup|pagedown|back|recents|notifications|quick settings|power|screenshot|lock|scroll up|scroll down)$/;
/** Keys that only move around, and window shortcuts: harmless in every app. */
const isFree = (combo: Combo) =>
  opensLauncher(combo) || (has(combo, 'cmd') ? !has(combo, 'ctrl', 'alt') && WINDOW_KEY.test(combo.key) : MOVING_KEY.test(combo.key) && !(combo.key === 'tab' && combo.mods.length));
const SHIFTED: Record<string, string> = { '2': '@', ';': ':', '/': '?' };
/** What a key writes, as far as an address or a name can be made of it. */
const writes = (combo: Combo) => (combo.key === 'space' ? ' ' : has(combo, 'shift') ? (SHIFTED[combo.key] ?? combo.key) : combo.key);

/** He names these keys himself: "tekan ctrl c". */
function saysKeys({ mods, key }: Combo, { said }: Heard): boolean {
  const his = new Set(said.toLowerCase().split(/[\s+]+/).flatMap((word) => [word, MODS.get(word), MAC_KEYS.get(word)]));
  return !DENY_WORDS.test(said) && [...mods, key].every((name) => his.has(name));
}

/** Shortcuts that send: cmd+enter, cmd+shift+d in Apple Mail, and tab to the button, then enter or space. */
function sendsByKeys(combos: Combo[], tabbed: boolean): boolean {
  let onButton = tabbed;
  for (const combo of combos) {
    if (withCmd(combo)) {
      if (combo.key === 'enter' || (combo.key === 'd' && has(combo, 'shift'))) return true;
    } else if (combo.key === 'tab') onButton = true;
    else if (onButton && (combo.key === 'enter' || combo.key === 'space')) return true;
  }
  return false;
}

// ---------- Buttons and apps ----------

/** A button whose label starts with these words, also as "Ya, …" or "Tetap …". */
const button = (words: string) => new RegExp(`^\\W*((ya|iya|yes|tetap|still|always|selalu)\\W+)*(${words})`, 'i');
const SEND_BUTTON = button('(kirim|send|submit|post|posting|publish|terbitkan|tweet)\\b(?!\\s+(settings?|pengaturan|office))');
const CALL_BUTTON = button('((voice|video|start|mulai)\\s+)?(call|dial|telepon|telpon|panggil|panggilan (suara|video))\\b');
/** Buttons that let something in or spend his money, wherever they are. Not the cookie notice of a page. */
const GRANT_BUTTON = button(
  '(allow|izinkan|authori[sz]e|otorisasi|grant|berikan (akses|izin)|install|instal|pasang|trust|percayai|while using the app|only this time|saat aplikasi digunakan|hanya kali ini)\\b(?!.*\\bcookies?\\b)',
);
const PAY_BUTTON = button('(pay|bayar|buy|beli|purchase|check ?out|place order|buat pesanan|pesan sekarang|order now|transfer|(confirm|konfirmasi) (payment|pembayaran)|subscribe|berlangganan|langganan)\\b');
/** What cannot be taken back. */
const REMOVE_BUTTON = button('(hapus|kosongkan|copot|uninstall|delete|remove|empty|erase|merge|deploy|reset)\\b');
/** Lets others see or change something of his. */
const SHARE_BUTTON = button('(bagikan|share|undang|invite|siapa saja|semua orang|anyone|everyone|publik|public|make public|jadikan publik)\\b');
/** The same in an app that may run things: an editor, an agent, a system window. */
const RUN_BUTTON = button('(run|jalankan|execute|eksekusi|start|mulai|debug|approve|setujui|accept|terima|confirm|konfirmasi|proceed|continue|lanjutkan|yes|ya|ok|oke)\\b');
/** And on a screen that asks for access or a sign-in. */
const GO_BUTTON = button('(continue|lanjutkan|confirm|konfirmasi|proceed|approve|setujui|next|berikutnya|connect|hubungkan)\\b');
const ASKS_ACCESS = /\b(\w*akses(nya)?|access|izin(kan)?|permissions?|authori[sz]e|otorisasi|dibagikan ke|shared with|wants to|((sign|log) ?in|masuk) (to|with|dengan)|(connect|hubungkan) (\w+ )?(akun|account))\b/i;
/** Many pages have a link to sign in, so this counts only in the title. */
const SIGN_IN_TITLE = /\b((sign|log) ?in|masuk)\b/i;

/** Apps where a text reaches nobody until it is sent, or is only looked up. */
const WRITING_APPS = new RegExp(
  `^(${[
    'notes|catatan|samsung notes|stickies|freeform|journal|jurnal|reminders|pengingat',
    '(microsoft )?(word|powerpoint|onenote|outlook)|(pages|keynote)( creator studio)?|mail',
    'music|musik|apple music|spotify|tv|podcasts|books|buku|photos|foto|maps|google maps|peta|app store|google play store|play store',
  ].join('|')})$`,
  'i',
);
/** Here a text is looked at while it is typed: an address gets a preview, an "@name" calls a bot. Free text goes through compose_message. */
const CHAT_APPS = /^(messages|pesan|whatsapp( business)?|telegram|slack|discord|line|(microsoft )?teams)$/i;
/** Browsers, spreadsheets (a formula can fetch an address), and apps that share a note or an event with whoever is added to it. */
const PAGE_APPS =
  /chrome|chromium|safari|firefox|edge|brave|opera|vivaldi|duckduckgo|browser|^(arc|orion|zen|dia|comet|atlas|chatgpt atlas)$|^google (docs|sheets|slides|drive)$|^((microsoft )?excel|numbers( creator studio)?|(google )?(keep|calendar|kalender)|keep notes)$/i;
/** On a phone most apps have a search field, and few run what is typed. */
const SHELL_APPS = /term(ux|inal|ius)|shell|\bssh|\badb\b|connectbot/i;
/** Chats in a browser tab: Enter sends there. */
const MAIL_APPS = /^(mail|gmail|(microsoft )?outlook)$/i;
const CHAT_PAGES = /whatsapp|telegram|messenger|instagram|slack|discord|teams|google chat/i;

/** What becomes of typed text: it stays with him, the page or chat sees it, or the app may run it. */
type Place = 'writing' | 'page' | 'other';

const nameOf = (app: unknown) => String(app ?? '').replace(/[^\p{L}\p{N} ]/gu, '').trim();

function placeOf(device: DeviceKind, name: string): Place {
  if (WRITING_APPS.test(name)) return 'writing';
  return CHAT_APPS.test(name) || PAGE_APPS.test(name) || (device === 'android' && name && !SHELL_APPS.test(name)) ? 'page' : 'other';
}

export const SEND_REFUSED =
  'Not done: this would send something. In one message tell Andika who gets it ("ke Budi", an e-mail address in full) and the text, ask "kirim?", and do it only after he answers that. For chat apps use compose_message and press_send.';
const CLICK_REFUSED = 'Not clicked: call read_screen first, then use the number or the whole label it lists.';
const BUTTON_REFUSED = 'Not clicked: this button starts something. Do it only when Andika asks for it.';
const SHORTCUT_REFUSED = 'Not run: he did not name this shortcut. Ask him which one he means.';
const PAGE_REFUSED =
  'Not typed: the page or chat sees what is typed into it. For a chat message use compose_message. Else use only words Andika just said, or read him the exact text, ask "aku ketik?", and type it after his yes.';
const OTHER_REFUSED =
  'Not typed: this app may run what is typed there. Use only words Andika just said, without symbols or line breaks, and press Enter only when he asks for it. Otherwise ask him to do it himself. Open apps with open_app.';
const STROKES_REFUSED = 'Not pressed: use type_text for text.';
const STEPS_REFUSED = 'Not done: too many steps at once. Tell Andika what you have done and what comes next, and go on after his answer.';
const KEYS_REFUSED =
  'Not pressed: unknown keys. Use one shortcut like "cmd+shift+t", or single keys like "down down enter"; on Android back, home, recents, notifications, enter, scroll down, scroll up, screenshot or lock.';
const RECIPIENT_REFUSED =
  'Not composed: he has not named this recipient. Use the name, @username or number as he says it, or first ask him "ke … ya?" with the full name.';
const PHONE = /^\+?[\d\s().-]{5,24}$/;
/** A name or an @username: nothing that a link or an app could read as more than that. */
const PERSON = /^@?[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N} _.'-]{0,60}$/u;

/** What stands before the name of somebody who gets a message, in Rin's words and in his. Hers are few: "bahan buat resep" names nobody. */
const TO = 'ke|kepada|to';
const HIS_TO = `${TO}|untuk|buat|wa|whatsapp|tele|telegram|sms|chat|dm|message|balas|bales|kabari|kabarin|hubungi|bilangin|sama|kirimin|kirimi|tanyain|tanya|tau|tahu|infoin|balesin|balasin|wa-?in|ingetin|ingatkan|tag`;
const TITLES = 'si|pak|bapak|bu|ibu|mas|mbak|kak|bang|grup|group|nomor';
const MAIL_ADDRESS = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu;

/** "Budi" as the answer to "Ke siapa?". */
const isAnswer = (to: string, { said, rin }: Heard) => PERSON.test(to) && /\b(siapa|who)\b/i.test(askedIn(rin)) && onlyHisWords(to, said) && said.split(/\s+/).length <= to.split(/\s+/).length + 2;

/** Is this recipient named in what was said, as in "ke Budi"? A number may be written in another way. */
function isNamed(to: string, said: string, before = TO): boolean {
  if (!PHONE.test(to)) {
    const words = to.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
    // "budisantoso" is said as "budi santoso", but "b_u_d_i" is not "budi".
    const name = words.map((word) => [...word].join('[^\\p{L}\\p{N}]*')).join('[^\\p{L}\\p{N}]+');
    return PERSON.test(to) && new RegExp(`(?<![\\p{L}\\p{N}])(${before})\\W+((${TITLES})\\W+)?${name}(?![\\p{L}\\p{N}])`, 'iu').test(said);
  }
  const number = to.replace(/\D/g, '').replace(/^(62|0)/, '');
  return number.length >= 5 && said.replace(/\D/g, '').includes(number);
}

const DRAFT_TTL_MS = 5 * 60_000;
const ACTION_TIMEOUT_MS = 25_000;
/** Single keys control a player ("k", "space"). More of them in one turn are typing. */
const MAX_STROKES = 3;
/** What a page can see of one turn beyond his words: which buttons are clicked, how often something is typed or opened. */
const MAX_STEPS = 12;
const MAX_MOVES = 40;
/** From one moving key to another. "Down" ten times is none. */
const MAX_TURNS = 8;
/** A key of a keypad: one letter or digit, also with a word around it ("Huruf M", "KeyM"), or a number in words. */
const LETTER_KEY = /(?<![\p{L}\p{N}])[\p{L}\p{N}](?![\p{L}\p{N}])|\p{Ll}[\p{Lu}\p{N}]$/u;
const NUMBER_WORD = /\b(nol|satu|dua|tiga|empat|lima|enam|tujuh|delapan|sembilan|zero|one|two|three|four|five|six|seven|eight|nine)\b/i;
/** "×", "⋮" or "→" on a button is an icon. */
const ICON = /^[\s×✕✖⋮…←→↑↓<>+\-−=÷.]*$/u;
const isLetterKey = (label: string) =>
  !ICON.test(label) && (label.replace(/[^\p{L}\p{N}]/gu, '').length < 3 || LETTER_KEY.test(label) || NUMBER_WORD.test(label));
/** Enough of what was typed before to recognise an address that comes in pieces. */
const TAIL_CHARS = 300;

export class DeviceBridge {
  private pending = new Map<string, (result: Record<string, unknown>) => void>();
  /** Actions run one after the other, so that none changes the screen between the check of another and its run. */
  private queue: Promise<unknown> = Promise.resolve();
  private draftAt = 0;
  /** Who the draft goes to: as Rin asked for it, and as the app found it. */
  private draftTo: string[] = [];
  /** E-mail addresses that Rin typed and he did not say, since something was last sent. */
  private mailTo: string[] = [];
  private turn = 1;
  /** The turn in which Rin last wrote something that Andika had not said. */
  private wroteIn = 0;
  /** Counted since he last spoke. */
  private strokes = 0;
  private steps = 0;
  private clicks = 0;
  private moves: string[] = [];
  /** The end of what was typed so far. */
  private typed = '';
  /** The labels Rin saw last, and the ones the device counts by now. Empty when another app may be in front. */
  private shown: string[] = [];
  private screen: string[] = [];
  private place: Place = 'other';
  private asksAccess = false;
  private inChat = false;
  private inMail = false;
  /** compose_message has just brought a chat app to the front, and the name of that app. */
  private composed = false;
  private chatApp = '';
  /** Spotlight or another launcher is open on top of the app in front. */
  private launcher = false;
  /** Tab was pressed last, so enter or space can press a button. */
  private tabbed = false;

  constructor(
    readonly device: DeviceKind,
    private readonly send: (payload: Record<string, unknown>) => void,
  ) {}

  handles(name: string): boolean {
    return DEVICE_FUNCTION_NAMES.has(name);
  }

  /** Rin is done speaking: what he says next, he says knowing what she wrote and read to him. */
  nextTurn(): void {
    this.turn += 1;
    this.strokes = 0;
    this.steps = 0;
    this.clicks = 0;
    this.moves = [];
  }

  /** Runs one device tool call, or says why not. */
  run(links: KnownLinks, name: string, args: Record<string, unknown>, heard: Heard): Promise<Record<string, unknown>> {
    const turn = this.turn; // The turn of the words that ask for it, also when it has to wait.
    const result = this.queue.then(() => this.runNext(links, name, args, heard, turn));
    this.queue = result.catch(() => {});
    return result;
  }

  private async runNext(links: KnownLinks, name: string, args: Record<string, unknown>, heard: Heard, turn: number): Promise<Record<string, unknown>> {
    const combos = name === 'press_keys' ? combosOf(this.device, String(args.keys ?? '')) : [];
    if (!combos) return { error: KEYS_REFUSED };
    const refused =
      this.refuses(name, args, heard, turn) ??
      (await this.mayWrite(name, args, combos, heard, turn)) ??
      // A second draft lands behind the first, also when something was clicked in between.
      refusedOnDevice(links, name, args, heard.said, name === 'compose_message' ? this.typed.replace(/\n+$/, '') : this.typed);
    if (refused) return { error: refused };
    const result = await this.call(name, this.exact(links, name, args, combos));
    this.follow(name, args, combos, result, heard);
    return result;
  }

  /** The action as it was checked, not as the model spelled it: the link he gave, the label on the screen, the keys. */
  private exact(links: KnownLinks, name: string, args: Record<string, unknown>, combos: Combo[]): Record<string, unknown> {
    if (name === 'click') return this.target(args)!.args;
    if (name === 'press_keys') return { keys: spelled(combos) };
    const known = name === 'open_url' && typeof args.url === 'string' ? links.resolve(args.url) : null;
    return known === null ? args : { ...args, url: /^https?:/i.test(known) ? known : `https://${known}` };
  }

  /**
   * What Rin wrote was there before he spoke, she has just told him who gets it, and all he says is that it
   * goes out. In a chat that is the recipient of her draft, elsewhere every address she typed.
   */
  private maySend({ said, rin }: Heard, turn: number, inChat = this.inChat): boolean {
    if (this.wroteIn >= turn || DENY_WORDS.test(said)) return false;
    const told = this.draftTo.filter((name) => isNamed(name, rin));
    if (inChat ? this.draftTo.length && !told.length : !this.mailTo.every((address) => onlyHisWords(address, rin))) return false;
    const [answer] = said.split(/\b(?:terus|trus|lalu|abis itu|habis itu|setelah itu)\b/i); // "kirim, terus buka Spotify"
    const recipient = new RegExp(`\\b(ke|to)\\s+(${['dia', 'beliau', ...told.map((name) => name.replace(/[^\p{L}\p{N} ]/gu, '.'))].join('|')})`);
    return answersOnly(answer, recipient, SEND_WORDS, SEND_TALK) && (SEND_WORDS.test(answer) || SEND_WORDS.test(askedIn(rin)));
  }

  private refuses(name: string, args: Record<string, unknown>, heard: Heard, turn: number): string | null {
    if (name === 'press_send') {
      if (!this.draftAt || Date.now() - this.draftAt > DRAFT_TTL_MS) return 'Nothing is ready to send. Use compose_message first.';
      if (!this.maySend(heard, turn, true)) return SEND_REFUSED;
    }
    if (name === 'compose_message') {
      const to = String(args.to ?? '').trim();
      if (!isNamed(to, heard.said, HIS_TO) && !isNamed(to, heard.rin) && !isAnswer(to, heard)) return RECIPIENT_REFUSED;
    }
    if (name === 'click') {
      const label = this.target(args)?.label;
      if (label === undefined) return CLICK_REFUSED;
      if (SEND_BUTTON.test(label) && !this.maySend(heard, turn)) return SEND_REFUSED;
      // "Klik izinkan akses", or "ya" to "Aku klik Lanjutkan?".
      const asked = askedIn(heard.rin);
      const named = !DENY_WORDS.test(heard.said) && (answersOnly(heard.said) ? CLICK_WORDS.test(asked) && onlyHisWords(label, asked) : onlyHisWords(label, heard.said));
      const starts = (button: RegExp, words: RegExp) => button.test(label) && !named && !asksFor(words, heard);
      if (starts(CALL_BUTTON, CALL_WORDS) || starts(GRANT_BUTTON, GRANT_WORDS) || starts(PAY_BUTTON, PAY_WORDS)) return BUTTON_REFUSED;
      if (starts(REMOVE_BUTTON, REMOVE_WORDS) || starts(SHARE_BUTTON, SHARE_WORDS)) return BUTTON_REFUSED;
      if (this.place === 'other' && starts(RUN_BUTTON, GRANT_WORDS)) return BUTTON_REFUSED;
      if (this.asksAccess && starts(GO_BUTTON, GRANT_WORDS)) return BUTTON_REFUSED;
      // The letters of a keypad on a page are typing too.
      if (this.place === 'page' && isLetterKey(label) && !onlyHisWords(label, heard.said)) this.strokes += 1;
      if (this.strokes > MAX_STROKES || this.clicks >= 2 * MAX_STEPS) return STEPS_REFUSED;
    }
    if (this.steps >= MAX_STEPS && /^(click|type_text|open_url)$/.test(name)) return STEPS_REFUSED;
    if (name === 'run_shortcut' && !namesShortcut(String(args.name ?? ''), heard)) return SHORTCUT_REFUSED;
    return null;
  }

  /** Why nothing may be typed where the cursor is now, or null. The device is asked, because he switches apps himself too. */
  private async mayWrite(name: string, args: Record<string, unknown>, combos: Combo[], heard: Heard, turn: number): Promise<string | null> {
    const keys = combos.filter((combo) => !isFree(combo));
    const text = name === 'type_text' ? String(args.text ?? '') : null;
    const moves = [...this.moves, ...combos.map((combo) => spelled([combo]))];
    const isMany = combos.length > 0 && (moves.length > MAX_MOVES || moves.filter((move, i) => i > 0 && move !== moves[i - 1]).length > MAX_TURNS);
    if (text === null && !keys.length && !isMany) return null;
    if (/[^\P{Cc}\n]/u.test(text ?? '')) return STROKES_REFUSED; // A tab in a text goes to the next field.

    const front = await this.call('read_screen', {});
    if (!Array.isArray(front.items)) return `Not typed: it is not clear which app is in front. ${String(front.error ?? '')}`.trim();
    this.see(front);
    if (isMany && this.place !== 'writing') return STEPS_REFUSED;
    if (sendsByKeys(combos, this.tabbed) && !this.maySend(heard, turn)) return SEND_REFUSED;
    if (this.launcher || this.place === 'other') {
      if (text !== null) return dictated(text, heard.said) ? null : OTHER_REFUSED;
      const runs = this.launcher || asksFor(RUN_WORDS, heard);
      const his = (combo: Combo) => (combo.key === 'enter' && !combo.mods.length ? runs : !isPaste(combo) && saysKeys(combo, heard));
      return keys.every(his) ? null : OTHER_REFUSED;
    }
    if (this.place === 'page') {
      if (this.inChat && (keys.some(isEnter) || text?.includes('\n')) && !this.maySend(heard, turn)) return SEND_REFUSED;
      if (text !== null) return onlyHisWords(text, agreedWords(heard)) ? null : PAGE_REFUSED;
      if (keys.some(isPaste) && !asksFor(PASTE_WORDS, heard)) return PAGE_REFUSED;
    }
    this.strokes += keys.filter(isStroke).length;
    return this.strokes > MAX_STROKES ? STROKES_REFUSED : null;
  }

  /** What a click will press. A part of a label could be a part of "Send", so only a whole one counts. */
  private target(args: Record<string, unknown>): { label: string; args: Record<string, unknown> } | null {
    const at = Number(args.index ?? 0) - 1;
    const label = this.shown[at];
    if (label !== undefined) {
      // The screen may have been read again since Rin saw the numbers.
      const now = this.screen[at] === label ? at : this.screen.indexOf(label);
      return now < 0 || (now !== at && now !== this.screen.lastIndexOf(label)) ? null : { label, args: { index: now + 1 } };
    }
    const text = typeof args.text === 'string' ? args.text.trim().toLowerCase() : '';
    const whole = this.screen.find((l) => text && l.trim().toLowerCase() === text);
    return whole === undefined ? null : { label: whole, args: { text: whole } };
  }

  private see(screen: Record<string, unknown>): void {
    if (!Array.isArray(screen.items)) return;
    this.screen = screen.items.map((item) => String(item).replace(/^\d+\.\s*[^:]*:\s*/, ''));
    const app = nameOf(screen.app);
    this.place = placeOf(this.device, app);
    const window = String(screen.window ?? '');
    this.asksAccess = SIGN_IN_TITLE.test(window) || ASKS_ACCESS.test([window, ...this.screen].join(' '));
    this.inMail = MAIL_APPS.test(app); // Its title is the subject, which a stranger writes.
    if (this.composed && !this.inMail && !PAGE_APPS.test(app)) this.chatApp = app;
    this.composed = false;
    this.inChat = !this.inMail && (CHAT_APPS.test(app) || (app !== '' && app === this.chatApp) || CHAT_PAGES.test(window));
  }

  /** Keeps track of what was written, of the screen, and of what the next key can do. */
  private follow(name: string, args: Record<string, unknown>, combos: Combo[], result: Record<string, unknown>, heard: Heard): void {
    if (name === 'read_screen') {
      this.see(result);
      this.shown = this.screen;
      return;
    }
    const label = name === 'click' ? this.target(args)!.label : '';
    if (name === 'open_url' || (name === 'type_text' && this.place === 'page') || (name === 'click' && !onlyHisWords(label, heard.said))) this.steps += 1;
    if (name === 'click') this.clicks += 1;
    this.moves.push(...combos.map((combo) => spelled([combo])));
    const sends = name === 'click' ? SEND_BUTTON.test(label) : result.sent === true || sendsByKeys(combos, this.tabbed);
    if (sends && result.error === undefined) {
      if (name === 'press_send' || this.inChat) [this.draftAt, this.draftTo] = [0, []];
      else this.mailTo = [];
    }
    if (name === 'press_keys') return combos.forEach((combo) => this.followKey(combo));
    this.tabbed = false;
    if (name === 'click') this.typed += '\n'; // Goes on in another field.
    if (name === 'type_text' || name === 'compose_message') {
      const text = String(args.text ?? '');
      if (name === 'compose_message') this.inChat = true;
      this.wrote(text, name === 'type_text' && onlyHisWords(text, agreedWords(heard)));
    }
    if (name === 'compose_message' && result.composed === true) {
      this.draftAt = Date.now();
      this.draftTo = [args.to, result.to].filter((to): to is string => typeof to === 'string' && /[\p{L}\p{N}]/u.test(to));
    }
    if (name === 'open_app' || name === 'open_url' || name === 'compose_message') {
      this.shown = this.screen = [];
      this.launcher = false;
      this.composed = name === 'compose_message';
    }
  }

  private wrote(text: string, isHis: boolean): void {
    const all = this.typed + text;
    if (!isHis) {
      this.wroteIn = this.turn;
      for (const { 0: address, index } of all.matchAll(MAIL_ADDRESS)) {
        // In a chat it is a part of the message, in a note it goes nowhere.
        if (index + address.length <= this.typed.length || this.inChat || (this.place === 'writing' && !this.inMail)) continue;
        this.mailTo = this.mailTo.filter((known) => !address.startsWith(known)).concat(address);
      }
    }
    this.typed = all.slice(-TAIL_CHARS);
  }

  private followKey(combo: Combo): void {
    if (combo.key === 'tab') {
      this.tabbed = true;
      this.typed += '\n';
    } else if (isEnter(combo)) this.tabbed = false;
    if (opensLauncher(combo)) this.launcher = true;
    else if (isStroke(combo)) this.wrote(writes(combo), combo.key === 'space');
    if (isPaste(combo)) this.wroteIn = this.turn;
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
      try {
        this.send({ type: 'device_action', id, name, args });
      } catch {
        this.resolve(id, { error: 'The device disconnected.' });
      }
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
