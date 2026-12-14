#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
set -euo pipefail

tree="${1:?Pass the qualification tree and installed browser names}"
shift
if [[ "$#" -eq 0 ]] || ! git diff --quiet "$tree" -- .; then
  echo "Gallery capture needs the matching checkout and at least one browser." >&2
  exit 1
fi

scratch="$(mktemp -d)"
trap 'rm -rf "$scratch"' EXIT
export SILUET_CAPTURE_FIXTURE_BUILD="$scratch/fixture"
mkdir "$SILUET_CAPTURE_FIXTURE_BUILD"
bun tests/browser/prepare-capture-fixture-build.ts "$SILUET_CAPTURE_FIXTURE_BUILD" "$tree"

# Reuse one guarded build across the runner's installed browsers. Keep the three
# 512 MiB transfers and their restart/export measurements isolated from other tests.
projects=()
for browser in "$@"; do projects+=("--project=$browser"); done
SILUET_WEBKIT=1 PLAYWRIGHT_JSON_OUTPUT_NAME="$scratch/report.json" \
  bun run --bun test:browser tests/browser/gallery-{capture,set-capture,layer-capture}.spec.ts \
    "${projects[@]}" --workers=1 --forbid-only --reporter=list,json --output=test-results/gallery-capture
bun -e '
  const { stats } = await Bun.file(Bun.argv[1]).json();
  // Seedream Review, one resource trial, one ordered set and two positioned-layer cases per engine.
  if (stats.skipped || stats.expected < 5 * Number(Bun.argv[2])) throw new Error("Missing Gallery capture journeys.");
' "$scratch/report.json" "$#"
