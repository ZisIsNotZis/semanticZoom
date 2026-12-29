#!/usr/bin/env bash
# Download and verify the baseline model (Qwen3.5-0.8B, GGUF Q4_K_M).
# Usage: scripts/fetch-model.sh
# Environment:
#   HF_ENDPOINT  base URL (default https://huggingface.co; e.g. https://hf-mirror.com)
#   MODEL_DIR    target directory (default <repo>/models/Qwen3.5-0.8B-GGUF)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
MODEL_DIR="${MODEL_DIR:-$ROOT/models/Qwen3.5-0.8B-GGUF}"
FILE="Qwen3.5-0.8B-Q4_K_M.gguf"
SHA256="bd258782e35f7f458f8aced1adc053e6e92e89bc735ba3be89d38a06121dc517"
ENDPOINT="${HF_ENDPOINT:-https://huggingface.co}"
URL="${ENDPOINT%/}/unsloth/Qwen3.5-0.8B-GGUF/resolve/main/${FILE}"

mkdir -p "$MODEL_DIR"
TARGET="$MODEL_DIR/$FILE"

if [ -f "$TARGET" ] && echo "${SHA256}  ${TARGET}" | sha256sum -c --status 2>/dev/null; then
  echo "Model already present and verified: $TARGET"
  exit 0
fi

echo "Downloading $FILE from $URL (resume supported) ..."
# Never route model downloads through a system HTTP proxy by default; unset
# proxy variables for this process only unless FETCH_KEEP_PROXY=1.
if [ "${FETCH_KEEP_PROXY:-0}" != "1" ]; then
  unset HTTP_PROXY HTTPS_PROXY ALL_PROXY http_proxy https_proxy all_proxy
fi
curl -L --fail --retry 8 --retry-delay 2 --retry-all-errors -C - -o "$TARGET" "$URL"
echo "${SHA256}  ${TARGET}" | sha256sum -c -
echo "Model ready: $TARGET"
