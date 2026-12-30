#!/usr/bin/env bash
# Download and stage LibreOffice for bundling into the desktop installers.
#
# Layout produced (gitignored):
#   vendor/libreoffice/darwin-arm64/LibreOffice.app/   (from the official DMG)
#   vendor/libreoffice/win32-x64/LibreOffice/          (MSI administrative extract;
#                                                       run scripts/prepare-libreoffice.ps1
#                                                       on Windows / windows-latest CI)
#
# electron-builder picks these up via per-platform extraResources and the
# backend finds them through INNO_BUNDLED_TOOLS_DIR (see electron/main.js and
# apps/inno-agent/src/office/engine-locator.ts).
#
# Usage:
#   scripts/prepare-libreoffice.sh [--keep-locales] [--version <lo-version>] [--require-sha256]
#
# Env:
#   LO_SHA256          optional expected SHA-256 of the DMG; required when --require-sha256 or LO_REQUIRE_SHA256=1.
#   LO_REQUIRE_SHA256  set to 1 to fail closed if LO_SHA256 or any NOTO_*_SHA256 is unset.
#   NOTO_CJK_REF       git ref/commit for googlefonts/noto-cjk (default: main).
#   NOTO_{SANS,SERIF}_{REGULAR,BOLD}_SHA256  SHA-256 checksums for fetched OTF fonts (required when LO_REQUIRE_SHA256=1).
set -euo pipefail

LO_VERSION="26.8.3"
KEEP_LOCALES=0
REQUIRE_SHA256="${LO_REQUIRE_SHA256:-0}"
NOTO_CJK_REF="${NOTO_CJK_REF:-main}"
while [[ $# -gt 0 ]]; do
  case "$1" in
    --keep-locales) KEEP_LOCALES=1; shift ;;
    --require-sha256) REQUIRE_SHA256=1; shift ;;
    --version)
      [[ $# -ge 2 && -n "${2:-}" ]] || { echo "--version requires a value" >&2; exit 2; }
      LO_VERSION="$2"; shift 2 ;;
    *) echo "unknown arg: $1" >&2; exit 2 ;;
  esac
done

verify_sha256() {
  local expected="$1" file="$2" label="$3"
  if [[ -n "$expected" ]]; then
    echo "${expected}  ${file}" | shasum -a 256 -c -
  elif [[ "$REQUIRE_SHA256" == "1" ]]; then
    echo "missing required SHA-256 checksum for ${label}" >&2
    return 1
  else
    echo "warning: skipping SHA-256 verification for ${label} (checksum env var unset)" >&2
  fi
}

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEST_DIR="$REPO_ROOT/vendor/libreoffice/darwin-arm64"
DMG="LibreOffice_${LO_VERSION}_MacOS_aarch64.dmg"
URL="https://download.documentfoundation.org/libreoffice/stable/${LO_VERSION}/mac/aarch64/${DMG}"

if [[ ! -d "$DEST_DIR/LibreOffice.app" ]]; then

TMP_DIR="$(mktemp -d)"
trap 'hdiutil detach "$TMP_DIR/mnt" -quiet 2>/dev/null || true; rm -rf "$TMP_DIR"' EXIT

echo "downloading $URL"
curl --proto '=https' --tlsv1.2 -fL --retry 3 -o "$TMP_DIR/$DMG" "$URL"

verify_sha256 "${LO_SHA256:-}" "$TMP_DIR/$DMG" "$DMG"

mkdir -p "$TMP_DIR/mnt" "$DEST_DIR"
hdiutil attach -readonly -nobrowse -mountpoint "$TMP_DIR/mnt" "$TMP_DIR/$DMG"
[[ -d "$TMP_DIR/mnt/LibreOffice.app" ]] || { echo "LibreOffice.app missing from mounted DMG" >&2; exit 1; }
cp -R "$TMP_DIR/mnt/LibreOffice.app" "$DEST_DIR/LibreOffice.app"
hdiutil detach "$TMP_DIR/mnt" -quiet

else
  echo "already staged: $DEST_DIR/LibreOffice.app"
fi

if [[ "$KEEP_LOCALES" -eq 0 ]]; then
  # Strip interface locales we do not ship with; the app UI stays in the
  # system language for en/zh users, which covers Inno Agent's audience.
  # This removes well over half of LibreOffice.app's installed size.
  find "$DEST_DIR/LibreOffice.app/Contents/Resources" -maxdepth 1 -name "*.lproj" \
    ! -name "en.lproj" ! -name "zh_CN.lproj" ! -name "zh_TW.lproj" ! -name "Base.lproj" \
    -exec rm -rf {} + 2>/dev/null || true
fi

# Mark LibreOffice.app and its nested Python.app as agent/background bundles
# (LSUIElement=true) so headless soffice / uno-bridge launches never bounce or
# linger in the macOS Dock.
set_lsuielement() {
  local plist="$1"
  [[ -f "$plist" ]] || return 0
  /usr/libexec/PlistBuddy -c "Set :LSUIElement true" "$plist" 2>/dev/null \
    || /usr/libexec/PlistBuddy -c "Add :LSUIElement bool true" "$plist"
}

LO_APP="$DEST_DIR/LibreOffice.app"
PY_APP="$LO_APP/Contents/Frameworks/LibreOfficePython.framework/Versions/Current/Resources/Python.app"
set_lsuielement "$LO_APP/Contents/Info.plist"
set_lsuielement "$PY_APP/Contents/Info.plist"

# The Document Foundation signs the bundled LibreOfficePython launcher with a
# macOS launch constraint: only LibreOffice's own processes may exec it, so a
# direct spawn from our backend dies with SIGKILL ("Code Signature Invalid /
# Launch Constraint Violation"). Re-signing the launcher ad hoc drops that
# constraint; re-signing the outer bundles keeps their Info.plist seal valid
# after adding LSUIElement. The signed CI build re-signs every bundled Mach-O
# with our own Developer ID at packaging time, which has the same effect —
# this ad hoc signature only matters for local/dev use of the staged tree.
PYBIN="$PY_APP/Contents/MacOS/LibreOfficePython"
if [[ -f "$PYBIN" ]]; then
  codesign --remove-signature "$PYBIN" 2>/dev/null || true
  codesign --sign - --force "$PYBIN"
  echo "re-signed $(basename "$PYBIN") (ad hoc, drops launch constraint)"
fi
if [[ -d "$PY_APP" ]]; then
  codesign --sign - --force "$PY_APP" 2>/dev/null || true
fi
codesign --sign - --force "$LO_APP" 2>/dev/null || true

# Bundle both serif and sans CJK fallbacks; keep source font choices distinct.
FONTS_DIR="$DEST_DIR/LibreOffice.app/Contents/Resources/fonts/truetype"
mkdir -p "$FONTS_DIR"
for family in Sans Serif; do
  family_upper="$(echo "$family" | tr '[:lower:]' '[:upper:]')"
  for weight in Regular Bold; do
    weight_upper="$(echo "$weight" | tr '[:lower:]' '[:upper:]')"
    font="Noto${family}SC-${weight}.otf"
    var_name="NOTO_${family_upper}_${weight_upper}_SHA256"
    expected_font_sha="${!var_name:-}"
    if [[ ! -f "$FONTS_DIR/$font" ]]; then
      echo "fetching $font"
      curl --proto '=https' --tlsv1.2 -fL --retry 3 -o "$FONTS_DIR/$font.tmp" \
        "https://raw.githubusercontent.com/googlefonts/noto-cjk/${NOTO_CJK_REF}/${family}/SubsetOTF/SC/${font}"
      [[ -s "$FONTS_DIR/$font.tmp" ]] || { echo "downloaded font is empty: $font" >&2; exit 1; }
      if ! verify_sha256 "$expected_font_sha" "$FONTS_DIR/$font.tmp" "$font"; then
        rm -f "$FONTS_DIR/$font.tmp"
        exit 1
      fi
      mv -f "$FONTS_DIR/$font.tmp" "$FONTS_DIR/$font"
    fi
  done
  curl --proto '=https' --tlsv1.2 -fL --retry 3 -o "$FONTS_DIR/Noto${family}-LICENSE.txt.tmp" \
    "https://raw.githubusercontent.com/googlefonts/noto-cjk/${NOTO_CJK_REF}/${family}/LICENSE"
  mv -f "$FONTS_DIR/Noto${family}-LICENSE.txt.tmp" "$FONTS_DIR/Noto${family}-LICENSE.txt"
done

# The copy loses its quarantine attribute, but the engine runs headless and
# unsigned-spawned; strip nothing else. Report the result.
du -sh "$DEST_DIR/LibreOffice.app"
echo "staged at $DEST_DIR/LibreOffice.app"
