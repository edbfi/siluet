#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Run each budget in isolation. The x64 checks job covers the first group through
# its explicit measurements and prek's unit tests (including budget.test.ts).
set -euo pipefail

# Finish independent measurements even when an earlier budget fails.
failed=0
measure() {
  bun "$@" || failed=1
}

case "$(bun -p 'process.platform + "/" + process.arch')" in
  darwin/arm64|linux/arm64)
    measure scripts/gallery/measure-video-save.ts
    measure scripts/gallery/measure-video-save.ts --seedance
    measure test --timeout 60000 ./src/lib/server/services/gallery/budget.test.ts
    measure scripts/gallery/measure-positioned-save.ts
    ;;
  linux/x64) ;;
  *) echo "::error::Unsupported media budget runner"; exit 1 ;;
esac

measure scripts/gallery/measure-local-webp.ts
measure scripts/gallery/measure-local-webp.ts --qwen
measure scripts/gallery/measure-bria-gif.ts
measure scripts/media-cleanup/measure-wav.ts

scratch="$(mktemp -d)"
trap 'rm -rf "$scratch"' EXIT
if bun tests/browser/prepare-wav-fixture-build.ts "$scratch" HEAD --route-budget &&
    bun scripts/media-cleanup/check-wav-route.ts "$scratch"; then
  measure scripts/media-cleanup/measure-wav-route.ts "$scratch"
else
  failed=1
fi

# Hosted run 48700262568. Scale each worst peak by 1.5 and round up to 32 MiB.
MP4_RSS_MIB='{"15MB":96,"30MB":96,"60MB":96,"maximum":128}' \
  measure scripts/media-cleanup/measure-mp4.ts --hosted

exit "$failed"
