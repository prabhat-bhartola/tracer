#!/usr/bin/env bash
# Stops what start_tracer.sh started: the tracer, bajrang and the frontend.
# - Sends Ctrl-C to each tmux session, waits for it to exit, then closes the session.
# - Then stops anything still listening on their ports (7070, 8000, 4200),
#   e.g. servers you started by hand outside tmux.
set -uo pipefail

SESSIONS=(frontend bajrang tracer)   # frontend first, collector last
PORTS=(4200 8000 7070)

port_busy() { (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }

if command -v tmux >/dev/null 2>&1; then
    for s in "${SESSIONS[@]}"; do
        if tmux has-session -t "$s" 2>/dev/null; then
            tmux send-keys -t "$s" C-c
        fi
    done
    sleep 2  # give the servers a moment to shut down cleanly
    for s in "${SESSIONS[@]}"; do
        if tmux kill-session -t "$s" 2>/dev/null; then
            echo "Closed tmux session '$s'"
        fi
    done
fi

for p in "${PORTS[@]}"; do
    if port_busy "$p"; then
        fuser -k -TERM "$p/tcp" >/dev/null 2>&1
        for _ in 1 2 3 4 5; do port_busy "$p" || break; sleep 1; done
        if port_busy "$p"; then
            fuser -k -KILL "$p/tcp" >/dev/null 2>&1
            sleep 1
        fi
        if port_busy "$p"; then
            echo "Port $p is still in use (owned by another user?). Check with: ss -ltnp 'sport = :$p'" >&2
        else
            echo "Stopped the process on port $p"
        fi
    fi
done

echo "All stopped."
