#!/usr/bin/env bash
# Start one local llama-server for semanticZoom.
# Usage: scripts/start-llama.sh [dgpu|cpu|npu|igpu] [port]
# Environment overrides:
#   MODEL        path to GGUF file (default: <repo>/models/Qwen3.5-0.8B-GGUF/Qwen3.5-0.8B-Q4_K_M.gguf)
#   LLAMA_SERVER path to llama-server binary (default: llama-server on PATH)
#   ALIAS        model alias exposed by the API (default: qwen3.5-0.8b)
set -euo pipefail

BACKEND="${1:-dgpu}"
case "$BACKEND" in
  dgpu) DEFAULT_PORT=9941 ;;
  cpu)  DEFAULT_PORT=9942 ;;
  npu)  DEFAULT_PORT=9943 ;;
  igpu) DEFAULT_PORT=9944 ;;
  *) echo "unknown backend '$BACKEND' (expected dgpu|cpu|npu|igpu)" >&2; exit 2 ;;
esac
PORT="${2:-$DEFAULT_PORT}"
BIN="${LLAMA_SERVER:-llama-server}"
MODEL="${MODEL:-$(cd "$(dirname "$0")/.." && pwd)/models/Qwen3.5-0.8B-GGUF/Qwen3.5-0.8B-Q4_K_M.gguf}"
ALIAS="${ALIAS:-qwen3.5-0.8b}"

if [ ! -f "$MODEL" ]; then
  echo "model not found: $MODEL" >&2
  exit 1
fi

# Context 8192 with 4 slots (2048 tokens per slot, unified KV so slots share the
# system-prompt prefix). Thinking fully disabled, deterministic low-temp edits.
COMMON=(--alias "$ALIAS" --host 127.0.0.1 --port "$PORT" -c 8192 -np 4 --kv-unified
        --jinja --reasoning off --no-ui)

case "$BACKEND" in
  dgpu)
    DEVICE_ARGS=(-ngl 99 --flash-attn off -t 8)
    ;;
  cpu)
    DEVICE_ARGS=(-ngl 0 --device none -t 16 -tb 16)
    ;;
  npu|igpu)
    # OpenVINO builds of llama-server select OpenVINO devices through --device.
    # This build only ships CUDA/CPU backends, so fail loudly instead of pretending.
    if ! "$BIN" --list-devices 2>&1 | grep -qiE 'openvino|npu|gpu'; then
      echo "OpenVINO backend is not available in this llama-server build." >&2
      "$BIN" --list-devices >&2 || true
      exit 3
    fi
    DEVICE_ARGS=(-ngl 99 -t 8)
    ;;
esac

echo "Starting llama-server backend=$BACKEND port=$PORT model=$MODEL"
exec "$BIN" -m "$MODEL" "${COMMON[@]}" "${DEVICE_ARGS[@]}"
