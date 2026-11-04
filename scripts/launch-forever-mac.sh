#!/usr/bin/env bash
set -euo pipefail

# Self-contained macOS WoW Forever launcher:
# 1. Compiles libforever_keypatch.dylib (arm64 + x86_64) to patch the Region 8 Ed25519 key in memory,
#    redirect FOREVER_PORTAL_HOST -> FOREVER_SERVER_IP in-process via getaddrinfo interposition, and
#    trust FOREVER_CA_CRT in-process via Security.framework SecTrustSetAnchorCertificates.
# 2. Creates an ad-hoc signed copy ("World of Warcraft Forever.app") with DYLD injection entitlements.
# 3. Requests a Battle.net login ticket over HTTPS REST (:8081), encrypts WEB_TOKEN into net.battle
#    preferences, writes WTF/ForeverLauncher.wtf, and launches the client.

SERVER_IP="${FOREVER_SERVER_IP:-127.0.0.1}"
PORTAL_HOST="${FOREVER_PORTAL_HOST:-trinity.actual.battle.net}"
REST_PORT="${FOREVER_BNET_REST_PORT:-8081}"
ACCOUNT_EMAIL="${FOREVER_ACCOUNT_EMAIL:-admin@forever.local}"
ACCOUNT_PASSWORD="${FOREVER_ACCOUNT_PASSWORD:-admin}"
GAME_ACCOUNT="${FOREVER_GAME_ACCOUNT:-WoW1}"
LOCALE="${FOREVER_LOCALE:-enUS}"

GAME_DIR="${FOREVER_GAME_DIR:-/Applications/World of Warcraft/_forever_}"
RUNTIME_DIR="${FOREVER_RUNTIME_DIR:-$(pwd)/.runtime/forever}"
LAUNCHER_DIR="${FOREVER_LAUNCHER_DIR:-${RUNTIME_DIR}/launcher}"
CA_CRT="${FOREVER_CA_CRT:-${RUNTIME_DIR}/certs/forever_root_ca.crt}"
CA_DER="${FOREVER_CA_DER:-${RUNTIME_DIR}/certs/forever_root_ca.der}"
DYLIB="${LAUNCHER_DIR}/libforever_keypatch.dylib"
PATCH_LOG="${LAUNCHER_DIR}/keypatch.log"
APP_ORIG="${GAME_DIR}/World of Warcraft.app"
APP_COPY="${GAME_DIR}/World of Warcraft Forever.app"

encrypt_ticket() {
  local ticket="$1"
  local user="$2"
  python3 -c '
import hashlib, subprocess, sys
ticket = sys.argv[1].encode("utf-8")
user = sys.argv[2].encode("utf-8")
entropy = bytearray([0xC8, 0x76, 0xF4, 0xAE, 0x4C, 0x95, 0x2E, 0xFE, 0xF2, 0xFA, 0x0F, 0x54, 0x19, 0xC0, 0x9C, 0x43])
for i in range(min(len(entropy), len(user))):
    entropy[i] ^= user[i]
key = hashlib.pbkdf2_hmac("sha1", bytes(entropy), b"someSalt", 1000, 16).hex()
iv = "00" * 16
res = subprocess.run(
    ["openssl", "enc", "-aes-128-cbc", "-K", key, "-iv", iv],
    input=ticket,
    capture_output=True,
    check=True,
)
print(res.stdout.hex())
' "$ticket" "$user"
}

if [[ "${1:-}" == "--self-test" ]]; then
  got="$(encrypt_ticket "TC-0123456789abcdef" "alice")"
  want="c648fac45e970e5481a51d09a47d3edf8d3fc929ff471e6fa7d8e6d900163ea6"
  if [[ "$got" != "$want" ]]; then
    echo "WEB_TOKEN encryption self-test failed: got $got, want $want" >&2
    exit 1
  fi
  echo "WEB_TOKEN encryption self-test passed ($got)"
  exit 0
fi

if [[ ! -f "${CA_DER}" && -f "${CA_CRT}" ]]; then
  openssl x509 -in "${CA_CRT}" -outform DER -out "${CA_DER}"
fi

mkdir -p "${GAME_DIR}/WTF"
for wtf_file in "${GAME_DIR}/WTF/ForeverLauncher.wtf" "${GAME_DIR}/WTF/Config.wtf"; do
  cat > "$wtf_file" << EOF
SET portal "${PORTAL_HOST}"
SET textLocale "${LOCALE}"
SET audioLocale "${LOCALE}"
EOF
done

echo "[forever-launcher] Requesting Battle.net login ticket from https://${SERVER_IP}:${REST_PORT}/bnetserver/login/ for ${ACCOUNT_EMAIL}..."
LOGIN_JSON="$(curl -fsSL --cacert "${CA_CRT}" --resolve "${PORTAL_HOST}:${REST_PORT}:${SERVER_IP}" \
  -H "Content-Type: application/json" \
  -d "{\"version\":\"1.0\",\"inputs\":[{\"input_id\":\"account_name\",\"value\":\"${ACCOUNT_EMAIL}\"},{\"input_id\":\"password\",\"value\":\"${ACCOUNT_PASSWORD}\"}]}" \
  "https://${PORTAL_HOST}:${REST_PORT}/bnetserver/login/")"

TICKET="$(python3 -c 'import json,sys; d=json.loads(sys.argv[1]); print(d.get("login_ticket",""))' "${LOGIN_JSON}")"
if [[ -z "${TICKET}" ]]; then
  echo "[forever-launcher] Failed to obtain login_ticket. Response: ${LOGIN_JSON}" >&2
  exit 1
fi

TOKEN_HEX="$(encrypt_ticket "${TICKET}" "${USER}")"
defaults write net.battle "Launch Options/WoW/WEB_TOKEN" -data "${TOKEN_HEX}"
defaults write net.battle "Launch Options/WoW/GAME_ACCOUNT" -string "${GAME_ACCOUNT}"
defaults write net.battle "Launch Options/WoW/CONNECTION_STRING" -string "${PORTAL_HOST}"

if [[ "${1:-}" == "--prepare-only" ]]; then
  echo "[forever-launcher] Prepared WEB_TOKEN (ticket=${TICKET}) and WTF config for ${ACCOUNT_EMAIL} (${GAME_ACCOUNT})."
  exit 0
fi

: > "${PATCH_LOG}"
echo "[forever-launcher] Launching ${APP_COPY} -> ${SERVER_IP} (${PORTAL_HOST})..."
open -n \
  --env "DYLD_INSERT_LIBRARIES=${DYLIB}" \
  --env "FOREVER_SERVER_IP=${SERVER_IP}" \
  --env "FOREVER_PORTAL_HOST=${PORTAL_HOST}" \
  --env "FOREVER_CA_CERT_DER_PATH=${CA_DER}" \
  --env "FOREVER_PATCH_LOG=${PATCH_LOG}" \
  -a "${APP_COPY}" \
  --args -launcherlogin -config ForeverLauncher.wtf
