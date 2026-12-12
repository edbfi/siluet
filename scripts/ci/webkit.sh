#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
set -euo pipefail

# Keep macOS playback and G14c separate. Linux WebKit has a different codec stack.
export SILUET_WEBKIT=1
bun run --bun smoke \
  tests/browser/authenticator.spec.ts tests/browser/key-persistence.spec.ts \
  tests/browser/key-rotation.spec.ts tests/browser/tab-sessions.spec.ts \
  tests/browser/owner-restarts.spec.ts tests/browser/cross-port.spec.ts \
  tests/browser/gallery-download.spec.ts \
  --project=webkit --workers=1 --reporter=list --output=test-results/sessions

scratch="$(mktemp -d)"
trap 'rm -rf "$scratch"' EXIT
bun tests/browser/prepare-positioned-fixture-build.ts "$scratch"
SILUET_POSITIONED_FIXTURE_BUILD="$scratch" bun run --bun smoke tests/browser/positioned-layers.spec.ts \
  --project=webkit --workers=1 --reporter=list --output=test-results/webkit-positioned-layers
