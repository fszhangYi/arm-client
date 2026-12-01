#!/usr/bin/env bash
# Arm Client (frontend console) — validation UI on :7051 → Planner :7050
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"

HOST="${HOST:-127.0.0.1}"
PORT="${PORT:-7051}"
BASE="${ARM_PLANNER_URL:-http://127.0.0.1:7050}"

if [[ -x "${ROOT}/../.venv/bin/python" ]]; then
  PYTHON="${ROOT}/../.venv/bin/python"
elif [[ -x "${ROOT}/.venv/bin/python" ]]; then
  PYTHON="${ROOT}/.venv/bin/python"
elif command -v python3 >/dev/null 2>&1; then
  PYTHON="$(command -v python3)"
else
  echo "[arm-client] python3 not found" >&2
  exit 1
fi

export PYTHONPATH="${ROOT}/src${PYTHONPATH:+:$PYTHONPATH}"

echo "[arm-client] python  $PYTHON"
echo "[arm-client] web     http://${HOST}:${PORT}/"
echo "[arm-client] target  ${BASE}"
exec "$PYTHON" -m arm_client web --host "$HOST" --port "$PORT" --base "$BASE" "$@"
