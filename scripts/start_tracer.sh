#!/usr/bin/env bash
# Starts three tmux sessions:
#   tracer    - the Endpoint Tracer collector + UI   http://127.0.0.1:7070
#   bajrang   - bajrang's runserver, through tracer  http://127.0.0.1:8000
#   frontend  - mobile_dairy_web (ng serve)          http://127.0.0.1:4200
#
# Usage:
#   endpoint-tracer/scripts/start_tracer.sh            # normal tracing
#   endpoint-tracer/scripts/start_tracer.sh --lines    # also record lines (enables the Walkthrough tab)
# Stop everything with scripts/stop_tracer.sh
set -euo pipefail

# This script lives in endpoint-tracer/scripts. bajrang and mobile_dairy_web are expected next to
# endpoint-tracer (same parent folder); set BAJRANG_DIR / FRONTEND_DIR to use other places.
SCRIPTS="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TRACER_DIR="$(dirname "$SCRIPTS")"
REPOS="$(dirname "$TRACER_DIR")"
BAJRANG_DIR="${BAJRANG_DIR:-$REPOS/bajrang}"
FRONTEND_DIR="${FRONTEND_DIR:-$REPOS/mobile_dairy_web}"

if ! command -v tmux >/dev/null 2>&1; then
    echo "tmux is not installed. Install it with: sudo apt install tmux" >&2
    exit 1
fi

RUN_FLAGS=""
if [[ "${1:-}" == "--lines" ]]; then
    RUN_FLAGS="--lines"
fi

port_busy() { (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }

# start <session> <dir> <port> <command>
start() {
    local name=$1 dir=$2 port=$3 cmd=$4
    if tmux has-session -t "$name" 2>/dev/null; then
        echo "'$name' is already running"
        return
    fi
    if port_busy "$port"; then
        echo "Port $port is already in use by something outside tmux; not starting '$name'." >&2
        echo "  Run $SCRIPTS/stop_tracer.sh first." >&2
        return
    fi
    # "exec bash" keeps the window open after a crash so the error stays readable.
    tmux new-session -d -s "$name" -c "$dir" "$cmd; exec bash"
    echo "Started '$name' on port $port"
}

start tracer "$TRACER_DIR" 7070 "bin/tracer serve"
sleep 1  # let the collector come up before the backend registers with it
start bajrang "$BAJRANG_DIR" 8000 \
    "\"$TRACER_DIR/bin/tracer\" run $RUN_FLAGS -- venv/bin/python manage.py runserver"
start frontend "$FRONTEND_DIR" 4200 "npm start"

echo
echo "Tracer UI: http://127.0.0.1:7070    Frontend: http://localhost:4200"
echo "Attach:    tmux attach -t tracer | bajrang | frontend   (detach with Ctrl-b d)"
echo "Stop:      $SCRIPTS/stop_tracer.sh"
