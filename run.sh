#!/usr/bin/env bash
# ============================================================
# Spider-Man Suit-Up AR - one-command launcher (Linux)
#   ./run.sh              real webcam mode
#   ./run.sh --demo       synthetic actor, no webcam needed
#   ./run.sh --camera 1   second webcam
# Creates a local venv on first run and installs dependencies.
# ============================================================
set -e
cd "$(dirname "$0")"

PY=python3
if ! command -v "$PY" >/dev/null 2>&1; then
  echo "[run.sh] python3 not found. Install it first:  sudo apt install python3 python3-venv python3-pip"
  exit 1
fi

# Fast path: if the system interpreter already has every dependency, use it
# directly and skip the venv + pip install entirely.
if "$PY" -c "import cv2, numpy, websockets, mediapipe" >/dev/null 2>&1; then
  echo "[run.sh] dependencies found in system Python - skipping venv setup."
else
  if [ ! -d .venv ]; then
    echo "[run.sh] creating virtual environment (.venv)..."
    "$PY" -m venv .venv || {
      echo "[run.sh] venv creation failed. Try:  sudo apt install python3-venv"
      exit 1
    }
  fi

  # shellcheck disable=SC1091
  source .venv/bin/activate

  # install deps only when missing (fast second launch)
  if ! "$PY" -c "import cv2, numpy, websockets" >/dev/null 2>&1 || \
     ! "$PY" -c "import mediapipe" >/dev/null 2>&1; then
    echo "[run.sh] installing dependencies (first run downloads MediaPipe models)..."
    pip install --upgrade pip -q
    pip install -r requirements.txt
  fi
fi

# common missing shared libs on minimal Linux systems
"$PY" - <<'EOF' || echo "[run.sh] hint: run 'sudo apt install libgl1 libglib2.0-0' if the import above failed"
import cv2
EOF

echo "[run.sh] starting SPIDER-OS backend..."
python backend/main.py "$@"
