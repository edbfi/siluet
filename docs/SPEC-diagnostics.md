# Diagnostics

**Revised after council round 2**, 2026-12-08; awaiting re-review. Requested by the owner on 2026-12-08 alongside upload retries ([upload activity](SPEC-upload-activity.md)). [Roadmap](SPEC.md) · [Diagnostics decision](decisions.md#diagnostics) · [D1](decisions.md#d1--one-creator-on-one-machine) · [D3](decisions.md#d3--local-persistence-with-embedded-turso-and-drizzle) · [No native tools](decisions.md#no-native-tools)

When an upload or another provider call keeps failing, the creator needs to see what happened and hand the provider's support a report they can trust to hold no secrets. Siluet records structured events in a private local store, shows them in Settings and builds a copyable report. Siluet never sends either anywhere.

## Today

- **Output.** Server code writes a few fixed `console.error` and `console.info` lines (`src/hooks.server.ts:19-37`, `src/lib/server/services/owner/runtime.ts:56,199-207,240`, `src/lib/server/services/gallery/storage.ts:76`, `src/lib/server/services/queue/submission.ts:401`). The launcher forks the server and pipes its stdout and stderr to its own (`scripts/start.ts:29-37`), so they reach whatever terminal or service manager runs `bun run start`. Nothing is kept, structured or correlated. `runtime.ts:199-200` prints the claim token, which must stay on the console only.
- **Redaction.** `redactPrompt` hides links in prompt text for Review's request preview, including schemeless, bare-host and `user:pass@` forms (`src/lib/shared/image-studio/review.ts:40-106`). The request previews replace media URLs with labels (`src/lib/shared/video-studio/request.ts:92-101`, `src/lib/server/services/queue/derived-video.ts:295-306`, `src/lib/components/image-studio/outgoing-body.ts`). No code redacts anything for a log.
- **Specs.** Approved specs already keep prompts, keys, paths, media bytes and raw provider responses out of diagnostics ([Image Studio](SPEC-image-studio.md), [first saved image](SPEC-first-saved-image.md)). They also keep reference URLs and hosts out ([reference edit](SPEC-seedream-reference-edit.md), [multi-reference](SPEC-seedream-multi-reference-edit.md), [Seedance keyframes](SPEC-seedance-keyframes.md), [video edit](SPEC-seedance-video-edit.md)), and URI-typed wire fields at any depth ([catalog engine](SPEC-catalog-engine.md), G8). Uploaded-file hosted URLs, filenames, paths, raw receipts and provider error detail stay out of Jobs and diagnostics ([catalog engine](SPEC-catalog-engine.md), G8d). This spec implements those rules and amends one narrowly: bounded, redacted provider error excerpts ([decision](decisions.md#diagnostics)).
- **Prompts.** Siluet stores no prompt: `image_job` has no prompt column (`src/lib/server/db/installation-schema.ts:93-164`), and the first saved image keeps prompts out of logs and diagnostics.
- **Storage.** `studio.db` is one Turso connection whose work runs in one queue (`src/lib/server/db/installation.ts:149-160`). Startup refuses any schema whose DDL fingerprint differs (`src/lib/server/db/recovery-schema.ts:4-16`), so a new table there would break every existing installation ([D3 delivery](decisions.md#delivery-and-migrations)).
- **Evidence for correlation.** File slots record outcome codes only (`src/lib/server/db/file-attempt.ts:7-19`). ToAPIs error bodies may carry `request_id` (`src/lib/server/providers/toapis/video.ts:66-74`). Poyo.ai documents no request ID ([error codes](https://docs.poyo.ai/api-manual/error-codes.md), accessed 2026-12-08). Task IDs pass `isTaskId`, `^[A-Za-z0-9_-]{1,256}$` (`src/lib/server/providers/image-job.ts:124-126`).

## Store

**Choice: a second embedded Turso database, `<data>/diagnostics/diagnostics.db`, through the existing driver and Drizzle.** No new dependency.

- SQL gives indexed filters and keyset pagination over a bounded store. JSONL would need a full scan for every filtered page.
- A separate file keeps diagnostics out of `studio.db`'s schema fingerprint, its single work queue and its recovery lock. Diagnostics can be reset without touching studio data. Diagnostic writes never wait behind a job transaction.

**Turso 0.8.4, probed 2026-12-08** with the repo's driver from a scratch Bun script. Pragma semantics: [SQLite PRAGMA](https://www.sqlite.org/pragma.html) (accessed 2026-12-08).

- WAL by default, 4 KiB pages, no `-shm` file. `VACUUM` needs an experimental flag. Freed pages are reused. `AUTOINCREMENT` IDs are never reused after deletes. `user_version` reads and writes.
- `quick_check`, `integrity_check`, `page_count` and `freelist_count` work. On a damaged page, `quick_check` throws "Corrupt database: …" instead of returning a row.
- `max_page_count` is enforced with "database or disk is full", resets on every open, and clamps to `page_count` when set lower. It counts logical pages, not the WAL: at a 4 MiB cap the WAL held 825 KiB beside the main file.
- At the cap, a `DELETE` succeeds without raising the limit. With the schema below and 3.8 KiB events, a 64-event insert wrote at most 427 KiB of WAL; deleting 500 rows wrote 2.1 MiB, and 100 rows 571 KiB.
- `wal_checkpoint(TRUNCATE)` returns one row. On success it is `busy 0, log 0, checkpointed 0` and `-wal` is empty. While another connection holds a transaction it is `busy 1, log null, checkpointed null`, and the WAL is unchanged; it does not throw. Inside the connection's own transaction it throws "database table is locked". With a statement iterator open on the same connection it hangs.
- Every driver error has code `GenericFailure`. Only the message tells them apart: "File is not a database", "Corrupt database: …", "I/O error (open): permission denied", "Locking error: … locked by another process", "database is locked", "database or disk is full".

**Shape.** One append-only `event` table and a one-row `store` table holding a random `generation`, made when the file is created. Code inserts and pruning deletes; nothing updates a row. Columns: `id INTEGER PRIMARY KEY AUTOINCREMENT` (cursor), `at` (ms UTC), `level` (integer severity: 10 info, 20 warn, 30 error), `category`, `type`, `provider`, `job_id`, `body` (the redacted envelope as JSON). Index `(category, id)`, `(level, id)`, `(provider, id)`, `(job_id, id)` and `(at, id)`. `user_version = 1` identifies the schema.

**Caps and retention** ([decision](decisions.md#diagnostics)). The 16 MiB cap is the combined size of `diagnostics.db` and `-wal` (and `-shm` if a later driver makes one).

| Bound | Value |
| --- | --- |
| Pages | `max_page_count` 3,840 × 4 KiB = 15 MiB, set on every open |
| WAL | 1 MiB of headroom beside the pages. Before each write or prune transaction, `diagnostics.db` plus `-wal` plus that headroom must fit in 16 MiB. The writer runs `wal_checkpoint(TRUNCATE)` at open and after every transaction, and one flush writes at most 64 events |
| Prune | After each flush, when used pages (`page_count − freelist_count`) pass 12 MiB, delete the oldest events in transactions of 100 rows, checkpointing between them, until 10 MiB |
| Age | Delete events older than 30 days at startup and hourly, in the same batches |
| One event | 4 KiB serialized; summary 200 characters; each excerpt text field 512 bytes. Longer fields are cut and the event marked `truncated` |
| Rate | 100 events per category burst, 20 per second sustained. `info` goes first, then `warn`, then `error`. Only `upload` errors (and later provider categories) and `diagnostics.*` are exempt; `app` errors are limited |

Pruning reuses freed pages, so the file stops growing at the cap. That is the rotation: the oldest events go first, and there is one file. Since Turso cannot vacuum, pruned bytes may stay in free pages until reused; they were redacted before they were written.

A checkpoint counts as complete only when it returns `busy 0, log 0` and `-wal` is empty. Otherwise, or when the size check fails, writes pause, as for a full store below, and resume once a checkpoint retried after the pause completes. The 100-row prune batch follows the probe: 500 rows wrote 2.1 MiB of WAL, more than the headroom.

**Writes.** `record(event)` is synchronous for the caller and never throws. It redacts, validates and queues the event in memory. The queue holds 512 events. When full, a new event evicts the oldest `info`, then, if it is a `warn` or higher, the oldest `warn`. If nothing can be evicted, a new `info` or `warn` is dropped. Only `error` and `diagnostics.*` events take the queue past 512, up to a hard bound of 1,024, past which they are dropped too. A writer flushes up to 64 events per transaction every 250 ms. Evictions and drops are counted, and the next successful flush records `diagnostics.dropped` with the counts by level and the time span.

**One queue.** A per-store queue serializes reads, flushes, prunes, checkpoints, Clear and close on the one connection. Reads return whole pages, never an open iterator, since a checkpoint hangs behind one.

**Startup.** Open after the installation opens. The folder must be a real directory (no symlink) inside the verified private data directory, mode 0700. Before opening and before any `chmod`, `lstat` each existing `diagnostics.db`, `-wal` and `-shm`: each must be a regular file, not a symlink, owned by the process's user (`process.getuid()`). Otherwise diagnostics are unavailable, nothing is unlinked and the target is untouched. The files are 0600, tightened if they exist, as `installation.ts` does for `studio.db`. Then set `max_page_count`, checkpoint and run `quick_check`.

- **Reset** only on confirmed damage: an open or `quick_check` error whose message is "File is not a database" or starts "Corrupt database", a `quick_check` row other than `ok`, or a `user_version` other than 1. Unlink exactly `diagnostics.db`, `diagnostics.db-wal` and `diagnostics.db-shm` in that folder, after a fresh `lstat` passes the check above. Recreate it and record `diagnostics.reset` with the reason code.
- **Any other error,** including permission, lock and full-disk errors, leaves the files intact. Diagnostics stay unavailable for this runtime with one fixed console line that holds no driver message or path, and the log view says so.
- A second failure after a reset also leaves diagnostics unavailable. The studio never waits on, or fails because of, diagnostics. `owner:recover` never opens this database.
- A test pins the driver's messages above, so an upgrade that changes them fails CI rather than resetting or keeping a store by mistake.

**Full store.** On "database or disk is full", prune once and retry the batch; the probe shows deletes succeed at the page cap. If the retry fails, as on a full disk, return the batch's `error` events to the front of the queue within the 1,024 bound, drop and count the rest, and pause writes for 60 s. A failed prune takes the same pause and accounting. A disk that stays full therefore drops and counts `error` events too. The console gets one fixed line per change of state, and the log view shows a banner while writes are paused or unavailable. Any other place that shows writes as paused links to the view.

**Clear** runs on the queue, between transactions. It discards events queued before the Clear, closes the store, unlinks the three files as in a reset, recreates the store with a new `generation` and records `diagnostics.cleared`. Clear is disabled while diagnostics are unavailable. A lock or permission error during Clear never unlinks; diagnostics become unavailable instead.

**Shutdown.** The runtime's `close()` calls `diagnostics.close()` last, after `jobs.close()`, the staged-file and save drains and `installation.close()`, so their events still flush. It flushes for at most 2 s, then closes the database.

## Event envelope

Types live in `src/lib/shared/diagnostics/event.ts`, so the view, the report and the upload-activity spec share them.

```ts
type DiagnosticEvent = {
  v: 1;
  id: number;              // store sequence; set on insert
  at: string;              // ISO 8601 UTC with milliseconds
  level: "info" | "warn" | "error";
  category: "upload" | "submission" | "status" | "save" | "staging" | "app" | "diagnostics";
  type: string;            // registered dotted name, e.g. "upload.attempt.failed"
  summary: string;         // human sentence built from a template, never from provider text
  provider: "poyo" | "toapis" | null;
  model: string | null;    // exact model ID from the catalog
  operation: string | null;
  ids: {
    runtime: string;       // this process's nonce
    job: string | null;    // Siluet job ID
    request: string | null;          // Siluet's ID for the inbound request or outbound call
    providerRequest: string | null;  // documented request ID from the provider, if any
    providerTask: string | null;     // provider task ID, if any
  };
  attempt: { n: number; of: number } | null;
  http: { method: string; endpoint: string; status: number | null; ms: number } | null;
  providerCode: string | null;       // the provider's error code as a string, from the excerpt
  detail: Record<string, string | number | boolean | null>; // flat, per-type allowlist
  excerpt: Record<string, string | boolean> | null; // allowlisted flat path → checked or redacted value
  truncated?: true;
};
```

- **Levels.** `error`: the operation stopped and the creator must act. `warn`: something failed but Siluet continues or retries. `info`: lifecycle facts worth keeping, such as an upload that started or succeeded. Debug output is not recorded in this version.
- **Categories.** `upload` ships first. `app` covers request failures from `handleError` and the outer `catch` in `handle`, and the existing console sites. `diagnostics` covers the store itself. `submission`, `status`, `save` and `staging` are reserved for later slices.
- **Correlation.** Each inbound request gets a random UUID in the server hook (`locals.requestId`). Each outbound provider call gets its own. `http.endpoint` is the registered origin and path template, such as `https://toapis.com/v1/uploads/images`, with no method, query or fragment.
- **Siluet's typed fields are validated, not redacted.** `type`, route IDs, `http.endpoint`, `model`, `operation` and detail `reason` must match their registry: the type registry, `pageRoutes` and the route tree, the provider endpoint table, the model catalog, and Siluet's reason codes. `http.method` must be one of `GET`, `HEAD`, `POST`, `PUT`, `PATCH`, `DELETE` and `OPTIONS`, else it becomes `OTHER`. Other code-like values Siluet produces, such as `handleError`'s `code`, must match `^[A-Za-z0-9_.-]{1,64}$`.
- **Provider IDs and codes are untrusted.** `ids.providerRequest`, `ids.providerTask`, `providerCode` and the excerpt's ID and code keys come from the provider. Each must pass its shape check (`isTaskId` for IDs; `^[A-Za-z0-9_.-]{1,64}$` for codes, which fits ToAPIs' 33-character `provider_capability_not_supported`) and must not contain a known value ([redaction](#redaction-at-write-time), item 3) or match the `sk-` or bearer pattern. Integer codes become decimal strings first.
- A typed or provider value that fails is dropped and counted.
- **Registry.** Each `type` declares its level, category, summary template and detail allowlist in `src/lib/server/services/diagnostics/types.ts`. An unregistered type, or a detail key outside the allowlist, is dropped and counted.

### Upload events

This spec governs event names and detail keys. The [upload activity](SPEC-upload-activity.md) spec governs when they fire and the retry policy.

| Type | Level | When |
| --- | --- | --- |
| `upload.started` | info | A file's first attempt starts |
| `upload.attempt.failed` | warn | One attempt failed and another is scheduled |
| `upload.waiting` | info | The job enters the line, or waits for the provider's rate window or a provider hold |
| `upload.succeeded` | info | The provider returned a valid receipt |
| `upload.failed` | error | The final attempt failed, the outcome is unknown, or a receipt expired before generation; the job stops |

Detail keys: `position`, `files`, `mime`, `bytes`, `bytesRead` (bytes the transfer read from the file), `width`, `height`, `phase` (`connect`, `send`, `receipt`, `validate`), `outcome` (the slot outcomes `stored`, `unusable`, `unknown` and `rejected`), `reason` (a Siluet reason code, including `expired` for a receipt that expired before generation), `providerTextWithheld`, `timeoutMs`, `retryInMs` and `retryAfterMs`, the timings `resolveMs`, `firstPullMs`, `sendMs` and `receiptMs` (non-negative integers), and `wait` (`line`, `window`, `hold` or `backoff`). Every `upload.*` event carries `ids.job`, `ids.request`, `attempt` and `http` when a request was sent.

## Redaction at write time

Redaction runs before an event is queued, in `src/lib/server/services/diagnostics/redaction.ts`. The pattern pass lives in `src/lib/shared/diagnostics/patterns.ts`, so the browser can run it on a pasted prompt. The store, view and report only ever see redacted data.

1. **Allowlist, not denylist.** Callers pass typed fields. No `Error.message`, stack, header set, request body or raw response object is accepted. `handleError` and the outer `catch` record the route ID, method, status and the error's class name, plus a valid `code`.
2. **Pipeline for a provider response:**
   1. read at most 64 KiB of the body;
   2. parse it as JSON; a body that is not JSON keeps only its content type and length;
   3. extract the endpoint's allowlisted fields (item 6);
   4. find the spans of known values, echoed input and patterns in each text field's original text, merge them and replace them (items 3–5);
   5. truncate at a UTF-8 code-point boundary, never inside a placeholder.

   Nothing is truncated before it is redacted. Envelope text written by Siluet takes steps 4 and 5.
3. **Known values.** The caller passes the call's sensitive values: the credential; every free-text input (prompt, negative prompt and any other text field); every user, hosted and result URL; original filenames; and the data directory. Each URL adds its host, `[host hidden]`, and its path when it is not `/`, `[path hidden]`; the path also counts without its leading slash when that differs and is not a registered endpoint path, matched only where no path character (`[A-Za-z0-9._~%/-]`) touches it. Each exact occurrence is found, including its JSON-escaped and percent-encoded spellings: `[key hidden]`, `[prompt hidden]`, `[URL hidden]`, `[file name hidden]`, `[path hidden]`.
4. **Patterns,** on text fields only:
   - `Authorization` values and `Bearer <token>` become `Bearer [hidden]`.
   - URLs, using `redactPrompt`'s matcher so schemeless, bare-host and `user:pass@` forms are caught, through their query and fragment. A URL equal to a registered endpoint (origin and fixed path, no query, fragment or user info) is kept, and no pattern span inside it applies; known values still do. Every other URL, including other paths on provider origins, becomes `[URL hidden]`.
   - Absolute paths (`/…` with two or more segments, `~/…`, `file:`) become `[path hidden]`.
   - Tokens become `[token hidden]`: `sk-`-style keys, and runs of 24 or more `[A-Za-z0-9+/=_-]` characters that hold a segment of 16 or more characters, between `-` or `_`, mixing letters and digits. Lowercase snake_case and kebab-case codes, model IDs and UUIDs pass.
   - Email addresses become `[email hidden]`, phone-number-like runs `[number hidden]`.
   - Control characters are removed.
5. **Echoed input and spans.** A provider may echo part of the input. Each free-text input and the provider text are normalized (NFC, case-folded, whitespace collapsed) with an offset map back to the original text, since case-folding can change length (ß becomes ss). In the normalized text, any 24-character run of an input matches, and so does a whole input shorter than 24 characters when it has at least 8 characters or is bounded by non-word characters. Each match maps back to an original span, `[prompt hidden]`; if the mapping is ambiguous, the whole field is withheld and `providerTextWithheld` set. All spans from items 3–5 are found on the original text before anything is replaced. Overlapping or touching spans merge into one, labeled by its longest member, so no part of a query, fragment or path survives. If the call sent free text the redactor no longer holds, such as a status read after the prompt left memory, the provider's text fields are withheld, codes and IDs kept, and `providerTextWithheld` set. Uploads send no prompt, so upload messages are kept.
6. **Provider error excerpts.** Keep only documented fields, per endpoint, as flat paths. Arrays flatten by index, such as `detail.0.loc.1`, at most 5 items each, and every segment must be an allowlisted key or an index. Keys past the allowlist, the item limit or the 4 KiB event cap are dropped and the event marked `truncated`. ID and code fields are provider fields (Event envelope): integer codes become decimal strings, and a value that fails its checks is dropped and counted. Text fields take items 3–5.
   - **Poyo.ai upload** ([upload stream](https://docs.poyo.ai/api-manual/file-series/upload-stream.md), [error codes](https://docs.poyo.ai/api-manual/error-codes.md), accessed 2026-12-08; `src/lib/server/providers/poyo/upload.ts:52-69`): `code`, `success` and `msg`; `detail` as a string, or `detail[].msg`, `detail[].loc` and `detail[].type`; and the general envelope's `message`, `error.type`, `error.code` and `error.message`.
   - **Poyo.ai task and status** (`src/lib/server/providers/poyo/status.ts:127-140`): `code`, `message`, `error.type`, `error.code`, `error.param`, `error.message`, `data.status`, `data.task_id` and `data.error_message`.
   - **ToAPIs upload** ([upload image](https://docs.toapis.com/docs/en/api-reference/uploads/images), accessed 2026-12-08; `src/lib/server/providers/toapis/upload.ts:24-28`): `success`, `code`, `message`, a string `error`, and `error.code`, `error.type` and `error.message`. The documented refusals are `{"success":false,"message":"…"}`, and the page documents no request ID. A string `error` that fails the code charset is text.
   - **ToAPIs task:** `error.code`, `error.type`, `error.param`, `error.reason`, `error.message`, `request_id`, `id` and `status`.

   `providerCode` takes `error.code`, then `error.type`, then a string `error` that passes the code charset, then `code`. Provider messages are kept, labeled as provider text ([decision](decisions.md#diagnostics)); this amends the "no provider error detail" rule for diagnostics only, and Jobs is unchanged.
7. **Prompts are never stored.** Details may carry `promptChars`. The report can include a prompt only when the creator pastes one (below).

**Tests** (`redaction.test.ts`, `diagnostic-store.test.ts`, `tests/browser/diagnostics.spec.ts`):

- Plant sentinel markers through every registered type and every string field: a key, a bearer, a prompt, a negative prompt, a signed URL with a signature query, a hosted upload URL, its bare host, its path alone with and without the leading slash, a single-segment path, a schemeless URL, a `user:pass@` URL, a filename, an absolute path, the data directory and an email. Also plant them inside provider error bodies (each allowlisted text field, nested fields and array items, ID and code fields, HTML 502 pages), wrapped in quotes and punctuation, JSON-escaped, percent-encoded, re-encoded, re-cased and re-spaced.
- Assert no marker appears in:
  - the raw bytes of `diagnostics.db` and `-wal` after a flush, and again after Clear;
  - the view's data response and rendered HTML;
  - the copied report and the downloaded file;
  - the console output, including the fixed diagnostics lines.
- Golden tests from the adapters' fixtures and the documented examples: each endpoint's excerpt keeps exactly its allowlist, flattened by index; a Poyo.ai upload 429 keeps `detail` in the upload page's shape and `error.type` `rate_limit_error` in the general envelope's; integer codes become strings; `content_policy_violation`, `provider_capability_not_supported`, `first-and-last-frame-to-video`, model IDs, UUIDs and valid task and request IDs survive; an ID or code holding a known value is dropped; registered endpoints survive while other provider-origin URLs are hidden.
- A sentinel that straddles the truncation boundary never leaks a fragment, and no placeholder is cut.
- A provider message echoing a 24-character slice of the prompt, a short prompt whole, or either re-cased, re-spaced or holding `ß` stores `[prompt hidden]` over the original span; an ambiguous mapping and a status read without the prompt store `providerTextWithheld`.
- Unknown detail keys, invalid typed fields, excess excerpt items and unregistered types are dropped; an unknown `http.method` becomes `OTHER`; caps truncate and mark the event; the claim token never reaches the store; the redactor is idempotent.

## Log view

`/settings/diagnostics`, a fourth Settings category after Attached files ([decision](decisions.md#diagnostics)). Each failed or uncertain upload and job in Jobs links to `/settings/diagnostics?job=<jobId>&report=latest`, filtered to that job with the report open. Jobs shows the link only while the store holds an event for that job.

- **Paging.** The page load reads filters and a cursor from the URL: `level` (minimum severity), `category`, `provider`, `job`, `from`, `to`, `before` and `after`. It returns 50 events.
  - First page and `before=<id>`: `id < before ORDER BY id DESC LIMIT 51`.
  - `after=<id>`: `id > after ORDER BY id ASC LIMIT 51`, reversed for display. When both are given, `before` wins.
  - Cursors carry the store's `generation`, as `<generation>.<id>`. A cursor from before a Clear or reset opens the newest page with "Diagnostics were cleared." A cursor past the pruned end shows "No older events" and a link to the newest.
  - `from` and `to` are UTC ISO 8601 values; the inputs are labeled UTC, a missing zone means UTC, and any other offset is a field error.
  - Filters are a GET form, so Back, reload and bookmarks keep them. There is no polling; "Show newest" reloads the first page. One page caps the DOM at 50 rows and the payload at about 200 KiB, so no virtualization library is needed. Rows use `content-visibility: auto`.
- **Row.** Local time in `<time datetime>`, a level badge with its word (not color alone), the category, the summary sentence, `provider · model`, the attempt `n of N` and a link to the job.
- **Detail.** An Ark UI Collapsible (`lazyMount`, `unmountOnExit`) shows a definition list of the envelope's IDs, HTTP facts and detail fields, the excerpt, "Copy error" and, when the event has a provider, "Report problem". "Copy error" copies the event's sanitized summary, provider code and excerpt, as Copy below does.
- **Style.** Panda tokens and the existing `studioPanel` and `studioButton` recipes. Levels map to `danger`, a new `caution` token and `muted`; today's `warning` shares `danger`'s dark value (`panda.config.ts:32-33`), so `caution` needs its own hue in both themes at 4.5:1. Check Ark's `data-state` styles on the built page. Collapsible is the only new Ark part (Dialog already ships); record its effect on the [client budget](../scripts/bundle-budget.ts) in the slice that adds it.
- **Accessibility.**
  - The results are an `<ol aria-labelledby>` of `<li>` rows, each with a button trigger that sets `aria-expanded` and `aria-controls`.
  - A `role="status"` region announces "Showing N events" after each filter or page change. Focus moves to the results heading.
  - Every control is labeled and at least 44 px. The page works by keyboard at 320 px, under reduced motion, and in light and dark themes.
- **Clear diagnostics** lives only here; sign-out keeps the events. It opens an Ark Dialog to confirm, then a form action with `use:enhance` runs Clear.

## Provider support report

"Report problem" builds the report on the server from stored events (`src/lib/server/services/diagnostics/report.ts`, with an injected clock for tests) and returns it in the page data. `report=<generation>.<eventId>` opens it for that event, and `report=latest` for the job's newest `warn` or `error`. The server checks that the event is in the current generation, matches the `job` filter and has a provider. Otherwise, as for a pruned or cleared event, the view says "This event's report is no longer available." When the job has no events left, it says "No diagnostic events remain for this job. They are kept for 30 days, or until diagnostics are cleared."

- **Related events.** Anchor to the selected event's upload, by job and file `position`, with its attempts; without a position, the job; without a job, the request. Take the selected event plus the closest earlier events, up to 20 and at most 16 KiB, always keeping the first (start) event and the upload's terminal event, even when it is later than the one selected. "N earlier events omitted" counts what both limits left out.
- **Add prompt.** A disclosure in the report dialog, closed by default, holds a textarea that stays in the browser: it is never sent to the server, persisted or put in the URL. Text the creator pastes is run through the shared pattern pass, capped at 16 KiB and appended under "Prompt (included by you)" in the copied and downloaded text only. While it holds text, a read-only preview shows the exact text Copy and Download will produce, with "Siluet hides keys, links and paths it recognizes, but can miss a secret with no recognizable shape. Read this before you send it." Closing the disclosure or the dialog, clearing the box, switching reports or a session change removes the prompt from the export. It states that ToAPIs asks not to receive full prompts: "Do not send API Keys, signed URLs, full prompts, or private media" ([errors](https://docs.toapis.com/docs/en/api-reference/errors), accessed 2026-12-08).
- **Copy.** A plain button calls `navigator.clipboard.writeText` in its click handler and shows "Copied" only after the promise resolves. On rejection, the report shows in a read-only, selected textarea with "Copy failed. Select the text and copy it." Ark Clipboard is not used: zag 1.49.0 reports success without awaiting `writeText` (`@zag-js/clipboard` `clipboard.machine.mjs`). Firefox and Safari require transient activation ([Clipboard API security](https://developer.mozilla.org/en-US/docs/Web/API/Clipboard_API#security_considerations), accessed 2026-12-08).
- **Download.** A plain button saves `siluet-report-<provider>-<UTC yyyymmddThhmmssZ>.txt` from the same text through an object URL revoked after 60 s. Ark's DownloadTrigger revokes after 0 ms and does not expose the timeout (`@ark-ui/svelte` 5.25.2 `use-download.svelte.js`).
- **Never sent, never kept in the browser.** The report and the pasted prompt are never stored in the browser. Siluet makes no network call with them.

The template is plain text. Times are UTC, so the creator's time zone is not disclosed. It covers the fields ToAPIs support asks for: "request time and timezone, model, endpoint, HTTP status, request ID, available task ID, code/reason". Absent values print `not reported`. Each event's text fields take the pattern pass again before output; typed fields do not.

```text
Siluet provider support report
Generated: 2026-12-08T21:40:05Z (UTC)
Siluet 0.1.0 · Bun 1.4.5 · linux x64

Problem
  Summary: File 1 of 2 could not be uploaded after 5 attempts.
  Provider: ToAPIs
  Method: POST · Endpoint: https://toapis.com/v1/uploads/images
  Model: doubao-seedream-5-5 · Operation: edit
  Started: 2026-12-08T21:31:02.120Z · Last attempt: 2026-12-08T21:34:44.520Z
  Attempts: 5 of 5 · Timeout per attempt: 60 s
  Last HTTP status: 504 · Last attempt took 56.0 s
  Provider request ID: not reported
  Provider task ID: not reported
  Error code: service_error · Reason: not reported
  File: image/png · 4096 × 4096 · 18,204,331 bytes · 18,204,331 read by the transfer

Provider response (excerpt, redacted)
  error.code: service_error
  error.type: toapis_error
  error.message (provider text): upstream timeout

Related events (UTC, oldest first; none omitted)
  2026-12-08 21:31:02.120  info   upload.started         File 1 of 2 · image/png · 18,204,331 bytes
  2026-12-08 21:32:02.120  warn   upload.attempt.failed  Attempt 1 of 5 timed out after 60.0 s · retry in 2 s
  2026-12-08 21:33:04.120  warn   upload.attempt.failed  Attempt 2 of 5 timed out after 60.0 s · retry in 4 s
  2026-12-08 21:33:20.520  warn   upload.attempt.failed  Attempt 3 of 5 · HTTP 502 after 12.4 s · retry in 8 s
  2026-12-08 21:34:28.520  warn   upload.attempt.failed  Attempt 4 of 5 timed out after 60.0 s · retry in 16 s
  2026-12-08 21:35:40.520  error  upload.failed          Attempt 5 of 5 · HTTP 504 after 56.0 s · upload stopped

Prompt (included by you)
  not included

Siluet withheld: API key, prompt (unless you included it), file names, local paths, hosts, signed and hosted URLs.
Read this report before you send it. Siluet has not sent it anywhere.
```

The timeout and retry figures are illustrative; the [upload activity](SPEC-upload-activity.md) spec sets them. The version is `package.json`'s `version`, and the runtime is `Bun.version`, `process.platform` and `process.arch`.

## Access

- `/settings/diagnostics` is added to `pageRoutes` (`src/lib/server/http/admission.ts:9-22`). Its document is the public shell. Its data, the report and the Clear action are private admissions: they need a live owner bearer under [Browser key sessions](SPEC-browser-key.md) and answer `no-store`, as every private response does.
- Its reads take the same foreign-`Origin` and `sec-fetch-site` guard as `/image/files/` (`src/hooks.server.ts:56-65`).
- There is no unauthenticated, cross-origin or browser-writable diagnostic endpoint. The browser never posts events, which rules out log injection from a page.
- Events, reports and pasted prompts never go to `localStorage`, `sessionStorage` or IndexedDB.
- `scripts/public-assets.ts` refuses a `diagnostics` folder and `diagnostics.db*` files, and Vite's `server.fs.deny` lists them beside `studio.db`.
- Signing out keeps the events. `owner:recover` and a new claim leave them untouched.

## Layout

- `src/lib/server/db/diagnostic-store.ts`: open, insert, page, prune, clear and reset.
- `src/lib/server/services/diagnostics/`: the recorder, redaction, the type registry and the report.
- `src/lib/shared/diagnostics/`: the envelope and levels (`event.ts`) and the pattern pass (`patterns.ts`).
- `src/lib/components/diagnostics/`: the view's components.
- `src/routes/settings/diagnostics/`: the route.
- The runtime opens the store and exposes `diagnostics` on `StudioRuntime`. Providers never import the recorder. Services record events around provider calls.

## Acceptance and slices

Each slice passes the [local checks](../README.md#development) and makes zero provider calls.

1. **Store and redaction.**
   - Store, envelope, registry, redaction and recorder, with no UI.
   - The store takes an injected clock and a connection wrapper that injects driver faults, for the retention, disk-full, lock and checkpoint tests.
   - Insert 50,000 maximum-size events and assert the peak of `diagnostics.db` plus `-wal` stays at or under 16 MiB during inserts, during prunes and while another connection blocks the checkpoint; writes pause until the checkpoint completes. The oldest go first.
   - A 31-day-old event is gone after startup.
   - Queue overflow and a full page cap: the studio keeps serving, `error` events survive, a new `info` or `warn` with nothing to evict is dropped, and `diagnostics.dropped` records the counts. A disk that stays full drops and counts `error` events past the 1,024 bound.
   - A corrupt file and a changed `user_version` reset the store and record `diagnostics.reset`. Permission, lock and disk-full errors leave the files byte-identical and the studio running. A symlinked or foreign-owned `diagnostics.db*` leaves diagnostics unavailable and its target untouched, and Clear is disabled.
   - Clear during a flush, then restart: the store holds only `diagnostics.cleared` and later events.
   - All sentinel tests on the raw database bytes.
2. **App events.**
   - The hook's request ID, `handleError`, the outer `catch` in `handle` and the existing console sites record `app.*` events.
   - The console keeps its current lines, and the claim token stays console-only.
3. **Log view.**
   - Every filter, a three-page Older and Newer round trip with inserts between requests, a stale cursor after Clear, a combined filter with an empty result, a 50-row page, and keyboard and screen-reader names at 320 px and in both themes.
   - Requests with no bearer, a stale bearer, or a valid bearer and a foreign `Origin` receive no event data.
4. **Report.**
   - Golden-text tests of the template for a ToAPIs upload failure and a Poyo.ai upload 429 `rate_limit_error`, both with the request ID `not reported` since neither upload documents one, and for an omitted-events count after the row and byte limits.
   - A report opened from an earlier attempt includes the upload's later terminal event. A stale-generation, pruned, other-job or provider-less `report` link shows the unavailable state.
   - In Chromium, copy and download hold the exact text. In Firefox, which Playwright cannot grant clipboard reads, the forced-failure textarea and the download hold it.
   - A pasted prompt appears only in the preview and the copied and downloaded text, redacted, and never in a request, the URL or storage. After closing the disclosure, clearing the box or switching reports, the export holds no prompt.
   - The sentinel checks pass on both outputs.
5. **Upload events.**
   - With upload activity, fixture providers drive a timeout, a 429 with `Retry-After`, a 5xx, a rejected receipt, an expired receipt and an unknown outcome.
   - Each produces the registered `upload.*` sequence with correlated IDs, and the report shows the provider's request ID when one is documented.
