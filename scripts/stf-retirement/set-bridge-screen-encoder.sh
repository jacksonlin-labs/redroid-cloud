#!/usr/bin/env bash
# Sets or clears REDROID_BRIDGE_SCREEN_ENCODER (the scrcpy video encoder of the
# native screen) and restarts the bridge. SR-T22 uses it to force snapshot
# mode with an encoder name that does not exist, then to put things back.
#
#   sudo scripts/stf-retirement/set-bridge-screen-encoder.sh <encoder|"">
#
#   <encoder>  a MediaCodec encoder name (letters, digits, . _ -); "" clears it
#
# Idempotent. Backs up bridge.env as bridge.env.bak-sr-<UTC time>, restarts the
# bridge and waits for /health. Prints RC_SR_<STEP>=ok|fail lines.
set -euo pipefail

encoder="${1-__missing__}"
env_file="${RC_SR_BRIDGE_ENV:-/etc/redroid-cloud/bridge.env}"
unit="${RC_SR_BRIDGE_UNIT:-redroid-cloud-bridge}"

step() { echo "RC_SR_$1=$2"; }
die() { step "$1" fail; echo "$2" >&2; exit 1; }

[[ "${encoder}" != "__missing__" ]] || die ARGS 'usage: set-bridge-screen-encoder.sh "<encoder|>"'
if [[ -n "${encoder}" && ! "${encoder}" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$ ]]; then
  die ARGS "not an encoder name: ${encoder}"
fi
step ARGS ok
[[ ${EUID} -eq 0 ]] || die ROOT "run as root"
[[ -f "${env_file}" ]] || die ENV "${env_file} missing"

current="$(sed -n 's/^REDROID_BRIDGE_SCREEN_ENCODER=//p' "${env_file}" | tail -n 1)"
echo "current: encoder='${current}' -> encoder='${encoder}'"
if [[ "${current}" == "${encoder}" ]]; then
  step ENV ok
else
  backup="${env_file}.bak-sr-$(date -u +%Y%m%dT%H%M%SZ)"
  cp -p "${env_file}" "${backup}"
  tmp="$(mktemp "${env_file}.XXXXXX")"
  grep -v -e '^REDROID_BRIDGE_SCREEN_ENCODER=' "${env_file}" >"${tmp}" || true
  [[ -z "${encoder}" ]] || printf 'REDROID_BRIDGE_SCREEN_ENCODER=%s\n' "${encoder}" >>"${tmp}"
  chown --reference="${env_file}" "${tmp}"
  chmod --reference="${env_file}" "${tmp}"
  mv "${tmp}" "${env_file}"
  echo "backup: ${backup}"
  step ENV ok
fi

systemctl restart "${unit}"
health() { curl -s -m 2 -o /dev/null -w '%{http_code}' http://127.0.0.1:3100/health || true; }
for _ in $(seq 1 30); do
  [[ "$(health)" =~ ^(200|401)$ ]] && break
  sleep 1
done
systemctl is-active --quiet "${unit}" || die RESTART "${unit} is not active (journalctl -u ${unit})"
[[ "$(health)" =~ ^(200|401)$ ]] || die RESTART "bridge /health did not answer"
step RESTART ok
echo "RC_SR_BRIDGE_SCREEN_ENCODER='${encoder}'"
