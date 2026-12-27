#!/usr/bin/env bash
# Incremental WoW Forever worldserver build for development.
#
# Usage: forever-dev-build.sh <repo-worktree> [ninja target...]
#
# Stages <repo-worktree>'s AiSoulBridge module and Forever patches onto a copy of
# the pinned TrinityCore+PlayerbotV2 source, syncing only files whose content
# changed (so ninja rebuilds only what changed), then builds in a persistent
# container with ccache. Builds are serialized with a lock, so several worktrees
# can share one build tree. Exit status is ninja's.
set -euo pipefail

WORKTREE="$(cd "${1:?usage: $0 <repo-worktree> [targets]}" && pwd)"
shift
TARGETS=("${@:-worldserver}")
ROOT="${FOREVER_DEV_ROOT:-$PWD/.forever-dev}"
BASE="$ROOT/base"
SRC="$ROOT/src"
STAGE="$ROOT/stage.$$"
JOBS="${FOREVER_DEV_JOBS:-12}"

exec 9>"$ROOT/.lock"
flock 9

cleanup() { rm -rf "$STAGE"; }
trap cleanup EXIT

rsync -a --delete "$BASE/" "$STAGE/"
FOREVER_SOURCE_DIR="$STAGE" "$WORKTREE/scripts/setup-forever-runtime.sh" --apply >/dev/null
mkdir -p "$SRC"
rsync -a --delete --checksum "$STAGE/" "$SRC/"

if ! docker container inspect forever-dev >/dev/null 2>&1; then
  docker run -d --name forever-dev \
    -v "$SRC":/src -v "$ROOT/build":/build -v "$ROOT/ccache":/ccache \
    forever-dev:latest sleep infinity >/dev/null
fi
docker start forever-dev >/dev/null

docker exec forever-dev bash -c "
  set -e
  cd /build
  if [ ! -f build.ninja ]; then
    cmake -G Ninja /src -DCMAKE_BUILD_TYPE=Release -DBUILD_PLAYERBOT_V2=1 -DBUILD_AI_SOUL_BRIDGE=1 \
      -DTOOLS=0 -DWITH_WARNINGS=0 -DCMAKE_EXPORT_COMPILE_COMMANDS=ON \
      -DCMAKE_C_COMPILER_LAUNCHER=ccache -DCMAKE_CXX_COMPILER_LAUNCHER=ccache >/build/cmake.log 2>&1 \
      || { tail -40 /build/cmake.log; exit 1; }
  fi
  nice -n 10 ninja -j$JOBS ${TARGETS[*]}
"
