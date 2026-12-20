#!/usr/bin/env bash
# Take the legacy browser entries off the LAN.
#
# It was written when `ss -ltn` showed *:7100 (STF UI) and *:8088 (legacy
# Controller admin console) bound on every interface with ufw inactive. STF is
# gone (SR-T41), so only the Controller entry is left.
#
# The platform reaches the Controller over 127.0.0.1:8088, so nothing needs it
# on any other address. Two layers:
#   - Controller binds where it is told, so it is moved to 127.0.0.1:8088.
#     Since the legacy console was deleted the Controller refuses to start on
#     anything but loopback, so this is now a one-way move.
#   - netfilter drops non-loopback ingress to 8088 as well, from a rule file a
#     boot-time unit loads (redroid-cloud-legacy-ports.nft / .service). This is
#     the rule scripts/legacy-cutover/phase6-cutover-approved.sh installed,
#     lifted out of the cutover evidence chain that gated it. Until SR-T41 it
#     also dropped STF's 7100-7120.
#
# The remote-ADB relay range (REDROID_BRIDGE_REMOTE_ADB_PORTS, 7400-7499) is
# deliberately NOT blocked: `adb connect <host>:<port>` from the operator's own
# machine is a shipped feature.
#
# Re-running it applies a changed rule file: it installs the file and the unit
# and restarts the unit, and restarts the Controller only if its env changed.
#
# RC_REOPEN=true drops the netfilter rule again. It deliberately does NOT put
# the Controller back on a routable address: the config loader rejects a
# non-loopback mutation bind now that the console it existed for is gone.
set -euo pipefail

reopen="${RC_REOPEN:-false}"
env_file=/etc/redroid-cloud/controller.env
table=redroid_legacy_ports

[[ ${EUID} -eq 0 ]] || { echo "run as root" >&2; exit 1; }

set_env() {
  local key="$1" value="$2" temporary
  temporary="$(mktemp "${env_file}.rc.XXXXXX")"
  grep -v "^${key}=" "${env_file}" >"${temporary}"
  printf '%s=%s\n' "${key}" "${value}" >>"${temporary}"
  chown --reference="${env_file}" "${temporary}"
  chmod --reference="${env_file}" "${temporary}"
  mv "${temporary}" "${env_file}"
}

drop_env() {
  local key="$1" temporary
  grep -q "^${key}=" "${env_file}" || return 0
  temporary="$(mktemp "${env_file}.rc.XXXXXX")"
  grep -v "^${key}=" "${env_file}" >"${temporary}"
  chown --reference="${env_file}" "${temporary}"
  chmod --reference="${env_file}" "${temporary}"
  mv "${temporary}" "${env_file}"
}

unit=redroid-cloud-legacy-ports.service
rules=/etc/redroid-cloud/legacy-ports.nft
source_dir=/opt/redroid-cloud/current/deployment/platform

if [[ "${reopen}" == true ]]; then
  systemctl disable --now "${unit}" 2>/dev/null || true
  nft list table inet "${table}" >/dev/null 2>&1 && nft delete table inet "${table}"
  echo "RC_LEGACY_EXPOSURE_REOPENED controller=127.0.0.1:8088-permanently"
  exit 0
fi

# Controller onto loopback. Restart it only when that changed anything, so the
# script can be re-run (e.g. to restore the firewall) without bouncing it.
before="$(sha256sum "${env_file}")"
set_env REDROID_CONTROLLER_LISTEN_ADDR 127.0.0.1:8088
drop_env REDROID_CONTROLLER_ALLOW_REMOTE_ADMIN
if [[ "$(sha256sum "${env_file}")" != "${before}" ]]; then
  systemctl restart redroid-cloud-controller
fi
for _attempt in $(seq 1 15); do
  curl -fsS http://127.0.0.1:8088/health/ready >/dev/null 2>&1 && break
  sleep 2
done
curl -fsS http://127.0.0.1:8088/health/ready >/dev/null

# 8088 behind netfilter too. The rule set lives in redroid-cloud-legacy-ports.nft
# and is loaded by a boot-time unit: it used to be added with runtime `nft add`
# only, and a reboot silently reopened STF's :7100.
install -m 0644 "${source_dir}/redroid-cloud-legacy-ports.nft" "${rules}"
install -m 0644 "${source_dir}/${unit}" "/etc/systemd/system/${unit}"
systemctl daemon-reload
systemctl enable "${unit}"
systemctl restart "${unit}"

# Everything the platform actually uses must still work over loopback.
curl -fsS http://127.0.0.1:3000/health/ready >/dev/null
bash -c 'set -a; source /etc/redroid-cloud/bridge.env; set +a; curl -fsS -H "Authorization: Bearer ${REDROID_BRIDGE_SERVICE_KEY}" http://127.0.0.1:3100/health' >/dev/null

nft list table inet "${table}"
ss -ltn | grep -E '[:.]8088[[:space:]]' || true
systemctl is-enabled "${unit}"
echo "RC_LEGACY_EXPOSURE_CLOSED controller=127.0.0.1:8088 controller_dropped_off_lo=true remote_adb_range=open persisted=${unit}"
