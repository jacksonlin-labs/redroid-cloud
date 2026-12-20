#!/usr/bin/env bash
# Build the one release APK that ships in the platform bundle.
#
# A single arm64 APK, not --split-per-abi: split builds add 1000 * ABI to the
# versionCode (arm64 → 2000 + build), while the in-app update compares the
# installed versionCode with manifest.buildNumber, so a split build never sees
# a newer release. Here versionCode == the build number in pubspec.yaml.
#
# stdout (last three lines) is shell-assignable for scripts/release/pack.sh:
#   RC_MOBILE_APK=… RC_MOBILE_VERSION=… RC_MOBILE_BUILD=…
#
#   tool/build-apk.sh            build for one deployment: bundles that
#                                deployment's CA (assets/tls/platform-ca.pem,
#                                from tool/fetch-ca.sh) and prefills its address
#                                from RC_DEFAULT_SERVER
#   tool/build-apk.sh --public   the generic build published on GitHub: no
#                                bundled CA, no prefilled address (users pair by
#                                QR code), signed with the release key named by
#                                RC_ANDROID_SIGNING (a properties file outside
#                                the repository)
#
# tool/local.env (gitignored) is sourced when present, for a maintainer's own
# RC_DEFAULT_SERVER / REDROID_LAN_HOST / REDROID_TLS_REMOTE.
set -euo pipefail

public=false
case "${1:-}" in
  --public) public=true ;;
  "") ;;
  *)
    echo "usage: tool/build-apk.sh [--public]" >&2
    exit 2
    ;;
esac

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

spec="$(sed -n 's/^version:[[:space:]]*//p' pubspec.yaml)"
if [[ ! "$spec" =~ ^([0-9]+\.[0-9]+\.[0-9]+)\+([1-9][0-9]*)$ ]]; then
  echo "pubspec.yaml version must be major.minor.patch+build, got: ${spec}" >&2
  exit 1
fi
version="${BASH_REMATCH[1]}"
build="${BASH_REMATCH[2]}"

ca=assets/tls/platform-ca.pem
defines=()
if $public; then
  [[ -n "${RC_ANDROID_SIGNING:-}" && -f "${RC_ANDROID_SIGNING}" ]] || {
    echo "--public needs RC_ANDROID_SIGNING=<release signing properties file>" >&2
    exit 1
  }
  # Never ship a deployment's CA in the public build: set it aside meanwhile.
  if [[ -e "$ca" ]]; then
    aside="$(mktemp -d)"
    mv "$ca" "$aside/"
    trap 'mv "$aside/platform-ca.pem" "$ROOT/$ca"; rmdir "$aside"' EXIT
  fi
else
  [[ -f tool/local.env ]] && source tool/local.env
  [[ -s "$ca" ]] || {
    echo "$ca is missing; run tool/fetch-ca.sh first (or build --public)" >&2
    exit 1
  }
  [[ -n "${RC_DEFAULT_SERVER:-}" ]] && defines+=("--dart-define=RC_DEFAULT_SERVER=${RC_DEFAULT_SERVER}")
  unset RC_ANDROID_SIGNING
fi

flutter build apk --release --target-platform android-arm64 ${defines[@]+"${defines[@]}"} >&2

apk="$ROOT/build/app/outputs/flutter-apk/app-release.apk"
[[ -f "$apk" ]] || {
  echo "missing $apk" >&2
  exit 1
}

aapt2="$(ls -d "${ANDROID_HOME:-$HOME/Library/Android/sdk}"/build-tools/*/aapt2 2>/dev/null | sort -V | tail -1)"
[[ -x "$aapt2" ]] || {
  echo "aapt2 not found under \$ANDROID_HOME/build-tools" >&2
  exit 1
}
badging="$("$aapt2" dump badging "$apk")"
badging="${badging%%$'\n'*}"
code="$(sed -n "s/.* versionCode='\([0-9]*\)'.*/\1/p" <<<"$badging")"
name="$(sed -n "s/.* versionName='\([^']*\)'.*/\1/p" <<<"$badging")"
if [[ "$code" != "$build" || "$name" != "$version" ]]; then
  echo "APK reports ${name} (${code}), pubspec says ${version} (${build})" >&2
  exit 1
fi
abis="$(unzip -Z1 "$apk" 'lib/*' | cut -d/ -f2 | sort -u | tr '\n' ' ')"
if [[ "$abis" != "arm64-v8a " ]]; then
  echo "expected only arm64-v8a native libs, found: ${abis}" >&2
  exit 1
fi

echo "RC_MOBILE_APK=$apk"
echo "RC_MOBILE_VERSION=$version"
echo "RC_MOBILE_BUILD=$build"
