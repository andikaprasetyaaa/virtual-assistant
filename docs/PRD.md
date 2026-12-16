<p align="center">
  <img src="assets/rin-banner.gif" alt="Rin, the animated virtual assistant: blinking, talking with lip-sync and reacting to a headpat" width="100%">
</p>

# Product Requirements Document (PRD) — RIN Agentic 3D Virtual Assistant

> **Version**: 1.0.0  
> **Codename**: `RIN` (Responsive Intelligent Navigator)  
> **Inspiration**: [uezo/ChatdollKit](https://github.com/uezo/ChatdollKit) (VRM expression/animation tagging, streaming voice & barge-in) + Haerin (NewJeans)-inspired chic, cute, observant 3D persona  
> **Architecture Standard**: Clean Architecture (Hexagonal / Ports & Adapters) + Google ADK + LangGraph

---

## 1. Executive Summary & Vision

**RIN** is a personal, modular, **agentic 3D virtual assistant** designed to act as a genuine thinking partner — not a passive chatbot or blind yes-man. She helps the user track tasks via a structured ticketing system, breaks ambiguous goals into executable steps, manages schedules and deadlines, sends proactive reminders, and delivers **critical pushback (devil's advocate)** with constructive advice whenever plans are unrealistic, overloaded, or misaligned with the user's real priorities.

Users interact with RIN across two seamless, unified channels:
1. **Web 3D Video-Call Studio** — A real-time, FaceTime-like interactive 3D avatar interface featuring an expressive, cute, animated Haerin-inspired 3D character (supporting both a built-in stylized 3D character and drop-in `.vrm` avatars via `@pixiv/three-vrm`), driven by **natural neural voice** (never robotic browser TTS), live audio lip-sync, eye gaze tracking, and ChatdollKit-style `[face:...]` / `[anim:...]` behavioral tags.
2. **Telegram Bot + Mini App** — Connected via Telegram BotFather token (configured cleanly in `.env`), offering text chat, natural voice-note conversations, proactive breakdown & deadline notifications with interactive inline buttons, and a one-tap **Telegram WebApp** launcher into the 3D video-call interface.

The platform is engineered from day one as an **extensible orchestrator**: future knowledge bases, personal documents, calendars, project boards, webhooks, and MCP servers plug cleanly into its modular Skill & Connector Registry without touching core domain logic.

---

## 2. Target User & Core Jobs-to-be-Done (JTBD)

| Job-to-be-Done | Problem Today | RIN's Agentic Solution |
|---|---|---|
| **Task Tracking & Ticketing** | Scattered notes, forgotten deliverables, unclear status | Structured Ticket & Subtask lifecycle (`backlog → todo → in_progress → blocked → done`) with priority scoring and audit trail |
| **Actionable Next Steps** | Analysis paralysis on large/vague goals | LangGraph **Task Breakdown Engine** decomposes goals into 15–60 min atomic steps with recommended first action |
| **Critical Pushback & Advice** | Standard AI agrees with bad timelines and scope creep | **Critical Advisor Sub-Agent + Audit Graph** challenges unrealistic deadlines, detects workload collisions, flags scope creep, and proposes concrete trade-offs |
| **Deadlines & Proactive Nudges** | Passive tools wait to be opened; tasks slip silently | **APScheduler Proactive Engine** fires breakdown prompts, deadline countdowns, and daily triage alerts via both WebSocket UI and Telegram |
| **Natural Video-Call Presence** | Text chat feels cold; robotic TTS breaks immersion | Interactive 3D avatar with natural neural TTS (`Edge Neural` / `ElevenLabs` / `OpenAI gpt-4o-mini-tts`), real-time lip-sync, gaze tracking, and emotional expressions |
| **Anywhere Access (Web + Telegram)** | Away from desktop or on mobile | Seamless sync between Web 3D Call and Telegram Bot (text, voice notes, proactive alerts, Mini App video call) |
| **Extensible Brain & Systems** | Siloed assistant without personal knowledge or system links | Modular **Memory Service**, **Knowledge Base (RAG)**, **Skill Registry**, and **Connector/MCP Adapter** ready for future integrations |

---

## 3. Persona & Behavioral Contract

### 3.1 Character Identity (Configurable via `.env`)
- **Default Name**: `Rin` (customizable via `ASSISTANT_NAME`)
- **Visual Aesthetic**: Cute, chic, calm cat-like charm inspired by Haerin (NewJeans) — sleek dark straight hair with wispy bangs, expressive almond/cat-like eyes, subtle blush, natural cozy-modern styling, smooth idle movement, breathing, blinking, and responsive head/hand animations.
- **Voice Style**: Warm, crisp, conversational natural female neural voice (Indonesian `id-ID-GadisNeural` default, or ElevenLabs / OpenAI expressive natural voices). **Strictly no robotic system TTS.**

### 3.2 Critical Pushback Protocol (Non-Negotiable Behavior)
RIN must **never** be a sycophant. Before blindly accepting a task or deadline, she evaluates 5 heuristics:
1. **Deadline Feasibility**: Does estimated effort exceed available hours before the deadline?
2. **Workload Collision**: Does the user already have high-priority/urgent tickets competing for the same window?
3. **Scope Clarity**: Is the request vague ("build everything tonight") without concrete deliverables?
4. **Priority Alignment**: Is a low-impact task crowding out a critical upcoming deadline?
5. **Sustainability / Burnout Guard**: Are back-to-back impossible commitments piling up?

When pushback is triggered (`risk_score >= 55`), RIN responds with `[face:skeptical]` or `[face:concerned]`, states **why** cleanly and respectfully (no lecturing, concise & sharp), and always pairs every objection with **1–2 concrete counter-proposals** (e.g., cut scope to MVP, move deadline by X days, or defer Ticket #Y).

---

## 4. Functional Requirements

### FR-01: Multi-Agent Orchestration (Google ADK + LangGraph)
- **Google ADK (`google-adk`)** serves as the top-level conversational orchestrator (`root_orchestrator`) delegating across specialized sub-agents:
  - `task_ticket_agent`: Ticket CRUD, status transitions, prioritization, backlog overview.
  - `critical_advisor_agent`: Devil's advocate audit, trade-off analysis, strategic advice.
  - `breakdown_planner_agent`: Invokes the LangGraph breakdown & scheduling pipeline.
  - `knowledge_memory_agent`: Long-term memory recall/storage and RAG knowledge search.
  - `system_integrator_agent`: Executes registered external connectors/webhooks/future MCP tools.
- **LangGraph (`langgraph`)** executes stateful, checkpointed (`AsyncSqliteSaver`) multi-step workflows:
  - **Task Intake, Critical Audit & Breakdown Graph**: `intake → workload_audit → critical_review → [challenge_or_proceed] → step_breakdown → deadline_plan → persist_ticket`.
  - **Daily Triage & Coaching Graph**: Scans active/overdue tickets + memory context → generates prioritized daily plan and critical warnings.

### FR-02: Ticketing & Task Management Skill
- Full ticket schema: `id` (`RIN-001`), `title`, `description`, `status`, `priority` (`low|medium|high|critical`), `deadline`, `estimated_minutes`, `tags`, `subtasks[]`, `critique_notes`, `risk_score`, `created_at`, `updated_at`.
- Subtasks support `order`, `title`, `estimated_minutes`, `is_done`, `due_at`.
- Supports quick filters (overdue, due today, high priority, blocked) and Kanban state transitions.

### FR-03: Proactive Breakdown & Reminder Notifications
- Background async scheduler (`APScheduler`) monitors:
  - Explicit reminders set by user or AI (`reminder_at`, recurrence optional).
  - Automatic **Unbroken Complex Task Nudges**: detects high-effort tickets (`>= 90 min` or high priority) that lack subtasks and proactively notifies the user to break them down.
  - Automatic **Deadline Countdown Alerts**: 24h before, 3h before, and overdue escalations.
  - Daily morning planning brief & evening review check-in (configurable schedule).
- Notifications dispatch simultaneously to connected **Web 3D Call sessions (WebSocket)** and **Telegram Bot chats**.

### FR-04: Memory & Extensible Knowledge Base
- **Short-term Session Memory**: ADK `SessionService` + LangGraph `AsyncSqliteSaver` thread checkpoints.
- **Long-term Personal Memory**: Custom `BaseMemoryService` implementation persisted in SQLite with hybrid semantic/lexical vector scoring (stores user preferences, habits, work constraints, recurring goals, past pushback decisions).
- **Knowledge Base (RAG)**: Ready-to-populate document store (`.md`, `.txt`, `.json` ingestion via folder watcher/CLI/REST API/UI) with chunking and semantic retrieval, so the user can plug in their own docs and SOPs anytime.

### FR-05: ChatdollKit-Inspired 3D Video-Call Web Interface
- Full-screen interactive WebGL studio scene built with React + TypeScript + Three.js + `@pixiv/three-vrm`.
- **Out-of-the-box Stylized 3D Avatar**: Animated cute Haerin-inspired 3D character with blinking, eye gaze tracking, breathing, idle sway, facial expressions (`neutral`, `happy`, `skeptical`, `thinking`, `concerned`, `proud`, `surprised`, `warm`), gestures (`nod`, `shake_head`, `wave`, `tilt`, `lean_in`), and real-time audio-driven lip-sync.
- **Native `.vrm` Avatar Support**: Drag-and-drop or place any custom `.vrm` file (VRoid Studio standard) to upgrade/swap the 3D character seamlessly with VRM `expressionManager`, `lookAt`, and `SpringBone` hair physics.
- **Real-Time Call UX**: Push-to-talk + continuous mic mode, **barge-in interrupt** (stops AI audio immediately when user speaks or clicks Interrupt), live animated waveform, emotion tag indicator, subtitles, and collapsible Agentic Cockpit drawer (Chat, Tickets, Reminders, Memory/Knowledge, Skills).

### FR-06: Natural Voice Pipeline (Zero Robotic Voice)
- Pluggable TTS Strategy (selected via `TTS_PROVIDER` in `.env`):
  - `edge` (**Default, Zero API Key**): Microsoft Neural Voices (`id-ID-GadisNeural`, `en-US-AvaMultilingualNeural`, `ko-KR-SunHiNeural`) — natural intonation & phrasing.
  - `elevenlabs`: ElevenLabs Multilingual v2 / Flash v2.5 for ultra-realistic conversational voice.
  - `openai`: `gpt-4o-mini-tts` with dynamic voice emotion instructions matched to `[face:...]` tag.
  - `kokoro`: Local open-weights Kokoro ONNX adapter scaffold for offline privacy.
- Pluggable STT Strategy (`STT_PROVIDER` in `.env`):
  - `gemini` (multimodal audio via `GOOGLE_API_KEY` — zero extra key needed!), `groq` (`whisper-large-v3-turbo`), `openai` (`whisper-1`), plus Web client microphone capture.
- ChatdollKit-style tag parser strips `<thinking>...</thinking>` CoT blocks and `[face:...]`, `[anim:...]` tags from spoken audio while emitting synchronized avatar cues to the 3D renderer.

### FR-07: Telegram Bot & Interactive Mini App
- Configured via `TELEGRAM_BOT_TOKEN` (from `@BotFather`) and `TELEGRAM_ALLOWED_CHAT_IDS` in `.env`.
- Supports:
  - Natural text conversations synced with the same memory & ticketing database as Web.
  - **Voice-to-Voice on Telegram**: Receive Telegram voice messages → STT → ADK/LangGraph → reply with **natural neural voice note** + clean summary + interactive action buttons.
  - **Commands**: `/start`, `/call` (launches 3D Video-Call Mini App via `WebAppInfo`), `/tasks`, `/add`, `/audit`, `/breakdown`, `/remind`, `/memory`, `/brief`, `/status`.
  - **Interactive Inline Keyboards**: Accept/Challenge pushback, auto-breakdown ticket, snooze/complete reminder directly from Telegram.

### FR-08: Modular Skills & Future System Integration (Orchestrator)
- Clean `SkillRegistry` + `IntegrationConnector` port so external tools (Google Calendar, Notion, GitHub, Jira, Home Automation, custom MCP servers, webhooks) can be added as self-contained adapter modules without modifying core code.

---

## 5. Non-Functional Requirements

| Category | Requirement |
|---|---|
| **Architecture** | Strict Clean Architecture (`domain` → `application` → `infrastructure` → `interfaces`), dependency inversion via `Protocol`/ABC ports, high modularity, SOLID principles |
| **Security & Privacy** | Zero hardcoded secrets; `.env` excluded from git; Telegram strict `TELEGRAM_ALLOWED_CHAT_IDS` allowlist; parameterized SQL queries; zero telemetry/malware; strict CORS |
| **Reliability & Fallback** | Graceful degradation when optional API keys are not yet configured (Demo/Local Heuristic Reasoner + Edge Neural TTS allow immediate local testing before keys are entered) |
| **Latency** | Streaming WebSocket response chunks + fast neural TTS synthesis; instant client-side barge-in cancellation (<100ms audio stop) |
| **Observability** | Structured logging (`structlog`/JSON logs), health-check endpoint (`/api/v1/health`) reporting status of ADK, LangGraph, DB, Scheduler, Voice, and Telegram |
| **Testability** | Automated unit & integration tests (`pytest`) covering domain logic, ticketing, critical audit LangGraph workflow, tag parser, memory/knowledge retrieval, and REST/WebSocket APIs; TypeScript strict compile & Vite production build check |

---

## 6. Out-of-Scope for v1.0 (Designed for Easy v1.1+ Expansion)
- Real-time server-side 3D WebRTC video rendering into Telegram native group video calls (Telegram Bot API does not natively support bot-initiated 1:1 WebRTC video calls; therefore v1.0 delivers **Telegram Mini App 3D Video Call** + **Telegram Voice-to-Voice Interactive Mode** — the cleanest, official, zero-hack solution!).
- Multi-tenant authentication / cloud billing (v1.0 is personal single-owner hardened deployment).

---

## 7. Success Criteria (Definition of Done)
1. Complete `PRD.md`, `ARCHITECTURE.md`, `AVATAR_VRM_GUIDE.md`, and `TELEGRAM_SETUP.md`.
2. `.env.example` and safe `.env` template ready for the user to insert `GOOGLE_API_KEY`, `TELEGRAM_BOT_TOKEN`, and optional voice keys.
3. Clean Architecture Python backend passing all automated `pytest` suites (Domain, LangGraph, ADK wiring, Skills, Ticketing, Memory, Knowledge, Voice tag parser, FastAPI endpoints).
4. TypeScript + Three.js + `@pixiv/three-vrm` 3D Video-Call frontend building cleanly (`tsc` + `vite build`) and verified running live against the backend.
5. Telegram bot module cleanly integrated, unit-tested, and auto-activates the moment `TELEGRAM_BOT_TOKEN` is populated in `.env`.
