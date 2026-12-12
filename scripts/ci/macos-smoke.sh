#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
set -euo pipefail

# The full qualification already tests these directories and built-server journeys.
if [[ "${1:-}" == quick ]]; then
  bun test --timeout 30000 ./src/lib/server/db/private-directory.test.ts \
    ./src/lib/server/db/recovery-lock.test.ts ./src/lib/server/db/runtime-installation.test.ts \
    ./src/lib/server/services/gallery/verify-image.test.ts ./scripts/owner-recover.test.ts
  bun test --timeout 60000 ./tests/installation
elif [[ "${1:-}" != full ]]; then
  echo "::error::Expected quick or full"
  exit 1
fi

# macOS WebKit can play sound without a picture. Check both the fallback and its control.
bun run --bun smoke tests/browser/first-saved-video.spec.ts --project=webkit \
  --grep "Gallery (says when this browser cannot play|plays) a saved clip" \
  --workers=1 --reporter=list --output=test-results/webkit-playability
