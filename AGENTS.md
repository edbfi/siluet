# Siluet

Read the [capability map](docs/SPEC.md), relevant module spec and [decisions](docs/decisions.md). Write original code, fixtures and designs. Never consult the old Poyo Studio checkout or history. Preserve license notices.

Use Bun/Bunx. [D1](docs/decisions.md#no-native-tools) bars native helpers and redundant packages.

Use the relevant skills from `addyosmani/agent-skills` pinned in [skills-lock.json](skills-lock.json). In new clones and worktrees, [restore them](README.md#project-skills) with `just skills-install`.

## Workflow

- Keep routine plans in scratch. `tasks/` tracks releases and operations.
- Start from the spec. Review every spec change and consequential decision with `council`. Verify findings. Council confirmation approves a spec for implementation. Resolve disagreements with its recommendation. Record durable decisions and reasons in `docs/decisions.md`. Bring audience, access, spending or scope changes to the owner with a recommendation.
- Deliver one outcome at a time, starting with a reproduction or failing test. Test each new operation, option or input class at its [test tier](docs/decisions.md#testing-by-contract-family). Keep tests beside the code and browser journeys in `tests/browser/`.
- For mockups, use [Impeccable](README.md#project-skills) and `frontend-design` with the same brief and fixtures. The owner chooses the direction unless delegated. Use Panda tokens, recipes and utilities. Verify styles and Ark UI states on built pages.

## Architecture

Group by domain. Split files when responsibilities change independently. Keep private helpers with their caller. Paths below are relative to `src/lib/`.

- Keep routes and runners thin. Coordinate work in `server/services/<domain>/`.
- Isolate adapters in `server/providers/<provider>/`. Validate responses there. Adapters never import other providers. Keep secrets, environment access and provider calls server-only.
- Separate pure rules from I/O. Enforce atomic checks in `server/db/` transactions. Storage never calls providers.
- Put browser-safe logic in `shared/<domain>/` and components with their feature.

## Providers

Follow [Adding a provider](README.md#adding-a-provider). Share only behavior demonstrated by multiple providers. Use exhaustive typed maps or switches for shared provider dispatch. Make unsupported cases explicit.

For catalog changes, check the relevant model section and shared rules. Use `bun run catalog:coverage --write` for the [inventory](docs/catalog-engine-inventory.md). Review the generated diff and explain changes in the PR. Keep [current status](docs/decisions.md#recording-catalog-status) out of Save limits and test histories. Reuse shared fixtures for identical setup. Write expected wire fields and ordering independently of the production request builder.

Record official sources, model evidence and unknowns beside adapters or tests. Define credential handling, media access, retention and diagnostic redaction in the module spec before implementation. Use fixtures in CI.

Route local files through [upload activity](docs/SPEC-upload-activity.md). Show progress on both legs and record each attempt as a redacted [`upload.*` event](docs/SPEC-diagnostics.md). After an uncertain send, only uploads may retry automatically.

Billable calls require owner approval. [D2](docs/decisions.md#docs-first) covers eligible v0.1.0 checks up to 2,000 credits total per provider. Share a grouped plan and estimate first. Before each call, verify remaining budget including provisional charges and notify the owner. Record dates and credits beside adapter tests.

## Delivery

Review the diff for regressions and remove obsolete code. Update callers, tests and docs. Keep docs brief. Link unchanged rules and date pre-implementation descriptions. Cite local paths and symbols instead of line numbers for live code. Leave generated files to their tools.

The manual prek run includes lint, unit tests and type checking. Commits run only fast hooks. Run the [local checks](README.md#development) once on the finished change set before pushing, and use focused tests while iterating. Use signed-off Conventional Commits (`git commit -s`). Use Conventional PR titles. Follow the global PR workflow.
