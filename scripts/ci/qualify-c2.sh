#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
set -euo pipefail

EXPECTED_RUNNER="$2" bun -e '
  const actual = process.platform + "/" + process.arch;
  if (actual !== process.env.EXPECTED_RUNNER) throw new Error("Unexpected C2 runner: " + actual);
'

# Qualify the ordinary build. Only the held control uses a temporary projection.
scratch="$(mktemp -d /var/tmp/agent.XXXXXXXX)"
trap 'rm -rf "$scratch"' EXIT
export TMPDIR="$scratch"
export SILUET_C2_PASSED="$scratch/passed"
bun scripts/gallery/measure-c2-verifier.ts
export SILUET_C2_BUILD="$scratch/fixture"
mkdir "$SILUET_C2_BUILD"
bun tests/browser/prepare-c2-build.ts "$SILUET_C2_BUILD"
bun run --bun test:browser c2-resources c2-delivery --project="$1" --workers=1 --reporter=list --output=test-results/c2
bun scripts/gallery/c2-measurement.ts
if [ "$2" = linux/x64 ]; then
  SILUET_C2_FALLBACK=1 bun run --bun test:browser c2-delivery --grep "C2 four-array" --project=firefox --workers=1 --reporter=list --output=test-results/c2-fallback
fi
