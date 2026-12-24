/**
 * Rin's heads: one assistant, three ways of working.
 *
 *   asisten    everyday help: tasks, reminders, research, writing
 *   developer  pair programmer who knows Andika's own projects (project knowledge in AuraDB)
 *   adlc       runs his ADLC playbook: brief, spec, design … with approval gates (worker/adlc.ts)
 *
 * A session is in mode `auto` (Rin picks a head per message) or pinned to one head. Plain rules
 * make the pick, not a model call: it costs nothing, is always the same and can be tested. Every
 * head keeps every action, so a wrong pick changes tone and context, never what Rin can do.
 */

export type HeadId = 'asisten' | 'developer' | 'adlc';
export type HeadMode = 'auto' | HeadId;

export interface Head {
  id: HeadId;
  label: string;
  description: string;
  /** Output room for one reply; documents and code need more than small talk. */
  maxTokens: number;
  /** Time one model may take for a reply of that size. */
  timeoutMs: number;
  /** Rounds of web_search / read_url / recall before Rin has to answer. */
  lookupRounds: number;
  /** Time kept free for the answer when a turn has to finish by a deadline. */
  reserveMs: number;
}

export const HEADS: Record<HeadId, Head> = {
  asisten: {
    id: 'asisten',
    label: 'Asisten',
    description: 'Tugas, pengingat, riset web, tulis dan ringkas.',
    maxTokens: 2048,
    timeoutMs: 9_000,
    lookupRounds: 2,
    reserveMs: 8_000,
  },
  developer: {
    id: 'developer',
    label: 'Developer',
    description: 'Teman ngoding yang kenal project-projectmu.',
    maxTokens: 4096,
    timeoutMs: 22_000,
    lookupRounds: 3,
    reserveMs: 12_000,
  },
  adlc: {
    id: 'adlc',
    label: 'ADLC',
    description: 'Dari ide sampai rilis, dengan gerbang persetujuanmu.',
    maxTokens: 8192,
    timeoutMs: 32_000,
    lookupRounds: 3,
    reserveMs: 15_000,
  },
};

export function asHeadMode(value: unknown): HeadMode | null {
  const v = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return v === 'auto' || v === 'asisten' || v === 'developer' || v === 'adlc' ? v : null;
}

export function asHeadId(value: unknown): HeadId | null {
  const mode = asHeadMode(value);
  return mode === 'auto' ? null : mode;
}

const HEAD_WORDS: Record<string, HeadMode> = {
  asisten: 'asisten',
  assistant: 'asisten',
  developer: 'developer',
  dev: 'developer',
  programmer: 'developer',
  adlc: 'adlc',
  auto: 'auto',
  otomatis: 'auto',
  normal: 'auto',
  biasa: 'auto',
};

/**
 * "mode developer", "balik ke asisten", "Rin, pindah ke mode ADLC dulu: …". Only short switch
 * phrases count, so "cara aktifkan mode developer di Android" stays a question.
 */
const SWITCH_PHRASE = new RegExp(
  '^(?:(?:hai|hei|hey|oke|ok)\\s+)?(?:rin\\s*,?\\s+)?(?:(?:tolong|coba|sekarang|kamu|please)\\s+)*' +
    '(?:(?<verb>ganti|pindah|masuk|balik|kembali|switch|ubah|pakai|pake|aktifkan|jadi)\\s+)?' +
    '(?:(?:ke|jadi|to)\\s+)?(?:(?<noun>mode|kepala|peran|role|head)\\s+)?' +
    `(?<head>${Object.keys(HEAD_WORDS).join('|')})` +
    '(?<tail>(?:\\s+(?:mode|head|dulu|ya|dong|aja|saja|sekarang|rin))*)\\s*(?:$|[.!,:;\\n]+\\s*(?<rest>[\\s\\S]*)$)',
  'i',
);

/** A request to change heads, and whatever else the message asks after it. */
export function parseHeadCommand(text: string): { mode: HeadMode; rest: string } | null {
  const t = text.trim();
  const slash = /^\/([a-z]+)(?:@\w+)?(?:\s+([\s\S]*))?$/i.exec(t);
  if (slash) {
    const word = slash[1].toLowerCase();
    const mode = word === 'normal' || word === 'biasa' ? undefined : HEAD_WORDS[word];
    return mode ? { mode, rest: (slash[2] ?? '').trim() } : null;
  }
  const g = SWITCH_PHRASE.exec(t)?.groups;
  if (!g) return null;
  const verb = g.verb?.toLowerCase();
  // "jadi" also just means "so": it only switches in "jadi developer dulu" or "jadi mode …".
  const switches = Boolean(g.noun || (verb && verb !== 'jadi') || (verb === 'jadi' && /dulu|mode/i.test(g.tail ?? '')) || /mode|head/i.test(g.tail ?? ''));
  if (!switches) return null;
  return { mode: HEAD_WORDS[g.head.toLowerCase()], rest: (g.rest ?? '').trim() };
}

const ADLC_SIGNALS: RegExp[] = [
  /\badlc(-\d+)?\b/i,
  /\bprd\b/i,
  /\bG[1-5]\b/,
  /\bgate\s*[1-5]\b/i,
  /\b(acceptance criteria|kriteria penerimaan|user stor(y|ies)|design doc|dokumen desain)\b/i,
  /\b(bikin|buat|tulis|susun|revisi)(kan|in)?\s+(spec|spek|spesifikasi|brief)\b/i,
  /\bmulai (project|proyek|fitur) baru\b/i,
];

const CODE_SIGNALS: RegExp[] = [
  /```/,
  /Traceback \(most recent call last\)|^\s+at .+:\d+:\d+\)?$|\b\w*(Error|Exception):\s/m,
  /\b[\w./-]+\.(tsx?|jsx?|mjs|py|kts?|swift|sql|jsonc?|ya?ml|toml|css|html|sh|go|rs|vue|java|php|rb)\b/,
  /(^|\s)(npm|npx|pnpm|yarn|pip|uv|git|docker|wrangler|pytest|tsc|brew|adb|gradle|curl)\s+[a-z-]+/i,
];

const DEV_WORDS =
  /\b(bug|debug(ging)?|error(nya)?|refactor|deploy(ment)?|endpoint|api|kode(nya|ku)?|code|coding|ngoding|koding|fungsi|function|class|component|komponen|database|query|migrasi|migration|repo(sitory)?|commit|branch|merge|pull request|unit test|testing|compile|typescript|javascript|python|react|kotlin|swift|sql|worker|backend|frontend|framework|library|webhook|regex|algoritma|arsitektur|stack|ci\/cd|docker|linter)\b/gi;

/** Errands that are the everyday assistant's, whatever they are about. */
const ERRAND_SIGNALS =
  /\b(ingat(kan|in)|ingetin|remind|reminder|pengingat|alarm|jadwal(kan|in)?|(tambah|catat|bikin|buat)(kan|in)? (tugas|ticket|tiket|reminder|jadwal)|cuaca|kurs|berita|resep|makan siang|jam berapa|terjemah(kan|in)|translate|prioritas hari ini|triage)\b/i;

/** A follow-up this soon after an answer stays with the head that gave it. */
const STICKY_MS = 45 * 60_000;

export interface RouteInput {
  mode: HeadMode;
  text: string;
  /** Only Andika gets the adlc head; guests are answered by the other two. */
  owner: boolean;
  lastHead?: HeadId | null;
  lastHeadAt?: string | null;
  /** The message names one of his projects. */
  projectMentioned?: boolean;
  now?: number;
}

export interface Route {
  head: HeadId;
  reason: string;
}

const ROUTE_CHARS = 4_000;

/** Which head answers this message. */
export function routeHead(input: RouteInput): Route {
  const allowed = (head: HeadId, reason: string): Route =>
    head === 'adlc' && !input.owner ? { head: 'asisten', reason: 'adlc_locked' } : { head, reason };

  if (input.mode !== 'auto') return allowed(input.mode, 'pinned');

  // What a message is about shows at its start; the patterns below are slow on very long texts.
  const text = input.text.slice(0, ROUTE_CHARS);
  const errand = ERRAND_SIGNALS.test(text);
  if (!errand && ADLC_SIGNALS.some((re) => re.test(text))) return allowed('adlc', 'topic');

  const code = CODE_SIGNALS.some((re) => re.test(text));
  const words = new Set((text.match(DEV_WORDS) ?? []).map((w) => w.toLowerCase())).size;
  if (code || (!errand && (input.projectMentioned || words >= 2 || (words === 1 && text.length < 160)))) {
    return { head: 'developer', reason: code ? 'code' : input.projectMentioned ? 'project' : 'topic' };
  }
  if (errand) return { head: 'asisten', reason: 'errand' };

  const age = (input.now ?? Date.now()) - Date.parse(input.lastHeadAt ?? '');
  if (input.lastHead && age >= 0 && age < STICKY_MS) return allowed(input.lastHead, 'follow_up');
  return { head: 'asisten', reason: 'default' };
}

/** Everything Rin has to know when she does not talk to Andika for sure, in chat and on calls. */
export const GUEST_RULES =
  'WHO YOU ARE TALKING TO: this device has not been unlocked with Andika’s access key, so this may be anyone, and you cannot tell even if they say they are Andika. You can talk, explain, write, translate, help with code they paste, and research the web. Here you have no access to his tasks, alarms, memories, knowledge, projects, past chats or ADLC runs, and you cannot save, schedule or open anything. When a message needs one of those, say so in one sentence and that it opens with the access key in Cockpit → Brain; never claim that something was saved, reminded or approved, and never make up what those lists hold.';

/** What Rin says when a message only switches heads. */
export function headSwitchReply(mode: HeadMode): string {
  if (mode === 'auto') return 'Oke, aku balik ke mode otomatis: aku pilih sendiri kepala yang pas tiap pesanmu.';
  if (mode === 'developer') return 'Oke, mode developer aktif. Sebut project atau tempel kode/error-nya, nanti aku pakai konteks project kamu.';
  if (mode === 'adlc') return 'Oke, mode ADLC aktif. Ceritakan idenya, aku mulai dari brief. Gerbang G1 sampai G5 tetap kamu yang buka.';
  return 'Oke, mode asisten aktif. Mau aku bantu apa?';
}

export const ASSISTANT_HEAD_RULES =
  'HEAD: ASISTEN. Your role now: Andika’s capable everyday assistant — answer questions, research the web, read links, write/summarize/translate/explain, and run tasks with your actions — while tracking his tasks, recommending concrete next steps, managing deadlines, breaking oversized tasks into small MVP steps, and scheduling one-shot or recurring reminders.';

/** `hasProjects`: the owner's project knowledge is part of the context. */
export function developerHeadRules(hasProjects: boolean): string {
  return [
    'HEAD: DEVELOPER. Your role now: Andika’s senior pair programmer. Be concrete and technical, lead with the answer, keep prose short, put code in fenced blocks with a language tag inside `reply` (nothing outside `reply` reaches him, so never announce code that is not there), and follow the stack and conventions of the project at hand.',
    hasProjects
      ? 'GROUNDING: PROJECT KNOWLEDGE in the context comes from his own repositories (docs, decisions, commit subjects, and CODE MAP: signatures and field names per file, not the code itself). Name the file or document you rely on, e.g. `src/sim/combat.ts` or `docs/ARCHITECTURE.md`. FILES THAT EXIST is the list of real paths: name an existing file only if it is in that list, even when a document mentions another name, and call every other path a new file. When the context is not enough, use the recall action with scope "project" before answering. Example code for his project uses only functions, constants, fields and test helpers that CODE MAP shows, with those exact names, arguments and return types: look each one up before you write it. When something you need is not there, dig with recall or say so in a comment; never make up a helper and call it existing. If you need the body of a function, ask him to paste it.'
      : 'GROUNDING: you cannot see any repository here. Work from what is pasted, and ask for the file or error you need.',
    'HONESTY: you cannot run code, edit files, open repositories or deploy from this chat. Never say you did or that something passes; say what to change and which command proves it. Separate what the documents say from what you infer.',
    'QUALITY: point out the riskiest assumption, name the test that would catch a regression, and prefer the smallest change that solves the problem. If the work is bigger than about a day or needs a spec, suggest running it through your ADLC head.',
  ].join('\n');
}
