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

scratch="$(mktemp -d /var/tmp/agent.XXXXXXXX)"
trap 'rm -rf "$scratch"' EXIT
export TMPDIR="$scratch"
# Require seven independent records per provider with the same bytes and ceilings.
for provider in toapis poyo; do
  export SILUET_HAPPYWAN_PROVIDER="$provider"
  export SILUET_HAPPYWAN_PASSED="$scratch/$provider-passed"
  bun scripts/gallery/measure-happywan-verifier.ts
  bun run --bun test:browser tests/browser/happywan-resources.spec.ts --project="$browser" \
    --workers=1 --reporter=list --output="test-results/$provider-happywan-resources"
  bun scripts/gallery/happywan-measurement.ts
done
unset SILUET_HAPPYWAN_PROVIDER SILUET_HAPPYWAN_PASSED
bun run --bun test:browser tests/browser/poyo-happywan.spec.ts --grep "Poyo HappyWan" \
  --project="$browser" --workers=1 --reporter=list --output=test-results/poyo-happywan

# These journeys exercise the ordinary production composer and resolver.
journeys() {
  bun run --bun test:browser tests/browser/toapis-happywan.spec.ts tests/browser/toapis-muse.spec.ts tests/browser/toapis-kling.spec.ts tests/browser/toapis-gemini-video.spec.ts \
    tests/browser/toapis-frame-modes.spec.ts tests/browser/toapis-happyhorse.spec.ts \
    --project="$1" --workers=1 --reporter=list --output="test-results/toapis-video-$1"
}
journeys "$browser"
if [[ "$runner" == linux/x64 ]]; then
  journeys firefox
fi
