# Cloudflare Pages & GitHub Actions CI/CD Deployment Guide

RIN uses a clean hybrid Cloudflare deployment architecture:
- **Frontend (`frontend/`) -> Cloudflare Pages**: Global edge CDN serving the Live2D 2.5D WebGL2 Studio over HTTPS (enabling browser microphone access and Telegram Web Mini App).
- **Backend (`backend/`) -> Local Apple Silicon Mac (via Cloudflare Tunnel) or Docker Host**: Keeps your private SQLite database, APScheduler reminders, Telegram BotFather listener, Google ADK + LangGraph orchestrator, and local 48 kHz **VoxCPM2 MLX** voice running securely at full speed while exposing an encrypted `https://` + `wss://` endpoint to Cloudflare Pages.

---

## 1. GitHub Actions Workflows Included

1. **[`.github/workflows/ci.yml`](../.github/workflows/ci.yml)** — Runs automatically on every push and pull request to `main`:
   - **Backend**: Python 3.12, `ruff check src tests`, and full async `pytest -v`.
   - **Frontend**: Node.js 20, `npm ci`, `npm run typecheck`, and `npm run build`.
2. **[`.github/workflows/deploy-cloudflare.yml`](../.github/workflows/deploy-cloudflare.yml)** — Runs after CI passes on pushes/PRs to `main` (and supports manual `workflow_dispatch`):
   - Builds `frontend/dist` with your `VITE_API_BASE_URL` / `VITE_WS_BASE_URL` variables.
   - Publishes automatically to **Cloudflare Pages** via `cloudflare/wrangler-action@v3` (production deploy on `main`, preview URL on PRs).

---

## 2. Configure GitHub Repository Secrets & Variables

In your GitHub repository (`Settings -> Secrets and variables -> Actions`):

### Repository Secrets (required for auto-deploy)
| Secret Name | Where to get it |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | Cloudflare Dashboard -> **My Profile -> API Tokens -> Create Token** with **Account · Cloudflare Pages · Edit** permission |
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare Dashboard -> **Workers & Pages** -> right sidebar **Account ID** |

### Repository Variables (optional)
| Variable Name | Default / Example |
| --- | --- |
| `CLOUDFLARE_PAGES_PROJECT` | `rin-virtual-assistant` (auto-created or pre-created in Cloudflare Pages) |
| `VITE_API_BASE_URL` | `https://rin-api.yourdomain.com` (your Cloudflare Tunnel / backend HTTPS URL) |
| `VITE_WS_BASE_URL` | Optional; auto-derived as `wss://...` from `VITE_API_BASE_URL` if left empty |

> **Tip**: You can also test a temporary backend URL without rebuilding by opening `https://<your-site>.pages.dev/?api=https://<tunnel>.trycloudflare.com` (or `?api=reset` to clear it).

---

## 3. Connect Your Local Mac Backend via Cloudflare Tunnel

Install `cloudflared`:
```bash
brew install cloudflared
```

Start your local backend (`make backend`), then expose it securely:
```bash
# Quick Tunnel (instant HTTPS URL for testing)
./scripts/tunnel_cloudflare.sh

# Or Named Zero Trust Tunnel (permanent custom subdomain like https://rin-api.yourdomain.com)
CLOUDFLARE_TUNNEL_TOKEN=<your_tunnel_token> ./scripts/tunnel_cloudflare.sh
```

Finally, update `.env` on your Mac with your Cloudflare Pages URL so Telegram `/call` opens your live HTTPS studio:
```dotenv
TELEGRAM_WEBAPP_URL=https://rin-virtual-assistant.pages.dev
CORS_ORIGINS=http://localhost:5173,https://rin-virtual-assistant.pages.dev
```
