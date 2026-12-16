<p align="center">
  <img src="docs/assets/rin-banner.gif" alt="Rin, the animated virtual assistant: blinking, talking with lip-sync and reacting to a headpat" width="100%">
</p>

# RIN — Agentic Live2D Virtual Assistant

A modular, Clean Architecture **agentic virtual assistant** inspired by [uezo/ChatdollKit](https://github.com/uezo/ChatdollKit), featuring an interactive **stylized anime portrait Live2D 2.5D WebGL2 video-call studio**, real-time sub-second **Gemini Live** & local **48 kHz MLX** natural voice, **Google ADK** multi-agent orchestration, **LangGraph** stateful workflows, long-term memory, extensible RAG knowledge base, proactive scheduling, automatic **multilingual adaptation** (responds in whatever language you use), and 24/7 **Telegram BotFather** integration.

---

## Key Features

### 1. Multi-Agent Orchestration (Google ADK + LangGraph)
- **Google ADK Hierarchy**: A root orchestrator (`rin_root_orchestrator`) delegating cleanly across 5 specialized sub-agents:
  - `task_ticket_agent` — task tracking, priority updates, status transitions, and deadlines
  - `critical_advisor_agent` — anti-sycophancy devil's advocate that challenges unrealistic deadlines, scope creep, and workload collisions with actionable counter-proposals
  - `breakdown_planner_agent` — turns vague or oversized tasks into concrete atomic steps with time estimates
  - `knowledge_memory_agent` — persists long-term personal preferences/facts (`SQLiteADKMemoryService`) and retrieves local knowledge documents
  - `system_integrator_agent` — extensible connector & skill registry ready to plug into external systems
- **LangGraph Stateful Cyclic Workflows** (`AsyncSqliteSaver`):
  - **Critical Pushback Audit** (deadline feasibility, workload collision detection, counter-proposal generation)
  - **Atomic Task Breakdown** (dependency-aware sub-step planner)
  - **Daily Priority Triage** (morning focus plan & evening review)

### 2. Stylized Anime Portrait Single-Mesh Live2D 2.5D Studio (Web + Telegram Mini App)
- Built in pure Three.js WebGL2 GLSL ([`HaerinCustom3DEngine.ts`](frontend/src/avatar/HaerinCustom3DEngine.ts)) with **zero multi-image cross-fade ghosting** and **4 switchable cel-shaded anime portrait styles** inspired by Haerin under [`frontend/public/live2d/`](frontend/public/live2d/):
  - **Haerin Star Knit** *(default, thigh-up)*
  - **Haerin Pink Beanie** *(thigh-up)*
  - **Haerin Parted Chic** *(editorial bust)*
  - **Haerin Cozy Knit** *(editorial bust)*
- **Real-Time 60 FPS Animation**:
  - 96×128 anatomical depth-relief mesh with smooth 2.5D parallax, natural breathing, neck-joint head tilt, and spring-damped flowing hair physics
  - Living iris gaze tracking & autonomous micro-saccades, snappy skin-matched double blinking, playful wink, joyful `^ ^` headpat reaction with floating hearts, and 8 live facial emotions (`warm`, `happy`, `proud`, `thinking`, `skeptical`, `concerned`, `surprised`, `neutral`)
  - Single-mesh 5-vowel lip-sync synchronized to live audio spectrum + instant **Barge-In Interrupt**
  - Interactive touch controls (click head for headpat, click body to cycle poses, drag for 2.5D parallax, camera presets: `Portrait`, `Close-Up`, `Full View`, and drag-and-drop custom portrait support)

### 3. Local 48 kHz Natural Neural Voice (Zero Robotic TTS)
- **Default Voice Engine (`voxcpm2`)**: Runs **OpenBMB VoxCPM2 (`mlx-community/VoxCPM2-8bit`)** natively on Apple Silicon via `mlx-audio` for warm, studio-grade 48 kHz natural Bahasa Indonesia & multilingual speech—with 5 built-in voice personas (`haerin_soft`, `haerin_cheerful`, `haerin_whisper`, `haerin_advisor`, `haerin_bilingual`) and optional zero-shot voice cloning.
- **Fluent Speech-to-Text**: Configurable STT (`gemini`, `groq`, `openai`, or local `lfm3_audio`) for live browser mic input and Telegram voice notes.

### 4. Persistent Long-Term Memory, Recurring Routines & Auto-Call Alarms
- **Persistent D1 Memory + Recurring Routines**: Long-term memories in Cloudflare D1 auto-deduplicate and link directly to persistent recurring reminders (`daily`, `weekdays`, `weekends`, `weekly`, `hourly`, `interval_minutes`) computed deterministically in `Asia/Makassar` (WITA). Recurring routines automatically roll over to their next occurrence across Web & Telegram instead of expiring after one alert, and can be created naturally via Web chat, Live Voice Call, Alerts UI, or Telegram (`/alarm daily 12:00 ...`, `/alarm every 2h ...`).
- **Real-Time Auto-Call & Deadline Alarms**: Cloudflare Workers 1-minute cron (`* * * * *`) + triple-redundant Web poller & exact-second scheduler automatically monitor active task deadlines (pre-deadline 15-minute alarm + exact deadline alarm) and recurring routines.
- **Interactive Web Auto-Call**: Plays a synthesized Web Audio polyphonic ringtone (+ mobile vibration & native OS Browser Notifications) with an incoming call overlay—clicking **Answer** immediately connects Rin's live voice call to brief you on the task, or tap **Snooze 10m** (re-arming both Web & Telegram) or **Done**.
- **24/7 Telegram Integration**: Full text & natural voice-to-voice replies, `/alarm` one-shot & recurring commands, inline **Answer Call** Mini App deep-link (`?autocall=1&alarm_id=...`), live **Snooze / Done / Pause Routine** callback buttons, and Haerin voice-note alarm delivery with allowlist security (`TELEGRAM_ALLOWED_CHAT_IDS`).

---

## Architecture Overview

```text
├── backend/                     # Python 3.12 · FastAPI · Clean Architecture
│   ├── src/rin_assistant/
│   │   ├── domain/              # Pure entities, enums, critical pushback rules, avatar tag parser
│   │   ├── application/         # Use cases, ADK orchestrator, LangGraph workflows, scheduler, skills
│   │   ├── infrastructure/      # SQLite async repos, VoxCPM2 MLX voice, STT, Telegram BotFather, RAG
│   │   └── interfaces/          # FastAPI REST endpoints & real-time WebSocket video-call hub
│   └── tests/                   # Async pytest suite (REST, WebSocket, ADK, LangGraph, voice, Telegram)
├── frontend/                    # React 19 · TypeScript · Tailwind v4 · Three.js WebGL2
│   ├── public/live2d/           # Alpha-matted Live2D character sheets, depth maps, thumbnails & rigs
│   └── src/
│       ├── avatar/              # Single-mesh Live2D 2.5D GLSL WebGL2 engine
│       ├── components/          # Video-call stage, cockpit drawer, ticket/reminder/memory/knowledge UI
│       └── services/            # REST client, WebSocket client, Web Audio 5-vowel lip-sync analyzer
├── scripts/
│   ├── dev.sh                   # One-command backend + frontend launcher
│   └── prepare_live2d_haerin.py # Alpha matting, depth map & sub-pixel facial landmark calibration pipeline
├── docs/                        # PRD, Architecture, Live2D Avatar Guide, Telegram Setup Guide
├── knowledge/                   # Local Markdown/text knowledge base indexed by the RAG retriever
├── .env.example                 # Template environment configuration (copy to .env)
├── docker-compose.yml           # Containerized setup
└── Makefile                     # Developer shortcuts
```

---

## Prerequisites

- **Python** 3.12+
- **Node.js** 20+ & **npm**
- **Apple Silicon Mac** *(recommended for local 48 kHz MLX `VoxCPM2-8bit` voice synthesis; text-only mode works on any platform via `VOICE_ENGINE=none`)*
- Optional API keys (configured in `.env`):
  - `GOOGLE_API_KEY` from [Google AI Studio](https://aistudio.google.com/apikey) — enables full Google ADK reasoning & Gemini STT
  - `TELEGRAM_BOT_TOKEN` from [@BotFather](https://t.me/BotFather) & `TELEGRAM_ALLOWED_CHAT_IDS` from [@userinfobot](https://t.me/userinfobot) — enables Telegram integration

---

## Quick Start

### 1. Clone & Configure Environment

```bash
git clone https://github.com/andikaprasetyaaa/virtual-assistant.git
cd virtual-assistant
cp .env.example .env
```

Edit `.env` and fill in your keys (`.env` is gitignored and never committed):

```dotenv
GOOGLE_API_KEY=your_gemini_api_key
TELEGRAM_BOT_TOKEN=your_botfather_token
TELEGRAM_ALLOWED_CHAT_IDS=your_numeric_chat_id
```

### 2. Install Dependencies

**Backend:**
```bash
cd backend
python3.12 -m venv .venv
source .venv/bin/activate
pip install -e ".[dev]"
cd ..
```

**Frontend:**
```bash
cd frontend
npm install
cd ..
```

### 3. Run Locally

```bash
make dev
```

Or start each service individually:
```bash
make backend   # FastAPI + WebSocket + ADK + LangGraph + VoxCPM2 MLX + Telegram -> http://localhost:8000
make frontend  # Vite Live2D Video-Call Web Studio                              -> http://localhost:5173
```

- **Live2D Video-Call Studio**: `http://localhost:5173`
- **API & Interactive Swagger Docs**: `http://localhost:8000/docs`

---

## Testing & Verification

```bash
# Backend linter & async unit/integration tests
make lint
make test

# Frontend TypeScript check & production build
make typecheck
make build-frontend
```

---

## Documentation

- [Product Requirements Document (PRD)](docs/PRD.md)
- [Clean Architecture & System Design](docs/ARCHITECTURE.md)
- [Live2D 2.5D Haerin Studio & Natural Voice Guide](docs/AVATAR_VRM_GUIDE.md)
- [Telegram BotFather & Mini App Setup Guide](docs/TELEGRAM_SETUP.md)
- [Cloudflare Pages & GitHub Actions CI/CD Guide](docs/CLOUDFLARE_DEPLOY.md)

---

## Security Notes

- Never commit `.env`, API keys, Telegram bot tokens, or local SQLite databases (`data/*.db`)—all are excluded via [`.gitignore`](.gitignore).
- Set `TELEGRAM_ALLOWED_CHAT_IDS` in `.env` so only your own Telegram account can access your private tasks, reminders, and memories.
