/**
 * Shared edge domain types & pure helpers (no I/O).
 */

export type Emotion =
  | 'neutral'
  | 'happy'
  | 'skeptical'
  | 'thinking'
  | 'concerned'
  | 'proud'
  | 'surprised'
  | 'warm';

export type Animation = 'idle' | 'nod' | 'shake_head' | 'wave' | 'tilt' | 'lean_in' | 'clap';

export const EMOTIONS: readonly Emotion[] = [
  'neutral',
  'happy',
  'skeptical',
  'thinking',
  'concerned',
  'proud',
  'surprised',
  'warm',
];
export const ANIMATIONS: readonly Animation[] = ['idle', 'nod', 'shake_head', 'wave', 'tilt', 'lean_in', 'clap'];

export type Priority = 'low' | 'medium' | 'high' | 'critical';
export type TicketStatus = 'backlog' | 'todo' | 'in_progress' | 'blocked' | 'done' | 'cancelled';

export interface Subtask {
  id: string;
  ticket_id: string;
  title: string;
  estimated_minutes: number;
  order_index: number;
  is_done: boolean;
  due_at: string | null;
}

export interface Ticket {
  id: string;
  code: string;
  title: string;
  description: string;
  status: TicketStatus;
  priority: Priority;
  deadline: string | null;
  estimated_minutes: number;
  tags: string[];
  subtasks: Subtask[];
  risk_score: number;
  critique_notes: string;
  created_at: string;
  updated_at: string;
}

export interface Assessment {
  risk_score: number;
  should_pushback: boolean;
  verdict: 'approved' | 'caution' | 'pushback';
  objections: string[];
  counter_proposals: string[];
  recommended_next_step: string;
  suggested_deadline: string | null;
  workload_summary: string;
}

export const nowIso = (): string => new Date().toISOString();
export const newId = (): string => crypto.randomUUID();

export function asEmotion(v: unknown, fallback: Emotion = 'warm'): Emotion {
  return typeof v === 'string' && (EMOTIONS as readonly string[]).includes(v) ? (v as Emotion) : fallback;
}

export function asAnimation(v: unknown, fallback: Animation = 'idle'): Animation {
  return typeof v === 'string' && (ANIMATIONS as readonly string[]).includes(v) ? (v as Animation) : fallback;
}

export function asPriority(v: unknown): Priority {
  return v === 'low' || v === 'high' || v === 'critical' ? v : 'medium';
}

export function isActive(t: Ticket): boolean {
  return t.status !== 'done' && t.status !== 'cancelled';
}

export function isOverdue(t: Ticket, ref = Date.now()): boolean {
  return isActive(t) && !!t.deadline && Date.parse(t.deadline) < ref;
}

export function needsBreakdown(t: Ticket): boolean {
  if (!isActive(t) || t.subtasks.length >= 2) return false;
  return t.estimated_minutes >= 90 || t.priority === 'high' || t.priority === 'critical';
}

const PRIORITY_WEIGHT: Record<Priority, number> = { low: 15, medium: 35, high: 65, critical: 90 };

export function urgencyScore(t: Ticket, ref = Date.now()): number {
  if (!isActive(t)) return 0;
  let score = PRIORITY_WEIGHT[t.priority];
  if (t.deadline) {
    const h = (Date.parse(t.deadline) - ref) / 3_600_000;
    if (h <= 0) score += 60;
    else if (h <= 6) score += 48;
    else if (h <= 24) score += 34;
    else if (h <= 72) score += 18;
    else if (h <= 168) score += 8;
  }
  if (t.status === 'blocked') score += 10;
  return Math.round(score * 10) / 10;
}

export function completionRatio(t: Ticket): number {
  if (t.status === 'done') return 1;
  if (t.subtasks.length === 0) return 0;
  return Math.round((t.subtasks.filter((s) => s.is_done).length / t.subtasks.length) * 1000) / 1000;
}

/** API DTO with derived fields the web client expects. */
export function ticketDto(t: Ticket): Record<string, unknown> {
  return {
    ...t,
    completion_ratio: completionRatio(t),
    is_overdue: isOverdue(t),
    needs_breakdown: needsBreakdown(t),
    urgency_score: urgencyScore(t),
  };
}

export function safeJsonArray(raw: unknown): string[] {
  if (typeof raw !== 'string') return [];
  try {
    const v: unknown = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}
