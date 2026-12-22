#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
set -euo pipefail

runner="$(bun -p 'process.platform + "/" + process.arch')"
commit="$(git rev-parse HEAD)"
check_tree() {
  if [[ -n "$(git status --porcelain)" || "$(git rev-parse HEAD)" != "$commit" || "${GITHUB_SHA:-$commit}" != "$commit" ]]; then
    echo "Qualification requires a clean checkout of $commit" >&2
    exit 1
  fi
}
check_tree
export GITHUB_SHA="$commit"
if [[ "$runner" != "${EXPECT_RUNNER:-$runner}" || "bun@$(bun --version)" != "$(bun -p 'require("./package.json").packageManager')" ]]; then
  echo "Unexpected platform or Bun version" >&2
  exit 1
fi

scratch="$(mktemp -d /var/tmp/agent.XXXXXXXX)"
trap 'rm -rf "$scratch"' EXIT
export TMPDIR="$scratch"
echo "Qualifying $commit on $runner with Bun $(bun --version)"
case "$runner" in
  linux/x64) browsers=(chromium firefox webkit) ;;
  linux/arm64) browsers=(chromium) ;;
  darwin/arm64)
    browsers=(webkit)
    sw_vers
    sysctl machdep.cpu.brand_string hw.memsize
    ;;
  *) echo "Unsupported qualification platform" >&2; exit 1 ;;
esac
bun -e '
  import * as playwright from "@playwright/test";
  for (const name of Bun.argv.slice(1)) {
    const browser = await playwright[name].launch();
    console.log(name, browser.version());
    await browser.close();
  }
' "${browsers[@]}"

if [[ "$runner" == linux/x64 ]]; then
  # Prove the locked Mac binaries are available. Only a Mac can load them.
  mkdir "$scratch/darwin"
  cp package.json bun.lock "$scratch/darwin/"
  (
    cd "$scratch/darwin"
    bun install --ignore-scripts --frozen-lockfile --os=darwin --cpu=arm64
    test -s node_modules/@img/sharp-darwin-arm64/lib/*.node
    test -s node_modules/@img/sharp-libvips-darwin-arm64/lib/*.dylib
    test -s node_modules/@tursodatabase/database-darwin-arm64/*.node
  )
  # The Seedance Pro files skip here. Their own runner stamps a disposable copy.
  bun test --timeout 60000 .qualification.test.ts
  bun scripts/ci/qualify-seedance-pro.ts
else
  oracle="$(bun scripts/media-cleanup/exiftool.ts)"
  export SILUET_TEST_EXIFTOOL="${oracle#SILUET_TEST_EXIFTOOL=}"
  [[ -x "$SILUET_TEST_EXIFTOOL" ]]
  bun test --timeout 60000 ./src/lib/server/db ./src/routes/settings/security ./scripts/owner-recover.test.ts \
    ./src/lib/server/services/{owner,gallery,video-media,media-cleanup,media-staging,file-edit}
fi
bash scripts/ci/measure-media.sh
# Also builds the ordinary candidate used by the remaining checks.
bun scripts/ci/qualify-extension.ts "$commit" "${browsers[@]}"
bun test --timeout 60000 ./tests/media-cleanup ./tests/installation
bash scripts/ci/qualify-text-frames.sh "${runner%/*}" "${runner#*/}" "${browsers[0]}"
bash scripts/ci/qualify-c2.sh "${browsers[0]}" "$runner"
# Both providers measure ordinary Save here. Linux reuses this archive for mixed delivery.
export SILUET_WIDE_CONTROL="$scratch/shared-control"
bash scripts/ci/qualify-toapis-video.sh "$runner"
bash scripts/ci/qualify-gallery-capture.sh "$commit" "${browsers[@]}"
# Only these two runners see the pair and Pro archives.
archives=(
  SILUET_WIDE_CANDIDATE="$scratch/shared-video"
  SILUET_PAIR_CANDIDATE="$scratch/pair-candidate"
  SILUET_SEEDANCE_PRO_CANDIDATE="$scratch/seedance-pro-candidate"
)
if [[ "$runner" == linux/* ]]; then
  env "${archives[@]}" bun scripts/ci/qualify-wide.ts "$commit" "${browsers[@]}"
fi
# Linux x64 runs the full Gallery suite below.
if [[ "$runner" != linux/x64 ]]; then
  gallery_cases="ten simultaneous 8K results"
  if [[ "$runner" == linux/arm64 ]]; then gallery_cases+="|a held 80 MiB download"; fi
  SILUET_WEBKIT=1 bun run --bun test:browser tests/browser/gallery-limits.spec.ts \
    --project="${browsers[0]}" --grep "$gallery_cases" --workers=1 \
    --forbid-only --reporter=list --output=test-results/gallery-tiles
fi
if [[ "$runner" == linux/* ]]; then
  # The MP4 journeys overlap the HappyWan pair and Seedance Pro ones. No measured journey may join them.
  engines=(chromium)
  if [[ "$runner" == linux/x64 ]]; then engines+=(firefox); fi
  env "${archives[@]}" bun scripts/ci/qualify-journeys.ts "$commit" "${engines[@]}"
fi
case "$runner" in
  linux/x64) bash scripts/ci/browser-regression.sh ;;
  linux/arm64|darwin/arm64)
    playback_cases="Gallery private video ranges|viewing a saved video"
    if [[ "$runner" == darwin/arm64 ]]; then
      bash scripts/ci/webkit.sh
      # macOS WebKit can play sound without a picture.
      playback_cases+="|Gallery (says when this browser cannot play|plays) a saved clip"
    fi
    bun run --bun test:browser tests/browser/{first-saved-video,gallery-poster}.spec.ts \
      --project="${browsers[0]}" --grep "$playback_cases" --forbid-only \
      --workers=1 --reporter=list --output=test-results/gallery-playback
    ;;
esac
check_tree
echo "Qualification passed for $commit on $runner"
