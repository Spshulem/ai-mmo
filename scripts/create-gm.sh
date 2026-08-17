#!/usr/bin/env bash
# Create a GM account on the running worldserver.
#
# AzerothCore's worldserver console reads commands from stdin and requires a
# real TTY (the container is started with tty:true, stdin_open:true). Docker
# attach inherits the host's stdin, so this MUST be run from an interactive
# terminal — it cannot be piped from a script.
#
# Usage: ./scripts/create-gm.sh [username] [password]

set -euo pipefail

USER="${1:-gm}"
PASS="${2:-gmgm123}"

if ! docker ps --format '{{.Names}}' | grep -qx ac-pb-worldserver; then
  echo "ERROR: ac-pb-worldserver is not running. Bring up the stack first:" >&2
  echo "       ./scripts/up.sh ac-worldserver" >&2
  exit 1
fi

cat <<EOF
Attaching to ac-pb-worldserver. Run these two commands at the AC> prompt,
then press Ctrl+P  Ctrl+Q  to detach (do NOT Ctrl+C — that kills the server):

    account create $USER $PASS
    account set gmlevel $USER 3 -1

Press Enter to attach...
EOF
read -r

exec docker attach ac-pb-worldserver
