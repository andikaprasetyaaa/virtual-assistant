/** Rin's heads, Andika's projects and ADLC runs, as the Worker's owner API returns them. */
export type HeadId = 'asisten' | 'developer' | 'adlc';
export type HeadMode = 'auto' | HeadId;
export type AdlcGate = 'G1' | 'G2' | 'G3' | 'G4' | 'G5';

export interface AdlcRunSummary {
  code: string;
  title: string;
  project: string | null;
  track: 'full' | 'fast';
  phase: string;
  phase_label: string;
  status: 'active' | 'waiting_gate' | 'done' | 'cancelled';
  waiting_gate: AdlcGate | null;
  /** Version of the document that gate decides on; null in lists. */
  waiting_version: number | null;
  updated_at: string;
}

/** What a second reader found in a document. */
export interface ReviewIssue {
  severity: 'blocker' | 'major' | 'minor';
  point: string;
}

export interface AdlcPhase {
  id: string;
  label: string;
  owner: string;
  file: string;
  gate: AdlcGate | null;
  state: 'done' | 'current' | 'next';
  version: number | null;
  open_issues: number;
  /** Null when the document was not read a second time. */
  review: ReviewIssue[] | null;
  content: string | null;
  saved_at: string | null;
}

export interface AdlcRunDetail extends AdlcRunSummary {
  created_at: string;
  slug: string;
  gate_decides: string | null;
  phases: AdlcPhase[];
  decisions: Array<{ gate: AdlcGate; decision: string; quote: string; created_at: string }>;
}

export interface AdlcOutcome {
  ok: boolean;
  message: string;
  run: AdlcRunDetail;
}

export interface HeadsState {
  heads: Array<{ id: HeadId; label: string; description: string }>;
  mode: HeadMode;
  last_head: HeadId | null;
  project: string | null;
  adlc: AdlcRunSummary | null;
}

export interface ProjectInfo {
  slug: string;
  name: string;
  aliases: string[];
  summary: string;
  stack: string[];
  languages: string[];
  path: string;
  repo: string;
  commit_count: number;
  recent_commits: string[];
  last_commit_at: string | null;
  synced_at: string | null;
  docs: string[];
}

/** An ADLC document written during one chat turn. */
export interface TurnDocument {
  run: string;
  phase: string;
  label: string;
  file: string;
  version: number;
  content: string;
}

/** What every chat reply says about the head, project and run it belongs to. */
export interface TurnFrame {
  head?: HeadId;
  head_mode?: HeadMode;
  project?: string | null;
  adlc?: AdlcRunSummary | null;
  documents?: TurnDocument[];
}
