#!/bin/bash
set -euo pipefail

root="$(cd "$(dirname "$0")/../../.." && pwd)"
mobile="$root/mobile"

restore() {
  git -C "$root" checkout -- mobile/android mobile/ios
}

if [[ "${1:-}" == "--restore" ]]; then
  restore
  exit 0
fi

brand_dir="$(cd "${1:?brand directory}" && pwd)"
python3 - "$brand_dir/brand.json" "$mobile" <<'PY'
import json, pathlib, sys
spec = json.loads(pathlib.Path(sys.argv[1]).read_text())
mobile = pathlib.Path(sys.argv[2])
name = spec["appName"]
android_id = spec["androidApplicationId"]
ios_id = spec["iosBundleId"]
if not name or not android_id or not ios_id:
    raise SystemExit("brand.json is missing a name or id")

gradle = mobile / "android/app/build.gradle.kts"
text = gradle.read_text()
old = text.split('applicationId = "')[1].split('"')[0]
text = text.replace(f'applicationId = "{old}"', f'applicationId = "{android_id}"', 1)
gradle.write_text(text)

manifest = mobile / "android/app/src/main/AndroidManifest.xml"
manifest.write_text(
    manifest.read_text().replace('android:label="云手机"', f'android:label="{name}"', 1)
)

plist = mobile / "ios/Runner/Info.plist"
plist_text = plist.read_text()
plist_text = plist_text.replace(
    "<key>CFBundleDisplayName</key>\n\t<string>云手机</string>",
    f"<key>CFBundleDisplayName</key>\n\t<string>{name}</string>",
    1,
)
plist_text = plist_text.replace("<string>cloud.redroid.mobile</string>", f"<string>{ios_id}</string>", 1)
plist.write_text(plist_text)

pbx = mobile / "ios/Runner.xcodeproj/project.pbxproj"
pbx.write_text(pbx.read_text().replace("cloud.redroid.mobile", ios_id))

icon = pathlib.Path(sys.argv[1]).parent / "icon.png"
if icon.exists():
    # The default icon is adaptive (mipmap-anydpi-v26), which Android prefers
    # over any PNG; a brand icon replaces it (restored by --restore).
    (mobile / "android/app/src/main/res/mipmap-anydpi-v26/ic_launcher.xml").unlink()
    for path in (mobile / "android/app/src/main/res").glob("mipmap-*/ic_launcher.png"):
        path.write_bytes(icon.read_bytes())
    for path in (mobile / "ios/Runner/Assets.xcassets/AppIcon.appiconset").glob("*.png"):
        path.write_bytes(icon.read_bytes())
PY
