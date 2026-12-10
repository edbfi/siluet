# Stored prompts (M2)

**Draft for council review, 2026-12-10.** For the implementer of prompt storage, the Save prompts setting, the prompt in Jobs and Run again. Sources: the owner's [decisions of 2026-12-09](decisions.md#owner-decisions-2026-12-09) (prompts are stored by default so Jobs can show them and re-run a failed job; a Privacy switch turns storing off; stored prompts stay out of logs, diagnostics and provider-support reports) and [2026-12-10](decisions.md#owner-decisions-2026-12-10) (turning it off asks "Are you sure?", says every saved prompt will be deleted, and confirming deletes them), [D3](decisions.md#d3--local-persistence-with-embedded-turso-and-drizzle), [D9](decisions.md#d9--save-automatically), [Diagnostics](decisions.md#diagnostics) and [Settings in categories](SPEC-settings.md) (M1), whose council settled the dialog and the setup offer.

## Today

- **Nothing keeps a prompt.** `image_job` and `image_batch` hold the binding digest, provider, credential revision, model, operation, quote, contract and tracking state, but no prompt or option values (`src/lib/server/db/installation-schema.ts`).
- **Review to Queue.** Review signs the canonical outgoing request, which includes the trimmed prompt, and returns a token `<id>.<terms>.<signature>`. Queue posts the draft again with the token. The server rebuilds the request, checks the signature and terms, and in one immediate transaction inserts the job, or a live batch, whose ID is the Review ID. Only the transaction that inserted it dispatches, from the request held in memory. An identical replay finds the binding and returns the job without sending. A submit cooldown refuses before the insert, so no job exists. The five claim seams are `queue/submission.ts` (shipped image, live batch and derived image), `queue/video.ts`, `queue/derived-video.ts` and `file-edit/queue.ts`.
- **Not yet sent.** A file job [waiting in line](SPEC-upload-activity.md#4-waiting-in-line) or holding for a cooldown keeps its reviewed request, prompt included, in dispatcher memory until its last POST. Restart moves it to `unsent` and never sends. A live batch keeps its request in memory for its 120 s dispatch window.
- **Deleted rows stay on disk.** Turso 0.8.4, probed on 2026-12-10 with the repo's driver from a scratch Bun script: after `DELETE` and `wal_checkpoint(TRUNCATE)`, every deleted prompt was still readable in the database file. `PRAGMA secure_delete=ON` is accepted but has no effect, `VACUUM` needs an experimental flag, and overwriting each row with `zeroblob` before deleting it still left one stale copy from an earlier page split. Only removing the file removes the bytes, as [diagnostics' Clear](SPEC-diagnostics.md#store) already does.

## Store

**Choice: a separate embedded Turso file, `<data>/prompts/prompts.db`, with the setting in `studio.db`.** Prompts never enter `studio.db`, because deleting rows there cannot remove their bytes. Deleting every prompt removes `prompts.db`, `-wal` and `-shm`, which is all the owner's decision asks for.

- **Setting.** `studio.db` gains `prompt_storage(singleton INTEGER PRIMARY KEY CHECK (singleton=1), enabled INTEGER NOT NULL CHECK (enabled IN (0,1)), revision INTEGER NOT NULL CHECK (revision>=0))`, seeded `(1,1,0)`: on by default. `installation_schema` moves to version 5 with a new fingerprint, and `verifyInstallationSchema` checks the seed. `installation.id` moves to `v5`, and `inspectLayout` (`src/lib/server/db/installation.ts`) adds `v4` to the old development markers, so startup and `owner:recover` refuse an installation made before this change before taking its lock or opening its database ([D3 delivery](decisions.md#delivery-and-migrations)). Nothing has shipped, so there is no migration.
- **Prompt file.** The folder is 0700 and the files 0600, under the same ownership and link checks as `diagnostics/`. The file has one connection, opened through the existing driver and Drizzle, and is created on the first write while storing is on. Its schema:

  ```sql
  CREATE TABLE prompt_schema (singleton INTEGER PRIMARY KEY CHECK (singleton=1), version INTEGER NOT NULL CHECK (version=1));
  CREATE TABLE job_prompt (
    claim_id TEXT PRIMARY KEY NOT NULL,
    saved_at INTEGER NOT NULL,
    studio TEXT NOT NULL CHECK (studio IN ('image','video')),
    prompt TEXT CHECK (prompt IS NULL OR length(CAST(prompt AS BLOB)) BETWEEN 1 AND 200000),
    draft TEXT NOT NULL CHECK (json_valid(draft) AND json_type(draft)='object')
  );
  ```

  `claim_id` is the Review ID: the job's ID, or a live batch's ID. Opening checks the fingerprint and `quick_check`. A failure makes the store `unavailable`, never resets it: Jobs and Privacy say so, new prompts are not saved, and turning storing off still deletes the files.
- **One queue.** Every write, read, count, turn-on and turn-off runs in a single serialized prompt-store queue (`src/lib/server/services/prompts/`). The claim transaction reads `prompt_storage (enabled, revision)` with the binding, and the seam queues a save only when it read `enabled=1`. The save writes only if, inside its slot, `enabled=1` and the revision still equal what the claim read. A turn-off commits `enabled=0` and the revision, closes the connection and unlinks `prompts.db`, `-wal` and `-shm`, all inside one slot. If closing fails, the handle is discarded and never reused, and the unlink still runs. The deletion succeeds when none of the three files remains afterwards, whether or not the close succeeded: a failed close then logs one fixed line, "Prompt store didn't close.", without content, and the next turn-on opens a fresh file. The unlinked file's blocks are released once the process drops that handle, at the latest when Siluet exits. So no prompt can be written between the commit and the deletion, and no save from a claim made while storing was off, or before a deletion, can store one after storing is turned on again.
- **Unfinished deletion.** While `enabled=0` and any of the three files exists, for example after a failed or partial unlink, the store is `deleting`: it opens nothing, reads nothing and writes nothing. Delete now, or a confirmed turn-off, runs the close and unlink again. Turning storing on first finishes the deletion in the same slot and commits `enabled=1` only if it succeeds; otherwise storing stays off with the failure message below.
- **Startup.** After opening the installation and before serving, a `deleting` store runs the unlink. This finishes a turn-off that a crash interrupted after its commit. If it fails, Siluet still serves with the store `deleting`.

## What is stored and when

- **When.** Only the transaction that inserted a new job or live batch leads to a write. After it commits, the seam queues `save(claimId, snapshot)` and dispatch goes ahead without waiting for it. A replay, a stale or invalid Review and a cooldown refusal write nothing. Live-batch attempts, recovery, status reads and Save never write.
- **What.** The snapshot comes from the `live` request whose signature the claim just verified, never from a separate browser field. `prompt` is the trimmed prompt sent on the wire, or NULL for an operation without one, such as Bria background removal. `draft` holds only what the composer needs to prefill a fresh Review: `{v: 1, provider, model, operation, options, text}`. `options` holds the reviewed enum, integer and boolean values by wire name, including a single job's output count `n`. `text` holds the composer's other free-text inputs by wire name, such as `negative_prompt`.
- **Never in the draft:** URLs, hosts, media slots, staged handles, files and their names, private reference names, a live batch's request count and retry limit, the Review token, the quote, consents, acknowledgements and the cleaning revision. A field the catalog types as a URI or media input is excluded by type. A link the creator typed inside the prompt or a text field is kept as written, because it is part of that text. Siluet never parses, fetches or links it, and the redaction rules below still apply.
- **Off.** With storing off, nothing is written to any file, and Run again is unavailable for that job.
- **Failure.** A write that fails, for example on a full disk or an `unavailable` store, leaves the job without a prompt. It never blocks, delays or fails Queue. The failure logs one fixed line, "Prompt not saved.", without content.
- **Retention.** A prompt is kept as long as its job's history, which lasts for the installation's lifetime ([first saved image](SPEC-first-saved-image.md)). Sign-out and `owner:recover` keep it. Only turning storing off deletes prompts, and only from the running installation: a backup copied earlier keeps its own, and restoring it restores them and its setting.

## Save prompts in Privacy

Settings › Privacy shows a second row, **Save prompts**, below Remove metadata before upload. The switch is a native `<input type="checkbox" role="switch">`, and both paragraphs describe it:

- "Keep each job's prompt and options on this computer, so Jobs can show them and run a failed job again. Prompts never go into diagnostics or support reports."
- The count, such as "128 saved prompts", "1 saved prompt" or "No saved prompts". If the store is `unavailable`, it reads "Saved prompts are unavailable." If a deletion was left unfinished, it reads "Storing is off, but saved prompts are still on this computer." with **Delete now**.

**Turning on** saves immediately (`enabled=1`, revision + 1). **Turning off** opens the shared `ConfirmDialog` (Settings [accessibility](SPEC-settings.md#accessibility): `alertdialog`, Cancel focused first, both buttons disabled while it runs, a failure shown in the dialog). Opening it re-reads the count from `/settings/privacy/state`, which gains a `prompts` object `{enabled, revision, count, state}`. The dialog always opens, even at zero:

| Count | Title | Body | Confirm |
| --- | --- | --- | --- |
| 2 or more | Are you sure? | "Turning off Save prompts deletes all 128 saved prompts from Siluet. Copies in a backup are not affected. Jobs stops showing them, and Run again can't fill them in. New jobs won't save their prompts." | Turn off and delete |
| 1 | Are you sure? | The same, with "deletes the saved prompt". | Turn off and delete |
| 0 | Are you sure? | "Siluet hasn't saved any prompts yet. New jobs won't save their prompts." | Turn off |
| unknown | Are you sure? | The same as 2 or more, with "deletes every saved prompt". | Turn off and delete |

The count is a snapshot. Confirming deletes every prompt, including one saved after the dialog opened. Cancel leaves storing on, and the switch returns to on.

**Server.** The `?/prompts` and `?/offer` actions both take the prompt `enabled`, `expectedRevision` and `confirm`, and apply these rules before either changes any setting:

- A request that leaves Save prompts off without `confirm=delete` answers 409 and changes nothing, whatever else it says.
- A stale `expectedRevision` answers 409 "Changed in another tab".
- A confirmed turn-off runs the slot above, then answers with the new state. If any of the three files remains, storing stays off, the dialog shows "Storing is off, but Siluet couldn't delete the saved prompts. Try again.", and the row offers Delete now.
- Delete now and any confirmed turn-off while storing is already off run the close and unlink again, with the same 409 rules.
- A request that keeps Save prompts on while it is on leaves the prompt store and every saved prompt untouched. A request that turns it on while it is off finishes any unfinished deletion first, as above.

**Setup offer.** `/settings/privacy?offer` shows both rows. Continue posts both choices to `?/offer`. If Save prompts is off, Continue first opens the dialog, normally with the zero-count copy. The action checks both revisions and, inside the prompt-store slot, saves both settings in one `studio.db` transaction under the rules above: kept on, it touches no prompt file; turned off, it runs the turn-off's close and unlink; turned on from off, it finishes any unfinished deletion before committing `enabled=1`. As the default action does today (`src/routes/settings/privacy/+page.server.ts`), a changed cleaning revision then retires every file staged under an earlier one. It redirects to Studio home only after all of that succeeds; a failed deletion keeps the offer open with the dialog's failure message. Cancel keeps the offer open, with Save prompts back on.

## Jobs

- **Preview.** Each job, and each live batch once, shows "Prompt" with its first 160 code points on one line, whitespace collapsed, ending with "…" when cut. The history load reads the previews for the listed claim IDs in one query. It never reads full prompts, so the 2 s reload stays small. A row whose operation takes no prompt, such as Bria background removal, shows no Prompt line and no "Prompt not saved.", and Privacy's count includes it.
- **Full prompt.** A native `<details>` labelled "Show full prompt" fetches `GET /jobs/[jobId]/prompt` on each open. The endpoint is owner-only, added to admission's `endpointRoutes`, and answers `private, no-store` with `{prompt}` only, or 404 when nothing is stored. The other free text stays in the store for Run again. The prompt renders as plain text (`white-space: pre-wrap`), never as HTML or links. URLs inside it are shown as written: the page is the owner's own.
- **No prompt.** Otherwise the job shows "Prompt not saved.", or "Saved prompts are unavailable." with a link to Settings › Privacy. Settled history stops reloading, so the page also reloads `studio:jobs` when its tab becomes visible again. A reload or fetch that finds no row closes the disclosure, discards its loaded text and removes Run again.

## Run again

Run again starts a fresh Review prefilled from the stored prompt and options. It never resubmits, replays or changes the old job.

- **Where.** A link, named "Run again" and described by the job's title, on a job whose state is `failed`, `rejected` or `unsent`. In a live batch, it sits on each request whose outcome in batch history (`batchHistory`, `src/lib/server/services/jobs/batch-history.ts`) is `failed`, `rejected` or `unsent`, including an `unsent` request with no attempt rows, and prefills one request with no retries: never the batch's count or retry limit. It appears only when a prompt row exists, including one with a NULL prompt. Uncertain (`unknown`) and completed jobs and requests don't offer it ([open question 1](#open-questions)).
- **Prefill.** The link opens `/image?from=<id>` or `/video?from=<id>`, chosen by the stored `studio`, where `<id>` is the `image_job.id` of a job without a `batch_id`. A batch request opens `/image?from=<batchId>&slot=<n>`: the `image_batch.id` and the request's `slot` (1 to `request_count`), never an attempt's job ID, because a request can have no attempt row, and an early attempt can fail while a later one completes. The URL carries only these identifiers. The page load checks eligibility before reading the store: a job must be in one of the eligible states above; a batch request's outcome, recomputed by `batchHistory` over all of that slot's attempts, must be `failed`, `rejected` or `unsent`. It then reads the draft stored under the claim ID, the job's or the batch's, and returns it in page data with `private, no-store`. Anything else, including a batch attempt's job ID in `from`, gets the missing-row notice below. The composer applies the draft as it does a model switch:
  - the prompt and free text are always restored;
  - a model or operation no longer offered keeps the prompt only, with "This model is no longer available. Your prompt is filled in.";
  - options that no longer validate return to the model's defaults, with "Some options changed back to their defaults.";
  - media slots start empty, with "Attach the files or links again. Siluet doesn't keep them.";
  - an unconnected provider follows the composer's existing Settings link.
- **After prefill.** The composer removes `from` and `slot` with `replaceState`, so reloading discards the draft as it does today. With no stored row, for example after a deletion, the composer opens empty with "This job's prompt is no longer saved."
- **Review.** The prefilled composer starts at the draft, never at Review. Review and Queue are unchanged: a new Review ID, quote, consent, acknowledgements and cleaning revision, and a new job that saves its own prompt if storing is on. A single multi-output job keeps its reviewed `n`, shown again in that fresh Review.

## Not-yet-submitted jobs

Sending never reads the prompt store. A job in line, in a hold or cooldown, or inside a live batch's dispatch window sends the prompt held in dispatcher memory. That memory comes from its own claim, and deletion never touches it. Turning storing off deletes such a job's stored copy, and nothing writes it again. The job still sends exactly what was reviewed. Jobs then shows "Prompt not saved.", and if that job stops `unsent` it has no Run again. This follows the council's advice on M1: deletion covers stored history only. Queueing is the creator's authorization to send, and storing off only stops keeping prompts.

## Redaction

A stored prompt never appears in:

- console output: store failures log fixed lines only;
- diagnostics events, details or excerpts, which carry `promptChars` at most. Diagnostics never reads the prompt store. A status read without the prompt in memory still withholds provider text ([diagnostics](SPEC-diagnostics.md#redaction-at-write-time), item 5);
- the provider-support report's preview, copy or download. **Add prompt** stays paste-only, and nothing inserts a stored prompt;
- `/activity`, Gallery records, set manifests, filenames, URLs, `studio.db` and its WAL;
- `localStorage`, `sessionStorage` and IndexedDB.

Every response that carries one (Jobs data, `/jobs/[jobId]/prompt` and a prefilled studio page) sends `private, no-store`.

## Bundle

There is no new dependency and no new Ark part. The dialog is the shipped `ConfirmDialog`, the disclosure is native `<details>`, and the prefill arrives as page data. Each slice records its measured client delta and stays within the [bundle budget](../scripts/bundle-budget.ts) without raising it.

## Acceptance

- **Sentinel bytes.** Plant distinct prompt, negative-prompt and option markers through each claim seam: shipped, derived and file images, a live batch, text and derived video, and a file job waiting in line.
  - With storing on, the markers appear in `prompts.db` or its WAL and nowhere else under the data directory, scanned as raw bytes: `studio.db*`, `diagnostics/`, scratch and Gallery included.
  - After a confirmed turn-off, and with storing off from the start, no marker appears in any file under the data directory, and the three prompt files do not exist.
  - No marker appears in console output, diagnostics events, the report's copy or download, `/activity` or browser storage.
- **Atomicity.** A write queued before a turn-off is deleted by it. A claim that commits before a turn-off but writes after it stores nothing, also after storing is turned on again, and so does a claim made while storing was off. A turn-off interrupted after its commit is completed at startup before serving. A failed close whose unlinks all succeed completes the deletion: storing is off, Privacy reads "No saved prompts" without Delete now, the fixed close line is logged, and turning storing on opens a fresh file without reusing the old handle. A partial unlink and a restart with leftover files each leave storing off, the store `deleting` with no reads or writes, and Delete now offered; turning storing on then deletes the leftovers first or stays off.
- **Server rules.** A turn-off without `confirm=delete` is refused with 409 and changes nothing, from the page or a hand-made POST to `?/prompts` or `?/offer`. A stale revision is refused with 409. Continuing the offer with Save prompts on keeps every saved prompt and its file. The offer retires stages under an earlier cleaning revision; when it turns Save prompts off, it redirects only after a successful deletion. Replays, stale Reviews and cooldown refusals write nothing. A failed write never blocks Queue.
- **Not yet sent.** A job waiting in line when storing is turned off sends a POST body with its reviewed prompt, byte for byte, and then shows "Prompt not saved.".
- **Jobs.** The preview is cut at 160 code points, and the full prompt loads on open as `{prompt}` only. Unauthenticated, the endpoint answers 401 with no prompt data; authenticated, it answers 404 after deletion. With a settled job open in two tabs, turning storing off in one makes the other, once visible again, drop the preview, the loaded disclosure and Run again. A Bria job shows no Prompt line, is in Privacy's count and offers Run again after a failure. Run again appears only on the listed states and only when a row is stored.
- **Run again.** The prefill restores the prompt, text and valid options. It covers a retired model, an invalid option and a missing row, and leaves media slots empty. From a batch with one failed request among completed and uncertain ones, it prefills one request with no retries. An `unsent` request with no attempt rows in a closed batch offers Run again and prefills. A request whose first attempt failed and whose retry completed offers no Run again, and a hand-made `from=<batchId>&slot=<n>` for it, or `from=<failed attempt's job ID>`, prefills nothing. A `from` naming a completed, uncertain or pending job prefills nothing. A new Review is required, and the old job's row and binding are unchanged.
- **Privacy, in Chromium and Firefox with one worker.** The row shows its count. The dialog always opens, with the zero, one and many copy. Cancel restores the switch, and confirming deletes. Both rows appear in the setup offer and save on Continue. Everything works by keyboard at 320 px, in light and dark.

## Slices

1. **Store, setting and deletion.** `prompt_storage`, schema version 5 and marker `v5`, the prompt store and its queue, writes at the five claim seams, the Privacy row and dialog, the setup offer, startup completion, and the sentinel and atomicity tests. The README says prompts are saved locally by default and how to turn this off, and its backup line adds that saved prompts are in `prompts/`, which a backup can leave out.
2. **Jobs.** The preview, the full-prompt endpoint and the "not saved" and "unavailable" states.
3. **Run again.** The link, the `from` prefill in Image and Video Studio, and its notices.

Storing and its opt-out land together in slice 1, so no build stores prompts without the switch.

## Open questions

1. **Run again on uncertain jobs.** Owner decision. [D1](decisions.md#d1--one-creator-on-one-machine) lets the creator choose whether to risk a second charge after a lost acknowledgement, but the owner asked for re-running *failed* jobs. *Recommendation:* leave `unknown` jobs out for now and keep Check submission. Add Run again there later only with Review's existing duplicate-charge warning.
2. **Schema version 5.** Under D3's pre-release precedent, it refuses every current development installation until the owner chooses a new data directory. *Recommendation:* proceed. The owner removed the placeholder directories on 2026-12-09.

Resolved in this draft: prompts get their own file, because Turso keeps deleted bytes. Sending never reads the store, so deletion cannot affect a job not yet sent. Turning storing off keeps nothing, not even options without the prompt. Jobs shows a preview and loads the full prompt on demand. Diagnostics stays unchanged and never reads the store.
