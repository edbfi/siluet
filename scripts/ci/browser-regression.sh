#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Linux x64, after the production build and browser installation.
set -euo pipefail

projects=(--project=chromium --project=firefox)
bash scripts/ci/webkit.sh "${projects[@]}"

journeys() {
  local group="$1" workers="$2"
  shift 2
  bun run --bun test:browser "${projects[@]}" --workers="$workers" --forbid-only \
    --reporter=list --output="test-results/$group" "$@"
}

journeys studio 2 \
  tests/browser/{studio,platform,security-headers,image-studio,settings-categories}.spec.ts \
  tests/browser/{provider-connections,first-saved-image,first-saved-video}.spec.ts \
  tests/browser/{ordered-file-edit,kling-ordered-image-set,activity-strip,diagnostics,leg-a-progress}.spec.ts

# Keep large Gallery fixtures serial. The local image suites can overlap their retry waits.
journeys gallery 1 tests/browser/{gallery-limits,gallery-poster}.spec.ts
journeys local-images 2 tests/browser/{qwen-webp,bria-gif,toapis-muse-image,image-translation}.spec.ts

scratch="$(mktemp -d)"
trap 'rm -rf "$scratch"' EXIT
mkdir "$scratch"/{seedance,flash}

bun tests/browser/prepare-seedance-fixture-build.ts "$scratch/seedance"
mode="$(cat "$scratch/seedance/seedance-qualification-mode")"
fixture=
case "$mode" in
  fixture) fixture="$scratch/seedance" ;;
  production|held) ;;
  *) echo "Unexpected Seedance qualification mode: $mode" >&2; exit 1 ;;
esac
SILUET_SEEDANCE_QUALIFICATION="$mode" SILUET_SEEDANCE_FIXTURE_BUILD="$fixture" \
  journeys seedance 1 tests/browser/catalog-text-to-video.spec.ts --grep 'Seedance (held|fixture)'

journeys wav 1 tests/browser/mini-local-wav.spec.ts
journeys mini-public-wav 1 tests/browser/toapis-seedance-mini.spec.ts --grep "one image and one WAV reference"

journeys source-edit 1 tests/browser/seedance-source-edit.spec.ts

bun tests/browser/prepare-flash-edit-fixture-build.ts "$scratch/flash"
SILUET_FLASH_EDIT_FIXTURE_BUILD="$scratch/flash" journeys flash 1 tests/browser/flash-edit.spec.ts
