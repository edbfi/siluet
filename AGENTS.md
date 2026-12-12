# Working on Siluet

Read the [ground-floor spec](docs/SPEC.md) and [decisions](docs/decisions.md). Siluet has its own capability map, milestones and releases. Author its code, fixtures and designs from scratch. Keep the old Poyo Studio checkout and history out of research and implementation.

Keep documentation short and tied to a reader and task. Prefer an existing README or decision entry. Keep provider evidence with the adapter or test that uses it, and omit standalone research reports and unused fixtures. Preserve required license notices.

## From a requirement to a release

- Use `spec-driven-development` for the capability map in `docs/SPEC.md` and for a module's `docs/SPEC-<id>.md`. Review every new or revised spec with the `council` skill and verify its findings. A spec the council confirms is approved for implementation; resolve remaining disagreements with the council's recommendation and record the reason. Bring changes to audience, access, spending or product scope back to the owner with a recommendation.
- Use `planning-and-task-breakdown` for a short `tasks/plan.md` and a verifiable `tasks/todo.md`. Retire the plan when its work is complete. Keep durable decisions and their reasons in `docs/decisions.md`.
- Use `incremental-implementation` and `test-driven-development` to deliver one observable outcome at a time. Reproduce a failure or specify the expected behavior with a failing test, then run the focused checks as the code changes.
- Use `code-review-and-quality` before filing. Trace routes, imports, failure paths and supported model inputs. Remove code made obsolete by the change. Run the [local checks](README.md#development) before committing.
- Use council independently for consequential decisions and reviews. Verify findings against official sources or tests. For design, use Impeccable and the frontend design skill with the same task and fixtures across mockups. The owner chooses the visual direction.

## Module boundaries

Organize files by responsibility and domain throughout the repository. Add a category when real files belong together. Give each file one reason to change, with a descriptive name such as `submission.ts` or `status.ts`. Keep private helpers with their caller.

- Keep SvelteKit route handlers and job runners thin. Put multi-step orchestration under `src/lib/server/services/<domain>/`.
- Give each provider a server-only home under `src/lib/server/providers/<provider>/`. Group image and video operations, model inputs, uploads and job handling within the provider as its contract requires. Share only behavior evidenced by multiple adapters. Providers have no dependency on one another.
- Put storage operations behind focused database functions when an approved module first needs persistence. Keep provider calls out of the storage layer.
- Put types and behavior that can reach the browser under `src/lib/shared/<domain>/`. Keep secrets, environment access and provider requests under `src/lib/server/`. Group components by the feature that uses them.
- Style production Svelte components with Panda tokens, recipes and utilities. Check the generated styles on the built pages, including the states exposed by Ark UI.
- Keep focused tests near the behavior they exercise. Put browser tests in `tests/browser/`. Keep generated files under their tool's control.

## Provider work

Research the provider's own documentation. Record the source and model-specific evidence for inputs, uploads, submission acknowledgements, job IDs and statuses, result retrieval, expiry and retry guarantees. Preserve unknowns. Author fresh fixtures for CI, including confirmed failure, uncertain submission and failed download. A live billable generation or edit needs express owner approval, which D2 makes standing for paid checks: at most 2,000 credits total per provider, with a grouped plan first and a heads-up before each call ([docs first](docs/decisions.md#docs-first)). The module spec defines credential handling, media access and retention, and diagnostic redaction before implementation.

Local files reach a provider through [upload activity](docs/SPEC-upload-activity.md) ([decision](docs/decisions.md#uploads-in-the-background)). Show progress for both legs, retry only an upload, never a submission, and record each attempt through the redacted [diagnostics](docs/SPEC-diagnostics.md) `upload.*` events.

## Tools and pull requests

Use Bun or Bunx for JavaScript runtimes, packages, installers and scripts. Add no native tool or package the stack already covers (D1). Use Biome and prek for local checks. The general [edbfi-ci templates](https://github.com/edbfi/edbfi-ci/tree/main/templates) are the automation source.

Use signed-off Conventional Commits (`git commit -s`). File PRs with `file-pr` and use `babysit-pr` through Ready. At Ready, squash-merge against the reviewed head SHA. After GitHub reports `MERGED`, verify each branch tip matches that head before removing the PR worktree and branches. Report a mismatch or another stopping condition to the owner. Finish with a clean `main` at `origin/main`.

## Project skills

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
