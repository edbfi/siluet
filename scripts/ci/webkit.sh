#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
set -euo pipefail

# Linux also passes Chromium and Firefox so all three can share the positioned build.
# Keep macOS playback and G14c separate. Linux WebKit has a different codec stack.
export SILUET_WEBKIT=1
options=(--project=webkit "$@" --workers=1 --forbid-only --reporter=list)
bun run --bun test:browser "${options[@]}" --output=test-results/sessions \
  tests/browser/{authenticator,key-persistence,key-rotation,tab-sessions}.spec.ts \
  tests/browser/{owner-restarts,cross-port,gallery-download,jobs-originals}.spec.ts

scratch="$(mktemp -d)"
trap 'rm -rf "$scratch"' EXIT
bun tests/browser/prepare-positioned-fixture-build.ts "$scratch"
SILUET_POSITIONED_FIXTURE_BUILD="$scratch" bun run --bun test:browser "${options[@]}" \
  --output=test-results/positioned-layers tests/browser/positioned-layers.spec.ts
