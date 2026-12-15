# RIN — Agentic 3D VRM & Live2D Virtual Assistant

A modular, Clean Architecture **agentic virtual assistant** inspired by [uezo/ChatdollKit](https://github.com/uezo/ChatdollKit), featuring a dual-mode **True 360° 3D VRM & Live2D 2.5D WebGL2 video-call studio**, real-time sub-second **Gemini Live** & local **48 kHz MLX** natural voice, **Google ADK** multi-agent orchestration, **LangGraph** stateful workflows, long-term memory, extensible RAG knowledge base, proactive scheduling, automatic **multilingual adaptation** (responds in whatever language you use), and 24/7 **Telegram BotFather** integration.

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

### 2. True 360° 3D VRM & Live2D 2.5D Studio (Web + Telegram Mini App)
- **True 360° 3D VRM Engine (Default)** ([`Vrm3DHaerinEngine.ts`](frontend/src/avatar/Vrm3DHaerinEngine.ts)) powered by Three.js + `@pixiv/three-vrm` + `@pixiv/three-vrm-animation` with web-optimized models under [`frontend/public/models/`](frontend/public/models/):
  - **3D Noir** *(default)* — glossy dark hair, bangs, expressive anime eyes, MToon cel-shading, and native `SpringBone` hair/outfit physics
  - **3D Y2K Star** *(VRM 1.0)* — twin-tails, star hairpins, choker, and full `VRMC_springBone` physics
  - **3-Layer Human Motion (60 FPS)**: `.vrma` base idle mocap + additive audio-driven conversational arm/hand/torso gestures + split head/neck gaze tracking, `VRM.lookAt` micro-saccades, double blinking, 8 live emotions, and 5-vowel real-time lip-sync (`aa / ih / ou / ee / oh`)
  - **Interactive 360° Touch & Custom `.vrm` Drop**: Smooth damped `OrbitControls` (drag 360°, pinch/scroll zoom, double-click reset), headpat interaction with floating hearts, `Portrait` / `Close-Up` / `Full` responsive camera framing, and instant drag-and-drop support for any custom `.vrm` file
- **Classic Live2D 2.5D Mode** ([`HaerinCustom3DEngine.ts`](frontend/src/avatar/HaerinCustom3DEngine.ts)) switchable in 1 click with 4 bespoke anime styles (`Star Knit`, `Pink Beanie`, `Parted Chic`, `Cozy Knit`) and custom portrait image drop-in support.

### 3. Local 48 kHz Natural Neural Voice (Zero Robotic TTS)
- **Default Voice Engine (`voxcpm2`)**: Runs **OpenBMB VoxCPM2 (`mlx-community/VoxCPM2-8bit`)** natively on Apple Silicon via `mlx-audio` for warm, studio-grade 48 kHz natural Bahasa Indonesia & multilingual speech—with 5 built-in voice personas (`haerin_soft`, `haerin_cheerful`, `haerin_whisper`, `haerin_advisor`, `haerin_bilingual`) and optional zero-shot voice cloning.
- **Fluent Speech-to-Text**: Configurable STT (`gemini`, `groq`, `openai`, or local `lfm3_audio`) for live browser mic input and Telegram voice notes.

### 4. Telegram BotFather & Proactive Reminders
- Full text and natural voice-to-voice replies via Telegram, allowlist security (`TELEGRAM_ALLOWED_CHAT_IDS`), `/call` launcher for the Live2D Web Mini App, and interactive task controls.
- Background **APScheduler** engine sending proactive deadline warnings, breakdown nudges, and daily check-ins synchronized across both Web UI and Telegram.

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
├── frontend/                    # React 19 · TypeScript · Tailwind v4 · Three.js WebGL2 · Cloudflare Workers
│   ├── public/models/           # Web-optimized 3D VRM models (rin_noir, rin_y2k) & idle_loop.vrma mocap
│   ├── public/live2d/           # Alpha-matted Live2D character sheets, depth maps, thumbnails & rigs
│   ├── worker/                  # Cloudflare Worker edge backend, D1 SQLite, Gemini Live WS relay, Telegram webhook
│   └── src/
│       ├── avatar/              # Dual-mode 3D VRM (MToon + SpringBone + VRMA) & Live2D 2.5D WebGL2 engines
│       ├── components/          # Video-call stage, cockpit drawer, ticket/reminder/memory/knowledge UI
│       └── services/            # REST client, WebSocket client, Gemini Live voice call & Web Audio lip-sync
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
