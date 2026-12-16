#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
set -euo pipefail

# Finish independent measurements even when an earlier budget fails.
failed=0
measure() {
  bun "$@" || failed=1
}

measure scripts/gallery/measure-video-save.ts
measure scripts/gallery/measure-video-save.ts --seedance
measure scripts/gallery/measure-video-save.ts --m8a
measure scripts/gallery/measure-positioned-save.ts
measure scripts/gallery/measure-local-webp.ts
measure scripts/gallery/measure-local-webp.ts --qwen
measure scripts/gallery/measure-bria-gif.ts
measure scripts/media-cleanup/measure-wav.ts

scratch="$(mktemp -d)"
trap 'rm -rf "$scratch"' EXIT
if bun tests/browser/prepare-wav-fixture-build.ts "$scratch" &&
    bun scripts/media-cleanup/check-wav-route.ts "$scratch"; then
  measure scripts/media-cleanup/measure-wav-route.ts "$scratch"
else
  failed=1
fi

# Hosted run 48700262568. Scale each worst peak by 1.5 and round up to 32 MiB.
MP4_RSS_MIB='{"15MB":96,"30MB":96,"60MB":96,"maximum":128}' \
  measure scripts/media-cleanup/measure-mp4.ts --hosted

# M2 requires its own calibrated AAC ceilings.
measure scripts/media-cleanup/measure-mp4.ts --hosted --audio

mkdir "$scratch/mp4"
if bun tests/browser/prepare-mp4-fixture-build.ts "$scratch/mp4" HEAD --route-budget; then
  measure scripts/media-cleanup/measure-mp4.ts --combined "$scratch/mp4"
else
  failed=1
fi

exit "$failed"
