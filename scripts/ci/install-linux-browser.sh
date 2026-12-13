#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
set -euo pipefail

BROWSER="$1"
case "$BROWSER" in
  chromium) dependencies=chromium-headless-shell; install=(--only-shell chromium) ;;
  firefox) dependencies=firefox; install=(firefox) ;;
  webkit) dependencies=webkit; install=(webkit) ;;
  *) echo "::error::Unknown Playwright browser: $BROWSER"; exit 1 ;;
esac
# A stalled apt mirror once held the entire job. Give each of two tries seven minutes
# for system dependencies and three for the browser. Root owns the apt timeout so that
# it releases the dpkg lock, and the second try repairs any incomplete configuration.
printf 'Acquire::Retries "3";\nAcquire::http::Timeout "30";\nAcquire::https::Timeout "30";\nDPkg::Lock::Timeout "60";\n' |
  sudo tee /etc/apt/apt.conf.d/80-ci-timeouts >/dev/null
for try in 1 2; do
  [ "$try" = 1 ] || sudo timeout -k 30 60 dpkg --configure -a || true
  sudo env "PATH=$PATH" timeout -k 30 420 bunx --bun --no-install playwright install-deps "$dependencies" &&
    timeout -k 30 180 bunx --bun --no-install playwright install "${install[@]}" && exit 0
  echo "::warning::$BROWSER install try $try failed or timed out"
done
exit 1
