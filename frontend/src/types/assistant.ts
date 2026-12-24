import type { HeadId, TurnDocument } from './workbench';

export type AvatarEmotion =
  | 'neutral'
  | 'happy'
  | 'skeptical'
  | 'thinking'
  | 'concerned'
  | 'proud'
  | 'surprised'
  | 'warm';

export type AvatarAnimation =
  | 'idle'
  | 'nod'
  | 'shake_head'
  | 'wave'
  | 'tilt'
  | 'lean_in'
  | 'clap';

export type CameraPreset = 'closeup' | 'portrait' | 'orbit';

export interface AvatarCue {
  emotion: AvatarEmotion;
  animation: AvatarAnimation;
  position_ratio: number;
  intensity: number;
}

export interface CriticalAssessment {
  risk_score: number;
  should_pushback: boolean;
  verdict: 'approved' | 'caution' | 'pushback' | string;
  objections: string[];
  counter_proposals: string[];
  recommended_next_step: string;
  suggested_deadline?: string | null;
  workload_summary?: string;
}

export interface Subtask {
  id: string;
  ticket_id: string;
  title: string;
  estimated_minutes: number;
  order_index: number;
  is_done: boolean;
  due_at?: string | null;
}

export interface Ticket {
  id: string;
  code: string;
  title: string;
  description: string;
  status: 'backlog' | 'todo' | 'in_progress' | 'blocked' | 'done' | 'cancelled';
  priority: 'low' | 'medium' | 'high' | 'critical';
  deadline?: string | null;
  estimated_minutes: number;
  tags: string[];
  subtasks: Subtask[];
  risk_score: number;
  critique_notes: string;
  completion_ratio: number;
  is_overdue: boolean;
  needs_breakdown: boolean;
  urgency_score: number;
  created_at: string;
  updated_at: string;
}

export interface TicketAuditResponse {
  ticket: Ticket | null;
  assessment: CriticalAssessment;
  subtask_plan: Array<{ order: number; title: string; estimated_minutes: number }>;
  reminder_plan: Array<{ title: string; message: string; remind_at: string; kind: string }>;
  advisor_message: string;
  workflow_trace: string[];
}

export type RecurrenceKind =
  | 'once'
  | 'daily'
  | 'weekdays'
  | 'weekends'
  | 'weekly'
  | 'hourly'
  | 'interval_minutes';

export interface Reminder {
  id: string;
  ticket_id?: string | null;
  title: string;
  message: string;
  remind_at: string;
  kind: string;
  status: string;
  channel_targets: string[];
  recurrence?: RecurrenceKind;
  recurrence_time?: string | null;
  recurrence_days?: number[];
  interval_minutes?: number | null;
  recurrence_label?: string;
  memory_id?: string | null;
  active?: boolean;
  created_at: string;
  sent_at?: string | null;
}

export interface MemoryItem {
  id: string;
  user_id: string;
  category: string;
  content: string;
  importance: number;
  tags: string[];
  source: string;
  created_at: string;
}

export interface KnowledgeDoc {
  id: string;
  title: string;
  source_path: string;
  tags: string[];
  chunk_count: number;
  preview: string;
  updated_at: string;
}

export interface KnowledgeSearchHit {
  document_id: string;
  document_title: string;
  chunk_index: number;
  score: number;
  content: string;
}

export interface SkillInfo {
  name: string;
  category: string;
  description: string;
  enabled: boolean;
}

export interface ConnectorInfo {
  name: string;
  description: string;
  configured: boolean;
}

export interface VoiceOption {
  id: string;
  label: string;
  provider: string;
  language: string;
}

export interface HealthStatus {
  status: string;
  assistant_name: string;
  language: string;
  strictness: string;
  agents: {
    framework: string;
    mode: string;
    model: string;
    root_agent: string;
    sub_agents: string[];
    memory_service: string;
  };
  voice: {
    tts_provider: string;
    default_voice: string;
    stt_provider: string;
  };
  scheduler_running: boolean;
  telegram: {
    configured: boolean;
    running: boolean;
    allowed_chat_ids_count: number;
    webapp_url: string;
    voice_replies: boolean;
  };
  active_ws_calls: number;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'proactive';
  content: string;
  /** What Rin says aloud; shorter than `content` when that holds code or a document. */
  spoken?: string;
  head?: HeadId;
  documents?: TurnDocument[];
  emotion?: AvatarEmotion;
  animation?: AvatarAnimation;
  critique?: CriticalAssessment | null;
  tool_trace?: string[];
  engine_used?: string;
  created_at: string;
}

export interface ProactiveAlert {
  id: string;
  title: string;
  message: string;
  kind: string;
  emotion: AvatarEmotion;
  ticket_id?: string | null;
  reminder_id?: string | null;
}

export interface LipSyncFrame {
  openness: number; // 0..1 overall jaw/mouth opening
  aa: number;
  ih: number;
  ou: number;
  ee: number;
  oh: number;
  isSpeaking: boolean;
}
