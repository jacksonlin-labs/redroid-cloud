#!/usr/bin/env bash
# Rebuilds the two minimal APK fixtures for apk-manifest.test.ts (SR-T11):
#   manifest-deflate.apk  AndroidManifest.xml deflated (aapt2's default)
#   manifest-stored.apk   the same entries repacked uncompressed (zip -0)
# Both declare package cloud.redroid.fixture and are unsigned: only the ZIP
# and binary-XML layout matter to the parser. Needs the Android SDK
# (ANDROID_HOME, default ~/Library/Android/sdk).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
sdk="${ANDROID_HOME:-${HOME}/Library/Android/sdk}"
build_tools="$(ls -d "${sdk}"/build-tools/* | sort -V | tail -n 1)"
platform="$(ls -d "${sdk}"/platforms/android-* | sort -V | tail -n 1)"
work="$(mktemp -d)"
trap 'rm -rf "${work}"' EXIT
mkdir -p "${work}/res/values"
cat >"${work}/AndroidManifest.xml" <<'XML'
<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android"
    package="cloud.redroid.fixture" android:versionCode="7" android:versionName="1.7">
  <uses-sdk android:minSdkVersion="24" android:targetSdkVersion="34" />
  <application android:hasCode="false" android:label="@string/app_name" />
</manifest>
XML
cat >"${work}/res/values/strings.xml" <<'XML'
<?xml version="1.0" encoding="utf-8"?>
<resources><string name="app_name">Fixture</string></resources>
XML
"${build_tools}/aapt2" compile --dir "${work}/res" -o "${work}/res.zip"
"${build_tools}/aapt2" link -o "${here}/manifest-deflate.apk" -I "${platform}/android.jar" \
  --manifest "${work}/AndroidManifest.xml" "${work}/res.zip"
# aapt2 always deflates AndroidManifest.xml, so the stored variant is a repack.
mkdir -p "${work}/stored"
(cd "${work}/stored" && unzip -q "${here}/manifest-deflate.apk" && rm -f "${here}/manifest-stored.apk" &&
  zip -q -0 -X "${here}/manifest-stored.apk" AndroidManifest.xml resources.arsc)
"${build_tools}/aapt2" dump packagename "${here}/manifest-deflate.apk"
"${build_tools}/aapt2" dump packagename "${here}/manifest-stored.apk"
