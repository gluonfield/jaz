#!/bin/bash
set -euo pipefail

test "${GITHUB_ACTIONS:-}" = true
test "$RUNNER_OS/$RUNNER_ARCH" = macOS/ARM64
patch_dir="$(cd "$(dirname "$0")" && pwd)"
mkdir -p runs
mkdir runs/electron-build
cd runs/electron-build
upstream=https://github.com/electron/electron
gclient config --name src/electron --unmanaged "$upstream"
git clone --branch v45.3.4 --depth 1 "$upstream" src/electron
test "$(git -C src/electron rev-parse HEAD)" = f3d1a2f654d6e7ccdbc5ccdd022b147fa05f064e
gclient sync --no-history --with_branch_heads --with_tags
cd src/electron
shasum -a 256 -c "$patch_dir/base.sha256"
git apply --check --whitespace=error "$patch_dir/hybrid.patch"
git apply "$patch_dir/hybrid.patch"
cd ..
gn gen out/Release --args='import("//electron/build/args/release.gn") target_cpu="arm64"'
autoninja -C out/Release electron:electron_dist_zip
