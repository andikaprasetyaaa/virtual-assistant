/**
 * What a message is about: which head answers it, and which project and ADLC run it belongs to.
 *
 * This is also where Andika's gate decisions are read, before any model sees the message. The state
 * is kept per session in D1, so the next message, another device or a call continues from it.
 * Guests get no state, no projects and no ADLC.
 */
import { Adlc, type Gate, PHASES, type RunPick, type RunView, askedGate, codeIn, gateAsk, gatesIn, phaseOf, readApproval, runSummary, startsRun, waitingGate } from './adlc';
import { type Archive, type ProjectInfo, findProject, matchProjects } from './archive';
import { optional } from './context';
import { type HeadId, type HeadMode, asHeadId, asHeadMode, headSwitchReply, parseHeadCommand, routeHead } from './heads';
import type { Repo, SessionStateRow } from './repo';

/** A project stays the topic this long after it was last mentioned. */
const PROJECT_TTL_MS = 12 * 3_600_000;

export interface Focus {
  mode: HeadMode;
  head: HeadId;
  reason: string;
  /** The message without a command that switched heads. */
  text: string;
  projects: ProjectInfo[];
  project: ProjectInfo | null;
  /** The project is named in this very message. */
  projectNamed: boolean;
  view: RunView | null;
  /** It is certain which run he means. When not, nothing is decided or changed about it. */
  runSure: boolean;
  /** What the server just did with a gate: for the model, and for Andika. */
  serverNotes: string[];
  notices: string[];
  /** Set when the message only switched something; then it is the whole answer. */
  reply: string | null;
}

function projectCommand(text: string): { ref: string } | null {
  const m = /^\/(?:project|proyek|projects)(?:@\w+)?(?:\s+([\s\S]+))?$/i.exec(text.trim());
  return m ? { ref: (m[1] ?? '').trim() } : null;
}

const names = (projects: ProjectInfo[]) => projects.map((p) => `• ${p.name}`).join('\n') || '(belum ada)';

function projectReply(ref: string, projects: ProjectInfo[], current: ProjectInfo | null): { reply: string; project: ProjectInfo | null } {
  if (!ref) {
    return {
      project: current,
      reply: `Project yang aku kenal:\n${names(projects)}\n\n${current ? `Sekarang fokus: ${current.name}.` : 'Belum ada yang jadi fokus.'} Ganti dengan /project <nama>, lepas dengan /project off.`,
    };
  }
  if (/^(off|lepas|kosong|none|hapus)$/i.test(ref)) return { project: null, reply: 'Oke, fokus project aku lepas.' };
  const project = findProject(ref, projects);
  return project
    ? { project, reply: `Oke, fokus ke ${project.name}. ${project.summary}`.trim() }
    : { project: current, reply: `Aku nggak kenal project "${ref.slice(0, 60)}". Yang aku kenal:\n${names(projects)}` };
}

export interface FocusInput {
  repo: Repo;
  archive: Archive | null;
  /** Null for guests. */
  adlc: Adlc | null;
  sessionId: string;
  userText: string;
  /** Head picked in the client for this message; kept for the session. */
  requested?: string | null;
}

/**
 * Did Rin's last message here ask for this gate? A plain "oke" only opens a gate right after that.
 * The server noted what it asked (`asked_gate`), so no text in the conversation can pretend it did,
 * and the last message must still be that one, so nothing else was said in between.
 */
async function justAsked(repo: Repo, sessionId: string, state: SessionStateRow | null, view: RunView): Promise<boolean> {
  if (!state?.asked_gate || state.asked_gate !== askedGate(view)) return false;
  // An alarm shows a text of its own: "oke" may be meant for that.
  if (await repo.remindedSince(state.updated_at)) return false;
  const last = (await repo.history(sessionId, 4)).filter((m) => m.role === 'assistant').at(-1)?.content ?? '';
  return last.includes(gateAsk(view.run.code, waitingGate(view.run)!));
}

export async function resolveFocus(input: FocusInput): Promise<Focus> {
  const { repo, adlc, sessionId } = input;
  const owner = adlc !== null;
  const command = parseHeadCommand(input.userText);
  const text = command ? command.rest : input.userText;
  const [state, projects] = await Promise.all([
    owner ? optional(repo.getSessionState(sessionId), null, 'session_state') : null,
    input.archive ? input.archive.projects() : [],
  ]);

  const mode = command?.mode ?? asHeadMode(input.requested) ?? asHeadMode(state?.head_mode) ?? 'auto';
  const mentioned = matchProjects(text, projects);
  const fresh = state?.project && Date.now() - Date.parse(state.project_at ?? '') < PROJECT_TTL_MS ? findProject(state.project, projects) : null;
  const route = routeHead({
    mode,
    text,
    owner,
    lastHead: asHeadId(state?.last_head),
    lastHeadAt: state?.last_head_at,
    projectMentioned: mentioned.length > 0,
  });
  const focus: Focus = {
    mode,
    head: route.head,
    reason: route.reason,
    text,
    projects,
    project: mentioned[0] ?? fresh,
    projectNamed: mentioned.length > 0,
    view: null,
    runSure: false,
    serverNotes: [],
    notices: [],
    reply: null,
  };

  const picked = owner ? projectCommand(text) : null;
  if (picked) {
    const answer = projectReply(picked.ref, projects, focus.project);
    focus.project = answer.project;
    focus.reply = answer.reply;
  }

  if (adlc) {
    // A run of this session is loaded even when another head answers: "setuju" must reach it.
    const pick = await optional<RunPick | null>(
      adlc.focus(text, state?.adlc_run, focus.head === 'adlc' || gatesIn(text).length > 0),
      null,
      'adlc run',
    );
    focus.view = pick?.view ?? null;
    focus.runSure = pick?.sure ?? false;
    if (focus.view) await decideGates(input, focus, state, pick!);
    const runProject = focus.view?.run.project;
    if (focus.head === 'adlc' && mentioned.length === 0 && runProject) focus.project = findProject(runProject, projects) ?? focus.project;
  }

  if (command && !text && !focus.reply) {
    focus.reply =
      mode === 'adlc' && !owner ? 'Mode ADLC cuma untuk Andika. Buka dulu dengan kunci akses di Cockpit → Brain.' : headSwitchReply(mode);
    if (mode === 'developer' && projects.length) focus.reply += `\n\nProject yang aku kenal:\n${names(projects)}`;
    if (focus.view && mode === 'adlc') {
      const run = runSummary(focus.view.run);
      focus.reply += `\n\nTerakhir: ${run.code} "${run.title}", fase ${run.phase_label}${run.waiting_gate ? `, menunggu ${run.waiting_gate}` : ''}.`;
    }
  }
  return focus;
}

/** Opens a gate when this message of his says so. */
async function decideGates(input: FocusInput, focus: Focus, state: SessionStateRow | null, pick: RunPick): Promise<void> {
  const { adlc, repo, sessionId } = input;
  const { view, text } = focus;
  if (!adlc || !view) return;
  // "Mulai ADLC kasir, G1 sudah aku setujui" is about the run that starts now: adlc_start reads it.
  if (startsRun(text) && codeIn(text) === null) return;
  const waiting = waitingGate(view.run);
  if (!waiting && gatesIn(text).length === 0) return;
  const asked = waiting ? await optional(justAsked(repo, sessionId, state, view), false, 'last reply') : false;
  const decision = readApproval(text, { waiting, code: view.run.code, title: view.run.title, asked });
  if (!pick.sure && (decision.approve || decision.ahead.length)) {
    const gate = decision.approve ?? decision.ahead[0];
    const list = pick.candidates.slice(0, 5).map((r) => `• ${r.code} "${r.title}"`).join('\n');
    focus.notices.push(`⚠️ Aku belum buka gerbang apa pun: ada ${pick.candidates.length} pekerjaan yang bisa kamu maksud.\n${list}\nSebut kodenya, misalnya "setuju ${gate} ${pick.candidates[0].code}".`);
    focus.serverNotes.push('No gate was opened: it is not clear which run he means. Ask him for the code.');
    return;
  }
  const apply = async (gate: Gate) => {
    const phase = phaseOf(focus.view!.run).id;
    const version = focus.view!.docs[phase]?.version;
    const outcome = await adlc.approve(focus.view!, gate, text, sessionId);
    focus.view = outcome.view;
    focus.head = 'adlc';
    focus.reason = 'gate';
    focus.serverNotes.push(`${outcome.message}.${outcome.ok ? ' Tell him what comes next, and start that phase in this reply if you have what you need.' : ''}`);
    focus.notices.push(outcome.ok ? `✅ ${gate} ${view.run.code} disetujui (${PHASES[phase].label} v${version}).` : `⚠️ ${gate} ${view.run.code} belum bisa dibuka: ${outcome.message.split(': ').slice(1).join(': ') || outcome.message}.`);
  };
  if (decision.approve) await apply(decision.approve);
  if (decision.ahead.length) {
    const outcome = await adlc.approveAhead(focus.view!, decision.ahead, text, sessionId);
    if (outcome.ok) {
      focus.view = outcome.view;
      focus.serverNotes.push(`${outcome.message}; those gates open by themselves once their document is ready.`);
      focus.notices.push(`✅ ${decision.ahead.join(' dan ')} ${view.run.code} disetujui di muka.`);
    }
  }
}

/**
 * Keeps the choice for the session's next message. `asked`: the gate this turn's reply asks him
 * about; whatever was asked before is settled or stale by now.
 */
export async function saveFocus(repo: Repo, sessionId: string, focus: Focus, asked: string | null = null): Promise<void> {
  const now = new Date().toISOString();
  await repo.saveSessionState(sessionId, {
    head_mode: focus.mode,
    last_head: focus.head,
    last_head_at: now,
    project: focus.project?.slug ?? null,
    // The clock restarts only when the project came up again.
    project_at: focus.project && !focus.projectNamed && !focus.reply ? undefined : focus.project ? now : null,
    ...(focus.view && focus.runSure ? { adlc_run: focus.view.run.id } : {}),
    asked_gate: asked,
  });
}
