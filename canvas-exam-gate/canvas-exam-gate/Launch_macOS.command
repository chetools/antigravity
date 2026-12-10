#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

echo ""
echo "===================================================="
echo "  Canvas Exam Gate — Portable Local Exam Controller"
echo "===================================================="
echo ""

if ! command -v python3 >/dev/null 2>&1; then
  echo "[ERROR] python3 not found. Install Python 3.10+ from https://www.python.org/downloads/"
  read -r -p "Press Enter to close..."
  exit 1
fi

if [ ! -x ".venv/bin/python" ]; then
  echo "[1/2] Setting up local Python environment in .venv ..."
  python3 -m venv .venv
fi

if [ ! -f ".venv/.deps_installed" ]; then
  echo "[2/2] Installing required packages (one-time setup)..."
  .venv/bin/python -m pip install --upgrade pip --quiet
  .venv/bin/python -m pip install -r requirements.txt
  touch .venv/.deps_installed
fi

echo "Launching Canvas Exam Gate in your web browser..."
.venv/bin/python exam_cli.py serve
