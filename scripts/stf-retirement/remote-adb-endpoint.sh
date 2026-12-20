#!/usr/bin/env bash
# SR-T25 acceptance only: calls the bridge's internal remote-ADB endpoint
# routes (03 §3.4) on the host, as the platform will from SR-T27 on. Reads the
# service key from bridge.env and never prints it.
#
#   sudo scripts/stf-retirement/remote-adb-endpoint.sh open <controlSessionId> <serial> <userId> <port>
#   sudo scripts/stf-retirement/remote-adb-endpoint.sh close <controlSessionId>
#   sudo scripts/stf-retirement/remote-adb-endpoint.sh list
set -euo pipefail

env_file="${RC_SR_BRIDGE_ENV:-/etc/redroid-cloud/bridge.env}"
bridge="${RC_SR_BRIDGE_URL:-http://127.0.0.1:3100}"
uuid='^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'

[[ ${EUID} -eq 0 ]] || { echo "run as root" >&2; exit 1; }
key="$(sed -n 's/^REDROID_BRIDGE_SERVICE_KEY=//p' "${env_file}" | tail -n 1)"
[[ -n "${key}" ]] || { echo "REDROID_BRIDGE_SERVICE_KEY missing in ${env_file}" >&2; exit 1; }
call() { curl -s -m 15 -w '\nHTTP %{http_code}\n' -H @- "$@" <<<"Authorization: Bearer ${key}"; }

case "${1-}" in
  open)
    [[ "${2-}" =~ ${uuid} && "${3-}" =~ ^127\.0\.0\.1:[0-9]{1,5}$ && "${4-}" =~ ${uuid} && "${5-}" =~ ^[0-9]{4,5}$ ]] \
      || { echo "usage: open <controlSessionId> <127.0.0.1:port> <userId> <port>" >&2; exit 2; }
    call -X PUT -H 'content-type: application/json' \
      --data "{\"serial\":\"$3\",\"userId\":\"$4\",\"port\":$5}" "${bridge}/internal/v1/remote-adb/endpoints/$2"
    ;;
  close)
    [[ "${2-}" =~ ${uuid} ]] || { echo "usage: close <controlSessionId>" >&2; exit 2; }
    call -X DELETE "${bridge}/internal/v1/remote-adb/endpoints/$2"
    ;;
  list)
    call "${bridge}/internal/v1/remote-adb/endpoints"
    ;;
  *)
    echo "usage: remote-adb-endpoint.sh open|close|list …" >&2
    exit 2
    ;;
esac
