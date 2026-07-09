#!/bin/bash
# Double-click to force-stop any running app server (frees the port).
# Use this if a server was left running and you get "Address already in use".
for PORT in 8080 8000 8084 8791; do
  PIDS=$(lsof -ti tcp:$PORT 2>/dev/null)
  if [ -n "$PIDS" ]; then
    echo "Stopping server on port $PORT (PID $PIDS)…"
    echo "$PIDS" | xargs kill -9 2>/dev/null
  fi
done
echo "All app servers stopped. You can close this window."
