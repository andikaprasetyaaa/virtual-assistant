#!/usr/bin/env zsh
set -euo pipefail

export PATH="$HOME/.local/node/bin:$HOME/.local/bin:$PATH"
ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"

# Free any stale RIN processes left on 8000/5173 if owned by current shell session
STALE_PIDS=$(lsof -t -iTCP:8000 -iTCP:5173 -sTCP:LISTEN 2>/dev/null || true)
if [ -n "$STALE_PIDS" ]; then
  echo "Stopping previous RIN processes on ports 8000/5173: $STALE_PIDS"
  kill $STALE_PIDS 2>/dev/null || true
  sleep 1
fi

echo "Starting RIN Backend (FastAPI + Google ADK + LangGraph + VoxCPM2 48kHz MLX + Telegram)..."
(
  cd "$ROOT_DIR/backend"
  exec .venv/bin/python -m rin_assistant.main
) &
BACKEND_PID=$!

cleanup() {
  echo "\nShutting down RIN..."
  kill "$BACKEND_PID" 2>/dev/null || true
}
trap cleanup INT TERM EXIT

sleep 1.5
echo "Starting RIN Live2D Video-Call Web Studio at http://localhost:5173 ..."
cd "$ROOT_DIR/frontend"
rm -rf node_modules/.vite
npx vite --force
