#!/usr/bin/env bash
set -euo pipefail

# ============================================================================
# launch-forever-trailer-mac.sh
# Installs AIMMOTrailer into WoW Forever (1.60.1) on macOS and launches the game.
# ============================================================================

FOREVER_DIR="/Applications/World of Warcraft/_forever_"
ADDON_DEST="${FOREVER_DIR}/Interface/AddOns/AIMMOTrailer"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
ADDON_SRC="${REPO_ROOT}/client-addons/AIMMOTrailer"

if [[ ! -d "${FOREVER_DIR}" ]]; then
  echo "Error: WoW Forever directory not found at ${FOREVER_DIR}" >&2
  exit 1
fi

echo "==> Installing AIMMOTrailer (Interface 16001) to ${ADDON_DEST}..."
mkdir -p "${ADDON_DEST}"
cp -f "${ADDON_SRC}/AIMMOTrailer.toc" "${ADDON_DEST}/AIMMOTrailer.toc"
cp -f "${ADDON_SRC}/AIMMOTrailer.lua" "${ADDON_DEST}/AIMMOTrailer.lua"

echo "==> Installed AIMMOTrailer v2.0.0."
echo "==> Launching WoW Forever via launch-forever-mac.sh..."
echo "    Once in-game on a GM account (e.g. player@local / player), type:"
echo "      /trailer start"
exec "${SCRIPT_DIR}/launch-forever-mac.sh" "$@"
