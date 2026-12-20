#!/usr/bin/env bash
# Build the release artifact and/or the operations bundle. Runs locally (macOS).
#
# Usage:
#   scripts/release/pack.sh app     -> /tmp/rc-<commit8>.tar.gz
#   scripts/release/pack.sh ops     -> /tmp/redroid-cloud-ops-rc-ops-<commit8>.tar.gz
#   scripts/release/pack.sh both
#
# The app artifact is the source tree plus each package's dist, without
# node_modules — deploy.sh copies those from the previous release. The ops
# bundle is a `git archive`, so its tar header carries the commit id that
# ops-deploy.sh verifies.
set -euo pipefail

mode="${1:-both}"
root="$(cd "$(dirname "$0")/../.." && pwd)"
cd "${root}"

case "${mode}" in
  app | ops | both) ;;
  *)
    echo "usage: $0 [app|ops|both]" >&2
    exit 1
    ;;
esac

dirty="$(git status --porcelain | grep -v '\.DS_Store' || true)"
if [[ -n "${dirty}" ]]; then
  echo "working tree is not clean:" >&2
  printf '%s\n' "${dirty}" >&2
  exit 1
fi
commit="$(git rev-parse HEAD)"
commit8="${commit:0:8}"

pack_app() {
  local artifact="/tmp/rc-${commit8}.tar.gz"
  [[ ! -e "${artifact}" ]] || { echo "already exists: ${artifact}" >&2; exit 1; }
  for dist in packages/shared/dist packages/controller-client/dist \
    packages/redroid-contract/dist packages/mcp-tools/dist \
    packages/ui-automation/dist packages/device-port/dist \
    apps/platform-api/dist apps/redroid-bridge/dist \
    apps/web/dist; do
    [[ -d "${dist}" ]] || {
      echo "missing ${dist} — run the build gates first" >&2
      exit 1
    }
  done
  # The linux binary is built here and removed after the tar. Set
  # RC_STREAM_GATEWAY_BIN to skip docker and pack that file instead.
  local gateway_bin="${RC_STREAM_GATEWAY_BIN:-}"
  local staged=""
  if [[ -z "${gateway_bin}" ]]; then
    staged="$(mktemp -d)"
    docker build --platform linux/amd64 \
      --output "type=local,dest=${staged}" \
      -f "${root}/services/stream-gateway/Dockerfile.build" \
      "${root}/services/stream-gateway"
    gateway_bin="${staged}/stream-gateway-linux-amd64"
  fi
  [[ -f "${gateway_bin}" ]] || {
    echo "missing stream-gateway binary: ${gateway_bin}" >&2
    exit 1
  }
  local planted="${root}/services/stream-gateway/stream-gateway-linux-amd64"
  [[ ! -e "${planted}" ]] || {
    echo "refusing to overwrite ${planted}" >&2
    exit 1
  }
  local planted_releases=""
  local mobile_apk="${RC_MOBILE_APK:-}"
  if [[ -n "${mobile_apk}" ]]; then
    [[ -f "${mobile_apk}" ]] || {
      echo "missing RC_MOBILE_APK: ${mobile_apk}" >&2
      exit 1
    }
    # The APK's versionCode is the pubspec build number (mobile/tool/build-apk.sh),
    # and the in-app update compares it with manifest.buildNumber, so the two
    # must come from the same place.
    local mobile_spec
    mobile_spec="$(sed -n 's/^version:[[:space:]]*//p' "${root}/mobile/pubspec.yaml")"
    local mobile_version="${RC_MOBILE_VERSION:-${mobile_spec%%+*}}"
    local mobile_build="${RC_MOBILE_BUILD:-${mobile_spec##*+}}"
    [[ "${mobile_version}+${mobile_build}" == "${mobile_spec}" ]] || {
      echo "RC_MOBILE_VERSION/RC_MOBILE_BUILD ${mobile_version}+${mobile_build} differ from mobile/pubspec.yaml ${mobile_spec}" >&2
      exit 1
    }
    planted_releases="${root}/mobile-releases"
    [[ ! -e "${planted_releases}" ]] || {
      echo "refusing to overwrite ${planted_releases}" >&2
      exit 1
    }
    mkdir "${planted_releases}"
    node "${root}/scripts/release/mobile-manifest.mjs" \
      --apk "${mobile_apk}" \
      --version "${mobile_version}" \
      --build "${mobile_build}" \
      --notes "${RC_MOBILE_NOTES:-}" \
      >"${planted_releases}/manifest.json"
    local mobile_file
    mobile_file="$(node -e 'process.stdout.write(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).android.fileName)' "${planted_releases}/manifest.json")"
    install -m 0644 "${mobile_apk}" "${planted_releases}/${mobile_file}"
  fi
  trap 'rm -f "${planted}"; [[ -z "${planted_releases}" ]] || rm -rf "${planted_releases}"' RETURN
  install -m 0755 "${gateway_bin}" "${planted}"
  if [[ -n "${staged}" ]]; then
    rm -rf "${staged}"
  fi
  # COPYFILE_DISABLE stops macOS writing ._* AppleDouble members into the tar.
  local members=(
    api apps cmd deployment docs internal packages scripts
  )
  if [[ -n "${planted_releases}" ]]; then
    members=(mobile-releases "${members[@]}")
  fi
  COPYFILE_DISABLE=1 tar \
    --exclude='.git' --exclude='node_modules' --exclude='.DS_Store' \
    --exclude='._*' --exclude='.playwright-mcp' --exclude='.pnpm-store' \
    --exclude='bin' --exclude='apps/web/test-results' \
    --exclude='apps/web/playwright-report' \
    -czf "${artifact}" \
    "${members[@]}" \
    services/stream-gateway third_party/scrcpy \
    DESIGN.md Makefile PRODUCT.md README.md go.mod go.sum \
    package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json
  local unclean
  unclean="$(tar -tzf "${artifact}" | grep -c -E '(^|/)(\._|node_modules/|\.git/)' || true)"
  [[ "${unclean}" == 0 ]] || {
    echo "artifact contains ${unclean} unwanted entries" >&2
    exit 1
  }
  printf 'app  %s  %s\n' "$(shasum -a 256 "${artifact}" | cut -d' ' -f1)" "${artifact}"
}

pack_ops() {
  local bundle_id="rc-ops-${commit8}"
  local artifact="/tmp/redroid-cloud-ops-${bundle_id}.tar.gz"
  [[ ! -e "${artifact}" ]] || { echo "already exists: ${artifact}" >&2; exit 1; }
  # Scripts and the observability material they install. Docs are deliberately
  # absent: they already ship inside the application release directory, and
  # scripts/legacy-cutover/ is frozen history that the server never executes.
  git archive --format=tar HEAD \
    scripts/release deployment/platform/observability \
    | gzip -n >"${artifact}"
  printf 'ops  %s  %s\n' "$(shasum -a 256 "${artifact}" | cut -d' ' -f1)" "${artifact}"
  printf 'ops  bundle_id=%s source_commit=%s\n' "${bundle_id}" "${commit}"
}

[[ "${mode}" == ops ]] || pack_app
[[ "${mode}" == app ]] || pack_ops
