#!/usr/bin/env bash

set -u
set -o pipefail

export RUSTUP_HOME=/opt/redroid-kernel/rustup
export CARGO_HOME=/opt/redroid-kernel/cargo
export PATH="${CARGO_HOME}/bin:${PATH}"

source_dir=/opt/redroid-kernel/src
build_dir=/opt/redroid-kernel/build
build_log=/opt/redroid-kernel/build.log
exit_file=/opt/redroid-kernel/build.exit

cd "${source_dir}" || exit 1
rm -f "${exit_file}"

nice -n 10 make \
  O="${build_dir}" \
  LLVM=1 \
  LOCALVERSION= \
  KDEB_PKGVERSION=1 \
  KBUILD_BUILD_USER=codex \
  KBUILD_BUILD_HOST=redroid-host \
  -j4 \
  bindeb-pkg 2>&1 | tee "${build_log}"

build_status=${PIPESTATUS[0]}
printf '%s\n' "${build_status}" > "${exit_file}"
exit "${build_status}"
