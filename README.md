<p align="center">
  <img src="src/lib/assets/siluet-icon.svg" alt="Siluet logo" width="160" height="160">
</p>

<h1 align="center">Siluet</h1>

<p align="center">
  <strong>A personal studio for generating and editing images and video</strong>
</p>

<p align="center">
  <a href="https://github.com/edbfi/siluet/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0--or--later-blue.svg?style=flat" alt="License: AGPL-3.0-or-later"></a>
  <a href="https://github.com/oven-sh/bun" title="Bun source"><img src="https://img.shields.io/badge/Bun-000000?style=flat&amp;logo=bun&amp;logoColor=white" alt="Bun"></a>
  <a href="https://github.com/sveltejs/kit" title="SvelteKit source"><img src="https://img.shields.io/badge/SvelteKit-FF3E00?style=flat&amp;logo=svelte&amp;logoColor=white" alt="SvelteKit"></a>
  <a href="https://github.com/microsoft/TypeScript" title="TypeScript source"><img src="https://img.shields.io/badge/TypeScript-3178C6?style=flat&amp;logo=typescript&amp;logoColor=white" alt="TypeScript"></a>
  <a href="https://github.com/edbfi/siluet/actions/workflows/ci.yml?query=branch%3Amain"><img src="https://img.shields.io/github/actions/workflow/status/edbfi/siluet/ci.yml?branch=main&amp;event=push&amp;label=CI&amp;style=flat" alt="CI on main"></a>
</p>

Siluet is a private image and video studio that runs on your own machine. Connect your Poyo.ai or ToAPIs key and review each request before anything is sent: Review shows an estimate when a rate is known, or asks you to accept an unknown price. Gallery saves results that pass verification and stay within the mode's limits, and they open offline.

## Quick start

Requires [Bun](https://bun.sh) on Linux or macOS. Tested on glibc Linux (x64 and ARM64) and Apple Silicon macOS.

```sh
bun ci
bun run --bun build
bun run start
```

Open the setup URL printed in the terminal, paste the claim token, and choose a password. Later starts open at `http://127.0.0.1:3000`.

- Data lives in `~/.local/share/siluet` (or `$XDG_DATA_HOME/siluet`). Set `SILUET_DATA_DIR` for a separate installation, and back up the whole directory while Siluet is stopped. Saved prompts are in its `prompts/` folder, which a backup can leave out. If Siluet reports the old development schema, keep that directory as a backup and set `SILUET_DATA_DIR` to a new empty directory.
- Jobs keeps encrypted provider links to completed files, even if a local preview fails or you remove the local copy. Anyone with a link may be able to download the file until it expires. A host administrator and a whole-directory backup have access to both the database and its encryption key. Protect backups separately. Restore the installation as a unit while Siluet is stopped. An older backup can restore links that Jobs later withdrew. Deleting a link cannot erase database journals or backups or revoke access at the provider.
- Image Studio and Video Studio share one Gallery. Depending on the mode, Video Studio accepts public links, local images, WAV audio and MP4 clips. Review shows the limits each clip must meet for Gallery to save it.
- By default, Siluet removes metadata from attached files before upload. Some details in embedded color profiles can remain. Turn cleaning off in **Settings → Privacy** to send the original files after local checks.
- Queue the same draft again in the same tab to add a job to its batch. Review shows which uploads Siluet can reuse and which need to be sent. Each job needs your approval. If you choose **Queue when ready**, keep the tab open while the files finish preparing. Siluet asks again if the terms change.
- **Save prompts** is on by default. In Jobs, **Run again** can restore saved prompts and options. Reattach any media. Turning off **Save prompts** in **Settings → Privacy** asks for confirmation and deletes saved prompts from Siluet. Copies in backups remain.
- In **Settings**, connect API keys under **Providers**, add an optional authenticator under **Security** and choose a theme under **Appearance**.
- **Settings → Diagnostics** lets you review a redacted report or clear local events. Siluet keeps events for up to 30 days within 16 MiB. Signing out keeps them.
- Each browser keeps a sign-in key for this exact address and needs JavaScript. Sign in again if you change ports, use `[::1]` instead of `127.0.0.1`, or clear site data.
- Locked out? Stop Siluet and run `bun run owner:recover`.
- Refresh price estimates with `bun run pricing:refresh` (add `--provider toapis` for ToAPIs) before the expiry Review shows.

## API providers

When you click **Queue**, Siluet sends your prompt and the media or links you selected to your API provider. Each provider publishes its own terms of service and privacy policy.

- Poyo.ai · [Terms of service](https://poyo.ai/terms) · [Privacy policy](https://poyo.ai/privacy)
- ToAPIs · [Terms of service](https://toapis.com/terms) · [Privacy policy](https://toapis.com/privacy)

## Tech stack

| Concern | Choice |
| --- | --- |
| Language | TypeScript with strict type checking |
| Framework | Svelte 5 and SvelteKit 3, with pages rendered in the browser |
| Runtime | Bun, with `@sveltejs/adapter-bun` bound to loopback |
| Database | Embedded Turso with Drizzle ORM |
| Styling | Panda CSS and Ark UI for Svelte |
| Media | sharp for images; TypeScript MP4 checks for video |
| Checks | Biome, `svelte-check`, prek, Bun's test runner and Playwright |

## Development

```sh
bun run dev
prek run --all-files --hook-stage manual
bun run --bun build
bun test --timeout 60000 ./tests/media-cleanup ./tests/installation
bunx --bun --no-install playwright install --only-shell chromium
bun run --bun smoke
```

The manual hooks include `bun run --bun check`, `bun run --bun lint` and `bun run --bun test`. Run these individually for focused feedback.

Commits run only the fast hooks. Run the manual hooks once on the finished change set before you push.

`bun run test` and `bun run check` wait for a machine-wide slot, so parallel worktrees queue instead of running out of memory. One runs at a time by default. On a machine with spare memory, `export SILUET_HEAVY_SLOTS=2` allows two. `SILUET_HEAVY=off` skips it. If another program holds the port, set `SILUET_HEAVY_PORT` to the same free port in every worktree. Focused runs such as `bun test <file>` are not gated. `prek` shows a hook's output only when it finishes, so a queued manual run looks idle; `bun run test` and `bun run check` print the wait message directly.

`bun run test` runs the unit suite in batches of 16 files, each in a fresh `bun test` process, so memory doesn't build up across the suite. `SILUET_TEST_WORKERS` sets how many batches run at once: one on machines with up to 4 GiB of RAM, two otherwise. On a machine with spare CPU and memory, try `export SILUET_TEST_WORKERS=4` in your shell. Use `unset SILUET_TEST_WORKERS` to restore the default. `SILUET_TEST_BATCH` changes the batch size. The run ends with each batch's time and peak memory, and prints the command that reproduces a failing batch. `SILUET_TEST_MAX_MB` fails a run in which any batch goes over that peak. On macOS the peak is the batch process's maxRSS only. With test paths or other arguments, such as `bun run test ./src/lib/server/db`, it runs `bun test` with them directly.

If you use `just`, run it without arguments to list the shortcuts. `just typecheck` runs `bun run --bun check`. `just check` runs the manual prek hooks, including Biome's migration step, which can update `biome.json`.

### Adding a provider

Start with the provider's documented operations. Keep its transports, upload receipts and status parsing under `src/lib/server/providers/<provider>/`. Share a capability only where two integrations need it.

- Add the identity in `shared/providers/connections.ts` under `src/lib`. Check the installation and recovery schemas, gate seed rows and credential selectors in `server/db/`. Existing installations need a migration for new constraints.
- Wire the supported paths under `server/services/`. Review `owner/runtime.ts`, `file-edit/file-providers.ts`, `file-edit/provider-policies.ts`, `jobs/providers/` and `queue/contracts/adapters.ts`. Check submission limits in `server/db/provider-gate.ts`, expiry in `jobs/result-window.ts` and billing and retention messages in `src/routes/jobs/`.
- Before adding a rolling upload window, review how `server/db/file-attempt.ts` and `server/db/draft-copy.ts` undo starts for attempts proven unsent. Both currently use Poyo.ai’s ledger.
- Model release is a separate decision. Review each `QueueKey` in `shared/media-catalog/queue-row.ts`, its request builder, access checks and pricing. Regenerate catalog data with the repository scripts. Keep unsupported operations unavailable. Test each new operation, option or input class at its [test tier](docs/decisions.md#testing-by-contract-family).
- Use fixtures to exercise refusal, uncertain submission, status recovery and failed downloads. Cover upload expiry, progress and retries where supported. Only uploads may retry automatically after an uncertain send.

### Project skills

In each new clone or worktree, restore the workflow skills from the repository root before using them. The installer reads `skills-lock.json`, puts the skills in `.agents/skills/` for Codex and links them under `.claude/skills/` for Claude Code. When changing the selection, update the list in `scripts/skills.ts`, the lockfile and matching paths in `.gitignore`.

```sh
DO_NOT_TRACK=1 bunx --bun skills@1.10.1 install --frozen-lockfile -a codex claude-code
```

Use `just skills-update --check` to preview the latest stable Agent Skills release. It exits 0 when current, 1 for an update or 2 on error. Run `just skills-update` in a terminal to review the skill diff and approve the update. It stops on local edits to the files it would replace. Commit only `skills-lock.json`, then pull and run `just skills-install` in other worktrees after saving any local skill edits. The frozen installer can overwrite them. The `skills-lock` prek hook checks pins and ignore rules offline.

Impeccable is checked in separately. To reproduce its builds, run the following command and leave the installer output untouched.

```sh
DO_NOT_TRACK=1 bunx --bun impeccable@4.10.0 install \
  --providers=codex,claude --scope=project --no-hooks --yes
```

Impeccable installs a harness-specific build in each project's skills directory. Compare these builds to the matching upstream `skill-v<version>` tag after installation. During design work, use the project-local launcher in `.agents/skills/impeccable/scripts/`. Start interactive copy editing with `IMPECCABLE_LIVE_COPY_AGENT=chat` to keep edits in the current agent session.

### CI and platform checks

Use the [edbfi-ci templates](https://github.com/edbfi/edbfi-ci/tree/main/templates) for workflow changes.

The required checks are `ci-ok` and `pr-policy`. On PRs and manual **CI** runs, Linux x64 runs the manual prek hooks, builds once, tests the built server and runs one Chromium smoke test. It checks health, claims a fresh studio and verifies that the owner session survives reload. Pushes to `main` repeat just the build, built-server checks and smoke.

Use `bun run --bun test:browser tests/browser/studio.spec.ts --project=chromium` for a specific journey. Run deferred Bun tests with `bun test --timeout 60000 .qualification.test.ts`. Use the `.qualification.test.ts` suffix for expensive fixtures and resource measurements.

Run the [Seedance 1.0 Pro trial](docs/decisions.md#seedance-10-pro-text-trial) suite with `bun scripts/ci/qualify-seedance-pro.ts` from a clean checkout with dependencies installed. It copies the current commit to a temporary directory, sets the build stamp only there, runs each of its 11 files in a separate process and deletes the copy. A missing or extra file, a skipped test or `test.only` fails the run. All provider replies are fixtures. Ordinary test discovery excludes these files. Without the stamp, running them directly skips every test. `qualify.sh` runs the suite on Linux x64 only.

<details>
<summary>Run the offline HappyWan and Seedance Pro archive, wide Save and mixed export checks on Linux</summary>

Start in a clean checkout with dependencies and Chromium installed. The fixture builds need the full commit and tree IDs, even locally. Run each title in a fresh process with a new invocation ID.

```sh
(
  set -eu
  root=$(mktemp -d /var/tmp/agent.XXXXXXXX)
  trap 'rm -rf -- "$root"' EXIT
  export GITHUB_SHA=$(git rev-parse HEAD) SILUET_WIDE_TREE=$(git rev-parse 'HEAD^{tree}')
  export SILUET_WIDE_CONTROL="$root/shared-control" SILUET_WIDE_CANDIDATE="$root/shared-video"
  export SILUET_PAIR_CANDIDATE="$root/pair-candidate" SILUET_PAIR_POLL_CANDIDATE="$root/pair-poll-candidate"
  export SILUET_SEEDANCE_PRO_CANDIDATE="$root/seedance-pro-candidate"
  for mode in shared-control shared-video pair-candidate pair-poll-candidate seedance-pro-candidate; do
    mkdir "$root/$mode"
    bun tests/browser/prepare-capture-fixture-build.ts "$root/$mode" "$GITHUB_SHA" "$mode"
  done
  bun run --bun test:browser tests/browser/pair-storage.spec.ts tests/browser/happywan-pair.spec.ts tests/browser/happywan-polling.spec.ts tests/browser/seedance-pro.spec.ts --project=chromium --workers=1 --retries=0 --forbid-only
  export SILUET_WIDE_SAVE=1 SILUET_WIDE_MIXED_TEST=1
  for spec in wide-save seedance-pro-save gallery-wide-mixed; do
    for title in ordinary landscape portrait; do
      if [ "$spec" != gallery-wide-mixed ] && [ "$title" = ordinary ]; then continue; fi
      SILUET_WIDE_INVOCATION=$(bun -p 'crypto.randomUUID()') \
        bun run --bun test:browser "tests/browser/$spec.spec.ts" --project=chromium \
        --grep " $title$" --workers=1 --retries=0 --forbid-only
    done
  done
)
```

Save uses Chromium. To repeat mixed export in Firefox or WebKit, run only the `gallery-wide-mixed` loop with `--project=firefox` or `--project=webkit`. Set `SILUET_WEBKIT=1` for WebKit. Only hosted measurements can set budgets.

</details>

**Qualification** runs weekly and on demand in Actions. Linux x64 runs extended Bun tests, selected Chromium and Firefox journeys, focused WebKit tests and a frozen install of the Apple Silicon packages without running their code. Both Linux architectures exercise media budgets, native code and recovery. Both also run the offline HappyWan pair and Seedance Pro journeys in Chromium, beside the local MP4 journeys. The run fails unless every journey in `scripts/ci/guarded-journeys.ts` passes on its first attempt. The workflow also audits dependencies and checks published pricing.

Before admitting a new or wider media profile, run **Qualification** on the candidate and record both Linux results under [D8](docs/decisions.md#d8--linux-and-macos-only). Development and dependency updates need no Mac.

For a release candidate, open **Actions → Release → Run workflow** and select `main` or the branch whose tip is the commit to tag. This runs CI and Qualification again and adds the only macOS job, on hosted Apple Silicon. Linux cannot verify Mac native bindings, filesystem behavior or playback. Playwright WebKit alone cannot verify Safari.

Wait for all jobs to pass and verify the run SHA matches the commit to tag. If the candidate changes, run Release again. The owner tags and publishes after the remaining [D11 checks](docs/decisions.md#d11--v010-waits-for-full-d2-coverage).

See the [spec](docs/SPEC.md), [decisions](docs/decisions.md) and [contributor guide](AGENTS.md).

## License

[AGPL-3.0-or-later](LICENSE). Development skills keep their upstream licenses in [docs/licenses](docs/licenses/).

The Graphics Interchange Format is the copyright property of CompuServe Incorporated. GIF is a service mark of CompuServe Incorporated.
