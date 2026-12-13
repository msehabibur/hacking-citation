#!/bin/bash
# Stop any running serve.py instance started for this app.
STOPPED=0
for PORT in 8080 8000 8084 8791; do
  PIDS=$(lsof -ti tcp:$PORT -sTCP:LISTEN 2>/dev/null)
  for PID in $PIDS; do
    CMD=$(ps -p "$PID" -o command= 2>/dev/null)
    case "$CMD" in
      *serve.py*)
        echo "Stopping serve.py on port $PORT (PID $PID)..."
        kill "$PID" 2>/dev/null
        STOPPED=1
        ;;
    esac
  done
done
if [ "$STOPPED" -eq 0 ]; then
  echo "No running app server found."
else
  echo "App server stopped."
fi
