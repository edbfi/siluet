# Siluet

A local studio for image and video models. [README.md](README.md) covers running and checking it.

## In development

- **Stored data.** Write no conversion. A studio opens only a data directory with its own schema name, and refuses any other. The name is a hash of the SQL statements, comments included, so a change to what a column holds, to the files beside the database or to how secrets are sealed needs a new one too, for example through a comment in the schema.
- **The catalog.** Every running copy reads the catalog, which is published every day. Raise `catalogFormat` for a change that it could not read.
- Write no compatibility code, redirect or version chain. Code, comments, names, tests and docs describe only what exists now, never an earlier design.

## Rules

- **The provider is the authority on its models.** Show what it publishes, send what the user chose and show its answer. Models are data, so no model name or ID appears in application code. The prompt styles in `prompts/` are data too, and name the models they suit.
- **Be strict about money and secrets, and lenient about everything else.** Never repeat a request that may cost money when its outcome is unknown.
- **Calls that cost credits need the owner's approval.** Tests never contact a provider or the internet.
- **Give each module one reason to change.** Split a file where unrelated changes meet, not because it is long, and keep a state machine or a parser whole. Write each rule about money, secrets or privacy in one place, where a test can reach it alone.
- Keep files plain and readable. An interface or layer needs two real users, and an option needs one now.
- Text the user sees is plain, short and specific. Comments explain what the code cannot show.

## Layout

Paths are under `src/lib/`, except those of the last two rows.

| Folder | Holds |
| --- | --- |
| `core/` | Shared types and pure rules, without input or output. `contract.ts` is what pages and server tell each other, and `form/` reads a model's schema as a form. |
| `providers/` | One folder for each provider: its driver, and the `source.ts` and corrections that the pipeline reads. A new one is added to `index.ts`. |
| `server/` | `door.ts` decides when the studio is open, and works while it is locked. `studio.ts` is everything that works only while it is open. `sources.ts` names the providers it uses. |
| `server/jobs/` | From Send to a saved file. `worker.ts` decides which job is due and hands it to one step: `prepare.ts`, `submit.ts`, `follow.ts`, `charges.ts` or `save.ts`. `send.ts`, `actions.ts` and `views.ts` answer pages. |
| `server/catalog/` | Checking a catalog and keeping it up to date. The pipeline checks its output with the same code. |
| `server/crypto/` | Deriving keys, with every label in `derive.ts`, wrapping the master key with the owner's secrets in `slot.ts`, and sealing small values in `seal.ts` |
| `server/storage/` | `directory.ts` decides who may use the data directory: its checks, marker and lock. `keyring.ts` keeps the wrapped master key, `claim.ts` gives a directory its owner, and `storage.ts` opens the encrypted database, with the tables of `schema.ts`. |
| `server/files/` | Writing a file without filling the disk, and telling its type |
| `server/owner/` | The signed endpoints, sessions, the authenticator, the recovery key's step and recovery in a terminal |
| `server/http/`, `server/net/` | What comes in, and the only ways out to the network: pinned to public addresses, with limits |
| `server/media/`, `media/` | Private files: serving them, and showing them in a page |
| `session/` | The browser's half of the session. `owner-requests.ts` signs its requests, and only `session-client.ts` changes the tab's session. |
| `composer/` | The form in a studio, one file for each kind of control. Jobs, uploads and sending reach it through its props. |
| `jobs/` | What a tab keeps between pages, and how jobs are shown |
| `activity/`, `components/`, `styles/`, `assets/` | What pages are built from |
| `pipeline/` | Builds the catalog from the providers' public pages and publishes it |
| `catalog/`, `prompts/` | The catalog that comes with the app, and the prompt styles of the enhancer |

- `tests/imports.test.ts` holds the direction of imports. `core/` imports nothing outside itself, the server no page folder, a page folder never the server, the composer never `jobs/`, and the app never the pipeline. Move what two sides need into `core/`.
- In the app, only a driver knows a provider's addresses, field names and errors. The form may recognize general names, such as `image_url`, but holds no rule for one provider. Drivers never import each other, and neither do the pipeline's page readers. A driver reaches the network only through the `fetch` it is given.
- The pipeline, and the app code it loads, import no npm package, since its daily jobs install none. A refactor of it leaves the published catalog byte for byte the same: record the pages once, then give them to `buildAll` as its `get` on both versions.
- `pipeline/names.ts` names a model after its ID, and shows the ID itself where that gives no clear and distinct name. Reviewed spellings and makers are in `names.json`, and names that no rule gets right in a provider's `corrections.json`.
- Only `server/http/admission.ts` decides whether a request needs a session. A route that is not listed there does.
- A provider's limits count starts, also across a restart. Take one with `takeStart` in the transaction that records the request.
- Only `submit.ts` submits a job, after recording it as `submitting`. A submission whose outcome is unknown is never repeated: the job follows its known task if it continues one, and is `uncertain` otherwise.
- Only `changeJob` in `table.ts` changes a job's state. `claims.ts` decides which job follows a task that needs input.
- Request text never enters the database. It lives in `requests.ts`, and in sealed files only if the owner turned on "Save prompts". Lists show the first line of a saved prompt. Activity, Diagnostics, addresses and page titles never do. Provider text about a job passes `quote.ts` before it is stored: the database and Diagnostics get none that may repeat a request, and what was left out is sealed beside the saved prompts, for as long as every prompt it may quote is saved.
- Only `door.ts`, and `owner/recover.ts` in a terminal, hold the master key. They take it from the keyring with the owner's password or recovery key, and never after a restart by themselves. A successful unwrap is the only check of a password: store nothing else that could test one.
- Locking ends the process, since JavaScript cannot erase a key for certain. It first finishes the requests that were let in and waits for the answer to a submission. Nothing leads out of `locking`, so whatever `door.ts` awaits, it looks at the state again afterwards.
- While the studio is not open, requests get 423 with a reason, and nothing is done. The tab waits, and repeats only reads.
- The keyring changes first, then the database: `adoptKeyring` ends the sessions of an earlier keyring, also when the studio opens after a stop in between.
- Nothing private is written in plain, also not to `$TMPDIR`: `storage.ts` keeps Turso's temporary data in memory. `leak-scan.test.ts` scans a killed studio. Pictures, videos, previews and attachments are still plain files.
- Turso calls its encryption experimental. Pin its exact version, and read the storage and leak tests and its release notes before every update, on ARM too.
- Seal secrets inside the database with `storage.secrets` as well. Pass provider text through `redact` before storing it.
- Drafts, uploads, prompt reviews and unanswered sends live in the tab's `Workspace`. It repeats a send only with its own Send ID, and a prompt review never repeats a request.

## Working here

- Use Bun and Bunx, never the Node runtime, npm or npx, and no native helper programs. `node:` modules are fine.
- Keep tests beside the code and browser journeys in `tests/browser/`. Prefer a few strong tests of behavior. `tests/fixtures/studio.ts` runs an open studio with a scripted provider and clock, and `tests/fixtures/door.ts` the way into it.
- While working, run focused tests. Run the manual prek hooks, the build, the smoke test and the journeys once before you push.
- Use signed-off Conventional Commits (`git commit -s`) and Conventional PR titles. Changes reach `main` through pull requests.
- There is no release yet, and `package.json` says `0.0.0`. The last pull request before a release sets its version there and adds `--branch` with its tag to the README's `git clone` command. The tag is the plain version, such as `1.2.3`, and the GitHub release is titled `v1.2.3`.
- Take workflow changes from the [edbfi-ci templates](https://github.com/edbfi/edbfi-ci/tree/main/shared_ci/templates).
- For interface work, use the pinned skills `impeccable` and `frontend-design`, and the Panda tokens and recipes in `panda.config.ts`.
- Keep plans and notes out of the repository. Leave generated files to their tools, and preserve license notices.
