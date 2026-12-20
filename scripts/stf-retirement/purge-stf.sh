#!/usr/bin/env bash
# SR-T41 · Deletes what is left of STF on the host (01 §5.14 M5, 06 §3.4).
# Run by the operator:
#
#   sudo bash scripts/stf-retirement/purge-stf.sh --dry-run   # lists, deletes nothing
#   sudo bash scripts/stf-retirement/purge-stf.sh
#
# Before deleting anything it checks, and refuses on any failure:
#   ARCHIVE     the last RethinkDB logical export (archive-rethinkdb.sh, SR-T33)
#               under stf-final/ is complete and its checksums match
#   BACKUP      the newest pre-m5-<UTC time>/ backup has stf-images.tar.gz and
#               rethinkdb-volume.tar.gz passing gzip -t, opt-stf.tar.gz holding
#               /opt/stf, stf-images.txt naming every tagged image deleted
#               below, and a SHA256SUMS that verifies
#   CONTAINERS  stf and stf-rethinkdb are not running, and no other container
#               uses an image or volume that is about to go
#   BRIDGE      the bridge is active, runs apps/redroid-bridge, answers
#               /internal/v1/capabilities all native with the platform lease,
#               bridge.env has no STF_BRIDGE_* key, and the loaded unit no
#               longer names the secrets directory (ReadWritePaths= on a
#               missing path fails the unit at its next start)
#   ADB         redroid-cloud-adb.service is active, redroid-stf-adb.service is
#               neither active nor enabled
#   NODE20      nothing runs node 20, no unit names it, runtime/node is not it
#
# Then it backs up what no earlier backup holds to a new root-only
# /var/backups/redroid-cloud/stf-purge-<UTC time>/ (the bridge's shadow-identity
# secrets: /var/lib/redroid-cloud/bridge/secrets and any other directory an
# old bridge.env.bak* names as STF_BRIDGE_SECRET_DIR; the old 5038 unit;
# anonymous RethinkDB volumes) and deletes, in
# order: the STF containers, images (redroid/stf, devicefarmer/stf, rethinkdb,
# and untagged images whose command is stf or rethinkdb), the stf compose
# project's volumes and networks and dangling anonymous RethinkDB volumes,
# /opt/stf, the node 20 runtime, the secrets directory, and
# redroid-stf-adb.service with its drop-in directory. /etc/redroid-cloud/*.bak*
# hold more than STF keys, so they are only listed.
#
# Idempotent: a second run finds nothing to delete and passes. Every step prints
# one RC_SR_<STEP>=ok|fail line; secrets, env values and file contents are
# never printed. RC_SR_PURGE_ROOT prefixes every host path (tests only).
set -euo pipefail

dry_run=false
case "${1:-}" in
  --dry-run) dry_run=true ;;
  "") ;;
  *) echo "usage: $0 [--dry-run]" >&2; exit 2 ;;
esac

root="${RC_SR_PURGE_ROOT:-}"
backups_root="${root}/var/backups/redroid-cloud"
archive_root="${backups_root}/stf-final"
opt_stf="${root}/opt/stf"
runtime_dir="${root}/opt/redroid-cloud/runtime"
default_secrets=/var/lib/redroid-cloud/bridge/secrets
systemd_dir="${root}/etc/systemd/system"
env_dir="${root}/etc/redroid-cloud"
bridge_env="${env_dir}/bridge.env"
bridge_unit=redroid-cloud-bridge.service
adb_unit=redroid-cloud-adb.service
old_adb_unit=redroid-stf-adb.service
containers=(stf stf-rethinkdb)
image_repos=" redroid/stf devicefarmer/stf rethinkdb "
named_volume=stf_stf-rethinkdb-data
compose_label=com.docker.compose.project=stf
tables='["accessTokens","devices","groups","logs","users","vncauth"]'

step() { echo "RC_SR_$1=$2"; }
die() { step "$1" fail; echo "$1: $2" >&2; exit 1; }
failed=""
check_fail() { step "$1" fail; echo "$1: $2" >&2; failed="${failed} $1"; }
# A command that fails under set -e outside die() still reports its step.
stage=ROOT
trap 'step "${stage}" fail' ERR

[[ "$(id -u)" == 0 ]] || die ROOT "run as root"
step ROOT ok
stage=TOOLS
for tool in docker systemctl jq sha256sum gzip tar curl pgrep; do
  command -v "${tool}" >/dev/null || die TOOLS "${tool} is not installed"
done
# The inventory reads docker through process substitutions, whose failures
# set -e cannot see: an unreachable daemon would look like "nothing left".
docker info >/dev/null 2>&1 || die TOOLS "docker does not answer"
step TOOLS ok

# ---- inventory (read-only) -------------------------------------------------
stage=INVENTORY
plan_containers=()
plan_images=()       # "<reference> <id>"; untagged ones are "<id> <id>"
plan_volumes=()
plan_anon_volumes=() # "<name> <mountpoint>"
plan_networks=()
plan_paths=()
plan_units=()

contains() { [[ " $2 " == *" $1 "* ]]; }

# The shadow-identity secrets live where STF_BRIDGE_SECRET_DIR pointed. SR-T38
# removed the key from bridge.env; its backups still name it, so they are read
# here (as root, values never printed; only the path is). A value counts only
# as a directory under the bridge's state roots, never transfers/. The platform
# database is not consulted: SR-T39 drops stf_identities.
secret_dirs=("${default_secrets}")
for file in "${env_dir}"/bridge.env.bak*; do
  [[ -f "${file}" ]] || continue
  while read -r value; do
    value="${value%\"}"
    value="${value#\"}"
    [[ "${value}" =~ ^/var/lib/redroid-(cloud/bridge|stf-bridge)/[A-Za-z0-9._-]+$ ]] || continue
    [[ "${value}" != */transfers ]] || continue
    contains "${value}" "${secret_dirs[*]}" || secret_dirs+=("${value}")
  done < <(sed -n 's/^[[:space:]]*STF_BRIDGE_SECRET_DIR=//p' "${file}")
done
is_secret_dir() { contains "${1#"${root}"}" "${secret_dirs[*]}"; }

inventory() {
  plan_containers=() plan_images=() plan_volumes=() plan_anon_volumes=()
  plan_networks=() plan_paths=() plan_units=()
  local name ref id cmd mountpoint path
  for name in "${containers[@]}"; do
    if docker container inspect "${name}" >/dev/null 2>&1; then
      plan_containers+=("${name}")
    fi
  done
  while read -r name; do
    [[ -n "${name}" ]] || continue
    contains "${name}" "${plan_containers[*]-}" || plan_containers+=("${name}")
  done < <(docker ps -a --filter "label=${compose_label}" --format '{{.Names}}')

  while read -r ref id; do
    [[ -n "${ref}" && "${ref}" != *:\<none\> ]] || continue
    contains "${ref%:*}" "${image_repos}" && plan_images+=("${ref} ${id}")
  done < <(docker image ls --format '{{.Repository}}:{{.Tag}} {{.ID}}')
  while read -r id; do
    [[ -n "${id}" ]] || continue
    cmd="$(docker image inspect -f '{{json .Config.Cmd}}' "${id}" | jq -r '.[0]? // empty')"
    [[ "${cmd}" == stf || "${cmd}" == rethinkdb ]] && plan_images+=("${id} ${id}")
  done < <(docker image ls -q --filter dangling=true | sort -u)

  if docker volume inspect "${named_volume}" >/dev/null 2>&1; then
    plan_volumes+=("${named_volume}")
  fi
  while read -r name; do
    [[ -n "${name}" ]] || continue
    contains "${name}" "${plan_volumes[*]-}" || plan_volumes+=("${name}")
  done < <(docker volume ls -q --filter "label=${compose_label}")
  # An anonymous volume left by a one-off rethinkdb container holds nothing
  # but rethinkdb_data/; anything else in it is not ours to delete.
  while read -r name; do
    [[ -n "${name}" ]] || continue
    contains "${name}" "${plan_volumes[*]-}" && continue
    [[ "$(docker volume inspect -f '{{json .Labels}}' "${name}")" == *'"com.docker.volume.anonymous"'* ]] || continue
    mountpoint="$(docker volume inspect -f '{{.Mountpoint}}' "${name}")"
    [[ -d "${mountpoint}" && "$(ls -A "${mountpoint}")" == rethinkdb_data ]] || continue
    plan_anon_volumes+=("${name} ${mountpoint}")
  done < <(docker volume ls -q --filter dangling=true)

  while read -r name; do
    [[ -n "${name}" ]] && plan_networks+=("${name}")
  done < <(docker network ls --filter "label=${compose_label}" --format '{{.Name}}')

  [[ -e "${opt_stf}" ]] && plan_paths+=("${opt_stf}")
  [[ -L "${runtime_dir}/node20" || -e "${runtime_dir}/node20" ]] && plan_paths+=("${runtime_dir}/node20")
  for path in "${runtime_dir}"/node-v20*; do
    [[ -e "${path}" ]] && plan_paths+=("${path}")
  done
  for path in "${secret_dirs[@]}"; do
    [[ -e "${root}${path}" ]] && plan_paths+=("${root}${path}")
  done
  for path in "${systemd_dir}/${old_adb_unit}" "${systemd_dir}/${old_adb_unit}.d" \
    "${systemd_dir}"/*.wants/"${old_adb_unit}"; do
    [[ -e "${path}" || -L "${path}" ]] && plan_units+=("${path}")
  done
  return 0
}
inventory
step INVENTORY ok

# ---- checks (read-only) ----------------------------------------------------
stage=ARCHIVE
# 0 when <dir> is a complete archive-rethinkdb.sh export: checksums match and
# the export has the six tables with their primary keys and at least one user
# and one group.
verify_archive() {
  local dir="$1" export="$1/stf-rethinkdb-logical.json"
  [[ -s "${dir}/BACKUPS.sha256" && -s "${export}" ]] || return 1
  (cd "${dir}" && sha256sum --quiet -c BACKUPS.sha256) >/dev/null 2>&1 || return 1
  jq -e --argjson tables "${tables}" '
    .database == "stf"
    and (.tables | keys) == $tables
    and ([.tables[] | .primaryKey | strings] | length) == ($tables | length)
    and (.tables.users.rows | length) > 0
    and (.tables.groups.rows | length) > 0' "${export}" >/dev/null 2>&1
}
archive=""
while read -r dir; do
  [[ "$(basename "${dir}")" =~ ^[0-9]{8}T[0-9]{6}Z$ ]] || continue
  if verify_archive "${dir}"; then archive="${dir}"; break; fi
done < <(find "${archive_root}" -mindepth 1 -maxdepth 1 -type d 2>/dev/null | sort -r)
if [[ -n "${archive}" ]]; then
  echo "archive: ${archive}"
  step ARCHIVE ok
else
  check_fail ARCHIVE "no verified RethinkDB archive under ${archive_root} (made by archive-rethinkdb.sh in releases before SR-T41)"
fi

stage=BACKUP
backup=""
while read -r dir; do
  [[ "$(basename "${dir}")" =~ ^pre-m5-[0-9]{8}T[0-9]{6}Z$ ]] && { backup="${dir}"; break; }
done < <(find "${backups_root}" -mindepth 1 -maxdepth 1 -type d -name 'pre-m5-*' 2>/dev/null | sort -r)
backup_problem=""
if [[ -z "${backup}" ]]; then
  backup_problem="no ${backups_root}/pre-m5-<UTC time>/ backup"
else
  echo "pre-M5 backup: ${backup}"
  for file in stf-images.tar.gz rethinkdb-volume.tar.gz opt-stf.tar.gz stf-images.txt SHA256SUMS; do
    [[ -s "${backup}/${file}" ]] || backup_problem="${backup_problem} ${file} missing or empty;"
  done
  if [[ -z "${backup_problem}" ]]; then
    for file in stf-images.tar.gz rethinkdb-volume.tar.gz; do
      gzip -t "${backup}/${file}" 2>/dev/null || backup_problem="${backup_problem} ${file} fails gzip -t;"
    done
    tar -tzf "${backup}/opt-stf.tar.gz" 2>/dev/null | grep -Fx opt/stf/compose.yaml >/dev/null ||
      backup_problem="${backup_problem} opt-stf.tar.gz does not hold opt/stf/compose.yaml;"
    (cd "${backup}" && sha256sum --quiet -c SHA256SUMS) >/dev/null 2>&1 ||
      backup_problem="${backup_problem} SHA256SUMS does not verify;"
    for entry in "${plan_images[@]+"${plan_images[@]}"}"; do
      ref="${entry% *}"
      [[ "${ref}" == "${entry#* }" ]] && continue # untagged: nothing to name
      grep -Fx "${ref}" "${backup}/stf-images.txt" >/dev/null ||
        backup_problem="${backup_problem} ${ref} is not in stf-images.txt;"
    done
  fi
fi
if [[ -z "${backup_problem}" ]]; then step BACKUP ok; else check_fail BACKUP "${backup_problem}"; fi

stage=CONTAINERS
container_problem=""
for name in "${plan_containers[@]+"${plan_containers[@]}"}"; do
  state="$(docker container inspect -f '{{.State.Running}}' "${name}")"
  [[ "${state}" == false ]] || container_problem="${container_problem} ${name} is running;"
done
for entry in "${plan_images[@]+"${plan_images[@]}"}"; do
  while read -r user; do
    [[ -z "${user}" ]] || contains "${user}" "${plan_containers[*]-}" ||
      container_problem="${container_problem} ${user} uses image ${entry% *};"
  done < <(docker ps -a --filter "ancestor=${entry#* }" --format '{{.Names}}')
done
for entry in "${plan_volumes[@]+"${plan_volumes[@]}"}" "${plan_anon_volumes[@]+"${plan_anon_volumes[@]}"}"; do
  while read -r user; do
    [[ -z "${user}" ]] || contains "${user}" "${plan_containers[*]-}" ||
      container_problem="${container_problem} ${user} uses volume ${entry%% *};"
  done < <(docker ps -a --filter "volume=${entry%% *}" --format '{{.Names}}')
done
if [[ -z "${container_problem}" ]]; then step CONTAINERS ok; else check_fail CONTAINERS "${container_problem}"; fi

stage=BRIDGE
bridge_problem=""
[[ "$(systemctl is-active "${bridge_unit}" || true)" == active ]] ||
  bridge_problem="${bridge_problem} ${bridge_unit} is not active;"
[[ "$(systemctl show -p ExecStart --value "${bridge_unit}")" == */apps/redroid-bridge/dist/main.js* ]] ||
  bridge_problem="${bridge_problem} ${bridge_unit} does not run apps/redroid-bridge;"
read_write_paths=" $(systemctl show -p ReadWritePaths --value "${bridge_unit}") "
for path in "${secret_dirs[@]}"; do
  if [[ "${read_write_paths}" == *" ${path} "* || "${read_write_paths}" == *" -${path} "* ]]; then
    bridge_problem="${bridge_problem} the loaded ${bridge_unit} still has ReadWritePaths=${path}: install deployment/platform/redroid-cloud-bridge.service from this release, daemon-reload and restart the bridge first;"
  fi
done
service_key=""
if [[ ! -r "${bridge_env}" ]]; then
  bridge_problem="${bridge_problem} ${bridge_env} is not readable;"
else
  stale_keys="$(sed -n 's/^[[:space:]]*\(STF_BRIDGE_[A-Z0-9_]*\)=.*/\1/p' "${bridge_env}" | tr '\n' ' ')"
  [[ -z "${stale_keys}" ]] || bridge_problem="${bridge_problem} bridge.env still has ${stale_keys}(deploy.sh renames them);"
  service_key="$(sed -n 's/^[[:space:]]*REDROID_BRIDGE_SERVICE_KEY=//p' "${bridge_env}" | tail -n 1)"
  [[ -n "${service_key}" ]] || bridge_problem="${bridge_problem} bridge.env has no REDROID_BRIDGE_SERVICE_KEY;"
fi
if [[ -n "${service_key}" ]]; then
  # The key goes to curl on stdin, never on its command line.
  if capabilities="$(curl -fsS -m 5 -H @- http://127.0.0.1:3100/internal/v1/capabilities \
    <<<"Authorization: Bearer ${service_key}")"; then
    jq -e '.data.deviceBackend | .commands == "native" and .screen == "native"
      and .remoteAdb == "native" and .lease == "platform"' <<<"${capabilities}" >/dev/null 2>&1 ||
      bridge_problem="${bridge_problem} bridge capabilities are not all native with the platform lease;"
  else
    bridge_problem="${bridge_problem} bridge /internal/v1/capabilities did not answer;"
  fi
fi
unset service_key
if [[ -z "${bridge_problem}" ]]; then step BRIDGE ok; else check_fail BRIDGE "${bridge_problem}"; fi

stage=ADB
adb_problem=""
[[ "$(systemctl is-active "${adb_unit}" || true)" == active ]] ||
  adb_problem="${adb_problem} ${adb_unit} is not active;"
[[ "$(systemctl is-active "${old_adb_unit}" || true)" != active ]] ||
  adb_problem="${adb_problem} ${old_adb_unit} is active;"
old_state="$(systemctl is-enabled "${old_adb_unit}" 2>/dev/null || true)"
case "${old_state}" in
  disabled | not-found | masked | "") ;;
  *) adb_problem="${adb_problem} ${old_adb_unit} is ${old_state};" ;;
esac
if [[ -z "${adb_problem}" ]]; then step ADB ok; else check_fail ADB "${adb_problem}"; fi

stage=NODE20
node_problem=""
# The [0] keeps the pattern from matching itself in a wrapper's command line
# (sudo bash -c '...', ssh), which pgrep would otherwise report.
node20='(runtime/node2[0]|node-v2[0])'
[[ ! "$(readlink "${runtime_dir}/node" 2>/dev/null || true)" =~ node-v20 ]] ||
  node_problem="${node_problem} ${runtime_dir}/node points at node 20;"
if pgrep -f -- "${node20}" >/dev/null; then
  node_problem="${node_problem} a running process uses node 20;"
fi
units_naming="$(find "${systemd_dir}" \( -name '*.service' -o -name '*.conf' -o -name '*.timer' \) \
  -type f -exec grep -lE "${node20}" {} + 2>/dev/null | tr '\n' ' ' || true)"
[[ -z "${units_naming}" ]] || node_problem="${node_problem} units name node 20: ${units_naming};"
if [[ -z "${node_problem}" ]]; then step NODE20 ok; else check_fail NODE20 "${node_problem}"; fi

# ---- plan --------------------------------------------------------------------
stage=PLAN
verb="delete"
${dry_run} && verb="would delete"
total=0
say() { echo "${verb}: $*"; total=$((total + 1)); }
for name in "${plan_containers[@]+"${plan_containers[@]}"}"; do say "container ${name}"; done
for entry in "${plan_images[@]+"${plan_images[@]}"}"; do say "image ${entry% *} (${entry#* })"; done
for name in "${plan_volumes[@]+"${plan_volumes[@]}"}"; do say "volume ${name}"; done
for entry in "${plan_anon_volumes[@]+"${plan_anon_volumes[@]}"}"; do say "volume ${entry%% *} (anonymous, rethinkdb_data only; backed up first)"; done
for name in "${plan_networks[@]+"${plan_networks[@]}"}"; do say "network ${name}"; done
for path in "${plan_paths[@]+"${plan_paths[@]}"}"; do
  if is_secret_dir "${path}"; then
    say "path ${path} ($(find "${path}" -type f | wc -l | tr -d ' ') files; backed up first)"
  else
    say "path ${path}"
  fi
done
for path in "${plan_units[@]+"${plan_units[@]}"}"; do say "unit ${path} (backed up first)"; done
for path in "${env_dir}"/*.bak*; do
  [[ -e "${path}" ]] && echo "keep: ${path} (not STF-only)"
done
echo "objects: ${total}"
step PLAN ok

if [[ -n "${failed}" ]]; then
  echo "checks failed:${failed}; nothing was deleted" >&2
  exit 1
fi
if ${dry_run}; then
  echo "dry run: nothing was deleted"
  step DRY_RUN ok
  exit 0
fi

# ---- backup what no earlier backup holds -------------------------------------
stage=PURGE_BACKUP
to_back_up=0
secret_members=()
for path in "${plan_paths[@]+"${plan_paths[@]}"}"; do
  is_secret_dir "${path}" && secret_members+=("${path#"${root}"/}")
done
((${#secret_members[@]} + ${#plan_units[@]} + ${#plan_anon_volumes[@]} > 0)) && to_back_up=1
if ((to_back_up)); then
  stamp="$(date -u +%Y%m%dT%H%M%SZ)"
  target="${backups_root}/stf-purge-${stamp}"
  [[ ! -e "${target}" ]] || die PURGE_BACKUP "${target} already exists; run again in a second"
  work="$(mktemp -d "${backups_root}/.stf-purge-${stamp}.XXXXXX")"
  trap 'rm -rf -- "${work}"' EXIT
  chmod 0700 "${work}"
  if ((${#secret_members[@]} > 0)); then
    tar -czf "${work}/bridge-secrets.tar.gz" -C "${root:-/}" "${secret_members[@]}"
  fi
  if ((${#plan_units[@]} > 0)); then
    unit_members=()
    for path in "${plan_units[@]}"; do unit_members+=("${path#"${root}"/}"); done
    tar -czf "${work}/stf-adb-unit.tar.gz" -C "${root:-/}" "${unit_members[@]}"
  fi
  for entry in "${plan_anon_volumes[@]+"${plan_anon_volumes[@]}"}"; do
    tar -czf "${work}/volume-${entry%% *}.tar.gz" -C "${entry#* }" .
  done
  for file in "${work}"/*.tar.gz; do
    tar -tzf "${file}" >/dev/null || die PURGE_BACKUP "${file} does not read back"
  done
  chmod 0600 "${work}"/*.tar.gz
  (cd "${work}" && sha256sum -- *.tar.gz >SHA256SUMS && chmod 0600 SHA256SUMS)
  mv "${work}" "${target}"
  trap - EXIT
  echo "backup: ${target}"
fi
step PURGE_BACKUP ok

# ---- delete --------------------------------------------------------------------
stage=CONTAINERS_RM
for name in "${plan_containers[@]+"${plan_containers[@]}"}"; do docker rm "${name}" >/dev/null; echo "deleted: container ${name}"; done
step CONTAINERS_RM ok
stage=IMAGES_RM
for entry in "${plan_images[@]+"${plan_images[@]}"}"; do docker rmi "${entry% *}" >/dev/null; echo "deleted: image ${entry% *}"; done
step IMAGES_RM ok
stage=VOLUMES_RM
for name in "${plan_volumes[@]+"${plan_volumes[@]}"}"; do docker volume rm "${name}" >/dev/null; echo "deleted: volume ${name}"; done
for entry in "${plan_anon_volumes[@]+"${plan_anon_volumes[@]}"}"; do docker volume rm "${entry%% *}" >/dev/null; echo "deleted: volume ${entry%% *}"; done
step VOLUMES_RM ok
stage=NETWORKS_RM
for name in "${plan_networks[@]+"${plan_networks[@]}"}"; do docker network rm "${name}" >/dev/null; echo "deleted: network ${name}"; done
step NETWORKS_RM ok
stage=PATHS_RM
for path in "${plan_paths[@]+"${plan_paths[@]}"}"; do rm -rf -- "${path}"; echo "deleted: path ${path}"; done
step PATHS_RM ok
stage=UNIT_RM
if ((${#plan_units[@]} > 0)); then
  for path in "${plan_units[@]}"; do rm -rf -- "${path}"; echo "deleted: unit ${path}"; done
  systemctl daemon-reload
  systemctl reset-failed "${old_adb_unit}" >/dev/null 2>&1 || true
fi
step UNIT_RM ok

stage=VERIFY
inventory
left=$((${#plan_containers[@]} + ${#plan_images[@]} + ${#plan_volumes[@]} + ${#plan_anon_volumes[@]} + ${#plan_networks[@]} + ${#plan_paths[@]} + ${#plan_units[@]}))
((left == 0)) || die VERIFY "${left} object(s) are still there; run again with --dry-run to list them"
step VERIFY ok
