#!/usr/bin/env bash
#
# Builds redroid-cloud/redroid:<version>-identity-r<revision> from a published
# reDroid image.
#
# Run it on the Docker host that will use the result. There is no registry in
# this deployment; the image is built where it runs, the same way the STF image
# is.

set -euo pipefail

MAGISK_VERSION="${MAGISK_VERSION:-v30.7}"
MAGISK_SHA256="${MAGISK_SHA256:-e0d32d2123532860f97123d927b1bb86c4e08e6fd8a48bfc6b5bee0afae9ebd5}"
REVISION="${REVISION:-1}"

# MindTheGapps, pinned. The official org publishes x86_64 only up to 13.0.0 -
# 14 and later exist for arm64 only - so this default is for an x86_64 host
# building Android 13. Override both variables together for anything else; the
# full per-architecture, per-release matrix lives in
# internal/imagebuild/payloads.go, which is what the console builds from, and
# docs/platform/13-GMS与GooglePlay支持.md 3.1.1 explains the shape.
#
# Android 14 on an x86_64 host: there is no x86_64 payload, but reDroid 14
# ships /system/lib64/libndk_translation.so and the arm64 payload runs through
# it (re-verified 2026-09-17, 13章 8.2 - the console does the same). Set both
# variables to 14.0.0-arm64 and keep --arch x86_64; the Magisk applet still
# runs natively:
#   GAPPS_URL=https://github.com/MindTheGapps/14.0.0-arm64/releases/download/MindTheGapps-14.0.0-arm64-20250203_200051/MindTheGapps-14.0.0-arm64-20250203_200051.zip
#   GAPPS_SHA256=6e1c3616862ce5b33e2b96074f86ae846eb1351a26a980e1ed140f8a7e7a4fd6
# Whether a base carries the library is a fact about its files, not its
# properties: ask the Controller, GET /api/v1/catalog/gms-payloads?base=...
GAPPS_URL="${GAPPS_URL:-https://github.com/MindTheGapps/13.0.0-x86_64/releases/download/MindTheGapps-13.0.0-x86_64-20231025_201203/MindTheGapps-13.0.0-x86_64-20231025_201203.zip}"
GAPPS_SHA256="${GAPPS_SHA256:-2076179bcb6f30e78853d52cf70a4bd1d27502c3852332195e5356816cddfdd9}"

usage() {
    cat >&2 <<'USAGE'
用法：build.sh --base <镜像@sha256:...> --version <安卓版本> [--arch x86_64|arm64-v8a] [--with-gms]

  --base      必须是固定 digest 的 reDroid 镜像引用
  --version   产物 tag 里的版本段，例如 14.0.0
  --arch      APK 内取哪个架构的 magisk，默认按宿主推断
  --with-gms  在身份镜像之上再叠一层 GMS，额外产出 <版本>-identity-gms-r<修订号>

环境变量：MAGISK_VERSION、MAGISK_SHA256、GAPPS_URL、GAPPS_SHA256、REVISION

带 GMS 的镜像仅限内部使用：MindTheGapps 再分发 Google 专有应用，本项目没有 GMS
授权。不得推送到任何公开 registry，不得交付第三方。
USAGE
    exit 2
}

# Prints the catalog entry for an image that was just built.
#
# The Controller pins images by digest, and this host keeps its images in the
# containerd store, so a locally built image has a real RepoDigest and
# `docker create <name>@sha256:...` resolves it. That is what makes a self-built
# image usable at all - without it the catalog could only ever hold something
# pulled from a registry.
catalog_entry() {
    local tag="$1" identity_layer="$2"
    local digest api_level catalog_id
    # Catalog ids are opaque, like instance ids: a name that describes the
    # content goes stale when a rebuild changes it. The tag goes into "name".
    catalog_id="image-$(cat /proc/sys/kernel/random/uuid)"
    digest="$(docker image inspect "$tag" --format '{{index .RepoDigests 0}}' 2>/dev/null || true)"
    if [ -z "$digest" ]; then
        echo "  （取不到 RepoDigest，这台宿主可能没用 containerd 镜像存储）" >&2
        return
    fi
    case "$VERSION" in
        13*) api_level=33 ;;
        14*) api_level=34 ;;
        15*) api_level=35 ;;
        16*) api_level=36 ;;
        *) api_level=0 ;;
    esac
    cat >&2 <<ENTRY

把它加入「Redroid 镜像」目录（控制台「镜像实例 → Redroid镜像 → 手工添加」，
或 PUT /api/v1/controller/catalog/images/<id>）：

{
  "id": "${catalog_id}",
  "name": "${tag}",
  "androidRelease": "${VERSION%%.*}",
  "apiLevel": ${api_level},
  "imageDigest": "${digest}",
  "architecture": "amd64",
  "hasIdentityLayer": ${identity_layer},
  "status": "testing"
}

status 先给 testing；单实例验证过再改 approved。hasIdentityLayer 无法从 digest
推断，只能这样声明——它决定含空格的画像能不能用在这个镜像上。
ENTRY
}

BASE=""
VERSION=""
ARCH=""
WITH_GMS=0
while [ $# -gt 0 ]; do
    case "$1" in
        --base) BASE="${2:-}"; shift 2 ;;
        --version) VERSION="${2:-}"; shift 2 ;;
        --arch) ARCH="${2:-}"; shift 2 ;;
        --with-gms) WITH_GMS=1; shift ;;
        -h | --help) usage ;;
        *) echo "未知参数 $1" >&2; usage ;;
    esac
done

[ -n "$BASE" ] && [ -n "$VERSION" ] || usage

# A floating tag would make the result unreproducible and, worse, silently
# different from the image the catalog approved.
case "$BASE" in
    *@sha256:*) ;;
    *) echo "--base 必须固定 digest，收到 $BASE" >&2; exit 1 ;;
esac

if [ -z "$ARCH" ]; then
    case "$(uname -m)" in
        x86_64) ARCH="x86_64" ;;
        aarch64 | arm64) ARCH="arm64-v8a" ;;
        *) echo "无法推断架构，请用 --arch 指定" >&2; exit 1 ;;
    esac
fi

HERE="$(cd "$(dirname "$0")" && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

APK="$WORK/magisk.apk"
URL="https://github.com/topjohnwu/Magisk/releases/download/${MAGISK_VERSION}/Magisk-${MAGISK_VERSION}.apk"
echo "拉取 Magisk ${MAGISK_VERSION} …" >&2
curl -sSL --fail --max-time 300 -o "$APK" "$URL"

ACTUAL="$(sha256sum "$APK" | cut -d' ' -f1)"
if [ "$ACTUAL" != "$MAGISK_SHA256" ]; then
    echo "Magisk APK 校验失败：期望 $MAGISK_SHA256，实际 $ACTUAL" >&2
    exit 1
fi

# Only the magisk binary is taken. The manager APK, magiskinit, magiskboot,
# magiskpolicy and busybox are all part of a root install we deliberately do not
# do: the one applet we need is resetprop, and every extra file would be another
# thing for an app to find.
echo "从 APK 取出 lib/${ARCH}/libmagisk.so …" >&2
python3 - "$APK" "$ARCH" "$HERE/magisk" <<'PY'
import sys, zipfile
apk, arch, out = sys.argv[1:4]
with zipfile.ZipFile(apk) as archive:
    with open(out, "wb") as target:
        target.write(archive.read(f"lib/{arch}/libmagisk.so"))
PY
chmod 0755 "$HERE/magisk"

# The base's own gralloc.gbm.so, patched per gralloc-patch.json - the same
# file and the same checks the console build uses (internal/imagebuild). A base
# whose library the patch was not written for stops the build here.
echo "修补 gralloc.gbm.so …" >&2
GRALLOC_PATH="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["path"])' "$HERE/gralloc-patch.json")"
PROBE="$(docker create --network none "$BASE" /probe)"
docker cp "$PROBE:$GRALLOC_PATH" "$WORK/gralloc.gbm.so"
docker rm -f "$PROBE" >/dev/null
mkdir -p "$HERE/gralloc"
python3 - "$HERE/gralloc-patch.json" "$WORK/gralloc.gbm.so" "$HERE/gralloc/gralloc.gbm.so" <<'PY'
import hashlib, json, sys
spec_path, source, target = sys.argv[1:4]
spec = json.load(open(spec_path))
data = bytearray(open(source, "rb").read())
if hashlib.sha256(data).hexdigest() in {known["sha256"] for known in spec.get("unpatched", [])}:
    open(target, "wb").write(data)
    sys.exit(0)
if hashlib.sha256(data).hexdigest() != spec["inputSha256"]:
    sys.exit("gralloc.gbm.so 不是补丁针对的版本（sha256 %s），先在 gralloc-patch.json 为它写补丁" % hashlib.sha256(data).hexdigest())
for site in spec["patches"]:
    offset, old, new = site["offset"], bytes.fromhex(site["old"]), bytes.fromhex(site["new"])
    if data[offset:offset + len(old)] != old:
        sys.exit("gralloc.gbm.so 偏移 %d 处的字节不符" % offset)
    data[offset:offset + len(new)] = new
if hashlib.sha256(data).hexdigest() != spec["outputSha256"]:
    sys.exit("修补后的 gralloc.gbm.so 校验失败")
open(target, "wb").write(data)
PY
chmod 0644 "$HERE/gralloc/gralloc.gbm.so"

TAG="redroid-cloud/redroid:${VERSION}-identity-r${REVISION}"
echo "构建 ${TAG} …" >&2
# The classic builder, like the GMS step below. BuildKit resolves a
# digest-pinned FROM against the registry even when that exact image is already
# in the local store - a HEAD to registry-1.docker.io that fails on a host
# without reach to Docker Hub, which is the host this script is meant to run on.
# The Dockerfile says as much in its own header, and the build genuinely needs
# no connectivity: every base is pulled ahead of time.
# --no-cache: the classic builder's COPY cache ignores mtime, so a layer a
# console build left behind (files dated 1970, GmsCore never starts - 13章 8.2)
# would be reused for a byte-identical payload.
DOCKER_BUILDKIT=0 docker build --no-cache \
    --build-arg "BASE=${BASE}" \
    -t "$TAG" \
    -f "$HERE/Dockerfile" \
    "$HERE"

rm -f "$HERE/magisk"
rm -rf "$HERE/gralloc"

echo >&2
echo "已构建 ${TAG}" >&2
catalog_entry "$TAG" true

if [ "$WITH_GMS" = "1" ]; then
    GAPPS_ZIP="$WORK/gapps.zip"
    echo >&2
    echo "拉取 MindTheGapps …" >&2
    curl -sSL --fail --max-time 900 -o "$GAPPS_ZIP" "$GAPPS_URL"
    ACTUAL_GAPPS="$(sha256sum "$GAPPS_ZIP" | cut -d' ' -f1)"
    if [ "$ACTUAL_GAPPS" != "$GAPPS_SHA256" ]; then
        echo "GApps 校验失败：期望 $GAPPS_SHA256，实际 $ACTUAL_GAPPS" >&2
        exit 1
    fi

    # Only the payload. META-INF, the bundled toybox and the installer script
    # are recovery scaffolding for flashing a real handset, and none of it has
    # any business inside an image.
    rm -rf "$HERE/gapps"
    mkdir -p "$HERE/gapps"
    echo "展开 system/product 与 system/system_ext …" >&2
    python3 "$HERE/extract-gapps.py" "$GAPPS_ZIP" "$HERE/gapps"

    GMS_TAG="redroid-cloud/redroid:${VERSION}-identity-gms-r${REVISION}"
    echo "构建 ${GMS_TAG} …" >&2
    DOCKER_BUILDKIT=0 docker build --no-cache \
        --build-arg "BASE=${TAG}" \
        -t "$GMS_TAG" \
        -f "$HERE/Dockerfile.gms" \
        "$HERE"
    rm -rf "$HERE/gapps"

    echo >&2
    echo "已构建 ${GMS_TAG}" >&2
    catalog_entry "$GMS_TAG" true
    echo >&2
    echo "注意：带 GMS 的镜像仅限内部使用。MindTheGapps 再分发 Google 专有应用，" >&2
    echo "本项目没有 GMS 授权——不得推送公开 registry，不得交付第三方。" >&2
fi
cat >&2 <<'NOTE'
换镜像 tag 时，scripts/release/ 里的默认值要同步改——规则与 STF 镜像一致。
NOTE
