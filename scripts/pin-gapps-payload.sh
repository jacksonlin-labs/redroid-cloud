#!/usr/bin/env bash
#
# Records the SHA-256 of a MindTheGapps payload so internal/imagebuild/payloads.go
# can pin it.
#
# The table needs a checksum per architecture and Android release. GitHub
# reports one for recent uploads (the arm64 15/16/17 builds), and nothing for
# the older ones - those have to be hashed by downloading them once. Only the
# checksum is kept here; the payload itself is fetched again at build time.
#
# Run it on the host that can reach GitHub. On the LAN that means the Controller
# host, through its proxy:
#
#   scp scripts/pin-gapps-payload.sh <redroid-host>:/tmp/
#   ssh <redroid-host> 'https_proxy=socks5h://<proxy-host>:<port> \
#       /tmp/pin-gapps-payload.sh 13.0.0-arm64 MindTheGapps-13.0.0-arm64-20231025_200931'
#
# With no arguments it prints every entry the table still needs.
set -euo pipefail

usage() {
    cat >&2 <<'USAGE'
用法：pin-gapps-payload.sh <仓库> <release tag>

  仓库      MindTheGapps 组织下的仓库名，例如 13.0.0-arm64
  tag       release 的 tag，资产名就是 <tag>.zip

例：
  pin-gapps-payload.sh 12.1.0-x86_64 MindTheGapps-12.1.0-x86_64-20231025_201056

输出一行「<仓库> <sha256>」，把它填进 internal/imagebuild/payloads.go 对应条目。
USAGE
    exit 2
}

[ $# -eq 2 ] || usage
repository="$1"
tag="$2"
url="https://github.com/MindTheGapps/${repository}/releases/download/${tag}/${tag}.zip"

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
out="${work}/payload.zip"

# --continue-at resumes a partial transfer and --retry-all-errors makes curl
# retry the disconnects this link actually produces; without both, a 200 MB
# download over a proxy fails often enough to be unusable.
echo "拉取 ${url} …" >&2
curl -sSL --fail --retry 5 --retry-delay 5 --retry-all-errors \
    --continue-at - --max-time 3600 -o "$out" "$url"

printf '%s %s\n' "$repository" "$(sha256sum "$out" | cut -d' ' -f1)"
