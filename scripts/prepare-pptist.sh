#!/usr/bin/env bash
# Rebuild the embedded PPTist bundle from verified, pinned sources and our
# embed patch. See web/public/pptist/SOURCE.md for source/license information.
set -euo pipefail

PPTIST_COMMIT="f3b57809f553d80782357639e292a475fe71a9ca"
PPTIST_SHA256="eeb08cd384b066e8f6fc2784bbf0ef00f6b270962150f9ba1417bae2302efd43"
REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEST_DIR="$REPO_ROOT/apps/inno-agent/web/public/pptist"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

# A full clone downloads unrelated history and stalled for minutes in review.
# The pinned archive plus lockfile is sufficient to reproduce this component.
curl --fail --location --silent --show-error --retry 2 --max-time 180 \
  "https://codeload.github.com/pipipi-pikachu/PPTist/tar.gz/$PPTIST_COMMIT" -o "$TMP_DIR/source.tar.gz"
python3 - "$TMP_DIR/source.tar.gz" "$PPTIST_SHA256" <<'PY'
import hashlib, pathlib, sys
if hashlib.sha256(pathlib.Path(sys.argv[1]).read_bytes()).hexdigest() != sys.argv[2]:
    raise SystemExit("PPTist source checksum mismatch")
PY
tar -xzf "$TMP_DIR/source.tar.gz" -C "$TMP_DIR"
cd "$TMP_DIR/PPTist-$PPTIST_COMMIT"
git apply "$REPO_ROOT/scripts/patches/pptist-embed.patch"
npm ci --ignore-scripts --no-audit --no-fund
node --test slideRevisions.test.mjs shapeLayers.test.mjs
npx vite build
cp LICENSE dist/LICENSE
cat > dist/SOURCE.md <<SOURCE
# PPTist embedded build

PPTist is licensed under AGPL-3.0; see [LICENSE](./LICENSE).
Upstream source: https://github.com/pipipi-pikachu/PPTist/tree/$PPTIST_COMMIT
Source archive: https://codeload.github.com/pipipi-pikachu/PPTist/tar.gz/$PPTIST_COMMIT
Inno Agent modifications: https://github.com/hhyqhh/inno-agent/blob/refactor/scripts/patches/pptist-embed.patch
Rebuild: run scripts/prepare-pptist.sh from the Inno Agent repository.
The upstream lockfile pins dependencies; the patch adds the host bridge,
worker-based import, completion/error signals, viewport-based thumbnails,
per-slide change tracking and session-local undo history (20 revisions),
full-resolution image reuse, next-slide decoding, redundant transparent layer culling,
and prevention of duplicate transparent text boxes on repeated saves,
correlated full PPTX byte exports and embedded save shortcuts,
fixed imported text boxes, immediate model updates, host-owned file actions,
and export fidelity fixes (crop range, physical slide dimensions, text inset/line-height/weight, preset shapes).
SOURCE
# Replace only after the entire rebuild succeeds.
rm -rf "$DEST_DIR"
mkdir -p "$DEST_DIR"
cp -R dist/. "$DEST_DIR/"
du -sh "$DEST_DIR"
