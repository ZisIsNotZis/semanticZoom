#!/usr/bin/env bash
# Build a portable release bundle from the current commit.
# Usage: scripts/package-release.sh [version]
# Output: release/semantic-zoom-<version>.zip + .sha256
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
VERSION="${1:-$(node -p "require('$ROOT/package.json').version")}"
OUT="$ROOT/release"
STAGE="$OUT/semantic-zoom-${VERSION}"
rm -rf "$STAGE" && mkdir -p "$STAGE/dist"

cd "$ROOT"
pnpm install --frozen-lockfile
pnpm build

cp -r dist/. "$STAGE/dist/"
cp README.md LICENSE THIRD_PARTY_NOTICES.md CHANGELOG.md "$STAGE/"
cp -r samples "$STAGE/samples"
mkdir -p "$STAGE/scripts"
cp scripts/start-llama.sh scripts/start-llama-all.sh scripts/fetch-model.sh scripts/serve-dist.mjs "$STAGE/scripts/"
chmod +x "$STAGE"/scripts/*.sh
cat > "$STAGE/README-RELEASE.txt" <<EOF2
semanticZoom ${VERSION} — portable bundle

This bundle already contains the built web app in dist/. Node.js 20+ is required
to serve the static files (no npm install needed).

1) Serve the reader (works without any model/API):
   node scripts/serve-dist.mjs 5173
   open http://127.0.0.1:5173/

2) Enable semantic zoom with a local llama.cpp model:
   scripts/fetch-model.sh       # downloads Qwen3.5-0.8B GGUF Q4_K_M into ./models (532 MB)
   scripts/start-llama-all.sh   # dGPU :9941 and CPU :9942 (needs llama-server on PATH)
   # reload http://127.0.0.1:5173/ and hold Shift + wheel

Full documentation, limitations and acceptance evidence: README.md and docs/ in the
GitHub repository (https://github.com/ZisIsNotZis/semanticZoom).
EOF2
cd "$OUT"
rm -f "semantic-zoom-${VERSION}.zip" "semantic-zoom-${VERSION}.zip.sha256"
if command -v zip >/dev/null 2>&1; then
  zip -qr "semantic-zoom-${VERSION}.zip" "semantic-zoom-${VERSION}"
else
  python3 -m zipfile -c "semantic-zoom-${VERSION}.zip" "semantic-zoom-${VERSION}"
fi
sha256sum "semantic-zoom-${VERSION}.zip" > "semantic-zoom-${VERSION}.zip.sha256"
echo "Created: $OUT/semantic-zoom-${VERSION}.zip"
cat "semantic-zoom-${VERSION}.zip.sha256"
