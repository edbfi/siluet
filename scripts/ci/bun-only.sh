#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
set -euo pipefail

mkdir -p "$RUNNER_TEMP/bun-only"
for tool in node npm npx; do
  printf '#!/bin/sh\necho "::error::%s called; run it under Bun (--bun)" >&2\nexit 97\n' "$tool" > "$RUNNER_TEMP/bun-only/$tool"
  chmod +x "$RUNNER_TEMP/bun-only/$tool"
done
echo "$RUNNER_TEMP/bun-only" >> "$GITHUB_PATH"
