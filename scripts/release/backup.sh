#!/usr/bin/env bash
# Full pre-deploy backup for a LAN candidate->candidate release.
#
# Same material as scripts/legacy-cutover/phase6-backup-approved.sh, with the one-time Phase 5
# admission gate replaced by scripts/release/preflight.sh. This is what
# docs/platform/lan-test-deployment.md used to describe as a manual step.
#
# STF and RethinkDB are not part of it any more (SR-T33): with the platform
# holding leases (SR-T28) RethinkDB is no longer the source of truth for
# anything the platform reads. Its last logical export, together with the STF
# compose material, was made once by archive-rethinkdb.sh before STF was
# stopped (06 §3.3); SR-T41 removed STF and that script
# (scripts/stf-retirement/purge-stf.sh).
#
# Required:
#   RC_RUN_ID                rc-<YYYYmmdd>T<HHMMSS>Z-<commit8>
#   RC_BASELINE_RELEASE_ID   release id current must point at
# Optional:
#   RC_TLS_CERT, RC_TLS_KEY  gateway certificate and key; default: the
#                            ssl_certificate / ssl_certificate_key lines of
#                            /etc/nginx/conf.d/redroid-cloud.conf
set -euo pipefail

run_id="${RC_RUN_ID:?set RC_RUN_ID}"
baseline="${RC_BASELINE_RELEASE_ID:?set RC_BASELINE_RELEASE_ID}"

[[ ${EUID} -eq 0 ]] || { echo "run as root" >&2; exit 1; }
[[ "${run_id}" =~ ^rc-[0-9]{8}T[0-9]{6}Z-[a-f0-9]{8}$ ]] || {
  echo "invalid RC_RUN_ID: ${run_id}" >&2
  exit 1
}
backup="/var/backups/redroid-cloud/${run_id}"
[[ ! -e "${backup}" ]] || { echo "backup already exists: ${backup}" >&2; exit 1; }

RC_BASELINE_RELEASE_ID="${baseline}" "$(dirname "$0")/preflight.sh" >/dev/null

install -d -m 0700 "${backup}" "${backup}/config" "${backup}/inventory" \
  "${backup}/evidence"

readlink -f /opt/redroid-cloud/current >"${backup}/inventory/platform-release"
readlink -f /usr/local/bin/redroid-cloud-controller >"${backup}/inventory/controller-executable"
date -u +%FT%TZ >"${backup}/inventory/backup-started-at"

# Controller: binary, env, unit, and a verified database copy.
cp -a /usr/local/bin/redroid-cloud-controller /etc/redroid-cloud/controller.env \
  /etc/systemd/system/redroid-cloud-controller.service "${backup}/config/"
redroid-cloud-controller-db backup -source /var/lib/redroid-cloud/controller/controller.db \
  -destination "${backup}/controller.db"
redroid-cloud-controller-db verify -database "${backup}/controller.db"

# Platform: env, units, and a custom-format dump with its table listing.
cp -a /etc/redroid-cloud/api.env \
  /etc/systemd/system/redroid-cloud-api.service \
  /etc/systemd/system/redroid-cloud-cleanup.service \
  /etc/systemd/system/redroid-cloud-cleanup.timer "${backup}/config/"
runuser -u postgres -- pg_dump -Fc redroid_cloud >"${backup}/platform.dump"
pg_restore --list "${backup}/platform.dump" >"${backup}/inventory/platform.dump.list"

# Bridge: env, unit, and its one stateful directory. secrets/ held only the
# STF shadow identities' keys; purge-stf.sh backs it up once and removes it.
cp -a /etc/redroid-cloud/bridge.env \
  /etc/systemd/system/redroid-cloud-bridge.service "${backup}/config/"
[[ ! -d /var/lib/redroid-cloud/bridge/transfers ]] || \
  tar -czf "${backup}/bridge-transfers.tar.gz" -C /var/lib/redroid-cloud/bridge transfers

# The 5038 adb server unit (installed by hand; SR-T38).
cp -a /etc/systemd/system/redroid-cloud-adb.service "${backup}/config/"
# Host values the units leave to drop-ins (scripts/install/host-dropins.sh).
for dropins in /etc/systemd/system/redroid-cloud-{adb,bridge,stream-gateway}.service.d; do
  [[ ! -d "${dropins}" ]] || cp -a "${dropins}" "${backup}/config/"
done

# Gateway and host posture. The certificate is named after the host, so it is
# read from the gateway config that serves it rather than assumed.
gateway_conf=/etc/nginx/conf.d/redroid-cloud.conf
gateway_setting() {
  awk -v key="$1" '$1 == key { sub(/;$/, "", $2); print $2; exit }' "${gateway_conf}"
}
tls_cert="${RC_TLS_CERT:-$(gateway_setting ssl_certificate)}"
tls_key="${RC_TLS_KEY:-$(gateway_setting ssl_certificate_key)}"
[[ -f "${tls_cert}" && -f "${tls_key}" ]] || {
  echo "gateway certificate or key not found (cert='${tls_cert}' key='${tls_key}'); set RC_TLS_CERT and RC_TLS_KEY" >&2
  exit 1
}
cp -a /etc/nginx/nginx.conf "${gateway_conf}" "${tls_cert}" "${tls_key}" \
  "${backup}/config/"
nginx -T >"${backup}/inventory/nginx.txt" 2>&1
openssl x509 -in "${tls_cert}" -noout \
  -subject -issuer -serial -dates -ext subjectAltName -fingerprint -sha256 \
  >"${backup}/inventory/certificate.txt"
ss -ltnp >"${backup}/inventory/listeners.txt"
ufw status verbose >"${backup}/inventory/ufw.txt" 2>&1 || true
nft list ruleset >"${backup}/inventory/nftables.txt"
systemctl show redroid-cloud-api redroid-cloud-bridge redroid-cloud-controller \
  redroid-cloud-adb nginx postgresql docker -p Id -p ActiveState -p SubState \
  -p Result -p ExecMainStatus >"${backup}/inventory/services.txt"

date -u +%FT%TZ >"${backup}/inventory/backup-finished-at"
find "${backup}" -type d -exec chmod 0700 {} +
find "${backup}" -type f -exec chmod 0600 {} +
find "${backup}" -type f ! -name BACKUPS.sha256 -print0 | sort -z | \
  xargs -0 sha256sum >"${backup}/BACKUPS.sha256"
chmod 0600 "${backup}/BACKUPS.sha256"
(cd "${backup}" && sha256sum -c BACKUPS.sha256 >/dev/null)
printf 'RC_BACKUP_READY %s files=%s\n' "${backup}" "$(wc -l <"${backup}/BACKUPS.sha256")"
