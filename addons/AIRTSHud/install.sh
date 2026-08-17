#!/usr/bin/env bash
set -euo pipefail

if [[ $# -ne 1 ]]; then
  echo "Usage: $0 /path/to/World-of-Warcraft-3.3.5a" >&2
  exit 2
fi

WOW_ROOT="$1"
SOURCE_DIR="$(cd "$(dirname "$0")" && pwd)"
TARGET_PARENT="$WOW_ROOT/Interface/AddOns"
TARGET_DIR="$TARGET_PARENT/AIRTSHud"

if [[ ! -f "$WOW_ROOT/Wow.exe" ]]; then
  echo "ERROR: Wow.exe was not found under: $WOW_ROOT" >&2
  exit 1
fi

mkdir -p "$TARGET_PARENT"
mkdir -p "$TARGET_DIR"
for file in AIRTSHud.toc Bindings.xml Core.lua Layout.lua Protocol.lua UI.lua Commands.lua README.md CHANGELOG.md; do
  cp "$SOURCE_DIR/$file" "$TARGET_DIR/$file"
done

echo "Installed AIRTSHud in: $TARGET_DIR"
