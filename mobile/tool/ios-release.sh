#!/usr/bin/env bash
# Build a signed iOS IPA (MC-T38; distribution steps in
# docs/mobile/commercial/reports/ios-distribution.md).
#
#   RC_IOS_TEAM_ID=<10-char team id> mobile/tool/ios-release.sh [method]
#
# method (default app-store-connect):
#   app-store-connect  TestFlight and the Apple Business Manager Custom App;
#                      needs an "Apple Distribution" certificate in the keychain
#   release-testing    ad hoc install on registered devices (Apple Distribution)
#   debugging          development-signed IPA for the team's own devices
#                      (Apple Development) — what the LAN acceptance uses
#
# Signing is automatic (-allowProvisioningUpdates); Xcode must be signed in to
# an account of that team. Without a matching certificate the script stops
# before building, with the reason, and exits 3.
# Last line on stdout: RC_IOS_IPA=<path>.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

method="${1:-app-store-connect}"
team="${RC_IOS_TEAM_ID:-}"

case "$method" in
  app-store-connect | release-testing) wanted_cert="Apple Distribution" ;;
  debugging) wanted_cert="Apple Development" ;;
  *)
    echo "unknown method: ${method} (app-store-connect | release-testing | debugging)" >&2
    exit 2
    ;;
esac

if [[ ! "$team" =~ ^[A-Z0-9]{10}$ ]]; then
  echo "RC_IOS_TEAM_ID must be the 10-character Apple team id (Xcode → Settings → Accounts)" >&2
  exit 2
fi

command -v xcodebuild >/dev/null || {
  echo "xcodebuild not found; install Xcode" >&2
  exit 2
}

# The certificate's OU is the team id; match both, or signing fails late and
# unclearly inside xcodebuild.
identities="$(security find-identity -v -p codesigning 2>/dev/null || true)"
match=""
while IFS= read -r name; do
  [[ -z "$name" ]] && continue
  ou="$(security find-certificate -c "$name" -p 2>/dev/null |
    openssl x509 -noout -subject 2>/dev/null |
    sed -n 's/.*OU *= *\([A-Z0-9]\{10\}\).*/\1/p')"
  if [[ "$ou" == "$team" ]]; then
    match="$name"
    break
  fi
done < <(sed -n "s/.*\"\(${wanted_cert}: [^\"]*\)\".*/\1/p" <<<"$identities")
if [[ -z "$match" ]]; then
  echo "no \"${wanted_cert}\" certificate for team ${team} in the keychain." >&2
  echo "Create one in Xcode → Settings → Accounts → Manage Certificates (the account holder must allow it)." >&2
  exit 3
fi
echo "signing with: ${match}" >&2

spec="$(sed -n 's/^version:[[:space:]]*//p' pubspec.yaml)"
if [[ ! "$spec" =~ ^([0-9]+\.[0-9]+\.[0-9]+)\+([1-9][0-9]*)$ ]]; then
  echo "pubspec.yaml version must be major.minor.patch+build, got: ${spec}" >&2
  exit 1
fi

[[ -s assets/tls/platform-ca.pem ]] || {
  echo "assets/tls/platform-ca.pem is missing; run tool/fetch-ca.sh first" >&2
  exit 1
}

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
plist="$work/ExportOptions.plist"
cat >"$plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>method</key><string>${method}</string>
  <key>teamID</key><string>${team}</string>
  <key>signingStyle</key><string>automatic</string>
  <key>uploadSymbols</key><true/>
  <key>manageAppVersionAndBuildNumber</key><false/>
</dict>
</plist>
EOF
plutil -lint "$plist" >&2

# flutter build ipa takes the team from the project; pass it through the
# environment Xcode reads instead of editing project.pbxproj.
rm -rf "$ROOT/build/ios/ipa"
DEVELOPMENT_TEAM="$team" flutter build ipa --release \
  --export-options-plist="$plist" >&2

ipa="$(find "$ROOT/build/ios/ipa" -maxdepth 1 -name '*.ipa' 2>/dev/null | head -1)"
[[ -f "$ipa" ]] || {
  echo "no IPA under build/ios/ipa" >&2
  exit 1
}
echo "RC_IOS_IPA=$ipa"
