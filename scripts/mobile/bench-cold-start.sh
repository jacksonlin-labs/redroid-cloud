#!/usr/bin/env bash
# 00 §7: cold start to an interactive device list, p50 over N runs.
#
#   ANDROID_SERIAL=<id> scripts/mobile/bench-cold-start.sh [runs=20]
#
# Preconditions: the App is signed in and App lock is off (00 §7 measures
# "已登录，无生物识别"); the phone is unlocked with the screen on.
# Each run force-stops the App (a real process start), launches it, and reads
# the system's "Fully drawn" line, which the App triggers through
# reportFullyDrawn() once the device list has data (StartupMark). The system
# measures it from the launch intent, so the number includes process creation,
# the Flutter engine, sign-in restore and the first /pool request.
# Prints one JSON object: samplesMs, displayedMs (first frame), p50, p95.
set -euo pipefail

runs="${1:-20}"
pkg=cloud.redroid.mobile
activity="$pkg/.MainActivity"

command -v adb >/dev/null || { echo "adb not found" >&2; exit 2; }
adb get-state >/dev/null

to_ms() {
  # "+1s61ms" → 1061, "+845ms" → 845
  sed -E 's/^\+//; s/^([0-9]+)s([0-9]+)ms$/\1 \2/; s/^([0-9]+)ms$/0 \1/' |
    awk '{ print $1 * 1000 + $2 }'
}

samples=()
displayed=()
for ((run = 1; run <= runs; run++)); do
  adb shell am force-stop "$pkg"
  sleep 1
  adb logcat -c
  adb shell am start -W -n "$activity" >/dev/null
  line=""
  for _ in $(seq 1 60); do
    line="$(adb logcat -d -s ActivityTaskManager:I | grep -m1 "Fully drawn $activity" || true)"
    [[ -n "$line" ]] && break
    sleep 0.5
  done
  if [[ -z "$line" ]]; then
    echo "run $run: no 'Fully drawn' within 30 s — is the App signed in, App lock off, the phone unlocked?" >&2
    exit 1
  fi
  shown="$(adb logcat -d -s ActivityTaskManager:I | grep -m1 "Displayed $activity" | grep -oE '\+[0-9]+s?[0-9]*ms' | head -1)"
  ms="$(grep -oE '\+[0-9]+s?[0-9]*ms' <<<"$line" | head -1 | to_ms)"
  samples+=("$ms")
  displayed+=("$(to_ms <<<"${shown:-+0ms}")")
  echo "run $run: fully drawn ${ms} ms (first frame ${displayed[$((${#displayed[@]} - 1))]} ms)" >&2
  sleep 2
done

join() { local IFS=,; echo "$*"; }
percentile() {
  printf '%s\n' "${samples[@]}" | sort -n |
    awk -v p="$1" '{ v[NR] = $1 } END { i = int((p * NR + 99) / 100); if (i < 1) i = 1; print v[i] }'
}
printf '{"metric":"coldStartToDeviceList","runs":%d,"samplesMs":[%s],"displayedMs":[%s],"p50":%d,"p95":%d}\n' \
  "$runs" "$(join "${samples[@]}")" "$(join "${displayed[@]}")" "$(percentile 50)" "$(percentile 95)"
