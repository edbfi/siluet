# Upload activity · V1

**Proposed 2026-12-08 · awaiting council.** The owner's decisions of 2026-12-08 are recorded in [D1](decisions.md#uploads-in-the-background). This spec is for whoever implements or reviews a change to local files on their way to a provider. Once approved, it amends the specs listed in [§8](#8-amendments).

A creator attaches local images, and with [Uploads 2](SPEC-uploads-2.md) video and audio clips, to edit, reference and frame modes. Today they wait for each file to be cleaned before Review, then see a phase label and no figure while Siluet uploads it. A second Poyo.ai job is refused with "Upload busy · nothing sent", and one slow or failed upload ends the job. After this spec:

- the creator sees each file's progress on both legs;
- they can press Queue while files are still being prepared;
- they follow uploads and jobs from any studio page;
- a second job waits its turn;
- a failed upload is retried where that is safe;
- every failed attempt leaves a redacted record they can send to the provider's support.

## Terms

- **Leg A** runs from the tab to the Siluet server: the file is sent, then staged as a cleaned private copy. It needs the tab.
- **Leg B** runs from the Siluet server to the provider: each file is uploaded to the provider's file hosting after Queue. It runs in the background.
- **Attempt.** One upload POST for one file. A file has up to 6 attempts: the first and 5 retries.
- **Line.** The queue of claimed jobs waiting for a provider's upload slot.
- **Submission.** The one generation, edit or video request. It is never retried.

Both legs are format-agnostic. Progress, retries, the line and failure records work on any byte stream of any size. Uploads 2 brings the formats and its own preparation contract, and reuses this module unchanged. Its staging route owns the body limit, the declared `Content-Length` and the receive deadline for large clips. This spec supplies their byte progress on Leg A and an upload ceiling sized to the file on Leg B.

## 1. Progress

### Leg A: tab to server

Each file slot shows one phase at a time.

| Phase | Shown | Figure |
| --- | --- | --- |
| Waiting | "Waiting · file 2 of 3". The tab already prepares one file at a time. | none |
| Sending | "Sending to Siluet" | bytes sent of total, once the send has run for 500 ms |
| Siluet busy | "Waiting for Siluet". Another preparation holds the server's single preparation slot (or, with Uploads 2, its receive permit), and the tab retries as it does today. | none |
| Cleaning | "Cleaning and verifying…", or "Checking the file…" with cleaning off | indeterminate |
| Ready | "Cleaned copy ready." or "File checked · Not cleaned." | none |

**Byte progress uses `XMLHttpRequest`.** `fetch` reports no upload progress. Streaming a `fetch` request body needs HTTP/2 or later, and Chrome rejects a streaming request over HTTP/1.x. Siluet serves plain HTTP/1.1 on a numeric loopback address (`scripts/start.ts:56-57`). XHR's `upload` object fires `progress` events with `loaded`, `total` and `lengthComputable` in every engine. A `File` body gives the request its `Content-Length`, so the total is known before the first byte. Over loopback a 16 MiB image finishes in milliseconds, which is why the figure waits 500 ms. Multi-megabyte clips make it worth having.

**XHR stays inside the sign-in wrapper.** `authenticated-fetch.ts` owns five rules: the bearer header, one resend on the hook's `invalid_token`, the `x-siluet-bearer` successor swap, abort on session remount, and session pinning. Move those rules into a transport-neutral core in `src/lib/shared/owner/`. A `fetch` sender and an XHR sender both use it, so nothing implements the rules twice.

- The XHR sender sets `Authorization` with `setRequestHeader`, forwards the abort signal to `xhr.abort()` and returns the status, headers and body to the core.
- A resend after `invalid_token` sends the whole `File` again, and the slot shows "Sending again".
- Same-origin XHR cannot leave out cookies. Siluet never reads a cookie ([D1](decisions.md#browser-credential)), and the staging route must keep ignoring `Cookie`.

Tab close, `pagehide` and the `keepalive` discard keep their current behaviour. Only the transport changes.

### Leg B: server to provider

The dispatcher counts the file bytes that transport pulls from the multipart body, in `pull()` (`transfer.ts:58-64`), and reports them through an `onSent(bytes)` callback. Pulls run ahead of the wire by the kernel send buffer, a few MiB: in a loopback test, 8.7 MiB of a 16 MiB body had been pulled while the receiver had read much less. So the label is "Sent 12.4 of 30.0 MB". Once every byte has been pulled, the bar becomes indeterminate and reads "Waiting for {provider} to confirm".

Progress lives in one per-installation in-memory map, `src/lib/server/services/file-edit/upload-progress.ts`. Each entry is keyed by job and holds the file position, the sent and total bytes, the attempt, any retry time and whether the receipt is pending. It is never persisted. A terminal phase clears the entry, and a restart loses it, which is harmless.

## 2. Queue when ready

The creator can accept the terms while files are still being prepared, and the tab queues them when the files are ready. The tab must stay open until preparation ends. After that, Leg B runs in the background.

**Provisional Review.** Review is enabled while a file slot is in Leg A. `/image/file-review` and `/video/file-review` accept a pending slot as `{kind: "pending", draft}` and answer with `provisional: true`, the terms it can compute and a signed provisional token. That token carries the [acceptance terms](#acceptance-terms) digest and a 15-minute deadline. Each pending slot shows its Leg A phase in place of the preview.

- If any acceptance term still depends on a pending file, Review says which one and offers **Review when ready** instead of Queue. Examples: Ideogram's `auto` size tier follows the source area, and a ratio follows reference 1 or the starting frame under G15 when the creator has not chosen one. When the files are ready, the tab opens the final Review.
- Otherwise the Queue button reads **Queue when ready**, and the usual consent controls apply.

**Intent.** The click stores the intent in tab memory only: the provisional token, the accepted flags and the composer revision. The slot and the activity strip read "Preparing files · will queue when ready", and `beforeunload` asks before the page is left. The intent is cancelled, with "Queue cancelled · the draft changed" or the preparation failure, when:

- the draft changes in any way, including prompt, options, slots, order, provider, model, the cleaning setting or the key;
- the page is left;
- a file fails preparation;
- the creator presses Cancel;
- the provisional token expires.

**Auto-queue.** When the last copy stages, the tab first runs an explicit Review. Like any explicit Review, it renews the stages and issues the final token. The tab then posts the matching `file-queue` route with the final token, `whenReady: <provisional token>` and the accepted flags. The server checks both tokens against the same owner, session and drafts, and compares their acceptance-term digests with one function, `acceptanceTerms`. On a match, the claim proceeds as a normal Queue. On a mismatch, it answers `changed` with the changed categories and claims nothing. The tab then shows the final Review with "The final terms differ from what you accepted: {price, disclosure, …}". Queue then needs a normal click. Zero bytes leave the installation before a successful claim.

### Acceptance terms

Both digests cover exactly these terms. Any difference is a mismatch.

1. Provider, credential revision, exact model ID, route, operation and contract key.
2. The canonical request: the prompt and every option value after composer resolution. Also the slot count, order, kinds and roles, each exact trimmed URL, and the number of distinct uploads.
3. Price:
   - the quote status;
   - the credits or published maximum;
   - the rate key and feed revision and digest;
   - the price-scope sentence;
   - the unknown-price reason;
   - on ToAPIs, the upload-price and fallback lines.
4. The set of required acceptances:
   - unknown price;
   - ToAPIs unknown total or upload cost;
   - fallback;
   - [G8d](SPEC-catalog-engine.md#local-reference-images-on-poyoai-h3-max-g8d) charge risk;
   - the Save-limit warning;
   - the D4 provider-fixed acknowledgement.
5. The disclosure version and every signed disclosure statement, including the retry statement in [§5](#5-upload-robustness).
6. The cleaning setting and its revision, and each file slot's preparation label: cleaned, cleaned and re-encoded for rotation, or Not cleaned.
7. Queue eligibility: no blocker or refusal. That rules out a provider byte limit, a G8c frame-shape refusal, a duplicate digest, a held cell and a key missing from the inventory.

The terms leave out each file's digest, size, MIME, handle, deadline and preview. That is the narrow amendment to "Review binds the exact bytes": the creator accepts the prepared copies of the files they attached, under the same terms, without previewing them. A provider cooldown is not a term. It refuses at Queue as today.

## 3. Activity

**Transport: polling a small endpoint.** `GET /activity` returns this installation's active work from the progress map and one query bounded to 20 rows. It reads no Gallery list or history, unlike the Jobs load. It answers `Cache-Control: private, no-store` through the ordinary server hook, and the tab calls it through the authenticated `fetch`, so the browser-key bearer applies unchanged.

| Tab state | Poll |
| --- | --- |
| Visible, with an active item | every 1 s |
| Visible, with no active item | every 15 s, plus once immediately after this tab queues or becomes visible |
| Hidden | none |

A Queue-when-ready intent does not depend on these timers: the preparation response drives it.

Server-sent events were rejected:

- `EventSource` cannot send `Authorization`, so the stream would need a `fetch`-read body;
- each tab would hold a connection that the Bun server's idle timeout must allow;
- the cadence is local and cheap: about 3,600 loopback requests an hour in one visible tab, only while work is active.

**Response.** Each item carries only these fields:

- `job`, `kind` (`image` | `video`) and the model's display name;
- `phase` and `files`;
- for the current file: `position`, `sent`, `total`, `attempt`, `retryAt` and `confirming`;
- `ahead`, the jobs ahead in the line;
- `since`.

The response carries no prompt, filename, URL, key, upload ID or provider text.

**Studio activity strip.** It sits in `StudioShell` and is visible on every studio page. It lists running uploads, jobs in the line, jobs being submitted, tracked and saved, and this tab's Queue-when-ready intents. Each item links to `/jobs#job-<id>`. Past 20 items, it reads "and N more" and links to Jobs. The strip is a region labelled "Activity".

- Progress uses Ark UI's linear `progress`, which is installed and not yet used.
- A polite live region announces only phase changes: queued, waiting, uploaded, retrying, failed and saved. It never announces percentages.
- An indeterminate bar does not animate under `prefers-reduced-motion`.

**Jobs.** Each file slot in the `File uploads` list gets the same bar, the attempt ("Attempt 2 of 6 · retrying in 14 s") and the line position. Jobs keeps its 2 s history reload and reads `/activity` every 1 s while one of its jobs is uploading.

**Design.** Style it with Panda tokens: an `accent` range on a `line` track, `muted` value text, `warning` for retrying or uncertain, `danger` for failed. Check the generated styles on the built pages, including Ark's `data-state`. Before production styling, prepare Impeccable mockups of the strip and the Jobs slots from the same fixtures. The owner chooses the visual direction.

## 4. Waiting in line

Queue no longer refuses because an upload is running. A claim that cannot start its uploads now joins the line for its provider and returns its job ID at once.

- **Slots.** Each provider has one upload slot per installation: one file in flight at a time.
  - Poyo.ai: the slot keeps its fixed 10-upload window usable by one sequence.
  - ToAPIs: it documents no upload limit (see [§5](#rate-limits)). Its route can be slow, and parallel uploads would share one uplink, so a second slot would lengthen each upload without finishing sooner.
- **Durable phase.** The claim inserts the job with the new `file_phase` value `waiting`. Jobs shows "Waiting for the upload slot · 1 job ahead".
- **Order.** The line is first in, first out per provider, ordered by claim time and then row ID. The head moves `waiting → claimed` in the transaction that takes the slot, checking the runtime owner's nonce.
- **Memory.** The head also needs the shared dispatch buffer for its largest file. The 32,000,000-byte buffer quota becomes a wait instead of "Upload busy · nothing sent". Every single image file fits it, so the line cannot starve. Uploads 2 must stream large clips from scratch or define its own buffer bound.
- **Wallet.** The Poyo.ai starting-balance read and wallet interval begin at the grant, not at the claim, because nothing is sent while waiting.
- **Custody.** A waiting job's claimed stages stay on disk in the 128 MiB scratch pool and are exempt from idle expiry. That pool bounds the line's length. The dispatcher keeps the reviewed key in memory while the job waits. Settings' warning about work in progress now covers waiting jobs.
- **Stop and restart.** A clean shutdown and boot recovery both move `waiting` to `unsent` with stop `interrupted`, because boot wipes scratch. Jobs then says nothing was sent and the files must be attached again. No recovery path sends.
- **Busy stays only for a contended stage.** A distinct Review contending for a stage that another claim has reserved still gets the retryable busy answer. An identical replay still joins the winner.

The Poyo.ai upload window becomes a wait as well. The claim no longer refuses when the remaining allowance is short. Before each attempt, the send boundary waits for room in the local rolling 60-second window, at most 60 s, and Jobs shows "Waiting for Poyo.ai's upload allowance · about 40 s". The submit gate keeps its rule: a claimed submission never waits through a cooldown.

## 5. Upload robustness

### Timeouts

One 60-second deadline per upload is replaced by four bounds per attempt.

| Bound | Poyo.ai | ToAPIs | Why |
| --- | --- | --- | --- |
| Resolve and connect: DNS pin, then the first body pull | 30 s | 30 s | Bounds an unreachable host. TCP and TLS finish before the first pull. |
| Stall: no new body pull | 90 s | 120 s | A connection that stops moving is caught by stalling, not by total time. ToAPIs gets more because the owner reports very slow uploads. |
| Receipt: last pull to complete response | 120 s | 300 s | The provider stores the file before answering. Poyo.ai's example 500 reads "Failed to write file to storage", and ToAPIs' sequence diagram saves to storage before returning the URL. Neither states a duration. |
| Attempt ceiling | 5 min + 1 min per 2,000,000 bytes, at most 60 min | same | A floor of about 33 kB/s: a 10 MB file gets 10 min, 30 MB gets 20 min, 100 MB gets 55 min. |

Neither provider documents a client or server upload timeout, though Poyo.ai lists business code `408` "Request timeout". With this shape, a slow upload that keeps moving runs to its ceiling. The ceiling exists only because an attempt holds its provider's line slot and a dispatch buffer, and because a connection can trickle bytes indefinitely. A file stops starting new attempts 90 minutes after its first attempt started. The submission keeps its 30 s deadline. Bun documents no default request timeout of its own and never retries a POST, so every bound above is Siluet's.

### Retries

The dispatcher retries an upload only for the outcomes listed below. Each retry recreates the body from the same verified private buffer.

| Outcome | Retry? |
| --- | --- |
| Not handed to transport: a DNS or connect failure, or a TLS handshake failure before the first pull | Yes. Nothing was sent. |
| Stall, receipt or ceiling timeout; reset after bytes were sent; a success before the whole body was produced | Yes. The outcome is uncertain. |
| HTTP or Poyo.ai business `408`, `429`, `500`, `502`, `503` or `504`; ToAPIs `read_request_body_failed`, `rate_limit_exceeded` or `rate_limit_unavailable` | Yes |
| Documented rejection: validation `400`, `413` or `422`; authorization `401` or `403`; Poyo.ai `402`; ToAPIs quota codes | No: the job stops as today |
| Confirmed storage with an unusable, expired or colliding URL, or a mismatched MIME or size | No |
| Contradictory acknowledgement, unknown `404`, redirect, oversized response, unsafe destination, a changed stage or shutdown | No |

- **Backoff.** Wait min(60 s, 2 s × 2^(n−1)) × a uniform factor in [0.5, 1] before retry n: about 1–2, 2–4, 4–8, 8–16 and 16–32 s. A `Retry-After` up to 10 minutes replaces the computed delay. A longer one stops the job as throttled. Both providers advise backoff: Poyo.ai's "Implement exponential backoff retry logic for handling rate limit errors", and ToAPIs' "exponential backoff with jitter and bounded retries".
- **Durable count.** Each attempt passes the existing send boundary: the durable marker, the Poyo.ai window start, the cooldown check and handoff. `file_slot` gains `attempts` and `uncertain`: the attempts started and those whose outcome stayed unknown.
- **Restart.** A restart during an attempt or a backoff ends the slot as `upload-unknown` if any attempt was uncertain, and `unsent` otherwise. Recovery never resumes a retry.
- **Jobs.** For example: "Uploaded on attempt 3 · 2 earlier attempts may have left copies on ToAPIs".

### Rate limits

| Provider | Documented | Siluet |
| --- | --- | --- |
| Poyo.ai | 10 uploads per 60-second fixed window per user, per upload endpoint, shared by API keys and web sessions. 429 on excess. | A local rolling window, the stricter reading, counts every attempt and waits for room (see [§4](#4-waiting-in-line)). Activity outside Siluet can still use up the window, so a 429 is retried with backoff. |
| ToAPIs | Account-wide token buckets for async submit (300 RPM, burst 50), async query and synchronous requests. Uploads are not named in any bucket. Model services may also throttle. | One upload in flight. Honour `Retry-After` and the `X-RateLimit-*` headers. `providers/toapis/rate-limits.ts` gains `uploadThrottled(status, category, body)` beside `submitThrottled`, and it accepts any category because the upload's category is undocumented. |

### What a retry means

Retrying an uncertain upload is safe for generation spending. It can still leave a duplicate copy, and on ToAPIs it can add an unknown upload charge.

- **No generation.** On both providers an upload creates only a hosted file. The submission is a separate POST that Siluet sends once.
- **Duplicate hosted file.** An uncertain attempt may have stored a copy that Siluet never learns of.
  - Poyo.ai deletes uploads automatically 72 hours after upload.
  - ToAPIs registers uploads as account files (`source: upload`), kept under the account's retention: 30 days by default, and an account may shorten it. Deleting them needs the System Access Token, which can also write keys, so Siluet does not.
  - Jobs and Review say how long a duplicate copy may remain.
- **Billing.**
  - Poyo.ai documents no upload price. It lists business `402` "Insufficient credits" on the upload routes, and [attachment pricing](SPEC-poyo-attachment-pricing.md) treats uploads as transfers.
  - ToAPIs documents no upload price, and its upload cost stays unknown under the existing consent.
- **Storage quota.** Neither provider documents one. That stays unknown. A quota refusal is a documented rejection and is never retried.
- **Rate allowance.** Every Poyo.ai attempt uses one start in the 10-per-minute window. ToAPIs' accounting for uploads is unknown.
- **Wallet.** Any uncertain attempt is an unresolved upload, so the Poyo.ai wallet comparison stays withheld under the existing rules.

Review adds one signed statement on file jobs: "If an upload fails in a way that is safe to repeat, Siluet tries it again, up to 5 times. A repeated upload can leave an extra copy on {provider}, kept for up to {72 hours | 30 days by default}. The {model} request is sent once." On ToAPIs it adds: "Each retry is another upload, and ToAPIs upload cost is unknown." The wording change makes unused file Reviews stale.

### Submission rule

Unchanged. The generation, edit or video request is sent at most once per claim, never retried and never resubmitted after a rejection or uncertainty. It never waits through a cooldown ([D4](decisions.md#d4--optional-filtering-on-media-requests), [Poyo.ai's "treat every submission retry as potentially new paid work"](https://docs.poyo.ai/index.md)).

## 6. Failure records

The dispatcher emits one `upload-attempt` event for each attempt that does not end `ready`, and one more when a retried upload finally succeeds. [Diagnostics](SPEC-diagnostics.md) consumes the event: its envelope, storage, retention, log view and copyable support snippet belong there. If the diagnostics registry names or splits the event differently, the registry governs, and the fields below map onto its detail keys unchanged. Until diagnostics lands, the event goes to a sink that only tests read, and nothing is written to the console.

```ts
type UploadAttemptEvent = {
	kind: "upload-attempt";
	version: 1;
	at: string; // ISO 8601 UTC, when the attempt ended
	provider: "poyo" | "toapis";
	operation: "upload"; // the job's model operation is in `contract`
	route: string; // fixed endpoint, e.g. "POST https://api.poyo.ai/api/common/upload/stream"
	contract: string; // operation key: provider, model, route, operation
	job: string; // Siluet job ID
	position: number; // 1-based file slot
	files: number; // distinct uploads in the job
	mime: string;
	size: number; // bytes
	attempt: number; // 1–6
	outcome: "retrying" | "not-sent" | "unknown" | "rejected" | "stored" | "ready";
	reason: string; // fixed code: "connect", "stall", "receipt", "ceiling", "reset", "http-5xx", "throttled", "body-read", "validation", …
	timings: { resolveMs?: number; firstPullMs?: number; sendMs?: number; receiptMs?: number; totalMs: number; sentBytes: number };
	http?: { status: number; code?: string | number; type?: string; requestId?: string; retryAfter?: string };
	excerpt?: string; // redacted, at most 300 characters
	nextAttemptAt?: string;
};
```

These fields match ToAPIs' support request: request time and time zone, model, endpoint, HTTP status, request ID, code or reason, and file format and size, without keys, signed URLs, prompts or media.

- `requestId` comes from the first of `x-request-id`, `x-trace-id` and `cf-ray` matching `^[A-Za-z0-9._:-]{1,128}$`. ToAPIs documents `X-Request-Id` only on its Access API. Whether either upload route returns one is unknown.
- `excerpt` is built from these JSON fields only: `success`, `code`, `msg`, `message`, `detail` (a string, or the 422 `loc`/`msg`/`type` list), `error.code`, `error.type` and `error.message`. It never includes `data`, which holds the file ID and URL.
- A non-JSON body gives at most 200 characters.
- Redaction then replaces each URL with `<url>`, each `Bearer` value and each run of 24 or more key-like characters with `<redacted>`, and removes control characters, before truncating.

## 7. Credentials, media access, retention and redaction

- **Credentials.** The dispatcher holds the reviewed key in memory from claim to the job's last POST, now including time in the line and in backoff, and uses it for every attempt. The key never enters the progress map, `/activity`, events, Jobs or the browser. Leg A authenticates with the browser-key bearer through the shared core.
- **Media access.** Staged copies stay bound to owner, session and draft. Claimed copies are exempt from idle expiry until they are read for upload or the job stops. `/activity` and events carry no media, original names, prompts, hosted URLs or upload IDs. The progress map holds only numbers and phases.
- **Retention in Siluet.** Progress entries live only until the job's terminal phase. Records add only `waiting`, `attempts` and `uncertain`. Event retention is set by the diagnostics spec. Intents live only in tab memory.
- **Retention at the provider.**
  - Poyo.ai uploads are deleted 72 hours after upload.
  - ToAPIs keeps uploads for its account retention, 30 days by default, shortenable.
  - Each uncertain attempt may add one copy, and Jobs says so.
- **Redaction.** As in [§6](#6-failure-records). The existing rule stands: no media, original names, paths, raw responses, upload IDs or reusable links in records, logs, errors or persistent browser storage.

## 8. Amendments

Once approved, this spec amends each rule below. Line numbers are as of this branch, and each file carries a dated note pointing here.

| Spec and line | Rule | Becomes |
| --- | --- | --- |
| [Local-file edit](SPEC-seedream-file-edit.md) :7 | Zero automatic upload or edit retries | Uploads retry under [§5](#retries). The edit stays at zero. |
| Local-file edit :24 | "Upload busy · nothing sent" over the buffer quota; Review binds the exact staged bytes | The claim waits in line for the buffer ([§4](#4-waiting-in-line)). Queue when ready binds the [acceptance terms](#acceptance-terms) in place of the digests. |
| Local-file edit :25 | A 60-second upload deadline | [§5 timeouts](#timeouts) |
| Local-file edit :26 | Recovery phases | `waiting` recovers to `unsent`/`interrupted`. Recovery still sends nothing. |
| [Ordered file edit](SPEC-seedream-ordered-file-edit.md) :21 | Refuse before claim for a competing draft or short Poyo.ai allowance; Review says a throttled upload stops the rest | Join the line. Wait for the window. Retry a 429 with backoff, and Review says so. |
| Ordered file edit :23 | Retryable busy result on insufficient capacity | Wait in line. Busy remains only for a distinct Review that contends for a reserved stage. |
| Ordered file edit :25 | At most one POST per file; the 60-second deadline | Up to 6 attempts per file and one submission; [§5 timeouts](#timeouts) |
| [Catalog engine](SPEC-catalog-engine.md) :289 (G8d case 4) | Two prior starts plus nine refuses; the second nine-file claim is refused as busy; an upload 429 stops further sends | The claim waits for the window. The second claim waits in line and then runs. A 429 is retried. |
| Catalog engine :571 | ToAPIs bytes sent once; 60 s; test busy refusal before claim | Retried under §5; §5 timeouts; test waiting in line |
| [Attachment pricing](SPEC-poyo-attachment-pricing.md) :17, :23 | Queue authorizes "the reviewed transfer"; busy rules unchanged | The transfer may take up to 6 attempts per file. Busy becomes the line. |

## 9. Acceptance and slices

Each slice ships on its own, with fixture providers only and no live upload. A Bun loopback server that reads slowly, stalls or answers late stands in for the provider.

1. **Leg B progress and `/activity`.**
   - `onSent` counts file bytes only, ending exactly at the file size.
   - The bar goes indeterminate at full pull.
   - `/activity` answers `no-store` with only the listed fields. Planted prompt, filename, URL, key and upload-ID markers never appear in it.
   - Jobs reads it every 1 s only while one of its jobs is uploading.
2. **Activity strip.**
   - Visible on every studio page.
   - Polls at 1 s, 15 s and not at all when hidden.
   - Announces phase changes once and no percentages.
   - Keyboard reaches every link. The built pages show Ark `data-state` styles.
   - Owner-approved mockups come first.
3. **Robustness.**
   - Each table row in §5 behaves as listed: retried with the stated backoff, or stopped.
   - `Retry-After` is honoured, and one over 10 minutes stops the job.
   - Stall, receipt and ceiling fire independently.
   - The Poyo.ai window counts every attempt and waits at most 60 s.
   - The submission POST count stays one.
   - A restart in backoff gives `upload-unknown` after an uncertain attempt and `unsent` otherwise, with zero POSTs on recovery.
   - Every failed attempt emits one redacted event, and planted-marker checks cover it.
   - Review shows the retry statement, and a pre-change unused Review is `stale`.
4. **Waiting in line.**
   - Two Poyo.ai jobs and one ToAPIs job queued together all return job IDs.
   - Poyo.ai's second job shows "Waiting for the upload slot · 1 job ahead" and then runs.
   - The ToAPIs job runs in parallel unless the buffer is full, in which case it waits.
   - Shutdown and boot turn waiting jobs into `unsent`/`interrupted` with zero POSTs.
   - Exact replay returns the original job, and a contended stage still gets busy.
5. **Leg A progress.**
   - XHR through the shared core: the bearer is sent, an `invalid_token` resend happens once, the successor swaps, the request aborts on remount and the session stays pinned. Existing wrapper tests run against both senders.
   - A throttled loopback body at the route's size limit shows rising figures.
   - Phases appear in order, and the indeterminate state respects reduced motion.
6. **Queue when ready.**
   - A matching final Review queues with no click. Every term category in §2 has one mismatch case that returns `changed`, shows the final Review and sends zero bytes.
   - A file-dependent term offers Review when ready.
   - Each cancellation trigger clears the intent.
   - A direct Queue with a forged or foreign provisional token is refused.

Build order: 1 → 2 and 3 → 4 → 5 → 6. Run the [local checks](../README.md#development) and Chromium and Firefox built-app journeys for slices 2, 5 and 6.

## Boundaries

- **Always:**
  - keep route handlers thin, `src/routes/activity/+server.ts` included, with orchestration under `src/lib/server/services/file-edit/` and `services/activity/`;
  - keep shared activity types in `src/lib/shared/activity/` and the strip in `src/lib/components/workspace/`;
  - keep tests next to the code, and browser tests in `tests/browser/`.
- **Ask first:** a second upload slot for either provider, any live upload or paid check, and persisting progress.
- **Never:**
  - retry or delay-then-resend a submission;
  - use an uncertain attempt's possible copy;
  - poll a provider for upload state;
  - carry provider text past the redaction rules;
  - continue Leg A after the tab closes.

## Evidence

Read on 2026-12-08 with free web fetches and no API calls. SHA-256 values are of the fetched Markdown.

| Source | Facts used |
| --- | --- |
| Poyo.ai [Upload File Stream](https://docs.poyo.ai/api-manual/file-series/upload-stream.md) `a451ed00…2363` | 1 file per request; images JPEG, PNG, GIF and WebP, with no image size cap; video 100 MB and audio 30 MB; 72-hour automatic deletion; 10 per 60 s fixed window per user per endpoint; "Implement exponential backoff retry logic for handling rate limit errors"; business codes 400, 401, 402, 403, 404, 408, 429, 500 and 502; example 500 "Failed to write file to storage". No timeout, request ID, idempotency, upload price or storage quota. |
| Poyo.ai [Error Codes](https://docs.poyo.ai/api-manual/error-codes.md) `89d9ba01…82be` | `408 timeout_error`, `429 rate_limit_error`, `502 upstream_error`; no request-ID field. |
| Poyo.ai [index](https://docs.poyo.ai/index.md) `00d01043…086e` | Per-key hourly, daily and total caps set by the account; 20 generation submits per 10 s; "Treat every submission retry as potentially new paid work". |
| ToAPIs [Upload Image](https://docs.toapis.com/docs/en/api-reference/uploads/images.md) `4bc6cdd8…ed28`, the same digest as the catalog engine's 2026-12-07 read | 30,000,000 bytes; `data.id`, `url`, `mime_type`, `size`; "upload once, use the URL multiple times". No lifetime, price, rate limit or timeout. |
| ToAPIs [Upload Video](https://docs.toapis.com/docs/en/api-reference/uploads/videos.md) `1871ab28…f325` and [Upload Audio](https://docs.toapis.com/docs/en/api-reference/uploads/audios.md) `0c6b6743…f75f` | Video: MP4, WebM and MOV up to 50 MB; the same response. Audio: for Uploads 2. |
| ToAPIs [Rate limits](https://docs.toapis.com/docs/en/api-reference/rate-limits/async-tasks.md) `cb014bc1…d7a1` | Three account buckets, none naming uploads; `X-RateLimit-*` and `Retry-After`; 503 `rate_limit_unavailable`; backoff with jitter. |
| ToAPIs [Error reference](https://docs.toapis.com/docs/en/api-reference/errors.md) `73bdf2e2…0e1a` | `read_request_body_failed`; "exponential backoff with jitter and bounded retries"; the support checklist used in §6. |
| ToAPIs [file list](https://docs.toapis.com/docs/en/api-reference/account/files/list.md) `06684ccb…4ca2` and [retention](https://docs.toapis.com/docs/en/api-reference/account/files/get-retention.md) `5119d36a…4230` | Uploads are registered files; the platform default retention is 30 days and an account can shorten it; the System Access Token is required. `X-Request-Id` is documented on the Access API only. |
| Bun 1.4.5 [fetch](https://bun.com/docs/runtime/networking/fetch) | Timeouts through `AbortSignal`; Bun "only retries idempotent methods … never a `POST`". |
| Chrome [streaming requests](https://developer.chrome.com/docs/capabilities/web-apis/fetch-streaming-requests) and WHATWG [XHR](https://xhr.spec.whatwg.org/#the-upload-attribute) | "The fetch will be rejected if the connection is HTTP/1.x"; `upload` progress events with `lengthComputable`, `loaded` and `total`. |

Unknowns preserved:

- the providers' server-side upload timeouts;
- any upload request-ID header;
- ToAPIs upload pricing, its rate bucket and storage quota;
- Poyo.ai's upload charge, other than the owner's observation;
- whether a ToAPIs upload URL expires before the file is deleted.

## Deferred

- **Leaving the line.** A waiting job has sent nothing, but cancellation is not committed in the [capability map](SPEC.md#design-and-operations).
- **Server-side progress during cleaning.** It needs a second channel, and cleaning has no meaningful percentage.
- **Reusing a hosted copy across jobs.** It is forbidden by the local-file edit spec.
- **Deleting duplicate ToAPIs copies.** It needs the key-writing System Access Token.

## Open questions

1. **Leaving the line.** Should a waiting job offer **Leave the line**, given that it has sent nothing? Recommendation: yes, in slice 4. It needs the owner, because cancellation is listed as not committed.
2. **ToAPIs stall and receipt bounds.** Are 120 s and 300 s enough for the slow ToAPIs uploads the owner has seen? They can rise without a spec change if a diagnostics record shows a legitimate upload exceeding them.
3. **Event names.** The parallel diagnostics draft registers `upload.started`, `upload.attempt.failed`, `upload.waiting`, `upload.succeeded` and `upload.failed`. Recommendation: the council settles one registry for both specs, keeping this event's fields as the detail keys.
4. **Line limits for slow uploads.** One slot per provider means a 20-minute ToAPIs upload holds that provider's line for 20 minutes. Is that acceptable, or should small files overtake? Recommendation: keep first in, first out. It is predictable, and the strip shows the wait.
