# OEM brand

`apply.sh <brand-dir>` reads `brand.json` (`appName`, `androidApplicationId`, `iosBundleId`, `defaultServer`) and `icon.png`. It rewrites the Android label and application id, the iOS display name and bundle id, and copies the icon over the existing launcher images.

Build while the tree is branded, check the apk, then restore:

```bash
bash mobile/tool/brand/apply.sh mobile/tool/brand/example
cd mobile && flutter build apk --debug
aapt dump badging build/app/outputs/flutter-apk/app-debug.apk
bash mobile/tool/brand/apply.sh --restore
```

`--restore` runs `git checkout` on `mobile/android` and `mobile/ios`, which is what leaves those trees clean.
