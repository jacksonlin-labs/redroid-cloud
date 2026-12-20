#!/usr/bin/env bash
# Write the host-specific values the unit templates in deployment/platform/
# leave out, as systemd drop-ins, so reinstalling a template never changes them:
#
#   redroid-cloud-adb.service.d/10-host.conf             User, Group, HOME of the
#                                                        5038 adb server (its key
#                                                        is $HOME/.android/adbkey)
#   redroid-cloud-bridge.service.d/10-host.conf          IPAddressAllow=<client CIDRs>
#                                                        (remote ADB relay 7400-7499)
#   redroid-cloud-stream-gateway.service.d/10-host.conf  IPAddressAllow=<client CIDRs>
#                                                        (phone media, UDP 40000)
#
# Run as root. first-install.sh calls it; an existing host runs it once before
# reinstalling any of those three units, with the values it already uses, e.g.
#
#   ADB_USER=<account> LAN_CIDR=<cidr> scripts/install/host-dropins.sh --dry-run
#   ADB_USER=<account> LAN_CIDR=<cidr> scripts/install/host-dropins.sh
#
# Environment:
#   ADB_USER   account the 5038 adb server runs as (default redroid-cloud-adb)
#   ADB_HOME   its HOME (default: the account's home directory)
#   LAN_CIDR   client networks, space or comma separated (required)
#
# Writes only files whose content changes, then `systemctl daemon-reload`. It
# restarts nothing: it prints the units that need a restart to pick the values
# up. Restarting redroid-cloud-adb drops every device session for ~15 s.
set -Eeuo pipefail

dry_run=0
case "${1:-}" in
  "") ;;
  --dry-run) dry_run=1 ;;
  *) echo "usage: $0 [--dry-run]" >&2; exit 2 ;;
esac

die() { echo "host-dropins: $*" >&2; exit 1; }

[[ ${EUID} -eq 0 ]] || die "run as root"

adb_user="${ADB_USER:-redroid-cloud-adb}"
[[ "${adb_user}" =~ ^[a-z_][a-z0-9_-]*$ ]] || die "invalid ADB_USER: ${adb_user}"
passwd_entry="$(getent passwd "${adb_user}")" || die "account ${adb_user} does not exist"
adb_group="$(id -gn "${adb_user}")"
adb_home="${ADB_HOME:-$(cut -d: -f6 <<<"${passwd_entry}")}"
[[ "${adb_home}" == /* && "${adb_home}" != *[[:space:]]* ]] || die "invalid ADB_HOME: ${adb_home}"
[[ -d "${adb_home}" ]] || die "ADB_HOME ${adb_home} does not exist"

cidrs="${LAN_CIDR:-}"
cidrs="${cidrs//,/ }"
read -r -a cidr_list <<<"${cidrs}"
[[ ${#cidr_list[@]} -gt 0 ]] || die "set LAN_CIDR (the client networks allowed to reach remote ADB and the stream gateway)"
ipv4_cidr='^([0-9]{1,3}\.){3}[0-9]{1,3}/([0-9]|[12][0-9]|3[0-2])$'
ipv6_cidr='^[0-9A-Fa-f:]+:[0-9A-Fa-f:]*/([0-9]|[1-9][0-9]|1[01][0-9]|12[0-8])$'
for cidr in "${cidr_list[@]}"; do
  if [[ "${cidr}" =~ ${ipv4_cidr} ]]; then
    IFS=./ read -r a b c d _ <<<"${cidr}"
    for octet in "${a}" "${b}" "${c}" "${d}"; do
      ((10#${octet} <= 255)) || die "invalid CIDR in LAN_CIDR: ${cidr}"
    done
  elif [[ ! "${cidr}" =~ ${ipv6_cidr} ]]; then
    die "invalid CIDR in LAN_CIDR: ${cidr} (expected e.g. 10.0.0.0/24)"
  fi
  [[ "${cidr}" != 0.0.0.0/0 && "${cidr}" != ::/0 ]] || \
    die "LAN_CIDR must not open the services to every address (${cidr})"
done

header="# Written by scripts/install/host-dropins.sh. Host-specific values the
# template in deployment/platform/ leaves out; reinstalling the template keeps them."

adb_conf="${header}
[Service]
User=${adb_user}
Group=${adb_group}
Environment=HOME=${adb_home}
"
allow_conf="${header}
[Service]
IPAddressAllow=${cidr_list[*]}
"

changed=()
write_dropin() {
  local unit="$1" content="$2"
  local dir="/etc/systemd/system/${unit}.d"
  local file="${dir}/10-host.conf"
  if [[ -f "${file}" ]] && [[ "$(cat "${file}")" == "${content%$'\n'}" ]]; then
    echo "unchanged ${file}"
    return
  fi
  if [[ ${dry_run} -eq 1 ]]; then
    echo "would write ${file}:"
    printf '%s' "${content}" | sed 's/^/    /'
    changed+=("${unit}")
    return
  fi
  install -d -m 0755 "${dir}"
  local temporary
  temporary="$(mktemp "${dir}/.10-host.conf.XXXXXX")"
  printf '%s' "${content}" >"${temporary}"
  chmod 0644 "${temporary}"
  mv -f "${temporary}" "${file}"
  echo "wrote ${file}"
  changed+=("${unit}")
}

write_dropin redroid-cloud-adb.service "${adb_conf}"
write_dropin redroid-cloud-bridge.service "${allow_conf}"
write_dropin redroid-cloud-stream-gateway.service "${allow_conf}"

if [[ ${#changed[@]} -eq 0 ]]; then
  echo "RC_HOST_DROPINS unchanged"
  exit 0
fi
if [[ ${dry_run} -eq 1 ]]; then
  echo "RC_HOST_DROPINS dry-run changes=${changed[*]}"
  exit 0
fi
systemctl daemon-reload
active=()
for unit in "${changed[@]}"; do
  if systemctl is-active --quiet "${unit}"; then
    active+=("${unit}")
  fi
done
echo "RC_HOST_DROPINS written=${changed[*]}"
if [[ ${#active[@]} -gt 0 ]]; then
  echo "restart to apply: systemctl restart ${active[*]}"
fi
