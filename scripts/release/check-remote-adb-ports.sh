#!/usr/bin/env bash
# Read-only check: can the bridge bind at least one port of its remote-ADB
# relay range (SR-T33, 01 §5.14)? Called by preflight.sh and deploy.sh.
#
# The range is read from /etc/redroid-cloud/bridge.env the way the bridge reads
# it (apps/redroid-bridge/src/runtime-limits.ts, bridgeRemoteAdbRuntime): the relay
# runs only when REDROID_BRIDGE_REMOTE_ADB_PUBLIC_HOST is set, and then binds
# REDROID_BRIDGE_REMOTE_ADB_BIND (default 0.0.0.0) on REDROID_BRIDGE_REMOTE_ADB_PORTS
# (default 7400-7499). The LAN ran 7600-7699 while STF held 7400-7500 (until
# SR-T41), and an operator may set any range, so the value is never assumed.
#
# A port counts as free when nothing listens on it. One free port, taken from
# the top of the range (the platform allocates from the bottom), is then really
# bound and released as the bridge user with the bridge's node, which also
# catches a bind address the host does not have. Ports in the range held by
# any other process show up as "other".
#
# Prints one JSON object on stdout; reasons go to stderr and exit 1.
set -euo pipefail

env_file=/etc/redroid-cloud/bridge.env
unit=redroid-cloud-bridge
bridge_user=redroid-cloud-bridge
node=/opt/redroid-cloud/runtime/node/bin/node
default_ports=7400-7499
default_bind=0.0.0.0

fail() { echo "remote-adb ports: $1" >&2; exit 1; }

[[ ${EUID} -eq 0 ]] || fail "run as root"
[[ -r "${env_file}" ]] || fail "${env_file} is not readable"

# Last assignment wins, as with systemd's EnvironmentFile=. One pair of
# surrounding quotes is removed and the value trimmed, as systemd and the
# bridge's .trim() do. sed exits non-zero on a read error, which pipefail keeps.
env_value() {
  local value
  value="$(sed -n "s/^[[:space:]]*$1=//p" "${env_file}" | tail -n 1)"
  value="${value#"${value%%[![:space:]]*}"}"
  value="${value%"${value##*[![:space:]]}"}"
  if [[ "${value}" =~ ^\"(.*)\"$ || "${value}" =~ ^\'(.*)\'$ ]]; then
    value="${BASH_REMATCH[1]}"
  fi
  printf '%s' "${value}"
}

public_host="$(env_value REDROID_BRIDGE_REMOTE_ADB_PUBLIC_HOST)"
if [[ -z "${public_host}" ]]; then
  jq -cn '{relay:"off"}'
  exit 0
fi

bind="$(env_value REDROID_BRIDGE_REMOTE_ADB_BIND)"
bind="${bind:-${default_bind}}"
ports="$(env_value REDROID_BRIDGE_REMOTE_ADB_PORTS)"
ports="${ports:-${default_ports}}"

octet='(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])'
[[ "${bind}" =~ ^${octet}\.${octet}\.${octet}\.${octet}$ ]] || \
  fail "REDROID_BRIDGE_REMOTE_ADB_BIND is not an IPv4 address: ${bind}"
[[ "${ports}" =~ ^([0-9]{4,5})-([0-9]{4,5})$ ]] || \
  fail "REDROID_BRIDGE_REMOTE_ADB_PORTS is not min-max: ${ports}"
min=$((10#${BASH_REMATCH[1]}))
max=$((10#${BASH_REMATCH[2]}))
if (( min < 1024 || max > 65535 || min > max || max - min + 1 > 1000 )); then
  fail "REDROID_BRIDGE_REMOTE_ADB_PORTS must be min-max with 1024 <= min <= max <= 65535 and at most 1000 ports: ${ports}"
fi

bridge_pid="$(systemctl show -p MainPID --value "${unit}")"
[[ "${bridge_pid}" =~ ^[0-9]+$ ]] || fail "unexpected MainPID for ${unit}: ${bridge_pid}"

listeners="$(ss -Hltnp)"
# One line per port in the range: "<port> free|bridge|other".
classified="$(
  awk -v min="${min}" -v max="${max}" -v bridge="${bridge_pid}" '
    {
      n = split($4, address, ":"); port = address[n] + 0
      if (port < min || port > max) next
      pid = ""
      if (match($0, /pid=[0-9]+/)) pid = substr($0, RSTART + 4, RLENGTH - 4)
      owner[port] = (bridge != "0" && pid == bridge && owner[port] != "other") ? "bridge" : "other"
    }
    END {
      for (port = min; port <= max; port++)
        print port, (port in owner) ? owner[port] : "free"
    }' <<<"${listeners}"
)"
count() { awk -v kind="$1" '$2 == kind { n++ } END { print n + 0 }' <<<"${classified}"; }
free="$(count free)"
held_by_bridge="$(count bridge)"
held_by_other="$(count other)"

if (( held_by_other > 0 )); then
  echo "remote-adb ports: warning: ${held_by_other} port(s) of ${ports} are held by processes other than ${unit}" >&2
fi
(( free > 0 )) || \
  fail "no free port in ${ports} (bridge=${held_by_bridge} other=${held_by_other})"

# Bind and release, highest free ports first. EADDRINUSE means something took
# the port between ss and the bind: try the next one, at most three times.
probe_script='
const [host, port] = process.argv.slice(1);
const server = require("node:net").createServer();
server.once("error", (error) => {
  process.stdout.write(String(error.code || error.message));
  process.exit(1);
});
server.listen({ host, port: Number(port) }, () => server.close(() => process.exit(0)));
'
probed=""
attempts=0
while read -r port _; do
  attempts=$((attempts + 1))
  if result="$(runuser -u "${bridge_user}" -- "${node}" -e "${probe_script}" "${bind}" "${port}")"; then
    probed="${port}"
    break
  fi
  [[ "${result}" == EADDRINUSE && ${attempts} -lt 3 ]] || \
    fail "${bridge_user} cannot bind ${bind}:${port}: ${result:-node exited non-zero}"
done < <(awk '$2 == "free"' <<<"${classified}" | sort -rn | head -n 3)
[[ -n "${probed}" ]] || fail "no free port in ${ports} could be bound"

jq -cn --arg bind "${bind}" --arg range "${ports}" \
  --argjson free "${free}" --argjson bridge "${held_by_bridge}" \
  --argjson other "${held_by_other}" --argjson probed "${probed}" \
  '{relay:"on",bind:$bind,range:$range,free:$free,heldByBridge:$bridge,heldByOther:$other,probedPort:$probed}'
