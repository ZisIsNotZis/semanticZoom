#!/usr/bin/env bash
# Start all locally available llama-server backends for the top bar device switch:
#   dGPU -> 127.0.0.1:9941, CPU -> 127.0.0.1:9942
# Logs go to /tmp/semantic-zoom-llama-<backend>.log
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"

start_bg() {
  local backend="$1"
  echo "starting $backend ..."
  setsid nohup "$DIR/start-llama.sh" "$backend" > "/tmp/semantic-zoom-llama-${backend}.log" 2>&1 < /dev/null &
}

# dGPU only when the CUDA build can see a GPU device
if llama-server --list-devices 2>/dev/null | grep -qi 'CUDA'; then
  start_bg dgpu
else
  echo "CUDA device not found; skipping dgpu"
fi
start_bg cpu

sleep 2
for port in 9941 9942 9943 9944; do
  if curl -sf "http://127.0.0.1:${port}/health" >/dev/null 2>&1; then
    echo "port ${port}: healthy"
  fi
done
echo "see /tmp/semantic-zoom-llama-*.log"
