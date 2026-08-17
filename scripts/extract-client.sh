#!/usr/bin/env bash
# Extract dbc / maps / vmaps / mmaps / Cameras from a WoW 3.3.5a client
# using AzerothCore's prebuilt tools image.
#
# Output lands directly in ./client-data/ via bind mounts.
# Runtime on Apple Silicon (Rosetta-emulated): base ~5min, vmaps ~15min,
# mmaps 60-120min, all ~80-140min.
#
# Usage: ./scripts/extract-client.sh [stage]
#   stage = base | vmaps | mmaps | all   (default: all)

set -euo pipefail

PROJECT_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$PROJECT_ROOT"

# --- load .env ---------------------------------------------------------------
if [[ ! -f .env ]]; then
  echo "ERROR: .env not found. Copy .env.example to .env and set WOW_CLIENT_PATH." >&2
  exit 1
fi
# shellcheck disable=SC1091
set -a; source .env; set +a

if [[ -z "${WOW_CLIENT_PATH:-}" ]]; then
  echo "ERROR: WOW_CLIENT_PATH is not set in .env." >&2
  exit 1
fi
if [[ ! -d "$WOW_CLIENT_PATH/Data" ]]; then
  echo "ERROR: $WOW_CLIENT_PATH/Data does not exist. Did you point at the WoW folder?" >&2
  exit 1
fi
for mpq in common.MPQ expansion.MPQ lichking.MPQ patch.MPQ; do
  if [[ ! -f "$WOW_CLIENT_PATH/Data/$mpq" ]]; then
    echo "ERROR: missing required MPQ: Data/$mpq" >&2
    exit 1
  fi
done

# --- which stage? ------------------------------------------------------------
STAGE="${1:-all}"
case "$STAGE" in
  base|vmaps|mmaps|all) ;;
  *) echo "Unknown stage '$STAGE' — use base | vmaps | mmaps | all" >&2; exit 1 ;;
esac

# --- pre-create output dirs (bind mounts need them to exist) -----------------
mkdir -p \
  client-data/dbc \
  client-data/maps \
  client-data/Cameras \
  client-data/vmaps \
  client-data/mmaps \
  client-data/Buildings

IMAGE="acore/ac-wotlk-tools:master"

echo ">> ensuring image: $IMAGE"
docker pull --platform linux/amd64 "$IMAGE" >/dev/null

# --- in-container script -----------------------------------------------------
case "$STAGE" in
  base)
    INNER='echo "[base] map_extractor"; ./map_extractor; echo "[base] done."'
    ;;
  vmaps)
    INNER='echo "[vmaps] vmap4_extractor"; ./vmap4_extractor
echo "[vmaps] vmap4_assembler"; ./vmap4_assembler Buildings vmaps
echo "[vmaps] done."'
    ;;
  mmaps)
    INNER='echo "[mmaps] mmaps_generator (slow)"; ./mmaps_generator
echo "[mmaps] done."'
    ;;
  all)
    INNER='echo "[1/4] map_extractor"; ./map_extractor
echo "[2/4] vmap4_extractor"; ./vmap4_extractor
echo "[3/4] vmap4_assembler"; ./vmap4_assembler Buildings vmaps
echo "[4/4] mmaps_generator (slow)"; ./mmaps_generator
echo "All stages done."'
    ;;
esac

WRAPPER='set -e
cd /azerothcore/env/dist/bin
'"$INNER"

echo ">> running stage: $STAGE"
echo ">> client:       $WOW_CLIENT_PATH"
echo ">> output:       $PROJECT_ROOT/client-data"
echo

# Bind-mount each output dir directly into where the extractor binaries live,
# so the binaries (which write to cwd) can write straight onto the host.
# --entrypoint bash bypasses the AzerothCore startup script.
docker run --rm -i \
  --platform linux/amd64 \
  --entrypoint bash \
  -v "$WOW_CLIENT_PATH/Data":/azerothcore/env/dist/bin/Data:ro \
  -v "$PROJECT_ROOT/client-data/dbc":/azerothcore/env/dist/bin/dbc:delegated \
  -v "$PROJECT_ROOT/client-data/maps":/azerothcore/env/dist/bin/maps:delegated \
  -v "$PROJECT_ROOT/client-data/Cameras":/azerothcore/env/dist/bin/Cameras:delegated \
  -v "$PROJECT_ROOT/client-data/vmaps":/azerothcore/env/dist/bin/vmaps:delegated \
  -v "$PROJECT_ROOT/client-data/mmaps":/azerothcore/env/dist/bin/mmaps:delegated \
  -v "$PROJECT_ROOT/client-data/Buildings":/azerothcore/env/dist/bin/Buildings:delegated \
  -v "$PROJECT_ROOT/azerothcore/src/tools/mmaps_generator/mmaps-config.yaml":/azerothcore/env/dist/bin/mmaps-config.yaml:ro \
  "$IMAGE" \
  -c "$WRAPPER"

# --- summary -----------------------------------------------------------------
echo
echo ">> output sizes:"
du -sh client-data/* 2>/dev/null || true

echo
echo ">> sanity check:"
[[ -d client-data/dbc   && -n "$(ls -A client-data/dbc   2>/dev/null)" ]] && echo "  ok: dbc populated"   || echo "  MISSING: dbc"
[[ -d client-data/maps  && -n "$(ls -A client-data/maps  2>/dev/null)" ]] && echo "  ok: maps populated"  || echo "  MISSING: maps"
[[ -d client-data/vmaps && -n "$(ls -A client-data/vmaps 2>/dev/null)" ]] && echo "  ok: vmaps populated" || echo "  not yet: vmaps (run 'extract-client.sh vmaps' or 'all')"
[[ -d client-data/mmaps && -n "$(ls -A client-data/mmaps 2>/dev/null)" ]] && echo "  ok: mmaps populated" || echo "  not yet: mmaps (run 'extract-client.sh mmaps' or 'all')"
