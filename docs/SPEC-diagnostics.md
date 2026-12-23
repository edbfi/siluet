# Diagnostics

**D2 amendment, approved 2026-12-10.** Shared transfers use the [numbered-copy event and attribution rules](SPEC-upload-activity.md#open-batches-and-hosted-copies).

**Approved after council round 3 (2026-12-09); amended the same day for [Uploads 2](SPEC-uploads-2.md#e-credentials-media-access-retention-and-redaction)'s local WAV and MP4 uploads.** Requested by the owner on 2026-12-08 alongside upload retries ([upload activity](SPEC-upload-activity.md)). [Roadmap](SPEC.md) · [Diagnostics decision](decisions.md#diagnostics) · [D1](decisions.md#d1--one-creator-on-one-machine) · [D3](decisions.md#d3--local-persistence-with-embedded-turso-and-drizzle) · [No native tools](decisions.md#no-native-tools)

When an upload or another provider call keeps failing, the creator needs to see what happened and hand the provider's support a report they can trust to hold no secrets. Siluet records structured events in a private local store, shows them in Settings and builds a copyable report. Siluet never sends either anywhere.

## Before implementation (2026-12-09)

This section records the design baseline. See [`startDiagnostics` in the owner runtime](../src/lib/server/services/owner/runtime.ts) for the installed service.

- **Output.** Server code writes a few fixed `console.error` and `console.info` lines (`src/hooks.server.ts:19-37`, `src/lib/server/services/owner/runtime.ts:56,199-207,240`, [`unremovedScratch`](../src/lib/server/services/gallery/storage.ts), [`submitShipped`](../src/lib/server/services/queue/submission.ts)). The launcher forks the server and pipes its stdout and stderr to its own (`scripts/start.ts:29-37`), so they reach whatever terminal or service manager runs `bun run start`. Nothing is kept, structured or correlated. `runtime.ts:199-200` prints the claim token, which must stay on the console only.
- **Redaction.** `redactPrompt` hides links in prompt text for Review's request preview, including schemeless, bare-host and `user:pass@` forms (`src/lib/shared/image-studio/review.ts:40-106`). The request previews replace media URLs with labels (`src/lib/shared/video-studio/request.ts:92-101`, `src/lib/server/services/queue/derived-video.ts:295-306`, `src/lib/components/image-studio/outgoing-body.ts`). No code redacts anything for a log.
- **Specs.** Approved specs already keep prompts, keys, paths, media bytes and raw provider responses out of diagnostics ([Image Studio](SPEC-image-studio.md), [first saved image](SPEC-first-saved-image.md)). They also keep reference URLs and hosts out ([reference edit](SPEC-seedream-reference-edit.md), [multi-reference](SPEC-seedream-multi-reference-edit.md), [Seedance keyframes](SPEC-seedance-keyframes.md), [video edit](SPEC-seedance-video-edit.md)), and URI-typed wire fields at any depth ([catalog engine](SPEC-catalog-engine.md), G8). Uploaded-file hosted URLs, filenames, paths, raw receipts and provider error detail stay out of Jobs and diagnostics ([catalog engine](SPEC-catalog-engine.md), G8d). This spec implements those rules and amends one narrowly: bounded, redacted provider error excerpts ([decision](decisions.md#diagnostics)). Each spec above, and the [ordered file edit](SPEC-seedream-ordered-file-edit.md)'s release check, carries that exception; raw provider messages stay forbidden.
- **Prompts.** Siluet stores no prompt: `image_job` has no prompt column (`src/lib/server/db/installation-schema.ts:93-164`), and the first saved image keeps prompts out of logs and diagnostics. [Stored prompts](SPEC-stored-prompts.md) (M2) keeps them in a separate prompt store by default ([owner decisions](decisions.md#owner-decisions-2026-12-09)); diagnostics still holds none.
- **Storage.** `studio.db` is one Turso connection whose work runs in one queue (`src/lib/server/db/installation.ts:149-160`). Startup refuses any schema whose DDL fingerprint differs (`src/lib/server/db/recovery-schema.ts:4-16`), so a new table there would break every existing installation ([D3 delivery](decisions.md#delivery-and-migrations)).
- **Evidence for correlation.** File slots record outcome codes only (`src/lib/server/db/file-attempt.ts:7-19`). ToAPIs error bodies may carry `request_id` (`src/lib/server/providers/toapis/video.ts:66-74`). Poyo.ai documents no request ID ([error codes](https://docs.poyo.ai/api-manual/error-codes.md), accessed 2026-12-08). In the [upload check](decisions.md#upload-pricing-check), every ToAPIs upload carried `x-request-id` and Poyo.ai only `cf-ray`. The upload transport keeps only `retry-after` and the `x-ratelimit-*` headers today (`src/lib/server/providers/file-post.ts:104-113`). Task IDs pass `isTaskId`, `^[A-Za-z0-9_-]{1,256}$` (`src/lib/server/providers/image-job.ts:124-126`).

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

**Caps and retention** ([decision](decisions.md#diagnostics)). The 16 MiB cap is the combined size of `diagnostics.db` and every `diagnostics.db-*` sidecar (`-wal`, and `-shm` or any other a later driver makes).

| Bound | Value |
| --- | --- |
| Pages | `max_page_count` 3,840 × 4 KiB = 15 MiB, set on every open |
| WAL | 1 MiB of headroom beside the pages. Before each write or prune transaction, `diagnostics.db` plus every sidecar plus that headroom must fit in 16 MiB. The writer runs `wal_checkpoint(TRUNCATE)` at open and after every transaction. A flush writes one insert batch of at most 16 events |
| Prune | After each flush, when used pages (`page_count − freelist_count`) pass 12 MiB, delete the oldest events in batches of at most 100 rows, checkpointing between them, until 10 MiB |
| Age | Delete events older than 30 days at startup and hourly, in the same batches |
| One event | 4 KiB serialized; summary 200 characters; each excerpt text field 512 bytes. Longer fields are cut and the event marked `truncated` |
| Rate | 100 events per category burst, 20 per second sustained. `info` goes first, then `warn`, then `error`. Only `upload` errors (and later provider categories) and `diagnostics.*` are exempt; `app` errors are limited |

Pruning reuses freed pages, so the file stops growing at the cap. That is the rotation: the oldest events go first, and there is one file. Since Turso cannot vacuum, pruned bytes may stay in free pages until reused; they were redacted before they were written.

A checkpoint counts as complete only when it returns `busy 0, log 0` and `-wal` is empty. After a failed transaction, the writer checkpoints before the size check, so recovery prunes instead of pausing. Otherwise, or when the size check fails, writes pause, as for a full store below, and resume once a checkpoint retried after the pause completes.

The cap is enforced by measurement, not by a computed page bound: B-tree splits and balancing make a batch's WAL growth depend on the engine. Batches stay conservative, at most 16 inserted events or 100 deleted rows. Before each transaction the writer requires room for that batch's WAL growth and for the checkpoint after it, which copies WAL pages into `diagnostics.db` before truncating the WAL: the current `diagnostics.db`, every sidecar, the measured worst-case WAL growth for a batch of that kind on the pinned engine, and that growth again for the checkpoint's backfill must fit in 16 MiB. A size check that fails, or a measured peak over budget, pauses writes until a checkpoint restores the budget. The slice-1 test measures the peak combined size during successful and blocked checkpoints as well as during the transaction itself. The probe's 427 KiB for 64 inserts and 571 KiB for 100 contiguous deletes are floors, not bounds: rows with dispersed job IDs touch more index leaves. Slice 1 proves the peak on the pinned Turso 0.8.4, and raising the Turso version re-runs that test.

**Writes.** `record(event)` is synchronous for the caller and never throws. It redacts, validates and queues the event in memory. The queue holds 512 events. When full, a new event evicts the oldest `info`, then, if it is a `warn` or higher, the oldest `warn`. If nothing can be evicted, a new `info` or `warn` is dropped. Only `error` and `diagnostics.*` events take the queue past 512, up to a hard bound of 1,024, past which they are dropped too. A writer flushes one insert batch per transaction every 250 ms. Evictions and drops are counted, and the next successful flush records `diagnostics.dropped` with the counts by level and the time span.

**One queue.** A per-store queue serializes reads, flushes, prunes, checkpoints, Clear and close on the one connection. Reads return whole pages, never an open iterator, since a checkpoint hangs behind one.

**Startup.** Open after the installation opens. The folder must be a real directory (no symlink) inside the verified private data directory, mode 0700. Before opening and before any `chmod`, `lstat` each existing `diagnostics.db`, `-wal` and `-shm`: each must be a regular file, not a symlink, owned by the process's user (`process.getuid()`). Otherwise diagnostics are unavailable, nothing is unlinked and the target is untouched. The files are 0600, tightened if they exist, as `installation.ts` does for `studio.db`. Then set `max_page_count` and validate the existing store (`quick_check`, `user_version`, generation) before the first checkpoint, so a failed check leaves the files byte-identical; an incomplete startup checkpoint starts the recorder paused.

- **Reset** only on confirmed damage: an open or `quick_check` error whose message is "File is not a database" or starts "Corrupt database", a `quick_check` row other than `ok`, or a `user_version` other than 1. Unlink exactly `diagnostics.db`, `diagnostics.db-wal` and `diagnostics.db-shm` in that folder, after a fresh `lstat` passes the check above. Recreate it and record `diagnostics.reset` with the reason code.
- **Any other error,** including permission, lock and full-disk errors, leaves the files intact. Diagnostics stay unavailable for this runtime with one fixed console line that holds no driver message or path, and the log view says so.
- A second failure after a reset also leaves diagnostics unavailable. The studio never waits on, or fails because of, diagnostics. `owner:recover` never opens this database.
- A test pins the driver's messages above, so an upgrade that changes them fails CI rather than resetting or keeping a store by mistake.

**Full store.** On "database or disk is full", checkpoint, prune once and retry the batch; the probe shows deletes succeed at the page cap. If the retry fails, as on a full disk, return the batch's `error` events to the front of the queue within the 1,024 bound, drop and count the rest, and pause writes for 60 s. A failed prune takes the same pause and accounting. A disk that stays full therefore drops and counts `error` events too. The console gets one fixed line per change of state, and the log view shows a banner while writes are paused or unavailable. Any other place that shows writes as paused links to the view.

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
    providerRequest: { from: "x-request-id" | "x-trace-id" | "cf-ray" | "request_id"; id: string } | null;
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
- **Correlation.** Each inbound request gets a random UUID in the server hook (`locals.requestId`). Each outbound provider call gets its own. `http.endpoint` is the registered origin and path template, such as `https://api.toapis.com/v1/uploads/images`, with no method, query or fragment. Keep the former ToAPIs templates for original-job reads and historical events.
- **Siluet's typed fields are validated, not redacted.** `type`, route IDs, `http.endpoint`, `model`, `operation` and each detail value must match their registry: the type registry, `pageRoutes` and the route tree, the provider endpoint table, the model catalog, and the detail key's closed set or integer range ([Upload events](#upload-events)). `http.method` must be one of `GET`, `HEAD`, `POST`, `PUT`, `PATCH`, `DELETE` and `OPTIONS`, else it becomes `OTHER`. Other code-like values Siluet produces, such as `handleError`'s `code`, must match `^[A-Za-z0-9_.-]{1,64}$`.
- **Provider IDs and codes are untrusted.** `ids.providerRequest`, `ids.providerTask`, `providerCode` and the excerpt's ID and code keys come from the provider. Each must pass its shape check (`isTaskId` for IDs; `^[A-Za-z0-9_.-]{1,64}$` for codes, which fits ToAPIs' 33-character `provider_capability_not_supported`). It must also, after the same normalization as echoed input (NFC, case-folded, whitespace collapsed), contain no known value ([redaction](#redaction-at-write-time), item 3) and no echoed input (item 5), and match no `sk-`, bearer, email or phone-number pattern (item 4). Integer codes become decimal strings first. These checks run before storage and before `providerCode` is chosen, so a failing candidate is dropped and the choice passes to the next. When the call's free-text inputs are no longer in memory, as for a status read after the prompt has left, only a provider ID already verified earlier in the same job and a code exactly matching a recognized code (the adapters' documented code tables, such as `providers/toapis/image.ts:40-49` and `providers/poyo/video.ts:17`) are kept; every other ID or code is dropped and counted.
- **Provider request ID.** `ids.providerRequest` is `{ from, id }`: the first of the response headers `x-request-id`, `x-trace-id` and `cf-ray`, then a documented body `request_id`, that passes the checks above. `from` names its source, and the report labels the ID with it. A local `image/gif` upload withholds the provider request ID even if it passes those checks.
- A typed or provider value that fails is dropped and counted.
- **Registry.** Each `type` declares its level, category, summary template and detail allowlist, with each key's closed set or integer range, in `src/lib/server/services/diagnostics/types.ts`. An unregistered type, or a detail key outside the allowlist, is dropped and counted.

### Upload events

This spec governs event names and detail keys. The [upload activity](SPEC-upload-activity.md) spec governs when they fire and the retry policy.

| Type | Level | When |
| --- | --- | --- |
| `upload.started` | info | A file's first attempt starts |
| `upload.attempt.failed` | warn | One attempt failed and another is scheduled |
| `upload.waiting` | info | The job enters the line, or waits for the provider's rate window or a provider hold |
| `upload.succeeded` | info | The provider returned a valid receipt |
| `upload.failed` | error | The copy ended in a failed or unknown outcome, its receipt expired before generation, or its reservation was cancelled before grant |

Detail keys and the values each accepts:

- Text: `mime` (a staging MIME type, `image/jpeg`, `image/png`, `image/webp` or `image/gif`, `src/lib/shared/media-staging/descriptor.ts`, and from Uploads 2 `audio/wav` and `video/mp4`), `phase` (`connect`, `send`, `receipt`, `validate`), `outcome` (the slot outcomes `unsent`, `stored`, `unusable`, `unknown` and `rejected`), `reason` (a Siluet reason code, including `cancelled` before a transfer grant, `interrupted` for an upload stopped because the signing key is gone and `expired` for a receipt that expired before generation) and `wait` (`line`, `window`, `hold` or `backoff`).
- Non-negative integers: `position`, `copy` (the local numbered upload copy), `files`, `bytes`, `bytesRead` (bytes the transfer read from the file), `width`, `height`, `timeoutMs`, `retryInMs`, `retryAfterMs`, `retriesUsed` (0 to 5, the retries a file used, on the upload event that ends its retry loop) and the timings `resolveMs`, `firstPullMs`, `sendMs` and `receiptMs`. `requestStartedAt` is UTC epoch milliseconds captured at transport handoff. `timeoutKind` names the timer that fired (`dns`, `connect`, `stall`, `receipt` or `ceiling`), and `timeoutMs` is its configured duration.
- Boolean: `providerTextWithheld`, and `sent`, false on an `upload.attempt.failed` or `upload.failed` for an attempt the transport proved never sent or an upload cancelled before grant. Such an event has `attempt: null` and never counts toward "n of N".

Every `upload.*` event carries `ids.job`, `ids.request`, `attempt` and `http` when a request was sent. A pre-grant cancellation uses the terminal `upload.failed` record to close the cancelled copy’s history for its waiters. It records a local stop with zero attempts. The provider report eligibility rule applies to the whole copy, including its earlier waiting events.

### App events

| Type | Level | When |
| --- | --- | --- |
| `app.request.failed` | error | `handleError` gets an unknown error, or the outer `catch` in `handle` runs |
| `app.setup.announced` | info | The console shows the setup link and a new claim token; the token stays there |
| `app.storage.check-failed` | error | Storage could not be checked while waiting for setup |
| `app.runtime.close-failed` | error | The runtime failed to close, at shutdown or on a dev reload |
| `app.scratch.unremoved` | warn | A leftover video scratch file could not be removed; its name stays on the console |
| `app.batch.interrupted` | error | An image batch's dispatch stopped, with `provider` and `ids.job` |

Only `app.request.failed` has detail keys, and it carries `ids.request`: `hook` (`handleError`, `handle`), `route` (a page or endpoint route ID from `src/lib/server/http/admission.ts`, absent when unmatched), `method` (the methods above or `OTHER`), `status` (500 from both hooks), and the error's class name `error` and its `code`. A code-like detail value is kept only when it matches `^[A-Za-z0-9_.-]{1,64}$` and redaction leaves it unchanged. The route stays out of the summary, where the path pattern would hide it.

## Redaction at write time

For [provider results in Jobs](SPEC-job-result-links.md), cover every returned link, including rejected files and alternates, before any excerpt or truncation. Cover the entire query and fragment with and without delimiters, and each name-value pair, in all the spellings below. Apply item 3 to bare values of eight or more characters. For shorter nonempty values, withhold ambiguous provider text and identifiers instead of replacing individual characters. Withhold provider text and identifiers when the sensitive values needed for redaction are unavailable. Never read the encrypted store for diagnostics or a support report.

The [event redactor](../src/lib/server/services/diagnostics/redaction.ts) validates and redacts each event before it enters the queue. [Text redaction](../src/lib/server/services/diagnostics/text-redaction.ts) matches sensitive text and checks provider IDs and codes. The pattern pass lives in `src/lib/shared/diagnostics/patterns.ts`, so the browser can run it on a pasted prompt. The store, view and report only ever see redacted data.

1. **Allowlist, not denylist.** Callers pass typed fields. No `Error.message`, stack, header set, request body or raw response object is accepted. `handleError` and the outer `catch` record the route ID, method, status and the error's class name, plus a valid `code`.
2. **Pipeline for a provider response:**
   1. read at most 64 KiB of the body;
   2. parse it as JSON; a body that is not JSON keeps only its content type and length;
   3. extract the endpoint's allowlisted fields (item 6);
   4. project each text field with its control characters stripped, keeping an offset map to the original; find the spans of known values, echoed input and patterns on that projection, map them back, merge them and replace them (items 3–5), then remove the remaining control characters. The projections also decode percent and JSON string escapes (`\\` as one backslash, never an escape start, and `\uXXXX` surrogate pairs as one character) left to right, twice; a field a third pass would still decode is withheld and `providerTextWithheld` set. When a known value holds `\` or `%`, its own text can read as an escape, so a field with a percent or JSON escape sequence outside every complete known value is withheld too, even if another pattern, a link included, covers it;
   5. truncate at a UTF-8 code-point boundary, never inside a placeholder.

   Nothing is truncated before it is redacted. Envelope text written by Siluet takes steps 4 and 5.
3. **Known values.** Apply the additional result-link rule above to provider output. The caller passes the call's sensitive values: the credential; every free-text input (prompt, negative prompt and any other text field); every user, hosted and result URL; original filenames; and the data directory. Each URL adds its host, `[host hidden]`, and its path when it is not `/`, `[path hidden]`; the path also counts without its leading slash when that differs and is not a registered endpoint path, matched only where no path character (`[A-Za-z0-9._~%/-]`) touches it. A `.` touches only when another path character follows it, as in `redactPrompt`, so a sentence-ending period does not block the match. Each URL also adds the parts that carry credentials, `[URL hidden]`: its userinfo, each query parameter value and its fragment of at least 8 characters, and each path segment of at least 16 characters, so a signature echoed alone is caught. Each exact occurrence is found, including its decoded, JSON-escaped and percent-encoded spellings: `[key hidden]`, `[prompt hidden]`, `[URL hidden]`, `[file name hidden]`, `[path hidden]`.
4. **Patterns,** on text fields only:
   - `Authorization` values and `Bearer <token>` become `Bearer [hidden]`.
   - URLs, using `redactPrompt`'s matcher so schemeless, bare-host and `user:pass@` forms are caught, through their query and fragment. A URL equal to a registered endpoint (origin and fixed path, no query, fragment or user info) is kept, and no pattern span inside it applies; known values still do. Every other URL, including other paths on provider origins, becomes `[URL hidden]`. Slice 1 moves the matcher into `patterns.ts` as an exported function that returns match spans, and `redactPrompt` wraps it.
   - Absolute paths (`/…` with two or more segments, `~/…`, `file:`) become `[path hidden]`; a quoted one or quoted `file:` URL, which can hold spaces, runs through its closing quote, or to the line break when unclosed.
   - Tokens become `[token hidden]`: `sk-`-style keys, and runs of 24 or more `[A-Za-z0-9+/=_-]` characters that hold a segment of 16 or more characters, between `-` or `_`, mixing letters and digits. Lowercase snake_case and kebab-case codes, model IDs and UUIDs pass.
   - Email addresses become `[email hidden]`, phone-number-like runs `[number hidden]`.
5. **Echoed input and spans.** A provider may echo part of the input. Each free-text input and the provider text are normalized (NFC, case-folded, whitespace collapsed) with an offset map back to the original text, since case-folding can change length (ß becomes ss). In the normalized text, any 24-character run of an input matches, and so does a whole input shorter than 24 characters when it has at least 8 characters or is bounded by non-word characters. In generation and status messages, so do short excerpts: any run of at least 2 consecutive whole input words, bounded by non-word characters, whose words total at least 8 characters, such as a private name quoted from a longer prompt. Over-redacting a provider message is acceptable; leaking a private name is not. Each match maps back to an original span, `[prompt hidden]`; if the mapping is ambiguous or spans overlap ambiguously, the whole field is withheld and `providerTextWithheld` set. All spans from items 3–5 are found on the original text before anything is replaced. Overlapping or touching spans merge into one, labeled by its longest member, so no part of a query, fragment or path survives. If the call sent free text the redactor no longer holds, such as a status read after the prompt left memory, the provider's text fields are withheld, codes and IDs are kept only as the [provider ID rule](#event-envelope) allows, and `providerTextWithheld` set. For local `image/gif` uploads, withhold the raw response body and headers, including provider text and request IDs, in both cleaning modes as specified in [upload activity §6](SPEC-upload-activity.md#6-failure-records). Other uploads send no prompt, so their messages are kept and the short-excerpt rule does not apply to them, unless the response's read holds a link, a query string or an escape sequence that could hide one, or was not read whole: then all provider-derived fields and header request IDs are withheld, and so are those of every later event for the same file, and `providerTextWithheld` set on each, even one without a response ([upload activity §6](SPEC-upload-activity.md#6-failure-records)).
6. **Provider error excerpts.** Keep only documented fields, per endpoint, as flat paths. Arrays flatten by index, such as `detail.0.loc.1`, at most 5 items each, and every segment must be an allowlisted key or an index. Keys past the allowlist, the item limit or the 4 KiB event cap are dropped and the event marked `truncated`. Each key below is labeled ID, code, boolean or text, and an unlabeled key is text. ID and code fields are provider fields ([Event envelope](#event-envelope)): integer codes and integer `loc` items become decimal strings, and a value that fails its checks is dropped and counted. Text fields take items 3–5.
   - **Poyo.ai upload** ([upload stream](https://docs.poyo.ai/api-manual/file-series/upload-stream.md), [error codes](https://docs.poyo.ai/api-manual/error-codes.md), accessed 2026-12-08; `src/lib/server/providers/poyo/upload.ts:52-69`): codes `code`, `detail[].loc`, `detail[].type`, `error.type` and `error.code`; boolean `success`; text `msg`, `detail` as a string, `detail[].msg`, the general envelope's `message` and `error.message`.
   - **Poyo.ai task and status** (`src/lib/server/providers/poyo/status.ts:127-140`): codes `code`, `error.type`, `error.code`, `error.param` and `data.status`; ID `data.task_id`; text `message`, `error.message` and `data.error_message`.
   - **ToAPIs upload**, the registered endpoints `https://api.toapis.com/v1/uploads/images` and, from Uploads 2, `/v1/uploads/audios` and `/v1/uploads/videos` ([upload image](https://docs.toapis.com/docs/en/api-reference/uploads/images.md) `add2b17523bc`; [audios](https://docs.toapis.com/docs/en/api-reference/uploads/audios.md) `cd81bb124a16` and [videos](https://docs.toapis.com/docs/en/api-reference/uploads/videos.md) `979b4fdb7814`, accessed 2026-12-13, document the same refusal envelope; `src/lib/server/providers/toapis/upload.ts:24-28`): codes `code`, `error.code`, `error.type` and a string `error`; boolean `success`; text `message` and `error.message`. The documented refusals are `{"success":false,"message":"…"}`, and the page documents no request ID. A string `error` that fails the code charset is text instead.
   - **ToAPIs task:** codes `error.code`, `error.type`, `error.param`, `error.reason` and `status`; IDs `request_id` and `id`; text `error.message`.

   `providerCode` takes `error.code`, then `error.type`, then a string `error` that passes the code charset, then `code`. Provider messages are kept, labeled as provider text ([decision](decisions.md#diagnostics)); this amends the "no provider error detail" rule for diagnostics only, and Jobs is unchanged.
7. **Prompts are never stored here.** A saved prompt lives only in the [prompt store](SPEC-stored-prompts.md), which diagnostics never reads ([owner decisions](decisions.md#owner-decisions-2026-12-09)). Details may carry `promptChars`. The report can include a prompt only when the creator pastes one (below).

**Tests** (`redaction.test.ts`, `diagnostic-store.test.ts`, `tests/browser/diagnostics.spec.ts`):

- Plant sentinel markers through every registered type and every string field: a key, a bearer, a prompt, a negative prompt, a signed URL with a signature query, that signature echoed alone, a hosted upload URL, its bare host, its path alone with and without the leading slash and followed by a sentence-ending period, a single-segment path, a schemeless URL, a `user:pass@` URL, a filename, an absolute path, the data directory, an email and a phone number. Also plant them inside provider error bodies (each allowlisted text field, nested fields and array items, ID and code fields, HTML 502 pages), wrapped in quotes and punctuation, JSON-escaped, percent-encoded, re-encoded, re-cased, re-spaced and split by an escaped NUL (`\u0000`).
- Assert no marker appears in:
  - the raw bytes of `diagnostics.db` and `-wal` after a flush, and again after Clear;
  - the view's data response and rendered HTML;
  - the copied report and the downloaded file;
  - the console output, including the fixed diagnostics lines.
- Golden tests from the adapters' fixtures and the documented examples: each endpoint's excerpt keeps exactly its allowlist, flattened by index; a Poyo.ai upload 429 keeps `detail` in the upload page's shape and `error.type` `rate_limit_error` in the general envelope's; integer codes become strings; `content_policy_violation`, `provider_capability_not_supported`, `first-and-last-frame-to-video`, model IDs, UUIDs and valid task and request IDs survive; an ID or code holding a known value, an email or a phone number is dropped and `providerCode` falls to the next candidate, and so is one holding a case-folded echo of the prompt, planted in both an ID and a code field; with the prompt no longer in memory, a whole ID- and code-shaped prompt planted in `error.code` and in a request ID is dropped, while an ID verified earlier in the job and a recognized code survive; registered endpoints survive while other provider-origin URLs are hidden.
- A sentinel that straddles the truncation boundary never leaks a fragment, and no placeholder is cut.
- A provider message echoing a 24-character slice of the prompt, a short prompt whole, a private name such as "Nora Vale" from a longer prompt, or any of them re-cased, re-spaced or holding `ß` stores `[prompt hidden]` over the original span; an ambiguous mapping and a status read without the prompt store `providerTextWithheld`.
- `mime` `image/png` survives; unknown detail keys, detail values outside their closed set or range, invalid typed fields, excess excerpt items and unregistered types are dropped; an unknown `http.method` becomes `OTHER`; caps truncate and mark the event; the claim token never reaches the store; the redactor is idempotent.

## Log view

`/settings/diagnostics`, the last [Settings category](SPEC-settings.md) ([decision](decisions.md#diagnostics)). Settings in categories (M1) ships its retention text, store state and Clear; this section adds the log. Each failed or uncertain upload and job in Jobs links to `/settings/diagnostics?job=<jobId>&report=latest`, filtered to that job with the report open. Jobs shows the link only when the server can select an eligible event for that job under the provider report’s latest-event rule. The server resolves those assignments for share-only waiters and reserving jobs even when the grant went to another member.

- **Paging.** The page load reads filters and a cursor from the URL: `level` (minimum severity), `category`, `provider`, `job`, `from`, `to`, `before` and `after`. It returns 50 events.
  - First page and `before=<id>`: `id < before ORDER BY id DESC LIMIT 51`.
  - `after=<id>`: `id > after ORDER BY id ASC LIMIT 51`, reversed for display. When both are given, `before` wins.
  - Cursors carry the store's `generation`, as `<generation>.<id>`. A cursor from before a Clear or reset opens the newest page with "Diagnostics were cleared." A cursor past the pruned end shows "No older events" and a link to the newest.
  - `from` and `to` are UTC ISO 8601 values; the inputs are labeled UTC, a missing zone means UTC, and any other offset is a field error.
  - Filters are a GET form, so Back, reload and bookmarks keep them. There is no polling; "Show newest" reloads the first page. One page caps the DOM at 50 rows and the payload at about 200 KiB, so no virtualization library is needed. Rows use `content-visibility: auto`.
- **Row.** Local time in `<time datetime>`, a level badge with its word (not color alone), the category, the summary sentence, `provider · model`, the attempt `n of N` and a link to the job.
- **Detail.** Each [disclosure button](decisions.md#diagnostic-event-details) controls its own row. Mount the details on expansion and remove them on collapse. Show a definition list of the envelope's IDs, HTTP facts and detail fields, the excerpt, "Copy error" and, when the server can select that event for a provider report, "Report problem". "Copy error" copies the event's sanitized summary, provider code and excerpt, as Copy below does.
- **Style.** Panda tokens and the existing `studioPanel` and `studioButton` recipes. Levels map to `danger`, a new `caution` token and `muted`; today's `warning` shares `danger`'s dark value (`panda.config.ts:32-33`), so `caution` needs its own hue in both themes at 4.5:1. Check open and closed `data-state` styles on both the row and its button on the built page. Preserve the job link outside the disclosure button and the Ark Dialog for reports.
- **Accessibility.**
  - The results are an `<ol aria-labelledby>` of `<li>` rows, each with a button trigger that sets `aria-expanded` and `aria-controls`.
  - A `role="status"` region announces "Showing N events" after each filter or page change. Focus moves to the results heading.
  - Every control is labeled and at least 44 px. The page works by keyboard at 320 px, under reduced motion, and in light and dark themes.
- **Clear diagnostics** lives only here; sign-out keeps the events. It opens an Ark Dialog to confirm, then a form action with `use:enhance` runs Clear.

## Provider support report

“Report problem” builds the report on the server from stored events (`src/lib/server/services/diagnostics/report.ts`, with an injected clock for tests). `report=<generation>.<eventId>` selects an explicit event. `report=latest` selects the newest eligible `warn` or `error` among the filtered job’s events and those attributed to its assigned numbered copies.

An eligible event is in the current generation, belongs to the filtered job or its assigned copy, and has a provider. Exclude every event from a copy cancelled before grant using its durable outcome, including when its terminal event has been pruned. Keep waiting and cancellation events visible in the filtered log. Use the same assignment lookup and eligibility filter for Jobs links, log row controls, both report selectors and Related events. The standalone report slice covers events without a numbered copy, including provider-tagged `app.batch.interrupted` under its Seedream batch ID. Numbered-copy reports arrive with the durable D2 assignment lookup. Until then, numbered-copy events can appear in the log and are excluded from report selection and history.

An unavailable explicit event shows “This event's report is no longer available.” With no events for the job or its copies, show “No diagnostic events remain for this job. They are kept for 30 days, or until diagnostics are cleared.” When such events exist and none is an eligible warning or error, `report=latest` shows “No provider problem to report for this job.”

- **Related events.** For a shared upload, resolve the selected event’s job, file position and local copy number through its stored batch assignment. Gather the events for that distinct file and numbered copy across reserving and initiating jobs. Exclude other copies at that position. Test the Jobs link and both report selectors when the reserving job leaves, the grant winner records a failure and a later replacement uses the same slot. A share-only waiter sees the event for its own assigned copy. For events without a copy number, use the job and file position, the job alone when position is absent, or the request when job is absent. Take the selected event plus the closest earlier events, up to 20 and at most 16 KiB, always keeping the first (start) event and the upload's terminal event, even when it is later than the one selected. "N earlier events omitted" counts what both limits left out.
- **Add prompt.** A disclosure in the report dialog, closed by default, holds a textarea that stays in the browser: it is never sent to the server, persisted or put in the URL. Text the creator pastes is run through the shared pattern pass, capped at 16 KiB and appended under "Prompt (included by you)" in the copied and downloaded text only. While it holds text, a read-only preview shows the exact text Copy and Download will produce, with "Siluet hides keys, links and paths it recognizes, but can miss a secret with no recognizable shape. Read this before you send it." Closing the disclosure or the dialog, clearing the box, switching reports or a session change removes the prompt from the export. It states that ToAPIs asks not to receive full prompts: "Do not send API Keys, signed URLs, full prompts, or private media" ([errors](https://docs.toapis.com/docs/en/api-reference/errors), accessed 2026-12-08).
- **Copy.** A plain button calls `navigator.clipboard.writeText` in its click handler and shows "Copied" only after the promise resolves. On rejection, the report shows in a read-only, selected textarea with "Copy failed. Select the text and copy it." Ark Clipboard is not used: zag 1.49.0 reports success without awaiting `writeText` (`@zag-js/clipboard` `clipboard.machine.mjs`). Firefox and Safari require transient activation ([Clipboard API security](https://developer.mozilla.org/en-US/docs/Web/API/Clipboard_API#security_considerations), accessed 2026-12-08).
- **Download.** A plain button saves `siluet-report-<provider>-<UTC yyyymmddThhmmssZ>.txt` from the same text through an object URL revoked after 60 s. Ark's DownloadTrigger revokes after 0 ms and does not expose the timeout (`@ark-ui/svelte` 5.25.2 `use-download.svelte.js`).
- **Never sent, never kept in the browser.** The report and the pasted prompt are never stored in the browser. Siluet makes no network call with them.

The template is plain text. When the selected event has `providerTextWithheld`, its provider response section includes “Provider text withheld.” Times are UTC, so the creator's time zone is not disclosed. It covers the fields ToAPIs support asks for: "request time and timezone, model, endpoint, HTTP status, request ID, available task ID, code/reason". The provider's `error.reason` prints as "Provider reason" and the detail `reason` as "Siluet reason". A provider request ID prints with its source, such as `Provider request ID (x-request-id): …` or `(cf-ray)`. Absent values print `not reported`. For uploads, “Started” and “Last attempt” use the recorded handoff times for the first upload start and last request. The related events retain their own recorded times. Older rows without handoff times still supply their HTTP facts. The timeout names the timer that fired and its duration, when recorded. Each event's text fields take the pattern pass again before output; typed fields do not.

```text
Siluet provider support report
Generated: 2026-12-08T21:40:05Z (UTC)
Siluet 0.1.0 · Bun 1.5.0 · linux x64

Problem
  Summary: File in slot 1 could not be uploaded after 6 attempts.
  Provider: ToAPIs
  Method: POST · Endpoint: https://api.toapis.com/v1/uploads/images
  Model: doubao-seedream-5-5 · Operation: edit
  Started: 2026-12-08T21:31:02.120Z · Last attempt: 2026-12-08T21:36:12.520Z
  Attempts: 6 of 6 · Timeout: not reported
  Last HTTP status: 504 · Last attempt took 56.0 s
  Provider request ID: not reported
  Provider task ID: not reported
  Error code: service_error · Provider reason: not reported
  Siluet reason: http-5xx
  File: image/png · 4096 × 4096 · 18,204,331 bytes · 18,204,331 read by the transfer

Provider response (excerpt, redacted)
  error.code: service_error
  error.type: toapis_error
  error.message (provider text): upstream timeout

Related events (UTC, oldest first; none omitted)
  2026-12-08 21:31:02.120  info   upload.started         File in slot 1 · image/png · 18,204,331 bytes
  2026-12-08 21:32:02.120  warn   upload.attempt.failed  Attempt 1 of 6 timed out after 60.0 s · retry in 2 s
  2026-12-08 21:33:04.120  warn   upload.attempt.failed  Attempt 2 of 6 timed out after 60.0 s · retry in 4 s
  2026-12-08 21:33:20.520  warn   upload.attempt.failed  Attempt 3 of 6 · HTTP 502 after 12.4 s · retry in 8 s
  2026-12-08 21:34:28.520  warn   upload.attempt.failed  Attempt 4 of 6 timed out after 60.0 s · retry in 16 s
  2026-12-08 21:35:40.520  warn   upload.attempt.failed  Attempt 5 of 6 · HTTP 504 after 56.0 s · retry in 32 s
  2026-12-08 21:37:08.520  error  upload.failed          Attempt 6 of 6 · HTTP 504 after 56.0 s · upload stopped

Prompt (included by you)
  not included

Siluet withheld: API key, prompt text it recognized (unless you included the prompt), file names, local paths, hosts, signed and hosted URLs.
Siluet hides keys, links and paths it recognizes, but can miss a secret with no recognizable shape.
Read this report before you send it. Siluet has not sent it anywhere.
```

The timeout and retry figures are illustrative; the [upload activity](SPEC-upload-activity.md) spec sets them. The version is `package.json`'s `version`, and the runtime is `Bun.version`, `process.platform` and `process.arch`.

## Access

- `/settings/diagnostics` is added to `pageRoutes` (`src/lib/server/http/admission.ts:9-22`). Its document is the public shell. Its data, the report and the Clear action are private admissions: they need a live owner bearer under [Browser key sessions](SPEC-browser-key.md) and answer `no-store`, as every private response does.
- Its reads take the same foreign-`Origin` and `sec-fetch-site` guard as `/image/files/` (`src/lib/server/http/foreign-read.ts`).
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
   - Insert 50,000 maximum-size events and assert the peak of `diagnostics.db` plus every sidecar stays at or under 16 MiB during inserts, during prunes and while another connection blocks the checkpoint; writes pause until the checkpoint completes. The oldest go first.
   - On the pinned Turso 0.8.4, starting near the cap with dispersed job IDs and another connection blocking the checkpoint, a 16-event insert batch of maximum-size events and a 100-row prune batch that force B-tree splits and balancing on the table and every index keep the peak at or under 16 MiB. A breach of the headroom pauses writes until a checkpoint restores it. Raising the Turso version re-runs this test. After a failed transaction, recovery checkpoints and prunes rather than pausing.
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
   - Golden-text tests of the template for a ToAPIs upload failure with an `x-request-id`, a Poyo.ai upload 429 `rate_limit_error` with a `cf-ray`, a response with neither header (`not reported`), and an omitted-events count after the row and byte limits.
   - A report opened from an earlier attempt includes the upload's later terminal event. A stale-generation, pruned, other-job or provider-less `report` link shows the unavailable state.
   - Before-grant cancellation leaves a waiting row and one terminal row with zero attempts and no HTTP facts. Neither row nor Jobs offers a report for that copy, and neither latest nor an explicit ID opens one. Remove the terminal event from the test log and confirm the waiting row is still excluded. A separate provider failure on the same job remains reportable and its Related events omit the cancelled copy.
   - In Chromium, copy and download hold the exact text. In Firefox, which Playwright cannot grant clipboard reads, the forced-failure textarea and the download hold it.
   - A pasted prompt appears only in the preview and the copied and downloaded text, redacted, and never in a request, the URL or storage. After closing the disclosure or the dialog, clearing the box, switching reports or a session change, the export holds no prompt.
   - The sentinel checks pass on both outputs.
5. **Upload events.**
   - With upload activity, fixture providers drive a timeout, a 429 with `Retry-After`, a 5xx, a rejected receipt, an expired receipt and an unknown outcome.
   - Each produces the registered `upload.*` sequence with correlated IDs, and the report shows the provider's request ID, labeled by its header, when a response carries one.
