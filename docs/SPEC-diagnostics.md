# Diagnostics

**Draft for council review**, 2026-12-08. Requested by the owner on 2026-12-08 alongside upload retries ([upload activity](SPEC-upload-activity.md)). [Roadmap](SPEC.md) · [D1](decisions.md#d1--one-creator-on-one-machine) · [D3](decisions.md#d3--local-persistence-with-embedded-turso-and-drizzle) · [No native tools](decisions.md#no-native-tools)

When an upload or another provider call keeps failing, the creator needs to see what happened and hand the provider's support a report they can trust to hold no secrets. Siluet records structured events in a private local store, shows them in Settings and builds a copyable report. Siluet never sends either anywhere.

## Today

- **Output.** Server code writes a few fixed `console.error` and `console.info` lines (`src/hooks.server.ts:19-26`, `src/lib/server/services/owner/runtime.ts:56,199-207,240`, `src/lib/server/services/gallery/storage.ts:76`, `src/lib/server/services/queue/submission.ts:401`). The launcher forks the server and pipes its stdout and stderr to its own (`scripts/start.ts:29-37`), so they reach whatever terminal or service manager runs `bun run start`. Nothing is kept, structured or correlated. `runtime.ts:199-200` prints the claim token, which must stay on the console only.
- **Redaction.** `redactPrompt` hides links in prompt text for Review's request preview (`src/lib/shared/image-studio/review.ts:71-104`). The request previews replace media URLs with labels (`src/lib/shared/video-studio/request.ts:92-101`, `src/lib/server/services/queue/derived-video.ts:295-306`, `src/lib/components/image-studio/outgoing-body.ts`). No code redacts anything for a log.
- **Specs.** Approved specs already keep prompts, keys, paths, media bytes and raw provider responses out of diagnostics ([Image Studio](SPEC-image-studio.md), [first saved image](SPEC-first-saved-image.md)). They also keep reference URLs and hosts out ([reference edit](SPEC-seedream-reference-edit.md), [multi-reference](SPEC-seedream-multi-reference-edit.md), [Seedance keyframes](SPEC-seedance-keyframes.md), [video edit](SPEC-seedance-video-edit.md)), and URI-typed wire fields at any depth ([catalog engine](SPEC-catalog-engine.md), G8). Uploaded-file hosted URLs, filenames, paths, raw receipts and provider error detail stay out of Jobs and diagnostics ([catalog engine](SPEC-catalog-engine.md), G8d). This spec implements those rules and amends one narrowly: bounded provider error excerpts (below).
- **Storage.** `studio.db` is one Turso connection whose work runs in one queue (`src/lib/server/db/installation.ts:149-160`). Startup refuses any schema whose DDL fingerprint differs (`src/lib/server/db/recovery-schema.ts:4-16`), so a new table there would break every existing installation ([D3 delivery](decisions.md#delivery-and-migrations)).
- **Evidence for correlation.** File slots record outcome codes only (`src/lib/server/db/file-attempt.ts:7-19`). ToAPIs error bodies may carry `request_id` (`src/lib/server/providers/toapis/video.ts:66-74`). Poyo.ai documents no request ID ([error codes](https://docs.poyo.ai/api-manual/error-codes.md), accessed 2026-12-08).

## Store

**Choice: a second embedded Turso database, `<data>/diagnostics/diagnostics.db`, through the existing driver and Drizzle.** No new dependency.

- SQL gives indexed filters and keyset pagination over a bounded store. JSONL would need a full scan for every filtered page.
- A separate file keeps diagnostics out of `studio.db`'s schema fingerprint, its single work queue and its recovery lock. Diagnostics can be reset without touching studio data. Diagnostic writes never wait behind a job transaction.
- Turso 0.8.4, probed locally on 2026-12-08: WAL by default, `VACUUM` unavailable without an experimental flag, freed pages reused by later inserts, `PRAGMA max_page_count` enforced with "database or disk is full" and not persisted across opens, `PRAGMA wal_checkpoint(TRUNCATE)` empties the WAL, `AUTOINCREMENT` IDs never reused after deletes, and `PRAGMA user_version` readable and writable. Pragma semantics: [SQLite PRAGMA](https://www.sqlite.org/pragma.html) (accessed 2026-12-08).

**Shape.** One append-only `event` table. Code inserts and the retention job deletes; nothing updates a row. Columns: `id INTEGER PRIMARY KEY AUTOINCREMENT` (cursor), `at` (ms UTC), `level`, `category`, `type`, `provider`, `job_id`, `body` (the redacted envelope as JSON). Index `(category, id)`, `(level, id)`, `(provider, id)`, `(job_id, id)` and `(at)`. `user_version = 1` identifies the schema.

**Caps and retention.**

| Bound | Value |
| --- | --- |
| Hard cap | `max_page_count` 4,096 × 4 KiB pages = 16 MiB, set on every open |
| Prune | When used pages (`page_count − freelist_count`) pass 12 MiB, delete oldest events down to 10 MiB in one transaction, then `wal_checkpoint(TRUNCATE)` |
| Age | Delete events older than 30 days at startup and hourly |
| One event | 4 KiB serialized; summary 200 characters; error excerpt 512 bytes. Longer fields are cut and marked `truncated` |
| Rate | 100 events per category burst, 20 per second sustained. Excess events are counted and dropped |

Pruning reuses freed pages, so the file stops growing at the hard cap. That is the rotation: the oldest events go first, and there is one file.

**Writes.** `record(event)` is synchronous for the caller and never throws. It redacts, validates and queues the event in memory (at most 512 events, oldest dropped), and a writer flushes up to 64 events per transaction every 250 ms. Shutdown flushes for at most 2 s, then closes the database independently of `studio.db`.

**Startup.** Open after the installation opens, inside the validated private data directory (folder 0700, files 0600 under the existing umask). On a missing file, create it. On an unexpected `user_version`, a failed `PRAGMA quick_check` or an open failure, delete `diagnostics.db*`, recreate it and record `diagnostics.reset` with the reason code. A second failure leaves diagnostics unavailable for this runtime. The studio never waits on, or fails because of, diagnostics. `owner:recover` never opens this database.

**Full disk.** On "database or disk is full", prune once and retry the batch. If it fails again, drop the batch and pause writes for 60 s, counting dropped events. The first successful write afterwards records `diagnostics.dropped` with the count and time span. The console gets one line per change of state. The log view shows a banner while writes are paused or unavailable.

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
  model: string | null;    // exact model ID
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
  detail: Record<string, string | number | boolean | null>; // flat, per-type allowlist
  excerpt: string | null;  // bounded, redacted provider error excerpt
  truncated?: true;
};
```

- **Levels.** `error`: the operation stopped and the creator must act. `warn`: something failed but Siluet continues or retries. `info`: lifecycle facts worth keeping, such as an upload that started or succeeded. Debug output is not recorded in this version.
- **Categories.** `upload` ships first. `app` covers request failures from `handleError` and the existing console sites, and `diagnostics` covers the store itself. `submission`, `status`, `save` and `staging` are reserved for later slices.
- **Correlation.** Each inbound request gets a random UUID in the server hook (`locals.requestId`). Each outbound provider call gets its own. `http.endpoint` is a fixed provider endpoint origin and path template, such as `POST https://toapis.com/v1/uploads/images`, with no query string.
- **Registry.** Each `type` declares its level, category, summary template and detail allowlist in `src/lib/server/services/diagnostics/types.ts`. An unregistered type, or a detail key outside the allowlist, is dropped and counted.

### Upload events

The [upload activity](SPEC-upload-activity.md) spec decides when they fire and the retry policy. This spec fixes their names and detail keys. If the two specs differ, the store's registry governs and both are corrected together.

| Type | Level | When |
| --- | --- | --- |
| `upload.started` | info | A file's first attempt starts |
| `upload.attempt.failed` | warn | One attempt failed and another is scheduled |
| `upload.waiting` | info | The job waits for the provider's upload slot or rate window |
| `upload.succeeded` | info | The provider returned a valid receipt |
| `upload.failed` | error | The final attempt failed or the outcome is unknown; the job stops |

Detail keys: `position`, `files`, `mime`, `bytes`, `bytesSent`, `phase` (`connect`, `send`, `receipt`, `validate`), `outcome` (the slot outcomes `stored`, `unusable`, `unknown` and `rejected`), `reason` (a Siluet reason code), `timeoutMs`, `retryInMs` and `retryAfterMs`. Every `upload.*` event carries `ids.job`, `ids.request`, `attempt` and `http` when a request was sent.

## Redaction at write time

Redaction runs before an event is queued, in `src/lib/server/services/diagnostics/redaction.ts`. The store, view and report only ever see redacted data. The report builder runs the pattern pass again before output.

1. **Allowlist, not denylist.** Callers pass typed fields. No `Error.message`, stack, header set, request body or raw response object is accepted. `handleError` records the route ID, method, status and the error's class name, plus `code` when it is a string under 32 characters.
2. **Known values.** The caller passes the call's sensitive values: the credential, the prompt, every user, hosted and result URL, original filenames and the data directory. Each exact occurrence is replaced, including its JSON-escaped and percent-encoded spellings: `[key hidden]`, `[prompt hidden]`, `[URL hidden]`, `[file name hidden]`, `[path hidden]`.
3. **Patterns,** applied to every string:
   - `Authorization` values and `Bearer <token>` become `Bearer [hidden]`.
   - Runs of 24 or more URL-safe base64 or hex characters, and `sk-`-style keys, become `[token hidden]`. Fields declared as IDs, such as `providerRequest`, are exempt.
   - Every URL becomes `[URL hidden]`, except the fixed provider endpoint origins, which keep their path and lose any query or fragment.
   - Absolute paths (`/…` with two or more segments, `~/…`, `file:`) become `[path hidden]`.
   - Email addresses become `[email hidden]`.
   - Control characters are removed.
4. **Prompt text: never stored; optional in the report** (owner, 2026-12-08). The prompt never enters the store; details may carry `promptChars`. The report has an **Include prompt** switch, off by default. When on, the report builder reads the prompt from the job's own record at that moment and adds it under "Prompt (included by you)". If Siluet no longer holds that prompt, the switch is disabled and says so. ToAPIs' support guidance says "Do not send API Keys, signed URLs, full prompts, or private media" ([errors](https://docs.toapis.com/docs/en/api-reference/errors), accessed 2026-12-08), so the switch states that the provider asked not to receive full prompts.
5. **Provider error excerpts.** Parse the body as JSON. Keep only documented, allowlisted fields:
   - ToAPIs: `error.code`, `error.type`, `error.param`, `error.reason`, `request_id`, `id` and `status`.
   - Poyo.ai: `code`, `error.type`, `data.status` and `data.task_id`.

   ToAPIs `error.message` and Poyo.ai `error.message` or `data.error_message` are kept (owner, 2026-12-08), labeled as provider text, after the known-value and pattern passes. Because a provider may echo part of the input, a third pass replaces any run of 24 or more characters that also occurs in the prompt with `[prompt hidden]`, and phone-number-like runs become `[number hidden]`. The excerpt as a whole is at most 512 bytes. A body that is not JSON keeps only its content type and length. This narrowly amends the "no provider error detail" rule for diagnostics only; Jobs is unchanged.

**Tests** (`redaction.test.ts`, `diagnostic-store.test.ts`, `tests/browser/diagnostics.spec.ts`):

- Plant sentinel markers through every registered type and every string field: a key, a bearer, a prompt, a signed URL with a signature query, a hosted upload URL, a filename, an absolute path, the data directory and an email. Also plant them inside provider error bodies (message, nested fields, HTML 502 pages), wrapped in quotes and punctuation, and JSON-escaped and percent-encoded.
- Assert no marker appears in:
  - the raw bytes of `diagnostics.db`, `-wal` and `-shm` after a flush;
  - the view's data response and rendered HTML;
  - the copied report and the downloaded file;
  - the console output.
- Assert that a provider message echoing a 24-character slice of the prompt stores `[prompt hidden]` there, and that the report contains the prompt only while Include prompt is on, never in the store.
- Assert that unknown detail keys and unregistered types are dropped, that caps truncate and mark the event, that the claim token never reaches the store, and that the redactor is idempotent.

## Log view

`/settings/diagnostics`, a fourth Settings category after Attached files. Jobs links a failed upload to it, filtered by job, with that event's report open.

- **Paging.** The page load reads filters and a cursor from the URL: `level` (minimum), `category`, `provider`, `job`, `from`, `to`, `before` and `after`. It returns 50 events, newest first (`ORDER BY id DESC LIMIT 51`), and the cursors for Older and Newer. Filters are a GET form, so Back, reload and bookmarks keep them. There is no polling; "Show newest" reloads the first page. One page caps the DOM at 50 rows and the payload at about 200 KiB, so no virtualization library is needed. Rows use `content-visibility: auto`.
- **Row.** Local time in `<time datetime>`, a level badge with its word (not color alone), the category, the summary sentence, `provider · model`, the attempt `n of N` and a link to the job.
- **Detail.** An Ark UI Collapsible (`lazyMount`, `unmountOnExit`) shows a definition list of the envelope's IDs, HTTP facts and detail fields, the excerpt in a `<pre>`, and "Report problem".
- **Style.** Panda tokens and the existing `studioPanel` and `studioButton` recipes. Levels map to `danger`, `warning` and `muted`. Check Ark's `data-state` styles on the built page.
- **Accessibility.**
  - The results are an `<ol aria-labelledby>` of `<li>` rows, each with a button trigger that sets `aria-expanded` and `aria-controls`.
  - A `role="status"` region announces "Showing N events" after each filter or page change. Focus moves to the results heading.
  - Every control is labeled and at least 44 px. The page works by keyboard at 320 px, under reduced motion, and in light and dark themes.
- **Clear.** "Clear diagnostics" opens an Ark Dialog to confirm, then a form action deletes every event and records `diagnostics.cleared`.

## Provider support report

"Report problem" builds the report on the server from stored events (`src/lib/server/services/diagnostics/report.ts`) and returns it in the page data.

- **Related events.** Events that share the selected event's job, or its request when there is no job. At most 20, oldest first, always including the selected one. At most 16 KiB.
- **Copy.** An Ark UI Clipboard trigger copies the report from the click itself ([Clipboard API security](https://developer.mozilla.org/en-US/docs/Web/API/Clipboard_API#security_considerations), accessed 2026-12-08: Firefox and Safari require transient activation). On failure, the report shows in a read-only, selected textarea with "Copy failed. Select the text and copy it."
- **Download.** An Ark UI DownloadTrigger saves `siluet-report-<provider>-<UTC yyyymmddThhmmssZ>.txt` from the same text.
- **Never sent, never kept in the browser.** The report is never stored in the browser. Siluet makes no network call with it.

The template is plain text. Times are UTC, so the creator's time zone is not disclosed. It covers the fields ToAPIs support asks for: "request time and timezone, model, endpoint, HTTP status, request ID, available task ID, code/reason". Absent values print `not reported`.

```text
Siluet provider support report
Generated: 2026-12-08T21:40:05Z (UTC)
Siluet 0.1.0 · Bun 1.4.5 · linux x64

Problem
  Summary: File 1 of 2 could not be uploaded after 5 attempts.
  Provider: ToAPIs
  Endpoint: POST https://toapis.com/v1/uploads/images
  Model: doubao-seedream-5-5 · Operation: edit
  Started: 2026-12-08T21:31:02.120Z · Last attempt: 2026-12-08T21:35:40.512Z
  Attempts: 5 of 5 · Timeout per attempt: 180 s
  Last HTTP status: 504 · Last attempt took 180.0 s
  Provider request ID: not reported
  Provider task ID: not reported
  Error code: service_error · Reason: not reported
  File: image/png · 18,204,331 bytes · 18,204,331 sent

Provider response (excerpt, redacted)
  {"error":{"code":"service_error","type":"toapis_error","message":"[provider text] upstream timeout"}}

Related events (UTC, oldest first)
  21:31:02.120  info   upload.started         File 1 of 2 · image/png · 18,204,331 bytes
  21:34:02.300  warn   upload.attempt.failed  Attempt 1 of 5 timed out after 180.0 s · retry in 8 s
  21:35:40.512  error  upload.failed          Attempt 5 of 5 · HTTP 504 · upload stopped

Siluet withheld: API key, prompt (unless you included it), file names, local paths, signed and hosted URLs.
Read this report before you send it. Siluet has not sent it anywhere.
```

The version is `package.json`'s `version`, and the runtime is `Bun.version`, `process.platform` and `process.arch`.

## Access

- `/settings/diagnostics` is added to `pageRoutes` (`src/lib/server/http/admission.ts:9-22`). Its document is the public shell. Its data, the report and the Clear action are private admissions: they need a live owner bearer under [Browser key sessions](SPEC-browser-key.md) and answer `no-store`, as every private response does.
- There is no unauthenticated, cross-origin or browser-writable diagnostic endpoint. The browser never posts events, which rules out log injection from a page.
- Events and reports never go to `localStorage`, `sessionStorage` or IndexedDB.
- Public assets never serve the `diagnostics/` folder.
- Signing out keeps the events. `owner:recover` and a new claim leave them untouched.

## Layout

- `src/lib/server/db/diagnostic-store.ts`: open, insert, page, prune and clear.
- `src/lib/server/services/diagnostics/`: the recorder, redaction, the type registry and the report.
- `src/lib/shared/diagnostics/event.ts`: the envelope and levels.
- `src/lib/components/diagnostics/`: the view's components.
- `src/routes/settings/diagnostics/`: the route.
- The runtime opens the store and exposes `diagnostics` on `StudioRuntime`. Providers never import the recorder. Services record events around provider calls.

## Acceptance and slices

Each slice passes the [local checks](../README.md#development) and makes zero provider calls.

1. **Store and redaction.**
   - Store, envelope, registry, redaction and recorder, with no UI.
   - Insert 50,000 events and check that the file stays at or under 16 MiB and the oldest go first.
   - Check that a 31-day-old event is gone after startup.
   - Simulate a full cap and a disk-full write: the studio keeps serving, and `diagnostics.dropped` records the count.
   - Corrupt the file and change `user_version`: startup resets the store and records `diagnostics.reset`.
   - Run all the sentinel tests on the raw database bytes.
2. **App events.**
   - The hook's request ID, `handleError` and the existing console sites record `app.*` events.
   - The console keeps its current lines, and the claim token stays console-only.
3. **Log view.**
   - Exercise every filter, Older and Newer, a combined filter with an empty result, a 50-row page, and keyboard and screen-reader names at 320 px and in both themes.
   - Requests with no bearer, a wrong origin or a stale bearer receive no event data.
4. **Report.**
   - Golden-text tests of the template for a ToAPIs upload failure with a request ID and a Poyo.ai upload failure without one.
   - In Chromium and Firefox, copy and download hold the exact text.
   - The forced-failure fallback shows the textarea.
   - The sentinel checks pass on both outputs.
5. **Upload events.**
   - With upload activity, fixture providers drive a timeout, a 429 with `Retry-After`, a 5xx, a rejected receipt and an unknown outcome.
   - Each produces the registered `upload.*` sequence with correlated IDs, and the report shows the provider's request ID when one is documented.

## Open questions

1. **Retention** (council, delegated by the owner). Are 30 days and 16 MiB right? Should a "Clear diagnostics" choice also appear at sign-out?
2. **Placement** (council, delegated by the owner). Settings › Diagnostics, linked from Jobs, or a rail entry of its own?
