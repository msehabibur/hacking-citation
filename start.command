#!/bin/bash
# Double-click this file (or run ./start.command) to launch the app.
# - Frees the port if a previous session is still running.
# - Opens your browser automatically.
# - Pressing Ctrl+C (or closing this window) stops the server and frees the
#   port immediately, so you never get "Address already in use" again.

cd "$(dirname "$0")" || exit 1
PORT=8080
URL="http://localhost:$PORT/"

# Free the port from any previous session before starting.
EXISTING=$(lsof -ti tcp:$PORT 2>/dev/null)
if [ -n "$EXISTING" ]; then
  echo "Stopping a previous server on port $PORT…"
  echo "$EXISTING" | xargs kill -9 2>/dev/null
  sleep 1
fi

echo "Starting Independent Citation Report at $URL"
echo "Press Ctrl+C here (or close this window) to stop the server."

# Open the browser shortly after the server comes up.
( sleep 1; open "$URL" ) &

# 'exec' replaces this shell with Python, so Ctrl+C in the terminal goes
# straight to the server for a clean shutdown and the port is released on exit.
# serve.py adds a local /proxy endpoint so pasting a Scholar URL works reliably.
exec python3 serve.py "$PORT"
