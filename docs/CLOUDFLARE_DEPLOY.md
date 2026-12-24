<p align="center">
  <img src="assets/rin-banner.gif" alt="Rin, the animated virtual assistant: blinking, talking with lip-sync and reacting to a headpat" width="100%">
</p>

# Cloudflare Workers Static Assets & GitHub Actions CI/CD Guide

RIN uses a clean hybrid Cloudflare deployment architecture:
- **Frontend (`frontend/`) -> Cloudflare Workers Static Assets**: Deployed globally on Cloudflare's edge CDN over HTTPS (live at `https://rin-virtual-assistant.roronoaandikaprasetya.workers.dev`), enabling browser microphone access and Telegram Web Mini App.
- **Backend (`backend/`) -> Local Apple Silicon Mac (via Cloudflare Tunnel) or Docker Host**: Keeps your private SQLite database, APScheduler reminders, Telegram BotFather listener, Google ADK + LangGraph orchestrator, and local 48 kHz **VoxCPM2 MLX** voice running securely at full speed while exposing an encrypted `https://` + `wss://` endpoint to your Cloudflare frontend.

---

## 1. Local One-Command Cloudflare Deploy

```bash
# Authenticate once with Cloudflare OAuth
cd frontend && npm run cf:login

# Build & deploy live to Cloudflare
make deploy-cloudflare
```

---

## 2. GitHub Actions CI/CD Workflows

1. **[`.github/workflows/ci.yml`](../.github/workflows/ci.yml)** — Runs on every push and pull request to `main`:
   - **Backend**: Python 3.12, `ruff check src tests`, and async `pytest -v`.
   - **Frontend**: Node.js 24, `npm ci`, `npm run typecheck`, and `npm run build`.
2. **[`.github/workflows/deploy-cloudflare.yml`](../.github/workflows/deploy-cloudflare.yml)** — Runs automatically after CI passes:
   - Production deploy (`wrangler deploy`) on push to `main`.
   - Version upload (`wrangler versions upload --preview-alias pr-<number>`) on Pull Requests. It gets no address: `preview_urls` is off, because such an address is public and uses the production database. Turn it on only behind Cloudflare Access.

### GitHub Repository Secrets & Variables
In `Settings -> Secrets and variables -> Actions`:

| Type | Name | Value / Notes |
| --- | --- | --- |
| Secret | `CLOUDFLARE_API_TOKEN` | Cloudflare Dashboard -> **My Profile -> API Tokens -> Create Token** -> **Edit Cloudflare Workers** template |
| Secret | `CLOUDFLARE_ACCOUNT_ID` | Your 32-hex Cloudflare Account ID (visible via `npx wrangler whoami`) |
| Variable *(optional)* | `VITE_API_BASE_URL` | Your Cloudflare Tunnel or hosted FastAPI HTTPS URL (e.g. `https://rin-api.yourdomain.com`) |
| Variable *(optional)* | `VITE_WS_BASE_URL` | Optional; auto-derived as `wss://...` from `VITE_API_BASE_URL` when omitted |

> **Another backend** needs a build with `VITE_API_BASE_URL`, and its `https:` and `wss:` address in `connect-src` in `frontend/public/_headers`. `?api=https://…` in the address works only with `npm run dev`: on the live site such a link could send your access key to somebody else's server.

---

## 3. Connect Your Local Mac Backend via Cloudflare Tunnel

Start your local backend (`make backend`), then expose it securely over HTTPS/WSS:
```bash
# Quick Tunnel (instant https://*.trycloudflare.com URL)
make tunnel

# Or Named Zero Trust Tunnel (permanent custom subdomain)
CLOUDFLARE_TUNNEL_TOKEN=<your_tunnel_token> make tunnel
```

Update `.env` on your Mac so Telegram `/call` launches your live Cloudflare URL:
```dotenv
TELEGRAM_WEBAPP_URL=https://rin-virtual-assistant.roronoaandikaprasetya.workers.dev
CORS_ORIGINS=http://localhost:5173,https://rin-virtual-assistant.roronoaandikaprasetya.workers.dev
```

---

## 4. AI Brain & Web Research Keys (Worker Secrets)

The Worker chat brain answers in JSON and can run up to two research rounds per turn (`web_search` / `read_url`) before replying, with sources appended. Live voice calls get the same two tools as function calls.

| Secret | Required? | What it enables |
| --- | --- | --- |
| `RIN_ACCESS_KEY` | Yes | The owner key. Tasks, memories, chat history, projects and settings open only with it ([RIN_HEADS.md](RIN_HEADS.md#the-lock)); a deploy without it is refused |
| `GOOGLE_API_KEY` | Yes (voice, STT, TTS, Live) | Primary chat brain (`CHAT_MODEL`), Gemini `url_context` page reading, and Google Search grounding when the key's project has grounding quota (Gemini 3+ grounding is not included in the free tier; with billing on, 5,000 searches/month are free, then $14 per 1,000) |
| `DEEPSEEK_API_KEY` | Recommended | Fallback brain when Gemini fails, and the brain for nightly self-learning (`REFLECTION_PROVIDER`). With the official API (`DEEPSEEK_BASE_URL` unset or `https://api.deepseek.com`) also server-side DeepSeek web search and the DeepSeek Fetch API |
| `TAVILY_API_KEY` | Optional | Extra web search provider (free plan: 1,000 credits/month, no card) |

```bash
cd frontend
npx wrangler secret put RIN_ACCESS_KEY     # a long random key: openssl rand -base64 32
npx wrangler secret put DEEPSEEK_API_KEY   # key for the endpoint in DEEPSEEK_BASE_URL (prepaid balance)
npx wrangler secret put TAVILY_API_KEY     # optional, from app.tavily.com
```

Provider chains (a provider that answers with a quota/auth error is skipped for 15 minutes):
- **Brain**: `CHAT_PROVIDER` var — `auto` (Gemini, then DeepSeek), `deepseek` (DeepSeek, then Gemini) or `gemini` (Gemini only). `DEEPSEEK_MODEL` defaults to `deepseek-flash`; `DEEPSEEK_BASE_URL` points at any OpenAI-compatible DeepSeek endpoint (a reseller is used for chat only: its JSON mode is not strict, so a prose answer is sent back once to be rewritten as JSON). A 402 (balance used up) falls through to Gemini.
- **web_search**: Gemini Google Search grounding -> DeepSeek web search -> Tavily -> Wikipedia (keyless fallback, encyclopedic only).
- **read_url**: direct fetch (HTML -> text) -> Gemini `url_context` (also reads PDFs) -> DeepSeek Fetch API. Only public `http(s)` URLs are opened.

Check what is active with `GET /api/v1/health` (`agents.brain_order`, `agents.web_search_providers`).
