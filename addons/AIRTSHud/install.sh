#!/usr/bin/env bash
set -euo pipefail

if [[ $# -ne 1 ]]; then
  echo "Usage: $0 /path/to/WoW-3.3.5a-or-WoWee-Data" >&2
  exit 2
fi

WOW_ROOT="$1"
SOURCE_DIR="$(cd "$(dirname "$0")" && pwd)"

if [[ -f "$WOW_ROOT/Wow.exe" ]]; then
  TARGET_PARENT="$WOW_ROOT/Interface/AddOns"
elif [[ -f "$WOW_ROOT/expansions/wotlk/manifest.json" ]]; then
  TARGET_PARENT="$WOW_ROOT/expansions/wotlk/interface/addons"
elif [[ -f "$WOW_ROOT/manifest.json" && -d "$WOW_ROOT/interface" ]]; then
  TARGET_PARENT="$WOW_ROOT/interface/addons"
else
  cat >&2 <<EOF
ERROR: no supported 3.3.5a client was found under: $WOW_ROOT

Expected either:
  - a classic client root containing Wow.exe; or
  - WoWee's Data root containing expansions/wotlk/manifest.json; or
  - WoWee's extracted WotLK root containing manifest.json and interface/.
EOF
  exit 1
fi

TARGET_DIR="$TARGET_PARENT/AIRTSHud"

mkdir -p "$TARGET_PARENT"
mkdir -p "$TARGET_DIR"
for file in AIRTSHud.toc Bindings.xml Core.lua Layout.lua Protocol.lua UI.lua Commands.lua README.md CHANGELOG.md; do
  cp "$SOURCE_DIR/$file" "$TARGET_DIR/$file"
done

echo "Installed AIRTSHud in: $TARGET_DIR"
