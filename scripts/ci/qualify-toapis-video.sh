#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
set -euo pipefail

runner="$(bun -p 'process.platform + "/" + process.arch')"
if [[ "$runner" != "$1" ]]; then
  echo "::error::Expected $1 for ToAPIs video qualification, got $runner"
  exit 1
fi
case "$runner" in
  linux/x64|linux/arm64) browser=chromium ;;
  darwin/arm64) browser=webkit ;;
  *) echo "::error::Unsupported ToAPIs video runner: $runner"; exit 1 ;;
esac

# The verifier and browser specs run from the checkout. Refuse a different fixture tree.
tree="${2:-HEAD}"
if ! git diff --quiet "$tree" -- .; then
  echo "::error::ToAPIs fixture tree must match the checkout"
  exit 1
fi

scratch="$(mktemp -d /var/tmp/agent.XXXXXXXX)"
trap 'rm -rf "$scratch"' EXIT
export TMPDIR="$scratch"
export SILUET_HAPPYWAN_PASSED="$scratch/passed"
bun scripts/gallery/measure-happywan-verifier.ts

# HappyWan measures the ordinary build with the offline transport.
bun run --bun test:browser tests/browser/happywan-resources.spec.ts --project="$browser" \
  --workers=1 --reporter=list --output=test-results/happywan-resources
bun scripts/gallery/happywan-measurement.ts

# Only Muse still requires an isolated build.
export SILUET_TOAPIS_VIDEO_FIXTURE_BUILD="$scratch/fixture"
mkdir "$SILUET_TOAPIS_VIDEO_FIXTURE_BUILD"
bun tests/browser/prepare-toapis-video-fixture-build.ts "$SILUET_TOAPIS_VIDEO_FIXTURE_BUILD" "$tree"
journeys() {
  bun run --bun test:browser tests/browser/toapis-happywan.spec.ts tests/browser/toapis-muse.spec.ts \
    --project="$1" --workers=1 --reporter=list --output="test-results/toapis-video-$1"
}
journeys "$browser"
if [[ "$runner" == linux/x64 ]]; then
  journeys firefox
fi
