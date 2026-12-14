#!/usr/bin/env zsh
set -euo pipefail

export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"

# Exposes your local RIN FastAPI + VoxCPM2 48kHz MLX backend (port 8000)
# over encrypted HTTPS via Cloudflare Tunnel so your Cloudflare Pages frontend
# and Telegram Mini App can connect securely from anywhere.
#
# Usage:
#   ./scripts/tunnel_cloudflare.sh                  # Zero-config Quick Tunnel (*.trycloudflare.com)
#   CLOUDFLARE_TUNNEL_TOKEN=... ./scripts/tunnel_cloudflare.sh  # Named Cloudflare Zero Trust Tunnel

if ! command -v cloudflared >/dev/null 2>&1; then
  echo "cloudflared is not installed. Install it on macOS with:"
  echo "  brew install cloudflared"
  exit 1
fi

if [ -n "${CLOUDFLARE_TUNNEL_TOKEN:-}" ]; then
  echo "Starting named Cloudflare Tunnel for RIN Backend (http://127.0.0.1:8000)..."
  exec cloudflared tunnel --no-autoupdate run --token "$CLOUDFLARE_TUNNEL_TOKEN"
else
  echo "Starting Cloudflare Quick Tunnel for RIN Backend (http://127.0.0.1:8000)..."
  echo "Copy the generated https://*.trycloudflare.com URL and set it as VITE_API_BASE_URL (or pass ?api=<url>)."
  exec cloudflared tunnel --url http://127.0.0.1:8000
fi
