# Siluet

A local studio for image and video models. [README.md](README.md) covers running and checking it.

## Released

People keep their pictures, jobs and keys in Siluet. A change to what it stores comes with a conversion from every released version and a new schema name. The name is a hash of the SQL statements, comments included, so a change to what a column holds, to the files beside the database or to how secrets are sealed needs one too, for example through a comment in the schema. Released versions also read the published catalog, so raise `catalogFormat` for a change that they could not read, and release that version as soon as it is merged: the catalog is published every day. Apart from that, write no compatibility code, redirect or version chain. Code, comments, names, tests and docs describe only what exists now, never an earlier design.

## Rules

- **The provider is the authority on its models.** Show what it publishes, send what the user chose and show its answer. Models are data, so no model name or ID appears in application code.
- **Be strict about money and secrets, and lenient about everything else.** Never repeat a request that may cost money when its outcome is unknown.
- **Calls that cost credits need the owner's approval.** Tests never contact a provider or the internet.
- Prefer few, plain, readable files. Add no abstraction without two real users, and no speculative options.
- Text the user sees is plain, short and specific. Comments explain what the code cannot show.

## Layout

Paths are under `src/lib/`.

| Folder | Holds |
| --- | --- |
| `core/` | Shared types and pure rules. Everything may import it, and it does no input or output. |
| `server/` | `studio.ts` opens everything from one data directory. `sources.ts` names the providers it uses. |
| `server/jobs/` | From Send to a saved file. `worker.ts` decides which job is due and hands it to one step: `prepare.ts`, `submit.ts`, `follow.ts`, `charges.ts` or `save.ts`. `send.ts`, `actions.ts` and `views.ts` answer pages. |
| `server/storage/` | The data directory, its marker, lock and key, and the schema |
| `server/owner/` | Claiming, sign-in, the authenticator, sessions and recovery |
| `server/net/` | The only ways out to the network: pinned to public addresses, with limits |
| `server/media/`, `media/` | Private files: serving them, and showing them in a page |
| `session/` | The browser's half of the session |
| `composer/` | The form that a model's schema describes, one file for each kind of control |
| `jobs/` | The contract between pages and server, what a tab keeps between pages, and how jobs are shown |
| `activity/`, `components/`, `styles/` | What pages are built from |

- Only a driver knows a provider's addresses, field names and errors. Drivers never import each other, and they reach the network only through the `fetch` they are given.
- Only `server/http/admission.ts` decides whether a request needs a session. A route that is not listed there does.
- Requests may take part in a limit, so take a start with `takeStart` in the transaction that records the request.
- Only `submit.ts` submits a job, after recording it as `submitting`. A submission whose outcome is unknown is never repeated: the job follows its known task if it continues one, and is `uncertain` otherwise.
- Only `changeJob` in `table.ts` changes a job's state. `claims.ts` decides which job follows a task that needs input.
- Request text never enters the database. It lives in `requests.ts`, and provider text about a job passes `quote.ts` before it is stored.
- Seal secrets with `storage.secrets`. Pass provider text through `redact` before storing it.
- Drafts, uploads and unanswered sends live in the tab's `Workspace`. It repeats a send only with its own Send ID.

## Working here

- Use Bun and Bunx, never Node, npm or npx, and no native helper programs.
- Keep tests beside the code and browser journeys in `tests/browser/`. Prefer a few strong tests of behavior. `tests/fixtures/studio.ts` runs a whole studio with a scripted provider and clock.
- While working, run focused tests. Run the manual prek hooks, the build and the journeys once before you push.
- Use signed-off Conventional Commits (`git commit -s`) and Conventional PR titles. Changes reach `main` through pull requests.
- The last pull request before a tag sets the new version in `package.json` and in the README's `git clone` command. The tag is the plain version, such as `0.1.0`, and the GitHub release is titled `v0.1.0`.
- Take workflow changes from the [edbfi-ci templates](https://github.com/edbfi/edbfi-ci/tree/main/shared_ci/templates).
- For interface work, use the pinned skills `impeccable` and `frontend-design`, and the Panda tokens and recipes in `panda.config.ts`.
- Keep plans and notes out of the repository. Leave generated files to their tools, and preserve license notices.
