#!/usr/bin/env bash
# Point /opt/redroid-cloud/current at an already-deployed release.
#
# This is both the rollback and the roll-forward. Every release directory stays
# on disk, so going back to the previous one and returning to the new one are
# the same operation in opposite directions. Do NOT use scripts/release/deploy.sh
# for this: it refuses an existing release directory, which is how it keeps
# releases immutable.
#
# It does not restore Postgres. If the release you are leaving applied a
# destructive migration, restore the dump from the backup directory first.
#
# Required:
#   RC_TARGET_RELEASE_ID   release id to switch to
set -euo pipefail

target_id="${RC_TARGET_RELEASE_ID:?set RC_TARGET_RELEASE_ID}"
target="/opt/redroid-cloud/releases/${target_id}"

[[ ${EUID} -eq 0 ]] || { echo "run as root" >&2; exit 1; }
[[ "${target_id}" =~ ^(rc|p6-cutover|p5-ledger)-[a-f0-9]{8}$ ]] || {
  echo "invalid RC_TARGET_RELEASE_ID: ${target_id}" >&2
  exit 1
}
[[ -d "${target}" ]] || {
  echo "no such release: ${target}" >&2
  echo "available:" >&2
  ls -1 /opt/redroid-cloud/releases >&2
  exit 1
}

previous="$(readlink -f /opt/redroid-cloud/current)"
if [[ "${previous}" == "${target}" ]]; then
  echo "current already points at ${target_id}"
  exit 0
fi

# Same check as deploy.sh, against the target: going back across SR-T38
# (apps/redroid-bridge) means restoring that release's bridge unit and its
# bridge.env / api.env from the backup first. Stops before `current` moves.
"$(dirname "$0")/check-bridge-unit.sh" --release "${target}"

ln -sfn "${target}" /opt/redroid-cloud/current.next
mv -Tf /opt/redroid-cloud/current.next /opt/redroid-cloud/current
systemctl restart redroid-cloud-api redroid-cloud-bridge
# Same rule as deploy.sh: restart the worker only after the unit is installed.
if systemctl cat redroid-cloud-automation-worker.service >/dev/null 2>&1; then
  systemctl restart redroid-cloud-automation-worker.service
else
  echo "redroid-cloud-automation-worker.service is not installed; skipping restart"
fi

for _attempt in $(seq 1 60); do
  if curl -fsS http://127.0.0.1:3000/health/ready >/dev/null && \
    systemctl is-active --quiet redroid-cloud-bridge; then
    break
  fi
  sleep 2
done
curl -fsS http://127.0.0.1:3000/health/ready >/dev/null
[[ "$(readlink -f /opt/redroid-cloud/current)" == "${target}" ]]
# Same relay-range check as preflight.sh / deploy.sh (SR-T33). It reads only
# bridge.env and the host's listeners, so it is valid for any target release.
"$(dirname "$0")/check-remote-adb-ports.sh" >/dev/null

printf 'RC_SWITCH_COMPLETE from=%s to=%s\n' "${previous##*/}" "${target_id}"
