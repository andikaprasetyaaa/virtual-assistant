<p align="center">
  <img src="assets/rin-banner.gif" alt="Rin, the animated virtual assistant: blinking, talking with lip-sync and reacting to a headpat" width="100%">
</p>

# System Architecture — RIN Agentic 3D Virtual Assistant

This document specifies the **Clean Architecture (Hexagonal / Ports & Adapters)** blueprint for **RIN**, unifying **Google ADK**, **LangGraph**, **Natural Voice (Neural TTS/STT)**, **ChatdollKit-inspired 3D VRM Avatar Control**, **Proactive Scheduling**, and **Telegram Bot + Mini App**.

---

## 1. High-Level System Topology

```mermaid
flowchart TB
    subgraph Channels["Client Channels"]
        WEB["Web 3D Video-Call Studio\n(React + Three.js + three-vrm)"]
        TG["Telegram Bot & Mini App\n(Text, Voice Notes, Alerts, WebApp)"]
    end

    subgraph Interfaces["Interfaces Layer (Inbound Adapters)"]
        API["FastAPI REST + WebSocket Gateway\n(/ws/call, /api/v1/*)"]
        TGBOT["Telegram Async Bot Adapter\n(python-telegram-bot v21+)"]
        SCHED["APScheduler Proactive Daemon\n(Deadlines, Breakdowns, Briefings)"]
    end

    subgraph Application["Application Layer (Use Cases & Orchestration Ports)"]
        UC_CHAT["ConductConversationUseCase"]
        UC_TICKET["ManageTicketsUseCase"]
        UC_AUDIT["CriticalAuditAndBreakdownUseCase"]
        UC_REMIND["ProactiveReminderUseCase"]
        UC_MEM["MemoryAndKnowledgeUseCase"]
    end

    subgraph Domain["Domain Layer (Zero External Dependencies)"]
        ENT["Entities: Ticket, Subtask, Reminder,\nMemoryItem, KnowledgeDoc, AvatarCue"]
        POL["Policies: CriticalPushbackPolicy,\nPriorityScoringPolicy, TagParser"]
        PORTS["Ports (ABCs): AgentOrchestratorPort,\nWorkflowEnginePort, VoicePorts,\nRepositoryPorts, NotifierPort, SkillPort"]
    end

    subgraph Infrastructure["Infrastructure Layer (Outbound Adapters)"]
        ADK["Google ADK Multi-Agent Orchestrator\n(Root + 5 Specialized Sub-Agents)"]
        LG["LangGraph Stateful Workflows\n(Critical Pushback + Breakdown + Triage)\n+ AsyncSqliteSaver"]
        SKILLS["Modular Skill & Connector Registry\n(Ticketing, Advisor, Breakdown,\nMemory, Knowledge, Webhook/MCP)"]
        VOICE["Natural Voice Pipeline\n(Edge Neural / ElevenLabs / OpenAI TTS;\nGemini / Groq / OpenAI STT)"]
        DB["SQLite Async Store (WAL)\n+ Hybrid Vector Memory/RAG Index"]
    end

    WEB <-->|WebSocket + REST| API
    TG <-->|Bot API Polling/Webhook| TGBOT
    TG -.->|WebApp Launch| WEB

    API --> Application
    TGBOT --> Application
    SCHED --> Application

    Application --> Domain
    Infrastructure -.->|Implements Ports| PORTS
    Application --> PORTS

    ADK <-->|Invokes Workflow Skill| LG
    ADK --> SKILLS
    LG --> SKILLS
    SKILLS --> DB
    API --> VOICE
    TGBOT --> VOICE
```

---

## 2. Clean Architecture Dependency Rule

Dependencies strictly point **inward**:

```
interfaces/ ──▶ application/ ──▶ domain/ ◀── infrastructure/
```

- **`domain/`**: Pure Python dataclasses, enums, value objects, domain policies (`CriticalPushbackPolicy`, `AvatarTagParser`), and abstract `Protocol`/ABC interfaces (`ports/`). **Zero imports** from FastAPI, Google ADK, LangGraph, SQLite, or Telegram.
- **`application/`**: Orchestrates domain entities through abstract ports. Contains cohesive Use Cases (`chat.py`, `tickets.py`, `reminders.py`, `memory_knowledge.py`, `proactive.py`) and DTO schemas.
- **`infrastructure/`**: Concrete implementations of Domain Ports:
  - `agents/adk/`: Google ADK `LlmAgent` hierarchy, `BaseMemoryService` implementation, `Runner` wrapper, and safe Local Heuristic Fallback when `GOOGLE_API_KEY` is not yet provided.
  - `agents/langgraph/`: Stateful cyclic `StateGraph` pipelines with `AsyncSqliteSaver` persistence.
  - `skills/`: Self-registering modular Skills & external `ConnectorRegistry` (MCP/Webhook-ready).
  - `voice/`: Pluggable natural TTS (`EdgeTTSAdapter`, `ElevenLabsTTSAdapter`, `OpenAITTSAdapter`, `KokoroTTSAdapter`) & STT (`GeminiAudioSTTAdapter`, `GroqWhisperSTTAdapter`, `OpenAIWhisperSTTAdapter`).
  - `persistence/`: `aiosqlite` repository implementations + lightweight local TF-IDF/embedding hybrid semantic store (swappable to Postgres/Qdrant/Mem0 via port).
  - `scheduler/`: `APScheduler` proactive monitor for deadlines, un-broken complex tasks, and daily reviews.
  - `channels/telegram/`: Async Telegram bot handlers, voice-note loop, inline keyboards, and outbound proactive notification dispatcher.
- **`interfaces/`**: FastAPI HTTP + WebSocket routes, dependency injection container (`bootstrap.py`), and CLI entrypoints.

---

## 3. Google ADK + LangGraph Synergistic Design

Rather than duplicating responsibilities, **Google ADK** and **LangGraph** each play to their exact architectural strength:

### 3.1 Google ADK — Conversational Multi-Agent Orchestrator
```mermaid
flowchart LR
    ROOT["root_orchestrator\n(Rin Persona + Emotion Director)"]
    ROOT --> A1["task_ticket_agent\n(CRUD, Kanban, Priorities)"]
    ROOT --> A2["critical_advisor_agent\n(Devil's Advocate & Trade-offs)"]
    ROOT --> A3["breakdown_planner_agent\n(Triggers LangGraph Breakdown)"]
    ROOT --> A4["knowledge_memory_agent\n(Long-Term Memory & RAG)"]
    ROOT --> A5["system_integrator_agent\n(Connectors, Webhooks, Future MCP)"]
```
- Manages live user intent routing, persona consistency, ChatdollKit `[face:...]` / `[anim:...]` expression emission, ADK `SessionService`, and persistent `SQLiteADKMemoryService(BaseMemoryService)`.

### 3.2 LangGraph — Deterministic Cyclic Deliberation Pipelines
Used whenever multi-step structured reasoning, workload collision math, conditional branching, and persistent checkpoints (`AsyncSqliteSaver`) are required:

```mermaid
stateDiagram-v2
    [*] --> intake
    intake --> workload_audit: Load active tickets & calendar load
    workload_audit --> critical_review: Compute risk score & conflicts
    critical_review --> formulate_pushback: risk_score >= 55
    critical_review --> step_breakdown: risk_score < 55
    formulate_pushback --> step_breakdown: Build counter-proposal + realistic plan
    step_breakdown --> deadline_and_reminders: Generate atomic steps & reminder slots
    deadline_and_reminders --> finalize_plan: Persist ticket/subtasks/reminders
    finalize_plan --> [*]
```

---

## 4. ChatdollKit-Inspired 3D Avatar & Real-Time Voice Pipeline

Inspired directly by `uezo/ChatdollKit`, every agent response flows through an **Avatar Expression & Speech Pipeline**:

1. **Structured Response Generation**: Rin outputs natural Indonesian/English conversational speech optionally annotated with inline tags:
   - `[face:neutral|happy|skeptical|thinking|concerned|proud|surprised|warm]`
   - `[anim:idle|nod|shake_head|wave|tilt|lean_in|clap]`
   - Internal `<thinking>...</thinking>` blocks (automatically stripped before TTS and UI display).
2. **AvatarTagParser (`domain/services/avatar_tag_parser.py`)**:
   - Extracts clean `spoken_text` (no tags, no markdown symbols that break TTS naturalness).
   - Emits ordered `AvatarCue(emotion, animation, offset_ratio)` timeline events.
3. **Natural TTS Synthesis**:
   - Synthesizes clean MP3/OGG audio using natural neural voices (`edge-tts` `id-ID-GadisNeural` default, ElevenLabs, or OpenAI `gpt-4o-mini-tts` with dynamic tone instructions).
4. **WebSocket Video-Call Stream (`/ws/call/{session_id}`)**:
   - Sends `assistant_thinking` → `avatar_cue` → `assistant_text` → `assistant_audio` (base64 MP3 + cues) → `assistant_done`.
   - Client decodes audio through Web Audio API `AnalyserNode`, computing real-time vocal envelope + formant energy to drive **smooth 60 FPS lip-sync**, synchronized with blinking, eye gaze tracking, breathing, and VRM SpringBone physics.
   - **Barge-In**: If the user starts speaking or sends `{"type": "interrupt"}`, the client immediately halts audio playback and cancels any in-flight backend synthesis task.

---

## 5. Directory Structure

```text
Virtual Assisten/
├── .env.example                    # Complete documented environment template
├── .env                            # Local user config (gitignored, empty secrets)
├── .gitignore
├── Makefile                        # One-command dev, test, build, lint shortcuts
├── docker-compose.yml              # Full-stack containerized deployment
├── docs/
│   ├── PRD.md                      # Product Requirements Document
│   ├── ARCHITECTURE.md             # Clean Architecture & Design Blueprint
│   ├── AVATAR_VRM_GUIDE.md         # Custom Haerin VRoid/VRM model setup guide
│   └── TELEGRAM_SETUP.md           # BotFather + Mini App tunnel setup guide
├── backend/
│   ├── pyproject.toml              # Python 3.12 dependencies & tooling
│   ├── Dockerfile
│   ├── src/rin_assistant/
│   │   ├── config.py               # Pydantic Settings (.env loader)
│   │   ├── domain/
│   │   │   ├── entities/           # ticket.py, reminder.py, memory.py, conversation.py, avatar.py
│   │   │   ├── services/           # pushback_policy.py, avatar_tag_parser.py
│   │   │   └── ports/              # repositories.py, agents.py, voice.py, skills.py, notifications.py
│   │   ├── application/
│   │   │   └── use_cases/          # chat.py, tickets.py, reminders.py, memory_knowledge.py, proactive.py
│   │   ├── infrastructure/
│   │   │   ├── persistence/        # database.py, sqlite_repositories.py, semantic_index.py
│   │   │   ├── skills/             # registry.py, builtin_skills.py, connectors.py
│   │   │   ├── agents/
│   │   │   │   ├── langgraph/      # task_audit_graph.py, daily_triage_graph.py
│   │   │   │   └── adk/            # memory_service.py, orchestrator.py, fallback_reasoner.py
│   │   │   ├── voice/              # tts_adapters.py, stt_adapters.py, factory.py
│   │   │   ├── scheduler/          # proactive_scheduler.py
│   │   │   └── channels/
│   │   │       └── telegram/       # bot.py, notifier.py
│   │   └── interfaces/
│   │       ├── container.py        # Clean Dependency Injection Composition Root
│   │       └── api/                # app.py, schemas.py, routes_*.py, ws_call.py
│   └── tests/                      # Unit & integration pytest suite
├── frontend/
│   ├── package.json
│   ├── tsconfig.json
│   ├── vite.config.ts
│   ├── Dockerfile
│   ├── public/models/              # Drop custom .vrm file here (e.g. avatar.vrm)
│   └── src/
│       ├── types/                  # Strict TypeScript domain & WS protocol types
│       ├── services/               # apiClient.ts, callSocket.ts, audioEngine.ts
│       ├── avatar/                 # AvatarController.ts, HaerinProceduralAvatar.ts, VRMAvatarController.ts
│       └── components/             # AvatarStage.tsx, CallControls.tsx, CockpitDrawer.tsx, TicketsPanel.tsx, ...
├── knowledge/                      # Drop personal .md/.txt knowledge files here
└── scripts/
    └── dev.sh                      # One-command local dev launcher (backend + frontend)
```
