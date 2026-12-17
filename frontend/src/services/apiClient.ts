import { apiUrl } from './endpoints';
import type {
  ConnectorInfo,
  HealthStatus,
  KnowledgeDoc,
  KnowledgeSearchHit,
  MemoryItem,
  Reminder,
  SkillInfo,
  Subtask,
  Ticket,
  TicketAuditResponse,
  VoiceOption,
} from '../types/assistant';
import type {
  GraphEntityDetail,
  GraphOntologySchema,
  GraphSearchHit,
  GraphStatsResponse,
  GraphSubgraphResponse,
  PastChatMemoryStatus,
  ReflectionRun,
  PastChatSearchResponse,
} from '../types/graph';

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(apiUrl(path), {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => res.statusText);
    throw new Error(`API ${res.status}: ${detail}`);
  }
  return (await res.json()) as T;
}

export const apiClient = {
  getHealth: () => request<HealthStatus>('/api/v1/health'),

  chat: (payload: {
    session_id: string;
    message: string;
    voice_enabled: boolean;
    voice_override?: string | null;
  }) =>
    request<{
      session_id: string;
      display_text: string;
      spoken_text: string;
      emotion: string;
      animation: string;
      critique?: TicketAuditResponse['assessment'] | null;
      audio_base64?: string | null;
      audio_mime_type?: string | null;
      tts_provider?: string | null;
      created_ticket_ids: string[];
      scheduled_reminder_ids: string[];
      tool_trace: string[];
      engine_used: string;
    }>('/api/v1/chat', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getChatHistory: (sessionId: string) =>
    request<
      Array<{
        id: string;
        role: 'user' | 'assistant' | 'proactive';
        content: string;
        emotion: string;
        animation: string;
        created_at: string;
      }>
    >(`/api/v1/chat/${encodeURIComponent(sessionId)}/history`),

  listTickets: (activeOnly = false) =>
    request<Ticket[]>(`/api/v1/tickets?active_only=${activeOnly}`),

  createTicket: (payload: {
    title: string;
    description: string;
    priority: string;
    deadline?: string | null;
    estimated_minutes: number;
    run_critical_audit?: boolean;
    auto_breakdown?: boolean;
  }) =>
    request<TicketAuditResponse>('/api/v1/tickets', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateTicket: (ticketRef: string, patch: Record<string, unknown>) =>
    request<Ticket>(`/api/v1/tickets/${encodeURIComponent(ticketRef)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  deleteTicket: (ticketRef: string) =>
    request<{ deleted: boolean }>(`/api/v1/tickets/${encodeURIComponent(ticketRef)}`, {
      method: 'DELETE',
    }),

  auditAndBreakdownTicket: (ticketRef: string, scheduleReminders = true) =>
    request<TicketAuditResponse>(
      `/api/v1/tickets/${encodeURIComponent(ticketRef)}/audit?schedule_reminders=${scheduleReminders}`,
      { method: 'POST' },
    ),

  toggleSubtask: (subtaskId: string, isDone: boolean) =>
    request<Subtask>(`/api/v1/subtasks/${encodeURIComponent(subtaskId)}`, {
      method: 'PATCH',
      body: JSON.stringify({ is_done: isDone }),
    }),

  getDailyTriage: () =>
    request<{
      headline: string;
      top_priorities: Array<Record<string, unknown>>;
      critical_warnings: string[];
      recommended_first_action: string;
      spoken_brief: string;
    }>('/api/v1/triage'),

  listReminders: () => request<Reminder[]>('/api/v1/reminders'),

  createReminder: (payload: {
    title: string;
    message: string;
    in_minutes?: number;
    remind_at?: string;
    kind?: string;
    ticket_id?: string | null;
    recurrence?: string;
    recurrence_time?: string | null;
    recurrence_days?: number[];
    interval_minutes?: number | null;
    save_as_memory?: boolean;
  }) =>
    request<Reminder>('/api/v1/reminders', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateReminder: (
    id: string,
    patch: {
      title?: string;
      message?: string;
      active?: boolean;
      recurrence?: string;
      recurrence_time?: string | null;
      recurrence_days?: number[];
      interval_minutes?: number | null;
      remind_at?: string;
    },
  ) =>
    request<Reminder>(`/api/v1/reminders/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  deleteReminder: (id: string) =>
    request<{ deleted: boolean }>(`/api/v1/reminders/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  getReminder: (id: string) =>
    request<
      Reminder & {
        event?: {
          type: 'proactive_notification';
          title: string;
          message: string;
          kind: string;
          emotion: string;
          ticket_id?: string | null;
          reminder_id?: string | null;
          remind_at?: string | null;
        };
      }
    >(`/api/v1/reminders/${encodeURIComponent(id)}`),

  checkAlarms: () =>
    request<{
      alarms: Array<{
        type: 'proactive_notification';
        title: string;
        message: string;
        kind: string;
        emotion: string;
        ticket_id?: string | null;
        reminder_id?: string | null;
        remind_at?: string | null;
        is_alarm?: boolean;
      }>;
      checked_at: string;
    }>('/api/v1/alarms/check', { method: 'POST' }),

  triggerTestAlarm: (payload: {
    title?: string;
    message?: string;
    send_telegram?: boolean;
    ticket_id?: string | null;
  }) =>
    request<{
      alarm: {
        type: 'proactive_notification';
        title: string;
        message: string;
        kind: string;
        emotion: string;
        ticket_id?: string | null;
        reminder_id?: string | null;
        remind_at?: string | null;
      };
      telegram_sent: number;
    }>('/api/v1/alarms/test', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  snoozeReminder: (id: string, minutes = 30) =>
    request<Reminder>(`/api/v1/reminders/${encodeURIComponent(id)}/snooze?minutes=${minutes}`, {
      method: 'POST',
    }),

  completeReminder: (id: string) =>
    request<{
      status: string;
      rolled_over?: boolean;
      next_remind_at?: string | null;
      reminder?: Reminder | null;
    }>(`/api/v1/reminders/${encodeURIComponent(id)}/complete`, {
      method: 'POST',
    }),

  scanBreakdowns: () =>
    request<{ nudges_created: number; titles: string[] }>('/api/v1/reminders/scan-breakdowns', {
      method: 'POST',
    }),

  listMemories: (query?: string) =>
    request<MemoryItem[]>(
      query ? `/api/v1/memories?query=${encodeURIComponent(query)}` : '/api/v1/memories',
    ),

  addMemory: (payload: { content: string; category: string; importance: number }) =>
    request<MemoryItem>('/api/v1/memories', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  deleteMemory: (id: string) =>
    request<{ deleted: boolean }>(`/api/v1/memories/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  listKnowledge: () => request<KnowledgeDoc[]>('/api/v1/knowledge'),

  ingestKnowledge: (payload: { title: string; content: string; tags?: string[] }) =>
    request<KnowledgeDoc>('/api/v1/knowledge', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  searchKnowledge: (q: string) =>
    request<KnowledgeSearchHit[]>(`/api/v1/knowledge/search?q=${encodeURIComponent(q)}`),

  deleteKnowledge: (id: string) =>
    request<{ deleted: boolean }>(`/api/v1/knowledge/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  listSkills: () =>
    request<{ skills: SkillInfo[]; connectors: ConnectorInfo[] }>('/api/v1/skills'),

  listVoices: () =>
    request<{
      active_provider: string;
      default_voice: string;
      curated_voices: VoiceOption[];
    }>('/api/v1/voice/voices'),

  transcribeAudio: (payload: {
    audio_base64?: string;
    pcm_base64?: string;
    sample_rate?: number;
    mime_type?: string;
  }) =>
    request<{ text: string }>('/api/v1/voice/transcribe', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // --- Neo4j AuraDB Cross-AI Knowledge Graph ---
  getGraphStatus: () => request<GraphStatsResponse>('/api/v1/graph/status'),

  getGraphOntology: () => request<GraphOntologySchema>('/api/v1/graph/ontology'),

  getGraphSubgraph: (params?: { sourceAi?: string | null; entityType?: string | null; limit?: number }) => {
    const qs = new URLSearchParams();
    if (params?.sourceAi) qs.set('source_ai', params.sourceAi);
    if (params?.entityType) qs.set('entity_type', params.entityType);
    if (params?.limit) qs.set('limit', String(params.limit));
    const q = qs.toString();
    return request<GraphSubgraphResponse>(q ? `/api/v1/graph/subgraph?${q}` : '/api/v1/graph/subgraph');
  },

  searchGraph: (q: string, sourceAi?: string | null) => {
    const qs = new URLSearchParams({ q });
    if (sourceAi) qs.set('source_ai', sourceAi);
    return request<GraphSearchHit[]>(`/api/v1/graph/search?${qs.toString()}`);
  },

  getGraphEntity: (nameOrKey: string) =>
    request<GraphEntityDetail>(`/api/v1/graph/entity/${encodeURIComponent(nameOrKey)}`),

  // --- Private memory of past AI chats (owner key → HttpOnly cookie) ---
  getPastChatStatus: () => request<PastChatMemoryStatus>('/api/v1/memory/status'),

  unlockPastChats: (key: string) =>
    request<{ unlocked: boolean }>('/api/v1/access/unlock', { method: 'POST', body: JSON.stringify({ key }) }),

  lockPastChats: () => request<{ unlocked: boolean }>('/api/v1/access/lock', { method: 'POST' }),

  /** Run self-learning now over the owner's recent conversations (owner only). */
  reflectNow: () => request<ReflectionRun>('/api/v1/memory/reflect', { method: 'POST' }),

  searchPastChats: (q: string, sourceAi?: string | null) => {
    const qs = new URLSearchParams({ q, limit: '8' });
    if (sourceAi) qs.set('source_ai', sourceAi);
    return request<PastChatSearchResponse>(`/api/v1/memory/search?${qs.toString()}`);
  },
};
