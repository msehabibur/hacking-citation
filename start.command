#!/bin/bash
# Double-click this file (or run ./start.command) to launch the app.
# - Frees the port if a previous session is still running.
# - Opens your browser automatically.
# - Pressing Ctrl+C (or closing this window) stops the server and frees the
#   port immediately, so you never get "Address already in use" again.

cd "$(dirname "$0")" || exit 1
PORT=8080
URL="http://localhost:$PORT/"

# Free the port only if an earlier serve.py from this app is using it.
EXISTING=$(lsof -ti tcp:$PORT -sTCP:LISTEN 2>/dev/null)
if [ -n "$EXISTING" ]; then
  for PID in $EXISTING; do
    CMD=$(ps -p "$PID" -o command= 2>/dev/null)
    case "$CMD" in
      *serve.py*)
        echo "Stopping previous app server on port $PORT (PID $PID)..."
        kill "$PID" 2>/dev/null
        sleep 1
        ;;
      *)
        echo "Port $PORT is used by another program ($CMD). Pass another port: python3 serve.py 8085"
        exit 1
        ;;
    esac
  done
fi

echo "Starting Independent Citation Report at $URL"
echo "Press Ctrl+C here (or close this window) to stop the server."

# Open the browser shortly after the server comes up.
( sleep 1; open "$URL" ) &

# 'exec' replaces this shell with Python, so Ctrl+C in the terminal goes
# straight to the server for a clean shutdown and the port is released on exit.
# serve.py adds a local /proxy endpoint so pasting a Scholar URL works reliably.
exec python3 serve.py "$PORT"
