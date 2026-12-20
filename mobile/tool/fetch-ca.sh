#!/usr/bin/env bash
# Pull a deployment's platform TLS trust anchor into assets/tls/platform-ca.pem (gitignored).
# 01 §5.4: extra CA from the host /etc/redroid-cloud/tls/; never disable certificate checks.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# tool/local.env (gitignored) may set both for a maintainer's own deployment.
[[ -f "$ROOT/tool/local.env" ]] && source "$ROOT/tool/local.env"
HOST="${REDROID_LAN_HOST:?set REDROID_LAN_HOST to the ssh host of the server}"
REMOTE="${REDROID_TLS_REMOTE:?set REDROID_TLS_REMOTE to the CA path on the server, e.g. /etc/redroid-cloud/tls/<host>.crt}"
DEST="$ROOT/assets/tls/platform-ca.pem"

mkdir -p "$(dirname "$DEST")"
# Directory is 750 root:redroid-cloud-api; scp cannot traverse it without privilege.
ssh -o BatchMode=yes "$HOST" "sudo cat '$REMOTE'" > "$DEST"
openssl x509 -in "$DEST" -noout -subject -issuer
echo "wrote $DEST"
