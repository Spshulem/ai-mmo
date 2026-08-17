#!/usr/bin/env bash
# Attach to the worldserver console (where you type commands like `reload eluna`,
# `account create`, `gm on`, etc.). Detach with Ctrl+P, Ctrl+Q.
set -euo pipefail

cd "$(dirname "$0")/../azerothcore"
docker attach ac-pb-worldserver
