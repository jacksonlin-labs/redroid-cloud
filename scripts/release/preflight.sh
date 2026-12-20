#!/usr/bin/env bash
# Read-only admission check for a LAN candidate->candidate release.
#
# Replaces scripts/legacy-cutover/phase6-preflight-readonly.sh for iteration. That script is a
# one-time Phase 5 -> Phase 6 admission gate: it hardcodes
# current == p5-ledger-204fdd0e, requires a specific manual-acceptance cleanup
# directory, and asserts two Phase 5 fixture users are gone. None of that is
# ever true again after the first Phase 6 deploy, so it is kept only as cutover
# evidence and is not called from the iteration path.
#
# STF is retired (ADR-021) and nothing here checks for it. The
# 5038 adb server (redroid-cloud-adb, SR-T38) is the device data plane and stays required.
#
# Required:
#   RC_BASELINE_RELEASE_ID   release id /opt/redroid-cloud/current must point at
set -euo pipefail

baseline="${RC_BASELINE_RELEASE_ID:?set RC_BASELINE_RELEASE_ID}"
expected_release="/opt/redroid-cloud/releases/${baseline}"

[[ ${EUID} -eq 0 ]] || { echo "run as root" >&2; exit 1; }
[[ "${baseline}" =~ ^(rc|p6-cutover|p5-ledger)-[a-f0-9]{8}$ ]] || {
  echo "invalid RC_BASELINE_RELEASE_ID: ${baseline}" >&2
  exit 1
}

current="$(readlink -f /opt/redroid-cloud/current)"
[[ "${current}" == "${expected_release}" ]] || {
  echo "current is ${current}, expected ${expected_release}" >&2
  exit 1
}

mapfile -t service_states < <(
  systemctl is-active redroid-cloud-api redroid-cloud-bridge \
    redroid-cloud-controller redroid-cloud-adb nginx postgresql docker
)
if printf '%s\n' "${service_states[@]}" | grep -qvx active; then
  echo "a required service is not active: ${service_states[*]}" >&2
  exit 1
fi

curl -fsS http://127.0.0.1:3000/health/ready >/dev/null
curl -fsS http://127.0.0.1:8088/health/ready >/dev/null

# The relay listens on the LAN; a range the bridge cannot bind in fails every
# `adb connect` while the console still looks healthy.
remote_adb="$("$(dirname "$0")/check-remote-adb-ports.sh")"

jq -n \
  --arg release "${baseline}" \
  --argjson remoteAdbPorts "${remote_adb}" \
  '{gate:"release-preflight",outcome:"pass",baselineRelease:$release,remoteAdbPorts:$remoteAdbPorts}'
