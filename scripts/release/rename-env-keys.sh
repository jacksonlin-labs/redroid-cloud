#!/usr/bin/env bash
# Rewrite a pre-1.3.0 bridge.env and api.env to the key names of 03 §10, once.
#
#   bridge.env  STF_BRIDGE_<X>                      -> REDROID_BRIDGE_<X>
#               keys only the STF backend read       -> removed (03 §1.1, SR-T37)
#   api.env     REDROID_CLOUD_STF_BRIDGE_<X>         -> REDROID_CLOUD_BRIDGE_<X>
#               REDROID_CLOUD_STF_CONTROL_LEASE_TIMEOUT_MS,
#               REDROID_CLOUD_STF_SYSTEM_OWNER_*     -> removed
#
# This file and its test are the only places outside docs/ that still name the
# old keys: they are the rename map.
#
# Before it changes a file it copies it, owner and mode kept, to
# <file>.bak-pre-rename (or .bak-pre-rename-<UTC time> when that exists). A
# value is moved byte for byte and never printed; only key names are. When the
# new key is already set its value wins and the old line is dropped. A file
# with nothing left to rename is not touched and gets no backup, so a second
# run changes nothing. Comments are left as they are.
#
# Called by deploy.sh right before it switches `current`; it only works on
# files, so it neither stops nor restarts anything.
#
# Usage: rename-env-keys.sh [--dry-run] [--bridge-env FILE] [--api-env FILE]
# Prints one RC_ENV_RENAME line per action.
set -euo pipefail

dry_run=0
bridge_env=/etc/redroid-cloud/bridge.env
api_env=/etc/redroid-cloud/api.env
while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry-run) dry_run=1 ;;
    --bridge-env) bridge_env="${2:?--bridge-env needs a file}"; shift ;;
    --api-env) api_env="${2:?--api-env needs a file}"; shift ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
  shift
done

# awk program: reads the file twice (first pass collects the keys present).
# The rename rules come in as -v variables:
#   from_prefix / to_prefix   prefix rename
#   retired                   space-separated keys to drop
# Rewritten content goes to stdout, one action per line to the file in `actions`.
rewrite() {
  awk -v from_prefix="$2" -v to_prefix="$3" -v retired="$4" -v actions="$5" '
    function key_of(line,   m) {
      if (match(line, /^[ \t]*[A-Za-z_][A-Za-z0-9_]*=/) == 0) return ""
      m = substr(line, RSTART, RLENGTH - 1)
      sub(/^[ \t]+/, "", m)
      return m
    }
    BEGIN {
      n = split(retired, list, " ")
      for (i = 1; i <= n; i++) drop[list[i]] = 1
    }
    FNR == NR { k = key_of($0); if (k != "") present[k] = 1; next }
    {
      k = key_of($0)
      if (k == "") { print; next }
      if (k in drop) {
        if (!(k in logged)) { print "drop " k > actions; logged[k] = 1 }
        next
      }
      if (index(k, from_prefix) == 1) {
        target = to_prefix substr(k, length(from_prefix) + 1)
        if (target in present) {
          if (!(k in logged)) { print "keep " target " drop " k > actions; logged[k] = 1 }
          next
        }
        if (!(k in logged)) { print "rename " k " " target > actions; logged[k] = 1 }
        print target substr($0, index($0, "=") )
        next
      }
      print
    }
  ' "$1" "$1"
}

process() {
  local file="$1" from_prefix="$2" to_prefix="$3" retired="$4"
  local name next backup
  name="$(basename "${file}")"
  [[ -f "${file}" ]] || { echo "missing ${file}" >&2; exit 1; }
  # The action list holds key names only. The rewritten file holds values, so
  # it is made next to the original, never in a shared temporary directory.
  actions="$(mktemp)"
  next="${file}.rc-rename"
  if [[ "${dry_run}" == 1 ]]; then
    rewrite "${file}" "${from_prefix}" "${to_prefix}" "${retired}" "${actions}" \
      >/dev/null
  else
    rm -f "${next}"
    # The copy keeps owner, group and mode; truncating it keeps them too.
    cp -p "${file}" "${next}"
    pending="${next}"
    rewrite "${file}" "${from_prefix}" "${to_prefix}" "${retired}" "${actions}" \
      >"${next}"
  fi
  if [[ ! -s "${actions}" ]]; then
    echo "RC_ENV_RENAME ${name} unchanged"
    rm -f "${actions}" "${next}"
    actions="" pending=""
    return
  fi
  while IFS= read -r action; do
    echo "RC_ENV_RENAME ${name} ${action}"
  done <"${actions}"
  rm -f "${actions}"
  actions=""
  if [[ "${dry_run}" == 1 ]]; then
    echo "RC_ENV_RENAME ${name} dry-run, not written"
    return
  fi
  backup="${file}.bak-pre-rename"
  [[ ! -e "${backup}" ]] || backup="${backup}-$(date -u +%Y%m%dT%H%M%SZ)"
  [[ ! -e "${backup}" ]] || { echo "backup exists: ${backup}" >&2; exit 1; }
  cp -p "${file}" "${backup}"
  echo "RC_ENV_RENAME ${name} backup ${backup}"
  mv -f "${next}" "${file}"
  pending=""
  echo "RC_ENV_RENAME ${name} written"
}

actions=""
pending=""
cleanup() {
  [[ -z "${actions}" ]] || rm -f "${actions}"
  [[ -z "${pending}" ]] || rm -f "${pending}"
}
trap cleanup EXIT

process "${bridge_env}" STF_BRIDGE_ REDROID_BRIDGE_ \
  "STF_BRIDGE_STF_URL STF_BRIDGE_ADMIN_TOKEN STF_BRIDGE_STF_TIMEOUT_MS STF_BRIDGE_GET_ATTEMPTS STF_BRIDGE_CIRCUIT_FAILURES STF_BRIDGE_CIRCUIT_COOLDOWN_MS STF_BRIDGE_SECRET_DIR STF_BRIDGE_SHELL_MODE STF_BRIDGE_NATIVE_GROUPS STF_BRIDGE_LEASE_MODE"
process "${api_env}" REDROID_CLOUD_STF_BRIDGE_ REDROID_CLOUD_BRIDGE_ \
  "REDROID_CLOUD_STF_CONTROL_LEASE_TIMEOUT_MS REDROID_CLOUD_STF_SYSTEM_OWNER_EMAIL REDROID_CLOUD_STF_SYSTEM_OWNER_NAME"
