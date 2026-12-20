#!/usr/bin/env bash
# Does the loaded redroid-cloud-bridge.service run a file the given release has?
#
# Units are installed by hand (03 §10), and the bridge unit names the bridge's
# entry point inside /opt/redroid-cloud/current. SR-T38 moved it
# (apps/redroid-bridge), so moving `current` across that release without first
# installing the matching unit and running `systemctl daemon-reload` leaves the
# restarted bridge with nothing to run. deploy.sh asks about the artifact
# before it changes anything; switch.sh asks about the target release before
# it moves `current`. The loaded unit is what a restart uses, so that is what
# is read, not the file on disk.
#
# Usage: check-bridge-unit.sh --artifact <release.tar.gz> | --release <dir>
# Prints `RC_BRIDGE_UNIT entry=<path>`; exits 1 with the fix otherwise.
set -euo pipefail

mode="${1:-}"
source_path="${2:-}"
case "${mode}" in
  --artifact | --release) ;;
  *) echo "usage: $0 --artifact <release.tar.gz> | --release <dir>" >&2; exit 2 ;;
esac
[[ -n "${source_path}" ]] || { echo "usage: $0 --artifact <release.tar.gz> | --release <dir>" >&2; exit 2; }

prefix=/opt/redroid-cloud/current/
exec_start="$(systemctl show -p ExecStart --value redroid-cloud-bridge.service)"
entry="$(grep -o "${prefix}[^ ;]*" <<<"${exec_start}" | head -n 1 || true)"
entry="${entry#"${prefix}"}"

found=0
if [[ -n "${entry}" ]]; then
  if [[ "${mode}" == --artifact ]]; then
    # grep without -q reads all of tar's output, so pipefail sees no SIGPIPE.
    if tar -tzf "${source_path}" | grep -Fx "${entry}" >/dev/null; then
      found=1
    fi
  elif [[ -f "${source_path}/${entry}" ]]; then
    found=1
  fi
fi
if [[ "${found}" != 1 ]]; then
  echo "redroid-cloud-bridge.service runs ${prefix}${entry:-<nothing>}, which ${source_path} does not have." >&2
  echo "Install the bridge unit that ships with that release (deployment/platform/redroid-cloud-bridge.service; backup.sh keeps the previous one in <backup>/config/), run systemctl daemon-reload, then retry." >&2
  exit 1
fi
echo "RC_BRIDGE_UNIT entry=${entry}"
