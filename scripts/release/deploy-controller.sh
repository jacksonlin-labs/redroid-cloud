#!/usr/bin/env bash
# Install a new Controller binary.
#
# The Controller is deliberately outside scripts/release/deploy.sh: it is a Go
# binary with its own SQLite database, not part of the immutable Node release
# directory. Ship it FIRST, then the platform release. A Controller response
# with new fields is ignored by an older platform-api (its zod schemas are not
# strict), but a platform-api that expects a new Controller route gets a 404.
#
# Rollback is the binary in the backup's config/ directory. If this release
# carried a new SQLite migration, restore controller.db from the same backup as
# well — the old binary does not understand the new schema.
#
# Required:
#   RC_CONTROLLER_BINARY   path to the linux-amd64 binary already on this host
# Optional:
#   RC_BACKUP_DIR          backup dir to record evidence into
set -euo pipefail

binary="${RC_CONTROLLER_BINARY:?set RC_CONTROLLER_BINARY}"
backup="${RC_BACKUP_DIR:-}"

[[ ${EUID} -eq 0 ]] || { echo "run as root" >&2; exit 1; }
[[ -f "${binary}" ]] || { echo "no such file: ${binary}" >&2; exit 1; }
file "${binary}" | grep -q 'ELF 64-bit LSB.*x86-64' || {
  echo "${binary} is not a linux-amd64 ELF binary" >&2
  exit 1
}

previous_sha="$(sha256sum /usr/local/bin/redroid-cloud-controller | cut -d' ' -f1)"
incoming_sha="$(sha256sum "${binary}" | cut -d' ' -f1)"
if [[ "${previous_sha}" == "${incoming_sha}" ]]; then
  echo "controller binary unchanged (${incoming_sha})"
  exit 0
fi

install -o root -g root -m 0555 "${binary}" /usr/local/bin/redroid-cloud-controller
systemctl restart redroid-cloud-controller

for _attempt in $(seq 1 30); do
  if curl -fsS http://127.0.0.1:8088/health/ready >/dev/null 2>&1; then
    break
  fi
  sleep 2
done
curl -fsS http://127.0.0.1:8088/health/ready >/dev/null
systemctl is-active --quiet redroid-cloud-controller

# The platform reads the Controller on every dashboard load; a broken contract
# shows up here rather than in the browser.
curl -fsS http://127.0.0.1:3000/health/ready >/dev/null

# The binary has no -version flag; an unknown argument would start a server
# instead of printing anything, so identity is recorded by digest only.
manifest="$(jq -n --arg at "$(date -u +%FT%TZ)" --arg from "${previous_sha}" \
  --arg to "${incoming_sha}" \
  '{deployedAt:$at,outcome:"pass",component:"controller",previousSha256:$from,sha256:$to}')"
if [[ -n "${backup}" && -d "${backup}/evidence" ]]; then
  printf '%s\n' "${manifest}" >"${backup}/evidence/controller-deploy.json"
  chmod 0600 "${backup}/evidence/controller-deploy.json"
fi
printf '%s\n' "${manifest}"
echo "RC_CONTROLLER_READY sha256=${incoming_sha}"
