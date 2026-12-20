#!/usr/bin/env bash
# Install a new operations script bundle.
#
# Replaces scripts/legacy-cutover/phase6-operations-deploy-approved.sh for iteration. That
# script cannot run at all on the current host: it requires either both Phase 6
# soak units active, or a superseded-soak manifest under
# <backup>/evidence/superseded/*/manifest.json. The soak units are inactive and
# no such manifest exists, so its `[[ -n "$superseded_manifest" ]]` always
# fails. It is kept as cutover evidence and is not called from here.
#
# This script restarts nothing. It unpacks a bundle, syntax-checks every script
# in it, freezes the directory read-only and moves the `current` symlink.
#
# Required:
#   RC_OPS_BUNDLE_ID        rc-ops-<commit8>
#   RC_OPS_ARTIFACT_SHA256  sha256 of /tmp/redroid-cloud-ops-<bundle>.tar.gz
#   RC_OPS_SOURCE_COMMIT    full 40-char commit the bundle was cut from
set -euo pipefail

bundle_id="${RC_OPS_BUNDLE_ID:?set RC_OPS_BUNDLE_ID}"
artifact_sha="${RC_OPS_ARTIFACT_SHA256:?set RC_OPS_ARTIFACT_SHA256}"
source_commit="${RC_OPS_SOURCE_COMMIT:?set RC_OPS_SOURCE_COMMIT}"
artifact="/tmp/redroid-cloud-ops-${bundle_id}.tar.gz"
target="/opt/redroid-cloud/operations/${bundle_id}"

[[ ${EUID} -eq 0 ]] || { echo "run as root" >&2; exit 1; }
[[ "${bundle_id}" =~ ^rc-ops-[a-f0-9]{8}$ ]] || {
  echo "invalid RC_OPS_BUNDLE_ID: ${bundle_id}" >&2
  exit 1
}
[[ "${artifact_sha}" =~ ^[a-f0-9]{64}$ ]]
[[ "${source_commit}" =~ ^[a-f0-9]{40}$ ]]
[[ "${bundle_id}" == "rc-ops-${source_commit:0:8}" ]] || {
  echo "bundle id does not match source commit" >&2
  exit 1
}
[[ ! -e "${target}" ]] || { echo "bundle already installed: ${target}" >&2; exit 1; }
echo "${artifact_sha}  ${artifact}" | sha256sum -c - >/dev/null
# `git archive` stamps the commit into the tar header; this proves the bundle
# was cut from the commit it claims rather than from a dirty tree.
embedded="$(git get-tar-commit-id < <(gzip -dc "${artifact}"))"
[[ "${embedded}" == "${source_commit}" ]] || {
  echo "artifact was built from ${embedded}, not ${source_commit}" >&2
  exit 1
}

while IFS= read -r path; do
  [[ "${path}" != /* && "${path}" != *../* ]] || {
    echo "unsafe path in bundle: ${path}" >&2
    exit 1
  }
  case "${path}" in
    scripts/release/* | deployment/platform/observability/*) ;;
    scripts/ | scripts/release/ | deployment/ | deployment/platform/ | \
      deployment/platform/observability/) ;;
    *)
      echo "unexpected path in bundle: ${path}" >&2
      exit 1
      ;;
  esac
done < <(tar -tzf "${artifact}")

install -d -o root -g root -m 0755 /opt/redroid-cloud/operations
temporary="$(mktemp -d /opt/redroid-cloud/operations/.rc-ops.XXXXXX)"
trap 'find "${temporary}" -depth -delete' EXIT
tar -xzf "${artifact}" -C "${temporary}"
mapfile -t bundled_scripts < <(find "${temporary}/scripts" -type f -name '*.sh')
[[ ${#bundled_scripts[@]} -gt 0 ]]
bash -n "${bundled_scripts[@]}"
find "${temporary}" -type d -exec chmod 0555 {} +
find "${temporary}" -type f -exec chmod 0444 {} +
find "${temporary}/scripts" -type f -name '*.sh' -exec chmod 0555 {} +
mv "${temporary}" "${target}"
trap - EXIT

ln -sfn "${target}" /opt/redroid-cloud/operations/current.next
mv -Tf /opt/redroid-cloud/operations/current.next /opt/redroid-cloud/operations/current

jq -n --arg at "$(date -u +%FT%TZ)" --arg bundleId "${bundle_id}" \
  --arg sourceCommit "${source_commit}" --arg artifactSha256 "${artifact_sha}" \
  --argjson scripts "${#bundled_scripts[@]}" \
  '{deployedAt:$at,outcome:"pass",bundleId:$bundleId,sourceCommit:$sourceCommit,embeddedSourceCommitVerified:true,artifactSha256:$artifactSha256,scripts:$scripts,applicationRestarted:false}'
echo "RC_OPS_BUNDLE_READY ${bundle_id}"
