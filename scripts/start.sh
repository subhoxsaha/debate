#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

if [ ! -d "frontend/dist" ]; then
  echo "Building frontend production bundle..."
  (cd frontend && npm install && npm run build)
fi

UVICORN_BIN="${UVICORN_BIN:-}"
if [ -z "$UVICORN_BIN" ]; then
  if [ -x "/home/subh/main.venv/bin/uvicorn" ]; then
    UVICORN_BIN="/home/subh/main.venv/bin/uvicorn"
  elif command -v uvicorn >/dev/null 2>&1; then
    UVICORN_BIN="$(command -v uvicorn)"
  else
    echo "Error: uvicorn not found. Activate your Python environment or set UVICORN_BIN." >&2
    exit 1
  fi
fi

echo "Starting DEBATE AI unified server on http://0.0.0.0:${PORT:-8000}"
exec "$UVICORN_BIN" backend.app.main:app --host 0.0.0.0 --port "${PORT:-8000}" --proxy-headers --forwarded-allow-ips="*"
