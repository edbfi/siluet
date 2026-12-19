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
commit="$(git rev-parse HEAD)"
if [[ "${GITHUB_SHA:-$commit}" != "$commit" ]]; then
  echo "::error::HappyWan qualification requires the matching checkout"
  exit 1
fi
export GITHUB_SHA="$commit"
SILUET_WIDE_TREE="$(git rev-parse "$commit^{tree}")"
export SILUET_WIDE_TREE
export SILUET_WIDE_CONTROL="${SILUET_WIDE_CONTROL:-$scratch/shared-control}"
mkdir "$SILUET_WIDE_CONTROL"
bun tests/browser/prepare-capture-fixture-build.ts "$SILUET_WIDE_CONTROL" "$commit" shared-control

# Require seven independent records per provider with the same bytes and ceilings.
for provider in toapis poyo; do
  export SILUET_HAPPYWAN_PROVIDER="$provider"
  export SILUET_HAPPYWAN_PASSED="$scratch/$provider-passed"
  bun scripts/gallery/measure-happywan-verifier.ts
  bun run --bun test:browser tests/browser/happywan-resources.spec.ts --project="$browser" \
    --workers=1 --retries=0 --forbid-only --reporter=list --output="test-results/$provider-happywan-resources"
  bun scripts/gallery/happywan-measurement.ts
done
unset SILUET_HAPPYWAN_PROVIDER SILUET_HAPPYWAN_PASSED
bun run --bun test:browser tests/browser/poyo-happywan.spec.ts --grep "Poyo HappyWan" \
  --project="$browser" --workers=1 --reporter=list --output=test-results/poyo-happywan

# These journeys exercise the production composer and resolver.
journeys() {
  bun run --bun test:browser tests/browser/toapis-happywan.spec.ts tests/browser/toapis-muse.spec.ts tests/browser/toapis-kling.spec.ts tests/browser/toapis-gemini-video.spec.ts \
    tests/browser/toapis-frame-modes.spec.ts tests/browser/toapis-happyhorse.spec.ts \
    --project="$1" --workers=1 --reporter=list --output="test-results/toapis-video-$1"
}
if [[ "$runner" != linux/x64 ]]; then
  journeys "$browser"
  exit 0
fi

# Only ordinary journeys overlap. Use separate process groups so interruption
# stops both browser launches before the EXIT trap removes their directories.
# Playwright handles INT by closing its browsers before returning.
stop() {
  trap '' INT TERM
  local pid
  for pid in $(jobs -p); do kill -INT -- "-$pid" 2>/dev/null || true; done
  wait
  cat "$scratch/firefox.log" 2>/dev/null || true
  exit "$1"
}
set -m
trap 'stop 130' INT
trap 'stop 143' TERM
mkdir "$scratch/chromium" "$scratch/firefox"
run_engine() {
  trap "exit 143" INT TERM
  export TMPDIR="$scratch/$1"
  local result=0
  journeys "$1" || result=$?
  echo "ToAPIs $1 finished in ${SECONDS}s with status $result"
  return "$result"
}
SECONDS=0
run_engine chromium &
chromium=$!
run_engine firefox > "$scratch/firefox.log" 2>&1 &
firefox=$!
status=0
wait "$chromium" || status=1
wait "$firefox" || status=1
cat "$scratch/firefox.log"
exit "$status"
