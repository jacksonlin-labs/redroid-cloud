#!/usr/bin/env bash
# Sets or clears the remote-ADB relay settings (03 §1.1) and restarts the
# bridge. With a public host the relay runs and the internal endpoint routes
# open listeners; with "" it is off. SR-T25 uses it for the LAN acceptance.
#
#   sudo scripts/stf-retirement/set-bridge-remote-adb.sh <public-host|""> [min-max]
#
#   <public-host>  what users `adb connect` to (host name or IPv4); "" clears
#   [min-max]      REDROID_BRIDGE_REMOTE_ADB_PORTS (default 7400-7499, the
#                  bridge's own default; the LAN used 7600-7699 while STF's
#                  provider held 7400-7500, until SR-T41)
#
# Changing the range moves every device's fixed relay port: the platform gives
# up a binding's port outside the new range and allocates a new one the next
# time an endpoint opens (allocateRemoteAdbPort in phase3/repository.ts), and
# its reconciler reopens held endpoints within one pass after this restart.
# Users reconnect to the new address once.
#
# Idempotent. Backs up bridge.env as bridge.env.bak-sr-<UTC time>, restarts the
# bridge and waits for /health. Prints RC_SR_<STEP>=ok|fail lines.
set -euo pipefail

host="${1-__missing__}"
ports="${2:-7400-7499}"
env_file="${RC_SR_BRIDGE_ENV:-/etc/redroid-cloud/bridge.env}"
unit="${RC_SR_BRIDGE_UNIT:-redroid-cloud-bridge}"

step() { echo "RC_SR_$1=$2"; }
die() { step "$1" fail; echo "$2" >&2; exit 1; }

[[ "${host}" != "__missing__" ]] || die ARGS 'usage: set-bridge-remote-adb.sh "<public-host|>" [min-max]'
if [[ -n "${host}" && ! "${host}" =~ ^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$ ]]; then
  die ARGS "not a host name or IPv4 address: ${host}"
fi
[[ "${ports}" =~ ^[0-9]{4,5}-[0-9]{4,5}$ ]] || die ARGS "ports must be min-max: ${ports}"
step ARGS ok
[[ ${EUID} -eq 0 ]] || die ROOT "run as root"
[[ -f "${env_file}" ]] || die ENV "${env_file} missing"

current="$(sed -n 's/^REDROID_BRIDGE_REMOTE_ADB_PUBLIC_HOST=//p' "${env_file}" | tail -n 1)"
current_ports="$(sed -n 's/^REDROID_BRIDGE_REMOTE_ADB_PORTS=//p' "${env_file}" | tail -n 1)"
echo "current: host='${current}' ports='${current_ports}' -> host='${host}' ports='${ports}'"
backup="${env_file}.bak-sr-$(date -u +%Y%m%dT%H%M%SZ)"
cp -p "${env_file}" "${backup}"
tmp="$(mktemp "${env_file}.XXXXXX")"
grep -v -e '^REDROID_BRIDGE_REMOTE_ADB_PUBLIC_HOST=' -e '^REDROID_BRIDGE_REMOTE_ADB_PORTS=' "${env_file}" >"${tmp}" || true
if [[ -n "${host}" ]]; then
  printf 'REDROID_BRIDGE_REMOTE_ADB_PUBLIC_HOST=%s\nREDROID_BRIDGE_REMOTE_ADB_PORTS=%s\n' "${host}" "${ports}" >>"${tmp}"
fi
chown --reference="${env_file}" "${tmp}"
chmod --reference="${env_file}" "${tmp}"
mv "${tmp}" "${env_file}"
echo "backup: ${backup}"
step ENV ok

systemctl restart "${unit}"
health() { curl -s -m 2 -o /dev/null -w '%{http_code}' http://127.0.0.1:3100/health || true; }
for _ in $(seq 1 30); do
  [[ "$(health)" =~ ^(200|401)$ ]] && break
  sleep 1
done
systemctl is-active --quiet "${unit}" || die RESTART "${unit} is not active (journalctl -u ${unit})"
[[ "$(health)" =~ ^(200|401)$ ]] || die RESTART "bridge /health did not answer"
step RESTART ok
echo "RC_SR_BRIDGE_REMOTE_ADB='${host}' '${ports}'"
