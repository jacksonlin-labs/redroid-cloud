#!/usr/bin/env bash
# First install of Redroid Cloud on a fresh Ubuntu 24.04 host: INSTALL.md
# steps 2-13 as one script. Every step runs its INSTALL.md check and stops with
# the reason on the first failure. Every step can run again: it skips what is
# already in place, keeps generated secrets, and never rotates a working
# credential.
#
#   sudo scripts/install/first-install.sh [--env FILE] [--from STEP | --only STEP]
#   scripts/install/first-install.sh --list
#
# Input: scripts/install/install.env (see install.env.example). Build outputs
# (INSTALL.md step 1): the release artifact /tmp/rc-<commit8>.tar.gz and the
# three Controller binaries in CONTROLLER_BIN_DIR.
#
# First install only. A host that already runs a release it did not install is
# refused: upgrades go through scripts/release/backup.sh + deploy.sh.
# Secrets live in /root/redroid-cloud-secrets.env and are never printed.
set -Eeuo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SRC="$(cd "${script_dir}/../.." && pwd)"
STATE_DIR=/var/lib/redroid-cloud/first-install
SECRETS=/root/redroid-cloud-secrets.env
ETC=/etc/redroid-cloud
UNITS=/etc/systemd/system
NODE_LINK=/opt/redroid-cloud/runtime/node
NODE_BIN="${NODE_LINK}/bin/node"
CURRENT=/opt/redroid-cloud/current
PILOT=/srv/redroid-pilot
PILOT_IMAGE=/var/lib/redroid-cloud/controller/pilot-xfs.img
MOUNT_UNIT='srv-redroid\x2dpilot.mount'

STEPS=(2 3 4 5 6 7 8 9 10 11 12 13)
declare -A STEP_TITLE=(
  [2]="Host packages, kernel modules and the XFS data volume"
  [3]="System accounts, directories and secrets"
  [4]="Instance network and egress proxy"
  [5]="ADB servers (5038, 5039) and instance-adb-keys"
  [6]="Controller"
  [7]="PostgreSQL"
  [8]="Node.js runtime and the platform release"
  [9]="Platform configuration (api.env, bridge.env, stream-gateway.env)"
  [10]="Database: migrate, sync permissions, administrator, feature flags"
  [11]="Platform services"
  [12]="HTTPS gateway (certificate and nginx)"
  [13]="Optional components (automation worker, vision/OCR)"
)

current_step=preflight
say() { printf '%s\n' "$*"; }
ok() { printf '    ok: %s\n' "$*"; }
note() { printf '    note: %s\n' "$*"; }
die() {
  printf '\nFAILED [step %s]: %s\n' "${current_step}" "$*" >&2
  if [[ "${current_step}" =~ ^[0-9]+$ ]]; then
    printf 'Fix the cause and rerun: %s --from %s\n' "$0" "${current_step}" >&2
  else
    printf 'Fix the cause and rerun: %s\n' "$0" >&2
  fi
  exit 1
}
trap 'die "command failed (line ${LINENO}): ${BASH_COMMAND}"' ERR

usage() {
  cat <<EOF
usage: $0 [--env FILE] [--from STEP | --only STEP]
       $0 --list
EOF
  exit 2
}

env_file="${script_dir}/install.env"
from_step=""
only_step=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --env) env_file="${2:-}"; shift 2 ;;
    --from) from_step="${2:-}"; shift 2 ;;
    --only) only_step="${2:-}"; shift 2 ;;
    --list)
      for s in "${STEPS[@]}"; do printf '%3s  %s\n' "${s}" "${STEP_TITLE[${s}]}"; done
      exit 0
      ;;
    -h | --help) usage ;;
    *) usage ;;
  esac
done
for s in "${from_step}" "${only_step}"; do
  [[ -z "${s}" || -n "${STEP_TITLE[${s}]:-}" ]] || die "unknown step ${s} (see --list)"
done
[[ -z "${from_step}" || -z "${only_step}" ]] || usage
[[ "${env_file}" == /* ]] || env_file="${PWD}/${env_file}"

SELECTED=()
started=0
[[ -n "${from_step}${only_step}" ]] || started=1
for s in "${STEPS[@]}"; do
  [[ "${s}" != "${from_step}" ]] || started=1
  if [[ -n "${only_step}" ]]; then
    [[ "${s}" != "${only_step}" ]] || SELECTED+=("${s}")
  elif ((started == 1)); then
    SELECTED+=("${s}")
  fi
done
will_run() { [[ " ${SELECTED[*]} " == *" $1 "* ]]; }

# ----------------------------------------------------------------------------
# Input

declare -A CONFIG=(
  [HOST]="" [HOST_IP]="" [LAN_CIDR]=""
  [ARTIFACT]="" [ARTIFACT_SHA256]="" [CONTROLLER_BIN_DIR]=/tmp
  [DATA_DEVICE]="" [DATA_IMAGE_SIZE]=64G
  [CAPACITY_CPU_MILLICORES]="" [CAPACITY_MEMORY_BYTES]="" [CAPACITY_DISK_BYTES]=""
  [RESERVE_CPU_MILLICORES]="" [RESERVE_MEMORY_BYTES]="" [RESERVE_DISK_BYTES]=""
  [ENABLE_STREAM]=true [ENABLE_AUTOMATION]=true [ENABLE_VISION]=false
  [ENABLE_ALL_FEATURE_FLAGS]=true
  [NODE_VERSION]=v22.23.2 [DOCKER_API_VERSION]="" [PROXY_NAMESERVERS]=""
  [CONTROLLER_HTTP_PROXY]="" [TLS_CERT]="" [TLS_KEY]="" [OPEN_FIREWALL]=false
)
CAPACITY_KEYS=(CAPACITY_CPU_MILLICORES CAPACITY_MEMORY_BYTES CAPACITY_DISK_BYTES
  RESERVE_CPU_MILLICORES RESERVE_MEMORY_BYTES RESERVE_DISK_BYTES)
declare -A CONFIG_SET=()
declare -A CAPACITY_DEFAULTS=()
LAN_CIDRS=()

load_config() {
  [[ -f "${env_file}" ]] || die "missing ${env_file}: copy ${script_dir}/install.env.example and fill it in"
  local line key value number=0
  while IFS= read -r line || [[ -n "${line}" ]]; do
    number=$((number + 1))
    line="${line%$'\r'}"
    [[ "${line}" =~ ^[[:space:]]*(#|$) ]] && continue
    [[ "${line}" =~ ^([A-Z][A-Z0-9_]*)=(.*)$ ]] || die "${env_file}:${number}: expected KEY=VALUE"
    key="${BASH_REMATCH[1]}"
    value="${BASH_REMATCH[2]}"
    [[ -v "CONFIG[${key}]" ]] || die "${env_file}:${number}: unknown key ${key}"
    if [[ "${value}" =~ ^\"(.*)\"$ || "${value}" =~ ^\'(.*)\'$ ]]; then
      value="${BASH_REMATCH[1]}"
    fi
    CONFIG[${key}]="${value}"
    [[ -z "${value}" ]] || CONFIG_SET[${key}]=1
  done <"${env_file}"
}

bool() {
  case "${CONFIG[$1]}" in
    true) return 0 ;;
    false) return 1 ;;
    *) die "$1 must be true or false (got '${CONFIG[$1]}')" ;;
  esac
}

validate_config() {
  local host="${CONFIG[HOST]}" ip="${CONFIG[HOST_IP]}"
  [[ -n "${host}" ]] || die "HOST is required"
  [[ "${host}" =~ ^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$ ]] || die "HOST must be an IPv4 address or a DNS name (got '${host}')"
  [[ "${host}" != *.example.invalid ]] || die "HOST is still the example value"
  [[ "${ip}" =~ ^([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})$ ]] || die "HOST_IP must be an IPv4 address (got '${ip}')"
  local octet
  for octet in "${BASH_REMATCH[@]:1}"; do ((10#${octet} <= 255)) || die "HOST_IP is not a valid IPv4 address"; done
  [[ -n "${CONFIG[LAN_CIDR]}" ]] || die "LAN_CIDR is required"
  local key
  for key in ENABLE_STREAM ENABLE_AUTOMATION ENABLE_VISION ENABLE_ALL_FEATURE_FLAGS OPEN_FIREWALL; do bool "${key}" || true; done
  for key in "${CAPACITY_KEYS[@]}"; do
    [[ -z "${CONFIG[${key}]}" || "${CONFIG[${key}]}" =~ ^[0-9]+$ ]] || die "${key} must be a whole number"
  done
  [[ "${CONFIG[NODE_VERSION]}" =~ ^v22\.[0-9]+\.[0-9]+$ ]] || die "NODE_VERSION must be a Node 22 release such as v22.23.2"
  [[ -z "${CONFIG[DOCKER_API_VERSION]}" || "${CONFIG[DOCKER_API_VERSION]}" =~ ^1\.[0-9]+$ ]] || die "DOCKER_API_VERSION must look like 1.47"
  [[ "${CONFIG[DATA_IMAGE_SIZE]}" =~ ^[0-9]+[GT]$ ]] || die "DATA_IMAGE_SIZE must look like 64G or 1T"
  [[ -z "${CONFIG[DATA_DEVICE]}" || "${CONFIG[DATA_DEVICE]}" =~ ^/dev/[A-Za-z0-9/_.-]+$ ]] || die "DATA_DEVICE must be a /dev path"
  [[ -z "${CONFIG[CONTROLLER_HTTP_PROXY]}" || "${CONFIG[CONTROLLER_HTTP_PROXY]}" =~ ^https?://[^[:space:]]+$ ]] || die "CONTROLLER_HTTP_PROXY must be an http(s):// URL"
  [[ -z "${CONFIG[PROXY_NAMESERVERS]}" || "${CONFIG[PROXY_NAMESERVERS]}" =~ ^[0-9A-Fa-f.:,]+$ ]] || die "PROXY_NAMESERVERS must be comma separated IP addresses"
  if [[ -n "${CONFIG[TLS_CERT]}${CONFIG[TLS_KEY]}" ]]; then
    [[ -f "${CONFIG[TLS_CERT]}" && -f "${CONFIG[TLS_KEY]}" ]] || die "TLS_CERT and TLS_KEY must both name existing files"
  fi
  # host-dropins.sh validates LAN_CIDR again when it writes; fail early here.
  read -r -a LAN_CIDRS <<<"${CONFIG[LAN_CIDR]//,/ }"
  [[ ${#LAN_CIDRS[@]} -gt 0 ]] || die "LAN_CIDR is required"
  local cidr
  for cidr in "${LAN_CIDRS[@]}"; do
    [[ "${cidr}" =~ ^[0-9A-Fa-f.:]+/[0-9]{1,3}$ ]] || die "invalid CIDR in LAN_CIDR: ${cidr}"
  done
}

# ----------------------------------------------------------------------------
# Helpers

# setkv FILE KEY VALUE: replace or append KEY=VALUE, keeping owner and mode.
# The value reaches awk through the environment, not argv, so secrets do not
# show up in the process list.
setkv() {
  local file="$1" key="$2" temporary
  temporary="$(mktemp "${file}.XXXXXX")"
  SETKV_KEY="${key}" SETKV_VALUE="$3" awk '
    BEGIN { k = ENVIRON["SETKV_KEY"]; v = ENVIRON["SETKV_VALUE"]; done = 0 }
    index($0, k "=") == 1 { if (!done) { print k "=" v; done = 1 } next }
    { print }
    END { if (!done) print k "=" v }
  ' "${file}" >"${temporary}"
  chown --reference="${file}" "${temporary}"
  chmod --reference="${file}" "${temporary}"
  mv -f "${temporary}" "${file}"
}
getkv() { sed -n "s/^$2=//p" "$1" | tail -n 1; }

# install_if_changed SRC DEST MODE: copy only when the content differs.
# Returns 0 when it wrote the file.
install_if_changed() {
  local source="$1" dest="$2" mode="$3"
  if [[ -f "${dest}" ]] && cmp -s "${source}" "${dest}"; then
    return 1
  fi
  install -o root -g root -m "${mode}" "${source}" "${dest}"
  return 0
}

# wait_until SECONDS DESCRIPTION CMD...: retry every 2 s.
wait_until() {
  local seconds="$1" description="$2"
  shift 2
  local deadline=$((SECONDS + seconds))
  while ! "$@" >/dev/null 2>&1; do
    ((SECONDS < deadline)) || die "timed out after ${seconds}s waiting for ${description}"
    sleep 2
  done
}

http_ok() { curl -fsS --max-time 5 "$1" >/dev/null; }

psql_db() { runuser -u postgres -- psql -X -v ON_ERROR_STOP=1 -d redroid_cloud "$@"; }

load_secrets() {
  [[ -f "${SECRETS}" ]] || die "${SECRETS} is missing; run step 3 first"
  set -a
  # shellcheck source=/dev/null
  . "${SECRETS}"
  set +a
}

run_as_api() {
  # shellcheck disable=SC2016 # expanded by the inner bash
  runuser -u redroid-cloud-api -- bash -c \
    'set -a; . /etc/redroid-cloud/api.env; set +a; exec "$0" "$@"' "${NODE_BIN}" "$@"
}

release_id() {
  local base
  base="$(basename "${ARTIFACT_PATH}" .tar.gz)"
  [[ "${base}" =~ ^rc-[a-f0-9]{8}$ ]] || die "artifact ${ARTIFACT_PATH} is not named rc-<commit8>.tar.gz"
  printf '%s\n' "${base}"
}

# ----------------------------------------------------------------------------
# Preflight: runs before any step.

preflight() {
  current_step=preflight
  say "==> Preflight"
  [[ ${EUID} -eq 0 ]] || die "run as root (sudo -i)"
  load_config
  # Service accounts (runuser) cannot enter /root; nothing below is relative.
  cd /
  validate_config
  [[ -f /etc/os-release ]] || die "/etc/os-release is missing"
  local os_id os_version
  # shellcheck source=/dev/null
  os_id="$(. /etc/os-release && printf '%s' "${ID}")"
  # shellcheck source=/dev/null
  os_version="$(. /etc/os-release && printf '%s' "${VERSION_ID}")"
  [[ "${os_id}" == ubuntu && "${os_version}" == 24.04 ]] || die "Ubuntu 24.04 is required (found ${os_id} ${os_version})"
  [[ "$(uname -m)" == x86_64 ]] || die "x86_64 is required (found $(uname -m))"
  command -v systemd-detect-virt >/dev/null && [[ -d /run/systemd/system ]] ||
    die "systemd is not running here; the install needs a full Ubuntu 24.04 host or VM"
  if systemd-detect-virt --container --quiet; then
    die "containers (LXC, Docker) cannot run reDroid; use a full VM or bare metal"
  fi
  for dir in deployment/controller deployment/platform deployment/proxy deployment/redroid; do
    [[ -d "${SRC}/${dir}" ]] || die "${SRC}/${dir} is missing; run this script from a checkout or an unpacked release"
  done

  # Refuse a host this script did not set up: its release came from deploy.sh
  # and its env files hold values nothing here should rewrite.
  if [[ ! -f "${STATE_DIR}/host" ]] && { [[ -e "${ETC}/api.env" ]] || [[ -e "${CURRENT}" ]]; }; then
    die "this host already has a Redroid Cloud installation that first-install.sh did not create; upgrade it with scripts/release/backup.sh and deploy.sh instead"
  fi

  # Only steps 6 and 8 read the build outputs (/tmp is emptied on reboot).
  ARTIFACT_PATH="${CONFIG[ARTIFACT]}"
  if will_run 8 && [[ -z "${ARTIFACT_PATH}" ]]; then
    local candidates=()
    shopt -s nullglob
    candidates=(/tmp/rc-*.tar.gz)
    shopt -u nullglob
    [[ ${#candidates[@]} -eq 1 ]] || die "set ARTIFACT: found ${#candidates[@]} /tmp/rc-*.tar.gz files (need exactly one)"
    ARTIFACT_PATH="${candidates[0]}"
  fi
  if will_run 8; then
    [[ -f "${ARTIFACT_PATH}" ]] || die "artifact ${ARTIFACT_PATH} not found (INSTALL.md step 1)"
    release_id >/dev/null
  fi
  local bin
  if will_run 6; then
    for bin in redroid-controller-linux-amd64 redroid-controller-db-linux-amd64 redroid-controller-quota-linux-amd64; do
      [[ -f "${CONFIG[CONTROLLER_BIN_DIR]}/${bin}" ]] || die "${CONFIG[CONTROLLER_BIN_DIR]}/${bin} not found (make linux-build)"
    done
  fi
  install -d -m 0700 "${STATE_DIR}"
  [[ -f "${STATE_DIR}/host" ]] || date -u +%FT%TZ >"${STATE_DIR}/host"
  ok "Ubuntu ${os_version} x86_64; HOST=${CONFIG[HOST]} HOST_IP=${CONFIG[HOST_IP]} LAN_CIDR=${LAN_CIDRS[*]}"
  ok "steps ${SELECTED[*]}; sources ${SRC}${ARTIFACT_PATH:+; artifact ${ARTIFACT_PATH}}"
}

# ----------------------------------------------------------------------------
# Step 2

step_2() {
  local packages=(docker.io adb xfsprogs postgresql-16 nginx openssl curl jq gettext-base
    iptables nftables file xz-utils ca-certificates)
  local missing=() package
  for package in "${packages[@]}"; do
    [[ "$(dpkg-query -W -f='${Status}' "${package}" 2>/dev/null || true)" == "install ok installed" ]] || missing+=("${package}")
  done
  if [[ ${#missing[@]} -gt 0 ]]; then
    say "    installing: ${missing[*]}"
    apt-get update
    DEBIAN_FRONTEND=noninteractive apt-get install -y "${missing[@]}"
  fi
  ok "packages installed"
  systemctl enable --now docker >/dev/null

  # binder: built in (custom kernel), or the binder_linux module of the stock
  # kernel, which lives in linux-modules-extra.
  if ! grep -qw binder /proc/filesystems; then
    if ! modinfo binder_linux >/dev/null 2>&1; then
      DEBIAN_FRONTEND=noninteractive apt-get install -y "linux-modules-extra-$(uname -r)"
    fi
    modinfo binder_linux >/dev/null 2>&1 || die "kernel $(uname -r) has no binder (see INSTALL.md: Android version and kernel)"
  fi
  if modinfo binder_linux >/dev/null 2>&1; then
    install -m 0644 "${SRC}/deployment/redroid/redroid-modprobe.conf" /etc/modprobe.d/redroid.conf
    install -m 0644 "${SRC}/deployment/redroid/redroid-modules-load.conf" /etc/modules-load.d/redroid.conf
    grep -qw binder /proc/filesystems || modprobe binder_linux devices=binder,hwbinder,vndbinder
  fi
  install -m 0644 "${SRC}/deployment/redroid/redroid-sysctl.conf" /etc/sysctl.d/91-redroid-limits.conf
  install -m 0644 "${SRC}/deployment/controller/redroid-cloud-controller-xfs.conf" /etc/modules-load.d/redroid-cloud-xfs.conf
  sysctl --system >/dev/null
  modprobe xfs
  install -m 0755 "${SRC}/deployment/redroid/kernel/redroid-scheduler-compat" /usr/local/sbin/redroid-scheduler-compat
  install -m 0644 "${SRC}/deployment/redroid/kernel/redroid-scheduler-compat.service" "${UNITS}/"
  systemctl daemon-reload
  systemctl enable --now redroid-scheduler-compat.service >/dev/null

  grep -qw binder /proc/filesystems || die "binder is not in /proc/filesystems"
  systemctl is-active --quiet docker || die "docker is not active"
  systemctl is-active --quiet redroid-scheduler-compat || die "redroid-scheduler-compat is not active (journalctl -u redroid-scheduler-compat)"
  grep -q '^xfs ' /proc/modules || grep -qw xfs /proc/filesystems || die "xfs is not loaded"
  ok "binder, docker, redroid-scheduler-compat, xfs"

  local api
  api="$(docker version --format '{{.Server.APIVersion}}')"
  ok "Docker Engine API ${api}"
  if [[ "$(docker info --format '{{.DriverStatus}}' 2>/dev/null || true)" != *io.containerd.snapshotter* ]]; then
    note "Docker does not use the containerd image store: images built in the console get no digest and cannot join the image catalog (INSTALL.md 2.1)"
  fi

  # 2.3 data volume
  local mount_source
  install -d -m 0755 /var/lib/redroid-cloud/controller
  if [[ -n "${CONFIG[DATA_DEVICE]}" ]]; then
    local device="${CONFIG[DATA_DEVICE]}" fstype
    [[ -b "${device}" ]] || die "DATA_DEVICE ${device} is not a block device"
    fstype="$(blkid -o value -s TYPE "${device}" || true)"
    if [[ -n "$(blkid -o value -s PTTYPE "${device}" || true)" ]]; then
      die "DATA_DEVICE ${device} has a partition table; name the partition (e.g. ${device}1) or wipe it yourself"
    fi
    if [[ -z "${fstype}" ]]; then
      findmnt -rn -S "${device}" >/dev/null && die "${device} is mounted"
      say "    formatting ${device} as XFS"
      mkfs.xfs "${device}" >/dev/null
    elif [[ "${fstype}" != xfs ]]; then
      die "DATA_DEVICE ${device} already holds a ${fstype} filesystem; refusing to format it"
    fi
    mount_source="${device}"
    sed -e "s|^What=.*|What=${device}|" -e 's|^Options=loop,|Options=|' \
      "${SRC}/deployment/controller/${MOUNT_UNIT}" >"${STATE_DIR}/${MOUNT_UNIT}"
  else
    if [[ ! -f "${PILOT_IMAGE}" ]]; then
      truncate -s "${CONFIG[DATA_IMAGE_SIZE]}" "${PILOT_IMAGE}"
      mkfs.xfs -q "${PILOT_IMAGE}"
      ok "created ${CONFIG[DATA_IMAGE_SIZE]} sparse XFS image ${PILOT_IMAGE}"
    fi
    mount_source="${PILOT_IMAGE}"
    cp "${SRC}/deployment/controller/${MOUNT_UNIT}" "${STATE_DIR}/${MOUNT_UNIT}"
  fi
  if install_if_changed "${STATE_DIR}/${MOUNT_UNIT}" "${UNITS}/${MOUNT_UNIT}" 0644; then
    systemctl daemon-reload
  fi
  systemctl enable --now "${MOUNT_UNIT}" >/dev/null
  local options fstype_mounted
  read -r fstype_mounted options < <(findmnt -n -o FSTYPE,OPTIONS --mountpoint "${PILOT}") || die "${PILOT} is not mounted (systemctl status '${MOUNT_UNIT}')"
  [[ "${fstype_mounted}" == xfs ]] || die "${PILOT} is ${fstype_mounted}, not xfs"
  [[ "${options}" == *prjquota* ]] || die "${PILOT} is mounted without prjquota (${options})"
  local state
  state="$(xfs_quota -x -c 'state -p' "${PILOT}")"
  grep -q 'Accounting: ON' <<<"${state}" || die "XFS project quota accounting is off on ${PILOT}"
  grep -q 'Enforcement: ON' <<<"${state}" || die "XFS project quota enforcement is off on ${PILOT}"
  ok "${PILOT}: xfs with prjquota from ${mount_source}, accounting and enforcement ON"
}

# ----------------------------------------------------------------------------
# Step 3

step_3() {
  local account
  for account in redroid-cloud-controller redroid-cloud-api redroid-cloud-bridge redroid-cloud-stream; do
    id "${account}" >/dev/null 2>&1 || useradd --system --user-group --home-dir /nonexistent --shell /usr/sbin/nologin "${account}"
  done
  id redroid-cloud-adb >/dev/null 2>&1 || useradd --system --user-group --home-dir /var/lib/redroid-cloud/adb \
    --create-home --shell /usr/sbin/nologin redroid-cloud-adb
  usermod -d /var/lib/redroid-cloud/controller redroid-cloud-controller
  usermod -aG docker redroid-cloud-controller

  install -d -m 0755 "${ETC}" /opt/redroid-cloud/releases /opt/redroid-cloud/runtime
  install -d -m 0750 -o redroid-cloud-controller -g redroid-cloud-controller \
    /var/lib/redroid-cloud/controller "${PILOT}/instances" "${PILOT}/quarantine"
  install -d -m 0700 -o redroid-cloud-api -g redroid-cloud-api \
    /var/lib/redroid-cloud/automation-artifacts /var/lib/redroid-cloud/mobile-diagnostics
  install -d -m 0700 -o redroid-cloud-bridge -g redroid-cloud-bridge /var/lib/redroid-cloud/bridge/transfers
  install -d -m 0755 /var/lib/redroid-cloud/mobile-releases
  install -d -m 0750 -o redroid-cloud-adb -g redroid-cloud-adb /var/lib/redroid-cloud/adb

  if [[ ! -f "${SECRETS}" ]]; then
    (
      umask 077
      {
        for name in CONTROLLER_API_TOKEN CONTROLLER_SIGNING_KEY BRIDGE_SERVICE_KEY BRIDGE_STREAM_KEY AGENT_CREDENTIAL_KEY; do
          printf '%s=%s\n' "${name}" "$(openssl rand -hex 32)"
        done
      } >"${SECRETS}.tmp"
      mv -f "${SECRETS}.tmp" "${SECRETS}"
    )
    ok "generated ${SECRETS} (back it up; it is not printed)"
  fi
  load_secrets
  local name
  for name in CONTROLLER_API_TOKEN CONTROLLER_SIGNING_KEY BRIDGE_SERVICE_KEY BRIDGE_STREAM_KEY AGENT_CREDENTIAL_KEY; do
    [[ "${!name:-}" =~ ^[0-9a-f]{64}$ ]] || die "${SECRETS} has no valid ${name}"
  done

  [[ "$(stat -c '%a %U' "${SECRETS}")" == "600 root" ]] || die "${SECRETS} must be mode 600 owned by root"
  [[ " $(id -nG redroid-cloud-controller) " == *" docker "* ]] || die "redroid-cloud-controller is not in the docker group"
  ok "accounts, directories, secrets"
}

# ----------------------------------------------------------------------------
# Step 4

step_4() {
  bash "${SRC}/deployment/proxy/install-proxy-router.sh" >"${STATE_DIR}/proxy-install.log" 2>&1 || {
    tail -n 30 "${STATE_DIR}/proxy-install.log" >&2
    die "install-proxy-router.sh failed (full log: ${STATE_DIR}/proxy-install.log)"
  }
  local subnet
  subnet="$(docker network inspect redroid-net --format '{{(index .IPAM.Config 0).Subnet}}')"
  [[ "${subnet}" == 172.20.0.0/16 ]] || die "redroid-net subnet is ${subnet}, expected 172.20.0.0/16"
  systemctl is-active --quiet redroid-cloud-proxy-router || die "redroid-cloud-proxy-router is not active (journalctl -u redroid-cloud-proxy-router)"
  /usr/local/libexec/redroid-cloud-proxy-netfilter.sh status >/dev/null || die "proxy netfilter rules are not in place"
  [[ "$(stat -c '%U' "${ETC}/proxy")" == redroid-cloud-controller ]] || die "${ETC}/proxy must be owned by redroid-cloud-controller (run step 3 before step 4)"
  ok "redroid-net 172.20.0.0/16, proxy router active, netfilter rules present"
}

# ----------------------------------------------------------------------------
# Step 5

step_5() {
  local changed=0
  install_if_changed "${SRC}/deployment/platform/redroid-cloud-adb.service" "${UNITS}/redroid-cloud-adb.service" 0644 && changed=1
  install_if_changed "${SRC}/deployment/controller/redroid-cloud-controller-probe-adb.service" \
    "${UNITS}/redroid-cloud-controller-probe-adb.service" 0644 && changed=1
  ADB_USER=redroid-cloud-adb ADB_HOME=/var/lib/redroid-cloud/adb LAN_CIDR="${CONFIG[LAN_CIDR]}" \
    bash "${script_dir}/host-dropins.sh" | sed 's/^/    /'
  ((changed == 0)) || systemctl daemon-reload
  systemctl enable --now redroid-cloud-adb redroid-cloud-controller-probe-adb >/dev/null

  local key5038=/var/lib/redroid-cloud/adb/.android/adbkey.pub
  local key5039=/var/lib/redroid-cloud/controller/.android/adbkey.pub
  wait_until 30 "the 5038 adb server" adb -P 5038 devices
  wait_until 30 "the 5039 adb server" adb -P 5039 devices
  wait_until 20 "${key5038}" test -s "${key5038}"
  wait_until 20 "${key5039}" test -s "${key5039}"

  # Release-keys images accept only registered keys: write them before any
  # instance exists.
  local keys="${ETC}/instance-adb-keys" temporary
  temporary="$(mktemp "${keys}.XXXXXX")"
  cat "${key5038}" "${key5039}" >"${temporary}"
  chown root:redroid-cloud-controller "${temporary}"
  chmod 0640 "${temporary}"
  if [[ -f "${keys}" ]] && cmp -s "${temporary}" "${keys}"; then
    rm -f "${temporary}"
  else
    mv -f "${temporary}" "${keys}"
    # The Controller reads the file at start; instances created since then
    # would otherwise keep the old list.
    if systemctl is-active --quiet redroid-cloud-controller; then
      systemctl restart redroid-cloud-controller
    fi
  fi
  [[ "$(wc -l <"${keys}")" -eq 2 ]] || die "${keys} must hold exactly two keys"
  ok "adb -P 5038 and -P 5039 respond; ${keys} holds both public keys"
}

# ----------------------------------------------------------------------------
# Step 6

capacity_defaults() {
  local cores memory disk
  cores="$(nproc)"
  memory="$(awk '/^MemTotal:/ { print $2 * 1024 }' /proc/meminfo)"
  disk="$(df -B1 --output=size "${PILOT}" | tail -n 1 | tr -d ' ')"
  CAPACITY_DEFAULTS=(
    [CAPACITY_CPU_MILLICORES]=$((cores * 1000))
    [RESERVE_CPU_MILLICORES]=$((cores >= 8 ? 2000 : 1000))
    [CAPACITY_MEMORY_BYTES]="${memory}"
    [RESERVE_MEMORY_BYTES]=$((memory >= 17179869184 ? 4294967296 : 2147483648))
    [CAPACITY_DISK_BYTES]="${disk}"
    [RESERVE_DISK_BYTES]=$((disk >= 42949672960 ? 4294967296 : disk / 10))
  )
}

step_6() {
  load_secrets
  local dir="${CONFIG[CONTROLLER_BIN_DIR]}" changed_binary=0
  install -d -m 0755 /usr/local/libexec
  local pair source dest
  for pair in redroid-controller-linux-amd64:/usr/local/bin/redroid-cloud-controller \
    redroid-controller-db-linux-amd64:/usr/local/bin/redroid-cloud-controller-db \
    redroid-controller-quota-linux-amd64:/usr/local/libexec/redroid-cloud-controller-quota; do
    source="${dir}/${pair%%:*}"
    dest="${pair#*:}"
    [[ "$(file -b "${source}")" == *"ELF 64-bit"*x86-64* ]] || die "${source} is not a linux/amd64 binary"
    if [[ -f "${dest}" ]] && ! cmp -s "${source}" "${dest}"; then
      if systemctl is-active --quiet redroid-cloud-controller; then
        note "${dest} differs from ${source}; a running Controller is upgraded with scripts/release/deploy-controller.sh, not here. Keeping the installed binary."
        continue
      fi
    fi
    install_if_changed "${source}" "${dest}" 0555 && changed_binary=1
  done
  ((changed_binary == 0)) || ok "Controller binaries installed"

  local quota="${ETC}/quota-helper.env"
  [[ -f "${quota}" ]] || install -m 0640 -o root -g redroid-cloud-controller \
    "${SRC}/deployment/controller/quota-helper.env.example" "${quota}"

  local env="${ETC}/controller.env" fresh=0
  if [[ ! -f "${env}" ]]; then
    install -m 0600 -o root -g root "${SRC}/deployment/controller/controller-mutation-pilot.env.example" "${env}"
    fresh=1
  fi
  local proxy_secret
  proxy_secret="$(getkv "${ETC}/proxy.env" REDROID_PROXY_SECRET)"
  [[ -n "${proxy_secret}" ]] || die "${ETC}/proxy.env has no REDROID_PROXY_SECRET (step 4)"
  setkv "${env}" REDROID_CONTROLLER_API_TOKEN "${CONTROLLER_API_TOKEN}"
  setkv "${env}" REDROID_CONTROLLER_PLATFORM_SIGNING_KEY "${CONTROLLER_SIGNING_KEY}"
  setkv "${env}" REDROID_PROXY_SECRET "${proxy_secret}"
  setkv "${env}" REDROID_PROXY_CONFIG_PATH "${ETC}/proxy/config.yaml"
  setkv "${env}" REDROID_CONTROLLER_PUBLICATION_ENABLED true
  setkv "${env}" REDROID_CONTROLLER_INSTANCE_ADB_KEYS_FILE "${ETC}/instance-adb-keys"
  [[ -z "${CONFIG[PROXY_NAMESERVERS]}" ]] || setkv "${env}" REDROID_PROXY_NAMESERVERS "${CONFIG[PROXY_NAMESERVERS]}"

  # Docker older than Engine 29 rejects API 1.53 requests.
  local api="${CONFIG[DOCKER_API_VERSION]}"
  if [[ -z "${api}" ]]; then
    api="$(docker version --format '{{.Server.APIVersion}}')"
    if [[ "$(printf '%s\n1.53\n' "${api}" | sort -V | tail -n 1)" == "${api}" ]]; then
      api=1.53
    fi
  fi
  setkv "${env}" REDROID_CONTROLLER_DOCKER_API_VERSION "${api}"

  # The quota helper and the Controller must agree on the project id range.
  setkv "${quota}" REDROID_QUOTA_HELPER_PROJECT_ID_MIN "$(getkv "${env}" REDROID_CONTROLLER_PROJECT_ID_MIN)"
  setkv "${quota}" REDROID_QUOTA_HELPER_PROJECT_ID_MAX "$(getkv "${env}" REDROID_CONTROLLER_PROJECT_ID_MAX)"

  capacity_defaults
  local key value
  for key in "${CAPACITY_KEYS[@]}"; do
    if [[ -n "${CONFIG_SET[${key}]:-}" ]]; then
      value="${CONFIG[${key}]}"
    elif ((fresh == 1)); then
      value="${CAPACITY_DEFAULTS[${key}]}"
    else
      continue
    fi
    setkv "${env}" "REDROID_CONTROLLER_${key}" "${value}"
  done
  ok "capacity: $(getkv "${env}" REDROID_CONTROLLER_CAPACITY_CPU_MILLICORES) mCPU, $(($(getkv "${env}" REDROID_CONTROLLER_CAPACITY_MEMORY_BYTES) / 1048576)) MiB, $(($(getkv "${env}" REDROID_CONTROLLER_CAPACITY_DISK_BYTES) / 1048576)) MiB disk (reserves kept for the host)"

  if grep -nE '=<|=change-me$|example\.invalid' "${env}" "${quota}" | sed -E 's/=.*/=…/'; then
    die "placeholder values left in the Controller configuration (lines above)"
  fi
  if grep -nE '^[A-Z_]+=[^#]*[[:space:]]#' "${env}" | sed -E 's/=.*/=…/'; then
    die "controller.env has trailing comments after values; systemd keeps them as part of the value"
  fi

  local changed_units=0 unit
  for unit in redroid-cloud-controller.service redroid-cloud-controller-quota.service; do
    install_if_changed "${SRC}/deployment/controller/${unit}" "${UNITS}/${unit}" 0644 && changed_units=1
  done
  install -d -m 0755 "${UNITS}/redroid-cloud-controller.service.d"
  for unit in 10-mutation-pilot.conf 30-proxy-router.conf; do
    install_if_changed "${SRC}/deployment/controller/${unit}" "${UNITS}/redroid-cloud-controller.service.d/${unit}" 0644 && changed_units=1
  done
  local proxy_dropin="${UNITS}/redroid-cloud-controller.service.d/20-registry-proxy.conf"
  if [[ -n "${CONFIG[CONTROLLER_HTTP_PROXY]}" ]]; then
    printf '[Service]\nEnvironment="HTTP_PROXY=%s"\nEnvironment="HTTPS_PROXY=%s"\nEnvironment="NO_PROXY=localhost,127.0.0.1,::1,%s,10.0.0.0/8,172.16.0.0/12"\n' \
      "${CONFIG[CONTROLLER_HTTP_PROXY]}" "${CONFIG[CONTROLLER_HTTP_PROXY]}" "$(IFS=,; printf '%s' "${LAN_CIDRS[*]}")" \
      >"${STATE_DIR}/20-registry-proxy.conf"
    install_if_changed "${STATE_DIR}/20-registry-proxy.conf" "${proxy_dropin}" 0644 && changed_units=1
  elif [[ -f "${proxy_dropin}" ]]; then
    rm -f "${proxy_dropin}"
    changed_units=1
  fi
  ((changed_units == 0)) || systemctl daemon-reload
  systemctl enable --now redroid-cloud-controller-quota >/dev/null
  if ((changed_units == 1)) && systemctl is-active --quiet redroid-cloud-controller; then
    systemctl restart redroid-cloud-controller
  fi
  systemctl enable --now redroid-cloud-controller >/dev/null

  wait_until 60 "Controller /health/live" http_ok http://127.0.0.1:8088/health/live
  if ! wait_until_quiet 120 http_ok http://127.0.0.1:8088/health/ready; then
    journalctl -u redroid-cloud-controller -n 30 --no-pager >&2 || true
    die "Controller is not ready after 120s (log above; XFS preflight failures point back at step 2.3)"
  fi
  ok "Controller live and ready on 127.0.0.1:8088"
}

# Like wait_until, but returns 1 instead of stopping.
wait_until_quiet() {
  local seconds="$1"
  shift
  local deadline=$((SECONDS + seconds))
  while ! "$@" >/dev/null 2>&1; do
    ((SECONDS < deadline)) || return 1
    sleep 2
  done
}

# ----------------------------------------------------------------------------
# Step 7

step_7() {
  systemctl enable --now postgresql >/dev/null
  wait_until 30 "PostgreSQL" runuser -u postgres -- psql -X -tAc 'SELECT 1'
  if [[ -z "$(runuser -u postgres -- psql -X -tAc "SELECT 1 FROM pg_roles WHERE rolname = 'redroid-cloud-api'")" ]]; then
    runuser -u postgres -- psql -X -v ON_ERROR_STOP=1 -c 'CREATE ROLE "redroid-cloud-api" LOGIN' >/dev/null
  fi
  if [[ -z "$(runuser -u postgres -- psql -X -tAc "SELECT 1 FROM pg_database WHERE datname = 'redroid_cloud'")" ]]; then
    runuser -u postgres -- psql -X -v ON_ERROR_STOP=1 -c 'CREATE DATABASE redroid_cloud OWNER "redroid-cloud-api"' >/dev/null
  fi
  psql_db -c 'CREATE EXTENSION IF NOT EXISTS pgcrypto' >/dev/null
  [[ -n "$(runuser -u postgres -- psql -X -tAc "SELECT 1 FROM pg_database WHERE datname = 'redroid_cloud'")" ]] || die "database redroid_cloud is missing"
  ok "role redroid-cloud-api, database redroid_cloud, pgcrypto"
}

# ----------------------------------------------------------------------------
# Step 8

step_8() {
  local version="${CONFIG[NODE_VERSION]}"
  local dist="node-${version}-linux-x64"
  local runtime=/opt/redroid-cloud/runtime
  if [[ ! -x "${runtime}/${dist}/bin/node" ]]; then
    local temporary
    temporary="$(mktemp -d)"
    curl -fsSL -o "${temporary}/${dist}.tar.xz" "https://nodejs.org/dist/${version}/${dist}.tar.xz"
    curl -fsSL -o "${temporary}/SHASUMS256.txt" "https://nodejs.org/dist/${version}/SHASUMS256.txt"
    (cd "${temporary}" && grep " ${dist}.tar.xz\$" SHASUMS256.txt | sha256sum -c - >/dev/null) ||
      die "Node.js ${version} download does not match SHASUMS256.txt"
    tar -xJf "${temporary}/${dist}.tar.xz" -C "${runtime}"
    chown -R root:root "${runtime}/${dist}"
    rm -rf "${temporary}"
  fi
  ln -sfn "${dist}" "${NODE_LINK}"
  [[ "$("${NODE_BIN}" --version)" == "${version}" ]] || die "${NODE_BIN} is not ${version}"
  ok "Node.js ${version}"

  local actual
  actual="$(sha256sum "${ARTIFACT_PATH}" | cut -d' ' -f1)"
  if [[ -n "${CONFIG[ARTIFACT_SHA256]}" && "${actual}" != "${CONFIG[ARTIFACT_SHA256]}" ]]; then
    die "${ARTIFACT_PATH} SHA-256 is ${actual}, expected ${CONFIG[ARTIFACT_SHA256]}"
  fi
  ok "artifact sha256 ${actual}"

  local id release marker
  id="$(release_id)"
  release="/opt/redroid-cloud/releases/${id}"
  marker="${STATE_DIR}/release-${id}.ok"
  if [[ -e "${CURRENT}" && "$(readlink -f "${CURRENT}")" != "${release}" ]]; then
    die "${CURRENT} points at $(readlink -f "${CURRENT}"), not ${release}; installing another release is an upgrade (scripts/release/deploy.sh)"
  fi
  if [[ ! -f "${marker}" ]]; then
    # A directory without the marker is a half-finished earlier attempt.
    rm -rf "${release}"
    install -d -m 0755 "${release}"
    tar -xzf "${ARTIFACT_PATH}" -C "${release}"
    ln -s ../platform-api/node_modules "${release}/apps/redroid-bridge/node_modules"
    (
      cd "${release}"
      export PATH="${NODE_LINK}/bin:${PATH}" COREPACK_ENABLE_STRICT=0 CI=true
      corepack pnpm install --prod --frozen-lockfile --filter '@redroid/platform-api...'
    ) >"${STATE_DIR}/pnpm-install.log" 2>&1 || {
      tail -n 30 "${STATE_DIR}/pnpm-install.log" >&2
      die "pnpm install failed (full log: ${STATE_DIR}/pnpm-install.log)"
    }
    chmod -R a+rX,u-w,g-w,o-w "${release}"
    # shellcheck disable=SC2016 # expanded by the inner bash
    runuser -u redroid-cloud-api -- bash -c 'cd "$1" && "$2" scripts/release/verify-runtime-deps.mjs' \
      _ "${release}" "${NODE_BIN}" >"${STATE_DIR}/verify-runtime-deps.log" 2>&1 || {
      tail -n 30 "${STATE_DIR}/verify-runtime-deps.log" >&2
      die "verify-runtime-deps.mjs failed (full log: ${STATE_DIR}/verify-runtime-deps.log)"
    }
    date -u +%FT%TZ >"${marker}"
  fi
  ln -sfn "${release}" /opt/redroid-cloud/current.next
  mv -Tf /opt/redroid-cloud/current.next "${CURRENT}"

  if [[ -d "${release}/mobile-releases" ]]; then
    install -m 0644 "${release}/mobile-releases/"* /var/lib/redroid-cloud/mobile-releases/
    ok "Android app package copied to /var/lib/redroid-cloud/mobile-releases"
  fi

  [[ "$(readlink -f "${CURRENT}")" == "${release}" ]] || die "${CURRENT} does not point at ${release}"
  [[ -f "${CURRENT}/apps/web/dist/web/index.html" ]] || die "the release has no apps/web/dist/web/index.html"
  [[ -f "${CURRENT}/apps/platform-api/dist/server.js" ]] || die "the release has no apps/platform-api/dist/server.js"
  ok "release ${id} installed; ${CURRENT} -> ${release}; runtime dependencies resolve"
}

# ----------------------------------------------------------------------------
# Step 9

database_url_works() {
  local url password
  url="$(getkv "${ETC}/api.env" DATABASE_URL)"
  [[ "${url}" == postgresql://redroid-cloud-api:*@127.0.0.1:5432/redroid_cloud ]] || return 1
  password="${url#postgresql://redroid-cloud-api:}"
  password="${password%@127.0.0.1:5432/redroid_cloud}"
  PGPASSWORD="${password}" psql -X -h 127.0.0.1 -U redroid-cloud-api -d redroid_cloud -tAc 'SELECT 1' >/dev/null 2>&1
}

step_9() {
  load_secrets
  local host="${CONFIG[HOST]}" env

  env="${ETC}/api.env"
  [[ -f "${env}" ]] || install -m 0640 -o root -g redroid-cloud-api "${SRC}/deployment/platform/api.env.example" "${env}"
  setkv "${env}" REDROID_CLOUD_ALLOWED_ORIGINS "https://${host}"
  setkv "${env}" REDROID_CLOUD_ALLOWED_HOSTS "${host}"
  setkv "${env}" REDROID_CLOUD_PUBLIC_BASE_URL "https://${host}"
  setkv "${env}" REDROID_CLOUD_CONTROLLER_READ_ENABLED true
  setkv "${env}" REDROID_CLOUD_CONTROLLER_WRITE_ENABLED true
  setkv "${env}" REDROID_CLOUD_CONTROLLER_URL http://127.0.0.1:8088
  setkv "${env}" REDROID_CLOUD_CONTROLLER_TOKEN "${CONTROLLER_API_TOKEN}"
  setkv "${env}" REDROID_CLOUD_CONTROLLER_SIGNING_KEY "${CONTROLLER_SIGNING_KEY}"
  setkv "${env}" REDROID_CLOUD_PHASE3_ENABLED true
  setkv "${env}" REDROID_CLOUD_BRIDGE_URL http://127.0.0.1:3100
  setkv "${env}" REDROID_CLOUD_BRIDGE_KEY "${BRIDGE_SERVICE_KEY}"
  setkv "${env}" REDROID_CLOUD_AGENT_CREDENTIAL_KEY "${AGENT_CREDENTIAL_KEY}"
  setkv "${env}" REDROID_CLOUD_IN_PROCESS_CLEANUP_ENABLED false
  setkv "${env}" RC_TLS_ANCHOR_PATH "${ETC}/tls/${host}.crt"
  setkv "${env}" RC_TLS_SERVER_CERT_PATH "${ETC}/tls/${host}.crt"
  setkv "${env}" RC_MOBILE_RELEASES_DIR /var/lib/redroid-cloud/mobile-releases
  if ! database_url_works; then
    sh "${SRC}/deployment/platform/configure-postgres-credential.sh" >/dev/null
    database_url_works || die "the generated DATABASE_URL does not connect to redroid_cloud"
    ok "database credential generated"
  fi

  env="${ETC}/bridge.env"
  [[ -f "${env}" ]] || install -m 0640 -o root -g redroid-cloud-bridge "${SRC}/deployment/platform/bridge.env.example" "${env}"
  setkv "${env}" REDROID_BRIDGE_SERVICE_KEY "${BRIDGE_SERVICE_KEY}"
  setkv "${env}" REDROID_BRIDGE_PHASE4_ENABLED true
  setkv "${env}" REDROID_BRIDGE_PLATFORM_URL http://127.0.0.1:3000
  setkv "${env}" REDROID_BRIDGE_ALLOWED_ORIGINS "https://${host}"
  setkv "${env}" REDROID_BRIDGE_ALLOWED_HOSTS "${host}"
  setkv "${env}" REDROID_BRIDGE_REMOTE_ADB_PUBLIC_HOST "${host}"
  local files=("${ETC}/api.env" "${ETC}/bridge.env")
  if bool ENABLE_STREAM; then
    setkv "${env}" REDROID_BRIDGE_STREAM_ENABLED true
    setkv "${env}" REDROID_BRIDGE_STREAM_KEY "${BRIDGE_STREAM_KEY}"
    env="${ETC}/stream-gateway.env"
    [[ -f "${env}" ]] || install -m 0640 -o root -g redroid-cloud-stream "${SRC}/deployment/platform/stream-gateway.env.example" "${env}"
    setkv "${env}" STREAM_GATEWAY_PUBLIC_IP "${CONFIG[HOST_IP]}"
    setkv "${env}" STREAM_GATEWAY_BRIDGE_STREAM_KEY "${BRIDGE_STREAM_KEY}"
    files+=("${env}")
  else
    setkv "${env}" REDROID_BRIDGE_STREAM_ENABLED false
  fi

  [[ "$(grep -c '^DATABASE_URL=postgresql://redroid-cloud-api:' "${ETC}/api.env")" -eq 1 ]] || die "api.env must have exactly one DATABASE_URL for redroid-cloud-api"
  if grep -nE 'example\.invalid|change-me|REPLACE_VIA_SECRET_CHANNEL|=<' "${files[@]}" | sed -E 's/=.*/=…/'; then
    die "placeholder values left in the platform configuration (keys above)"
  fi
  ok "api.env, bridge.env$(bool ENABLE_STREAM && printf ', stream-gateway.env') written; no placeholders left"
}

# ----------------------------------------------------------------------------
# Step 10

step_10() {
  [[ -f "${ETC}/api.env" ]] || die "${ETC}/api.env is missing; run step 9 first"
  run_as_api "${CURRENT}/apps/platform-api/dist/db/migrate.js" >"${STATE_DIR}/migrate.log" 2>&1 || {
    tail -n 30 "${STATE_DIR}/migrate.log" >&2
    die "migrations failed (full log: ${STATE_DIR}/migrate.log)"
  }
  ok "migrations applied"
  run_as_api "${CURRENT}/apps/platform-api/dist/db/sync-permissions.js" >"${STATE_DIR}/permissions.json" 2>&1 || {
    tail -n 30 "${STATE_DIR}/permissions.json" >&2
    die "sync-permissions failed (output: ${STATE_DIR}/permissions.json)"
  }
  ok "permissions synchronised"

  local users
  users="$(psql_db -tAc 'SELECT count(*) FROM users')"
  if [[ "${users}" == 0 ]]; then
    [[ ! -e /root/redroid-cloud-initial-admin.txt ]] || die "/root/redroid-cloud-initial-admin.txt exists but the database has no user; move the file away and rerun"
    sh "${SRC}/deployment/platform/seed-bootstrap-admin.sh" | sed 's/^/    /'
  else
    ok "users already exist; administrator not seeded again"
  fi

  # A fresh database has every flag off (DECISIONS.md); turned on once here so a
  # flag an administrator turns off later stays off when this step reruns.
  if bool ENABLE_ALL_FEATURE_FLAGS && [[ ! -f "${STATE_DIR}/feature-flags.done" ]]; then
    local enabled
    enabled="$(psql_db -tAc "WITH changed AS (UPDATE feature_flags SET enabled = true, updated_at = now() WHERE scope = 'global' AND NOT enabled RETURNING key) SELECT count(*) FROM changed")"
    date -u +%FT%TZ >"${STATE_DIR}/feature-flags.done"
    ok "enabled ${enabled} global feature flags"
  fi

  if bool ENABLE_ALL_FEATURE_FLAGS; then
    local disabled
    disabled="$(psql_db -tAc "SELECT string_agg(key, ' ') FROM feature_flags WHERE scope = 'global' AND NOT enabled")"
    [[ -z "${disabled}" || -f "${STATE_DIR}/feature-flags.done" ]] || die "feature flags still off: ${disabled}"
    [[ -z "${disabled}" ]] || note "feature flags off (turned off after install): ${disabled}"
  fi
  [[ -n "$(psql_db -tAc "SELECT 1 FROM users WHERE username = 'admin'")" ]] || die "no admin user"
  ok "admin user present"
}

# ----------------------------------------------------------------------------
# Step 11

# The key goes to curl as a header file, not on its command line.
# shellcheck disable=SC2329 # invoked through wait_until_quiet
bridge_health() {
  curl -fsS --max-time 5 -H @<(printf 'Authorization: Bearer %s\n' "${BRIDGE_SERVICE_KEY}") http://127.0.0.1:3100/health
}

step_11() {
  load_secrets
  local platform="${SRC}/deployment/platform" changed=0 unit units=()
  units=(redroid-cloud-api.service redroid-cloud-cleanup.service redroid-cloud-cleanup.timer redroid-cloud-bridge.service)
  bool ENABLE_STREAM && units+=(redroid-cloud-stream-gateway.service)
  for unit in "${units[@]}"; do
    install_if_changed "${platform}/${unit}" "${UNITS}/${unit}" 0644 && changed=1
  done
  ADB_USER=redroid-cloud-adb ADB_HOME=/var/lib/redroid-cloud/adb LAN_CIDR="${CONFIG[LAN_CIDR]}" \
    bash "${script_dir}/host-dropins.sh" >/dev/null
  ((changed == 0)) || systemctl daemon-reload

  local services=(redroid-cloud-api redroid-cloud-bridge)
  bool ENABLE_STREAM && services+=(redroid-cloud-stream-gateway)
  if ((changed == 1)); then
    for unit in "${services[@]}"; do
      if systemctl is-active --quiet "${unit}"; then
        systemctl restart "${unit}"
      fi
    done
  fi
  systemctl enable --now "${services[@]}" redroid-cloud-cleanup.timer >/dev/null

  if ! wait_until_quiet 90 http_ok http://127.0.0.1:3000/health/ready; then
    curl -sS http://127.0.0.1:3000/health/ready >&2 || true
    journalctl -u redroid-cloud-api -n 30 --no-pager >&2 || true
    die "platform API is not ready (503 PLATFORM_NOT_READY means step 10 is incomplete)"
  fi
  ok "API ready on 127.0.0.1:3000"
  if ! wait_until_quiet 60 bridge_health; then
    journalctl -u redroid-cloud-bridge -n 30 --no-pager >&2 || true
    die "bridge health check failed"
  fi
  ok "bridge healthy on 127.0.0.1:3100"
  if bool ENABLE_STREAM; then
    if ! wait_until_quiet 30 http_ok http://127.0.0.1:3200/stream/v1/health; then
      journalctl -u redroid-cloud-stream-gateway -n 30 --no-pager >&2 || true
      die "stream gateway health check failed"
    fi
    ok "stream gateway healthy on 127.0.0.1:3200"
  fi
  systemctl is-active --quiet redroid-cloud-cleanup.timer || die "redroid-cloud-cleanup.timer is not active"
  ok "cleanup timer active"
}

# ----------------------------------------------------------------------------
# Step 12

step_12() {
  local host="${CONFIG[HOST]}" tls="${ETC}/tls"
  local cert="${tls}/${host}.crt" key="${tls}/${host}.key" restart_api=0
  install -d -m 0750 -o root -g redroid-cloud-api "${tls}"
  if [[ -n "${CONFIG[TLS_CERT]}" ]]; then
    install_if_changed "${CONFIG[TLS_CERT]}" "${cert}" 0644 && restart_api=1
    install_if_changed "${CONFIG[TLS_KEY]}" "${key}" 0600 && restart_api=1
  elif [[ ! -f "${cert}" || ! -f "${key}" ]]; then
    local san
    case "${host}" in
      *[!0-9.]*) san="DNS:${host}" ;;
      *) san="IP:${host}" ;;
    esac
    (
      umask 077
      openssl req -x509 -newkey rsa:3072 -nodes -days 825 -keyout "${key}" -out "${cert}" \
        -subj "/CN=${host}" -addext "subjectAltName=${san}" 2>/dev/null
    )
    chmod 0600 "${key}"
    chmod 0644 "${cert}"
    restart_api=1
    ok "self-signed certificate for ${san} (valid 825 days)"
  fi
  openssl x509 -in "${cert}" -noout -checkend 0 >/dev/null || die "${cert} has expired"
  [[ "$(openssl x509 -in "${cert}" -noout -pubkey | sha256sum)" == "$(openssl pkey -in "${key}" -pubout | sha256sum)" ]] ||
    die "${cert} does not match ${key}"

  sed "s/platform\.example\.invalid/${host}/g" "${SRC}/deployment/platform/redroid-cloud.nginx.conf" >"${STATE_DIR}/redroid-cloud.conf"
  local nginx_changed=0
  install_if_changed "${STATE_DIR}/redroid-cloud.conf" /etc/nginx/conf.d/redroid-cloud.conf 0644 && nginx_changed=1
  # Ubuntu's default site also listens on :80/:443 default_server.
  if [[ -L /etc/nginx/sites-enabled/default ]]; then
    rm -f /etc/nginx/sites-enabled/default
    nginx_changed=1
  fi
  nginx -t >"${STATE_DIR}/nginx-t.log" 2>&1 || { cat "${STATE_DIR}/nginx-t.log" >&2; die "nginx -t failed"; }
  systemctl enable nginx >/dev/null
  if systemctl is-active --quiet nginx; then
    ((nginx_changed == 0)) || systemctl reload nginx
  else
    systemctl start nginx
  fi
  if ((restart_api == 1)); then
    systemctl restart redroid-cloud-api
    wait_until 90 "API ready after restart" http_ok http://127.0.0.1:3000/health/ready
  fi

  local code
  code="$(curl -sk --resolve "${host}:443:127.0.0.1" -o /dev/null -w '%{http_code}' "https://${host}/")"
  [[ "${code}" == 200 ]] || die "https://${host}/ returned ${code}, expected 200"
  code="$(curl -sk --resolve "${host}:443:127.0.0.1" -o /dev/null -w '%{http_code}' "https://${host}/api/v1/auth/session")"
  [[ "${code}" == 401 ]] || die "https://${host}/api/v1/auth/session returned ${code}, expected 401"
  ok "https://${host}/ 200, /api/v1/auth/session 401"

  firewall
}

firewall() {
  if ! command -v ufw >/dev/null || [[ "$(ufw status)" != "Status: active"* ]]; then
    note "ufw is not active; if another firewall filters this host, open TCP 443, UDP 40000 and TCP 7400-7499 from ${CONFIG[LAN_CIDR]}"
    return
  fi
  local rules=("allow 443/tcp") cidr
  for cidr in "${LAN_CIDRS[@]}"; do
    bool ENABLE_STREAM && rules+=("allow from ${cidr} to any port 40000 proto udp")
    rules+=("allow from ${cidr} to any port 7400:7499 proto tcp")
  done
  local rule
  if bool OPEN_FIREWALL; then
    for rule in "${rules[@]}"; do
      # shellcheck disable=SC2086 # the rule is a list of ufw words
      ufw ${rule} >/dev/null
    done
    ok "ufw rules added: ${#rules[@]}"
  else
    note "ufw is active and OPEN_FIREWALL=false; run these to let browsers, phones and adb clients in:"
    for rule in "${rules[@]}"; do printf '      ufw %s\n' "${rule}"; done
  fi
}

# ----------------------------------------------------------------------------
# Step 13

step_13() {
  local platform="${SRC}/deployment/platform" changed=0
  if bool ENABLE_AUTOMATION; then
    install_if_changed "${platform}/redroid-cloud-automation-worker.service" "${UNITS}/redroid-cloud-automation-worker.service" 0644 && changed=1
    ((changed == 0)) || systemctl daemon-reload
    if ((changed == 1)) && systemctl is-active --quiet redroid-cloud-automation-worker; then
      systemctl restart redroid-cloud-automation-worker
    fi
    systemctl enable --now redroid-cloud-automation-worker >/dev/null
    sleep 5
    systemctl is-active --quiet redroid-cloud-automation-worker || die "redroid-cloud-automation-worker is not active (journalctl -u redroid-cloud-automation-worker)"
    if [[ "$(journalctl -u redroid-cloud-automation-worker -n 20 --no-pager)" == *tick-failed* ]]; then
      die "automation worker logs tick-failed (journalctl -u redroid-cloud-automation-worker)"
    fi
    ok "automation worker active (models and API keys: console, Automation -> Model settings)"
  else
    note "automation worker skipped (ENABLE_AUTOMATION=false)"
  fi

  if bool ENABLE_VISION; then
    say "    building vision and OCR images (several minutes)"
    docker build -q -t redroid/vision-worker:local "${CURRENT}/apps/vision-worker" >"${STATE_DIR}/vision-build.log" 2>&1 ||
      { tail -n 30 "${STATE_DIR}/vision-build.log" >&2; die "docker build of apps/vision-worker failed"; }
    docker build -q -t redroid/ocr-backend:local "${CURRENT}/apps/ocr-backend" >"${STATE_DIR}/ocr-build.log" 2>&1 ||
      { tail -n 30 "${STATE_DIR}/ocr-build.log" >&2; die "docker build of apps/ocr-backend failed"; }
    [[ -f "${ETC}/vision-worker.env" ]] || install -m 0640 "${platform}/vision-worker.env.example" "${ETC}/vision-worker.env"
    [[ -f "${ETC}/ocr-backend.env" ]] || install -m 0640 "${platform}/ocr-backend.env.example" "${ETC}/ocr-backend.env"
    setkv "${ETC}/vision-worker.env" OCR_BACKEND_URL http://127.0.0.1:8091
    changed=0
    install_if_changed "${platform}/redroid-cloud-vision-worker.service" "${UNITS}/redroid-cloud-vision-worker.service" 0644 && changed=1
    install_if_changed "${platform}/redroid-cloud-ocr-backend.service" "${UNITS}/redroid-cloud-ocr-backend.service" 0644 && changed=1
    ((changed == 0)) || systemctl daemon-reload
    systemctl enable --now redroid-cloud-ocr-backend redroid-cloud-vision-worker >/dev/null
    local api_changed=0
    [[ "$(getkv "${ETC}/api.env" REDROID_VISION_WORKER_URL)" == http://127.0.0.1:8090 ]] || api_changed=1
    [[ "$(getkv "${ETC}/api.env" REDROID_VISION_OCR_ENABLED)" == true ]] || api_changed=1
    setkv "${ETC}/api.env" REDROID_VISION_WORKER_URL http://127.0.0.1:8090
    setkv "${ETC}/api.env" REDROID_VISION_OCR_ENABLED true
    if ((api_changed == 1)); then
      systemctl restart redroid-cloud-api
      systemctl try-restart redroid-cloud-automation-worker
      wait_until 90 "API ready after restart" http_ok http://127.0.0.1:3000/health/ready
    fi
    wait_until 120 "vision worker health" http_ok http://127.0.0.1:8090/health
    wait_until 120 "OCR backend health" http_ok http://127.0.0.1:8091/health
    ok "vision worker and OCR backend healthy"
  else
    note "image matching and OCR skipped (ENABLE_VISION=false; INSTALL.md 13b)"
  fi
}

# ----------------------------------------------------------------------------

summary() {
  local host="${CONFIG[HOST]}"
  cat <<EOF

RC_FIRST_INSTALL_COMPLETE host=${host} release=$(basename "$(readlink -f "${CURRENT}")")

  Console:        https://${host}/  (self-signed certificate: accept the browser warning)
  Administrator:  admin; initial password in /root/redroid-cloud-initial-admin.txt (root only)
  Secrets:        ${SECRETS}  (back it up; every service key derives from it)

Next (INSTALL.md step 14): log in, change the admin password and delete the
credential file; download and approve a reDroid image; create the first cloud
phone; then check \`adb -P 5038 devices -l\` lists it as \`device\`.
EOF
}

preflight
for step in "${SELECTED[@]}"; do
  current_step="${step}"
  printf '\n==> Step %s: %s\n' "${step}" "${STEP_TITLE[${step}]}"
  "step_${step}"
done
current_step="done"
if [[ -z "${only_step}" ]]; then
  summary
fi
