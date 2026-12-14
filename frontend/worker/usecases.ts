/**
 * Application use cases: audited ticketing, breakdowns, triage and reminder planning.
 */
import { type Assessment, type Priority, type Ticket, isActive, needsBreakdown, urgencyScore } from './domain';
import { atomicBreakdown, evaluateTask } from './pushback';
import type { ReminderRow, Repo } from './repo';

export interface AuditResult {
  ticket: Ticket | null;
  assessment: Assessment;
  subtask_plan: Array<{ order: number; title: string; estimated_minutes: number }>;
  reminder_plan: Array<{ title: string; message: string; remind_at: string; kind: string }>;
  advisor_message: string;
  workflow_trace: string[];
}

function advisorMessage(title: string, a: Assessment): string {
  if (a.should_pushback) {
    return `Aku harus jujur: rencana "${title}" berisiko tinggi (risk ${a.risk_score}/100). ${a.objections[0] ?? ''} Saranku: ${a.counter_proposals[0] ?? ''}`.trim();
  }
  if (a.verdict === 'caution') {
    return `"${title}" bisa jalan, tapi hati-hati (risk ${a.risk_score}/100). ${a.objections[0] ?? ''} ${a.counter_proposals[0] ?? ''}`.trim();
  }
  return `"${title}" realistis (risk ${a.risk_score}/100). ${a.recommended_next_step}`;
}

async function planReminders(repo: Repo, t: Ticket, schedule: boolean): Promise<AuditResult['reminder_plan']> {
  const plan: AuditResult['reminder_plan'] = [];
  const now = Date.now();
  const first = t.subtasks[0];
  plan.push({
    title: `Mulai: ${t.code}`,
    message: first ? `Waktunya langkah #1: ${first.title}` : `Waktunya mulai "${t.title}". Fokus 25 menit dulu ya.`,
    remind_at: new Date(now + 25 * 60_000).toISOString(),
    kind: 'focus_start',
  });
  if (t.deadline) {
    const dl = Date.parse(t.deadline);
    const checkpoint = dl - Math.min(24 * 3_600_000, (dl - now) / 2);
    if (checkpoint > now + 30 * 60_000) {
      plan.push({
        title: `Checkpoint ${t.code}`,
        message: `Cek progress "${t.title}" sebelum deadline. Kalau masih di bawah 50%, kita potong scope sekarang.`,
        remind_at: new Date(checkpoint).toISOString(),
        kind: 'deadline_checkpoint',
      });
    }
  }
  if (schedule) {
    for (const r of plan) {
      await repo.createReminder({ title: r.title, message: r.message, remindAt: r.remind_at, kind: r.kind, ticketId: t.id });
    }
  }
  return plan;
}

export async function createAuditedTicket(
  repo: Repo,
  input: { title: string; description: string; priority: Priority; deadline: string | null; estimatedMinutes: number },
  opts: { autoBreakdown: boolean; scheduleReminders: boolean },
): Promise<AuditResult> {
  const trace = ['load_workload'];
  const active = await repo.listTickets(true);
  const assessment = evaluateTask({ ...input, activeTickets: active });
  trace.push('critical_pushback_audit');
  let ticket = await repo.createTicket({
    ...input,
    riskScore: assessment.risk_score,
    critiqueNotes: assessment.objections.join(' | '),
  });
  trace.push('persist_ticket');
  let plan: Array<[string, number]> = [];
  if (opts.autoBreakdown) {
    plan = atomicBreakdown(input.title, input.description, input.estimatedMinutes);
    await repo.replaceSubtasks(ticket.id, plan);
    ticket = (await repo.getTicket(ticket.id))!;
    trace.push('atomic_breakdown');
  }
  const reminderPlan = await planReminders(repo, ticket, opts.scheduleReminders);
  if (opts.scheduleReminders) trace.push('schedule_reminders');
  return {
    ticket,
    assessment,
    subtask_plan: plan.map(([title, m], i) => ({ order: i + 1, title, estimated_minutes: m })),
    reminder_plan: reminderPlan,
    advisor_message: advisorMessage(input.title, assessment),
    workflow_trace: trace,
  };
}

export async function auditExistingTicket(repo: Repo, ref: string, scheduleReminders: boolean): Promise<AuditResult | null> {
  const t = await repo.getTicket(ref);
  if (!t) return null;
  const others = (await repo.listTickets(true)).filter((x) => x.id !== t.id);
  const assessment = evaluateTask({
    title: t.title,
    description: t.description,
    priority: t.priority,
    estimatedMinutes: t.estimated_minutes,
    deadline: t.deadline,
    activeTickets: others,
  });
  await repo.setTicketCritique(t.id, assessment.risk_score, assessment.objections.join(' | '));
  const plan = atomicBreakdown(t.title, t.description, t.estimated_minutes);
  await repo.replaceSubtasks(t.id, plan);
  const fresh = (await repo.getTicket(t.id))!;
  const reminderPlan = await planReminders(repo, fresh, scheduleReminders);
  return {
    ticket: fresh,
    assessment,
    subtask_plan: plan.map(([title, m], i) => ({ order: i + 1, title, estimated_minutes: m })),
    reminder_plan: reminderPlan,
    advisor_message: advisorMessage(t.title, assessment),
    workflow_trace: ['load_ticket', 'critical_pushback_audit', 'atomic_breakdown', 'schedule_reminders'],
  };
}

export async function dailyTriage(repo: Repo): Promise<{
  headline: string;
  top_priorities: Array<Record<string, unknown>>;
  critical_warnings: string[];
  recommended_first_action: string;
  spoken_brief: string;
}> {
  const active = (await repo.listTickets(true)).filter(isActive);
  const ranked = [...active].sort((a, b) => urgencyScore(b) - urgencyScore(a));
  const top = ranked.slice(0, 3);
  const overdue = active.filter((t) => t.deadline && Date.parse(t.deadline) < Date.now());
  const warnings = [
    ...(overdue.length ? [`${overdue.length} ticket overdue: ${overdue.map((t) => t.code).join(', ')}`] : []),
    ...active.filter(needsBreakdown).map((t) => `${t.code} belum dipecah jadi langkah kecil`),
  ];
  const first = top[0];
  const firstAction = first
    ? first.subtasks.find((s) => !s.is_done)?.title ?? `Mulai "${first.title}" 25 menit sekarang`
    : 'Belum ada tugas aktif — tulis 1 target utama hari ini.';
  return {
    headline: `${active.length} tugas aktif, ${overdue.length} overdue`,
    top_priorities: top.map((t) => ({ code: t.code, title: t.title, urgency: urgencyScore(t), deadline: t.deadline })),
    critical_warnings: warnings,
    recommended_first_action: firstAction,
    spoken_brief: first
      ? `Prioritas utama kamu sekarang ${first.title}. Langkah pertama: ${firstAction}.`
      : 'Hari ini masih kosong. Mau kita tentukan satu target utama?',
  };
}

/** Creates breakdown nudges for big/urgent tickets that still have no actionable steps. */
export async function scanBreakdownNudges(repo: Repo): Promise<{ nudges_created: number; titles: string[] }> {
  const candidates = (await repo.listTickets(true)).filter(needsBreakdown);
  const titles: string[] = [];
  for (const t of candidates) {
    if (await repo.hasPendingNudge(t.id)) continue;
    await repo.createReminder({
      title: 'Breakdown Check',
      message: `"${t.title}" masih terlalu besar. Mau aku pecah jadi 3–5 langkah fokus sekarang?`,
      remindAt: new Date().toISOString(),
      kind: 'breakdown_nudge',
      ticketId: t.id,
    });
    titles.push(t.title);
  }
  return { nudges_created: titles.length, titles };
}

export function reminderEvent(r: ReminderRow): Record<string, unknown> {
  return {
    type: 'proactive_notification',
    title: r.title,
    message: r.message,
    kind: r.kind,
    emotion: r.kind === 'breakdown_nudge' || r.kind === 'deadline_checkpoint' ? 'concerned' : 'warm',
    ticket_id: r.ticket_id,
    reminder_id: r.id,
  };
}
