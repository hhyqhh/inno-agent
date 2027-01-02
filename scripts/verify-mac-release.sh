#!/usr/bin/env bash
# Verify the actual app shipped inside the DMG, not a stale unpacked build.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
VERSION=$(node -p 'require("./package.json").version')
DMG="dist-electron/inno-agent-${VERSION}-arm64.dmg"
ZIP="dist-electron/inno-agent-${VERSION}-arm64.zip"
YML="dist-electron/latest-mac.yml"
DMG_BLOCKMAP="${DMG}.blockmap"
ZIP_BLOCKMAP="${ZIP}.blockmap"
[[ -f "$DMG" ]] || { echo "缺少产物：$DMG" >&2; exit 1; }
[[ -f "$ZIP" ]] || { echo "缺少自动更新产物：$ZIP" >&2; exit 1; }
[[ -f "$YML" ]] || { echo "缺少自动更新清单：$YML" >&2; exit 1; }
[[ -f "$DMG_BLOCKMAP" ]] || { echo "缺少差量更新索引：$DMG_BLOCKMAP" >&2; exit 1; }
[[ -f "$ZIP_BLOCKMAP" ]] || { echo "缺少差量更新索引：$ZIP_BLOCKMAP" >&2; exit 1; }
grep -Fq "version: ${VERSION}" "$YML" || { echo "latest-mac.yml 版本号不匹配（期望 ${VERSION}）" >&2; exit 1; }
grep -Fq "$(basename "$ZIP")" "$YML" || { echo "latest-mac.yml 未引用更新包 $(basename "$ZIP")" >&2; exit 1; }

MOUNT=$(mktemp -d "${TMPDIR:-/tmp}/inno-agent-verify.XXXXXX")
ZIP_DIR=$(mktemp -d "${TMPDIR:-/tmp}/inno-agent-verify-zip.XXXXXX")
cleanup() {
  hdiutil detach "$MOUNT" -quiet >/dev/null 2>&1 || true
  rmdir "$MOUNT" 2>/dev/null || true
  rm -rf "$ZIP_DIR" 2>/dev/null || true
}
trap cleanup EXIT
hdiutil attach "$DMG" -readonly -nobrowse -mountpoint "$MOUNT" -quiet
APP="$MOUNT/Inno Agent.app"
[[ -d "$APP" ]] || { echo 'DMG 中未找到 Inno Agent.app。' >&2; exit 1; }
node scripts/verify-packaged-deps.cjs "$APP/Contents/Resources/app.asar"
codesign --verify --deep --strict --verbose=2 \
  -R='anchor apple generic and certificate leaf[subject.OU] = "Q5N3RF9WVC"' "$APP"
DETAILS=$(codesign --display --verbose=4 "$APP" 2>&1)
if ! printf '%s\n' "$DETAILS" | grep -Eq 'flags=.*runtime'; then
  echo '应用未启用 Hardened Runtime。' >&2
  exit 1
fi
xcrun stapler validate "$APP"
spctl --assess --type execute --verbose=4 "$APP"

# 同步校验 Squirrel.Mac 自动更新使用的 .zip 内应用签名
ditto -x -k "$ZIP" "$ZIP_DIR"
ZIP_APP="$ZIP_DIR/Inno Agent.app"
[[ -d "$ZIP_APP" ]] || { echo 'ZIP 中未找到 Inno Agent.app。' >&2; exit 1; }
codesign --verify --deep --strict --verbose=2 \
  -R='anchor apple generic and certificate leaf[subject.OU] = "Q5N3RF9WVC"' "$ZIP_APP"
echo "签名、Team ID、Hardened Runtime、公证票据、Gatekeeper 及自动更新产物验证通过：$DMG / $ZIP / $YML"
