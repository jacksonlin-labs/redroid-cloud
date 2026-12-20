#!/usr/bin/env bash
# SR-T5 / J4 · Remote ADB smoke from a workstation, through the endpoint the
# platform hands out (POST /api/v1/control-sessions/{id}/remote-adb).
#
#   ADB=<path to adb> remote-adb-smoke.sh <host:port> [rounds=20] [apk]
#
# Each round: connect, wait for "device", `shell echo`, push 100 MB to
# /data/local/tmp and compare the size, install the APK if given (and
# uninstall it), disconnect. The workstation's adb key must be registered on
# the platform first (baseline.mjs does that). Prints one line per round and a
# final `RC_SR_ADB_SUMMARY {json}`; nothing it prints carries device content.
set -euo pipefail

endpoint="${1:?usage: remote-adb-smoke.sh <host:port> [rounds] [apk]}"
rounds="${2:-20}"
apk="${3:-}"
adb="${ADB:-adb}"

if ! [[ "$endpoint" =~ ^[A-Za-z0-9.-]+:[0-9]{2,5}$ ]]; then
  echo "endpoint must be host:port" >&2
  exit 2
fi
if ! [[ "$rounds" =~ ^[0-9]+$ ]] || [ "$rounds" -lt 1 ]; then
  echo "rounds must be a positive integer" >&2
  exit 2
fi

work="$(mktemp -d)"
trap 'rm -rf "$work"; "$adb" disconnect "$endpoint" >/dev/null 2>&1 || true' EXIT
blob="$work/sr-100m.bin"
head -c $((100 * 1024 * 1024)) /dev/urandom >"$blob"
blob_size="$(wc -c <"$blob" | tr -d ' ')"
remote="/data/local/tmp/sr-remote-adb-100m.bin"
package=""
if [ -n "$apk" ]; then
  package="$(basename "$apk" .apk)"
  case "$package" in
    parity*) package="cloud.redroid.parity" ;;
    *) package="" ;;
  esac
fi

ms() { perl -MTime::HiRes=time -e 'printf "%d\n", time*1000'; }

ok=0
failed=0
connect_ms=()
push_ms=()
install_ms=()
for round in $(seq 1 "$rounds"); do
  status="ok"
  reason=""
  "$adb" disconnect "$endpoint" >/dev/null 2>&1 || true
  started="$(ms)"
  # STF checks the key asynchronously, so `adb connect` itself reports
  # "failed to authenticate" and the device turns from unauthorized to device
  # a moment later; success is the state, not connect's message.
  connect_out="$("$adb" connect "$endpoint" 2>&1 || true)"
  case "$connect_out" in
    *"connected to"* | *"failed to authenticate"*) ;;
    *) status="fail"; reason="connect" ;;
  esac
  state=""
  if [ "$status" = ok ]; then
    for _ in $(seq 1 40); do
      state="$("$adb" -s "$endpoint" get-state 2>/dev/null || true)"
      [ "$state" = device ] && break
      sleep 0.25
    done
    [ "$state" = device ] || { status="fail"; reason="state ${state:-none}"; }
  fi
  connected="$(ms)"
  if [ "$status" = ok ]; then
    marker="sr-$round-$RANDOM"
    [ "$("$adb" -s "$endpoint" shell echo "$marker" | tr -d '\r')" = "$marker" ] ||
      { status="fail"; reason="shell"; }
  fi
  pushed_at=0
  if [ "$status" = ok ]; then
    push_started="$(ms)"
    if "$adb" -s "$endpoint" push "$blob" "$remote" >/dev/null 2>&1; then
      pushed_at="$(ms)"
      size="$("$adb" -s "$endpoint" shell stat -c %s "$remote" | tr -d '\r')"
      [ "$size" = "$blob_size" ] || { status="fail"; reason="push size $size"; }
      push_ms+=($((pushed_at - push_started)))
    else
      status="fail"; reason="push"
    fi
    "$adb" -s "$endpoint" shell rm -f "$remote" >/dev/null 2>&1 || true
  fi
  if [ "$status" = ok ] && [ -n "$apk" ]; then
    install_started="$(ms)"
    if "$adb" -s "$endpoint" install -r "$apk" 2>&1 | grep -q '^Success'; then
      install_ms+=($(($(ms) - install_started)))
      [ -n "$package" ] && "$adb" -s "$endpoint" uninstall "$package" >/dev/null 2>&1 || true
    else
      status="fail"; reason="install"
    fi
  fi
  "$adb" disconnect "$endpoint" >/dev/null 2>&1 || true
  if [ "$status" = ok ]; then
    ok=$((ok + 1))
    connect_ms+=($((connected - started)))
  else
    failed=$((failed + 1))
  fi
  echo "round $round $status${reason:+ ($reason)} connect $((connected - started)) ms"
done

join() { local IFS=,; echo "$*"; }
printf 'RC_SR_ADB_SUMMARY {"rounds":%d,"ok":%d,"failed":%d,"pushBytes":%d,"connectMs":[%s],"push100MbMs":[%s],"installMs":[%s]}\n' \
  "$rounds" "$ok" "$failed" "$blob_size" "$(join "${connect_ms[@]+"${connect_ms[@]}"}")" \
  "$(join "${push_ms[@]+"${push_ms[@]}"}")" "$(join "${install_ms[@]+"${install_ms[@]}"}")"
[ "$failed" -eq 0 ]
