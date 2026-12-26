# SPDX-License-Identifier: AGPL-3.0-or-later
set shell := ["bash", "-euo", "pipefail", "-c"]

# List the recipes
default:
    @just --list

# Install the repository's Git hooks
hooks-install:
    prek install

# Restore the locked workflow skills for Codex and Claude Code
skills-install:
    DO_NOT_TRACK=1 bunx --bun skills@1.10.1 install --frozen-lockfile -a codex claude-code

# Preview the latest workflow skills (--check) or ask before applying
[no-exit-message]
[positional-arguments]
skills-update *args:
    @bun scripts/skills.ts "$@"

# Run all manual prek checks, including Biome migration
check:
    prek run --all-files --hook-stage manual

# Start the development server
dev:
    bun run --bun dev

# Check Svelte and TypeScript
typecheck:
    bun run --bun check

# Check formatting and lint with Biome
lint:
    bun run --bun lint

# Run the unit tests
test:
    bun run --bun test

# Build the production app
build:
    bun run --bun build

# Run the browser journeys
[positional-arguments]
journeys *args:
    bun run --bun test:browser "$@"
