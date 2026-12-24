#!/usr/bin/env bash
# Agent OS bot runner entry point for Open Bot or any chat runtime.
#   bot-adapter/run_agent.sh run --session tg:123 --tier read-only "message"
#   bot-adapter/run_agent.sh run --json-stdin < request.json
#   bot-adapter/run_agent.sh approve|deny|approvals|sessions|reset|doctor|unlock|serve ...
# Prints one JSON object per command; see bot-adapter/README.md.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
py="${AGENT_OS_PYTHON:-python3}"
if ! command -v "$py" >/dev/null 2>&1; then
  printf '%s\n' '{"status":"error","text":"python3 not found","escalation":{"kind":"error","message":"The agent runner is not installed correctly."}}'
  exit 1
fi
exec "$py" -I "$here/runner.py" "$@"
