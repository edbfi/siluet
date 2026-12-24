#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
set -euo pipefail

EXPECT_PLATFORM="$1" EXPECT_ARCH="$2" bun -e '
  if (process.platform !== process.env.EXPECT_PLATFORM || process.arch !== process.env.EXPECT_ARCH) {
    throw new Error("Unexpected qualification runner: " + process.platform + "/" + process.arch);
  }
'
scratch="$(mktemp -d /var/tmp/agent.XXXXXXXX)"
trap 'rm -rf "$scratch"' EXIT
export TMPDIR="$scratch"

measure_text_frames() {
  bun scripts/gallery/measure-text-frame-verifier.ts
  export SILUET_G14C_BUILD="$scratch/$4"
  mkdir "$SILUET_G14C_BUILD"
  bun tests/browser/prepare-text-frame-build.ts "$SILUET_G14C_BUILD"
  SILUET_G14C_SAVE_BUDGET=1 bun run --bun test:browser tests/browser/text-frame-save.spec.ts tests/browser/text-frame-refusal.spec.ts tests/browser/text-frame-auto.spec.ts --project="$3" --workers=1 --reporter=list --output="test-results/$4-save"
  SILUET_G14C_DELIVERY=1 bun run --bun test:browser tests/browser/text-frame-delivery.spec.ts --project="$3" --workers=1 --reporter=list --output="test-results/$4-delivery"
  if [ "$1/$2" = linux/x64 ]; then
    SILUET_G14C_FALLBACK=1 bun run --bun test:browser tests/browser/text-frame-save.spec.ts --project=firefox --workers=1 --reporter=list --output="test-results/$4-fallback"
  fi
}

unset SILUET_G14C_AUTO
measure_text_frames "$1" "$2" "$3" text-frame
export SILUET_G14C_AUTO=1
measure_text_frames "$1" "$2" "$3" text-frame-auto
export SILUET_G14C_AUTO=flux3
measure_text_frames "$1" "$2" "$3" text-frame-flux3-auto
