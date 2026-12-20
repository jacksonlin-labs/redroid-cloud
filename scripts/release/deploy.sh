#!/usr/bin/env bash
# Deploy one immutable application release on the LAN test environment.
#
# Does not touch: Gateway config, TLS, firewall, Controller binary,
# systemd units, or any running cloud phone instance. Controller ships
# separately — see scripts/release/deploy-controller.sh. It does rewrite bridge.env and api.env keys
# that still carry the pre-1.3.0 names (rename-env-keys.sh, SR-T38), and
# refuses to start when the installed bridge unit points at a path the new
# release does not have.
#
# Required:
#   RC_RELEASE_ID            rc-<commit8>
#   RC_PREVIOUS_RELEASE_ID   release id current must point at right now
#   RC_ARTIFACT_SHA256       sha256 of /tmp/<RC_RELEASE_ID>.tar.gz
#   RC_BACKUP_DIR            backup produced by scripts/release/backup.sh
set -euo pipefail

release_id="${RC_RELEASE_ID:?set RC_RELEASE_ID}"
artifact_sha="${RC_ARTIFACT_SHA256:?set RC_ARTIFACT_SHA256}"
backup="${RC_BACKUP_DIR:?set RC_BACKUP_DIR}"
previous_release_id="${RC_PREVIOUS_RELEASE_ID:?set RC_PREVIOUS_RELEASE_ID}"
artifact="/tmp/${release_id}.tar.gz"
release="/opt/redroid-cloud/releases/${release_id}"
previous="/opt/redroid-cloud/releases/${previous_release_id}"
node=/opt/redroid-cloud/runtime/node/bin/node

[[ ${EUID} -eq 0 ]] || { echo "run as root" >&2; exit 1; }
[[ "${release_id}" =~ ^rc-[a-f0-9]{8}$ ]] || {
  echo "invalid RC_RELEASE_ID: ${release_id} (expected rc-<commit8>)" >&2
  exit 1
}
# Releases cut before the naming change are still valid rollback targets, so the
# previous id may carry the old prefix.
[[ "${previous_release_id}" =~ ^(rc|p6-cutover|p5-ledger)-[a-f0-9]{8}$ ]] || {
  echo "invalid RC_PREVIOUS_RELEASE_ID: ${previous_release_id}" >&2
  exit 1
}
[[ "${release_id}" != "${previous_release_id}" ]]
[[ "${backup}" =~ ^/var/backups/redroid-(cloud|phase6)/(rc|p6)-[0-9]{8}T[0-9]{6}Z-[a-f0-9]{8}$ ]] || {
  echo "invalid RC_BACKUP_DIR: ${backup}" >&2
  exit 1
}
[[ "$(readlink -f /opt/redroid-cloud/current)" == "${previous}" ]] || {
  echo "current is not ${previous}" >&2
  exit 1
}
# Releases are immutable. An existing directory means this id was already
# deployed; switching back to it is a symlink move, not a redeploy.
[[ ! -e "${release}" ]] || {
  echo "release ${release_id} already exists; to switch back to it run:" >&2
  echo "  RC_TARGET_RELEASE_ID=${release_id} scripts/release/switch.sh" >&2
  exit 1
}
(cd "${backup}" && sha256sum -c BACKUPS.sha256 >/dev/null)
echo "${artifact_sha}  ${artifact}" | sha256sum -c -
# Units are installed by hand (03 §10): the loaded bridge unit must run a file
# this release ships, or the restart below would leave no bridge (SR-T38).
"$(dirname "$0")/check-bridge-unit.sh" --artifact "${artifact}"

install -d -m 0755 "${release}"
tar -xzf "${artifact}" -C "${release}"
cp -a "${previous}/apps/platform-api/node_modules" \
  "${release}/apps/platform-api/node_modules"
ln -s ../platform-api/node_modules "${release}/apps/redroid-bridge/node_modules"
# Install platform-api's runtime graph into this release on every deploy. The
# trailing "..." makes pnpm install the workspace packages platform-api depends
# on as well: without it @redroid/mcp-tools and @redroid/ui-automation become
# links into packages/ with no node_modules of their own, and their imports of
# device-port, shared and zod fail. The node_modules copied above only seeds the
# layout; packages/*/node_modules is never copied forward, so skipping the
# install on a later release would lose it again. The pnpm store keeps this at
# a few seconds. The workspace links pnpm writes are relative, so they point at
# this release's packages/, never at the release they were copied from.
(
  cd "${release}"
  PATH="$(dirname "${node}"):${PATH}"
  export PATH
  export COREPACK_ENABLE_STRICT=0
  export CI=true
  corepack pnpm install --prod --frozen-lockfile \
    --filter '@redroid/platform-api...'
)
chmod -R a+rX,u-w,g-w,o-w "${release}"

# Resolve every static import of server.js and worker.js, as the service user,
# before anything touches the database. import() would start the API; this only
# resolves. A miss aborts with the schema and the current release unchanged.
runuser -u redroid-cloud-api -- bash -c \
  "cd $(printf '%q' "${release}") && $(printf '%q' "${node}") scripts/release/verify-runtime-deps.mjs"

run_as_platform() {
  runuser -u redroid-cloud-api -- bash -c \
    "set -a; source /etc/redroid-cloud/api.env; set +a; ${node} $1"
}
run_as_platform "${release}/apps/platform-api/dist/db/migrate.js"
# /health/ready asserts every ALL_PERMISSION_CODES entry exists. Without this a
# release that adds a permission code leaves the API in 503 PLATFORM_NOT_READY.
# Unlike seed.js this touches no user and no credential.
run_as_platform "${release}/apps/platform-api/dist/db/sync-permissions.js" \
  >"${backup}/evidence/${release_id}-permissions.json"

upsert_env() {
  local file="$1" key="$2" value="$3" owner="$4" group="$5" temporary
  temporary="$(mktemp "${file}.rc.XXXXXX")"
  grep -v "^${key}=" "${file}" >"${temporary}"
  printf '%s=%s\n' "${key}" "${value}" >>"${temporary}"
  chown "${owner}:${group}" "${temporary}"
  chmod 0640 "${temporary}"
  mv "${temporary}" "${file}"
}
# 03 §10: pre-1.3.0 key names, rewritten once (backup next to each file; only
# key names are printed). Here, after the migrations and before `current`
# moves, so a failure above leaves the env the running release reads.
"$(dirname "$0")/rename-env-keys.sh"
upsert_env /etc/redroid-cloud/bridge.env REDROID_BRIDGE_WS_MAX_MESSAGE_BYTES 65536 root redroid-cloud-bridge
upsert_env /etc/redroid-cloud/bridge.env REDROID_BRIDGE_WS_MAX_BUFFERED_BYTES 2097152 root redroid-cloud-bridge
upsert_env /etc/redroid-cloud/bridge.env REDROID_BRIDGE_WS_COMMAND_RATE_PER_SECOND 120 root redroid-cloud-bridge

if [[ -d "${release}/mobile-releases" ]]; then
  mobile_releases="${RC_MOBILE_RELEASES_DIR:-/var/lib/redroid-cloud/mobile-releases}"
  install -d -m 0755 "${mobile_releases}"
  install -m 0644 "${release}/mobile-releases/"* "${mobile_releases}/"
  if [[ -f /etc/redroid-cloud/api.env ]]; then
    upsert_env /etc/redroid-cloud/api.env RC_MOBILE_RELEASES_DIR "${mobile_releases}" \
      "$(stat -c '%U' /etc/redroid-cloud/api.env)" \
      "$(stat -c '%G' /etc/redroid-cloud/api.env)"
  fi
fi

ln -sfn "${release}" /opt/redroid-cloud/current.next
mv -Tf /opt/redroid-cloud/current.next /opt/redroid-cloud/current
systemctl restart redroid-cloud-api redroid-cloud-bridge
# Hosts installed without the mobile stream (scripts/install, ENABLE_STREAM=false)
# have no gateway unit. Once the unit is installed its health gates the deploy.
if systemctl cat redroid-cloud-stream-gateway.service >/dev/null 2>&1; then
  systemctl restart redroid-cloud-stream-gateway
  echo "restarted redroid-cloud-stream-gateway"
  gateway_ok=0
  for _attempt in $(seq 1 10); do
    if curl -fsS http://127.0.0.1:3200/stream/v1/health >/dev/null; then
      gateway_ok=1
      echo "redroid-cloud-stream-gateway health ok"
      break
    fi
    sleep 1
  done
  if [[ "${gateway_ok}" != 1 ]]; then
    echo "redroid-cloud-stream-gateway health check failed" >&2
    exit 1
  fi
else
  echo "redroid-cloud-stream-gateway.service is not installed; skipping restart"
fi
# First releases shipped before this unit existed. A missing unit must not fail
# the deploy; once it is installed it has to pick up the new schema and code.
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
curl -fsS http://127.0.0.1:3000/health/ready \
  >"${backup}/evidence/${release_id}-deploy-ready.json"
bash -c 'set -a; source /etc/redroid-cloud/bridge.env; set +a; curl -fsS -H "Authorization: Bearer ${REDROID_BRIDGE_SERVICE_KEY}" http://127.0.0.1:3100/health' \
  >"${backup}/evidence/${release_id}-deploy-bridge-health.json"
[[ "$(readlink -f /opt/redroid-cloud/current)" == "${release}" ]]
# The restarted bridge read bridge.env again; its relay range must still have
# room (same check as preflight.sh).
remote_adb="$("$(dirname "$0")/check-remote-adb-ports.sh")"

jq -n --arg at "$(date -u +%FT%TZ)" --arg outcome pass \
  --arg releaseId "$release_id" --arg previousReleaseId "$previous_release_id" \
  --arg artifactSha256 "$artifact_sha" \
  --argjson remoteAdbPorts "${remote_adb}" \
  '{deployedAt:$at,outcome:$outcome,releaseId:$releaseId,previousReleaseId:$previousReleaseId,artifactSha256:$artifactSha256,remoteAdbPorts:$remoteAdbPorts,permissionsSynced:true,gatewayUnchanged:true,firewallUnchanged:true}' \
  >"${backup}/evidence/${release_id}-deploy-manifest.json"
chmod 0600 "${backup}/evidence/${release_id}-deploy-manifest.json" \
  "${backup}/evidence/${release_id}-permissions.json"

echo "RC_RELEASE_READY release=${release_id} gateway_and_firewall_unchanged=true"
