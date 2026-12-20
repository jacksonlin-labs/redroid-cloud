#!/usr/bin/env bash
# One-shot migration of the running host from the old four-namespace layout to
# redroid-cloud. Runs once; afterwards this script is history.
#
#   redroid-platform-api      -> redroid-cloud-api
#   redroid-stf-bridge        -> redroid-cloud-bridge
#   redroid-controller        -> redroid-cloud-controller
#   redroid-proxy-*           -> redroid-cloud-proxy-*
#   redroid-phase6-*          -> redroid-cloud-observability-*
#   /opt|/etc|/var/lib/redroid-* -> /opt|/etc|/var/lib/redroid-cloud
#   redroid_platform          -> redroid_cloud   (database)
#   redroid-platform          -> redroid-cloud-api (role and service account)
#
# Cloud phone instances are DESTROYED. Their data is test-only and recreating
# them under the new Controller is the point; migrating container volumes across
# a path and account rename is not worth the risk for data nobody wants.
#
# Requires a backup taken with scripts/release/backup.sh under the OLD naming —
# that backup is the rollback, and it can only be restored onto the old layout.
#
# Required:
#   RC_BACKUP_DIR   backup directory produced under the old naming
set -euo pipefail

backup="${RC_BACKUP_DIR:?set RC_BACKUP_DIR}"

[[ ${EUID} -eq 0 ]] || { echo "run as root" >&2; exit 1; }
[[ -f "${backup}/BACKUPS.sha256" ]] || { echo "no backup at ${backup}" >&2; exit 1; }
(cd "${backup}" && sha256sum -c BACKUPS.sha256 >/dev/null)

# Idempotence guard: if the new layout already exists this has run before.
if [[ -d /opt/redroid-cloud ]]; then
  echo "/opt/redroid-cloud already exists — migration has already run" >&2
  exit 1
fi

say() { printf '\n== %s\n' "$1"; }

say "1/9 stop services"
systemctl stop \
  redroid-platform-cleanup.timer redroid-platform-cleanup.service \
  redroid-platform-api.service redroid-stf-bridge.service \
  redroid-controller.service redroid-controller-probe-adb.service \
  redroid-controller-quota.service \
  redroid-proxy-router.service redroid-proxy-netfilter.service \
  redroid-phase6-prometheus.service redroid-phase6-grafana.service \
  redroid-phase6-alertmanager.service redroid-phase6-host-exporter.service \
  redroid-phase6-alert-evidence.service 2>/dev/null || true

say "2/9 destroy cloud phone instances"
mapfile -t instances < <(docker ps -aq --filter 'label=io.redroid-controller.managed=true')
if [[ ${#instances[@]} -gt 0 ]]; then
  docker rm -f "${instances[@]}" >/dev/null
  echo "removed ${#instances[@]} instance containers"
fi
# Controller recreates these from its catalog; the data is test-only.
# /srv/redroid-pilot itself is deliberately NOT renamed: it is an XFS mount with
# project quotas, and moving it means fstab, the .mount unit and every project id
# the Controller allocated. It is storage, not a service namespace.
rm -rf /srv/redroid-pilot/instances/* /srv/redroid-pilot/quarantine/* 2>/dev/null || true

say "3/9 rename database and role"
runuser -u postgres -- psql -X -q -v ON_ERROR_STOP=1 <<'SQL'
SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = 'redroid_platform';
ALTER DATABASE redroid_platform RENAME TO redroid_cloud;
-- scram-sha-256 hashes do not embed the role name, so the password survives.
ALTER ROLE "redroid-platform" RENAME TO "redroid-cloud-api";
SQL

say "4/9 rename service accounts"
rename_account() {
  local from="$1" to="$2"
  getent passwd "$from" >/dev/null || return 0
  getent passwd "$to" >/dev/null && return 0
  usermod -l "$to" "$from"
  getent group "$from" >/dev/null && groupmod -n "$to" "$from"
}
rename_account redroid-platform redroid-cloud-api
rename_account redroid-stf-bridge redroid-cloud-bridge
rename_account redroid-controller redroid-cloud-controller
rename_account redroid-proxy redroid-cloud-proxy

say "5/9 move filesystem"
mv /opt/redroid-platform /opt/redroid-cloud
install -d -m 0750 /etc/redroid-cloud /var/lib/redroid-cloud
mv /etc/redroid-platform/platform.env       /etc/redroid-cloud/api.env
mv /etc/redroid-stf-bridge/bridge.env       /etc/redroid-cloud/bridge.env
mv /etc/redroid-controller/controller.env   /etc/redroid-cloud/controller.env
mv /etc/redroid-proxy/redroid-proxy.env     /etc/redroid-cloud/proxy.env
[[ -d /etc/redroid-platform/tls ]] && mv /etc/redroid-platform/tls /etc/redroid-cloud/tls || true
[[ -f /etc/redroid-proxy/config.yaml ]] && mv /etc/redroid-proxy/config.yaml /etc/redroid-cloud/proxy/config.yaml || true
[[ -d /etc/redroid-phase6-observability ]] && mv /etc/redroid-phase6-observability /etc/redroid-cloud/observability || true
mv /var/lib/redroid-stf-bridge  /var/lib/redroid-cloud/bridge
mv /var/lib/redroid-controller  /var/lib/redroid-cloud/controller
mv /var/lib/redroid-proxy       /var/lib/redroid-cloud/proxy
[[ -d /var/lib/redroid-phase6 ]] && mv /var/lib/redroid-phase6 /var/lib/redroid-cloud/observability || true
rmdir /etc/redroid-platform /etc/redroid-stf-bridge /etc/redroid-controller /etc/redroid-proxy 2>/dev/null || true

say "6/9 rewrite env files"
# REDROID_PLATFORM_ is the only prefix that changes; component prefixes stay.
sed -i 's/^REDROID_PLATFORM_/REDROID_CLOUD_/' /etc/redroid-cloud/api.env
sed -i 's#/redroid_platform#/redroid_cloud#g; s#://redroid-platform:#://redroid-cloud-api:#' /etc/redroid-cloud/api.env
sed -i 's#/var/lib/redroid-stf-bridge#/var/lib/redroid-cloud/bridge#g' /etc/redroid-cloud/bridge.env
sed -i 's#/var/lib/redroid-controller#/var/lib/redroid-cloud/controller#g' /etc/redroid-cloud/controller.env
# The Controller re-renders this file on every publish, so its path must move too.
sed -i 's#^REDROID_PROXY_CONFIG_PATH=.*#REDROID_PROXY_CONFIG_PATH=/etc/redroid-cloud/proxy/config.yaml#' /etc/redroid-cloud/controller.env
sed -i 's#/run/redroid-controller/#/run/redroid-cloud-controller/#g' /etc/redroid-cloud/controller.env
chown root:redroid-cloud-controller /etc/redroid-cloud/controller.env
chown root:redroid-cloud-controller /etc/redroid-cloud/proxy/config.yaml 2>/dev/null || true
chown root:redroid-cloud-proxy /etc/redroid-cloud/proxy.env
chown -R root:redroid-cloud-api /etc/redroid-cloud/api.env /etc/redroid-cloud/tls 2>/dev/null || true
chown root:redroid-cloud-bridge /etc/redroid-cloud/bridge.env
chmod 0640 /etc/redroid-cloud/*.env
chown -R redroid-cloud-bridge: /var/lib/redroid-cloud/bridge
chown -R redroid-cloud-controller: /var/lib/redroid-cloud/controller 2>/dev/null || true

say "7/9 rename binaries and install units"
for pair in "redroid-controller:redroid-cloud-controller" \
            "redroid-controller-db:redroid-cloud-controller-db"; do
  from="/usr/local/bin/${pair%%:*}"; to="/usr/local/bin/${pair##*:}"
  [[ -f "$from" && ! -f "$to" ]] && mv "$from" "$to" || true
done
[[ -f /usr/local/libexec/redroid-controller-quota && ! -f /usr/local/libexec/redroid-cloud-controller-quota ]] \
  && mv /usr/local/libexec/redroid-controller-quota /usr/local/libexec/redroid-cloud-controller-quota || true
[[ -f /usr/local/libexec/redroid-proxy-netfilter.sh ]] \
  && mv /usr/local/libexec/redroid-proxy-netfilter.sh /usr/local/libexec/redroid-cloud-proxy-netfilter.sh || true
src="${RC_UNIT_SOURCE:-/tmp/redroid-cloud-units}"
[[ -d "${src}" ]] || { echo "unit source ${src} missing" >&2; exit 1; }
for old in redroid-platform-api redroid-platform-cleanup redroid-stf-bridge \
           redroid-controller redroid-controller-probe-adb redroid-controller-quota \
           redroid-proxy-router redroid-proxy-netfilter \
           redroid-phase6-prometheus redroid-phase6-grafana redroid-phase6-alertmanager \
           redroid-phase6-host-exporter redroid-phase6-alert-evidence; do
  systemctl disable "${old}.service" 2>/dev/null || true
  rm -f "/etc/systemd/system/${old}.service"
done
systemctl disable redroid-platform-cleanup.timer 2>/dev/null || true
rm -f /etc/systemd/system/redroid-platform-cleanup.timer
install -o root -g root -m 0644 "${src}"/*.service "${src}"/*.timer /etc/systemd/system/
if [[ -d /etc/redroid-cloud/observability ]]; then
  install -o root -g root -m 0644 "${src}"/observability/*.mjs /etc/redroid-cloud/observability/
  rm -f /etc/redroid-cloud/observability/phase6-*.mjs
  [[ -f /etc/redroid-cloud/observability/phase6.env ]] \
    && mv /etc/redroid-cloud/observability/phase6.env /etc/redroid-cloud/observability/observability.env || true
  [[ -f /etc/redroid-cloud/observability/phase6-prometheus-rules.yml ]] \
    && mv /etc/redroid-cloud/observability/phase6-prometheus-rules.yml /etc/redroid-cloud/observability/prometheus-rules.yml || true
fi
[[ -f "${src}/nginx.conf" ]] && install -o root -g root -m 0644 "${src}/nginx.conf" /etc/nginx/conf.d/redroid-cloud.conf || true
rm -f /etc/nginx/conf.d/redroid-platform.conf
[[ -f "${src}/proxy-netfilter.sh" ]] && install -o root -g root -m 0755 "${src}/proxy-netfilter.sh" /usr/local/libexec/redroid-cloud-proxy-netfilter.sh || true
systemctl daemon-reload

say "8/9 start services"
# Everything whose env prefix did not change can start on the release already on
# disk. The API cannot: it still reads REDROID_PLATFORM_* until the next release
# is deployed, so it is enabled but left stopped.
systemctl enable --now \
  redroid-cloud-controller.service redroid-cloud-controller-probe-adb.service \
  redroid-cloud-controller-quota.service \
  redroid-cloud-proxy-router.service redroid-cloud-proxy-netfilter.service \
  redroid-cloud-bridge.service redroid-cloud-cleanup.timer
systemctl enable redroid-cloud-api.service
nginx -t && systemctl reload nginx

say "9/9 verify"
curl -fsS http://127.0.0.1:8088/health/ready; echo
systemctl is-active redroid-cloud-controller redroid-cloud-bridge nginx | tr '\n' ' '; echo
echo
echo "RC_MIGRATION_COMPLETE api_stopped_pending_release=true"
echo "next: deploy a release built from the renamed tree, which starts the API:"
echo "  RC_RELEASE_ID=rc-<commit8> RC_PREVIOUS_RELEASE_ID=$(basename "$(readlink -f /opt/redroid-cloud/current)") \\"
echo "  RC_ARTIFACT_SHA256=<sha> RC_BACKUP_DIR=${backup} scripts/release/deploy.sh"
