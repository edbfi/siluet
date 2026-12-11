#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
set -euo pipefail

export TMPDIR=/var/tmp
EXPECT_PLATFORM="$1" EXPECT_ARCH="$2" bun -e '
  if (process.platform !== process.env.EXPECT_PLATFORM || process.arch !== process.env.EXPECT_ARCH) {
    throw new Error("Unexpected qualification runner: " + process.platform + "/" + process.arch);
  }
'
bun scripts/gallery/measure-text-frame-verifier.ts

FRAME_BROWSER="$3"
scratch="$(mktemp -d)"
trap 'rm -rf "$scratch"' EXIT
bun tests/browser/prepare-text-frame-build.ts "$scratch"
export SILUET_G14C_BUILD="$scratch"
SILUET_G14C_SAVE_BUDGET=1 bun run --bun smoke tests/browser/text-frame-save.spec.ts tests/browser/text-frame-refusal.spec.ts --project="$FRAME_BROWSER" --workers=1 --reporter=list --output=test-results/text-frame-save
SILUET_G14C_DELIVERY=1 bun run --bun smoke tests/browser/text-frame-delivery.spec.ts --project="$FRAME_BROWSER" --workers=1 --reporter=list --output=test-results/text-frame-delivery
if [ "$1/$2" = linux/x64 ]; then
  SILUET_G14C_FALLBACK=1 bun run --bun smoke tests/browser/text-frame-save.spec.ts --project=firefox --workers=1 --reporter=list --output=test-results/text-frame-fallback
fi
