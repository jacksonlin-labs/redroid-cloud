#!/usr/bin/env bash
# Builds the parity test APK `cloud.redroid.parity` with the Android SDK on the
# operator's machine: no code (`hasCode=false`), debuggable (so `run-as` can
# write app data for the clear-data check), one launcher activity backed by the
# framework's own `android.app.Activity`, and optionally a stored (uncompressed)
# asset that pads it to a given size for the 30 MB install journey (J2).
#
#   scripts/stf-retirement/build-test-apk.sh <out.apk> [pad-megabytes]
#
# Needs ANDROID_HOME (default ~/Library/Android/sdk) with build-tools and a
# platform. Signs with ~/.android/debug.keystore, creating it if absent, so
# repeated builds keep one signature and `pm install -r` keeps working.
set -euo pipefail

out="${1:?usage: build-test-apk.sh <out.apk> [pad-megabytes]}"
pad_mb="${2:-0}"
[[ "${pad_mb}" =~ ^[0-9]{1,3}$ ]] || { echo "pad-megabytes must be 0-999" >&2; exit 2; }
sdk="${ANDROID_HOME:-${HOME}/Library/Android/sdk}"
build_tools="$(ls -d "${sdk}"/build-tools/* | sort -V | tail -n 1)"
platform="$(ls -d "${sdk}"/platforms/android-* | sort -V | tail -n 1)"
[[ -x "${build_tools}/aapt2" && -f "${platform}/android.jar" ]] || {
  echo "Android SDK build-tools / platform not found under ${sdk}" >&2
  exit 1
}

work="$(mktemp -d)"
trap 'rm -rf "${work}"' EXIT
mkdir -p "${work}/res/values" "${work}/assets"
cat >"${work}/AndroidManifest.xml" <<'XML'
<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android"
    package="cloud.redroid.parity"
    android:versionCode="1"
    android:versionName="1.0">
  <uses-sdk android:minSdkVersion="24" android:targetSdkVersion="34" />
  <application android:hasCode="false" android:debuggable="true" android:label="@string/app_name">
    <activity android:name="android.app.Activity" android:exported="true">
      <intent-filter>
        <action android:name="android.intent.action.MAIN" />
        <category android:name="android.intent.category.LAUNCHER" />
      </intent-filter>
    </activity>
  </application>
</manifest>
XML
cat >"${work}/res/values/strings.xml" <<'XML'
<?xml version="1.0" encoding="utf-8"?>
<resources><string name="app_name">SR Parity</string></resources>
XML
if [[ "${pad_mb}" -gt 0 ]]; then
  head -c "$((pad_mb * 1024 * 1024))" /dev/urandom >"${work}/assets/pad.bin"
fi

"${build_tools}/aapt2" compile --dir "${work}/res" -o "${work}/res.zip"
"${build_tools}/aapt2" link -o "${work}/unsigned.apk" -I "${platform}/android.jar" \
  --manifest "${work}/AndroidManifest.xml" -A "${work}/assets" -0 bin "${work}/res.zip"
"${build_tools}/zipalign" -f -p 4 "${work}/unsigned.apk" "${work}/aligned.apk"

keystore="${HOME}/.android/debug.keystore"
if [[ ! -f "${keystore}" ]]; then
  mkdir -p "$(dirname "${keystore}")"
  keytool -genkeypair -keystore "${keystore}" -storepass android -keypass android \
    -alias androiddebugkey -keyalg RSA -keysize 2048 -validity 10000 \
    -dname "CN=Android Debug,O=Android,C=US" >/dev/null
fi
"${build_tools}/apksigner" sign --ks "${keystore}" --ks-pass pass:android \
  --key-pass pass:android --ks-key-alias androiddebugkey \
  --out "${out}" "${work}/aligned.apk"
"${build_tools}/apksigner" verify "${out}"
echo "RC_SR_TEST_APK ${out} $(wc -c <"${out}" | tr -d ' ') bytes package=cloud.redroid.parity"
